/** Copying and cutting blocks of one tree: by the keys with only the caret in a block, the menu and the bar. */

import { type RefObject, useCallback } from 'react'
import type { StoreApi } from 'zustand'

import {
  copiedRoots,
  copyBlocks,
  cutBlocks,
  reportCopyFailed,
  selectionByPage,
} from '@/components/block-tree/copy-blocks'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { getDragDescendants } from '@/lib/tree-utils'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'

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
  return { copy, copyAtCaret }
}
