/**
 * Page mode's paste of Markdown text (`page-paste.ts`): the blocks it reads
 * as, as block mode's paste reads them, at their depths with their
 * marks and list styles, and the pastes it leaves to ProseMirror.
 */

import { invoke } from '@tauri-apps/api/core'
import type { Editor } from '@tiptap/core'
import { AllSelection, NodeSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { pasteForms } from '@/editor/extensions/copy-forms'
import {
  blockId,
  caret,
  idMinter,
  openPage,
  posIn,
  rowsOf,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { listSource } from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { PageLists } from '@/editor/page-mode/page-lists'
import { pastedBlocks } from '@/editor/page-mode/page-paste'
import { leadingTask } from '@/editor/page-mode/page-tasks'
import type { LinkMetadata } from '@/lib/bindings'
import { logger } from '@/lib/logger'

const A = blockId(1)
const B = blockId(2)
const LINK: LinkMetadata = {
  url: 'https://x.com',
  title: null,
  favicon_url: null,
  description: null,
  fetched_at: 0,
  auth_required: false,
}
const NEW = idMinter()
const [N1, N2, N3] = [NEW(), NEW(), NEW()]

let editor: ReturnType<typeof openPage> | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function open(rows: Parameters<typeof openPage>[0]) {
  editor = openPage(rows, idMinter())
  return editor
}

/** `rows` in page mode with list styles, and what holds them. */
function openWithLists(rows: Parameters<typeof openPage>[0]) {
  const lists = new PageLists(
    {},
    rows.map(([id, depth]) => ({ id, depth })),
    () => false,
  )
  const source = listSource(lists)
  editor = openPage(rows, idMinter(), undefined, source)
  return { editor, lists, setStyle: source.setStyle }
}

/** Paste `text` as Ctrl+V does with only text on the clipboard; `pasteText` is Shift's plain paste. */
function paste(ed: Editor, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] },
  })
  ed.view.dom.dispatchEvent(event)
}

/** Paste as Ctrl+V does with `html` beside its `text` on the clipboard. */
function pasteHtml(ed: Editor, html: string, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
      files: [],
    },
  })
  ed.view.dom.dispatchEvent(event)
}

/**
 * Paste into `ed` and close it before the paste's HTML is read, then wait until the same paste,
 * begun after it in a page left open, has landed: the closed page's read has finished by then.
 */
async function pasteThenClose(ed: Editor, html: string, text: string): Promise<void> {
  pasteHtml(ed, html, text)
  ed.destroy()
  editor = null
  const other = openPage([[B, 0, '']], idMinter())
  try {
    caret(other, 0, 0)
    pasteHtml(other, html, text)
    await vi.waitFor(() => expect(other.state.doc.textContent).not.toBe(''))
  } finally {
    other.destroy()
  }
}

describe('pastedBlocks', () => {
  it('reads list items, nested ones one deeper, and the paragraph after them', () => {
    const blocks = pastedBlocks('- a\n  - b\n    - c\n- d\n\npara')
    expect(blocks.map((b) => b.depth)).toEqual([0, 1, 2, 0, 0])
    expect(blocks.map((b) => b.content[0]?.content?.[0]?.text)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'para',
    ])
  })

  it('reads a heading and a fence as a block each, the fence’s lines its own', () => {
    const blocks = pastedBlocks('# Head\n\n```\n- not an item\n```')
    expect(blocks.map((b) => b.content.map((node) => node.type))).toEqual([
      ['heading'],
      ['codeBlock'],
    ])
  })

  it('reads each line that holds no Markdown as a paragraph', () => {
    const blocks = pastedBlocks('from\n\n\toutside\nC:\\path\\x')
    expect(blocks.map((b) => [b.depth, b.plain, b.content[0]?.content?.[0]?.text])).toEqual([
      [0, true, 'from'],
      [0, true, '\toutside'],
      [0, true, 'C:\\path\\x'],
    ])
  })

  it('reads each list kind as block mode does (#6190): `-` and `*` bullets, `1.` numbered, `+` and a task plain', () => {
    const blocks = pastedBlocks('- a\n* b\n1. c\n   + d\n- [ ] t')
    expect(blocks.map((b) => [b.depth, b.listStyle])).toEqual([
      [0, 'bullet'],
      [0, 'bullet'],
      [0, 'ordered'],
      [1, 'none'],
      [0, 'none'],
    ])
    expect(blocks.map((b) => b.content[0]?.content?.[0]?.text)).toEqual([
      'a',
      'b',
      'c',
      'd',
      '[ ] t',
    ])
  })

  it('keeps a heading’s next blocks its siblings, and a property line a line of its block', () => {
    const blocks = pastedBlocks('# Head\n\npara\n\n- a\n  key:: v')
    expect(blocks.map((b) => [b.depth, b.content[0]?.type])).toEqual([
      [0, 'heading'],
      [0, 'paragraph'],
      [0, 'paragraph'],
    ])
    expect(blocks[2]?.content[0]?.content?.map((node) => node.text ?? node.type)).toEqual([
      'a',
      'hardBreak',
      'key:: v',
    ])
  })
})

