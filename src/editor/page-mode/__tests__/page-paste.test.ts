/**
 * Page mode's paste of Markdown text (`page-paste.ts`): the blocks it reads
 * as, as block mode's paste reads them, at their depths with their
 * marks and list styles, and the pastes it leaves to ProseMirror.
 */

import { invoke } from '@tauri-apps/api/core'
import type { Editor } from '@tiptap/core'
import { AllSelection, NodeSelection, type Transaction } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { copiedFromBuffer } from '@/editor/__tests__/buffer-copy'
import { pasteForms } from '@/editor/extensions/copy-forms'
import { htmlToDocument } from '@/editor/inline-turndown'
import {
  blockId,
  caret,
  idMinter,
  openPage,
  posIn,
  rowsOf,
} from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { FakeTasks, listSource } from '@/editor/page-mode/__tests__/page-node-view-fixtures'
import { PageLists } from '@/editor/page-mode/page-lists'
import { AS_TEXT, isPaste, pastedBlocks } from '@/editor/page-mode/page-paste'
import { leadingTask } from '@/editor/page-mode/page-tasks'
import type { LinkMetadata } from '@/lib/bindings'
import { logger } from '@/lib/logger'

// Real, so that one test can make it fail.
vi.mock('@/editor/inline-turndown', { spy: true })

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

  it('makes `+` lines plain blocks at their depth and `1)` lines numbered ones, with no other Markdown in them', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, 'top']])
    caret(ed, 0, 3)

    paste(ed, 'Trip\n\n+ Pack\n  + Tent\n\n1) Go')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'top'],
      [N1, 0, 'Trip'],
      [N2, 0, 'Pack'],
      [N3, 1, 'Tent'],
      [expect.any(String), 0, 'Go'],
    ])
    const ids = rowsOf(ed.state.doc).map(([id]) => id)
    expect(ids.map((id) => lists.styleOf(id))).toEqual(['none', 'none', 'none', 'none', 'ordered'])
    ed.commands.undo()
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'top']])
  })

  it('takes the marker off one `+` line, put in the text as block mode puts it', () => {
    const ed = open([[A, 0, 'buy ']])
    caret(ed, 0, 4)
    paste(ed, '+ milk')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'buy milk']])
  })

  it('keeps a plus that is no marker as text', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '+1\n+34 600 11 22 33\n2 + 2\n+')

    expect(ed.state.doc.childCount).toBe(1)
    expect(linesOf(ed, 0)).toEqual(['+1', '+34 600 11 22 33', '2 + 2', '+'])
  })

  it('keeps a dash with a no-break space beside it as text, as it is no marker', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    paste(ed, '\u00A0- x')
    expect(ed.state.doc.childCount).toBe(1)
    expect(ed.state.doc.textContent).toBe('a\u00A0- xb')

    caret(ed, 0, 'a\u00A0- xb'.length)
    paste(ed, '-\u00A0c\n-\u00A0d')
    expect(linesOf(ed, 0)).toEqual(['a\u00A0- xb-\u00A0c', '-\u00A0d'])
  })

  /** The lines of the paragraph block `index` holds. */
  const linesOf = (ed: Editor, index: number): string[] => {
    const { content } = ed.state.doc.child(index)
    return content.textBetween(0, content.size, '\n\n', '\n').split('\n')
  }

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
    paste(ed, 'one\n\ntwo')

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

  it('reads one line as block mode does, the signs of a name or a path in it kept', () => {
    const ed = open([[A, 0, 'a b']])
    caret(ed, 0, 2)

    paste(ed, '__init__ in C:\\.x')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a \\_\\_init\\_\\_ in C:\\\\.xb']])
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

  it('fills a table from the cell cells are pasted in, from a spreadsheet’s HTML or its text', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const filled = '| a | b |\n| --- | --- |\n| x | y |\n| z | w |'
    const html = '<table><tr><td>x</td><td>y</td></tr><tr><td>z</td><td>w</td></tr></table>'
    for (const from of [html, '']) {
      const ed = open([[A, 0, table]])
      let at = 0
      ed.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '1') at = pos
      })
      ed.commands.setTextSelection(at)
      pasteHtml(ed, from, 'x\ty\nz\tw')
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, filled]])
      ed.commands.insertContent('!')
      expect(rowsOf(ed.state.doc)).toEqual([[A, 0, filled.replace('| w |', '| w! |')]])
    }
  })

  it('fills a table’s cells with a row of cells whose text has Markdown in it', () => {
    const ed = open([[A, 0, '| a | b |\n| --- | --- |\n| 1 | 2 |']])
    let at = 0
    ed.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '1') at = pos
    })
    ed.commands.setTextSelection(at)

    paste(ed, '**x**\ty')

    const cells: string[] = []
    ed.state.doc.descendants((node) => {
      if (node.type.name === 'tableCell') cells.push(node.textContent)
    })
    expect(cells).toEqual(['**x**', 'y'])
  })

  it('keeps code pasted in a table’s cell in that cell, and gives it a block anywhere else', async () => {
    const html = '<p>Then:</p><pre>one\ntwo</pre>'
    for (const text of ['Then:\none\ntwo', '']) {
      const ed = open([
        [A, 0, '| a | b |\n| --- | --- |\n| 1 | 2 |'],
        [B, 0, ''],
      ])
      let at = 0
      ed.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '1') at = pos
      })
      ed.commands.setTextSelection(at)
      pasteHtml(ed, html, text)
      await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('two'))
      const [table, ...rest] = rowsOf(ed.state.doc)
      expect(table?.[2]).toMatch(/^\| a \| b \|\n\| --- \| --- \|\n\| Then:.*one.*two.*1 \| 2 \|$/)
      expect(rest).toEqual([[B, 0, '']])

      caret(ed, 1, 0)
      pasteHtml(ed, html, text)
      await vi.waitFor(() =>
        expect(rowsOf(ed.state.doc).map(([, , content]) => content)).toContain(
          '```\none\ntwo\n```',
        ),
      )
    }
  })

  it('keeps a list pasted in a table’s cell in that cell, and its items in a list', async () => {
    const html = (tag: string) => `<${tag}><li>pears</li><li>figs</li></${tag}>`
    for (const tag of ['ul', 'ol']) {
      const ed = open([
        [A, 0, '| a | b |\n| --- | --- |\n| 1 | 2 |'],
        [B, 0, '> - x'],
      ])
      const before = (text: string) => {
        ed.state.doc.descendants((node, pos) => {
          if (node.isText && node.text === text) ed.commands.setTextSelection(pos)
        })
      }
      before('1')
      pasteHtml(ed, html(tag), 'pears\nfigs')
      await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('figs'))
      expect(rowsOf(ed.state.doc)).toEqual([
        [A, 0, '| a | b |\n| --- | --- |\n| pears figs1 | 2 |'],
        [B, 0, '> - x'],
      ])

      before('x')
      pasteHtml(ed, html(tag), 'pears\nfigs')
      await vi.waitFor(() => expect(ed.state.doc.textContent).toContain('figsx'))
      expect(rowsOf(ed.state.doc)[1]).toEqual([B, 0, '> - pears\n> - figsx'])
    }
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

  it('keeps lines with no Markdown one block, as block mode does', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, 'from\noutside')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'from\noutside']])
  })

  it('leaves a plain-text paste (Shift) as its lines', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    ed.view.pasteText('- a\n- b')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '\\- a\n\\- b']])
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

  it('makes each plain line pasted into an empty list block one more of its list', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, '']])
    lists.want(A, 'ordered')
    caret(ed, 0, 0)

    paste(ed, 'Alpha\nBeta')

    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'Alpha'],
      [N1, 0, 'Beta'],
    ])
    expect(lists.styleOf(N1)).toBe('ordered')
  })

  it('leaves the lines pasted after the text of a list block lines of it', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, 'x ']])
    lists.want(A, 'ordered')
    caret(ed, 0, 2)

    paste(ed, 'Alpha\nBeta')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'x Alpha\nBeta']])
  })

  it('makes each plain line pasted into an empty task one more task', () => {
    const tasks = new FakeTasks()
    tasks.setBlock(A, { todo_state: 'TODO' })
    const lists = listSource(new PageLists({}, [{ id: A, depth: 0 }], () => true))
    editor = openPage([[A, 0, '']], idMinter(), undefined, lists, tasks)
    caret(editor, 0, 0)

    paste(editor, 'Alpha\nBeta')

    expect(rowsOf(editor.state.doc)).toEqual([
      [A, 0, '\\[ \\] Alpha'],
      [N1, 0, '\\[ \\] Beta'],
    ])
  })

  it('reads a line after `•` as a list item, and code as one block with its lines', () => {
    const { editor: ed, lists } = openWithLists([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, '• a\n• b')
    expect(rowsOf(ed.state.doc).map(([id]) => lists.styleOf(id))).toEqual(['bullet', 'bullet'])

    const code = open([[B, 0, 'x ']])
    caret(code, 0, 2)
    paste(code, 'if a:\n  b\n\n  c')
    expect(code.state.doc.childCount).toBe(1)
    expect(linesOf(code, 0)).toEqual(['x if a:', '  b', '', '  c'])
  })

  it('attaches the pictures a page holds in itself where its text ends', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    const files: string[] = []
    ed.view.dom.addEventListener('paste', (event) => {
      for (const file of (event as ClipboardEvent).clipboardData?.files ?? []) {
        files.push(`${ed.state.doc.textContent} ${file.name} ${file.type} ${file.size}`)
      }
    })

    pasteHtml(ed, `<p>mail</p><img src="data:image/png;base64,${'AAAA'.repeat(60)}">`, 'mail')

    expect(files).toEqual(['mail image.png image/png 180'])
  })

  it.each([
    ['in a line', '<p>before <img alt="x" src="SRC"></p>', 'before x', 'before'],
    ['alone, with what describes it', '<img alt="logo" src="SRC">', 'logo', ''],
  ])('leaves no bytes of a picture %s in the text', (_, html, plain, text) => {
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    const files: string[] = []
    ed.view.dom.addEventListener('paste', (event) => {
      for (const file of (event as ClipboardEvent).clipboardData?.files ?? []) files.push(file.name)
    })

    pasteHtml(ed, html.replace('SRC', `data:image/png;base64,${'AAAA'.repeat(60)}`), plain)

    expect(files).toEqual(['image.png'])
    expect(JSON.stringify(ed.getJSON())).not.toContain('base64')
    expect(ed.state.doc.textContent.trim()).toBe(text)
    expect(warn).not.toHaveBeenCalled()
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

  it('leaves a task line pasted into a list in a block’s content as its text, its math unread, as block mode does', () => {
    const ed = open([[A, 0, '- in a list']])
    ed.commands.setTextSelection(4)
    paste(ed, '- [ ] area $x^2$ ')
    expect(ed.state.doc.textContent).toBe('- [ ] area $x^2$ in a list')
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

  it('over a rule leaves the rule after it', () => {
    const ed = open([
      [A, 0, 'top'],
      [B, 0, '---'],
      [blockId(3), 0, '---'],
    ])
    ed.view.dispatch(
      ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, posIn(ed, 1, 0) - 1)),
    )
    paste(ed, '**a**\nb')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'top'],
      [blockId(3), 0, '**a**\nb\n---'],
    ])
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

  it.each([
    ['a no-break space', '<p>10&nbsp;km</p>', 'a10\u00A0kmb'],
    ['a weight given by a style', '<p style="font-weight:700">w</p>', 'a**w**b'],
  ])('keeps %s in one line of HTML, which Markdown text would lose', (_, html, line) => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)

    pasteHtml(ed, html, 'x')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, line]])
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

  it('keeps the look of one line beside a copy of another editor, whatever signs its text holds', () => {
    const ed = open([[A, 0, 'a b']])
    caret(ed, 0, 2)

    pasteHtml(ed, '<p data-pm-slice="1 1 []"><code>**x**</code></p>', '**x**')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'a `**x**`b']])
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

  it('pastes a list as it is when its conversion fails, and logs it', () => {
    const failure = new Error('the outline failed')
    vi.mocked(htmlToDocument).mockImplementationOnce(() => {
      throw failure
    })
    const warn = vi.spyOn(logger, 'warn')
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)

    pasteHtml(ed, '<ul><li>a</li><li>b</li></ul>', 'a\nb')

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- a\n- b']])
    expect(warn).toHaveBeenCalledWith(
      'pagePaste',
      'HTML conversion failed; pasting it as it is',
      undefined,
      failure,
    )
    warn.mockRestore()
  })
})

