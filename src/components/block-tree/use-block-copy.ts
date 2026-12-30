/** Copying and cutting blocks of one tree: by the keys with only the caret in a block, the menu and the bar. */

import type { Schema } from '@tiptap/pm/model'
import { type RefObject, useCallback, useEffect } from 'react'
import { flushSync } from 'react-dom'
import type { StoreApi } from 'zustand'

import {
  copiedRoots,
  copyBlocks,
  cutBlocks,
  reportCopyFailed,
  selectionByPage,
} from '@/components/block-tree/copy-blocks'
import {
  copyHighlight,
  highlightedBlocks,
  highlightedParts,
  highlightedWords,
} from '@/components/block-tree/highlight-copy'
import { removeHighlight } from '@/components/block-tree/highlight-remove'
import { rowsIn } from '@/components/block-tree/use-block-drag-select'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { copyInFlight, holdPastesUntil } from '@/lib/copy-in-flight'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { markTreeInteracted } from '@/lib/last-interacted-tree'
import { getDragDescendants } from '@/lib/tree-utils'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { storeOwnsBlock } from '@/stores/page-blocks'

interface BlockCopyParams {
  pageStore: StoreApi<PageBlockState>
  visibleIds: MountedIds
  rovingEditorRef: RefObject<RovingEditorHandle | null>
  editorLoaded: () => Promise<void>
  setFocused: (id: string | null) => void
  clearSelected: () => void
}

export interface BlockCopy {
  /**
   * Copy `ids` with everything under them, or cut them; selected blocks go with
   * the whole selection, which can span the journal's days. A cut of the block
   * being edited leaves the caret at the end of the block before, or in the one
   * after; a cut of selected blocks selects that block, for a paste to land on.
   * Whether there was anything to copy.
   */
  copy: (ids: string[], cut: boolean) => Promise<boolean>
  /** `copy` for the block the caret is in. Whether it took the key: not on a blank block with nothing under it. */
  copyAtCaret: (cut: boolean) => boolean
}

/** Of `shown`, the block before the first of `gone`, or else the first that stays. */
function beside(shown: readonly string[], gone: ReadonlySet<string>) {
  const before = shown[shown.findIndex((id) => gone.has(id)) - 1]
  return { before, next: before ?? shown.find((id) => !gone.has(id)) ?? null }
}