describe('pasting Markdown text in page mode', () => {
  it('makes each item and paragraph a new block, its marks marks, not escaped text', () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, 'after'],
    ])
    caret(ed, 0, 0)

    paste(ed, '- a\n- b\n\npara **x** [l](https://x.com)')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [N1, 0, 'b'],
      [N2, 0, 'para **x** [l](https://x.com)'],
      [B, 0, 'after'],
    ])
  })

  it('nests the items under the depth of the block pasted into', () => {
    const ed = open([
      [A, 0, 'top'],
      [B, 1, ''],
    ])
    caret(ed, 1, 0)

    paste(ed, '- a\n  - b\n    - c\n- d')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'top'],
      [B, 1, 'a'],
      [N1, 2, 'b'],
      [N2, 3, 'c'],
      [N3, 1, 'd'],
    ])
  })

  /** The text of the block the caret is in, up to it. */
  const beforeCaret = (ed: Editor): string => {
    const { $head } = ed.state.selection
    return $head.parent.textBetween(0, $head.parentOffset)
  }

  it('puts a list pasted in a line below it, after what is under it, and the caret at its end (#7964)', () => {
    const ed = open([
      [A, 0, 'beforeafter'],
      [B, 1, 'under it'],
    ])
    caret(ed, 0, 6)

    paste(ed, '- a\n  - b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'beforeafter'],
      [B, 1, 'under it'],
      [N1, 0, 'a'],
      [N2, 1, 'b'],
    ])
    expect(beforeCaret(ed)).toBe('b')
    ed.commands.insertContent('!')
    expect(rowsOf(ed.state.doc).at(-1)).toEqual([N2, 1, 'b!'])
  })

  it('puts a list pasted at the start of a line above it, and one undo takes it back (#7964)', () => {
    const ed = open([[A, 0, 'after']])
    caret(ed, 0, 0)

    paste(ed, '- a\n- b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [N1, 0, 'a'],
      [N2, 0, 'b'],
      [A, 0, 'after'],
    ])
    expect(beforeCaret(ed)).toBe('b')
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'after']])
  })

  it('splits a line at paragraphs pasted in its middle, and puts them below its end (#7964)', () => {
    const ed = open([
      [A, 0, 'beforeafter'],
      [B, 0, 'line'],
    ])
    caret(ed, 0, 6)
    paste(ed, '**a**\n\nb')
    expect(beforeCaret(ed)).toBe('b')
    caret(ed, 2, 4)
    paste(ed, 'one\ntwo')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'before**a**'],
      [N1, 0, 'bafter'],
      [B, 0, 'line'],
      [N2, 0, 'one'],
      [N3, 0, 'two'],
    ])
  })

  it('takes the place of an empty block, what is under it staying under the first (#7964)', () => {
    const { editor: ed, lists } = openWithLists([
      [A, 0, ''],
      [B, 1, 'under it'],
    ])
    caret(ed, 0, 0)

    paste(ed, '- a\n1. b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [B, 1, 'under it'],
      [N1, 0, 'b'],
    ])
    expect([lists.styleOf(A), lists.styleOf(N1)]).toEqual(['bullet', 'ordered'])
  })

  it('takes the selected text out of a line a list is pasted over, in the one undo (#7964)', () => {
    const ed = open([[A, 0, 'keep this out']])
    ed.commands.setTextSelection({ from: posIn(ed, 0, 5), to: posIn(ed, 0, 10) })

    paste(ed, '- a')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'keep out'],
      [N1, 0, 'a'],
    ])
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'keep this out']])
  })

  it('makes a heading and a fence blocks of their own, from an empty block', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '# Title\n\n```\n- x\n```')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '# Title'],
      [N1, 0, '```\n- x\n```'],
    ])
  })

  it('puts a heading or a fence pasted in a line below it, whole (#7964)', () => {
    const ed = open([[A, 0, 'beforeafter']])
    caret(ed, 0, 6)

    paste(ed, '# Title\n\n```\nx\n```')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'beforeafter'],
      [N1, 0, '# Title'],
      [N2, 0, '```\nx\n```'],
    ])
    expect(beforeCaret(ed)).toBe('x')
  })

  it('keeps a task item’s checkbox as text, which the block takes as its state once left', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '- [ ] buy\n- [x] sold')

    const tasks: Array<ReturnType<typeof leadingTask>> = []
    ed.state.doc.forEach((node) => tasks.push(leadingTask(node)))
    expect(tasks.map((task) => task?.todoState)).toEqual(['TODO', 'DONE'])
  })

  it('leaves one line of text inline, at the cursor', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    paste(ed, 'x')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'axb']])
  })

  it('reads one line as block mode does, its escapes off', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    paste(ed, '\\*one\\*')

    expect(ed.state.doc.textContent).toBe('a*one*b')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a\\*one\\*b']])
  })

  it('reads one line’s marks: `**x**` lands bold, and a bare URL as a link', () => {
    // The link's paste fetches its metadata.
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ fetch_link_metadata: () => LINK }))
    try {
      const ed = open([
        [A, 0, 'ab'],
        [B, 0, 'ab'],
      ])
      caret(ed, 0, 1)
      paste(ed, '**x**')
      caret(ed, 1, 1)
      paste(ed, 'https://x.com')

      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, 'a**x**b'],
        [B, 0, 'a[https\\://x.com](https://x.com)b'],
      ])
    } finally {
      vi.mocked(invoke).mockReset()
    }
  })

  it('keeps one line pasted as plain text (Shift) as its text, its escapes kept', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    // ProseMirror reads Shift from a key while the editor has focus.
    document.body.append(ed.view.dom)
    ed.view.focus()

    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
    paste(ed, '\\*one\\*')
    ed.view.dom.remove()

    expect(ed.state.doc.textContent).toBe('a\\*one\\*b')
  })

  it('keeps delimiters and a URL pasted as plain text (Shift) as text, as block mode does', () => {
    const ed = open([[A, 0, 'a']])
    caret(ed, 0, 1)
    document.body.append(ed.view.dom)
    ed.view.focus()

    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
    paste(ed, ' **x** `y` https://x.com')
    ed.view.dom.remove()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a \\*\\*x\\*\\* \\`y\\` https\\://x.com']])
  })

  it('reads a list of HTML pasted after a plain-text paste another handler took as its items', async () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, ''],
    ])
    caret(ed, 1, 0)
    document.body.append(ed.view.dom)
    ed.view.focus()
    // `ExternalLink`'s paste, ahead of page mode's, takes a bare URL.
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ fetch_link_metadata: () => LINK }))
    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
    paste(ed, 'https://x.com')
    // Shift let go: ProseMirror reads it from each key pressed.
    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control' }))
    ed.view.dom.remove()
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, 'a'],
        [N1, 0, 'b'],
        [B, 0, 'https://x.com'],
      ]),
    )
  })

  it('keeps the id of a block’s text cut and pasted where a block starts, after a plain-text paste', () => {
    const ed = open([
      [A, 0, 'one'],
      [B, 0, 'two'],
    ])
    caret(ed, 0, 3)
    ed.view.pasteText('x')
    const block = ed.state.doc.child(1)
    const start = ed.state.doc.child(0).nodeSize
    ed.commands.setTextSelection({ from: start + 1, to: start + block.nodeSize - 1 })
    const data = new DataTransfer()
    ed.view.dom.dispatchEvent(
      new ClipboardEvent('cut', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    caret(ed, 0, 0)

    pasteForms(ed.view, '', data.getData('text/html'))

    expect(rowsOf(ed.state.doc)).toEqual([[B, 0, 'twoonex']])
  })

  it('keeps one line pasted into code as its text', () => {
    const ed = open([[A, 0, '```\ncode\n```']])
    caret(ed, 0, 0)

    paste(ed, '\\*one\\*')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '```\n\\*one\\*code\n```']])
  })

  it('reads one line beside HTML from outside as the HTML, and keeps one beside a file to ProseMirror’s own paste', async () => {
    const ed = open([
      [A, 0, 'ab'],
      [B, 0, 'ab'],
    ])
    caret(ed, 0, 1)
    pasteHtml(ed, '<p>a\\*b</p>', 'a\\*b')
    await vi.waitFor(() => expect(ed.state.doc.textContent).toBe('aa\\*bbab'))
    caret(ed, 1, 1)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type: string) => (type === 'text/plain' ? '\\*one\\*' : ''),
        files: [new File(['x'], 'x.txt')],
      },
    })
    ed.view.dom.dispatchEvent(event)

    expect(ed.state.doc.textContent).toBe('aa\\*bba\\*one\\*b')
  })

  it('leaves lines pasted into a list in a block’s content to that list, each line kept', () => {
    const ed = open([[A, 0, '- in a list']])
    caret(ed, 0, 2)

    paste(ed, '**a**\n**b**')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- **a**\n  **b**in a list']])
  })

  it('reads one bullet line where it starts a block as its item, and one task line as a task', () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, ''],
    ])
    caret(ed, 0, 0)
    paste(ed, '- x')
    caret(ed, 1, 0)
    paste(ed, '- [ ] buy')

    expect(ed.state.doc.child(0).textContent).toBe('x')
    expect(leadingTask(ed.state.doc.child(1))?.todoState).toBe('TODO')
  })

  it('puts one list line after text below it, a blank line after it no more (#7964)', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, 'ab']])
    caret(ed, 0, 1)

    paste(ed, '3. x\n ')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [N1, 0, 'x'],
    ])
    expect(lists.styleOf(N1)).toBe('ordered')
  })

  it('makes each line with no Markdown a block', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, 'from\noutside')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'from'],
      [N1, 0, 'outside'],
    ])
  })

  it('leaves a plain-text paste (Shift) as its lines', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    ed.view.pasteText('- a\n- b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '\\- a'],
      [N1, 0, '\\- b'],
    ])
  })

  it('gives each pasted list item its style, the block pasted into the first’s (#6190)', () => {
    const {
      editor: ed,
      lists,
      setStyle,
    } = openWithLists([
      [A, 0, ''],
      [B, 0, 'after'],
    ])
    caret(ed, 0, 0)

    paste(ed, '- a\n1. b\n   + c\n* d')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'a'],
      [N1, 0, 'b'],
      [N2, 1, 'c'],
      [N3, 0, 'd'],
      [B, 0, 'after'],
    ])
    expect(rowsOf(ed.state.doc).map(([id]) => lists.styleOf(id))).toEqual([
      'bullet',
      'ordered',
      'none',
      'bullet',
      'none',
    ])
    expect(setStyle).toHaveBeenCalledTimes(3)
  })

  it('reads one numbered line as its numbered block, as block mode does (#6190)', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '1. x')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'x']])
    expect(lists.styleOf(A)).toBe('ordered')
  })

  it('leaves the block a list goes below its own style, and gives the next ones theirs', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, 'before']])
    caret(ed, 0, 6)

    paste(ed, '- a\n1. b')

    expect([A, N1, N2].map((id) => lists.styleOf(id))).toEqual(['none', 'bullet', 'ordered'])
  })

  it('leaves text pasted into a list in a block’s content to that list', () => {
    const ed = open([[A, 0, '- in a list']])
    caret(ed, 0, 2)

    paste(ed, '- a\n- b')

    expect(rowsOf(ed.state.doc)).toHaveLength(1)
  })
})

