/** Code still being typed keeps every sign, and no picker opens in code, over page mode's real extensions. */

import { Editor } from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { atTagPickerPluginKey } from '@/editor/extensions/at-tag-picker'
import {
  openSlashPicker,
  SlashCommand,
  slashCommandPluginKey,
} from '@/editor/extensions/slash-command'
import {
  blockId,
  caret,
  openPage,
  rowsOf,
  type,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { searchSlashCommands } from '@/lib/slash-commands'

let editor: Editor

const stored = () => rowsOf(editor.state.doc).map(([, , text]) => text)
const typedInto = (content: string, text: string) => {
  editor = openPage([[blockId(1), 0, content]])
  editor.commands.focus('end')
  type(editor, text)
}

afterEach(() => editor.destroy())

describe('typing inside an open backtick', () => {
  it.each([
    '`a *b* c`',
    '`__init__`',
    '`a ==b== c`',
    '`~~x~~`',
    '`$x$`',
    '`[a](https://b.example)`',
    'see `one` and `__two__`',
    '`if [[ -f x ]]; then`',
    '`![a](http://b.example/d.png)`',
    '`((a))`',
    '`a #tag b`',
    '`a :smile: b`',
  ])('keeps %s as typed', (text) => {
    typedInto('', text)
    expect(stored()).toEqual([text])
  })

  it('formats again once the code is closed', () => {
    typedInto('', '`one` *two*')
    expect(stored()).toEqual(['`one` *two*'])
    expect(editor.getHTML()).toContain('<em>two</em>')
  })
})

it('keeps the signs of an address being typed', () => {
  typedInto('', 'https://a.example/x_y_z/__init__/*b* *c*')
  expect(editor.state.doc.textContent).toBe('https://a.example/x_y_z/__init__/*b* c')
})

describe('a link whose words are code', () => {
  it('keeps its address when its line is edited', () => {
    const link = 'Run [`npm ci`](https://docs.npmjs.com/cli) first'
    typedInto(link, '!')
    expect(stored()).toEqual([`${link}!`])
  })

  it('can be bold', () => {
    typedInto('`npm ci`', '')
    editor.chain().selectAll().toggleBold().run()
    expect(stored()).toEqual(['**`npm ci`**'])
  })
})

describe('typed math', () => {
  it('waits for the second pair of a $$', () => {
    typedInto('', '$$x^2$$')
    expect(stored()).toEqual(['$$\nx^2\n$$'])
    expect(editor.state.doc.child(0).firstChild?.type.name).toBe('math_block')
  })

  it('is inline between single $', () => {
    typedInto('', 'so $x^2$')
    expect(stored()).toEqual(['so $x^2$'])
    expect(editor.state.doc.child(0).firstChild?.lastChild?.type.name).toBe('math_inline')
  })
})

describe('the pickers', () => {
  const active = (key: typeof slashCommandPluginKey) =>
    (key.getState(editor.state) as { active: boolean }).active

  it('what is typed in the menu a chord opened is no step of the history', async () => {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        UndoRedo,
        SlashCommand.configure({ items: (query) => searchSlashCommands(query, []) }),
      ],
      content: '<p>plain</p>',
    })
    caret(editor, 0, 5)
    type(editor, '!')
    openSlashPicker(editor, 'turn')
    type(editor, 'zzz')
    const { dom } = editor.view
    await vi.waitFor(() => expect(dom.getAttribute('aria-expanded')).toBe('false'))
    const enter = new KeyboardEvent('keydown', { key: 'Enter' })
    editor.view.someProp('handleKeyDown', (on) => on(editor.view, enter))
    expect(editor.state.doc.textContent).toBe('plain!')

    editor.commands.undo()
    expect(editor.state.doc.textContent).toBe('plain')
    editor.commands.redo()
    expect(editor.state.doc.textContent).toBe('plain!')
  })

  it.each([
    ['in text', '', 'see @t', true],
    ['in a code block', '```\n\n```', '@t', false],
    ['in inline code', '', '`a` b', false],
    ['in code still being typed', '', '`see @t', false],
    ['after closed code', '', '`see` @t', true],
  ])('%s', (_where, content, text, open) => {
    typedInto(content, text)
    if (text === '`a` b') {
      caret(editor, 0, 1)
      type(editor, ' @t')
    }
    expect(active(atTagPickerPluginKey)).toBe(open)
  })

  it('leaves a typed / in code alone, but opens the menu a chord asks for', async () => {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        Paragraph,
        Text,
        CodeBlock,
        SlashCommand.configure({ items: (query) => searchSlashCommands(query, []) }),
      ],
      content: '<pre><code></code></pre>',
    })
    type(editor, '/')
    expect(active(slashCommandPluginKey)).toBe(false)
    openSlashPicker(editor, 'turn')
    expect(active(slashCommandPluginKey)).toBe(true)
    // Letters no type has: closed, the menu would leave the next ones in the block.
    type(editor, 'zzz me')
    expect(active(slashCommandPluginKey)).toBe(true)
    const { dom } = editor.view
    await vi.waitFor(() => expect(dom.getAttribute('aria-expanded')).toBe('false'))
    // Enter closes the menu itself: a new line, though taken out again, would be a step for Ctrl+Z.
    const texts: string[] = []
    editor.on('transaction', ({ transaction }) => texts.push(transaction.doc.textContent))
    const enter = new KeyboardEvent('keydown', { key: 'Enter' })
    editor.view.someProp('handleKeyDown', (on) => on(editor.view, enter))
    expect(texts.filter((text) => text.includes('\n'))).toEqual([])
    expect(active(slashCommandPluginKey)).toBe(false)
    expect(editor.state.doc.textContent).toBe('/')
    type(editor, ' /')
    expect(active(slashCommandPluginKey)).toBe(false)
  })
})
