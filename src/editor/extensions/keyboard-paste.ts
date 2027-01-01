/**
 * An on-screen keyboard puts what its own clipboard holds into the text as it puts a typed word
 * there. Several lines are pasted instead, through the paste each editor has: the web view would
 * break the line for them, and ProseMirror lose the caret by as many characters as there are breaks.
 */

import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

import { pasteData } from '@/editor/pasted-input'
import { keyboardPaste } from '@/lib/clipboard'

export const KeyboardPaste = Extension.create({
  name: 'keyboardPaste',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            beforeinput(view, event) {
              // A field inside the text, such as a formula's, takes its own.
              const pasted = event.target === view.dom ? keyboardPaste(event) : null
              if (pasted === null) return false
              event.preventDefault()
              pasteData(view.dom, pasted)
              return true
            },
          },
        },
      }),
    ]
  },
})