export function useBlockCopy({
  pageStore,
  visibleIds,
  rovingEditorRef,
  editorLoaded,
  setFocused,
  clearSelected,
}: BlockCopyParams): BlockCopy {
  /** The caret goes to the end of the block before `gone`, or to the one after. */
  const putCaretBeside = useCallback(
    (gone: ReadonlySet<string>) => {
      const editor = rovingEditorRef.current
      const { before, next } = beside(visibleIds, gone)
      editor?.unmount()
      setFocused(next)
      if (next === null) return
      const content = pageStore.getState().blocksById.get(next)?.content ?? ''
      editor?.mount(next, content, before === undefined ? {} : { cursorPlacement: 'end' })
    },
    [pageStore, visibleIds, rovingEditorRef, setFocused],
  )
  const copy = useCallback(
    async (ids: string[], cut: boolean) => {
      const view = rovingEditorRef.current?.editor?.view
      const edited = useBlockStore.getState().focusedBlockId
      // The menu opened on words selected in the block being edited: as with the keys, they go.
      if (view?.state.selection.empty === false && ids.length === 1 && ids[0] === edited) {
        const { copySelectedText } = await import('@/editor/extensions/copy-forms')
        await copySelectedText(view, cut)
        return true
      }
      const state = pageStore.getState()
      const { selectedBlockIds, setSelected } = useBlockStore.getState()
      const selected = ids.every((id) => selectedBlockIds.includes(id))
      const pages = selected
        ? selectionByPage(pageStore, selectedBlockIds)
        : [{ state, roots: copiedRoots(state, ids) }]
      if (!cut) return (await copyBlocks(pages.map((page) => page.roots))) !== ''
      return await cutBlocks(pages, () => {
        clearSelected()
        // From the store: a dependency on it would render every row at each move of the caret.
        const { focusedBlockId } = useBlockStore.getState()
        const gone = new Set(
          pages.flatMap((page) =>
            page.roots.flatMap((id) => [id, ...getDragDescendants(page.state.blocks, id)]),
          ),
        )
        if (focusedBlockId !== null && gone.has(focusedBlockId)) putCaretBeside(gone)
        if (focusedBlockId !== null || !selected) return
        // In the order shown, over the days the selection spans.
        const shown = rowsIn(document)
          .map((row) => row.dataset['blockId'] ?? '')
          .filter((id) => pages.some((page) => page.state.blocksById.has(id)))
        const { next } = beside(shown, gone)
        if (next !== null) setSelected([next])
      })
    },
    [pageStore, rovingEditorRef, clearSelected, putCaretBeside],
  )
  const copyAtCaret = useCallback(
    (cut: boolean) => {
      const { focusedBlockId } = useBlockStore.getState()
      if (focusedBlockId === null) return false
      const hasChildren = pageStore.getState().blocks.some((b) => b.parent_id === focusedBlockId)
      if (rovingEditorRef.current?.editor?.isEmpty !== false && !hasChildren) return false
      holdPastesUntil(copy([focusedBlockId], cut)).catch(reportCopyFailed)
      return true
    },
    [pageStore, rovingEditorRef, copy],
  )
  // Text highlighted over blocks: `Ctrl+C` or the system's *Copy* takes it, `Ctrl+X`, Delete and
  // Backspace remove it, Escape drops it, and a right-click on it keeps the web view's menu, as the
  // block menu acts on whole blocks. Ticked blocks come before a highlight. The tree of its first
  // block answers: a highlight can span the journal's days.
  useEffect(() => {
    const highlightFrom = (target: EventTarget | null) => {
      if (useBlockStore.getState().selectedBlockIds.length > 0) return []
      const blocks = isEditableTarget(target) ? [] : highlightedBlocks()
      const schema = rovingEditorRef.current?.editor?.schema
      // Less a first one that is only touched, which can be the last of the day before.
      const [first] = schema === undefined ? blocks : highlightedParts(blocks, schema)
      return storeOwnsBlock(pageStore, first?.block.id ?? null) ? blocks : []
    }
    const loadedSchema = () => rovingEditorRef.current?.editor?.schema
    /** `run` with the editor's schema: text can be highlighted before the editor has loaded. */
    const withSchema = async (run: (schema: Schema) => Promise<void>) => {
      if (loadedSchema() === undefined) await editorLoaded()
      const loaded = loadedSchema()
      if (loaded !== undefined) await run(loaded)
    }
    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isEditableTarget(e.target)) return
      const blocks = highlightedBlocks()
      const [first] = blocks
      if (first === undefined) {
        const words = highlightedWords()
        if (words === '') return
        // As they read: the browser's own copy has the app's fonts and colours.
        e.preventDefault()
        e.clipboardData?.setData('text/plain', words)
        return
      }
      if (!storeOwnsBlock(pageStore, first.block.id)) return
      e.preventDefault()
      // The words alone until the editor has loaded, and for good if the page is left first.
      if (loadedSchema() === undefined)
        e.clipboardData?.setData('text/plain', getSelection()?.toString() ?? '')
      withSchema((loaded) => copyHighlight(blocks, loaded)).catch(reportCopyFailed)
    }
    const remove = async (blocks: ReturnType<typeof highlightedBlocks>, schema: Schema) => {
      const editor = rovingEditorRef.current
      // It may leave no caret in the day, and no other day's undo brings it back.
      markTreeInteracted(pageStore)
      const saved = await removeHighlight(blocks, schema, (at) => {
        if ('id' in at) {
          editor?.mount(at.id, at.content)
          flushSync(() => setFocused(at.id))
          editor?.editor?.commands.setTextSelection(at.pos)
        } else flushSync(() => putCaretBeside(at))
        // The commit moves the editor into its row, which drops its focus.
        editor?.editor?.view.focus()
      })
      // The store has the old text again: what the editor shows must not be saved over it.
      const { focusedBlockId } = useBlockStore.getState()
      if (saved || !blocks.some(({ block }) => block.id === focusedBlockId)) return
      editor?.unmount()
      setFocused(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const cut = matchesShortcutBinding(e, 'cutBlocks')
      const removes = cut || e.key === 'Delete' || e.key === 'Backspace'
      if ((!removes && e.key !== 'Escape') || e.defaultPrevented) return
      const blocks = highlightFrom(e.target)
      if (blocks.length === 0) return
      e.preventDefault()
      if (!removes) getSelection()?.removeAllRanges()
      // A cut under way removes this highlight once it is copied. A key that waits for the editor
      // takes no other either, which would start from the text before it.
      if (!removes || copyInFlight() !== null) return
      const waits = loadedSchema() === undefined
      const removed = withSchema(async (loaded) => {
        if (cut) await copyHighlight(blocks, loaded)
        await remove(blocks, loaded)
      })
      if (cut) holdPastesUntil(removed).catch(reportCopyFailed)
      else void (waits ? holdPastesUntil(removed) : removed)
    }
    const onContextMenu = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.target.closest('.block-static') === null) return
      // In one block it is the word a right-click selects on macOS.
      if (highlightFrom(e.target).length > 1) e.stopPropagation()
    }
    document.addEventListener('copy', onCopy)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('contextmenu', onContextMenu, true)
    return () => {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('contextmenu', onContextMenu, true)
    }
  }, [pageStore, rovingEditorRef, editorLoaded, setFocused, putCaretBeside])
  return { copy, copyAtCaret }
}
