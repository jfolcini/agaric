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
import { composeOverHighlight, typedBy } from '@/components/block-tree/highlight-type'
import { pasteAtCaret } from '@/components/block-tree/paste-into-block'
import { rowsIn } from '@/components/block-tree/use-block-drag-select'
import { keepTypedDuringPaste, startTypeAhead, typeInto } from '@/editor/type-ahead'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { copyInFlight, holdPastesUntil } from '@/lib/copy-in-flight'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { markTreeInteracted } from '@/lib/last-interacted-tree'
import { getDragDescendants } from '@/lib/tree-utils'
import type { MountedIds } from '@/lib/zoom-scope'
import { isPageCovered } from '@/stores/back-handlers'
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
  /**
   * What pastes over the text highlighted over blocks, if this tree answers for it and `target` is
   * not a field; null for none.
   */
  pasteOver: (target: EventTarget | null) => ((clipboard: DataTransfer) => Promise<void>) | null
}

/** Of `shown`, the block before the first of `gone`, or else the first that stays. */
function beside(shown: readonly string[], gone: ReadonlySet<string>) {
  const before = shown[shown.findIndex((id) => gone.has(id)) - 1]
  return { before, next: before ?? shown.find((id) => !gone.has(id)) ?? null }
}

/** Whether a key on `target` is for the text highlighted over blocks: not one on a menu or a button. */
function isForHighlight(target: EventTarget | null): boolean {
  const selection = getSelection()
  if (isPageCovered() || !(target instanceof Element) || !selection?.rangeCount) return false
  return (
    target.contains(selection.getRangeAt(0).commonAncestorContainer) ||
    target.matches('[data-block-id]')
  )
}

/** The ends of what is highlighted, to tell whether a press changed it. */
function highlightEnds(): readonly unknown[] {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection() as Selection
  return [anchorNode, anchorOffset, focusNode, focusOffset]
}

