/**
 * Template-picker state + selection handler for slash commands.
 *
 * Owns the `templatePickerOpen` / `templatePages` state so the main
 * `useBlockSlashCommands` orchestrator can stay focused on command dispatch.
 * `openTemplatePicker` is called from `/template` slash command; the returned
 * `handleTemplateSelect` is passed to the template picker UI for user clicks.
 */

import type { TFunction } from 'i18next'
import { useCallback, useState } from 'react'
import type { StoreApi } from 'zustand'

import { flushActiveDraft } from '@/lib/active-draft-flush'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { insertTemplateBlocks, loadTemplatePagesWithPreview } from '@/lib/template-utils'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import type { PageBlockState } from '@/stores/page-blocks'
import { siblingSlot } from '@/stores/page-blocks-reducers'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface TemplatePagePreview {
  id: string
  content: string
  preview: string | null
}

export interface UseTemplateSelectionParams {
  focusedBlockId: string | null
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  load: () => Promise<void>
  t: TFunction
}

export interface UseTemplateSelectionReturn {
  templatePickerOpen: boolean
  templatePages: TemplatePagePreview[]
  setTemplatePickerOpen: (open: boolean) => void
  /** Called from /template slash command — loads previews and opens picker. */
  openTemplatePicker: () => Promise<void>
  /** Called when user chooses a template from the picker UI. */
  handleTemplateSelect: (templatePageId: string) => Promise<void>
}

export function useTemplateSelection({
  focusedBlockId,
  rootParentId,
  pageStore,
  load,
  t,
}: UseTemplateSelectionParams): UseTemplateSelectionReturn {
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false)
  const [templatePages, setTemplatePages] = useState<TemplatePagePreview[]>([])

  const openTemplatePicker = useCallback(async () => {
    try {
      const tplSpaceId = useSpaceStore.getState().currentSpaceId
      const pages = await loadTemplatePagesWithPreview(tplSpaceId)
      if (pages.length === 0) {
        notify(t('slash.noTemplates'), {
          action: {
            label: t('templates.openView'),
            onClick: () => useNavigationStore.getState().setView('templates'),
          },
        })
        return
      }
      setTemplatePages(pages)
      setTemplatePickerOpen(true)
    } catch {
      notify.error(t('slash.templateLoadFailed'))
    }
  }, [t])

  const handleTemplateSelect = useCallback(
    async (templatePageId: string) => {
      setTemplatePickerOpen(false)
      if (!focusedBlockId) return
      const recorded = holdUndo(rootParentId)
      try {
        // What was typed before the command, saved: the reload below reads it back.
        await flushActiveDraft()
        const { blocks, blocksById } = pageStore.getState()
        const block = blocksById.get(focusedBlockId)
        if (!block) return
        const parentId = block.parent_id ?? rootParentId
        if (!parentId) return
        // Cache is composite-keyed (`${spaceId}::${ulid}`).
        const tplSpaceId = useSpaceStore.getState().currentSpaceId
        const pageTitle =
          useResolveStore.getState().cache.get(keyFor(tplSpaceId, rootParentId ?? ''))?.title ?? ''
        // `{{cursor}}` marker — record the block that should receive the caret
        // and focus it after the reload so the inserted tree is on screen.
        let cursorBlockId: string | null = null
        const ids = await insertTemplateBlocks(templatePageId, parentId, tplSpaceId, {
          pageTitle,
          slot: siblingSlot(blocks, block) + 1,
          onCursorBlock: (blockId) => {
            cursorBlockId = blockId
          },
          // One Ctrl+Z takes the whole insert back.
          onOpRefs: (refs) => {
            if (rootParentId) {
              useUndoStore.getState().onNewAction(rootParentId, refs, undefined, { merge: false })
            }
          },
        })
        if (ids.length > 0) {
          await load()
          // A line that held only the command goes away as the caret leaves it (BlockTree's
          // empty-block cleanup), so the template stands in its place.
          const blank = (block.content ?? '').trim() === ''
          const caretBlockId = cursorBlockId ?? (blank ? ids[0] : null)
          if (caretBlockId) useBlockStore.getState().setFocused(caretBlockId)
        }
      } catch (err) {
        logger.warn('useTemplateSelection', 'template insert failed', { templatePageId }, err)
        notify.error(t('slash.templateInsertFailed'))
      } finally {
        recorded()
      }
    },
    [focusedBlockId, pageStore, rootParentId, load, t],
  )

  return {
    templatePickerOpen,
    templatePages,
    setTemplatePickerOpen,
    openTemplatePicker,
    handleTemplateSelect,
  }
}
