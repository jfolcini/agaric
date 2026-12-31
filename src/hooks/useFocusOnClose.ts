import type { TiptapEditorHTMLElement } from '@tiptap/react'
import { useEffect, useEffectEvent } from 'react'

import { isEditableTarget } from '@/lib/keyboard-config/match'
import { OPEN_OVERLAY_SELECTOR } from '@/lib/overlay-events'
import { focusEndOf } from '@/lib/page-title-focus'

/** Whether nothing has the focus, or only an overlay that is playing its exit. */
export function focusIsFree(): boolean {
  const active = document.activeElement
  return (
    active === null ||
    active === document.body ||
    active.closest('[role$="dialog"][data-state="closed"]') !== null
  )
}

/**
 * Whether the user types in a field or chooses in an open menu or dialog. An editor that comes late
 * leaves that focus alone: the field would lose its keys, and a menu that loses the focus closes.
 */
export function focusIsInUse(): boolean {
  const active = document.activeElement
  return (
    !focusIsFree() && (isEditableTarget(active) || active?.closest(OPEN_OVERLAY_SELECTOR) != null)
  )
}

/**
 * Give `element` the focus. The browser's own `focus()` puts an editor's caret at its start, where
 * the next keys go until ProseMirror moves it back 20 ms later. Without a scroll: page mode's box is
 * its whole text, whose top the browser would go to.
 */
export function giveFocusTo(element: HTMLElement): void {
  const { editor } = element as TiptapEditorHTMLElement
  if (editor && !editor.isDestroyed) editor.view.focus()
  // The browser puts the caret of a page's title at its start.
  else if (element.matches('h1 [role="textbox"]')) focusEndOf(element)
  else element.focus({ preventScroll: true })
}

/** So that the next key is the app's, not the closing overlay's. */
function dropFocus(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

/**
 * Calls `giveBack` as `open` turns false, unless the close moved the focus
 * itself. Radix does so only once the exit has ended, and the keys pressed until
 * then would go to the closing overlay. A task later, as Radix waits too: what
 * the close opens takes its focus first.
 */
export function useFocusOnClose(open: boolean, giveBack: () => void = dropFocus): void {
  const onClosed = useEffectEvent(() => {
    if (focusIsFree()) giveBack()
  })
  useEffect(() => {
    if (open) return
    const id = setTimeout(onClosed)
    return () => clearTimeout(id)
  }, [open])
}
