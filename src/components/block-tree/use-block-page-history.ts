/**
 * useBlockPageHistory — Ctrl+Z / Ctrl+Y in a focused block whose editor history
 * is spent runs the page's undo / redo and keeps editing.
 *
 * The block is flushed first, so the page undo never runs under unsaved text
 * (the next flush would write it back over the undo). Focus is cleared for
 * the undo because a reload keeps the focused block's old text, then the
 * editor goes back on the same block with its reloaded text, or, when the
 * undo removed that block, on the nearest row above it still there (the one
 * Enter came from, or a paste was made in). The caret goes where the text
 * changed, or stays where it was.
 * The page is the tree's own, so in the journal it is the block's day.
 */

import type { RefObject } from 'react'
import { useCallback } from 'react'

import { endOfChange } from '@/editor/click-caret'
import { holdSelection } from '@/editor/held-selection'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { performPageRedo, performPageUndo, runBlockPageHistory } from '@/hooks/useUndoShortcuts'
import { useBlockStore } from '@/stores/blocks'
import type { usePageBlockStoreApi } from '@/stores/page-blocks'
import {
  classifyUnmountFlush,
  runUnmountFlush,
  tagsWrittenAsText,
  type UnmountFlushDeps,
} from '@/stores/unmount-flush'

export interface UseBlockPageHistoryParams {
  rovingEditorRef: RefObject<RovingEditorHandle | null>
  rootParentId: string | null
  pageStore: ReturnType<typeof usePageBlockStoreApi>
  visibleIdsRef: RefObject<readonly string[]>
  /** BlockTree's empty-block cleanup skips a block listed here once, on focus leaving it. */
  preserveEmptyBlockIdsRef: RefObject<Set<string>>
  edit: (
    blockId: string,
    content: string,
    options?: { baseText?: string },
  ) => Promise<boolean> | void
  splitBlock: (blockId: string, content: string) => Promise<boolean> | void
}

/** Where the step changed `old` into `text`; `null` where it did not. */
function caretAfter(old: string, text: string, sameBlock: boolean) {
  // The row above the block that went took back the text an Enter had split off it: the caret
  // is where the two meet, the end of the old text.
  const joined = !sameBlock && text.startsWith(old)
  if (!joined) return endOfChange(old, text)
  const end = endOfChange('', old)
  // `before`: not past a chip that the text taken back starts with.
  return end ? { ...end, bias: 'before' as const } : ({ textOffset: 0, bias: 'after' } as const)
}

/**
 * Save what the block's editor held; `unread` is text saved as it reads. Text already saved waits
 * only to be read for tags and properties: not before the undo, which may take it back. Nor is a
 * new name in it made a tag then, or the undo would leave the space a tag nothing has.
 */
function saveBefore(
  redo: boolean,
  deps: UnmountFlushDeps,
): { unread: string | null; saved: Promise<boolean> | void } {
  const { blockId, loaded, changed, base, edit } = deps
  if (changed === base) return { unread: changed, saved: undefined }
  const makesTags =
    tagsWrittenAsText(changed).length > 0 && classifyUnmountFlush(loaded, changed).kind !== 'split'
  if (redo || !makesTags) return { unread: null, saved: runUnmountFlush(deps).outcome }
  return { unread: changed, saved: edit(blockId, changed, { baseText: base }) }
}

export function useBlockPageHistory({
  rovingEditorRef,
  rootParentId,
  pageStore,
  visibleIdsRef,
  preserveEmptyBlockIdsRef,
  edit,
  splitBlock,
}: UseBlockPageHistoryParams): (direction: 'undo' | 'redo') => boolean {
  const run = useCallback(
    async (handle: RovingEditorHandle, blockId: string, pageId: string, redo: boolean) => {
      const ids = visibleIdsRef.current
      const upward = ids.slice(0, ids.indexOf(blockId) + 1).toReversed()
      // Unmounting ends the editor's own redo, so what it took back is typed again and becomes
      // the page's step, for the page's redo to bring back.
      if (!redo) while (handle.editor?.commands.redo());
      const loaded = handle.originalMarkdown
      const base = handle.storedMarkdown
      const { doc, selection } = handle.editor?.state ?? {}
      const held = doc && selection ? holdSelection(doc, selection) : null
      const changed = handle.unmount()
      // Leaving the block for the undo is not leaving it empty: an Enter stub stays.
      preserveEmptyBlockIdsRef.current.add(blockId)
      useBlockStore.getState().setFocused(null)
      let unread: string | null = null
      if (changed !== null) {
        const before = saveBefore(redo, {
          blockId,
          loaded,
          changed,
          base,
          edit,
          splitBlock,
          rootParentId: pageId,
          pageStore,
        })
        unread = before.unread
        if ((await before.saved) === false) {
          // The text did not save: put it back unsaved, and undo nothing over it.
          useBlockStore.getState().setFocused(blockId)
          handle.mount(blockId, changed)
          handle.markCommitted(loaded)
          return
        }
      }
      const before = pageStore.getState().blocksById
      await (redo ? performPageRedo(pageId) : performPageUndo(pageId))
      const { blocksById } = pageStore.getState()
      const target = blocksById.get([blockId, ...upward].find((id) => blocksById.has(id)) ?? '')
      if (!target || useBlockStore.getState().focusedBlockId !== null) return
      useBlockStore.getState().setFocused(target.id)
      const text = target.content ?? ''
      const old = before.get(target.id)?.content ?? ''
      const caret = caretAfter(old, text, target.id === blockId)
      const kept = target.id === blockId ? held : null
      handle.mount(target.id, text, { cursorPlacement: caret ?? kept ?? 'end' })
      if (target.id === blockId && text === unread) handle.readAsTyped(loaded)
    },
    [visibleIdsRef, preserveEmptyBlockIdsRef, edit, splitBlock, pageStore],
  )

  const runInEditor = useCallback(
    (direction: 'undo' | 'redo') => {
      const handle = rovingEditorRef.current
      const blockId = handle?.activeBlockId
      if (!handle || !blockId || !rootParentId) return null
      return run(handle, blockId, rootParentId, direction === 'redo')
    },
    [rovingEditorRef, rootParentId, run],
  )

  return useCallback((direction) => runBlockPageHistory(direction, runInEditor), [runInEditor])
}
