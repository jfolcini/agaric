/**
 * Android's Chrome reports no usable keydown for Enter, so ProseMirror passes
 * over it and Shift+Enter on a connected keyboard reached no shortcut: the
 * browser put a break of its own into the text. Its `beforeinput` says what was
 * meant; it is answered as the key is. No `readDomSelection` first: ProseMirror
 * takes a caret that moved just after Android's Enter for that Enter, and runs it.
 */

import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

export const ShiftEnterInput = Extension.create({
  name: 'shiftEnterInput',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            beforeinput(view, event) {
              if (event.inputType !== 'insertLineBreak' || event.isComposing) return false
              const key = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true })
              if (!view.someProp('handleKeyDown', (handle) => handle(view, key))) return false
              event.preventDefault()
              return true
            },
          },
        },
      }),
    ]
  },
})
