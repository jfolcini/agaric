/**
 * The edits a table's own handles and keys make, and cells pasted into it, for block mode's
 * roving editor and page mode's document alike: move the caret's row or column, sort the
 * body rows by the caret's column, and add a row or column at the end. Insert and delete are
 * TipTap's table commands, run as `TableOpsSelector` runs them.
 *
 * A Markdown table's first row is its header (`serializeTable`), so a row move or a
 * sort leaves row 0 where it is. Each edit is one transaction that starts its own
 * history event, so one undo takes back exactly one edit, and the caret lands in the
 * moved or added cell, where the handles then sit.
 */

import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import {
  Fragment,
  type Node as PMNode,
  type ResolvedPos,
  type Schema,
  Slice,
} from '@tiptap/pm/model'
import {
  type EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import {
  addColumn,
  addRow,
  cellAround,
  type CellSelection,
  handlePaste as pasteCells,
  nextCell,
  TableMap,
} from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'

import { parseUsableHtmlBody } from '@/editor/clipboard-html'
import { serialize } from '@/editor/markdown-serializer'
import { isRtlAt } from '@/editor/text-direction'
import type { DocNode, TableCellAlign } from '@/editor/types'
import type { PasteInput } from '@/lib/bindings'
import { findTextPieces, type MarkdownNode } from '@/lib/in-page-find/block-text'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { isMac } from '@/lib/platform'
import { type SortDirection, sortedRowOrder } from '@/lib/table-sort'
import { useResolveStore } from '@/stores/resolve'

/** Where the caret is in its table, by row and column index. */
export interface TableCaret {
  tablePos: number
  row: number
  col: number
  rows: number
  cols: number
}

export function tableCaret(state: EditorState): TableCaret | null {
  const $cell = cellAround(state.selection.$head)
  if ($cell === null) return null
  const table = $cell.node(-1)
  const tableStart = $cell.start(-1)
  const map = TableMap.get(table)
  const { top, left } = map.findCell($cell.pos - tableStart)
  return { tablePos: tableStart - 1, row: top, col: left, rows: map.height, cols: map.width }
}

/** The table `$pos` is in, where `$outside` is not in it. */
export function tableAround(
  $pos: ResolvedPos,
  $outside: ResolvedPos,
): { start: number; end: number } | null {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name !== 'table') continue
    const [start, end] = [$pos.before(depth), $pos.after(depth)]
    return $outside.pos > start && $outside.pos < end ? null : { start, end }
  }
  return null
}

/**
 * Deletes what is selected, and a table it goes into whole where only empty cells are left after
 * it: a selection cannot end in an empty cell, whose table would stay behind.
 */
export function deleteSelected({ doc, selection, tr }: EditorState): Transaction {
  const { $from, $to } = selection
  const isEmpty = (from: number, to: number) => doc.textBetween(from, to, '', '\uFFFC') === ''
  const last = tableAround($to, $from)
  if (last === null || !isEmpty($to.pos, last.end)) return tr.deleteSelection()
  const first = tableAround($from, $to)
  const from = first && isEmpty(first.start, $from.pos) ? first.start : $from.pos
  tr.delete(from, last.end)
  return tr.setSelection(Selection.near(tr.doc.resolve(from)))
}

/** Stands for the caret in the text `aroundTableCaret` reads. */
const CARET_MARK = '\uE0FF'

/**
 * The text of the caret's block before and after a caret in a table, where cutting the document
 * would make two tables; null outside one.
 */
export function aroundTableCaret(state: EditorState): { before: string; after: string } | null {
  if (tableCaret(state) === null) return null
  const marked = serialize(state.tr.insertText(CARET_MARK).doc.toJSON() as DocNode)
  const [before = '', after = ''] = marked.split(CARET_MARK)
  return { before, after }
}

/** Puts the caret at the start of the cell at `row`, `col` of the table at `tablePos`. */
function caretIn(tr: Transaction, tablePos: number, row: number, col: number): Transaction {
  const table = tr.doc.nodeAt(tablePos) as PMNode
  const map = TableMap.get(table)
  const cellPos = tablePos + 1 + (map.map[row * map.width + col] as number)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(cellPos + 1)))
}

function dispatch(editor: Editor, tr: Transaction): true {
  editor.view.dispatch(closeHistory(tr).scrollIntoView())
  editor.view.focus()
  return true
}

