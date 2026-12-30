/**
 * usePageBrowserKeyboard — document-level keyboard handling for the
 * Pages view.
 *
 * Two listeners, both skipping events that originate inside a typing
 * surface (INPUT / SELECT / TEXTAREA):
 *
 *  - List navigation: delegates to `useListKeyboardNavigation`'s handler
 *    (arrows / Home / End / PageUp / PageDown, and Enter to open the
 *    cursor's page), calling `preventDefault` when the handler reports it
 *    consumed the key. Space selects the cursor's page.
 * Batch selection (#81 / mirroring `useTrashListShortcuts`):
 *    Cmd/Ctrl+A selects every visible page, Escape clears the selection.
 *    Escape is gated on a non-empty selection so it doesn't swallow the
 *    key for other consumers (e.g. closing the create form) when nothing
 *    is selected.
 */

import { type RefObject, useEffect } from 'react'

import { pressesFocusedControl } from '@/hooks/useListKeyboardNavigation'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'

interface UsePageBrowserKeyboardParams {
  /** Returns `true` when the navigation handler consumed the key. */
  navHandleKeyDown: (e: KeyboardEvent) => boolean
  /** The list container, which gates Enter, Space and overlay keys (`pressesFocusedControl`). */
  listRef: RefObject<HTMLElement | null>
  /** Selects the cursor's page or takes it out; `false` where the cursor is on no page. */
  toggleCursorPage: () => boolean
  selectAllPages: () => void
  clearMultiSelection: () => void
  multiSelectedSize: number
}

export function usePageBrowserKeyboard({
  navHandleKeyDown,
  listRef,
  toggleCursorPage,
  selectAllPages,
  clearMultiSelection,
  multiSelectedSize,
}: UsePageBrowserKeyboardParams): void {
  // Document-level keydown: skip if user is typing in input/select/textarea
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
      const toggled = matchesShortcutBinding(e, 'listToggleSelection') && toggleCursorPage()
      if (toggled || navHandleKeyDown(e)) {
        e.preventDefault()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [navHandleKeyDown, toggleCursorPage, listRef])

  // #81 / document-level batch-selection shortcuts, mirroring
  // the `useTrashListShortcuts` precedent: Cmd/Ctrl+A selects every
  // visible page, Escape clears the selection. Gated on a non-empty
  // selection for Escape so it doesn't swallow the key for other consumers
  // (e.g. closing the create form) when nothing is selected.
  useEffect(() => {
    function handleSelectionKeys(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA'
      )
        return
      if (pressesFocusedControl(e, listRef.current)) return
      if ((e.ctrlKey || e.metaKey) && chordKey(e).toLowerCase() === 'a') {
        e.preventDefault()
        selectAllPages()
        return
      }
      if (e.key === 'Escape' && multiSelectedSize > 0) {
        e.preventDefault()
        clearMultiSelection()
      }
    }
    document.addEventListener('keydown', handleSelectionKeys)
    return () => document.removeEventListener('keydown', handleSelectionKeys)
  }, [selectAllPages, clearMultiSelection, multiSelectedSize, listRef])
}
