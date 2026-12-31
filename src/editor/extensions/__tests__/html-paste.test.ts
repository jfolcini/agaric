/**
 * Tests for the HTML paste: `convertAndInsert` puts one line in at the caret and
 * sends more than one through `PASTE_BLOCKS`.
 * They also pin which plain-text pastes `handlePaste` routes to the block path,
 * spliced into the block at the selection, the
 * Ctrl/Cmd+Shift+V plain paste, and the one-line paste read as inline
 * markdown.
 */

import { Editor, type Extensions } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Heading from '@tiptap/extension-heading'
import Italic from '@tiptap/extension-italic'
import Link from '@tiptap/extension-link'
import { BulletList, ListItem } from '@tiptap/extension-list'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import Text from '@tiptap/extension-text'
import { common, createLowlight } from 'lowlight'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { copiedFromBuffer } from '@/editor/__tests__/buffer-copy'
import { CalloutBlockquote } from '@/editor/extensions/callout-blockquote'
import { CopyForms, pasteForms } from '@/editor/extensions/copy-forms'
import type { PasteBlocksDetail } from '@/editor/extensions/html-paste'
import { TaskParagraph } from '@/editor/extensions/task-paragraph'
import { parse } from '@/editor/markdown-serializer'
import type { PasteSplice } from '@/lib/bindings'
import { logger } from '@/lib/logger'

const dispatchBlockCommand = vi.fn()

vi.mock('@/stores/block-command-bus', () => ({
  dispatchBlockCommand: (...args: unknown[]) => dispatchBlockCommand(...args),
}))

// Its output is set per test.
const htmlToOutline = vi.fn()

vi.mock('@/editor/inline-turndown', () => ({
  htmlToOutline: (body: ParentNode) => htmlToOutline(body),
}))

afterEach(() => {
  vi.clearAllMocks()
})

/** The body of clipboard `html`, as `handlePaste` reads it. */
const bodyOf = (html: string): ParentNode => new DOMParser().parseFromString(html, 'text/html').body

async function loadModule() {
  return import('@/editor/extensions/html-paste')
}

const lowlight = createLowlight(common)

/**
 * A real editor with the paste extension, hard breaks, headings, a code block,
 * tables and bullet lists.
 */
async function buildEditor(content: object, more: Extensions = []): Promise<Editor> {
  const { HtmlPaste } = await loadModule()
  return new Editor({
    element: document.createElement('div'),
    extensions: [
      Document,
      TaskParagraph,
      Text,
      HardBreak,
      Heading,
      CalloutBlockquote,
      CodeBlockLowlight.configure({ lowlight }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      BulletList,
      ListItem,
      CopyForms,
      HtmlPaste,
      ...more,
    ],
    content,
  })
}

function paragraphDoc(text: string): object {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

const EMPTY_PARAGRAPH = { type: 'doc', content: [{ type: 'paragraph' }] }
const HELLO_WORLD = paragraphDoc('Hello world')
const HELLO_BIG_WORLD = paragraphDoc('Hello big world')

describe('convertAndInsert — blocks', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  it('sends the converted blocks, with the splice, as a PASTE_BLOCKS payload', async () => {
    const { convertAndInsert } = await loadModule()
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    // A multi-line block and a nested one → routes through the block-paste path.
    const blocks = [
      { content: '```js\nconst a = 1\n```', depth: 0 },
      { content: 'two', depth: 1, listMarker: '- ' },
    ]
    htmlToOutline.mockReturnValue(blocks)

    convertAndInsert(editor.view, bodyOf('<p>one</p><p>two</p>'), 'one\ntwo')

    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text: '```js\nconst a = 1\n```\n\n  - two\n' },
      splice: { before: 'Hello ', after: 'world' },
      asText: expect.any(String),
    })
    // Block content must never be force-inserted into the editor view.
    expect(editor.state.doc.textContent).toBe('Hello world')
  })

  it('sends a single list item as its block, not inline text', async () => {
    const { convertAndInsert } = await loadModule()
    editor = await buildEditor(EMPTY_PARAGRAPH)
    htmlToOutline.mockReturnValue([{ content: 'item', depth: 0, listMarker: '- ' }])

    convertAndInsert(editor.view, bodyOf('<ul><li>item</li></ul>'), 'item')

    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text: '- item\n' },
      splice: { before: '', after: '' },
      asText: expect.any(String),
    })
  })

  // followup-notes-2 item 1 — multi-block HTML over a selection replaced it
  // only on the plain-text branch; both branches splice now.
  it('replaces a selection: the selected text is in no part of the splice', async () => {
    const { convertAndInsert } = await loadModule()
    editor = await buildEditor(HELLO_BIG_WORLD)
    editor.commands.setTextSelection({ from: 7, to: 11 })
    htmlToOutline.mockReturnValue([
      { content: 'one', depth: 0 },
      { content: 'two', depth: 0 },
    ])

    convertAndInsert(editor.view, bodyOf('<p>one</p><p>two</p>'), 'one\ntwo')

    expect(dispatchBlockCommand).toHaveBeenCalledWith(
      'PASTE_BLOCKS',
      expect.objectContaining({
        splice: { before: 'Hello ', after: 'world', remaining: 'Hello world' },
      }),
    )
  })
})