describe('pasting a list as HTML in page mode (#6727)', () => {
  it('makes each item a block with its style, a nested item one deeper', async () => {
    const { editor: ed, lists } = openWithLists([
      [A, 0, ''],
      [B, 0, 'after'],
    ])
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul><li>a<ol><li>b</li></ol></li><li>c <b>bold</b></li></ul>', 'a\nb\nc bold')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, 'a'],
        [N1, 1, 'b'],
        [N2, 0, 'c **bold**'],
        [B, 0, 'after'],
      ]),
    )
    expect([A, N1, N2, B].map((id) => lists.styleOf(id))).toEqual([
      'bullet',
      'ordered',
      'bullet',
      'none',
    ])
  })

  it.each([
    ['one item', '<ul><li>x <b>y</b></li></ul>', 'ax **y**b'],
    ['one heading', '<h2>x <b>y</b></h2>', 'ax **y**b'],
  ])('puts a part of %s in a line as text, no marker with it (#7964)', async (_, html, line) => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    pasteHtml(ed, html, 'x y')

    await vi.waitFor(() => expect(rowsOf(ed.state.doc)).toEqual([[A, 0, line]]))
  })

  it('leaves a copy from an editor of ours to ProseMirror', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul data-pm-slice="0 0 []"><li><p>a</p></li><li><p>b</p></li></ul>', 'a\nb')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- a\n- b']])
  })

  it('leaves a list pasted into code as its text', () => {
    const ed = open([[A, 0, '```\ncode\n```']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '```\na\nbcode\n```']])
  })
})

