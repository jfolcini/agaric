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
 * keys. A box around the editor, as the app focuses its view when a page opens, is not elsewhere.
 * A view that has the focus gets it again: the commit that shows the new block moves the view's DOM
 * into its row, which drops it.
 */
export function focusSoon(editor: Editor, position: FocusPosition = null): void {
  const { view } = editor
  const hadFocus = view.hasFocus()
  // A menu's row that asked for this still has the focus until the menu is gone.
  const asker = document.activeElement
  // As TipTap: a frame later is too late on a phone, and WebKit scrolls to the editor's top.
  if (isiOS() || isAndroid()) view.dom.focus()
  else if (isSafari()) view.dom.focus({ preventScroll: true })
  const { state } = editor
  const selection = resolveFocusPosition(state.doc, position)
  if (selection !== null) view.dispatch(state.tr.setSelection(selection))
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return
    const active = document.activeElement
    const elsewhere = !focusIsFree() && active !== asker && !active?.contains(view.dom)
    if (!view.hasFocus() && elsewhere) return
    view.focus()
    if (!hadFocus || position !== null) editor.commands.scrollIntoView()
  })
}
