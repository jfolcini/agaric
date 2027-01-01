/** The headings' menus and keys. The drag needs real boxes: `e2e/tag-page-table.spec.ts` has it. */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { useEffect, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { ColumnDrag, ColumnHeadings } from '@/components/query/ColumnHeadings'
import type { TableColumn } from '@/components/query/ColumnHeadings'
import type { SortKey } from '@/lib/bindings'

const touch = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch.on }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => touch.on }))

beforeEach(() => {
  touch.on = false
})

const TITLE: TableColumn = { key: 'content', label: 'Title' }
const COLUMNS: Record<string, TableColumn> = {
  priority: { key: 'priority', label: 'Priority' },
  author: { key: 'prop:author', label: 'Author', propKey: 'author' },
  rating: { key: 'prop:rating', label: 'Rating', propKey: 'rating' },
}

/** What the table is sorted by now. */
let sort: SortKey[] = []

function Table({ canSort = true, canMove = true }): React.ReactElement {
  const [keys, setKeys] = useState(['priority', 'author', 'rating'])
  const [sorted, setSorted] = useState<SortKey[]>([])
  useEffect(() => {
    sort = sorted
  }, [sorted])
  const columns = [TITLE, ...keys.map((key) => COLUMNS[key] as TableColumn)]
  const onColumns = canMove ? setKeys : undefined
  return (
    <ColumnDrag columns={columns.slice(1)} onColumns={onColumns}>
      <table>
        <thead>
          <tr>
            <ColumnHeadings
              columns={columns}
              sort={sorted}
              onSort={canSort ? setSorted : undefined}
              onColumns={onColumns}
              isNumber={() => false}
            />
          </tr>
        </thead>
      </table>
    </ColumnDrag>
  )
}

const order = () => screen.getAllByRole('columnheader').map((th) => th.textContent)
const menuButton = (column: string) => screen.getByRole('button', { name: `Options for ${column}` })
const row = (name: string) => screen.getByRole('button', { name })

describe('with a mouse and a keyboard', () => {
  it('moves a column from its menu, up to the title and to the end', async () => {
    const user = userEvent.setup()
    const { baseElement } = render(<Table />)
    await user.click(menuButton('Author'))
    expect(await axe(baseElement)).toHaveNoViolations()
    await user.click(row('Move left'))
    expect(order()).toEqual(['Title', 'Author', 'Priority', 'Rating'])
    await waitFor(() => expect(menuButton('Author')).toHaveFocus())

    await user.keyboard('{Enter}')
    expect(row('Move left')).toBeDisabled()
    await user.click(row('Move right'))
    await user.click(menuButton('Author'))
    await user.click(row('Move right'))
    expect(order()).toEqual(['Title', 'Priority', 'Rating', 'Author'])
    await user.click(menuButton('Author'))
    expect(row('Move right')).toBeDisabled()
  })

  it('hides a column, and leaves the focus on the heading before it', async () => {
    const user = userEvent.setup()
    render(<Table />)
    await user.click(menuButton('Author'))
    await user.click(row('Hide'))
    expect(order()).toEqual(['Title', 'Priority', 'Rating'])
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sort by Priority' })).toHaveFocus(),
    )
  })

  it('leaves the focus on the heading after a hidden one when none before it takes it', async () => {
    const user = userEvent.setup()
    render(<Table canSort={false} />)
    await user.click(menuButton('Priority'))
    await user.click(row('Hide'))
    await waitFor(() => expect(menuButton('Author')).toHaveFocus())
  })

  it('keeps a right click, on a heading or in its menu, from the block around the table', async () => {
    const user = userEvent.setup()
    const onContextMenu = vi.fn<() => void>()
    render(
      <div onContextMenu={onContextMenu}>
        <Table />
      </div>,
    )
    await user.pointer({ target: row('Sort by Rating'), keys: '[MouseRight]' })
    await user.pointer({ target: row('Hide'), keys: '[MouseRight]' })
    expect(onContextMenu).not.toHaveBeenCalled()
    expect(row('Hide')).toBeInTheDocument()
  })

  it('keeps the keys of its menu from the block around the table, and leaves the app its own', async () => {
    render(<Table />)
    await userEvent.setup().click(menuButton('Rating'))
    expect(keyReachesWindow(row('Hide'), { key: 'Enter' })).toBe(false)
    expect(keyReachesWindow(row('Hide'), CTRL_Q)).toBe(true)
  })

  it('has no place for the title but the first', async () => {
    const user = userEvent.setup()
    render(<Table />)
    await user.click(menuButton('Title'))
    expect(row('Sort ascending')).toBeInTheDocument()
    for (const name of ['Move left', 'Move right', 'Hide']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('opens the menu on a right click', async () => {
    const user = userEvent.setup()
    render(<Table />)
    await user.pointer({ target: row('Sort by Rating'), keys: '[MouseRight]' })
    expect(row('Hide')).toBeInTheDocument()
    expect(sort).toEqual([])
  })

  it('names its columns only when they neither sort nor move', () => {
    render(<Table canSort={false} canMove={false} />)
    expect(order()).toEqual(['Title', 'Priority', 'Author', 'Rating'])
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('moves columns that do not sort', async () => {
    const user = userEvent.setup()
    render(<Table canSort={false} />)
    expect(screen.queryByRole('button', { name: 'Options for Title' })).not.toBeInTheDocument()
    await user.click(menuButton('Rating'))
    expect(screen.queryByRole('button', { name: 'Sort ascending' })).not.toBeInTheDocument()
    await user.click(row('Move left'))
    expect(order()).toEqual(['Title', 'Priority', 'Rating', 'Author'])
  })
})

describe('with a finger', () => {
  it('sorts from the sheet a tap opens, by one column and then another', async () => {
    touch.on = true
    const user = userEvent.setup()
    const { baseElement } = render(<Table />)
    const pick = async (column: string, name: string) => {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${column}`) }))
      const sheet = screen.getByRole('dialog', { name: column })
      await user.click(within(sheet).getByRole('button', { name }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    }
    const by = (key: string, desc: boolean) => ({ source: { type: 'Property', key }, desc })

    await pick('Rating', 'Sort descending')
    expect(sort).toEqual([by('rating', true)])
    await pick('Author', 'Also sort by this')
    expect(sort).toEqual([by('rating', true), by('author', false)])
    // In its place among the others.
    await pick('Rating', 'Sort ascending')
    expect(sort).toEqual([by('rating', false), by('author', false)])
    await pick('Rating', 'Remove from the sort')
    expect(sort).toEqual([by('author', false)])
    await pick('Priority', 'Sort ascending')
    expect(sort).toEqual([{ source: { type: 'Column', name: 'priority' }, desc: false }])

    await user.click(screen.getByRole('button', { name: 'Author' }))
    expect(await axe(baseElement)).toHaveNoViolations()
  })
})
