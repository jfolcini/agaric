/**
 * What the mark commands do with the caret inside a word: they format the word, as Word, Google
 * Docs and Obsidian do, and leave the caret where it is. At a word's edge, or on a space, a mark
 * is still on for what is typed next. `Ctrl+\` takes the formatting off the selection, or off the
 * word; a link keeps its address, as it does in Google Docs.
 */

import { commands, Extension, getMarkRange } from '@tiptap/core'
import type { MarkType } from '@tiptap/pm/model'
import { type EditorState, TextSelection } from '@tiptap/pm/state'

import { wordAt } from '@/editor/extensions/markdown-reveal'
import { tipTapShortcutMap } from '@/lib/keyboard-config'

/** The word the caret is inside of, not at an edge of. */
function wordAround({ doc, selection }: EditorState): TextSelection | null {
  if (!selection.empty || !('$cursor' in selection)) return null
  const word = wordAt(doc, selection.from)
  return word !== null && word.from < selection.from ? word : null
}

export const WordMarks = Extension.create({
  name: 'wordMarks',

  addCommands() {
    return {
      toggleMark: (type, attributes, options) => (props) => {
        const { state } = props
        const toggle = commands.toggleMark(type, attributes, options)
        const word = wordAround(state)
        if (word === null) return toggle(props)
        const { from: caret } = state.selection
        // The command's state follows its transaction each time that is read from it (`state.tr`).
        state.tr.setSelection(word)
        const toggled = toggle({ ...props, tr: state.tr })
        const { tr } = state
        tr.setSelection(TextSelection.create(tr.doc, caret))
        return toggled
      },
      // A colour: with only the caret in a highlight, all of it takes the colour.
      setHighlight:
        (attributes) =>
        ({ commands: chained, state }) => {
          const { $from, empty } = state.selection
          const color = attributes?.color ?? null
          const highlight = state.schema.marks['highlight'] as MarkType
          const range =
            empty && highlight.isInSet($from.marks())
              ? getMarkRange($from, highlight)
              : wordAround(state)
          if (!range) return chained.setMark('highlight', { color })
          state.tr.addMark(range.from, range.to, highlight.create({ color }))
          return true
        },
    }
  },

  addKeyboardShortcuts() {
    return tipTapShortcutMap('clearFormatting', () =>
      this.editor.commands.command(({ state, tr }) => {
        const { from, to } = wordAround(state) ?? state.selection
        for (const mark of Object.values(state.schema.marks)) {
          if (mark.name !== 'link') tr.removeMark(from, to, mark)
        }
        if (from === to) tr.setStoredMarks([])
        return true
      }),
    )
  },
})