describe('where a paste in page mode lands in a line (#7964)', () => {
  /** The rows of 'beforeafter' once `text` is pasted `at` characters into it, ids left out. */
  function pastedInLine(text: string, at: number) {
    const ed = open([[A, 0, 'beforeafter']])
    caret(ed, 0, at)
    paste(ed, text)
    return rowsOf(ed.state.doc).map(([, depth, markdown]) => [depth, markdown])
  }

  it.each([
    [
      'nested blocks',
      '+ **a**\n  + b',
      [
        [0, '**a**'],
        [1, 'b'],
      ],
    ],
    ['a task', '- [ ] buy', [[0, '\\[ \\] buy']]],
    ['a block with a property', '**a**\nkey:: v', [[0, '**a**\nkey:: v']]],
    ['a block that holds more than a paragraph', '**a**\n> q', [[0, '**a**\n> q']]],
    [
      'a paragraph and an item',
      '**a**\n\n- b',
      [
        [0, '**a**'],
        [0, 'b'],
      ],
    ],
  ])('%s goes below it, in blocks of their own', (_, text, below) => {
    expect(pastedInLine(text, 6)).toEqual([[0, 'beforeafter'], ...below])
  })

  it.each([
    ['lines that read as one paragraph, at its end', '**a**\nb', 11, [[0, 'beforeafter**a**\nb']]],
    ['a heading in a line', '# Head - x', 6, [[0, 'before# Head - xafter']]],
    ['a heading with a line of spaces after it', '# **H**\n  ', 6, [[0, 'before# **H**after']]],
    ['a dash alone', '- ', 11, [[0, 'beforeafter- ']]],
  ])('%s joins its text', (_, text, at, rows) => {
    expect(pastedInLine(text, at)).toEqual(rows)
  })

  it('a heading takes the place of an empty block, or of the whole page', () => {
    const ed = open([
      [A, 0, ''],
      [B, 0, 'b'],
    ])
    caret(ed, 0, 0)
    paste(ed, '##  Sub')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, '##  Sub'],
      [B, 0, 'b'],
    ])
    ed.view.dispatch(ed.state.tr.setSelection(new AllSelection(ed.state.doc)))
    paste(ed, '# Head')
    expect(rowsOf(ed.state.doc)).toEqual([[N1, 0, '# Head']])
  })

  it('a heading at the start of a line is text of that line', () => {
    const ed = open([
      [A, 0, 'one'],
      [B, 0, 'two'],
    ])
    caret(ed, 1, 0)
    paste(ed, '# Head ')
    expect(ed.state.doc.child(1).textContent).toBe('# Head two')
  })

  it('a word in formatted text takes its look', () => {
    const ed = open([[A, 0, '**ab**']])
    caret(ed, 0, 1)
    paste(ed, 'x')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '**axb**']])
  })

  it('a dash alone in an empty block is text', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    paste(ed, '- ')
    expect(ed.state.doc.textContent).toBe('- ')
  })

  it('lines parted by any line end are blocks, those of spaces none, with no list style', () => {
    const { editor: ed, setStyle } = openWithLists([[A, 0, '']])
    caret(ed, 0, 0)

    paste(ed, 'a\r\r**b**')
    paste(ed, '\nc\n  \nd')

    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(['a', '**b**', 'c', 'd'])
    expect(setStyle).not.toHaveBeenCalled()
  })

  it.each(['words\n', 'words\r\n', '# words\n\n'])(
    'a line goes in without the line break after it: %j',
    (text) => {
      expect(pastedInLine(text, 6)).toEqual([[0, `before${text.trim()}after`]])
    },
  )

  it('a line break alone splits the line, as Enter does', () => {
    expect(pastedInLine('\n', 6)).toEqual([
      [0, 'before'],
      [0, 'after'],
    ])
  })

  it('one undo takes a paste back and leaves what was typed just before it', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    ed.commands.insertContent('typed')

    paste(ed, '**x**\n\ny')
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'atyped**x**'],
      [N1, 0, 'yb'],
    ])
    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'atypedb']])
  })

  it('so does one undo of a word pasted in the line', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    ed.commands.insertContent('typed')

    paste(ed, 'word')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'atypedwordb']])
    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'atypedb']])
  })

  it('so does one undo of paragraphs from elsewhere', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    ed.commands.insertContent('typed')

    pasteHtml(ed, '<p>x</p><p>y</p>', 'x\n\ny')
    expect(rowsOf(ed.state.doc)).toHaveLength(2)
    ed.commands.undo()

    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'atypedb']])
  })
})

