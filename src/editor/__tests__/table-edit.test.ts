/**
 * The table's own row and column edits (move, sort, add at the end), Enter and the arrows in
 * a cell, and cells pasted into one, on the schema both editors run (`contentExtensions`). Each is one transaction, so one undo
 * takes it back; the header row stays first; the result is the Markdown the block
 * saves, and that Markdown parses back to the same table.
 */

import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { CopyForms } from '@/editor/extensions/copy-forms'
import { parse, serialize } from '@/editor/markdown-serializer'
import {
  addTableColumnAtEnd,
  addTableRowAtEnd,
  alignTableColumn,
  aroundTableCaret,
  moveTableColumnTo,
  moveTableRowTo,
  pastesCells,
  sortTableByColumn,
  tableCaret,
  toCellBelow,
} from '@/editor/table-edit'
import type { DocNode } from '@/editor/types'
import { contentExtensions } from '@/editor/use-roving-editor'
import type { PasteInput } from '@/lib/bindings'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { useResolveStore } from '@/stores/resolve'

const TABLE = [
  '| Name | Qty | Due |',
  '| --- | ---: | --- |',
  '| pear | 10 | 2026-03-01 |',
  '| apple | 9 | 2025-12-24 |',
  '| fig |  | 2026-01-15 |',
].join('\n')

const PEAR = '01HZ0000000000000000000PEA'
const APPLE = '01HZ0000000000000000000APP'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function setup(markdown = TABLE): Editor {
  const groups = contentExtensions({
    resolveTagName: (id) => id,
    resolveBlockTitle: (id) => id,
    resolveBlockStatus: () => 'active',
    resolveTagStatus: () => 'active',
    onNavigate: () => {},
    onTagClick: () => {},
    searchTags: () => [],
    onCreateTag: (name) => Promise.resolve(name),
    searchPages: () => [],
    onCreatePage: (label) => Promise.resolve(label),
    searchBlockRefs: () => [],
    listInputRules: true,
  })
  editor = new Editor({
    element: document.createElement('div'),
    extensions: [Document, CopyForms, ...Object.values(groups).flat()],
    content: parse(markdown) as unknown as JSONContent,
  })
  return editor
}

function caretInCell(ed: Editor, text: string): void {
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (at === -1 && node.type.name === 'paragraph' && node.textContent === text) at = pos + 1
    return at === -1
  })
  expect(at, `no cell holds ${text}`).toBeGreaterThan(0)
  ed.commands.setTextSelection(at)
}

/** The block's saved Markdown, checked to parse back to the table it came from. */
function saved(ed: Editor): string {
  const md = serialize(ed.getJSON() as DocNode)
  expect(serialize(parse(md))).toBe(md)
  return md
}

function caretCell(ed: Editor): { row: number; col: number } | null {
  const at = tableCaret(ed.state)
  return at === null ? null : { row: at.row, col: at.col }
}

const rows = (...lines: string[]) => lines.join('\n')
const HEAD = rows('| Name | Qty | Due |', '| --- | ---: | --- |')

describe('moveTableRowTo', () => {
  it('moves the caret row among the body rows and keeps the caret in it', () => {
    const ed = setup()
    caretInCell(ed, 'pear')
    expect(moveTableRowTo(ed, 3)).toBe(true)
    expect(saved(ed)).toBe(
      rows(
        HEAD,
        '| apple | 9 | 2025-12-24 |',
        '| fig |  | 2026-01-15 |',
        '| pear | 10 | 2026-03-01 |',
      ),
    )
    expect(caretCell(ed)).toEqual({ row: 3, col: 0 })
  })

  it('is one undo step', () => {
    const ed = setup()
    caretInCell(ed, 'fig')
    expect(moveTableRowTo(ed, 1)).toBe(true)
    expect(moveTableRowTo(ed, 2)).toBe(true)
    ed.commands.undo()
    expect(saved(ed)).toBe(
      rows(
        HEAD,
        '| fig |  | 2026-01-15 |',
        '| pear | 10 | 2026-03-01 |',
        '| apple | 9 | 2025-12-24 |',
      ),
    )
    ed.commands.undo()
    expect(saved(ed)).toBe(TABLE)
  })

  it('never moves the header row, nor a row above it', () => {
    const ed = setup()
    caretInCell(ed, 'Name')
    expect(moveTableRowTo(ed, 2)).toBe(false)
    caretInCell(ed, 'apple')
    expect(moveTableRowTo(ed, 0)).toBe(false)
    expect(moveTableRowTo(ed, 4)).toBe(false)
    expect(moveTableRowTo(ed, 2)).toBe(false)
    expect(saved(ed)).toBe(TABLE)
  })
})

