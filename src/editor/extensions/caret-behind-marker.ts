/**
 * Keeps an Android keyboard open while the caret is right behind text that takes no typing: a chip's
 * (#8315), or what is drawn beside the line's own, as a heading's `# ` or a bullet (#8332).
 *
 * After a deletion, and after a word the keyboard composed, Chromium puts the caret back by
 * counting the characters before it, those included, and lands in them, so it closes the keyboard,
 * before the page hears of it. It counts once the event has been heard, so characters of no width,
 * put at the line's start there, take the caret instead.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** What can come before the timeout. Its handlers ask the page where the caret is. */
const NEXT_INPUT = ['keydown', 'beforeinput', 'compositionstart', 'compositionend']

function padLine(view: EditorView): void {
  // ProseMirror's own, untyped.
  const { domObserver } = view as unknown as {
    domObserver: { flush: () => void; stop: () => void }
  }
  // What ProseMirror has yet to read it would read later, with the caret in the padding.
  domObserver.flush()
  const { empty, $from } = view.state.selection
  if (!empty || !view.hasFocus()) return
  // In text of the line's own there is no node before the caret.
  const { node, offset } = view.domAtPos($from.pos, -1)
  if (!node.childNodes[offset - 1]) return
  const line = view.domAtPos($from.start()).node as HTMLElement
  // More than Chromium can count: each part of an equation can add a line break at either end.
  const characters = line.textContent.length + 2 * line.querySelectorAll('*').length
  const padding = document.createTextNode('\u200B'.repeat(characters))
  // It would read the padding as typed.
  domObserver.stop()
  line.prepend(padding)
  // Chromium has lost the caret at times, and then puts none back.
  getSelection()?.collapse(padding, 0)
  const clear = () => {
    clearTimeout(timeout)
    for (const type of NEXT_INPUT) window.removeEventListener(type, clear, true)
    padding.remove()
    // Puts the page's caret where the editor has it, and watches the page again.
    if (!view.isDestroyed && view.hasFocus()) view.focus()
  }
  const timeout = setTimeout(clear)
  for (const type of NEXT_INPUT) window.addEventListener(type, clear, true)
}

export const CaretBehindMarker = Extension.create({
  name: 'caretBehindMarker',
  // After TipTap's own `input` handler, by which ProseMirror reads the deletion.
  priority: 1,
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            input(view, event) {
              if ((event as InputEvent).inputType === 'deleteContentBackward') padLine(view)
            },
            compositionend: padLine,
          },
        },
      }),
    ]
  },
})
