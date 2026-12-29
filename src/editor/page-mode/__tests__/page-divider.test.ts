import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'

import {
  blockId,
  caret,
  idsOf,
  openPage,
  press,
  type Row,
  rowsOf,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { insertDivider } from '@/editor/page-mode/page-divider'

let editor: Editor

const open = (rows: Row[]) => {
  editor = openPage(rows)
  return editor
}
const shape = () => rowsOf(editor.state.doc).map(([, depth, text]) => [depth, text])

afterEach(() => editor.destroy())

describe('a typed divider in page mode', () => {
  it('is its block, and the text after the caret goes on in the block below', () => {
    open([[blockId(1), 0, 'below']])
    caret(editor, 0, 0)
    type(editor, '---')
    expect(shape()).toEqual([
      [0, '---'],
      [0, 'below'],
    ])
    expect(idsOf(editor.state.doc)[0]).toBe(blockId(1))
    type(editor, 'go ')
    expect(shape()[1]).toEqual([0, 'go below'])
  })

  it('goes on past the blocks under it, which stay its own', () => {
    open([
      [blockId(1), 0, ''],
      [blockId(2), 1, 'child'],
    ])
    caret(editor, 0, 0)
    type(editor, '---')
    expect(shape()).toEqual([
      [0, '---'],
      [1, 'child'],
      [0, ''],
    ])
  })

  it('comes back as text with one undo', () => {
    open([[blockId(1), 0, '']])
    caret(editor, 0, 0)
    type(editor, '---')
    editor.commands.undo()
    expect(rowsOf(editor.state.doc)).toHaveLength(1)
    expect(editor.state.doc.textContent).toBe('---')
  })

  it('stays TipTap’s own rule among other paragraphs of its block', () => {
    open([[blockId(1), 0, 'one\n\ntwo']])
    editor.commands.setTextSelection(7)
    type(editor, '---')
    expect(rowsOf(editor.state.doc)).toHaveLength(1)
  })
})

describe('insertDivider', () => {
  it('puts the rule and an empty block below the words and what is under them', () => {
    open([
      [blockId(1), 0, 'words'],
      [blockId(2), 1, 'child'],
      [blockId(3), 0, 'next'],
    ])
    const tr = insertDivider(editor.state, blockId(1))
    if (tr) editor.view.dispatch(tr)
    type(editor, 'here')
    expect(shape()).toEqual([
      [0, 'words'],
      [1, 'child'],
      [0, '---'],
      [0, 'here'],
      [0, 'next'],
    ])
    press(editor, 'Enter')
    expect(rowsOf(editor.state.doc)).toHaveLength(6)
  })

  it('takes the place of an empty block, and knows no block that is not there', () => {
    open([[blockId(1), 0, '']])
    expect(insertDivider(editor.state, blockId(9))).toBeNull()
    const tr = insertDivider(editor.state, blockId(1))
    if (tr) editor.view.dispatch(tr)
    expect(shape()).toEqual([
      [0, '---'],
      [0, ''],
    ])
    expect(idsOf(editor.state.doc)[0]).toBe(blockId(1))
  })
})