describe('what pastedBlocks reads as Markdown', () => {
  it('reads lines with a mark, an image or tasks as blocks', () => {
    expect(pastedBlocks('**a**\nb')).toHaveLength(1)
    expect(pastedBlocks('![i](x.png)\nb')).toHaveLength(1)
    expect(pastedBlocks('- [ ] buy\n- [x] sold').map((b) => b.content[0]?.attrs)).toHaveLength(2)
  })

  it('reads text whose only Markdown is escapes as Markdown, as block mode does', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '\\*not bold\\*\n1\\. not a list')

    expect(ed.state.doc.textContent).toBe('*not bold*1. not a list')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '\\*not bold\\*\n1\\. not a list']])
  })

  it('reads lines holding a bare URL as Markdown, the URL a link', () => {
    const [block] = pastedBlocks('see https://x.com\nok')
    expect(block?.content[0]?.content?.map((node) => node.marks?.[0]?.type ?? node.type)).toEqual([
      'text',
      'link',
      'hardBreak',
      'text',
    ])
  })

  it('reads Windows and old Mac line ends as line ends, a property line kept', () => {
    const texts = (text: string) =>
      pastedBlocks(text).map((b) => b.content[0]?.content?.map((node) => node.text ?? node.type))
    expect(texts('- a\r\n- b')).toEqual([['a'], ['b']])
    expect(texts('- a\r  key:: v')).toEqual([['a', 'hardBreak', 'key:: v']])
  })

  it('keeps a task line’s Tasks fields once, and each property line after it', () => {
    const [block] = pastedBlocks('- [ ] a ⏫ 📅 2026-10-05\n  k:: v\n  j:: w')
    expect(block?.content[0]?.content?.map((node) => node.text ?? node.type)).toEqual([
      '[ ] a ⏫ 📅 2026-10-05',
      'hardBreak',
      'k:: v',
      'hardBreak',
      'j:: w',
    ])
  })
})