/**
 * Replaces the caret's table with `rows`, as one edit, and puts the caret at `row`,
 * `col` of it. A Markdown table has no merged cells, so every row holds one cell per
 * column.
 */
function replaceRows(
  editor: Editor,
  at: TableCaret,
  rows: readonly PMNode[],
  row: number,
  col: number,
): boolean {
  const table = editor.state.doc.nodeAt(at.tablePos) as PMNode
  const tr = editor.state.tr.replaceWith(
    at.tablePos,
    at.tablePos + table.nodeSize,
    table.copy(Fragment.from(rows)),
  )
  return dispatch(editor, caretIn(tr, at.tablePos, row, col))
}

function childrenOf(node: PMNode): PMNode[] {
  const out: PMNode[] = []
  node.forEach((child) => out.push(child))
  return out
}

function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items]
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

/** Moves the caret's body row to body index `to`; the header row never moves. */
export function moveTableRowTo(editor: Editor, to: number): boolean {
  const at = tableCaret(editor.state)
  if (at === null || at.row === 0 || to < 1 || to >= at.rows || to === at.row) return false
  const rows = childrenOf(editor.state.doc.nodeAt(at.tablePos) as PMNode)
  return replaceRows(editor, at, moved(rows, at.row, to), to, at.col)
}

/**
 * Moves the caret's column, header cell and alignment with it, to index `to`. A row
 * written with fewer cells than the table is wide is filled out first, so its cells
 * stay under their headers.
 */
export function moveTableColumnTo(editor: Editor, to: number): boolean {
  const at = tableCaret(editor.state)
  if (at === null || to < 0 || to >= at.cols || to === at.col) return false
  const rows = childrenOf(editor.state.doc.nodeAt(at.tablePos) as PMNode).map((row) => {
    const cells = childrenOf(row)
    const type = (row.firstChild as PMNode).type
    while (cells.length < at.cols) cells.push(type.createAndFill() as PMNode)
    return row.copy(Fragment.from(moved(cells, at.col, to)))
  })
  return replaceRows(editor, at, rows, at.row, to)
}

/** Sets the alignment of the caret's column, on its header cell too. */
export function alignTableColumn(editor: Editor, align: TableCellAlign): boolean {
  const at = tableCaret(editor.state)
  if (at === null) return false
  const { map, tableStart } = wholeTable(editor.state, at)
  const { tr } = editor.state
  // One cell a row: the serializer reads a column's alignment off any of them.
  for (let row = 0; row < at.rows; row++) {
    const cell = map.map[row * map.width + at.col] as number
    tr.setNodeAttribute(tableStart + cell, 'align', align)
  }
  return dispatch(editor, tr)
}

/** Rewrites the body rows in the caret column's order; nothing when they already are. */
export function sortTableByColumn(editor: Editor, direction: SortDirection): boolean {
  const at = tableCaret(editor.state)
  if (at === null) return false
  const [header, ...body] = childrenOf(editor.state.doc.nodeAt(at.tablePos) as PMNode)
  const resolveTitle = (id: string) => useResolveStore.getState().resolveTitle(id)
  // The text the cell shows: a chip holds no text of its own, only its title.
  const cells = body.map((row) => {
    const cell = row.maybeChild(at.col)
    return cell ? findTextPieces(cell.toJSON() as MarkdownNode, resolveTitle).text : ''
  })
  const order = sortedRowOrder(cells, direction)
  if (order.every((from, to) => from === to)) return false
  const rows = [header as PMNode, ...order.map((i) => body[i] as PMNode)]
  return replaceRows(editor, at, rows, 0, at.col)
}

/** The whole table as prosemirror-tables' `addRow` / `addColumn` take it. */
function wholeTable(state: EditorState, at: TableCaret) {
  const table = state.doc.nodeAt(at.tablePos) as PMNode
  const map = TableMap.get(table)
  const tableStart = at.tablePos + 1
  return { map, table, tableStart, left: 0, top: 0, right: map.width, bottom: map.height }
}

/** Adds an empty body row under the last one, the caret in its cell under the caret's. */
export function addTableRowAtEnd(editor: Editor): boolean {
  const at = tableCaret(editor.state)
  if (at === null) return false
  const tr = addRow(editor.state.tr, wholeTable(editor.state, at), at.rows)
  return dispatch(editor, caretIn(tr, at.tablePos, at.rows, at.col))
}