describe('a nested list pasted again in page mode (#7964)', () => {
  /** A page with `- a` over `  - text` pasted in it, the caret in the second. */
  function pasteNested(text = 'b') {
    const ed = open([
      [A, 0, 'top'],
      [B, 1, 'line'],
      [blockId(3), 0, 'last'],
    ])
    caret(ed, 1, 4)
    const nested = `- a\n  - ${text}`
    paste(ed, nested)
    const shown = () =>
      rowsOf(ed.state.doc)
        .slice(2, -1)
        .map(([, depth, markdown]) => [depth, markdown])
    return { ed, nested, shown }
  }

  it('goes after the first one, not into it', () => {
    const { ed, nested, shown } = pasteNested()
    paste(ed, nested)
    expect(shown()).toEqual([
      [1, 'a'],
      [2, 'b'],
      [1, 'a'],
      [2, 'b'],
    ])
  })

  it('goes into it where the caret left its end', () => {
    const start = pasteNested()
    caret(start.ed, 3, 0)
    paste(start.ed, start.nested)
    expect(start.shown()).toEqual([
      [1, 'a'],
      [2, 'a'],
      [3, 'b'],
      [2, 'b'],
    ])
    start.ed.destroy()

    const inside = pasteNested('bb')
    caret(inside.ed, 3, 1)
    paste(inside.ed, inside.nested)
    expect(inside.shown()).toEqual([
      [1, 'a'],
      [2, 'bb'],
      [2, 'a'],
      [3, 'bb'],
    ])
  })

  it('takes the place of an empty last item', () => {
    const { ed, nested, shown } = pasteNested('')
    expect(shown()).toEqual([
      [1, 'a'],
      [2, ''],
    ])
    paste(ed, nested)
    expect(shown()).toEqual([
      [1, 'a'],
      [2, 'a'],
      [3, ''],
    ])
  })
})