// With no usable HTML, text of more than one line (or one
// list line where it starts the block, our copy of one block) is pasted as
// blocks (`paste_blocks` reads it as the Edit as Markdown buffer is read,
// #6190), not into the editor, where ProseMirror would escape its markers into
// literal paragraphs (`\## Plan`, `1\.`). The payload splices it into the
// block at the selection. A single line stays inline, a list line after text
// too, and a lone task line is `TaskPaste`'s.
describe('handlePaste — pasted text goes to the block path, spliced (#5160 D4)', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  /** Fire the handlePaste chain with a text/plain payload (and optional HTML). */
  function paste(ed: Editor, plain: string, html?: string): boolean {
    const data = new DataTransfer()
    data.setData('text/plain', plain)
    if (html !== undefined) data.setData('text/html', html)
    const event = new ClipboardEvent('paste', { clipboardData: data })
    return (
      ed.view.someProp('handlePaste', (fn) =>
        fn(ed.view, event, ed.view.state.selection.content()),
      ) ?? false
    )
  }

  /** The HTML of a copy made in Agaric of what `text` holds. */
  const htmlOf = (text: string): string => {
    const bytes = String.fromCharCode(...new TextEncoder().encode(text))
    return `<meta charset="utf-8"><div data-agaric-blocks="${btoa(bytes)}"><p>tâche</p></div>`
  }

  /** Fire the handleKeyDown chain, as the browser does before a paste. */
  function keyDown(ed: Editor, init: KeyboardEventInit): void {
    const event = new KeyboardEvent('keydown', init)
    ed.view.someProp('handleKeyDown', (fn) => fn(ed.view, event))
  }

  const README = '# Agaric\n\nA note app.\n\n## Install\n\n```sh\nnpm i\n```\n'
  const LLM_ANSWER =
    'Here is a plan:\n\n## Plan\n\n1. First step\n   - detail\n2. Second step\n\nGood luck!'

  it.each([
    ['multi-line prose', 'First line\nsecond line'],
    ['two paragraphs', 'One.\n\nTwo.'],
    ['a README', README],
    ['an LLM answer', LLM_ANSWER],
    ['a `*` list', '* a\n* b'],
    ['a numbered list', '1. one\n2. two'],
    ['our own copy of a parent and child', '- parent\n  - child\n'],
    ['a task with a child', '- [ ] buy milk\n  - oat'],
    ['an empty block with a child', '-\n  - child'],
  ])('routes %s as text, spliced at the caret', async (_name, text) => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    expect(paste(editor, text)).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text },
      splice: { before: 'Hello ', after: 'world' },
      asText: expect.any(String),
    })
    // Nothing lands in the editor itself.
    expect(editor.state.doc.textContent).toBe('Hello world')
  })

  // One list line is our own copy of one block: where it starts the
  // block it is that block, and after text it is the text pasted.
  it.each([
    ['our own copy of one block', '- only one\n'],
    ['our own copy of one numbered block', '1. only one\n'],
    ['a single `*` item, a bullet as `-` is', '* one'],
    ['a single bullet with trailing blank lines', '- only one\n\n  \n'],
  ])('routes %s as text, spliced at the start of the block', async (_name, text) => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(1)

    expect(paste(editor, text)).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text },
      splice: { before: '', after: 'Hello world' },
      asText: expect.any(String),
    })
  })

  // The backend puts it below the line: its marker is never text (#7964).
  it.each(['3. foo', '2) foo', '* foo', '+ foo', '- foo', '- [ ] foo'])(
    'pastes the list line %j after text as a block',
    async (text) => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, text)).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        expect.objectContaining({
          input: { kind: 'text', text },
          splice: { before: 'Hello ', after: 'world' },
        }),
      )
      expect(editor.state.doc.textContent).toBe('Hello world')
    },
  )

  describe('blocks copied or cut in Agaric (#7964)', () => {
    const SOURCE = '- [ ] tâche\n  - child\n'

    it('go in as the blocks they are, whatever else the clipboard holds', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, 'tâche', htmlOf(SOURCE))).toBe(true)

      expect(htmlToOutline).not.toHaveBeenCalled()
      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        expect.objectContaining({ input: { kind: 'blocks', text: SOURCE, cut: [] } }),
      )
    })

    it('carry the ids of the blocks last cut while the clipboard holds them', async () => {
      const { rememberCut } = await import('@/editor/pasted-input')
      onTestFinished(() => rememberCut([], ''))
      rememberCut(['CUT_1', 'CUT_2'], SOURCE)
      editor = await buildEditor(HELLO_WORLD)

      paste(editor, SOURCE)
      paste(editor, 'something else\n- later')

      expect(
        dispatchBlockCommand.mock.calls.map(([, detail]) => (detail as PasteBlocksDetail).input),
      ).toEqual([
        { kind: 'blocks', text: SOURCE, cut: ['CUT_1', 'CUT_2'] },
        { kind: 'text', text: 'something else\n- later' },
      ])
    })
  })

  it.each([
    ['at the start', 1, { before: '', after: 'Hello world' }],
    ['at the end', 12, { before: 'Hello world', after: '' }],
  ])('splices %s of the block', async (_name, caret, splice) => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(caret)

    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledWith(
      'PASTE_BLOCKS',
      expect.objectContaining({ splice }),
    )
  })

  // `after` ends the LAST pasted block, so it must be the text alone: a
  // `doc.cut` from the caret keeps the heading node, whose serialization
  // repeats the `## ` marker mid-text. The heading's tail and the paragraph
  // after it are two paragraphs, so a blank line separates them.
  it('sends lines after `•` as a list, and code as the lines of one block', async () => {
    editor = await buildEditor(EMPTY_PARAGRAPH)

    pasteForms(editor.view, '• a\n• b', '')
    pasteForms(editor.view, 'if a:\n  b\n\n  c', '')

    expect(
      dispatchBlockCommand.mock.calls.map(([, detail]) => (detail as PasteBlocksDetail).input.text),
    ).toEqual(['- a\n- b', 'if a:\n  b\\\n\\\n  c'])
  })

  it('pastes a drop from outside where it lands', async () => {
    editor = await buildEditor(HELLO_WORLD)
    editor.view.posAtCoords = () => ({ pos: 7, inside: 0 })
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', '- a\n- b')
    const drop = new Event('drop', { bubbles: true, cancelable: true })

    editor.view.dom.dispatchEvent(
      Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer }),
    )

    expect(drop.defaultPrevented).toBe(true)
    expect(dispatchBlockCommand).toHaveBeenCalledExactlyOnceWith(
      'PASTE_BLOCKS',
      expect.objectContaining({ splice: { before: 'Hello ', after: 'world' } }),
    )
  })

  it('leaves a drag of the editor’s own to the editor', async () => {
    editor = await buildEditor(HELLO_WORLD)
    const { view } = editor
    view.posAtCoords = () => ({ pos: 7, inside: 0 })
    view.dragging = { slice: view.state.doc.slice(1, 3), move: true }
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', '- a\n- b')
    const drop = new Event('drop', { bubbles: true, cancelable: true })

    view.dom.dispatchEvent(Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer }))

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  describe('pictures a page holds in itself', () => {
    const PICTURE = `<img src="data:image/png;base64,${'AAAA'.repeat(60)}">`

    it('go in after the text, less a dot that only counts and one of another program’s own', async () => {
      editor = await buildEditor(HELLO_WORLD)
      const files: string[] = []
      editor.view.dom.addEventListener('paste', (event) => {
        for (const { name, size } of (event as ClipboardEvent).clipboardData?.files ?? [])
          files.push(`${name} ${size}`)
      })
      htmlToOutline.mockReturnValue([{ content: 'x', depth: 0 }])
      let read = ''
      htmlToOutline.mockImplementation((body: ParentNode) => {
        read = (body as HTMLElement).innerHTML
        return [{ content: 'x', depth: 0 }]
      })
      const others = '<img src="file:///clip.png"><img src="data:image/png;base64,AAAA">'

      paste(editor, 'x', `<p>x</p>${others}${PICTURE}`)

      expect(files).toEqual(['image.png 180'])
      expect(read).not.toContain('base64')
    })

    it('go in alone, without the words that describe one', async () => {
      editor = await buildEditor(HELLO_WORLD)
      const files: string[] = []
      editor.view.dom.addEventListener('paste', (event) => {
        for (const { name } of (event as ClipboardEvent).clipboardData?.files ?? [])
          files.push(name)
      })

      expect(paste(editor, 'logo', PICTURE.replace('<img', '<img alt="logo"'))).toBe(true)

      expect(files).toEqual(['image.png'])
      expect(editor.getText()).toBe('Hello world')
    })

    it('go in after the plain text of a page that holds no block', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)
      const files: string[] = []
      editor.view.dom.addEventListener('paste', (event) => {
        for (const { name } of (event as ClipboardEvent).clipboardData?.files ?? [])
          files.push(name)
      })
      htmlToOutline.mockReturnValue([])

      paste(editor, 'x ', `<p>x</p>${PICTURE}`)

      expect(editor.getText()).toBe('Hello x world')
      expect(files).toEqual(['image.png'])
    })

    it('go to the block path with the blocks they came with', async () => {
      editor = await buildEditor(HELLO_WORLD)
      htmlToOutline.mockReturnValue([
        { content: 'a', depth: 0 },
        { content: 'b', depth: 0 },
      ])

      paste(editor, 'a\nb', `<p>a</p><p>b</p>${PICTURE}`)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        expect.objectContaining({ pictures: [expect.objectContaining({ size: 180 })] }),
      )
    })
  })

  it('splices mid-heading: the anchor keeps its marker, the text after the caret carries none', async () => {
    editor = await buildEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading here' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'next line' }] },
      ],
    })
    editor.commands.setTextSelection(9)

    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledWith(
      'PASTE_BLOCKS',
      expect.objectContaining({ splice: { before: '## Heading ', after: 'here\n\nnext line' } }),
    )
  })

  it('splices mid-quote: the cut leaves no empty `> ` line in the text after the caret', async () => {
    editor = await buildEditor({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted text' }] }],
        },
      ],
    })
    editor.commands.setTextSelection(8)

    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledWith(
      'PASTE_BLOCKS',
      expect.objectContaining({ splice: { before: '> quoted', after: ' text' } }),
    )
  })

  it('replaces a selection: the selected text is in no part of the splice', async () => {
    editor = await buildEditor(HELLO_BIG_WORLD)
    editor.commands.setTextSelection({ from: 7, to: 11 })

    expect(paste(editor, '- a\n- b')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledWith(
      'PASTE_BLOCKS',
      expect.objectContaining({
        splice: { before: 'Hello ', after: 'world', remaining: 'Hello world' },
      }),
    )
  })

  it('carries the block as a plain paste leaves it: the lines literal, at the caret', async () => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    paste(editor, '## Plan\n1. step\n')

    const [, detail] = dispatchBlockCommand.mock.calls[0] as [string, { asText: string }]
    expect(parse(detail.asText).content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Hello ## Plan' },
          { type: 'hardBreak' },
          { type: 'text', text: '1. stepworld' },
        ],
      },
    ])
  })

  it('routes an outline when the HTML beside it is unusable (a bare wrapper)', async () => {
    editor = await buildEditor(EMPTY_PARAGRAPH)
    const html = '<html><body><!--StartFragment--><!--EndFragment--></body></html>'

    expect(paste(editor, '- a\n- b', html)).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text: '- a\n- b' },
      splice: { before: '', after: '' },
      asText: expect.any(String),
    })
  })

  describe('lines copied from Edit as Markdown', () => {
    function pasteFromBuffer(ed: Editor, source: string): void {
      const { text, html } = copiedFromBuffer(source)
      expect([text, html.includes('data-pm-slice')]).toEqual([source, true])
      pasteForms(ed.view, text, html)
    }

    it.each(['# Head\n\n**b**\n\n- one\n  - two', '- item', '• no item\n• in Markdown'])(
      'go to the block path as their text: %j',
      async (text) => {
        editor = await buildEditor(HELLO_WORLD)
        editor.commands.setTextSelection(7)

        pasteFromBuffer(editor, text)

        expect(dispatchBlockCommand).toHaveBeenCalledExactlyOnceWith(
          'PASTE_BLOCKS',
          expect.objectContaining({
            input: { kind: 'text', text },
            splice: { before: 'Hello ', after: 'world' },
          }),
        )
      },
    )

    it.each([
      ['\\*big\\* ', 'Hello *big* world'],
      ['big ', 'Hello big world'],
    ])('go in the text when they are one: %j', async (text, line) => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      pasteFromBuffer(editor, text)

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
      expect(htmlToOutline).not.toHaveBeenCalled()
      expect(editor.state.doc.textContent).toBe(line)
    })
  })

  it('pastes a file’s front matter alone as its lines, over the selection', async () => {
    editor = await buildEditor(HELLO_BIG_WORLD)
    editor.commands.setTextSelection({ from: 7, to: 11 })

    expect(paste(editor, '---\ntitle: x\n---\n')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: 'text', text: 'Hello ---' },
      { type: 'hardBreak' },
      { type: 'text', text: 'title: x' },
      { type: 'hardBreak' },
      { type: 'text', text: '---world' },
    ])
  })

  it.each([
    ['a single line', 'just one line'],
    ['a single line with blank lines around it', '\n  one line\n\n'],
    ['a single task line (TaskPaste owns it)', '- [ ] buy milk'],
    ['a single task line with trailing blank lines', '- [x] done\n\n'],
    ['a lone dash', '-'],
  ])('leaves %s to the other paste handlers (inline)', async (_name, text) => {
    editor = await buildEditor(EMPTY_PARAGRAPH)

    expect(paste(editor, text)).toBe(false)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  it('keeps text pasted inside a code block literal', async () => {
    editor = await buildEditor({
      type: 'doc',
      content: [{ type: 'codeBlock', attrs: { language: 'js' } }],
    })

    expect(paste(editor, '- a\n- b')).toBe(false)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  // The splice cuts the block's doc at the cursor,
  // which would leave two tables with rows short of the header's cells, or two
  // lists. Inside one, a multi-line paste takes the literal path instead.
  const cell = (type: 'tableHeader' | 'tableCell', text: string) => ({
    type,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  const TABLE_DOC = {
    type: 'doc',
    content: [
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', 'A'), cell('tableHeader', 'B')] },
          { type: 'tableRow', content: [cell('tableCell', 'one'), cell('tableCell', 'two')] },
        ],
      },
    ],
  }
  const item = (text: string) => ({
    type: 'listItem',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  const LIST_DOC = {
    type: 'doc',
    content: [{ type: 'bulletList', content: [item('one'), item('two')] }],
  }
  const PASTED_AFTER_ONE = [
    { type: 'text', text: 'onea' },
    { type: 'hardBreak' },
    { type: 'text', text: 'b' },
  ]

  /** The position right after the text node `text`. */
  function endOf(ed: Editor, text: string): number {
    let end = 0
    ed.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === text) end = pos + text.length
    })
    return end
  }

  it('pastes literal lines into a table cell: one table, every row the width of the header', async () => {
    editor = await buildEditor(TABLE_DOC)
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    const { doc } = editor.state
    expect(doc.childCount).toBe(1)
    const table = doc.child(0)
    expect(table.type.name).toBe('table')
    const widths = Array.from({ length: table.childCount }, (_, i) => table.child(i).childCount)
    expect(widths).toEqual([2, 2])
    expect(table.child(1).child(0).child(0).toJSON().content).toEqual(PASTED_AFTER_ONE)
  })

  it('links the lines pasted into a table cell that are an address, but not in a plain paste', async () => {
    const [ONE, TWO] = ['https://news.example/one', 'https://news.example/two']
    const link = (text: string) => ({
      type: 'text',
      marks: [
        expect.objectContaining({ type: 'link', attrs: expect.objectContaining({ href: text }) }),
      ],
      text,
    })
    editor = await buildEditor(TABLE_DOC, [Link])
    const filled = () => editor?.state.doc.child(0).child(1).child(0).child(0).toJSON().content
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, `${ONE}\nand\n  ${TWO}`)).toBe(true)

    expect(filled()).toEqual([
      { type: 'text', text: 'one' },
      link(ONE),
      { type: 'hardBreak' },
      { type: 'text', text: 'and' },
      { type: 'hardBreak' },
      { type: 'text', text: '  ' },
      link(TWO),
    ])

    editor.destroy()
    editor = await buildEditor(TABLE_DOC, [Link])
    editor.commands.setTextSelection(endOf(editor, 'one'))
    keyDown(editor, { key: 'V', ctrlKey: true, shiftKey: true })
    expect(paste(editor, `${ONE}\n${TWO}`)).toBe(true)
    expect(filled()).toEqual([
      { type: 'text', text: `one${ONE}` },
      { type: 'hardBreak' },
      { type: 'text', text: TWO },
    ])
  })

  it('pastes an address into a table cell as text where the editor has no links', async () => {
    editor = await buildEditor(TABLE_DOC)
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, 'https://news.example/one\nb')).toBe(true)

    expect(editor.state.doc.child(0).child(1).child(0).child(0).toJSON().content).toEqual([
      { type: 'text', text: 'onehttps://news.example/one' },
      { type: 'hardBreak' },
      { type: 'text', text: 'b' },
    ])
  })

  it('leaves cells to the table they are pasted in, and takes them anywhere else', async () => {
    const CELLS = '<table><tr><td>x</td><td>y</td></tr></table>'
    editor = await buildEditor(TABLE_DOC)
    editor.commands.setTextSelection(endOf(editor, 'one'))
    expect(paste(editor, 'x\ty', CELLS)).toBe(false)
    expect(paste(editor, 'x\ty\nz\tw')).toBe(false)
    expect(dispatchBlockCommand).not.toHaveBeenCalled()

    editor.destroy()
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)
    expect(paste(editor, 'x\ty\nz\tw')).toBe(true)
  })

  it('pastes literal lines into a nested list item: one list, its items intact', async () => {
    editor = await buildEditor(LIST_DOC)
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, '- a\n- b')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    const { doc } = editor.state
    expect(doc.childCount).toBe(1)
    const list = doc.child(0)
    expect(list.type.name).toBe('bulletList')
    const items = Array.from({ length: list.childCount }, (_, i) => list.child(i).type.name)
    expect(items).toEqual(['listItem', 'listItem'])
    expect(list.child(0).child(0).toJSON().content).toEqual([
      { type: 'text', text: 'one- a' },
      { type: 'hardBreak' },
      { type: 'text', text: '- b' },
    ])
  })

  it('pastes structural HTML into a table cell as literal text: no blocks, one table', async () => {
    const ed = await buildEditor(TABLE_DOC)
    editor = ed
    ed.commands.setTextSelection(endOf(ed, 'one'))
    htmlToOutline.mockReturnValue([{ content: '# Title', depth: 0 }])

    expect(paste(ed, 'Title', '<h1>Title</h1>')).toBe(true)
    await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('Title'))

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    const { doc } = ed.state
    expect(doc.childCount).toBe(1)
    const table = doc.child(0)
    expect(table.type.name).toBe('table')
    const widths = Array.from({ length: table.childCount }, (_, i) => table.child(i).childCount)
    expect(widths).toEqual([2, 2])
    expect(table.child(1).child(0).textContent).toBe('oneTitle')
  })

  it('pastes a spreadsheet’s row into a list item as its plain text, not as a table', async () => {
    const ed = await buildEditor(LIST_DOC)
    editor = ed
    ed.commands.setTextSelection(endOf(ed, 'one'))
    htmlToOutline.mockReturnValue([{ content: '| a | b |\n| --- | --- |', depth: 0 }])

    expect(paste(ed, 'a\tb', '<table><tr><td>a</td><td>b</td></tr></table>')).toBe(true)
    await vi.waitFor(() => expect(ed.state.doc.child(0).child(0).textContent).toBe('onea\tb'))

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  it('pastes a copied block into a list item as its line, and one line with its escapes off', async () => {
    editor = await buildEditor(LIST_DOC)
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, 'copied', htmlOf('copied\n'))).toBe(true)
    expect(editor.state.doc.child(0).child(0).textContent).toBe('onecopied')
    expect(paste(editor, '\\*x\\*', htmlOf('\\*x\\*'))).toBe(true)
    expect(editor.state.doc.child(0).child(0).textContent).toBe('onecopied*x*')

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  it('pastes words copied in Agaric with the space after them', async () => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    expect(paste(editor, 'big ', htmlOf('big '))).toBe(true)

    expect(editor.state.doc.textContent).toBe('Hello big world')
    expect(htmlToOutline).not.toHaveBeenCalled()
    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  it('leaves a list line after a no-break space to the default paste, the page it names not made', async () => {
    editor = await buildEditor(HELLO_WORLD)

    expect(paste(editor, '\u00A0- [[Page]]')).toBe(false)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  // `text/html` with no `text/plain`: the literal
  // path inserts the blocks' text, one per line, over the selection, rather
  // than replacing it by nothing or dropping the paste.
  it('pastes the blocks’ text into a table cell when the HTML paste has no plain text', async () => {
    const ed = await buildEditor(TABLE_DOC)
    editor = ed
    const end = endOf(ed, 'one')
    ed.commands.setTextSelection({ from: end - 3, to: end })
    htmlToOutline.mockReturnValue([
      { content: '# Title', depth: 0 },
      { content: 'Body', depth: 0 },
    ])

    expect(paste(ed, '', '<h1>Title</h1><p>Body</p>')).toBe(true)
    await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('Body'))

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(ed.state.doc.child(0).child(1).child(0).child(0).toJSON().content).toEqual([
      { type: 'text', text: '# Title' },
      { type: 'hardBreak' },
      { type: 'text', text: 'Body' },
    ])
  })

  it('keeps a list item’s marker in the blocks’ text pasted into a table cell', async () => {
    const ed = await buildEditor(TABLE_DOC)
    editor = ed
    ed.commands.setTextSelection(endOf(ed, 'one'))
    htmlToOutline.mockReturnValue([
      { content: 'item', depth: 0, listMarker: '- ' },
      { content: 'Body', depth: 0 },
    ])

    expect(paste(ed, '', '<ul><li>item</li></ul><p>Body</p>')).toBe(true)
    await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('Body'))

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(ed.state.doc.child(0).child(1).child(0).child(0).toJSON().content).toEqual([
      { type: 'text', text: 'one- item' },
      { type: 'hardBreak' },
      { type: 'text', text: 'Body' },
    ])
  })

  it('pastes as literal lines after Ctrl+Shift+V: no blocks, no markdown read', async () => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    keyDown(editor, { key: 'V', ctrlKey: true, shiftKey: true })
    expect(paste(editor, '## Plan\n- step')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(editor.getJSON().content?.map((node) => node.content)).toEqual([
      [
        { type: 'text', text: 'Hello ## Plan' },
        { type: 'hardBreak' },
        { type: 'text', text: '- stepworld' },
      ],
    ])
  })

  it('pastes as literal lines after Cmd+Shift+V, replacing a selection', async () => {
    editor = await buildEditor(HELLO_BIG_WORLD)
    editor.commands.setTextSelection({ from: 7, to: 11 })

    keyDown(editor, { key: 'v', metaKey: true, shiftKey: true })
    expect(paste(editor, 'a\nb')).toBe(true)

    expect(editor.getJSON().content?.map((node) => node.content)).toEqual([
      [{ type: 'text', text: 'Hello a' }, { type: 'hardBreak' }, { type: 'text', text: 'bworld' }],
    ])
  })

  it('reads the chord for one paste only: a later key clears it', async () => {
    editor = await buildEditor(EMPTY_PARAGRAPH)

    keyDown(editor, { key: 'V', ctrlKey: true, shiftKey: true })
    keyDown(editor, { key: 'a' })
    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
  })

  it('reads a plain Ctrl+V as a normal paste', async () => {
    editor = await buildEditor(EMPTY_PARAGRAPH)

    keyDown(editor, { key: 'v', ctrlKey: true })
    expect(paste(editor, 'a\nb')).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
  })

  // Only the block path resolves a page name and writes a foreign
  // form in Agaric's, so one line holding either goes there, spliced at the
  // caret.
  it.each([
    ['a [[Name]] link', 'see [[Fresh page]] now'],
    ['a labelled [[Name|label]] link', '[[Fresh page|label]]'],
    ['a Logseq [label]([[Name]]) link', '[alias]([[Fresh page]])'],
    ['a [[Name]] link with blank lines around it', '\n see [[Fresh page]]\n\n'],
    ['a Logseq ^^highlight^^', 'x ^^y^^'],
    ['LaTeX \\(math\\)', 'area \\(x^2\\) here'],
    ['LaTeX \\[math\\]', 'see \\[\\pi r^2\\]'],
    ['an Obsidian ![[Note]] embed', '![[Fresh page]]'],
  ])('routes one line holding %s as text, spliced at the caret', async (_name, text) => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    expect(paste(editor, text)).toBe(true)

    expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
    expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', {
      input: { kind: 'text', text },
      splice: { before: 'Hello ', after: 'world' },
      asText: expect.any(String),
    })
    expect(editor.state.doc.textContent).toBe('Hello world')
  })

  it.each([
    ['a #tag, which the save makes a tag', 'see #fresh'],
    ['a ref by id', '[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'],
    ['a name in inline code', '`[[Fresh page]]`'],
    ['a lone caret', 'x^2 and (y)'],
  ])('leaves one line holding %s off the block path', async (_name, text) => {
    editor = await buildEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    paste(editor, text)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  // Inside a table or a list the splice would cut it in two.
  it.each([
    ['a table cell', () => TABLE_DOC],
    ['a list item', () => LIST_DOC],
  ])('leaves one line naming a page in %s off the block path', async (_name, doc) => {
    editor = await buildEditor(doc())
    editor.commands.setTextSelection(endOf(editor, 'one'))

    paste(editor, ' see [[Fresh page]]')

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })

  it.each([
    ['a table cell', () => TABLE_DOC],
    ['a list item', () => LIST_DOC],
  ])('leaves one line after a list’s sign in %s off the block path', async (_name, doc) => {
    editor = await buildEditor(doc())
    editor.commands.setTextSelection(endOf(editor, 'one'))

    expect(paste(editor, '• milk')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(editor.state.doc.textContent).toContain('one• milk')
  })

  it.each([
    ['a table cell', () => TABLE_DOC],
    ['a list item', () => LIST_DOC],
  ])('leaves one line holding a foreign form in %s off the block path', async (_name, doc) => {
    editor = await buildEditor(doc())
    editor.commands.setTextSelection(endOf(editor, 'one'))

    paste(editor, ' x ^^y^^')

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
  })
})

async function buildMarkedEditor(content: object): Promise<Editor> {
  const { HtmlPaste } = await loadModule()
  return new Editor({
    element: document.createElement('div'),
    extensions: [Document, TaskParagraph, Text, HardBreak, Bold, Italic, Code, Link, HtmlPaste],
    content,
  })
}

describe('handlePaste — one pasted line is read as inline markdown (#5160 N11)', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  /** An editor with the marks a line of markdown can carry. */
  function paste(ed: Editor, plain: string): boolean {
    const data = new DataTransfer()
    data.setData('text/plain', plain)
    const event = new ClipboardEvent('paste', { clipboardData: data })
    return (
      ed.view.someProp('handlePaste', (fn) =>
        fn(ed.view, event, ed.view.state.selection.content()),
      ) ?? false
    )
  }

  const LINK = { type: 'link', attrs: expect.objectContaining({ href: 'https://example.com' }) }

  it('inserts the line at the caret with its marks and links', async () => {
    editor = await buildMarkedEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    expect(paste(editor, '**big** [docs](https://example.com) ')).toBe(true)

    expect(dispatchBlockCommand).not.toHaveBeenCalled()
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: 'text', text: 'Hello ' },
      { type: 'text', text: 'big', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'docs', marks: [LINK] },
      { type: 'text', text: ' world' },
    ])
  })

  it('reads the one line of a paste with blank lines around it, replacing a selection', async () => {
    editor = await buildMarkedEditor(HELLO_BIG_WORLD)
    editor.commands.setTextSelection({ from: 7, to: 10 })

    expect(paste(editor, '\n*small*\n\n')).toBe(true)

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: 'text', text: 'Hello ' },
      { type: 'text', text: 'small', marks: [{ type: 'italic' }] },
      { type: 'text', text: ' world' },
    ])
  })

  it.each([
    ['plain words', 'just text\n', 'just text'],
    ['an address', 'https://example.com\r\n', 'https://example.com'],
  ])('puts %s in the line without the line break after them', async (_name, text, words) => {
    editor = await buildMarkedEditor(HELLO_WORLD)
    editor.commands.setTextSelection(7)

    editor.view.pasteText(text)

    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.doc.textContent).toBe(`Hello ${words}world`)
  })

  it('keeps a link after a delimiter that never closes', async () => {
    editor = await buildMarkedEditor(EMPTY_PARAGRAPH)

    expect(paste(editor, '*Note: see [docs](https://example.com)')).toBe(true)

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: 'text', text: '*Note: see ' },
      { type: 'text', text: 'docs', marks: [LINK] },
    ])
  })

  it.each([
    ['plain text', 'just text, 5 * 3 = 15'],
    ['a bare URL, which ExternalLink links and prefetches', 'https://example.com'],
    ['a task line, which TaskPaste owns', '- [ ] **buy** milk'],
    ['a line the schema cannot hold (no math node here)', 'area $x^2$'],
  ])('leaves %s to the other paste handlers', async (_name, text) => {
    editor = await buildMarkedEditor(EMPTY_PARAGRAPH)

    expect(paste(editor, text)).toBe(false)

    expect(editor.state.doc.textContent).toBe('')
  })
})