describe('where a paste in page mode reads its text as blocks', () => {
  it('reads one list line where it starts a block, its marker indented, numbered past 9 or spaced, and one heading', () => {
    const { editor: ed, lists } = openWithLists([
      [A, 0, ''],
      [B, 0, ''],
      [blockId(3), 0, ''],
      [blockId(4), 0, ''],
    ])
    ;['  - x', '12. x', '-  x', '# Head - x'].forEach((text, i) => {
      caret(ed, i, 0)
      paste(ed, text)
    })

    expect(rowsOf(ed.state.doc).map(([id, , markdown]) => [markdown, lists.styleOf(id)])).toEqual([
      ['x', 'bullet'],
      ['x', 'ordered'],
      [' x', 'bullet'],
      ['# Head - x', 'none'],
    ])
  })

  it('reads lines an old Mac line end splits as blocks', () => {
    const ed = open([[A, 0, 'beforeafter']])
    caret(ed, 0, 6)

    paste(ed, '- a\r- b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'beforeafter'],
      [N1, 0, 'a'],
      [N2, 0, 'b'],
    ])
  })

  it('puts one list line pasted at the start of a block’s second paragraph below the block', () => {
    const ed = open([[A, 0, 'top\n\nsecond']])
    ed.commands.setTextSelection(posIn(ed, 0, 'top'.length) + 2)

    paste(ed, '- x')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'top\n\nsecond'],
      [N1, 0, 'x'],
    ])
  })

  it('over the whole page, makes the blocks pasted the page, a new one after the first with its style', () => {
    const { editor: ed, lists } = openWithLists([
      [A, 0, 'one'],
      [B, 0, 'two'],
    ])
    ed.view.dispatch(ed.state.tr.setSelection(new AllSelection(ed.state.doc)))

    paste(ed, '- a\n1. b')

    expect(rowsOf(ed.state.doc)).toEqual([
      [N1, 0, 'a'],
      [N2, 0, 'b'],
    ])
    expect(lists.styleOf(N2)).toBe('ordered')
  })

  it('over a rule that is a block, reads a list line and lines as the items they are, with their styles', () => {
    const { editor: ed, lists } = openWithLists([
      [A, 0, '---'],
      [B, 0, '---'],
      [blockId(3), 0, 'after'],
    ])
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 1)))
    paste(ed, '- x')
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, posIn(ed, 1, -1))))
    paste(ed, '- a\n1. b')

    expect(rowsOf(ed.state.doc).map(([id, , markdown]) => [markdown, lists.styleOf(id)])).toEqual([
      ['x', 'bullet'],
      ['a', 'bullet'],
      ['b', 'ordered'],
      ['after', 'none'],
    ])
  })

  it('keeps a delimiter the Markdown escaped as text, as block mode does, with lists or without', () => {
    const { editor: listed } = openWithLists([[A, 0, '']])
    caret(listed, 0, 0)
    paste(listed, '- \\*\\*x\\*\\*\n1. b')
    expect(rowsOf(listed.state.doc).map(([, , markdown]) => markdown)).toEqual([
      '\\*\\*x\\*\\*',
      'b',
    ])
    listed.destroy()

    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    paste(ed, '\\*\\*x\\*\\*\n\n**b**')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '\\*\\*x\\*\\*'],
      [N1, 0, '**b**'],
    ])
  })

  it('with no block path, keeps a paste naming a page in the document as its text', () => {
    const ed = open([[A, 0, 'Hello ']])
    caret(ed, 0, 6)

    paste(ed, 'see [[Fresh page]]')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'Hello see \\[\\[Fresh page\\]\\]']])
  })
})