describe('moveTableColumnTo', () => {
  it('moves the caret column, header cell and alignment with it', () => {
    const ed = setup()
    caretInCell(ed, '9')
    expect(moveTableColumnTo(ed, 0)).toBe(true)
    expect(saved(ed)).toBe(
      rows(
        '| Qty | Name | Due |',
        '| ---: | --- | --- |',
        '| 10 | pear | 2026-03-01 |',
        '| 9 | apple | 2025-12-24 |',
        '|  | fig | 2026-01-15 |',
      ),
    )
    expect(caretCell(ed)).toEqual({ row: 2, col: 0 })
    ed.commands.undo()
    expect(saved(ed)).toBe(TABLE)
  })

  it('keeps a short row’s cells under their headers', () => {
    const ed = setup('| a | b | c |\n| --- | --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |')
    caretInCell(ed, 'c')
    expect(moveTableColumnTo(ed, 0)).toBe(true)
    expect(saved(ed)).toBe('| c | a | b |\n| --- | --- | --- |\n|  | 1 | 2 |\n| 5 | 3 | 4 |')
  })

  it('refuses a column outside the table', () => {
    const ed = setup()
    caretInCell(ed, 'Due')
    expect(moveTableColumnTo(ed, 3)).toBe(false)
    expect(moveTableColumnTo(ed, -1)).toBe(false)
    expect(saved(ed)).toBe(TABLE)
  })
})

describe('sortTableByColumn', () => {
  it('sorts the body rows by the caret column as numbers, empty last, header kept', () => {
    const ed = setup()
    caretInCell(ed, 'Qty')
    expect(sortTableByColumn(ed, 'asc')).toBe(true)
    expect(saved(ed)).toBe(
      rows(
        HEAD,
        '| apple | 9 | 2025-12-24 |',
        '| pear | 10 | 2026-03-01 |',
        '| fig |  | 2026-01-15 |',
      ),
    )
    expect(caretCell(ed)).toEqual({ row: 0, col: 1 })
  })

  it('sorts dates descending, as one undo step', () => {
    const ed = setup()
    caretInCell(ed, '2025-12-24')
    expect(sortTableByColumn(ed, 'desc')).toBe(true)
    expect(saved(ed)).toBe(
      rows(
        HEAD,
        '| pear | 10 | 2026-03-01 |',
        '| fig |  | 2026-01-15 |',
        '| apple | 9 | 2025-12-24 |',
      ),
    )
    ed.commands.undo()
    expect(saved(ed)).toBe(TABLE)
  })

  it('sorts a column of chips by the titles they show', () => {
    const titles: Record<string, string> = { [PEAR]: 'pear', [APPLE]: 'apple' }
    const original = useResolveStore.getState().resolveTitle
    useResolveStore.setState({ resolveTitle: (id: string) => titles[id] ?? id })
    try {
      const ed = setup(`| tag | n |\n| --- | --- |\n| #[${PEAR}] | 1 |\n| [[${APPLE}]] | 2 |`)
      caretInCell(ed, 'tag')
      expect(sortTableByColumn(ed, 'asc')).toBe(true)
      expect(saved(ed)).toBe(`| tag | n |\n| --- | --- |\n| [[${APPLE}]] | 2 |\n| #[${PEAR}] | 1 |`)
    } finally {
      useResolveStore.setState({ resolveTitle: original })
    }
  })

  it('writes nothing when the rows are already in order', () => {
    const sortedTable = '| n |\n| --- |\n| 1 |\n| 2 |\n|  |'
    const ed = setup(sortedTable)
    caretInCell(ed, '2')
    expect(sortTableByColumn(ed, 'asc')).toBe(false)
    expect(saved(ed)).toBe(sortedTable)
  })
})

