import type { Editor } from '@tiptap/core'
import { afterEach, expect, it } from 'vitest'

import {
  blockId,
  caret,
  openPage,
  type Row,
  rowsOf,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { insertFootnote } from '@/editor/page-mode/page-footnote'

let editor: Editor

const open = (rows: Row[]) => {
  editor = openPage(rows)
}
const shape = () => rowsOf(editor.state.doc).map(([, depth, text]) => [depth, text])

afterEach(() => editor.destroy())

it('/footnote puts the next free number at the caret and its note at the page’s end, with the caret in it', () => {
  open([
    [blockId(1), 0, 'one[^1] two'],
    [blockId(2), 1, '[^1]: first'],
  ])
  caret(editor, 0, 4)
  editor.view.dispatch(insertFootnote(editor.state))
  type(editor, 'second')
  expect(shape()).toEqual([
    [0, 'one[^1][^2] two'],
    [1, '[^1]: first'],
    [0, '[^2]: second'],
  ])
})
