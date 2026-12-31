/** A Markdown sign typed over selected words formats them; one undo gives the words back. */

import { Editor } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import Document from '@tiptap/extension-document'
import Highlight from '@tiptap/extension-highlight'
import Italic from '@tiptap/extension-italic'
import Paragraph from '@tiptap/extension-paragraph'
import Strike from '@tiptap/extension-strike'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import type { JSONContent } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { withFlankingShortcuts } from '@/editor/extensions/flanking-marks'
import { WrapSelection } from '@/editor/extensions/wrap-selection'
import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'

let ed: Editor

afterEach(() => ed.destroy())

/** `html` with `from`..`to` selected. */
function select(html: string, from: number, to: number): void {
  ed = new Editor({
    element: document.createElement('div'),
    extensions: [
      Document,
      Paragraph,
      Text,
      withFlankingShortcuts(Bold, ['**', '__']),
      withFlankingShortcuts(Italic, ['*', '_']),
      Strike,
      Highlight.configure({ multicolor: true }),
      Code,
      UndoRedo,
      WrapSelection,
    ],
    content: html,
  })
  ed.commands.setTextSelection({ from, to })
}

function type(text: string): void {
  for (const char of text) {
    const { from, to } = ed.state.selection
    const insert = () => ed.state.tr.insertText(char, from, to)
    if (!ed.view.someProp('handleTextInput', (f) => f(ed.view, from, to, char, insert))) {
      ed.view.dispatch(insert())
    }
  }
}

const markdown = () => serialize(ed.getJSON() as JSONContent as DocNode)
const selected = () => ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to)

describe('a sign typed over selected words', () => {
  it.each([
    ['*', 'buy *milk* now'],
    ['**', 'buy **milk** now'],
    ['***', 'buy ***milk*** now'],
    ['****', 'buy ***milk*** now'],
    ['_', 'buy *milk* now'],
    ['__', 'buy **milk** now'],
    ['`', 'buy `milk` now'],
    ['~', 'buy ~~milk~~ now'],
    ['~~', 'buy ~~milk~~ now'],
    ['==', 'buy ==milk== now'],
  ])('%s keeps them selected, and one undo gives them back plain', (signs, expected) => {
    select('<p>buy milk now</p>', 5, 9)
    type(signs)
    expect(markdown()).toBe(expected)
    expect(selected()).toBe('milk')

    ed.commands.undo()
    expect(markdown()).toBe('buy milk now')
    expect(selected()).toBe('milk')
  })

  it('[[ opens a link on them, with the caret behind the words, where the picker searches', () => {
    select('<p>buy milk now</p>', 5, 9)
    type('[[')
    expect(ed.state.doc.textContent).toBe('buy [[milk now')
    expect(ed.state.selection.empty).toBe(true)
    expect(ed.state.selection.from).toBe(11)
    ed.commands.undo()
    expect(ed.state.doc.textContent).toBe('buy milk now')
  })

  it('over words that have its mark already it takes nothing away, nor does its undo', () => {
    select('<p>buy milk now</p>', 5, 9)
    ed.commands.toggleItalic()
    type('*')
    expect(markdown()).toBe('buy *milk* now')
    type('*')
    expect(markdown()).toBe('buy ***milk*** now')
    ed.commands.undo()
    expect(markdown()).toBe('buy *milk* now')
  })

  it('= keeps the colour of words highlighted already', () => {
    select('<p>buy milk now</p>', 5, 9)
    ed.commands.setHighlight({ color: 'red' })
    ed.commands.setTextSelection({ from: 1, to: 9 })
    type('=')
    expect(ed.getJSON().content[0]?.content).toEqual([
      { type: 'text', text: 'buy ', marks: [{ type: 'highlight', attrs: { color: null } }] },
      { type: 'text', text: 'milk', marks: [{ type: 'highlight', attrs: { color: 'red' } }] },
      { type: 'text', text: ' now' },
    ])
  })

  it('leaves the spaces selected with them out of the mark', () => {
    select('<p>buy milk now</p>', 4, 10)
    type('*')
    expect(markdown()).toBe('buy *milk* now')
  })

  it.each([
    ['*', '<p>buy milk</p>', '*buy milk*'],
    ['**', '<p>buy milk</p>', '**buy milk**'],
    ['[[', '<p>buy milk</p>', '\\[\\[buy milk'],
  ])(
    '%s after Ctrl+A formats the line, as over the same words selected',
    (signs, html, expected) => {
      select(html, 1, 1)
      ed.commands.selectAll()
      type(signs)
      expect(markdown()).toBe(expected)
      ed.commands.undo()
      expect(markdown()).toBe('buy milk')
    },
  )

  it('a dead key’s sign, not yet a letter, formats nothing', () => {
    select('<p>buy milk now</p>', 5, 9)
    vi.spyOn(ed.view, 'composing', 'get').mockReturnValue(true)
    type('~')
    expect(ed.state.doc.textContent).toBe('buy ~ now')
  })

  it('two signs apart are two: the words in between were changed or left', () => {
    select('<p>buy milk now</p>', 5, 9)
    type('*')
    ed.commands.setTextSelection({ from: 1, to: 4 })
    type('*')
    expect(markdown()).toBe('*buy* *milk* now')
  })
})

describe('a sign that replaces the selection, as any letter does', () => {
  it.each([
    ['another character', '<p>buy milk now</p>', 5, 9, 'x', 'buy x now'],
    ['one [', '<p>buy milk now</p>', 5, 9, '[', 'buy [ now'],
    ['[ and a letter', '<p>buy milk now</p>', 5, 9, '[x', 'buy [x now'],
    ['[ over words and their spaces', '<p>buy milk now</p>', 4, 10, '[', 'buy[now'],
    ['only a space selected', '<p>buy milk now</p>', 4, 5, '=', 'buy=milk now'],
    ['words of two lines', '<p>one</p><p>two</p>', 2, 7, '*', 'o*wo'],
    ['words in inline code', '<p><code>a b c</code></p>', 3, 4, '*', 'a * c'],
  ])('%s', (_what, html, from, to, char, expected) => {
    select(html, from, to)
    type(char)
    expect(ed.state.doc.textContent).toBe(expected)
  })

  it('Ctrl+A over two lines', () => {
    select('<p>one</p><p>two</p>', 1, 1)
    ed.commands.selectAll()
    type('*')
    expect(ed.state.doc.textContent).toBe('*')
  })
})
