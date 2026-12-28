/** Copying and cutting blocks of one tree: by the keys with only the caret in a block, the menu and the bar. */

import { type RefObject, useCallback, useEffect } from 'react'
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
  highlightedWords,
} from '@/components/block-tree/highlight-copy'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { isEditableTarget } from '@/lib/keyboard-config'
import { getDragDescendants } from '@/lib/tree-utils'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { storeOwnsBlock } from '@/stores/page-blocks'

interface BlockCopyParams {
  pageStore: StoreApi<PageBlockState>
  visibleIds: MountedIds
  rovingEditorRef: RefObject<RovingEditorHandle | null>
  setFocused: (id: string | null) => void
  clearSelected: () => void
}

interface BlockCopy {
  /**
   * Copy `ids` with everything under them, or cut them; selected blocks go with
   * the whole selection, which can span the journal's days. A cut of the block
   * being edited leaves the caret at the end of the block before, or in the one
   * after. Whether there was anything to copy.
   */
  copy: (ids: string[], cut: boolean) => Promise<boolean>
  /** `copy` for the block the caret is in. Whether it took the key: not on a blank block with nothing under it. */
  copyAtCaret: (cut: boolean) => boolean
}

export function useBlockCopy({
  pageStore,
  visibleIds,
  rovingEditorRef,
  setFocused,
  clearSelected,
}: BlockCopyParams): BlockCopy {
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
      const { selectedBlockIds } = useBlockStore.getState()
      const pages = ids.every((id) => selectedBlockIds.includes(id))
        ? selectionByPage(pageStore, selectedBlockIds)
        : [{ state, roots: copiedRoots(state, ids) }]
      const roots = pages.flatMap((page) => page.roots)
      if (!cut) return (await copyBlocks(pages.map((page) => page.roots))) !== ''
      return await cutBlocks(pages, () => {
        clearSelected()
        // From the store: a dependency on it would render every row at each move of the caret.
        const { focusedBlockId } = useBlockStore.getState()
        const editor = rovingEditorRef.current
        const gone = new Set(roots.flatMap((id) => [...getDragDescendants(state.blocks, id)]))
        for (const id of roots) gone.add(id)
        if (editor === null || focusedBlockId === null || !gone.has(focusedBlockId)) return
        const at = visibleIds.findIndex((id) => gone.has(id))
        const before = visibleIds[at - 1]
        const next = before ?? visibleIds.find((id) => !gone.has(id)) ?? null
        editor.unmount()
        setFocused(next)
        if (next === null) return
        const content = pageStore.getState().blocksById.get(next)?.content ?? ''
        editor.mount(next, content, before === undefined ? {} : { cursorPlacement: 'end' })
      })
    },
    [pageStore, visibleIds, rovingEditorRef, setFocused, clearSelected],
  )
  const copyAtCaret = useCallback(
    (cut: boolean) => {
      const { focusedBlockId } = useBlockStore.getState()
      if (focusedBlockId === null) return false
      const hasChildren = pageStore.getState().blocks.some((b) => b.parent_id === focusedBlockId)
      if (rovingEditorRef.current?.editor?.isEmpty !== false && !hasChildren) return false
      copy([focusedBlockId], cut).catch(reportCopyFailed)
      return true
    },
    [pageStore, rovingEditorRef, copy],
  )
  // Text highlighted over blocks: `Ctrl+C` or the system's *Copy* takes it, Escape drops it, and a
  // right-click on it keeps the web view's menu, as the block menu acts on whole blocks. The tree
  // of its first block answers: a highlight can span the journal's days.
  useEffect(() => {
    const highlightFrom = (target: EventTarget | null) => {
      const editing = useBlockStore.getState().focusedBlockId !== null
      const blocks = editing || isEditableTarget(target) ? [] : highlightedBlocks()
      return storeOwnsBlock(pageStore, blocks[0]?.block.id ?? null) ? blocks : []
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
      const schema = rovingEditorRef.current?.editor?.schema
      if (schema === undefined || !storeOwnsBlock(pageStore, first.block.id)) return
      e.preventDefault()
      copyHighlight(blocks, schema).catch(reportCopyFailed)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || highlightFrom(e.target).length === 0) return
      e.preventDefault()
      getSelection()?.removeAllRanges()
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
  }, [pageStore, rovingEditorRef])
  return { copy, copyAtCaret }
}