describe('adding at the end', () => {
  it('adds a body row under the last one and puts the caret in it', () => {
    const ed = setup()
    caretInCell(ed, 'Qty')
    expect(addTableRowAtEnd(ed)).toBe(true)
    expect(saved(ed)).toBe(`${TABLE}\n|  |  |  |`)
    expect(caretCell(ed)).toEqual({ row: 4, col: 1 })
  })

  it('adds a column after the last one, a header cell on top, and puts the caret in it', () => {
    const ed = setup('| a | b |\n| --- | --- |\n| 1 | 2 |')
    caretInCell(ed, '1')
    expect(addTableColumnAtEnd(ed)).toBe(true)
    expect(saved(ed)).toBe('| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  |')
    expect(caretCell(ed)).toEqual({ row: 1, col: 2 })
    expect(ed.state.doc.firstChild?.firstChild?.lastChild?.type.name).toBe('tableHeader')
  })
})

describe('a row added under a column that is aligned', () => {
  const aligns = (ed: Editor) => {
    const found: unknown[] = []
    ed.state.doc.firstChild?.lastChild?.forEach((cell) => found.push(cell.attrs['align']))
    return found
  }
  const ALIGNED = '| Name | Qty |\n| --- | ---: |\n| pear | 10 |'
  const ways: [string, (ed: Editor) => unknown][] = [
    ['Add row', (ed) => addTableRowAtEnd(ed)],
    ['Insert row below', (ed) => ed.commands.addRowAfter()],
    ['Enter in the last row', (ed) => ed.view.dispatch(rowBelow(ed))],
  ]

  it.each(ways)('is aligned as it stands: %s, and one undo takes the row back', (_, add) => {
    const ed = setup(ALIGNED)
    caretInCell(ed, '10')
    add(ed)
    expect(caretCell(ed)?.col).toBe(1)
    expect(aligns(ed)).toEqual([null, 'right'])
    ed.commands.undo()
    expect(saved(ed)).toBe(ALIGNED)
  })

  function rowBelow(ed: Editor) {
    const { tr } = ed.state
    expect(toCellBelow(ed.state, tr)).toBe(true)
    return tr
  }
})

describe('aroundTableCaret', () => {
  it('is the one text on each side of the caret, at the end of the table too', () => {
    const ed = setup('| a | b |\n| --- | --- |\n| one two | 2 |')
    caretInCell(ed, 'one two')
    ed.commands.setTextSelection(ed.state.selection.from + 'one '.length)
    expect(aroundTableCaret(ed.state)).toEqual({
      before: '| a | b |\n| --- | --- |\n| one ',
      after: 'two | 2 |',
    })
    ed.commands.focus('end')
    expect(aroundTableCaret(ed.state)?.after).toBe(' |')
  })
})

describe('outside a table', () => {
  it('does nothing', () => {
    const ed = setup('plain text')
    expect(tableCaret(ed.state)).toBeNull()
    expect(aroundTableCaret(ed.state)).toBeNull()
    expect(moveTableRowTo(ed, 1)).toBe(false)
    expect(moveTableColumnTo(ed, 1)).toBe(false)
    expect(sortTableByColumn(ed, 'asc')).toBe(false)
    expect(addTableRowAtEnd(ed)).toBe(false)
    expect(addTableColumnAtEnd(ed)).toBe(false)
    expect(saved(ed)).toBe('plain text')
  })
})

describe('aligning a column', () => {
  it('sets the caret column alone, as one undo step, and is stored in the Markdown', () => {
    const ed = setup()
    const before = saved(ed)
    caretInCell(ed, 'apple')
    expect(alignTableColumn(ed, 'right')).toBe(true)
    expect(saved(ed)).toBe(before.replace('| --- | ---: | --- |', '| ---: | ---: | --- |'))
    expect(caretCell(ed)).toEqual({ row: 2, col: 0 })
    caretInCell(ed, 'Qty')
    alignTableColumn(ed, 'center')
    expect(saved(ed)).toContain('| ---: | :---: | --- |')
    ed.commands.undo()
    expect(saved(ed)).toContain('| ---: | ---: | --- |')
  })
})

