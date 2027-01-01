/**
 * What an Android keyboard has to be told of the word it is composing.
 *
 * It holds that word in a copy of its own and sends it whole with each letter. Chromium ends the
 * composition without a word to it when the editor rewrites the text, for a picked entry, an undo
 * or a redraw, and the keyboard can take the caret's move for an echo of its own typing. It then
 * puts the word in again: `go :smi` became `go 🥰smi` (#8304). So a rewritten word restarts it.
 *
 * Chromium also counts a chip's text (`chip-edges.ts`) as the line's. Its Backspace behind a chip
 * deletes from that text, so the editor takes the chip. And after an edit it can put the caret in
 * that text, which selected the chip for the next letter to replace; the caret stays beside it.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** Chromium restarts a keyboard whose field changes its `inputmode`; none is a text keyboard too. */
export function restartKeyboard({ dom }: EditorView): void {
  if (dom.getAttribute('inputmode') === 'text') dom.removeAttribute('inputmode')
  else dom.setAttribute('inputmode', 'text')
  // Chromium sends none, and ProseMirror would hold the next word for the same composition.
  dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
}

/** Deletes the chip before the caret as the Backspace key does; whether there is one. */
function deleteChip(view: EditorView): boolean {
  const { selection, tr } = view.state
  const chip = selection.empty ? selection.$from.nodeBefore : null
  if (!chip || chip.isText) return false
  const key = new KeyboardEvent('keydown', { key: 'Backspace' })
  if (!view.someProp('handleKeyDown', (handle) => handle(view, key)))
    view.dispatch(tr.delete(selection.from - chip.nodeSize, selection.from))
  return true
}

/** Whether the page's caret is in a chip's own text. */
const isCaretInChip = () =>
  getSelection()?.focusNode?.parentElement?.closest('.ProseMirror [contenteditable="false"]') !=
  null

export const ComposedWord = Extension.create({
  name: 'composedWord',
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    /** The text node being composed in, as the keyboard last left it. */
    let composed: { node: Text; text: string } | null = null
    let reading: ReturnType<typeof setTimeout> | undefined
    /** From an edit to the next key or press: only those select a chip on purpose. */
    let edited = false
    const pressed = () => {
      edited = false
      return false
    }
    const forget = () => {
      clearTimeout(reading)
      composed = null
      return false
    }
    // Once the events of a letter are over, and ProseMirror has read it.
    const read = () => {
      forget()
      reading = setTimeout(() => {
        const node = getSelection()?.focusNode
        if (node?.nodeType === Node.TEXT_NODE)
          composed = { node: node as Text, text: (node as Text).data }
      })
      return false
    }
    return [
      new Plugin({
        view: () => ({
          update(view) {
            if (!composed || (composed.node.isConnected && composed.node.data === composed.text))
              return
            forget()
            restartKeyboard(view)
          },
          destroy: forget,
        }),
        appendTransaction(_trs, old, { selection, tr }) {
          const caret = old.selection.empty ? old.selection.from : -1
          const beside = caret === selection.from || caret === selection.to
          if (!edited || !beside || !('node' in selection) || !isCaretInChip()) return null
          // Once: the keyboard's own way of moving the caret, sent after, is no edit's.
          edited = false
          return tr.setSelection(TextSelection.create(tr.doc, caret))
        },
        props: {
          handleDOMEvents: {
            compositionstart: read,
            compositionupdate: read,
            compositionend: forget,
            keydown: pressed,
            mousedown: pressed,
            beforeinput(view, event) {
              edited = true
              if (event.inputType === 'deleteContentBackward' && deleteChip(view)) {
                event.preventDefault()
                return true
              }
              // A connected keyboard's letter rewrites nothing: Chromium still holds the word, and a
              // keyboard started again would put its next one in the word's place. Its Enter can
              // pick an entry, which does rewrite it.
              if (composed && event.inputType !== 'insertParagraph') read()
              return false
            },
          },
        },
      }),
    ]
  },
})
