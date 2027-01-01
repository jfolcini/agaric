/**
 * Keeps an Android keyboard open when its Backspace leaves the caret right behind a chip (#8315).
 *
 * After a deletion Chromium puts the caret back by counting the characters before it, a chip's
 * among them, and gets one or two short: into the chip. That text takes no typing, so Chromium
 * closes the keyboard, before the page hears of it. It counts once `input` has been heard, so as
 * many characters of no width, put before the chip there, take the caret instead.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

function padChipBeforeCaret(view: EditorView): void {
  const { selection } = view.state
  const before = selection.empty ? selection.$from.nodeBefore : null
  if (!before || before.isText) return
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
  setTimeout(() => {
    padding.remove()
    // Puts the page's caret where the editor has it, and watches the page again.
    if (!view.isDestroyed && view.hasFocus()) view.focus()
  })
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
              if ((event as InputEvent).inputType === 'deleteContentBackward')
                padChipBeforeCaret(view)
              return false
            },
          },
        },
      }),
    ]
  },
})
