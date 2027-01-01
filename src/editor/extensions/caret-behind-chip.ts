/**
 * Keeps an Android keyboard open while the caret is right behind a chip (#8315).
 *
 * After a deletion, and after a word the keyboard composed, Chromium puts the caret back by
 * counting the characters before it, a chip's among them, and lands in the chip. That text takes
 * no typing, so Chromium closes the keyboard, before the page hears of it. It counts once the
 * event has been heard, so characters of no width, put before the chip there, take the caret
 * instead.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** What can come before the timeout. Its handlers ask the page where the caret is. */
const NEXT_INPUT = ['keydown', 'beforeinput', 'compositionstart', 'compositionend']

function padBeforeChip(view: EditorView): void {
  // ProseMirror's own, untyped.
  const { domObserver } = view as unknown as {
    domObserver: { flush: () => void; stop: () => void }
  }
  // What ProseMirror has yet to read it would read later, with the caret in the padding.
  domObserver.flush()
  const { selection } = view.state
  const before = selection.empty ? selection.$from.nodeBefore : null
  if (!before || before.isText || !view.hasFocus()) return
  let first = view.nodeDOM(selection.from - before.nodeSize) as Node
  // Other chips before it, and the brackets shown around one, take no typing either.
  while (first.previousSibling && first.previousSibling.nodeType !== Node.TEXT_NODE)
    first = first.previousSibling
  const line = first.parentNode as HTMLElement
  // More than Chromium can count: each part of an equation can add a line break at either end.
  const characters = line.textContent.length + 2 * line.querySelectorAll('*').length
  const padding = document.createTextNode('\u200B'.repeat(characters))
  // It would read the padding as typed.
  domObserver.stop()
  line.insertBefore(padding, first)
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

export const CaretBehindChip = Extension.create({
  name: 'caretBehindChip',
  // After TipTap's own `input` handler, by which ProseMirror reads the deletion.
  priority: 1,
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            input(view, event) {
              if ((event as InputEvent).inputType === 'deleteContentBackward') padBeforeChip(view)
            },
            compositionend: padBeforeChip,
          },
        },
      }),
    ]
  },
})