describe('what a transaction brings into the page (`PageModeEditor` reads a pasted `[ ]` as a task)', () => {
  /** Run `act` on a page holding `ab`, the caret between; the transactions that changed it. */
  function changes(act: (ed: Editor) => void): Transaction[] {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    const made: Transaction[] = []
    ed.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) made.push(transaction)
    })
    act(ed)
    return made
  }

  it.each<[string, (ed: Editor) => void]>([
    ['one line with marks', (ed) => paste(ed, '**x**')],
    ['a word, by ProseMirror’s own paste', (ed) => paste(ed, 'x')],
    ['blocks', (ed) => paste(ed, '- x\n- y')],
    [
      'words dragged within the page, by ProseMirror’s own drop',
      (ed) => ed.view.dispatch(ed.state.tr.insertText('x').setMeta('uiEvent', 'drop')),
    ],
  ])('%s: is pasted', (_, act) => {
    expect(changes(act).map((tr) => [isPaste(tr), tr.getMeta(AS_TEXT)])).toEqual([
      [true, undefined],
    ])
  })

  it('a letter typed is not pasted, and a plain-text paste (Shift) is text', () => {
    expect(changes((ed) => ed.commands.insertContent('x')).map(isPaste)).toEqual([false])
    const plain = changes((ed) => ed.view.pasteText('[ ] x'))
    expect(plain.map((tr) => tr.getMeta(AS_TEXT))).toEqual([true])
  })

  it('a paste event with no clipboard is ProseMirror’s', () => {
    const ed = open([[A, 0, 'ab']])
    const event = Object.defineProperty(new Event('paste'), 'clipboardData', { value: null })
    const taken = ed.view.someProp('handleDOMEvents', (on) =>
      on.paste?.(ed.view, event as ClipboardEvent),
    )
    expect(taken).toBeFalsy()
  })
})

