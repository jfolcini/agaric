/**
 * The webview's own context menu, whose *Reload* starts the app again and whose *Back* leaves
 * it. The app shows it only where it holds something for the user: in a text field or the
 * editor (Paste), on selected text (Copy) and on a picture or a recording (Copy image, Save).
 */

import type React from 'react'

import { isEditableTarget } from '@/lib/keyboard-config/match'

/** Whether the selected text is under the pointer: beside it the webview offers *Reload* again. */
function isOnSelection({ clientX, clientY }: MouseEvent): boolean {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  return [...selection.getRangeAt(0).getClientRects()].some(
    ({ left, right, top, bottom }) =>
      clientX >= left && clientX <= right && clientY >= top && clientY <= bottom,
  )
}

/**
 * Hears every `contextmenu` that reaches the document: one stopped on its way there goes
 * through `stopContextMenu`. A menu of the app's own has prevented the event already.
 */
export function withholdBrowserMenu(event: MouseEvent): void {
  const target = event.target as Element
  if (isEditableTarget(target) || target.closest('img, audio, video') || isOnSelection(event))
    return
  event.preventDefault()
}

/** An `onContextMenu` for what lies in a row or a block but is not part of it. */
export function stopContextMenu(event: React.MouseEvent): void {
  event.stopPropagation()
  withholdBrowserMenu(event.nativeEvent)
}