describe('HTML pasted in page mode', () => {
  it('reads HTML holding no list as block mode does, its marks kept', async () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, 'after'],
    ])
    caret(ed, 0, 0)

    pasteHtml(ed, '<p><b>a</b></p><p>b</p>', 'a\nb')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, '**a**'],
        [N1, 0, 'b'],
        [B, 0, 'after'],
      ]),
    )
  })

  it('keeps HTML holding no text, an image, to ProseMirror’s own paste', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<img src="x.png" alt="i">', '')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '![i](x.png)']])
  })

  it('keeps Markdown in HTML from outside as text and links its bare URL, as block mode does', async () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<p>**x** `y` https://x.com</p>', '**x** `y` https://x.com')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '\\*\\*x\\*\\* \\`y\\` https://x.com']]),
    )
  })

  it('keeps Markdown in HTML paragraphs from outside as text, their own marks kept', async () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, 'after'],
    ])
    caret(ed, 0, 0)

    pasteHtml(ed, '<p>*a*</p><p><b>b</b></p>', '*a*\nb')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, '\\*a\\*'],
        [N1, 0, '**b**'],
        [B, 0, 'after'],
      ]),
    )
  })

  it('keeps one line of HTML that reads as its own text to ProseMirror’s own paste, its look kept', async () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    pasteHtml(ed, '<p><u>under</u></p>', 'under')

    await vi.waitFor(() => expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a<u>under</u>b']]))
  })

  it('keeps HTML paragraphs pasted into a list in a block’s content to ProseMirror’s own paste', async () => {
    const ed = open([[A, 0, '- item']])
    caret(ed, 0, 2 + 'item'.length)

    pasteHtml(ed, '<p><b>x</b></p><p>y</p>', 'x\ny')

    await vi.waitFor(() => expect(ed.state.doc.child(0).textContent).toBe('itemxy'))
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- item**x**\n  y']])
  })

  it('keeps one line beside a copy of ours to ProseMirror’s own paste, its escapes kept', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    pasteHtml(ed, '<p data-pm-slice="1 1 []">x\\*y</p>', 'x\\*y')

    expect(ed.state.doc.textContent).toBe('ax\\*yb')
  })

  it('makes each item of a list a block once with no list styles to give', async () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

    await vi.waitFor(() =>
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, 'a'],
        [N1, 0, 'b'],
      ]),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
  })

  it('leaves one item after text to ProseMirror with nothing to warn of', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    pasteHtml(ed, '<ul><li>x</li></ul>', 'x')

    await vi.waitFor(() => expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'axb']]))
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('does nothing once the page closed before the list was read', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    const dispatch = vi.spyOn(ed.view, 'dispatch')

    await pasteThenClose(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

    expect(dispatch).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('gives no list style once the page closed before the list was read', async () => {
    const { editor: ed, lists } = openWithLists([[A, 0, '']])
    caret(ed, 0, 0)

    await pasteThenClose(ed, '<ul><li>a</li></ul>', 'a')

    expect(lists.styleOf(A)).toBe('none')
  })

  it('pastes a list as it is when its conversion fails, and logs it', async () => {
    const failure = new Error('the outline failed')
    vi.doMock('@/editor/html-to-blocks', () => ({
      htmlBodyToOutline: () => {
        throw failure
      },
      outlineToDocument: () => '',
    }))
    const warn = vi.spyOn(logger, 'warn')
    try {
      const ed = open([[A, 0, '']])
      caret(ed, 0, 0)

      pasteHtml(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

      await vi.waitFor(() => expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- a\n- b']]))
      expect(warn).toHaveBeenCalledWith(
        'pagePaste',
        'HTML conversion failed; pasting it as it is',
        undefined,
        failure,
      )

      warn.mockClear()
      const closing = open([[B, 0, '']])
      caret(closing, 0, 0)
      pasteHtml(closing, '<ul><li>a</li></ul>', 'a')
      closing.destroy()
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    } finally {
      warn.mockRestore()
      vi.doUnmock('@/editor/html-to-blocks')
    }
  })
})
