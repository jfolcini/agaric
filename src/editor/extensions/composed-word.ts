/**
 * What an Android keyboard has to be told of the word it is composing.
 *
 * It holds that word in a copy of its own and sends it whole with each letter. Chromium ends the
 * composition without a word to it when the editor rewrites the text, for a picked entry, an undo
 * or a redraw, and the keyboard can take the caret's move for an echo of its own typing. It then
 * puts the word in again: `go :smi` became `go 🥰smi` (#8304). So a rewritten word restarts it.
 *
 * Its Backspace is Chromium's to carry out, which right behind a chip deletes from the chip's own
 * text, and behind the one character after a chip leaves the caret in the chip, and so the editor.
 * Both are the editor's here.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** Chromium restarts a keyboard whose field changes its `inputmode`; none is a text keyboard too. */
function restartKeyboard({ dom }: EditorView): void {
  if (dom.getAttribute('inputmode') === 'text') dom.removeAttribute('inputmode')
  else dom.setAttribute('inputmode', 'text')
  // Chromium sends none, and ProseMirror would hold the next word for the same composition.
  dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
}

/** Whether the editor did the Backspace: the character, or the chip, before the caret. */
function backspaceAtChip(view: EditorView): boolean {
  const { selection, doc, tr } = view.state
  const before = selection.empty ? selection.$from.nodeBefore : null
  if (!before) return false
  const from = selection.from - before.nodeSize
  const last = Array.from(before.text ?? '').length === 1
  const chip = last ? doc.resolve(from).nodeBefore : before
  if (!chip || chip.isText) return false
  const key = new KeyboardEvent('keydown', { key: 'Backspace' })
  if (!view.someProp('handleKeyDown', (handle) => handle(view, key)))
    view.dispatch(tr.delete(from, selection.from))
  return true
}

export const ComposedWord = Extension.create({
  name: 'composedWord',
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    /** The text node being composed in, as the keyboard last left it. */
    let composed: { node: Text; text: string } | null = null
    let reading: ReturnType<typeof setTimeout> | undefined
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
        props: {
          handleDOMEvents: {
            compositionstart: read,
            compositionupdate: read,
            compositionend: forget,
            beforeinput(view, event) {
              // A field in a chip deletes its own text.
              if (event.inputType !== 'deleteContentBackward' || event.target !== view.dom)
                return false
              if (!backspaceAtChip(view)) return false
              event.preventDefault()
              return true
            },
          },
        },
      }),
    ]
  },
})
