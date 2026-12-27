/**
 * Cut and paste of a block selection. Copy is
 * `use-block-tree-keyboard-shortcuts.ts`; a paste in a block's editor is
 * `html-paste.ts` and `paste-into-block.ts`.
 *
 * Every mounted tree (journal week and stream) runs these listeners over the
 * one GLOBAL selection, so only the tree that owns the last selected id acts: a
 * cut takes the whole selection across every mounted page, and a paste lands
 * once, below the selection's last block. With a block being edited both keys
 * are the editor's.
 *
 * The clipboard plugin reads text alone, so a paste takes the web view's own
 * `paste` event, which carries the HTML too. Where the key brings none (a web
 * view that pastes only into an editor, a rebound shortcut) and from a menu,
 * the clipboard is read instead.
 */

import { useEffect } from 'react'
import type { StoreApi } from 'zustand'

import {
  copySelection,
  selectionByPage,
} from '@/components/block-tree/use-block-tree-keyboard-shortcuts'
import { pastedInput, rememberCut } from '@/editor/pasted-input'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { readText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'

/** Long enough for a web view that sends the key round by its menu to bring its `paste`. */
const PASTE_EVENT_WAIT_MS = 100

interface ClipboardContent {
  html: string
  plain: string
}

/** Cut `selected`: on the clipboard first, since a block deleted before that is lost. */
async function cutSelection(
  pageStore: StoreApi<PageBlockState>,
  selected: readonly string[],
  clearSelected: () => void,
): Promise<void> {
  const pages = selectionByPage(pageStore, selected)
  const roots = pages.map((page) => page.roots)
  const text = await copySelection(roots)
  if (text === '') return
  rememberCut(roots.flat(), text)
  // `clearSelected` resets the now-stale set.
  clearSelected()
  const results = await Promise.all(pages.map((page) => page.state.removeMany(page.roots)))
  const failCount = results.reduce((n, r) => n + r.failed.length, 0)
  if (failCount > 0) {
    const totalCount = pages.reduce((n, p) => n + p.roots.length, 0)
    notify.error(t('blockTree.deleteFailedMessage', { failCount, totalCount }))
  }
}

/** The clipboard's HTML and text, or its text alone where the web view gives no more. */
async function readClipboard(): Promise<ClipboardContent> {
  try {
    const items = await navigator.clipboard.read()
    const read = async (type: string): Promise<string> => {
      const item = items.find((candidate) => candidate.types.includes(type))
      return item === undefined ? '' : (await item.getType(type)).text()
    }
    const [html, plain] = await Promise.all([read('text/html'), read('text/plain')])
    if (html !== '' || plain !== '') return { html, plain }
  } catch (err) {
    logger.debug('block-clipboard', 'clipboard.read unavailable; reading text', { err })
  }
  return { html: '', plain: await readText() }
}

/** Bring `ids` into view, the first of them last, so that one shows if not all fit. */
function scrollToPasted(ids: readonly string[]): void {
  requestAnimationFrame(() => {
    for (const id of [ids.at(-1), ids[0]]) {
      document.querySelector(`[data-block-id="${id}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  })
}

/** Paste `clipboard` below `anchorId`, or in its place if it is empty, and select what it made. */
async function pasteBelow(anchorId: string, clipboard: ClipboardContent): Promise<void> {
  const input = await pastedInput(clipboard.html, clipboard.plain)
  if (input === null) return
  let store: StoreApi<PageBlockState> | undefined
  forEachPageStore((_pageId, candidate) => {
    if (storeOwnsBlock(candidate, anchorId)) store = candidate
  })
  if (store === undefined) return
  const editing = useBlockStore.getState().focusedBlockId
  await flushActiveDraft()
  const { blocksById, pasteBlocks } = store.getState()
  const splice = blocksById.get(anchorId)?.content === '' ? { before: '', after: '' } : undefined
  const ids = await pasteBlocks(anchorId, input, splice)
  // Not over a block the user went on to edit meanwhile.
  if (ids.length === 0 || useBlockStore.getState().focusedBlockId !== editing) return
  useBlockStore.getState().setSelected(ids)
  scrollToPasted(ids)
}

function reportPasteFailure(err: unknown): void {
  // `pasteBlocks` toasts its own failures; this is the clipboard's.
  logger.warn('block-clipboard', 'paste failed', undefined, err)
  notify.error(t('error.pasteBlocksFailed'))
}

/** Paste what the clipboard holds below `anchorId`, and select it. */
export async function pasteFromClipboard(anchorId: string): Promise<void> {
  try {
    await pasteBelow(anchorId, await readClipboard())
  } catch (err) {
    reportPasteFailure(err)
  }
}

export function useBlockPaste(
  pageStore: StoreApi<PageBlockState>,
  clearSelected: () => void,
): void {
  useEffect(() => {
    /** The selection, if this tree's page holds its last block and `event` is not a field's. */
    const ownSelection = (event: Event): string[] | null => {
      const { focusedBlockId, selectedBlockIds } = useBlockStore.getState()
      if (focusedBlockId !== null || isEditableTarget(event.target)) return null
      return storeOwnsBlock(pageStore, selectedBlockIds.at(-1) ?? null) ? selectedBlockIds : null
    }
    const anchorOf = (selected: readonly string[]): string =>
      selectionByPage(pageStore, selected).at(-1)?.roots.at(-1) ?? (selected.at(-1) as string)

    let readInstead: ReturnType<typeof setTimeout> | undefined
    const onKeyDown = (e: KeyboardEvent): void => {
      const isCut = matchesShortcutBinding(e, 'cutBlocks')
      if (!isCut && !matchesShortcutBinding(e, 'pasteBlocks')) return
      const selected = ownSelection(e)
      if (selected === null) return
      if (isCut) {
        e.preventDefault()
        void cutSelection(pageStore, selected, clearSelected).catch((err) => {
          logger.warn('block-clipboard', 'cut failed', undefined, err)
          notify.error(t('palette.copyFailed'))
        })
        return
      }
      clearTimeout(readInstead)
      readInstead = setTimeout(
        () => void pasteFromClipboard(anchorOf(selected)),
        PASTE_EVENT_WAIT_MS,
      )
    }
    const onPaste = (e: ClipboardEvent): void => {
      const selected = ownSelection(e)
      const clipboard = {
        html: e.clipboardData?.getData('text/html') ?? '',
        plain: e.clipboardData?.getData('text/plain') ?? '',
      }
      if (selected === null || (clipboard.html === '' && clipboard.plain === '')) return
      clearTimeout(readInstead)
      e.preventDefault()
      void pasteBelow(anchorOf(selected), clipboard).catch(reportPasteFailure)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('paste', onPaste)
    return () => {
      clearTimeout(readInstead)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('paste', onPaste)
    }
  }, [pageStore, clearSelected])
}