// Where pasted text lands on the paths the cases above leave open: a failed
// or empty conversion, a lone block that must stay a block, the literal
// lines, the chord, and the splice around wrappers.
describe('html paste — every path lands the pasted text', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
    vi.restoreAllMocks()
  })

  function paste(ed: Editor, plain: string, html?: string): boolean {
    const data = new DataTransfer()
    data.setData('text/plain', plain)
    if (html !== undefined) data.setData('text/html', html)
    return pasteEvent(ed, new ClipboardEvent('paste', { clipboardData: data }))
  }

  function pasteEvent(ed: Editor, event: ClipboardEvent): boolean {
    return (
      ed.view.someProp('handlePaste', (fn) =>
        fn(ed.view, event, ed.view.state.selection.content()),
      ) ?? false
    )
  }

  function keyDown(ed: Editor, init: KeyboardEventInit): void {
    const event = new KeyboardEvent('keydown', init)
    ed.view.someProp('handleKeyDown', (fn) => fn(ed.view, event))
  }

  function blockText(text: string, splice: PasteSplice) {
    return {
      input: { kind: 'text', text },
      splice,
      asText: expect.any(String),
    }
  }

  const AT_CARET = { before: 'Hello ', after: 'world' }
  const AT_START = { before: '', after: 'Hello world' }

  describe('convertAndInsert', () => {
    it('pastes the plain text when the conversion throws, and logs why', async () => {
      const { convertAndInsert } = await loadModule()
      const warn = vi.spyOn(logger, 'warn')
      const failure = new Error('boom')
      htmlToOutline.mockImplementation(() => {
        throw failure
      })
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<p>x</p>'), 'pasted ')

      expect(editor.state.doc.textContent).toBe('Hello pasted world')
      expect(warn).toHaveBeenCalledWith(
        'htmlPaste',
        'conversion failed; falling back to plain text',
        undefined,
        failure,
      )
    })

    it('keeps the selection when a failed conversion has no plain text to paste', async () => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockImplementation(() => {
        throw new Error('boom')
      })
      editor = await buildEditor(HELLO_BIG_WORLD)
      editor.commands.setTextSelection({ from: 7, to: 11 })

      convertAndInsert(editor.view, bodyOf('<p>x</p>'), '')

      expect(editor.state.doc.textContent).toBe('Hello big world')
    })

    it.each([
      ['a lone nested block', { content: 'nested', depth: 1 }, 'nested\n'],
      ['a lone task', { content: 'buy', depth: 0, todoState: 'TODO' }, '- [ ] buy\n'],
      ['a lone item numbered past 9', { content: '12. twelve', depth: 0 }, '\\12. twelve\n'],
      ['a lone `*` task', { content: '* [x] done', depth: 0 }, '\\* [x] done\n'],
      ['a lone two-line block', { content: 'one\ntwo', depth: 0 }, 'one\ntwo\n'],
    ])('sends %s as a block, not inline', async (_name, block, text) => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockReturnValue([block])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<p>x</p>'), 'x')

      expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', blockText(text, AT_CARET))
      expect(editor.state.doc.textContent).toBe('Hello world')
    })

    // Browsers and word processors copy a part of one inside its element.
    it.each([
      ['heading', { content: '## Sub', depth: 0 }, '## Sub\n'],
      ['list item', { content: 'Sub', depth: 0, listMarker: '- ' }, '- Sub\n'],
    ])(
      'puts a lone %s in a line as its text, and over a whole line as the block it is (#7964)',
      async (_name, block, text) => {
        const { convertAndInsert } = await loadModule()
        htmlToOutline.mockReturnValue([block])
        editor = await buildEditor(HELLO_WORLD)
        editor.commands.setTextSelection(7)

        convertAndInsert(editor.view, bodyOf('<p>x</p>'), 'x')

        expect(editor.state.doc.textContent).toBe('Hello Subworld')
        expect(dispatchBlockCommand).not.toHaveBeenCalled()

        editor.commands.selectAll()
        convertAndInsert(editor.view, bodyOf('<p>x</p>'), 'x')

        expect(dispatchBlockCommand).toHaveBeenCalledWith(
          'PASTE_BLOCKS',
          blockText(text, { before: '', after: '', remaining: '' }),
        )
      },
    )

    it.each([
      ['the start', 1, 'SubHello world'],
      ['the end', 12, 'Hello worldSub'],
    ])('puts a lone heading at %s of a line in it as its text (#7964)', async (_, caret, line) => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockReturnValue([{ content: '## Sub', depth: 0 }])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(caret)

      convertAndInsert(editor.view, bodyOf('<h2>Sub</h2>'), 'Sub')

      expect(editor.state.doc.textContent).toBe(line)
      expect(dispatchBlockCommand).not.toHaveBeenCalled()
    })

    it('keeps a `#` past the start of a list item put in a line', async () => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockReturnValue([{ content: 'C# notes', depth: 0, listMarker: '- ' }])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<ul><li>C# notes</li></ul>'), 'C# notes')

      expect(editor.state.doc.textContent).toBe('Hello C# notesworld')
    })

    it('inlines a lone line with a list marker past its start', async () => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockReturnValue([{ content: 'a - b ', depth: 0 }])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<p>a - b</p>'), 'a - b')

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
      expect(editor.state.doc.textContent).toBe('Hello a - b world')
    })

    it('inlines a lone line shaped like a `*` item as its text, without splitting the block', async () => {
      const { convertAndInsert } = await loadModule()
      htmlToOutline.mockReturnValue([{ content: '* item ', depth: 0 }])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<div>* item</div>'), '* item')

      expect(editor.getJSON().content).toEqual([
        {
          type: 'paragraph',
          attrs: { todoState: null },
          content: [{ type: 'text', text: 'Hello * item world' }],
        },
      ])
    })

    it('pastes a line as its text when the schema lacks one of its marks, and logs why', async () => {
      const { convertAndInsert } = await loadModule()
      const warn = vi.spyOn(logger, 'warn')
      htmlToOutline.mockReturnValue([{ content: '**big** deal ', depth: 0 }])
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      convertAndInsert(editor.view, bodyOf('<p><b>big</b> deal</p>'), 'big deal')

      expect(editor.state.doc.textContent).toBe('Hello **big** deal world')
      expect(warn).toHaveBeenCalledWith(
        'htmlPaste',
        'inline insert failed; falling back to text',
        undefined,
        expect.any(Error),
      )
    })
  })

  describe('handlePaste', () => {
    it('reads whitespace-only HTML as no HTML: the text goes to the block path', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, 'a\nb', '<p> \n\t </p>')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', blockText('a\nb', AT_CARET))
    })

    it('leaves a paste with no clipboard data to the default paste', async () => {
      editor = await buildEditor(HELLO_WORLD)

      expect(pasteEvent(editor, new ClipboardEvent('paste'))).toBe(false)

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
      expect(editor.state.doc.textContent).toBe('Hello world')
    })

    it('leaves an empty paste to the default paste', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(1)

      expect(paste(editor, '')).toBe(false)

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
    })

    it('leaves one line with a blank line of spaces after it inline', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(1)

      expect(paste(editor, 'just one line\n   ')).toBe(false)

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
    })

    it.each([
      ['an indented bullet', '  - indented'],
      ['an item numbered past 9', '12. twelve'],
      ['a bullet with two spaces', '-  wide'],
      ['a bullet after a blank line', '\n- only one'],
    ])('routes %s at the start of the block as text', async (_name, text) => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(1)

      expect(paste(editor, text)).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith('PASTE_BLOCKS', blockText(text, AT_START))
    })

    it('leaves a line with a Windows path, whose backslashes are not math, inline', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, 'C:\\dir\\notes')).toBe(true)

      expect(editor.state.doc.textContent).toBe('Hello C:\\dir\\notesworld')
      expect(dispatchBlockCommand).not.toHaveBeenCalled()
    })

    it('links a line only the paste reads as a URL, which ExternalLink rejects', async () => {
      const { HtmlPaste } = await loadModule()
      editor = new Editor({
        element: document.createElement('div'),
        extensions: [Document, TaskParagraph, Text, Link, HtmlPaste],
        content: EMPTY_PARAGRAPH,
      })

      expect(paste(editor, 'https://[x')).toBe(true)

      expect(editor.getJSON().content?.[0]?.content).toEqual([
        {
          type: 'text',
          text: 'https://[x',
          marks: [{ type: 'link', attrs: expect.objectContaining({ href: 'https://[x' }) }],
        },
      ])
    })

    it.each([
      '__init__',
      '__cafe\u0301__',
      'in foo.__main__, and __my_var__.py',
      'a*b*c',
      'C:\\Users\\ann\\.ssh\\_x',
      '\\d+\\.\\d*',
    ])('keeps every sign of %s', async (text) => {
      editor = await buildMarkedEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, text)).toBe(true)

      expect(editor.getJSON().content?.[0]?.content).toEqual([
        { type: 'text', text: `Hello ${text}world` },
      ])
    })

    it('reads the signs of a query as Agaric copied them', async () => {
      editor = await buildMarkedEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, '{{query \\_\\_init\\_\\_ state:TODO}} ')).toBe(true)

      expect(editor.getText()).toBe('Hello {{query __init__ state:TODO}} world')
    })

    it('keeps an address with such signs whole', async () => {
      editor = await buildMarkedEditor(EMPTY_PARAGRAPH)

      expect(paste(editor, 'see https://a.b/__c__/d*e in a*b')).toBe(true)

      expect(editor.getJSON().content?.[0]?.content).toEqual([
        { type: 'text', text: 'see ' },
        {
          type: 'text',
          text: 'https://a.b/__c__/d*e',
          marks: [
            {
              type: 'link',
              attrs: expect.objectContaining({ href: 'https://a.b/__c__/d*e' }),
            },
          ],
        },
        { type: 'text', text: ' in a*b' },
      ])
    })

    it('reads the Markdown around a name, and code as it is', async () => {
      editor = await buildMarkedEditor(EMPTY_PARAGRAPH)

      expect(paste(editor, '**see** __init__ and *all* of __two words__ in `a\\.b`')).toBe(true)

      expect(editor.getJSON().content?.[0]?.content).toEqual([
        { type: 'text', text: 'see', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' __init__ and ' },
        { type: 'text', text: 'all', marks: [{ type: 'italic' }] },
        { type: 'text', text: ' of ' },
        { type: 'text', text: 'two words', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' in ' },
        { type: 'text', text: 'a\\.b', marks: [{ type: 'code' }] },
      ])
    })

    it('reads the one line of a paste after a line of spaces', async () => {
      editor = await buildMarkedEditor(HELLO_WORLD)
      editor.commands.setTextSelection(7)

      expect(paste(editor, '   \n*one* ')).toBe(true)

      expect(editor.state.doc.textContent).toBe('Hello one world')
    })

    it('leaves a line the schema cannot hold to the default paste, and logs why', async () => {
      const warn = vi.spyOn(logger, 'warn')
      editor = await buildEditor(HELLO_WORLD)

      expect(paste(editor, 'area $x^2$')).toBe(false)

      expect(warn).toHaveBeenCalledWith(
        'htmlPaste',
        'one-line paste holds nodes the schema lacks; leaving it to the default paste',
        undefined,
        expect.any(Error),
      )
    })

    it('splices a select-all paste: nothing before it, nothing after it', async () => {
      editor = await buildEditor(HELLO_WORLD)
      editor.commands.selectAll()

      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        blockText('a\nb', { before: '', after: '', remaining: '' }),
      )
    })

    it('keeps the rest of a quote after the caret, a nested list included', async () => {
      editor = await buildEditor({
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'first quote' }] },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }],
                  },
                ],
              },
            ],
          },
        ],
      })
      editor.commands.setTextSelection(7)

      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        blockText('a\nb', { before: '> first', after: ' quote\n> - item' }),
      )
    })

    it('drops the quotes the cut leaves empty after the caret, a nested one included', async () => {
      editor = await buildEditor({
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content: [
              {
                type: 'blockquote',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'deep quote' }] }],
              },
            ],
          },
        ],
      })
      editor.commands.setTextSelection(7)

      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        blockText('a\nb', { before: '> > deep', after: ' quote' }),
      )
    })

    it('keeps an empty paragraph after the caret’s block', async () => {
      editor = await buildEditor({
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Heading here' }],
          },
          { type: 'paragraph' },
          { type: 'paragraph', content: [{ type: 'text', text: 'next line' }] },
        ],
      })
      editor.commands.setTextSelection(9)

      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        blockText('a\nb', { before: '## Heading ', after: 'here\n\n\n\nnext line' }),
      )
    })

    it('pastes one list line into a table cell as a literal line', async () => {
      editor = await buildEditor({
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }],
                  },
                ],
              },
            ],
          },
        ],
      })
      editor.commands.setTextSelection(7)

      expect(paste(editor, '- a')).toBe(true)

      expect(dispatchBlockCommand).not.toHaveBeenCalled()
      expect(editor.state.doc.textContent).toBe('one- a')
    })

    it('pastes every line break kind as a hard break, trailing ones dropped, after Ctrl+Shift+V', async () => {
      editor = await buildEditor(EMPTY_PARAGRAPH)

      keyDown(editor, { key: 'V', ctrlKey: true, shiftKey: true })
      expect(paste(editor, 'a\r\nb\rc\n\n')).toBe(true)

      expect(editor.getJSON().content?.[0]?.content).toEqual([
        { type: 'text', text: 'a' },
        { type: 'hardBreak' },
        { type: 'text', text: 'b' },
        { type: 'hardBreak' },
        { type: 'text', text: 'c' },
      ])
    })

    it('converts the HTML of a Ctrl+Shift+V paste that carries no plain text', async () => {
      const ed = await buildEditor(HELLO_WORLD)
      editor = ed
      ed.commands.setTextSelection(7)
      htmlToOutline.mockReturnValue([{ content: 'bold ', depth: 0 }])

      keyDown(ed, { key: 'V', ctrlKey: true, shiftKey: true })
      expect(paste(ed, '', '<p>bold</p>')).toBe(true)

      await vi.waitFor(() => expect(ed.state.doc.textContent).toBe('Hello bold world'))
    })

    it.each([
      ['Shift+V', { key: 'V', shiftKey: true }],
      ['Ctrl+Shift+B', { key: 'B', ctrlKey: true, shiftKey: true }],
    ])('reads a paste after %s as a normal paste', async (_name, init) => {
      editor = await buildEditor(EMPTY_PARAGRAPH)

      keyDown(editor, init)
      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
    })

    it('reads the paste after a Ctrl+Shift+V paste as a normal paste', async () => {
      editor = await buildEditor(EMPTY_PARAGRAPH)

      keyDown(editor, { key: 'V', ctrlKey: true, shiftKey: true })
      paste(editor, 'x\ny')
      expect(paste(editor, 'a\nb')).toBe(true)

      expect(dispatchBlockCommand).toHaveBeenCalledTimes(1)
      expect(dispatchBlockCommand).toHaveBeenCalledWith(
        'PASTE_BLOCKS',
        expect.objectContaining({ input: { kind: 'text', text: 'a\nb' } }),
      )
    })

    it('lets a typed key through: its keydown is not taken', async () => {
      editor = await buildEditor(EMPTY_PARAGRAPH)
      const event = new KeyboardEvent('keydown', { key: 'a', cancelable: true, bubbles: true })

      editor.view.dom.dispatchEvent(event)

      expect(event.defaultPrevented).toBe(false)
    })
  })
})
