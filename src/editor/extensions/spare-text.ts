/**
 * A line of spaces at the end of the editor's text that nobody sees, in WebKitGTK only.
 *
 * To WebKit the caret's place counts each button and picture in the editor as a character, and
 * the editor's text has none for them. With a screen reader on, WebKit looks the place up in the
 * text, and past the text's end that ends the page's process (#8272). These come after every
 * caret, so they move no place the reader asks about, and are one line, because a reader asks for
 * a text line by line.
 */

import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { isWebKitGtk } from '@/lib/platform'

/** More than a long page has buttons and pictures. */
const LENGTH = 5000

function draw(): HTMLElement {
  const spare = document.createElement('span')
  // Unselectable, or the text ends in here for the keys too: Ctrl+End would not move.
  spare.className = 'sr-only select-none'
  // For WebKit's places an image is one character, whatever it holds: a place asked about in here
  // becomes the next one on the page, which would be past the text if the spaces counted.
  spare.setAttribute('role', 'img')
  spare.setAttribute('aria-hidden', 'true')
  spare.setAttribute('data-find-skip', '')
  spare.style.whiteSpace = 'pre'
  spare.textContent = ' '.repeat(LENGTH)
  return spare
}

export const SpareText = Extension.create({
  name: 'spareText',
  addProseMirrorPlugins() {
    if (!isWebKitGtk()) return []
    return [
      new Plugin({
        props: {
          decorations: ({ doc }) =>
            DecorationSet.create(doc, [
              Decoration.widget(doc.content.size, draw, { side: 1, key: 'spare-text' }),
            ]),
        },
      }),
    ]
  },
})