describe('the move chords', () => {
  function press(ed: Editor, key: string): boolean {
    const event = new KeyboardEvent('keydown', { key, altKey: true, shiftKey: true })
    return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event)) ?? false
  }

  it('Alt+Shift+arrows move the caret row and column, in both editors', () => {
    const ed = setup()
    caretInCell(ed, 'apple')
    expect(press(ed, 'ArrowDown')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 3, col: 0 })
    expect(press(ed, 'ArrowUp')).toBe(true)
    expect(press(ed, 'ArrowUp')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 1, col: 0 })
    expect(press(ed, 'ArrowRight')).toBe(true)
    expect(saved(ed)).toBe(
      rows(
        '| Qty | Name | Due |',
        '| ---: | --- | --- |',
        '| 9 | apple | 2025-12-24 |',
        '| 10 | pear | 2026-03-01 |',
        '|  | fig | 2026-01-15 |',
      ),
    )
    expect(press(ed, 'ArrowLeft')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 1, col: 0 })
  })

  it('are the user’s own, plain Shift with an arrow among them', () => {
    setCustomShortcut('moveTableRowDown', 'Shift + ArrowDown')
    onTestFinished(() => resetAllShortcuts())
    const ed = setup()
    caretInCell(ed, 'pear')
    expect(key(ed, 'ArrowDown', { shiftKey: true })).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 2, col: 0 })
    expect(ed.state.selection.empty).toBe(true)
  })

  it('leave Option+Shift+arrows to the selection on macOS', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    __resetPlatformCacheForTests()
    try {
      const ed = setup()
      caretInCell(ed, 'apple')
      const before = saved(ed)
      expect(press(ed, 'ArrowDown')).toBe(false)
      expect(press(ed, 'ArrowRight')).toBe(false)
      expect(saved(ed)).toBe(before)
    } finally {
      platform.mockRestore()
      __resetPlatformCacheForTests()
    }
  })

  it('are left to the editor outside a table', () => {
    const ed = setup('plain text')
    expect(press(ed, 'ArrowUp')).toBe(false)
  })
})

const key = (ed: Editor, name: string, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key: name, ...init })
  return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event)) ?? false
}

/** Selects all the text of the cell holding `text`, as Tab into it does. */
function selectCell(ed: Editor, text: string): void {
  caretInCell(ed, text)
  const { from } = ed.state.selection
  ed.commands.setTextSelection({ from, to: from + text.length })
}

describe('Enter in a cell', () => {
  it('goes to the cell below, Shift+Enter too, and from the last row to a new one', () => {
    const ed = setup()
    caretInCell(ed, '10')
    expect(key(ed, 'Enter')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 2, col: 1 })
    expect(key(ed, 'Enter', { shiftKey: true })).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 3, col: 1 })
    expect(saved(ed)).toBe(TABLE)

    expect(key(ed, 'Enter')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 4, col: 1 })
    ed.commands.insertContent('7')
    expect(saved(ed)).toBe(rows(TABLE, '|  | 7 |  |'))
  })

  it('replaces none of the text Tab selected', () => {
    const ed = setup()
    selectCell(ed, 'pear')
    expect(key(ed, 'Enter')).toBe(true)
    expect(saved(ed)).toBe(TABLE)
  })

  it('is a line break outside a table', () => {
    const ed = setup('plain')
    ed.commands.setTextSelection(3)
    expect(key(ed, 'Enter', { shiftKey: true })).toBe(true)
    expect(saved(ed)).toBe('pl\nain')
  })
})

