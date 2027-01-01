/**
 * The table's own handles on a real editor: shown only while the focused
 * editor's caret is in a table, a press on a handle opens its row's or column's
 * operations, a drag moves the row or column to where it is dropped (the header row
 * stays), and the add buttons add a row or column at the end. Each result is the
 * Markdown the block saves. The save, navigation and touch paths are in
 * `e2e/table-handles.spec.ts`.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { TableHandles } from '@/components/editor-toolbar/TableHandles'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { contentExtensions } from '@/editor/use-roving-editor'

const screenIs = { touch: false, phone: false }
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => screenIs.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => screenIs.phone }))

const TABLE = '| h1 | h2 |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n| c | 3 |'

let editor: Editor | undefined
let host: HTMLElement | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
  host?.remove()
  Object.assign(screenIs, { touch: false, phone: false })
  vi.restoreAllMocks()
})

function setup(markdown = TABLE): Editor {
  host = document.createElement('div')
  document.body.append(host)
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
    element: host,
    extensions: [Document, ...Object.values(groups).flat()],
    content: parse(markdown) as unknown as JSONContent,
  })
  return editor
}

function caretIn(ed: Editor, text: string): void {
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (at === -1 && node.type.name === 'paragraph' && node.textContent === text) at = pos + 1
    return at === -1
  })
  expect(at, `no cell holds ${text}`).toBeGreaterThan(0)
  act(() => {
    ed.commands.setTextSelection(at)
    // TipTap's `focus` command waits a frame; the view's own focus is at once.
    ed.view.dom.focus()
  })
}

const md = (ed: Editor) => serialize(ed.getJSON() as DocNode)

/** Lays the rows out 20 px apart and the columns 100 px apart, as a browser would. */
function layOut(): void {
  vi.spyOn(HTMLTableRowElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLTableRowElement,
  ) {
    return new DOMRect(0, this.rowIndex * 20, 200, 20)
  })
  vi.spyOn(HTMLTableCellElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLTableCellElement,
  ) {
    const row = this.parentElement as HTMLTableRowElement
    return new DOMRect(this.cellIndex * 100, row.rowIndex * 20, 100, 20)
  })
}

/** Drags `handle` from `from` to `to`; whether the drop line showed on the way. */
function drag(
  handle: HTMLElement,
  from: { x: number; y: number },
  to: { x: number; y: number },
): boolean {
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: from.x, clientY: from.y })
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: to.x, clientY: to.y })
  const lineShown = screen.queryByTestId('table-drop-line') !== null
  fireEvent.pointerUp(handle, { button: 0, pointerId: 1, clientX: to.x, clientY: to.y })
  return lineShown
}

