/**
 * Cut and paste of a block selection, from the keyboard. Copy is
 * `use-block-tree-keyboard-shortcuts.ts`; a paste in a block's editor is
 * `html-paste.ts` and `paste-into-block.ts`.
 *
 * Every mounted tree (journal week and stream) runs these listeners over the
 * one GLOBAL selection, so only the tree that owns the anchor (the last
 * selected id, read at dispatch) acts: a cut takes the whole selection across
 * every mounted page, and a paste lands once. With a block being edited both
 * keys are the editor's.
 */

import { useEffect } from 'react'
import type { StoreApi } from 'zustand'

import {
  copySelection,
  selectionByPage,
} from '@/components/block-tree/use-block-tree-keyboard-shortcuts'
import { readText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { storeOwnsBlock } from '@/stores/page-blocks'

/** Cut `selected`: on the clipboard first, since a block deleted before that is lost. */
async function cutSelection(
  pageStore: StoreApi<PageBlockState>,
  selected: readonly string[],
  clearSelected: () => void,
): Promise<void> {
  const pages = selectionByPage(pageStore, selected)
  if (!(await copySelection(pages.map((p) => p.roots)))) return
  // `clearSelected` resets the now-stale set.
  clearSelected()
  const results = await Promise.all(pages.map(({ state, roots }) => state.removeMany(roots)))
  const failCount = results.reduce((n, r) => n + r.failed.length, 0)
  if (failCount > 0) {
    const totalCount = pages.reduce((n, p) => n + p.roots.length, 0)
    notify.error(t('blockTree.deleteFailedMessage', { failCount, totalCount }))
  }
}

export function useBlockPaste(
  pageStore: StoreApi<PageBlockState>,
  clearSelected: () => void,
): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const { focusedBlockId: fid, selectedBlockIds: sel } = useBlockStore.getState()
      if (fid) return
      const isCut = matchesShortcutBinding(e, 'cutBlocks')
      if (!isCut && !matchesShortcutBinding(e, 'pasteBlocks')) return
      const anchorId = sel.at(-1)
      if (anchorId === undefined || !storeOwnsBlock(pageStore, anchorId)) return
      e.preventDefault()
      if (isCut) {
        void cutSelection(pageStore, sel, clearSelected).catch((err) => {
          logger.warn('block-clipboard', 'cut failed', undefined, err)
          notify.error(t('palette.copyFailed'))
        })
        return
      }
      void readText()
        .then((text) => {
          if (text.length === 0) return
          return pageStore.getState().pasteBlocks(anchorId, { kind: 'text', text })
        })
        .catch((err) => {
          // `pasteBlocks` toasts its own failures; this catch fires only when
          // the clipboard read itself rejects.
          logger.warn('block-clipboard', 'paste readText failed', undefined, err)
          notify.error(t('error.pasteBlocksFailed'))
        })
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [pageStore, clearSelected])
}