describe('Up and Down with the text of a cell selected', () => {
  it('go to the same column of the row above or below', () => {
    const ed = setup()
    selectCell(ed, 'apple')
    expect(key(ed, 'ArrowDown')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 3, col: 0 })
    expect(ed.state.selection.empty).toBe(true)
    selectCell(ed, 'apple')
    expect(key(ed, 'ArrowUp')).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 1, col: 0 })
  })

  it('at the edge of the table become a caret at that end of the text', () => {
    const ed = setup()
    selectCell(ed, 'Name')
    const { from } = ed.state.selection
    expect(key(ed, 'ArrowUp')).toBe(true)
    expect(ed.state.selection.toJSON()).toEqual({ type: 'text', anchor: from, head: from })
    selectCell(ed, 'fig')
    const { to } = ed.state.selection
    expect(key(ed, 'ArrowDown')).toBe(true)
    expect(ed.state.selection.toJSON()).toEqual({ type: 'text', anchor: to, head: to })
  })

  it('leave Shift+Down, and a selection over several cells, as they are', () => {
    const ed = setup()
    selectCell(ed, 'apple')
    const { to } = ed.state.selection
    key(ed, 'ArrowDown', { shiftKey: true })
    // prosemirror-tables' own selection of cells.
    expect('$headCell' in ed.state.selection).toBe(true)

    caretInCell(ed, 'pear')
    ed.commands.setTextSelection({ from: ed.state.selection.from, to })
    const over = ed.state.selection.toJSON()
    key(ed, 'ArrowDown')
    expect(ed.state.selection.toJSON()).toEqual(over)
  })
})

describe('Shift+arrows with cells selected', () => {
  it('take in the next cell, and at the edge of the table keep the selection', () => {
    const ed = setup()
    caretInCell(ed, 'fig')
    ed.commands.setTextSelection(ed.state.selection.from + 'fig'.length)
    expect(key(ed, 'ArrowRight', { shiftKey: true })).toBe(true)
    key(ed, 'ArrowRight', { shiftKey: true })
    const cells = ed.state.selection.toJSON()
    expect(cells.type).toBe('cell')
    for (const past of ['ArrowRight', 'ArrowDown'])
      expect(key(ed, past, { shiftKey: true })).toBe(true)
    expect(ed.state.selection.toJSON()).toEqual(cells)
  })
})

describe('Ctrl+End in a table that ends the text', () => {
  it('goes to the end of the last cell', () => {
    const ed = setup()
    caretInCell(ed, 'apple')
    expect(key(ed, 'End', { ctrlKey: true })).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 3, col: 2 })
    expect(ed.state.selection.$from.parentOffset).toBe('2026-01-15'.length)
  })

  it('goes there from a line above it too, and is the browser’s where no table ends the text', () => {
    const ed = setup(`above\n\n${TABLE}`)
    ed.commands.setTextSelection(1)
    expect(key(ed, 'End', { ctrlKey: true })).toBe(true)
    expect(caretCell(ed)).toEqual({ row: 3, col: 2 })
    ed.destroy()
    const plain = setup(`${TABLE}\n\nbelow`)
    plain.commands.setTextSelection(plain.state.doc.content.size - 1)
    expect(key(plain, 'End', { ctrlKey: true })).toBe(false)
  })
})

describe('cells copied', () => {
  it('are, as text, split by tabs, a line for each row', () => {
    const ed = setup()
    caretInCell(ed, 'apple')
    const from = ed.state.selection.$from.before() - 1
    caretInCell(ed, 'fig')
    const fig = ed.state.selection.$from.before() - 1
    const last = fig + (ed.state.doc.nodeAt(fig)?.nodeSize ?? 0)
    const cells = CellSelection.create(ed.state.doc, from, last)
    ed.view.dispatch(ed.state.tr.setSelection(cells))
    const { text } = ed.view.serializeForClipboard(ed.state.selection.content())
    expect(text).toBe('apple\t9\nfig\t')
    ed.view.dispatch(
      ed.state.tr.setSelection(CellSelection.rowSelection(ed.state.doc.resolve(from))),
    )
    expect(ed.view.serializeForClipboard(ed.state.selection.content()).text).toBe(
      'apple\t9\t2025-12-24',
    )
  })
})

