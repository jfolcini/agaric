/**
 * What both editors, a block's and Page mode's, tell ProseMirror about the caret: the room it
 * keeps as it scrolls into view, and where a click beside a line of text puts it.
 */

import { TextSelection } from '@tiptap/pm/state'
import type { EditorProps, EditorView } from '@tiptap/pm/view'

import { onLineOfText } from '@/editor/click-caret'
import {
  caretRoom,
  caretRoomBelow,
  pinnedToolbarCover,
  viewToolbarCover,
} from '@/lib/toolbar-cover'

/** The height of a press on `view`, moved onto the line of text nearest to it. */
export function pressedLine(view: EditorView, event: MouseEvent): number {
  const { clientX: left, clientY } = event
  // Under a cell's text `posAtCoords` answers with the end of its row, next to the row below.
  const cell = (event.target as Element).closest('td, th')
  if (cell !== null) return onLineOfText(cell, clientY)
  const hit = view.posAtCoords({ left, top: clientY })
  if (hit === null) return clientY
  // Between two blocks this is what holds both, so the nearer one's line is found.
  const { node } = view.domAtPos(hit.pos)
  const element = node instanceof Element ? node : node.parentElement
  return onLineOfText(element?.closest('p, h1, h2, h3, h4, h5, h6, pre') ?? node, clientY)
}

/** A click in the padding around a line, or between two, is one on the line's letters at that x. */
function click(view: EditorView, event: MouseEvent): void {
  if (event.detail !== 1 || event.shiftKey || event.ctrlKey || event.metaKey) return
  // On a picture or an equation the click is that node's; one that ends a drag selected something.
  if ((event.target as Element).closest('[contenteditable]') !== view.dom) return
  if (getSelection()?.isCollapsed !== true) return
  const top = pressedLine(view, event)
  const at = top === event.clientY ? null : view.posAtCoords({ left: event.clientX, top })
  if (at === null) return
  const { doc, tr } = view.state
  view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at.pos))))
  // The browser has moved its own caret. Where the editor's was here already, as after an earlier
  // click on the same spot, the transaction changes nothing and leaves the browser's where it is.
  view.focus()
}

export const CARET_PROPS = {
  handleDOMEvents: { click },
  scrollThreshold: {
    get top() {
      return viewToolbarCover() + caretRoom().threshold
    },
    right: 0,
    left: 0,
    get bottom() {
      return pinnedToolbarCover() + caretRoomBelow().threshold
    },
  },
  scrollMargin: {
    get top() {
      return viewToolbarCover() + caretRoom().margin
    },
    right: 5,
    left: 5,
    get bottom() {
      return pinnedToolbarCover() + caretRoomBelow().margin
    },
  },
} satisfies EditorProps
