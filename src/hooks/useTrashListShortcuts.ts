/**
 * useTrashListShortcuts — document-level keyboard handling for the
 * trash listbox.
 *
 * Combines (1) generic list navigation via the supplied
 * useListKeyboardNavigation handler (Arrow / Home / End / PageUp /
 * PageDown), (2) Space toggle, Ctrl/Cmd+A select-all, Escape clear,
 * And (3) Shift+R, which restores the selection or, with none, the row under
 * the cursor, and Shift+Delete / Shift+Backspace, which purge a selection. Extracted from TrashView for
 *.
 */

import { type RefObject, useEffect } from 'react'

import { isListCursorShown, pressesFocusedControl } from '@/hooks/useListKeyboardNavigation'
import type { BlockRow } from '@/lib/bindings'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'

export interface UseTrashListShortcutsOptions {
  /** The list container, which gates Space and overlay keys (`pressesFocusedControl`). */
  listRef: RefObject<HTMLElement | null>
  blocks: BlockRow[]
  focusedIndex: number
  selectedSize: number
  navHandleKeyDown: (e: KeyboardEvent) => boolean
  toggleSelection: (id: string) => void
  selectAll: () => void
  clearSelection: () => void
  requestBatchRestore: () => void
  restoreRow: (block: BlockRow) => void
  requestBatchPurge: () => void
}

export function useTrashListShortcuts({
  listRef,
  blocks,
  focusedIndex,
  selectedSize,
  navHandleKeyDown,
  toggleSelection,
  selectAll,
  clearSelection,
  requestBatchRestore,
  restoreRow,
  requestBatchPurge,
}: UseTrashListShortcutsOptions): void {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA'
      )
        return
      if (pressesFocusedControl(e, listRef.current)) return

      // Delegate to list keyboard navigation (ArrowUp/Down, Home/End, PageUp/Down)
      if (navHandleKeyDown(e)) {
        e.preventDefault()
        return
      }

      // Space — toggle focused item
      if (matchesShortcutBinding(e, 'listToggleSelection') && focusedIndex >= 0) {
        const block = blocks[focusedIndex]
        if (block) {
          e.preventDefault()
          toggleSelection(block.id)
        }
        return
      }

      // Ctrl/Cmd+A — select all visible
      if (matchesShortcutBinding(e, 'listSelectAll')) {
        e.preventDefault()
        selectAll()
        return
      }

      // Escape — clear selection
      if (matchesShortcutBinding(e, 'listClearSelection') && selectedSize > 0) {
        e.preventDefault()
        clearSelection()
        return
      }

      // A helper, so this effect stays under oxlint's eslint/complexity ceiling.
      tryRestoreOrPurge(e)
    }

    // Shift+R restores the selection (gated by the >5 confirm), Shift+Delete
    // purges it (always gated). Plain R / Delete are intentionally unbound to
    // avoid hijacking single-key navigation.
    function tryRestoreOrPurge(e: KeyboardEvent) {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
      if (chordKey(e).toLowerCase() === 'r') {
        const row = blocks[focusedIndex]
        if (selectedSize > 0) requestBatchRestore()
        else if (row && isListCursorShown() && !e.repeat) restoreRow(row)
        else return
        e.preventDefault()
        return
      }
      if (selectedSize > 0 && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        requestBatchPurge()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [
    listRef,
    navHandleKeyDown,
    focusedIndex,
    blocks,
    toggleSelection,
    selectAll,
    selectedSize,
    clearSelection,
    requestBatchRestore,
    restoreRow,
    requestBatchPurge,
  ])
}
