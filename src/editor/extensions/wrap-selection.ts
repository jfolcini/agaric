/**
 * A Markdown sign typed over selected words formats them, as in Obsidian and Logseq, where it would
 * replace them. The words stay selected, so the same sign again goes on to what two or three of it
 * mean: `*` is italic, `**` bold, `***` both. One `[` replaces the words, as any letter does; a second
 * brings them back behind `[[`, which opens the page picker on them. Each press stands in for the
 * one before it, so one undo gives the words back.
 */

import { Extension } from '@tiptap/core'
import { closeHistory, undo } from '@tiptap/pm/history'
import {
  type EditorState,
  Plugin,
  type Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'

const EMPHASIS = [['italic'], ['bold'], ['bold', 'italic']]

/** The marks a sign puts on, by how many of it were typed; more of it than that changes nothing. */
const MARKS_OF: Readonly<Record<string, ReadonlyArray<readonly string[]>>> = {
  '*': EMPHASIS,
  _: EMPHASIS,
  '`': [['code']],
  '~': [['strike']],
  '=': [['highlight']],
}

/** The selection; for Ctrl+A, which selects around the text too, all of the text. */
function selectedText({ selection, doc }: EditorState): Selection {
  if (selection.from > 0 || selection.to < doc.content.size || 'node' in selection) return selection
  const { from } = TextSelection.atStart(doc)
  return TextSelection.create(doc, from, TextSelection.atEnd(doc).to)
}

/** What the selection holds without the spaces at its ends, in one block of text, or null. */
function selectedWords(state: EditorState): { from: number; to: number } | null {
  const selection = selectedText(state)
  const { $from, $to } = selection
  if (selection.empty || !('$cursor' in selection) || !$from.sameParent($to)) return null
  if ($from.parent.type.spec.code) return null
  const text = state.doc.textBetween(selection.from, selection.to, undefined, '\uFFFC')
  const from = selection.from + text.length - text.trimStart().length
  const to = selection.to - (text.length - text.trimEnd().length)
  return from < to ? { from, to } : null
}

/** Whether all from `from` to `to` is inline code, where a sign is a sign. */
function isCode({ doc }: EditorState, from: number, to: number): boolean {
  let code = true
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && !node.marks.some((mark) => mark.type.name === 'code')) code = false
  })
  return code
}

/** `sign` typed for the `times`th time over the words `from` to `to`, or null where it is just text. */
function wrapped(
  state: EditorState,
  { from, to }: { from: number; to: number },
  sign: string,
  times: number,
): Transaction | null {
  const { tr, schema, doc } = state
  if (sign !== '`' && isCode(state, from, to)) return null
  if (sign === '[') {
    if (times === 1) {
      const all = selectedText(state)
      tr.insertText('[', all.from, all.to)
      return tr.setSelection(TextSelection.create(tr.doc, all.from + 1))
    }
    tr.insertText('[[', from)
    return tr.setSelection(TextSelection.create(tr.doc, to + 2))
  }
  const names = MARKS_OF[sign]?.[times - 1]
  if (names === undefined) return null
  for (const name of names) {
    const mark = schema.marks[name]
    // Words that have it keep it as it is: a highlight has a colour.
    doc.nodesBetween(from, to, (node, pos) => {
      if (mark === undefined || !node.isInline || mark.isInSet(node.marks)) return
      tr.addMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), mark.create())
    })
  }
  return tr
}

export const WrapSelection = Extension.create({
  name: 'wrapSelection',
  // Ahead of the input rules.
  priority: 1002,

  addProseMirrorPlugins() {
    // What the last sign typed left, and whether that changed the text or it had the mark before.
    let last: { sign: string; times: number; state: EditorState; changed: boolean } | null = null
    return [
      new Plugin({
        props: {
          handleTextInput(view, from, to, text) {
            // A dead key's sign is on its way to a letter: `~` and a make ã.
            if (view.composing) return false
            const { selection, doc } = view.state
            if (from !== selection.from || to !== selection.to) return false
            const before = last
            const again =
              before?.sign === text &&
              before.state.doc === doc &&
              before.state.selection.eq(selection)
            const times = again ? before.times + 1 : 1
            if (again && times > (MARKS_OF[text]?.length ?? 2)) return true
            last = null
            if (again && before.changed) undo(view.state, view.dispatch)
            const words = selectedWords(view.state)
            const tr = words === null ? null : wrapped(view.state, words, text, times)
            if (tr === null) return false
            const changed = !tr.doc.eq(view.state.doc)
            if (changed) {
              view.dispatch(closeHistory(tr).scrollIntoView())
              // What is typed next is a step of its own.
              view.dispatch(closeHistory(view.state.tr))
            }
            last = { sign: text, times, state: view.state, changed }
            return true
          },
        },
      }),
    ]
  },
})
