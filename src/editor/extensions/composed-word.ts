/**
 * What an Android keyboard has to be told of the word it is composing.
 *
 * It holds that word in a copy of its own and sends it whole with each letter. Chromium ends the
 * composition without a word to it when the editor rewrites the text, for a picked entry, an undo
 * or a redraw, and the keyboard can take the caret's move for an echo of its own typing. It then
 * puts the word in again: `go :smi` became `go 🥰smi` (#8304). So a rewritten word restarts it.
 * It then takes up the word the caret touches, which must not rewrite that word, or it restarts
 * without end.
 *
 * Chromium also counts a chip's text (`chip-edges.ts`) as the line's. Its Backspace behind a chip
 * deletes from that text, so the editor takes the chip. And after an edit it can put the caret in
 * that text, which selected the chip for the next letter to replace; the caret stays beside it.
 */

import { Extension, isAndroid } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { restartKeyboard } from '@/editor/restart-keyboard'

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

/**
 * Keeps ProseMirror from redrawing the word before the caret as a composition takes it up. It does
 * so where typing carries other marks than that word, as behind a bold one, to put the caret in
 * those marks; the next letter gets them as it is read.
 */
function takeUpWord(view: EditorView): void {
  const { selection, storedMarks } = view.state
  const before = selection.empty ? selection.$from.nodeBefore?.text : null
  if (!storedMarks || !before || /\s$/.test(before)) return
  // ProseMirror's own, untyped: it redraws only where no composition runs yet.
  const { input } = view as unknown as { input: { composing: boolean } }
  input.composing = true
}

/** Whether a mark's element around `node` holds more than it. */
function sharesMark(node: Node): boolean {
  // ProseMirror's own, untyped: an element of a block has a `node`, one of a mark has none.
  const parent = node.parentNode as (Node & { pmViewDesc?: { node?: unknown } }) | null
  if (!parent || parent.pmViewDesc?.node) return false
  return parent.childNodes.length > 1 || sharesMark(parent)
}

/** The word a letter is composed into, if it is in several texts of one mark's element. */
function wordInPieces(event: InputEvent): StaticRange | null {
  if (event.inputType !== 'insertCompositionText') return null
  const [word] = event.getTargetRanges()
  if (!word || word.startContainer === word.endContainer) return null
  // Either end: at the end of a link Chromium can put a letter, and so the word's end, behind it.
  return sharesMark(word.startContainer) || sharesMark(word.endContainer) ? word : null
}

/**
 * ProseMirror keeps the text being composed out of a redraw by taking the texts beside it out of the
 * mark's element they share, to draw them anew. Of a word in pieces, as a half-bold one in a link is,
 * Chromium then no longer counts them to the word, and it came twice (#8346). Such a word is left to
 * the redraw, which changes nothing for a letter added.
 */
function keepWordWhole(view: EditorView, isInPieces: () => boolean): void {
  // ProseMirror's own, untyped: the text it keeps, set before each redraw.
  const { input } = view as unknown as { input: { compositionNode: Node | null } }
  let kept = input.compositionNode
  Object.defineProperty(input, 'compositionNode', {
    get: () => kept,
    set: (node: Node | null) => {
      kept = isInPieces() ? null : node
    },
  })
}

/** Whether the page's caret is in a chip's own text. */
const isCaretInChip = () =>
  getSelection()?.focusNode?.parentElement?.closest('.ProseMirror [contenteditable="false"]') !=
  null

export const ComposedWord = Extension.create({
  name: 'composedWord',
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    let inPieces: StaticRange | null = null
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
    // ProseMirror takes a composition at rest for over, and the next letter for a new one.
    const compose = (view: EditorView) => {
      takeUpWord(view)
      return read()
    }
    return [
      new Plugin({
        view: (editorView) => {
          keepWordWhole(editorView, () => inPieces !== null)
          return {
            update(view) {
              const isRewritten =
                composed && !(composed.node.isConnected && composed.node.data === composed.text)
              // A letter deleted from a word in pieces can have the whole line drawn anew.
              const isRedrawn =
                inPieces &&
                !(inPieces.startContainer.isConnected && inPieces.endContainer.isConnected)
              if (!isRewritten && !isRedrawn) return
              inPieces = null
              forget()
              restartKeyboard(view)
            },
            destroy: forget,
          }
        },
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
            compositionstart: compose,
            compositionupdate: compose,
            compositionend() {
              inPieces = null
              return forget()
            },
            keydown: pressed,
            mousedown: pressed,
            beforeinput(view, event) {
              edited = true
              inPieces = wordInPieces(event)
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