describe('cells pasted in a cell', () => {
  const clipboard = (html: string, text: string) =>
    Object.assign(new Event('paste'), {
      clipboardData: {
        getData: (type: string) => ({ 'text/html': html, 'text/plain': text })[type] ?? '',
      },
    }) as unknown as ClipboardEvent
  const CELLS =
    '<table><tbody><tr><td>x</td><td>y</td></tr><tr><td>z</td><td>w</td></tr></tbody></table>'
  const FILLED = rows(
    HEAD,
    '| x | y | 2026-03-01 |',
    '| z | w | 2025-12-24 |',
    '| fig |  | 2026-01-15 |',
  )

  it('fill the table from there, the caret at the end of the last one', () => {
    const ed = setup()
    caretInCell(ed, 'pear')
    ed.view.pasteHTML(CELLS, clipboard(CELLS, 'x\ty\nz\tw'))
    expect(saved(ed)).toBe(FILLED)
    expect(caretCell(ed)).toEqual({ row: 2, col: 1 })
    ed.commands.insertContent('!')
    expect(saved(ed)).toBe(FILLED.replace('| w |', '| w! |'))
  })

  it('as text in columns split by tabs do the same, an empty cell included', () => {
    const ed = setup()
    caretInCell(ed, 'pear')
    ed.view.pasteText('x\t\r\nz\tw\r\n', clipboard('', 'x\t\r\nz\tw\r\n'))
    expect(saved(ed)).toBe(FILLED.replace('| y |', '|  |'))
    ed.commands.insertContent('!')
    expect(saved(ed)).toContain('| z | w! |')
  })

  it('past the last row and column add those they need', () => {
    const ed = setup('| a | b |\n| --- | --- |\n| 1 | 2 |')
    caretInCell(ed, '2')
    ed.view.pasteText('x\ty\nz\tw', clipboard('', 'x\ty\nz\tw'))
    expect(saved(ed)).toBe('| a | b |  |\n| --- | --- | --- |\n| 1 | x | y |\n|  | z | w |')
  })
})

describe('pastesCells', () => {
  const holdsCells = (html: string, text: string, at = 'pear', own: PasteInput | null = null) => {
    editor?.destroy()
    const ed = setup(`outside\n\n${TABLE}`)
    caretInCell(ed, at)
    return pastesCells(ed.state.selection.$from, own, html, text)
  }

  const table = (cells: string) => `<table><tr>${cells}</tr></table>`

  it('is a table and nothing beside it, Google Sheets’ styles aside', () => {
    expect(holdsCells(table('<td>a</td><td>b</td>'), 'a\tb')).toBe(true)
    const sheets = `<style>td { color: red }</style>${table('<td>a</td><td>b</td>')}`
    expect(holdsCells(`<google-sheets-html-origin>${sheets}</google-sheets-html-origin>`, '')).toBe(
      true,
    )
    expect(holdsCells(`<p>before</p>${table('<td>a</td><td>b</td>')}`, 'before\na\tb')).toBe(false)
    expect(holdsCells('<p>words</p>', 'a\tb')).toBe(false)
  })

  it('is only in a table', () => {
    expect(holdsCells(table('<td>a</td><td>b</td>'), 'a\tb', 'outside')).toBe(false)
    expect(holdsCells('', 'a\tb', 'outside')).toBe(false)
  })

  it('is not blocks copied in Agaric, though their text has tabs', () => {
    const own = { kind: 'blocks' as const, text: 'a\tb\n', cut: [] }
    expect(holdsCells('', 'a\tb', 'pear', own)).toBe(false)
    expect(holdsCells('', 'a\tb', 'pear', { kind: 'text', text: 'a\tb' })).toBe(true)
  })

  it('is not one cell, whose words go in the text', () => {
    expect(holdsCells(table('<td>a</td>'), 'a')).toBe(false)
  })

  it('is, with no HTML, lines of as many columns each', () => {
    expect(holdsCells('', 'a\tb\nc\td')).toBe(true)
    expect(holdsCells('', 'a\tb')).toBe(true)
    expect(holdsCells('', 'a\tb\nc')).toBe(false)
    expect(holdsCells('', 'a\nb')).toBe(false)
    expect(holdsCells('', '\tindented\nline')).toBe(false)
    // Indented lines, but not cells whose first column is empty in some rows.
    expect(holdsCells('', '\tnote')).toBe(false)
    expect(holdsCells('', '\tone\n\ttwo')).toBe(false)
    expect(holdsCells('', '\tb\nc\td')).toBe(true)
  })
})
