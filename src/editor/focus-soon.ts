import {
  type Editor,
  type FocusPosition,
  isAndroid,
  isiOS,
  isSafari,
  resolveFocusPosition,
} from '@tiptap/core'

import { focusIsFree } from '@/hooks/useFocusOnClose'

/**
 * What TipTap's `commands.focus(position)` does, but its focus, a frame later, comes not to an
 * editor whose user has gone elsewhere since: a menu that loses the focus closes, and a field its
 * keys. A view that has the focus gets it again: the commit that shows the new block moves the
 * view's DOM into its row, which drops it.
 */
export function focusSoon(editor: Editor, position: FocusPosition = null): void {
  const { state, view } = editor
  const hadFocus = view.hasFocus()
  const selection = resolveFocusPosition(state.doc, position)
  if (selection !== null && !selection.eq(state.selection)) {
    view.dispatch(state.tr.setSelection(selection))
  }
  // A menu's row that asked for this still has the focus until the menu is gone.
  const asker = document.activeElement
  // As TipTap: a frame later is too late on a phone, and WebKit scrolls to the editor's top.
  if (isiOS() || isAndroid()) view.dom.focus()
  else if (isSafari()) view.dom.focus({ preventScroll: true })
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return
    if (!view.hasFocus() && !focusIsFree() && document.activeElement !== asker) return
    view.focus()
    if (!hadFocus || position !== null) editor.commands.scrollIntoView()
  })
}