describe('text dropped in page mode', () => {
  /** Drop `text` at `pos` as a drag from outside the editor does. */
  function drop(ed: Editor, text: string, pos: number, html = ''): void {
    ed.view.posAtCoords = () => ({ pos, inside: -1 })
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', text)
    if (html !== '') dataTransfer.setData('text/html', html)
    const event = new Event('drop', { bubbles: true, cancelable: true })
    ed.view.dom.dispatchEvent(Object.defineProperty(event, 'dataTransfer', { value: dataTransfer }))
  }
  const shown = (ed: Editor) => rowsOf(ed.state.doc).map(([, depth, markdown]) => [depth, markdown])

  it('comes in as the blocks it reads as, under the depth of the block it is dropped in', () => {
    const ed = open([
      [A, 0, 'one'],
      [B, 1, ''],
    ])
    caret(ed, 0, 0)
    drop(ed, '- a\n  - b', posIn(ed, 1, 0))
    expect(shown(ed)).toEqual([
      [0, 'one'],
      [1, 'a'],
      [2, 'b'],
    ])
  })

  it('comes in with what its HTML marks, as pasted', () => {
    const ed = open([[A, 0, 'one']])
    drop(ed, 'x', posIn(ed, 0, 3), '<ul><li><b>x</b></li></ul>')
    expect(shown(ed)).toEqual([[0, 'one**x**']])
  })

  it('between two blocks, comes in above the one after it', () => {
    const ed = open([
      [A, 0, 'one'],
      [B, 1, 'two'],
    ])
    caret(ed, 0, 0)
    drop(ed, '- a\n  - b', ed.state.doc.child(0).nodeSize)
    expect(shown(ed)).toEqual([
      [0, 'one'],
      [1, 'a'],
      [2, 'b'],
      [1, 'two'],
    ])
  })

  it('one line goes in the text, as pasted', () => {
    const ed = open([[A, 0, 'ab']])
    drop(ed, 'x **y**', posIn(ed, 0, 1))
    expect(shown(ed)).toEqual([[0, 'ax **y**b']])
  })

  it('that reads as no block, a file’s front matter, goes in as its lines', () => {
    const ed = open([[A, 0, 'ab']])
    drop(ed, '---\ntitle: x\n---', posIn(ed, 0, 1))
    const lines: string[] = []
    ed.state.doc.descendants((node) => {
      if (node.isTextblock) lines.push(node.textContent)
    })
    expect(lines).toEqual(['a---', 'title: x', '---b'])
  })

  it('in a list, stays in that list', () => {
    const ed = open([[A, 0, '- item']])
    drop(ed, 'a\nb', posIn(ed, 0, 2 + 'item'.length))
    expect(shown(ed)).toEqual([[0, '- itema\n  b']])
  })
})

