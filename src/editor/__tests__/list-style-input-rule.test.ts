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
import { ListStyleInputRule } from '@/editor/extensions/list-style-input-rule'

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

  it('exposes exactly 2 input rules (bullet unwrap + ordered unwrap)', () => {
    const ext = ListStyleInputRule.configure({ onListStyle: null })
    // biome-ignore lint: mirrors CheckboxInputRule's own test shape
    const rules = ext.config.addInputRules?.call({ options: ext.options } as any)
    expect(rules).toHaveLength(2)
  })
})

// ── Real-editor integration ─────────────────────────────────────────────
//
// BulletList/OrderedList's OWN `- ` / `1. ` input rules stay enabled (see the
// extension's file doc comment for why): they create a transient single-item
// list exactly as they do today. ListStyleInputRule then watches for the
// FIRST character typed into that fresh item and collapses it into a plain
// paragraph, firing `onListStyle`. These tests drive the realistic
// char-by-char typed path (mirrors checkbox-input-rule.test.ts's own
// `typeChars` helper and its rationale for why the bulk `applyInputRules`
// meta path is not equivalent for this shadowed-rule shape).
describe('ListStyleInputRule real-editor integration', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  function buildEditor(
    onListStyle: ((style: 'bullet' | 'ordered') => void) | null,
    onCheckbox: ((state: string) => void) | null = null,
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

  it('the bullet rule fires on the first char and leaves the paragraph a plain (non-list) node', async () => {
    const onListStyle = vi.fn()
    editor = buildEditor(onListStyle)
    typeChars(editor, '- hello')
    await flush()

    expect(onListStyle).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.child(0).type.name).toBe('paragraph')
    expect(editor.state.doc.child(0).textContent).toBe('hello')
  })

  // #1494-shaped regression guard: typing `- [ ] ` must still create a
  // checkbox, not a bullet-styled paragraph holding literal `[ ] ` text. The
  // bullet rule's `[^[]` exclusion is exactly what keeps this working — a
  // leading `[` never matches it, so CheckboxInputRule's own unwrap rule gets
  // first crack at the still-real single-item bulletList.
  it('typing "- [ ] " still fires onCheckbox(TODO), NOT onListStyle', async () => {
    const onListStyle = vi.fn()
    const onCheckbox = vi.fn()
    editor = buildEditor(onListStyle, onCheckbox)
    typeChars(editor, '- [ ] ')
    await flush()

    expect(onCheckbox).toHaveBeenCalledTimes(1)
    expect(onCheckbox).toHaveBeenCalledWith('TODO')
    expect(onListStyle).not.toHaveBeenCalled()
    expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('typing "- [x] " still fires onCheckbox(DONE), NOT onListStyle', async () => {
    const onListStyle = vi.fn()
    const onCheckbox = vi.fn()
    editor = buildEditor(onListStyle, onCheckbox)
    typeChars(editor, '- [x] ')
    await flush()

    expect(onCheckbox).toHaveBeenCalledWith('DONE')
    expect(onListStyle).not.toHaveBeenCalled()
  })

  it('does not fire outside a fresh single-item list (typing into an existing paragraph)', async () => {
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

  it.each(['- ', '1. '])(
    'Enter right after "%s" lifts the empty item out of the list without setting a style',
    async (marker) => {
      const onListStyle = vi.fn()
      editor = buildEditor(onListStyle)
      typeChars(editor, marker)
      const { view } = editor
      view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })))
      await flush()

      expect(onListStyle).not.toHaveBeenCalled()
      expect(editor.getJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    },
  )

  it('rule with onListStyle=null still collapses the list without crashing', async () => {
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