/** Adds an empty column after the last one, the caret in its cell beside the caret's. */
export function addTableColumnAtEnd(editor: Editor): boolean {
  const at = tableCaret(editor.state)
  if (at === null) return false
  const tr = addColumn(editor.state.tr, wholeTable(editor.state, at), at.cols)
  return dispatch(editor, caretIn(tr, at.tablePos, at.row, at.cols))
}

/**
 * Takes `tr` to the cell under the caret's, on a new row under the last one: Enter in a
 * cell, whose text is one line in Markdown. False where `state`'s caret is in no table.
 */
export function toCellBelow(state: EditorState, tr: Transaction): boolean {
  const at = tableCaret(state)
  if (at === null) return false
  if (at.row === at.rows - 1) addRow(tr, wholeTable(state, at), at.rows)
  caretIn(tr, at.tablePos, at.row + 1, at.col).scrollIntoView()
  return true
}

/**
 * Up or Down with text of one cell selected, as Tab leaves it: to the cell above or below.
 * prosemirror-tables moves only a caret, and the browser goes to the cell beside it. At the
 * table's edge the selection becomes a caret, which the next press takes out of the table.
 */
function leaveSelectedText(view: EditorView, at: TableCaret, step: number): boolean {
  const { selection, tr } = view.state
  if (selection.empty || !('$cursor' in selection)) return false
  if (cellAround(selection.$anchor)?.pos !== cellAround(selection.$head)?.pos) return false
  const row = at.row + step
  if (row < 0 || row >= at.rows) {
    tr.setSelection(TextSelection.create(tr.doc, step > 0 ? selection.to : selection.from))
  } else caretIn(tr, at.tablePos, row, at.col)
  view.dispatch(tr.scrollIntoView())
  return true
}

/**
 * Shift+arrow with cells selected as far as the table goes that way: the selection stays.
 * prosemirror-tables leaves the key there, and the browser starts anew at the first heading.
 */
function isSelectedToEdge({ selection }: EditorState, key: string): boolean {
  if (!('$headCell' in selection)) return false
  const axis = key === 'ArrowUp' || key === 'ArrowDown' ? 'vert' : 'horiz'
  const dir = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
  return nextCell((selection as CellSelection).$headCell, axis, dir) === null
}

/**
 * The rows of `text` in columns split by tabs, as a spreadsheet copies cells; null for other
 * text, indented lines among it.
 */
function tabRows(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const rows = lines.map((line) => line.split('\t'))
  const width = (rows[0] as string[]).length
  const cells = width > 1 && rows.every((row) => row.length === width)
  return cells && rows.some((row) => row[0] !== '') ? rows : null
}

/**
 * Whether a paste at `$from` fills cells: in a table, a clipboard whose `html`, or `text`
 * where it has none, is cells and nothing else. A single cell is words, which paste into
 * the text, and blocks copied here (`own`) are their lines.
 */
export function pastesCells(
  $from: ResolvedPos,
  own: PasteInput | null,
  html: string,
  text: string,
): boolean {
  if (own?.kind === 'blocks' || cellAround($from) === null) return false
  const body = parseUsableHtmlBody(html)
  if (body === null) return tabRows(text) !== null
  // Google Sheets puts its styles beside the table.
  for (const style of body.querySelectorAll('style')) style.remove()
  const table = body.querySelector('table')
  return (
    table !== null &&
    table.querySelectorAll('td, th').length > 1 &&
    table.textContent.trim() === body.textContent?.trim()
  )
}

/** `rows` as the table a spreadsheet's HTML would be. */
function cellSlice(schema: Schema, rows: readonly string[][]): Slice {
  const cell = (text: string) => ({
    type: 'tableCell',
    content: [{ type: 'paragraph', content: text === '' ? [] : [{ type: 'text', text }] }],
  })
  const table = schema.nodeFromJSON({
    type: 'table',
    content: rows.map((row) => ({ type: 'tableRow', content: row.map(cell) })),
  })
  return new Slice(Fragment.from(table), 0, 0)
}

/**
 * Pastes cells into the caret's table as prosemirror-tables does, which leaves them selected
 * for the next letter to empty: the caret goes to the end of the last one instead.
 */
