import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { HorizontalRule } from '@tiptap/extension-horizontal-rule'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DividerInputRule } from '@/editor/extensions/divider-input-rule'
import { type } from '@/editor/page-mode/__tests__/page-mode-fixtures'

const paragraph = (text?: string) =>
  text === undefined
    ? { type: 'paragraph' }
    : { type: 'paragraph', content: [{ type: 'text', text }] }
const rule = { type: 'horizontalRule' }

describe('DividerInputRule', () => {
  let editor: Editor

  const open = (content: object[], makeNext: (() => void) | null, at = 1) => {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        HorizontalRule,
        DividerInputRule.configure({ nextBlock: () => makeNext }),
      ],
      content: { type: 'doc', content },
    })
    editor.commands.setTextSelection(at)
    return editor
  }

  afterEach(() => editor.destroy())

  it.each(['---', '*** ', '___ '])(
    '%j leaves the divider alone in its block and makes the next',
    async (typed) => {
      const makeNext = vi.fn()
      open([paragraph()], makeNext)
      type(editor, typed)
      expect(editor.getJSON().content).toEqual([rule])
      expect(makeNext).not.toHaveBeenCalled()
      await Promise.resolve()
      expect(makeNext).toHaveBeenCalledTimes(1)
    },
  )

  it('keeps the text after the caret below the divider, the caret at its start', async () => {
    const makeNext = vi.fn()
    open([paragraph('after')], makeNext)
    type(editor, '---')
    expect(editor.getJSON().content).toEqual([rule, paragraph('after')])
    expect(editor.state.selection.from).toBe(2)
    await Promise.resolve()
    expect(makeNext).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['where no block can be made', [paragraph()], null],
    ['among other paragraphs', [paragraph(), paragraph('two')], vi.fn()],
  ])('is the stock rule %s', async (_where, content, makeNext) => {
    open(content, makeNext)
    type(editor, '---')
    await Promise.resolve()
    expect(editor.getJSON().content?.slice(0, 2)).toEqual([rule, paragraph()])
    if (makeNext !== null) expect(makeNext).not.toHaveBeenCalled()
  })
})