describe('HTML and copies of ours pasted in a line in page mode (#7964)', () => {
  it.each([
    ['one task item', '<ul><li><input type="checkbox"> buy</li></ul>', ['ab', '\\[ \\] buy']],
    [
      'one numbered task item',
      '<ol><li><input type="checkbox"> buy</li></ol>',
      ['ab', '\\[ \\] buy'],
    ],
    ['one item with a bracket', '<ul><li>[x](y) z</li></ul>', ['a\\[x\\](y) zb']],
    ['a dash inside words', '<p>x - <b>y</b></p>', ['ax - **y**b']],
  ])('%s', async (_, html, rows) => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    pasteHtml(ed, html, 'x')
    await vi.waitFor(() => expect(ed.state.doc.textContent).not.toBe('ab'))
    expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(rows)
  })

  /** What a copy of `selection` in a page holding `texts` puts on the clipboard. */
  function copied(texts: string[], from: [number, number], to: [number, number]): DataTransfer {
    const ed = open(texts.map((text, i) => [blockId(i + 5), 0, text]))
    ed.commands.setTextSelection({ from: posIn(ed, ...from), to: posIn(ed, ...to) })
    const data = new DataTransfer()
    ed.view.dom.dispatchEvent(
      new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }),
    )
    ed.destroy()
    return data
  }

  it('one task item pasted in an empty list item is its words, without the checkbox', async () => {
    const ed = open([[A, 0, '- ']])
    caret(ed, 0, 2)
    pasteHtml(ed, '<ul><li><input type="checkbox"> <b>buy</b></li></ul>', 'buy')
    await vi.waitFor(() => expect(ed.state.doc.textContent).not.toBe(''))
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '- **buy**']])
  })

  it('a link pasted as HTML is a link after a plain-text paste', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    ed.view.pasteText('P ')
    pasteHtml(ed, '<p>https://x.com</p>', 'its title')
    expect(ed.state.doc.textContent).toBe('P https://x.com')
    const last = ed.state.doc.child(0).firstChild?.lastChild
    expect(last?.marks.map((mark) => mark.type.name)).toEqual(['link'])
  })

  it('words copied with a space and a `#` before them keep both', () => {
    const data = copied(['a # b'], [0, 1], [0, 'a # b'.length])
    const ed = open([[A, 0, 'cd']])
    caret(ed, 0, 1)
    pasteForms(ed.view, data.getData('text/plain'), data.getData('text/html'))
    expect(ed.state.doc.textContent).toBe('c # bd')
  })

  it('words copied with the space after them keep it', () => {
    const data = copied(['some words'], [0, 0], [0, 'some '.length])
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    pasteForms(ed.view, data.getData('text/plain'), data.getData('text/html'))
    expect(ed.state.doc.textContent).toBe('asome b')
  })

  it('blocks copied come in as new blocks where no block path takes them', () => {
    const data = copied(['one', 'two', 'end'], [0, 0], [2, 0])
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 2)
    pasteForms(ed.view, data.getData('text/plain'), data.getData('text/html'))
    expect(rowsOf(ed.state.doc)).toEqual([
      [A, 0, 'ab'],
      [N1, 0, 'one'],
      [N2, 0, 'two'],
    ])
  })

  it('HTML that holds nothing brings in nothing', () => {
    const ed = open([[A, 0, 'ab']])
    caret(ed, 0, 1)
    pasteHtml(ed, '<!-- nothing -->', '')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, 'ab']])
  })
})