describe('TableHandles', () => {
  it('shows nothing until the focused caret is in a table', () => {
    const ed = setup(`text\n\n${TABLE}`)
    render(<TableHandles editor={ed} />)
    expect(screen.queryByTestId('table-handles')).toBeNull()
    caretIn(ed, 'text')
    expect(screen.queryByTestId('table-handles')).toBeNull()
    caretIn(ed, 'a')
    expect(screen.getByTestId('table-handles')).toBeInTheDocument()
    act(() => {
      ed.view.dom.blur()
    })
    expect(screen.queryByTestId('table-handles')).toBeNull()
  })

  it.each([
    ['none on a phone, whose toolbar lists the operations', { touch: true, phone: true }, 0],
    ['them in a narrow window with a mouse', { touch: false, phone: true }, 1],
    ['them on a touch tablet', { touch: true, phone: false }, 1],
  ])('shows %s', (_, on, count) => {
    Object.assign(screenIs, on)
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    expect(screen.queryAllByTestId('table-handles')).toHaveLength(count)
  })

  it('names its four controls and has no a11y violations', async () => {
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'b')
    for (const name of ['Row actions', 'Column actions', 'Add row', 'Add column']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(await axe(screen.getByTestId('table-handles'))).toHaveNoViolations()
  })

  it("a press on the row handle opens the row's operations, which act on the caret's row", async () => {
    const user = userEvent.setup()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    expect(screen.getByRole('menu', { name: 'Row actions' })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /Move row down/ }))
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| b | 2 |\n| a | 1 |\n| c | 3 |')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Escape closes the menu, and the block does not hear it', async () => {
    const user = userEvent.setup()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    const heard = vi.fn()
    document.body.addEventListener('keydown', heard)
    await user.keyboard('{Escape}')
    document.body.removeEventListener('keydown', heard)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(heard).not.toHaveBeenCalled()
  })

  it('keeps Enter on a handle from the block, and leaves the app its own keys', () => {
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    const handle = screen.getByRole('button', { name: 'Row actions' })
    expect(keyReachesWindow(handle, { key: 'Enter' })).toBe(false)
    expect(keyReachesWindow(handle, CTRL_Q)).toBe(true)
  })

  it('a menu the caret left stays closed when the caret comes back', async () => {
    const user = userEvent.setup()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    caretIn(ed, 'b')
    caretIn(ed, 'a')
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    expect(screen.getByRole('menu', { name: 'Row actions' })).toBeInTheDocument()
    caretIn(ed, '1')
    caretIn(ed, 'a')
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    act(() => ed.view.dom.blur())
    caretIn(ed, 'a')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it("a press on the column handle opens the column's operations", async () => {
    const user = userEvent.setup()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, '2')
    await user.click(screen.getByRole('button', { name: 'Column actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Sort descending' }))
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| c | 3 |\n| b | 2 |\n| a | 1 |')
  })

  it('dragging the row handle moves the row to the row it is dropped on', () => {
    layOut()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    expect(
      drag(screen.getByRole('button', { name: 'Row actions' }), { x: 0, y: 30 }, { x: 0, y: 72 }),
    ).toBe(true)
    expect(screen.queryByTestId('table-drop-line')).toBeNull()
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| b | 2 |\n| c | 3 |\n| a | 1 |')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Escape during a drag puts the row down where it was, and the block does not hear it', () => {
    layOut()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    const before = md(ed)
    const handle = screen.getByRole('button', { name: 'Row actions' })
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 0, clientY: 30 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 72 })
    expect(screen.getByTestId('table-drop-line')).toBeInTheDocument()
    const heard = vi.fn()
    document.body.addEventListener('keydown', heard)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(heard).not.toHaveBeenCalled()
    expect(screen.queryByTestId('table-drop-line')).toBeNull()
    fireEvent.pointerUp(handle, { button: 0, pointerId: 1, clientX: 0, clientY: 72 })
    expect(md(ed)).toBe(before)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.body.removeEventListener('keydown', heard)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a row dragged onto the header lands under it; the header row shows nowhere to land', () => {
    layOut()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'c')
    drag(screen.getByRole('button', { name: 'Row actions' }), { x: 0, y: 70 }, { x: 0, y: 2 })
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| c | 3 |\n| a | 1 |\n| b | 2 |')
    caretIn(ed, 'h1')
    expect(
      drag(screen.getByRole('button', { name: 'Row actions' }), { x: 0, y: 10 }, { x: 0, y: 70 }),
    ).toBe(false)
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| c | 3 |\n| a | 1 |\n| b | 2 |')
  })

  it('dragging the column handle moves the column', () => {
    layOut()
    const ed = setup()
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'h2')
    drag(screen.getByRole('button', { name: 'Column actions' }), { x: 150, y: 0 }, { x: 20, y: 0 })
    expect(md(ed)).toBe('| h2 | h1 |\n| --- | --- |\n| 1 | a |\n| 2 | b |\n| 3 | c |')
  })

  it('the add buttons add a row under the last and a column after the last', async () => {
    const user = userEvent.setup()
    const ed = setup('| h1 | h2 |\n| --- | --- |\n| a | 1 |')
    render(<TableHandles editor={ed} />)
    caretIn(ed, 'a')
    await user.click(screen.getByRole('button', { name: 'Add row' }))
    expect(md(ed)).toBe('| h1 | h2 |\n| --- | --- |\n| a | 1 |\n|  |  |')
    await user.click(screen.getByRole('button', { name: 'Add column' }))
    expect(md(ed)).toBe('| h1 | h2 |  |\n| --- | --- | --- |\n| a | 1 |  |\n|  |  |  |')
  })
})
