/**
 * What an Android keyboard has to be told of the word it is composing.
 *
 * It holds that word in a copy of its own and sends it whole with each letter. Chromium ends the
 * composition without a word to it when the editor rewrites the text, for a picked entry, an undo
 * or a redraw, and the keyboard can take the caret's move for an echo of its own typing. It then
 * puts the word in again: `go :smi` became `go 🥰smi` (#8304). So a rewritten word restarts it.
 *
 * Its Backspace takes one character off the text it reads, which right behind a chip is the chip's
 * own (`chip-edges.ts`). That is a Backspace in the editor.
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

/** Deletes what is before the caret as the Backspace key does, which no keymap does for every chip. */
function backspace(view: EditorView): boolean {
  const { selection, tr } = view.state
  const before = selection.empty ? selection.$from.nodeBefore : null
  if (!before || before.isText) return false
  const key = new KeyboardEvent('keydown', { key: 'Backspace' })
  if (!view.someProp('handleKeyDown', (handle) => handle(view, key)))
    view.dispatch(tr.delete(selection.from - before.nodeSize, selection.from))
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
              if (event.inputType !== 'deleteContentBackward' || event.target !== view.dom)
                return false
              const at = getSelection()?.focusNode
              const chip = (at instanceof Element ? at : at?.parentElement)?.closest(
                '[contenteditable="false"]',
              )
              if (!chip || !view.dom.contains(chip) || !backspace(view)) return false
              event.preventDefault()
              return true
            },
          },
        },
      }),
    ]
  },
})
