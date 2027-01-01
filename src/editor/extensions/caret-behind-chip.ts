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

/** Puts the padding in, and returns what takes it out again. */
function padBeforeChip(view: EditorView): (() => void) | undefined {
  const { selection } = view.state
  const before = selection.empty ? selection.$from.nodeBefore : null
  if (!before || before.isText || !view.hasFocus()) return undefined
  let first = view.nodeDOM(selection.from - before.nodeSize) as Node
  // Other chips before it, and the brackets shown around one, take no typing either.
  while (first.previousSibling && first.previousSibling.nodeType !== Node.TEXT_NODE)
    first = first.previousSibling
  const line = first.parentNode as HTMLElement
  // More than Chromium can count: each part of an equation can add a line break at either end.
  const characters = line.textContent.length + 2 * line.querySelectorAll('*').length
  const padding = document.createTextNode('\u200B'.repeat(characters))
  // ProseMirror's own, untyped. It would read the padding as typed.
  ;(view as unknown as { domObserver: { stop: () => void } }).domObserver.stop()
  line.insertBefore(padding, first)
  // Chromium has lost the caret at times, and then puts none back.
  getSelection()?.collapse(padding, 0)
  return () => {
    padding.remove()
    // Puts the page's caret where the editor has it, and watches the page again.
    if (!view.isDestroyed && view.hasFocus()) view.focus()
  }
}

export const CaretBehindChip = Extension.create({
  name: 'caretBehindChip',
  // After TipTap's own `input` handler, by which ProseMirror reads the deletion.
  priority: 1,
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    let removePadding: (() => void) | undefined
    const clear = () => {
      removePadding?.()
      removePadding = undefined
      return false
    }
    const pad = (view: EditorView) => {
      clear()
      removePadding = padBeforeChip(view)
      setTimeout(clear)
      return false
    }
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            input: (view, event) =>
              (event as InputEvent).inputType === 'deleteContentBackward' && pad(view),
            compositionend: pad,
            // The next letter can come before the timeout, and would go into the padding.
            keydown: clear,
          },
        },
      }),
    ]
  },
})
