import { Editor } from '@tiptap/core'
import Blockquote from '@tiptap/extension-blockquote'
import Bold from '@tiptap/extension-bold'
import Document from '@tiptap/extension-document'
import { BulletList, ListItem, OrderedList } from '@tiptap/extension-list'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CheckboxInputRule } from '@/editor/extensions/checkbox-input-rule'
import { ListMarkerDecoration, setListMarkerMeta } from '@/editor/extensions/list-marker-decoration'
import { ListStyleInputRule } from '@/editor/extensions/list-style-input-rule'
import type { ListStyle } from '@/lib/list-style'

describe('ListStyleInputRule extension', () => {
  it('creates without error', () => {
    const ext = ListStyleInputRule.configure({})
    expect(ext).toBeDefined()
  })

  it('has name "listStyleInputRule"', () => {
    const ext = ListStyleInputRule.configure({})
    expect(ext.name).toBe('listStyleInputRule')
  })

  it('has the expected default options', () => {
    const ext = ListStyleInputRule.configure({})
    expect(ext.options.onListStyle).toBeNull()
  })
})

// ── Real-editor integration ─────────────────────────────────────────────
//
// BulletList/OrderedList are here with their own `- ` / `1. ` rules, as in the app: this rule goes
// first. `typeChars` is the path real keystrokes take, one character a call, or a whole piece of text as
// a phone's keyboard sends it.
describe('ListStyleInputRule real-editor integration', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  function buildEditor(
    onListStyle: ((style: ListStyle) => void) | null,
    onCheckbox: ((state: string | null) => void) | null = null,
    content: Array<Record<string, unknown>> = [{ type: 'paragraph' }],
  ): Editor {
    return new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        Bold,
        Blockquote,
        UndoRedo,
        ListMarkerDecoration,
        BulletList,
        OrderedList,
        ListItem,
        CheckboxInputRule.configure({ onCheckbox }),
        ListStyleInputRule.configure({ onListStyle }),
      ],
      content: { type: 'doc', content },
    })
  }

  // Same synchronous char-by-char path real keystrokes take —
  // `checkbox-input-rule.test.ts`'s own `typeChars` helper, duplicated here
  // (rather than imported) so this file has no test-to-test coupling.
  function typeChars(ed: Editor, s: string): void {
    const { view } = ed
    for (const ch of s) {
      const { from, to } = view.state.selection
      const handled = view.someProp('handleTextInput', (f) =>
        f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
      )
      if (!handled) {
        view.dispatch(view.state.tr.insertText(ch, from, to))
      }
    }
  }

  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it('typing "- x" fires onListStyle(bullet) and leaves a plain paragraph holding "x"', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle)
    typeChars(editor, '- x')
    await flush()

    expect(onListStyle).toHaveBeenCalledTimes(1)
    expect(onListStyle).toHaveBeenCalledWith('bullet')
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
    })
  })

  it('typing "1. x" fires onListStyle(ordered) and leaves a plain paragraph holding "x"', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle)
    typeChars(editor, '1. x')
    await flush()

    expect(onListStyle).toHaveBeenCalledTimes(1)
    expect(onListStyle).toHaveBeenCalledWith('ordered')
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
    })
  })

  it('fires once for a line, and leaves a plain (non-list) paragraph', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle)
    typeChars(editor, '- hello')
    await flush()

    expect(onListStyle).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.child(0).type.name).toBe('paragraph')
    expect(editor.state.doc.child(0).textContent).toBe('hello')
  })

  // The style goes first and the task takes it off: a task is a list kind.
  it.each([
    ['- [ ] ', 'TODO'],
    ['- [x] ', 'DONE'],
  ])('typing "%s" makes the bullet it reads as so far a task', async (typed, state) => {
    const onListStyle = vi.fn()
    const onCheckbox = vi.fn()
    editor = buildEditor(onListStyle, onCheckbox)
    typeChars(editor, typed)
    await flush()

    expect(onListStyle.mock.calls).toEqual([['bullet']])
    expect(onCheckbox.mock.calls).toEqual([[state]])
    expect(onListStyle.mock.invocationCallOrder[0]).toBeLessThan(
      onCheckbox.mock.invocationCallOrder[0] as number,
    )
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('does not fire on text with no marker', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle, null, [
      { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] },
    ])
    editor.commands.focus('end')
    typeChars(editor, ' world')
    await flush()

    expect(onListStyle).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).textContent).toBe('hello world')
  })

  // The list is not the block's top level, so the block's list style is not what was typed.
  it('leaves a list typed inside a quote a list, and the block unstyled', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle, null, [
      { type: 'blockquote', content: [{ type: 'paragraph' }] },
    ])
    editor.commands.focus('end')
    typeChars(editor, '- x')
    await flush()

    expect(onListStyle).not.toHaveBeenCalled()
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
                },
              ],
            },
          ],
        },
      ],
    })
  })

  it('does not fire inside a real MULTI-item bullet list', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle, null, [
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
          },
          { type: 'listItem', content: [{ type: 'paragraph' }] },
        ],
      },
    ])
    editor.commands.focus('end')
    typeChars(editor, 'x')
    await flush()

    expect(onListStyle).not.toHaveBeenCalled()
    expect(editor.state.doc.child(0).type.name).toBe('bulletList')
  })

  it.each([
    ['- ', 'bullet'],
    ['1. ', 'ordered'],
    ['1) ', 'ordered'],
  ] as const)(
    'typing "%sa" at the start of "hello world" keeps the text after the caret',
    async (marker, style) => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle, null, [
        { type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] },
      ])
      editor.commands.focus('start')
      typeChars(editor, `${marker}a`)
      await flush()

      expect(onListStyle).toHaveBeenCalledWith(style)
      expect(editor.getJSON()).toEqual({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ahello world' }] }],
      })
      expect(editor.state.selection.from).toBe(2)
    },
  )

  it('keeps marks on the text after the caret', async () => {
    editor = buildEditor(null, null, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'hello ' },
          { type: 'text', text: 'world', marks: [{ type: 'bold' }] },
        ],
      },
    ])
    editor.commands.focus('start')
    typeChars(editor, '- a')
    await flush()

    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'ahello ' },
            { type: 'text', text: 'world', marks: [{ type: 'bold' }] },
          ],
        },
      ],
    })
  })

  it.each([
    ['- ', 'bullet'],
    ['* ', 'bullet'],
    ['+ ', 'bullet'],
    ['12. ', 'ordered'],
  ])('"%s" sets the style on its space, and leaves no marker', (typed, style) => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle)
    typeChars(editor, typed.trimEnd())
    expect(onListStyle).not.toHaveBeenCalled()
    typeChars(editor, ' ')
    expect(onListStyle.mock.calls).toEqual([[style]])
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  describe('text that comes in pieces', () => {
    /** `text` put in as a composition does: the rules run when it ends, with the text already there. */
    async function compose(ed: Editor, text: string): Promise<void> {
      const { view } = ed
      view.dom.dispatchEvent(new Event('compositionstart'))
      view.dispatch(view.state.tr.insertText(text))
      view.dom.dispatchEvent(new Event('compositionend'))
      await flush()
    }

    /** `text` as one piece of typed input. */
    async function typePiece(ed: Editor, text: string): Promise<void> {
      const { view } = ed
      const { from, to } = view.state.selection
      const insert = () => view.state.tr.insertText(text, from, to)
      if (!view.someProp('handleTextInput', (f) => f(view, from, to, text, insert))) {
        view.dispatch(insert())
      }
    }

    it.each([
      ['-', ' milk', 'bullet', 'milk'],
      ['1', '. two eggs', 'ordered', 'two eggs'],
      ['', '- [docs', 'bullet', '[docs'],
    ])('%j then %j is a list item, typed or composed', async (first, second, style, text) => {
      for (const put of [typePiece, compose]) {
        const onListStyle = vi.fn()
        editor?.destroy()
        editor = buildEditor(onListStyle)
        typeChars(editor, first)
        await put(editor, second)
        expect(onListStyle.mock.calls).toEqual([[style]])
        expect(editor.state.doc.textContent).toBe(text)
        expect(editor.state.selection.from).toBe(text.length + 1)
      }
    })

    it('keeps a marker that was text before the piece came', async () => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle, null, [
        { type: 'paragraph', content: [{ type: 'text', text: '- stored' }] },
      ])
      editor.commands.focus('end')
      typeChars(editor, 'x')
      await compose(editor, ' word')
      expect(onListStyle).not.toHaveBeenCalled()
      expect(editor.state.doc.textContent).toBe('- storedx word')
    })

    it('puts an item in front of text that starts with a marker', async () => {
      for (const put of [typePiece, compose]) {
        const onListStyle = vi.fn()
        editor?.destroy()
        editor = buildEditor(onListStyle, null, [
          { type: 'paragraph', content: [{ type: 'text', text: '- stored' }] },
        ])
        editor.commands.focus('start')
        await put(editor, '1. new ')
        expect(onListStyle.mock.calls).toEqual([['ordered']])
        expect(editor.state.doc.textContent).toBe('new - stored')
      }
    })

    it('is a task when a whole checkbox comes, not a bullet', async () => {
      const onListStyle = vi.fn()
      const onCheckbox = vi.fn()
      editor = buildEditor(onListStyle, onCheckbox)
      await compose(editor, '- [ ] call')
      expect(onListStyle).not.toHaveBeenCalled()
      expect(onCheckbox.mock.calls).toEqual([['TODO']])
      expect(editor.state.doc.textContent).toBe('call')
    })
  })

  describe('undo and redo', () => {
    it('give the marker back without the style, and the style again', async () => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle)
      typeChars(editor, '- ')
      editor.commands.undo()
      await flush()
      expect(editor.state.doc.textContent).toBe('- ')
      expect(onListStyle.mock.calls).toEqual([['bullet'], ['none']])
      editor.commands.redo()
      await flush()
      expect(onListStyle.mock.calls).toEqual([['bullet'], ['none'], ['bullet']])
      // The text goes on after a second undo, as text.
      editor.commands.undo()
      typeChars(editor, 'm')
      await flush()
      expect(editor.state.doc.textContent).toBe('- m')
      expect(onListStyle).toHaveBeenLastCalledWith('none')
      expect(onListStyle).toHaveBeenCalledTimes(4)
    })

    it('past the marker leave the style as it was before it', async () => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle)
      typeChars(editor, '- ')
      editor.commands.undo()
      editor.commands.undo()
      await flush()
      expect(editor.state.doc.textContent).toBe('')
      expect(onListStyle.mock.calls).toEqual([['bullet'], ['none']])
      editor.commands.redo()
      editor.commands.redo()
      await flush()
      expect(editor.state.doc.textContent).toBe('')
      expect(onListStyle.mock.calls).toEqual([['bullet'], ['none'], ['bullet']])
    })

    it('give the style the block had before the marker', async () => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle)
      editor.view.dispatch(setListMarkerMeta(editor.state.tr, { style: 'ordered', ordinal: 1 }))
      typeChars(editor, '- ')
      editor.commands.undo()
      await flush()
      expect(onListStyle.mock.calls).toEqual([['bullet'], ['ordered']])
    })

    it('of another change leave the style alone', async () => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle)
      typeChars(editor, '- ')
      editor.commands.undo()
      await flush()
      // The marker deleted by hand, and that undone and done again.
      editor.commands.setContent('')
      onListStyle.mockClear()
      editor.commands.undo()
      editor.commands.redo()
      await flush()
      expect(onListStyle).not.toHaveBeenCalled()
    })
  })

  it('takes the marker out with onListStyle=null too', async () => {
    editor = buildEditor(null)
    typeChars(editor, '- x')
    await flush()

    expect(editor.state.doc.child(0).type.name).toBe('paragraph')
    expect(editor.state.doc.child(0).textContent).toBe('x')
  })

  it.each(['bulletList', 'orderedList'])(
    'a character typed in the only item of a %s that holds a nested list keeps the nested list',
    async (list) => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle, null, [
        {
          type: list,
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph' },
                {
                  type: list,
                  content: [
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nested' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ])
      editor.commands.setTextSelection(3)
      typeChars(editor, 'x')
      await flush()
      expect(editor.state.doc.textContent).toBe('xnested')
      expect(onListStyle).not.toHaveBeenCalled()
    },
  )
})