export function useBlockCopy({
  pageStore,
  visibleIds,
  rovingEditorRef,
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
  // Ticked blocks come before a highlight. The tree of its first block answers: a highlight can
  // span the journal's days.
  const highlightFrom = useCallback(
    (target: EventTarget | null) => {
      if (useBlockStore.getState().selectedBlockIds.length > 0) return []
      const blocks = isEditableTarget(target) ? [] : highlightedBlocks()
      const schema = rovingEditorRef.current?.editor?.schema
      // Less a first one that is only touched, which can be the last of the day before.
      const [first] = schema === undefined ? blocks : highlightedParts(blocks, schema)
      return storeOwnsBlock(pageStore, first?.block.id ?? null) ? blocks : []
    },
    [pageStore, rovingEditorRef],
  )
  /** Remove `blocks`' highlight for `replacement`. What is typed meanwhile goes to the caret after. */
  const remove = useCallback(
    async (
      blocks: ReturnType<typeof highlightedBlocks>,
      schema: Schema,
      replacement?: Parameters<typeof removeHighlight>[3],
      ahead = startTypeAhead(),
    ): Promise<void> => {
      const editor = rovingEditorRef.current
      let put = false
      const pastes = typeof replacement === 'function'
      let typedInPaste = (): string => ''
      if (!pastes) ahead.handOver()
      // It may leave no caret in the day, and no other day's undo brings it back.
      markTreeInteracted(pageStore)
      const saved = await removeHighlight(
        blocks,
        schema,
        (at) => {
          put = true
          if ('id' in at) {
            editor?.mount(at.id, at.content)
            flushSync(() => setFocused(at.id))
            editor?.editor?.commands.setTextSelection(at.pos)
          } else flushSync(() => putCaretBeside(at))
          // The commit moves the editor into its row, which drops its focus.
          const view = editor?.editor?.view
          view?.focus()
          if (view === undefined || !pastes) return
          const before = ahead.drop()
          const kept = keepTypedDuringPaste(view)
          typedInPaste = () => before + kept()
        },
        replacement,
      )
      if (!put) ahead.drop()
      const typed = typedInPaste()
      if (typed !== '' && editor?.editor && editor.activeBlockId !== null)
        typeInto(editor.editor.view, typed)
      // The store has the old text again: what the editor shows must not be saved over it.
      const { focusedBlockId } = useBlockStore.getState()
      if (saved || !blocks.some(({ block }) => block.id === focusedBlockId)) return
      editor?.unmount()
      setFocused(null)
    },
    [pageStore, rovingEditorRef, setFocused, putCaretBeside],
  )
  const pasteOver = useCallback(
    (target: EventTarget | null) => {
      // A paste's own target is in the highlight, whatever has the focus.
      const blocks = isForHighlight(document.activeElement) ? highlightFrom(target) : []
      const schema = rovingEditorRef.current?.editor?.schema
      if (blocks.length === 0 || schema === undefined) return null
      return (clipboardData: DataTransfer) =>
        remove(blocks, schema, () => pasteAtCaret(() => rovingEditorRef.current, clipboardData))
    },
    [rovingEditorRef, highlightFrom, remove],
  )
  // Text highlighted over blocks: `Ctrl+C` or the system's *Copy* takes it, `Ctrl+X`, Delete and
  // Backspace remove it, what is typed or composed replaces it, Escape drops it, and a right-click
  // on it keeps the web view's menu, as the block menu acts on whole blocks.
  useEffect(() => {
    let stopComposing: (() => void) | undefined
    const typeOver = (blocks: ReturnType<typeof highlightedBlocks>, text: string) => {
      const schema = rovingEditorRef.current?.editor?.schema
      if (blocks.length > 0 && schema !== undefined) void remove(blocks, schema, text)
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
      const cut = matchesShortcutBinding(e, 'cutBlocks')
      const removes = cut || e.key === 'Delete' || e.key === 'Backspace'
      const typed = typedBy(e)
      if ((!removes && e.key !== 'Escape' && typed === null) || e.defaultPrevented) return
      const blocks = highlightFrom(e.target)
      if (blocks.length === 0 || !isForHighlight(e.target)) return
      e.preventDefault()
      if (typed !== null) {
        // It is no shortcut of the app's here, as in any text.
        e.stopImmediatePropagation()
        typeOver(blocks, typed)
        return
      }
      if (!removes) getSelection()?.removeAllRanges()
      const schema = rovingEditorRef.current?.editor?.schema
      // A cut under way removes this highlight once it is copied.
      if (!removes || schema === undefined || copyInFlight() !== null) return
      if (!cut) {
        void remove(blocks, schema)
        return
      }
      const ahead = startTypeAhead()
      const cutIt = async () => {
        try {
          await copyHighlight(blocks, schema)
        } catch (err) {
          ahead.drop()
          throw err
        }
        await remove(blocks, schema, undefined, ahead)
      }
      holdPastesUntil(cutIt()).catch(reportCopyFailed)
    }
    const onContextMenu = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.target.closest('.block-static') === null) return
      // In one block it is the word a right-click selects on macOS.
      if (highlightFrom(e.target).length > 1) e.stopPropagation()
    }
    // Before the press itself changes it, but once `pointerdown` has dropped an old highlight.
    let endsBefore: readonly unknown[] = []
    const onMouseDown = () => {
      endsBefore = highlightEnds()
    }
    // Only the drag that made the highlight: a press on a button keeps its focus, and a right-click
    // its menu.
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      if (highlightEnds().every((end, i) => end === endsBefore[i])) return
      if (highlightFrom(e.target).length < 2) return
      stopComposing = composeOverHighlight((text) => typeOver(highlightFrom(null), text))
    }
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('copy', onCopy)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('contextmenu', onContextMenu, true)
    return () => {
      stopComposing?.()
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('contextmenu', onContextMenu, true)
    }
  }, [pageStore, rovingEditorRef, highlightFrom, remove])
  return { copy, copyAtCaret, pasteOver }
}