describe('lines copied from Edit as Markdown pasted in page mode', () => {
  /** What `source`, copied from the buffer, makes of a block holding `into`, pasted `offset` in. */
  function pasted(into: string, offset: number, source: string): Array<[number, string]> {
    const ed = open([[A, 0, into]])
    caret(ed, 0, offset)
    const { text, html } = copiedFromBuffer(source)
    expect([text, html.includes('data-pm-slice')]).toEqual([source, true])
    pasteForms(ed.view, text, html)
    return rowsOf(ed.state.doc).map(([, depth, markdown]) => [depth, markdown])
  }

  it.each<[string, string, number, string, Array<[number, string]>]>([
    [
      'a heading, a mark and a nested list are blocks',
      '',
      0,
      '# Head\n\n**b** text\n\n- one\n  - two',
      [
        [0, '# Head'],
        [0, '**b** text'],
        [0, 'one'],
        [1, 'two'],
      ],
    ],
    [
      'one list line after text is a block below it',
      'ab',
      2,
      '- item',
      [
        [0, 'ab'],
        [0, 'item'],
      ],
    ],
    ['one line goes in the text with its marks', 'ab', 1, ' a **b** ', [[0, 'a a **b** b']]],
    ['one line of plain text keeps its spaces', 'ab', 1, ' x ', [[0, 'a x b']]],
    ['lines after `•` are no list', '', 0, '• a\n• b', [[0, '• a\n• b']]],
    ['lines in a list stay in it', '- item', 6, 'a\nb', [[0, '- itema\n  b']]],
    ['lines in code are its text', '```\nx\n```', 1, '- a\n- b', [[0, '```\nx- a\n- b\n```']]],
  ])('%s', (_, into, offset, source, rows) => {
    expect(pasted(into, offset, source)).toEqual(rows)
  })
})

it('a Markdown preview pasted in page mode, its lines numbered in the same attribute, is its HTML', async () => {
  const ed = open([[A, 0, '']])
  caret(ed, 0, 0)
  const html = '<h1 data-source-line="1">T</h1><p data-source-line="3">a <b>b</b></p>'
  pasteForms(ed.view, 'T\n\na b', html)
  await vi.waitFor(() => expect(ed.state.doc.textContent).not.toBe(''))
  expect(rowsOf(ed.state.doc).map(([, , markdown]) => markdown)).toEqual(['# T', 'a **b**'])
})

describe('a file’s front matter alone pasted in page mode', () => {
  it.each([
    ['in an empty block', '', 0, '', ['---', 'title: x', '---']],
    ['in a line', 'ab', 1, '', ['a---', 'title: x', '---b']],
    ['less the line ends after it', 'ab', 1, '\n\n', ['a---', 'title: x', '---b']],
  ])('goes in as its lines %s', (_, into, offset, ends, expected) => {
    const ed = open([[A, 0, into]])
    caret(ed, 0, offset)
    paste(ed, `---\ntitle: x\n---${ends}`)
    const lines: string[] = []
    ed.state.doc.descendants((node) => {
      if (node.isTextblock) lines.push(node.textContent)
    })
    expect(lines).toEqual(expected)
  })

  it('is left out before the text that follows it, which is blocks', () => {
    const ed = open([[A, 0, '']])
    caret(ed, 0, 0)
    paste(ed, '---\ntitle: x\n---\n\n# Head')
    expect(rowsOf(ed.state.doc)).toEqual([[A, 0, '# Head']])
  })
})