function pasteIntoTable(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const html = event.clipboardData?.getData('text/html') ?? ''
  const text = event.clipboardData?.getData('text/plain') ?? ''
  const rows = parseUsableHtmlBody(html) === null ? tabRows(text) : null
  if (!pasteCells(view, event, rows === null ? slice : cellSlice(view.state.schema, rows))) {
    return false
  }
  const { selection, tr } = view.state
  if ('$headCell' in selection) {
    const { $headCell } = selection as CellSelection
    const end = $headCell.pos + ($headCell.nodeAfter as PMNode).nodeSize
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1)).scrollIntoView())
  }
  return true
}

/** Ctrl+End in a table, or above one that ends the text, whose first cell the browser goes to. */
function toTextEnd(view: EditorView, event: KeyboardEvent): boolean {
  const { key, ctrlKey, shiftKey, altKey } = event
  if (key !== 'End' || !ctrlKey || shiftKey || altKey) return false
  const { doc, tr } = view.state
  const end = Selection.atEnd(doc)
  if (tableCaret(view.state) === null && cellAround(end.$head) === null) return false
  view.dispatch(tr.setSelection(end).scrollIntoView())
  return true
}

/**
 * Gives the cells an edit added to the caret's table their column's alignment, which Markdown
 * keeps once a column; null where none lacks it.
 */
function alignNewCells(state: EditorState): Transaction | null {
  const at = tableCaret(state)
  if (at === null) return null
  const aligns: TableCellAlign[] = []
  const added: { pos: number; col: number }[] = []
  const table = state.doc.nodeAt(at.tablePos) as PMNode
  table.forEach((row, rowPos) => {
    row.forEach((cell, cellPos, col) => {
      const align = cell.attrs['align'] as TableCellAlign | null
      if (align === null) added.push({ pos: at.tablePos + 1 + rowPos + 1 + cellPos, col })
      else aligns[col] ??= align
    })
  })
  const { tr } = state
  for (const { pos, col } of added) {
    if (aligns[col] !== undefined) tr.setNodeAttribute(pos, 'align', aligns[col])
  }
  return tr.docChanged ? tr : null
}

/** Moves the caret's row or column by its key; false for any other key. */
function moveByKey(editor: Editor, event: KeyboardEvent, at: TableCaret): boolean {
  const { view } = editor
  const rtl = () => isRtlAt(view, view.state.selection.from)
  if (matchesShortcutBinding(event, 'moveTableRowUp')) moveTableRowTo(editor, at.row - 1)
  else if (matchesShortcutBinding(event, 'moveTableRowDown')) moveTableRowTo(editor, at.row + 1)
  else if (matchesShortcutBinding(event, 'moveTableColumnLeft')) {
    // Left is towards the end in a right-to-left table.
    moveTableColumnTo(editor, at.col + (rtl() ? 1 : -1))
  } else if (matchesShortcutBinding(event, 'moveTableColumnRight')) {
    moveTableColumnTo(editor, at.col + (rtl() ? -1 : 1))
  } else return false
  return true
}

/**
 * A table's keys and pastes: Up and Down with a cell's text selected, pasted cells, and the
 * move chords, read through the keyboard config so a rebind is honoured. A chord at the
 * table's edge is still taken, so it does not fall through to the browser. On macOS the default Option+Shift+arrows stay the
 * system's selection keys: a Mac user moves from the menus, by drag, or rebinds.
 */
export const TableMoveKeys = Extension.create({
  name: 'tableMoveKeys',
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        appendTransaction: (transactions, _before, state) =>
          transactions.some((tr) => tr.docChanged) ? alignNewCells(state) : null,
        props: {
          handlePaste: pasteIntoTable,
          handleKeyDown: (view, event) => {
            if (toTextEnd(view, event)) return true
            const at = tableCaret(view.state)
            if (at === null) return false
            const { key, shiftKey, altKey } = event
            const command = event.ctrlKey || event.metaKey
            const step = { ArrowUp: -1, ArrowDown: 1 }[key]
            if (step !== undefined && !(shiftKey || command || altKey)) {
              return leaveSelectedText(view, at, step)
            }
            // macOS extends the selection by word and paragraph with Option+Shift+arrows.
            if (isMac() && altKey && shiftKey && !command) return false
            if (moveByKey(editor, event, at)) return true
            const extending = shiftKey && !(command || altKey) && key.startsWith('Arrow')
            return extending && isSelectedToEdge(view.state, key)
          },
        },
      }),
    ]
  },
})
