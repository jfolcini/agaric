/**
 * A query table's cells edit their block, against the mock backend's
 * seed: "Weekly standup notes" holds context=@office and project=alpha, and
 * "Design review feedback" context=@remote and project=beta. `project` is a
 * select of alpha, beta and gamma; `context` is text.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makePropertyRow } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import { answerInvokeFromMock, stubInvoke } from '@/__tests__/helpers/invoke'
import type { TableColumn } from '@/components/query/ColumnHeadings'
import { QueryCheckboxCell } from '@/components/query/QueryCheckboxCell'
import { QueryResult } from '@/components/query/QueryResult'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import type { PropertyDefinition } from '@/lib/bindings'
import { formatCompactDate } from '@/lib/date-utils'
import { localPartsToDatetime } from '@/lib/datetime-value'
import { t } from '@/lib/i18n'
import { openUrl } from '@/lib/open-url'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { latestUndoEntry, useUndoStore } from '@/stores/undo'

vi.mock('@/lib/open-url', () => ({ openUrl: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

const QUERY = 'type:property key:project table:true'
const OWNER: PropertyDefinition = {
  key: 'owner',
  value_type: 'ref',
  options: null,
  created_at: '2026-01-01T00:00:00Z',
  builtin: false,
}
const WRITES = new Set(['set_property', 'delete_property', 'set_todo_state'])

/** The write commands the test has sent so far, in order. */
function writes(): string[] {
  return mockedInvoke.mock.calls.map(([cmd]) => cmd).filter((cmd) => WRITES.has(cmd))
}

function editCell(column: string, value: string): Promise<HTMLElement> {
  return screen.findByRole('button', { name: t('queryResult.cell.edit', { column, value }) })
}

function row(content: string): HTMLElement {
  return screen.getByRole('button', { name: content }).closest('tr') as HTMLElement
}

beforeEach(async () => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useUndoStore.setState({ pages: new Map() })
  await answerInvokeFromMock(mockedInvoke)
})

describe('a query table cell against the mock backend', () => {
  it('writes a picked option once, shows it after the refetch, and offers Undo', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={QUERY} />)

    await user.click(await editCell('Project', 'alpha'))
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('pageProperty.valueLabel', { key: 'Project' }) }),
      'gamma',
    )

    expect(await editCell('Project', 'gamma')).toBeInTheDocument()
    expect(writes()).toEqual(['set_property'])
    expect(latestUndoEntry(SEED_IDS.PAGE_MEETINGS)).toBeDefined()
    expect(toast).toHaveBeenCalledWith(
      t('queryResult.cell.updated', { column: 'Project' }),
      expect.objectContaining({ action: expect.objectContaining({ label: t('action.undo') }) }),
    )

    const [, options] = vi.mocked(toast).mock.calls.at(-1) as unknown as [
      string,
      { action: { onClick: () => void } },
    ]
    options.action.onClick()
    expect(await editCell('Project', 'alpha')).toBeInTheDocument()
  })

  it('opens on Enter, saves a typed text value, and gives the cell its focus back', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={QUERY} />)

    const closed = await editCell('Context', '@office')
    expect(closed).not.toHaveAttribute('aria-haspopup')
    closed.focus()
    await user.keyboard('{Enter}')
    const input = screen.getByRole('textbox', {
      name: t('pageProperty.valueLabel', { key: 'Context' }),
    })
    expect(input).toHaveFocus()
    // The field lies over the value, which keeps the cell its size.
    expect(input.closest('td')).toHaveTextContent('@office')
    await user.clear(input)
    await user.keyboard('@home{Enter}')

    const cell = await editCell('Context', '@home')
    await waitFor(() => expect(cell).toHaveFocus())
    expect(writes()).toEqual(['set_property'])
  })

  it('leaves the value alone on Escape', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={QUERY} />)

    await user.click(await editCell('Context', '@office'))
    await user.keyboard('changed{Escape}')

    const cell = await editCell('Context', '@office')
    await waitFor(() => expect(cell).toHaveFocus())
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(writes()).toEqual([])
  })

  it('closes an untouched text cell that loses focus, and writes nothing', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={QUERY} />)

    await user.click(await editCell('Context', '@office'))
    await user.click(screen.getByRole('button', { name: 'Design review feedback' }))

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(writes()).toEqual([])
  })

  it('removes the property when its value is cleared', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:project,context`} />)

    await user.click(await editCell('Context', '@office'))
    await user.clear(screen.getByRole('textbox'))
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(
        within(row('Weekly standup notes')).getByRole('button', {
          name: t('queryResult.cell.set', { column: 'Context' }),
        }),
      ).toBeInTheDocument(),
    )
    expect(writes()).toEqual(['delete_property'])
  })

  it('sets a task state through set_todo_state', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:project,todo_state`} />)
    await editCell('Project', 'alpha')

    const status = t('query.column.status')
    await user.click(
      within(row('Weekly standup notes')).getByRole('button', {
        name: t('queryResult.cell.set', { column: status }),
      }),
    )
    await user.selectOptions(screen.getByRole('combobox'), 'DOING')

    expect(await editCell(status, 'DOING')).toBeInTheDocument()
    expect(writes()).toEqual(['set_todo_state'])
  })

  it('sets a built-in date column through set_property', async () => {
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:project,due_date`} />)
    await editCell('Project', 'alpha')

    const due = t('query.column.dueDate')
    await user.click(
      within(row('Weekly standup notes')).getByRole('button', {
        name: t('queryResult.cell.set', { column: due }),
      }),
    )
    const editor = await screen.findByRole('dialog', { name: due })
    expect(within(editor).getByRole('textbox')).toHaveFocus()
    expect(screen.queryByRole('button', { name: t('dateChip.clear') })).toBeNull()
    await user.keyboard('someday{Enter}')
    expect(screen.getByText(t('property.dateParseError'))).toBeInTheDocument()
    await user.clear(screen.getByRole('textbox'))
    await user.keyboard('2026-12-01{Enter}')

    const cell = await editCell(due, formatCompactDate('2026-12-01'))
    expect(cell).toHaveFocus()
    expect(writes()).toEqual(['set_property'])

    await user.click(cell)
    await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
    await waitFor(() => expect(writes()).toEqual(['set_property', 'delete_property']))
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('writes the page a ref cell picks, and shows its title', async () => {
    await invoke('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'owner',
      valueType: 'ref',
      options: null,
    })
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:owner`} />)

    await user.click(
      within(await screen.findByRole('table')).getAllByRole('button', {
        name: t('queryResult.cell.set', { column: 'Owner' }),
      })[0] as HTMLElement,
    )
    ;(await screen.findByRole('button', { name: 'Getting Started' })).focus()
    await user.keyboard('{Enter}')

    expect(await editCell('Owner', 'Getting Started')).toBeInTheDocument()
    expect(writes()).toEqual(['set_property'])
    expect(toast).toHaveBeenCalledWith(
      t('queryResult.cell.updated', { column: 'Owner' }),
      expect.objectContaining({ action: expect.anything() }),
    )
  })

  it('follows the page or the address a cell holds on a Ctrl+click and a middle click, and opens no editor', async () => {
    const user = userEvent.setup()
    const site = 'https://example.com/a?b=c'
    const openInBackgroundTab = vi.spyOn(useTabsStore.getState(), 'openInBackgroundTab')
    useTabsStore.setState({ openInBackgroundTab })
    onTestFinished(() => openInBackgroundTab.mockRestore())
    stubInvoke(mockedInvoke, {
      list_property_defs: () => ({
        items: [OWNER],
        next_cursor: null,
        has_more: false,
        total_count: 1,
      }),
      batch_resolve: () => [{ id: 'P2', title: 'Ann', block_type: 'page', deleted: false }],
    })
    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Plan' })]}
        columns={[
          { key: 'content', label: 'Title' },
          { key: 'prop:owner', label: 'Owner', propKey: 'owner' },
          { key: 'prop:site', label: 'Site', propKey: 'site' },
        ]}
        pageTitles={new Map()}
        sort={[]}
        customProps={new Map([['B1', new Map(Object.entries({ owner: 'P2', site }))]])}
        propertyRows={{
          B1: [
            makePropertyRow({ key: 'owner', value_ref: 'P2' }),
            makePropertyRow({ key: 'site', value_text: site }),
          ],
        }}
      />,
    )
    for (const cell of [await editCell('Owner', 'Ann'), await editCell('Site', site)]) {
      await user.keyboard('{Control>}')
      await user.click(cell)
      await user.keyboard('{/Control}')
      await user.pointer({ keys: '[MouseMiddle]', target: cell })
    }
    expect(openInBackgroundTab.mock.calls.map(([id]) => id)).toEqual(['P2', 'P2'])
    expect(vi.mocked(openUrl).mock.calls).toEqual([[site], [site]])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('draws a yes/no value as a checkbox that one press writes, with no editor', async () => {
    await invoke('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'billable',
      valueType: 'boolean',
      options: null,
      multiple: false,
    })
    mockedInvoke.mockClear()
    const user = userEvent.setup()
    const { container } = render(<QueryResult expression={`${QUERY} columns:billable`} />)
    await screen.findByRole('button', { name: 'Weekly standup notes' })
    const checkbox = () =>
      within(row('Weekly standup notes')).getByRole('checkbox', { name: 'Billable' })

    // Nobody has said yet, which is neither yes nor no.
    expect(checkbox()).toBePartiallyChecked()
    expect(await axe(container)).toHaveNoViolations()
    await user.click(checkbox())
    await waitFor(() => expect(checkbox()).toBeChecked())
    await user.click(checkbox())
    await waitFor(() => expect(checkbox()).toHaveAttribute('aria-checked', 'false'))
    expect(writes()).toEqual(['set_property', 'set_property'])
    expect(toast).toHaveBeenLastCalledWith(
      t('queryResult.cell.updated', { column: 'Billable' }),
      expect.objectContaining({ action: expect.anything() }),
    )
  })

  it('a second press on a yes/no, before the first is read back, takes it back', async () => {
    render(
      <QueryCheckboxCell
        block={makeBlock({ id: 'B1', content: 'Plan' })}
        label="Billable"
        prop={makePropertyRow({ key: 'billable', value_bool: 0 })}
      />,
    )
    mockedInvoke.mockClear()
    stubInvoke(mockedInvoke, { set_property: () => ({ ...makeBlock({ id: 'B1' }), op_refs: [] }) })
    await userEvent.dblClick(screen.getByRole('checkbox', { name: 'Billable' }))
    await waitFor(() =>
      expect(
        mockedInvoke.mock.calls
          .filter(([cmd]) => cmd === 'set_property')
          .map(([, args]) => (args as { value: { value_bool: boolean } }).value.value_bool),
      ).toEqual([true, false]),
    )
  })

  it('a press on a yes/no that is refused is taken back', async () => {
    render(
      <QueryCheckboxCell
        block={makeBlock({ id: 'B1', content: 'Plan' })}
        label="Billable"
        prop={makePropertyRow({ key: 'billable', value_bool: 0 })}
      />,
    )
    stubInvoke(mockedInvoke, { set_property: () => Promise.reject(new Error('refused')) })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Billable' }))
    expect(mockedInvoke).toHaveBeenCalledWith('set_property', expect.anything())
    expect(await screen.findByRole('checkbox', { checked: false })).toBeInTheDocument()
  })

  it('a press on a yes/no undone before it is read back is taken back, and the next one shows', async () => {
    const id = SEED_IDS.BLOCK_MTG_1
    render(
      <QueryCheckboxCell
        block={makeBlock({ id, content: 'Plan', page_id: SEED_IDS.PAGE_MEETINGS })}
        label="Billable"
        prop={makePropertyRow({ key: 'billable', value_bool: 0 })}
      />,
    )
    const checkbox = screen.getByRole('checkbox', { name: 'Billable' })
    await userEvent.click(checkbox)
    expect(checkbox).toBeChecked()
    await waitFor(() => expect(latestUndoEntry(SEED_IDS.PAGE_MEETINGS)).toBeDefined())
    await act(() => useUndoStore.getState().undo(SEED_IDS.PAGE_MEETINGS))
    expect(checkbox).toHaveAttribute('aria-checked', 'false')
    mockedInvoke.mockReturnValue(new Promise(() => {}))
    await userEvent.click(checkbox)
    expect(checkbox).toBeChecked()
  })

  it('keeps a value that is no yes or no readable beside its checkbox', async () => {
    await invoke('set_property', {
      blockId: SEED_IDS.BLOCK_MTG_1,
      key: 'billable',
      value: { value_text: 'ask Ann' },
    })
    await invoke('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'billable',
      valueType: 'boolean',
      options: null,
      multiple: false,
    })
    render(<QueryResult expression={`${QUERY} columns:billable`} />)
    await screen.findAllByRole('checkbox', { name: 'Billable' })
    const cell = screen.getByText('ask Ann').closest('td') as HTMLElement
    expect(within(cell).getByRole('checkbox', { name: 'Billable' })).toBePartiallyChecked()
  })

  // A key that holds several values: the cell shows the items and edits
  // them with the list editor, which writes the whole list, never one scalar.
  async function holdList(key: string, valueType: string | null, items: string[]): Promise<void> {
    if (valueType !== null) {
      await invoke('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key,
        valueType,
        options: null,
        multiple: true,
      })
    }
    await invoke('set_property', {
      blockId: SEED_IDS.BLOCK_MTG_1,
      key,
      value: {
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
        value_list: items,
      },
    })
    mockedInvoke.mockClear()
  }

  it('shows a list of dates as it shows a date', async () => {
    await holdList('read-on', 'date', ['2099-01-15', '2099-02-01'])
    render(<QueryResult expression={`${QUERY} columns:read-on`} />)

    expect(await editCell('Read On', 'Jan 15, 2099, Feb 1, 2099')).toBeInTheDocument()
  })

  it('shows a list’s items and adds one with the list editor', async () => {
    await holdList('authors', 'text', ['Ann', 'Bob'])
    const user = userEvent.setup()
    const { container } = render(<QueryResult expression={`${QUERY} columns:authors`} />)

    await user.click(await editCell('Authors', 'Ann, Bob'))
    const add = screen.getByRole('textbox', {
      name: t('property.addListItem', { key: 'Authors' }),
    })
    expect(add).toHaveFocus()
    expect(await axe(container)).toHaveNoViolations()
    await user.keyboard('Cy{Enter}')
    expect(await screen.findByText('Cy')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    const cell = await editCell('Authors', 'Ann, Bob, Cy')
    await waitFor(() => expect(cell).toHaveFocus())
    expect(writes()).toEqual(['set_property'])
  })

  // An undeclared key's list, as an import writes one, is edited as a list too.
  it('edits an undeclared key’s list with the list editor', async () => {
    await holdList('cssclasses', null, ['wide'])
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:cssclasses`} />)

    await user.click(await editCell('Cssclasses', 'wide'))
    await user.keyboard('dark{Enter}')
    expect(await screen.findByText('dark')).toBeInTheDocument()
    expect(writes()).toEqual(['set_property'])
  })

  it('shows a ref list’s items by their pages’ titles', async () => {
    await holdList('reviewers', 'ref', [SEED_IDS.PAGE_GETTING_STARTED])
    render(<QueryResult expression={`${QUERY} columns:reviewers`} />)

    expect(await editCell('Reviewers', 'Getting Started')).toBeInTheDocument()
  })

  it('opens a ref list on its pages, and stays open after one is added or removed', async () => {
    await holdList('reviewers', 'ref', [SEED_IDS.PAGE_GETTING_STARTED])
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:reviewers`} />)

    await user.click(await editCell('Reviewers', 'Getting Started'))
    const add = screen.getByRole('button', {
      name: t('property.addListItem', { key: 'Reviewers' }),
    })
    expect(add).toHaveFocus()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    await user.click(add)
    await user.click(await screen.findByRole('button', { name: 'Projects' }))
    const remove = await screen.findByRole('button', {
      name: t('property.removeListItem', { item: 'Projects' }),
    })
    await user.click(remove)
    await waitFor(() => expect(remove).not.toBeInTheDocument())
    expect(writes()).toEqual(['set_property', 'set_property'])
    expect(add).toBeInTheDocument()
  })

  it('closes only the page picker on Escape there, then the list on the next', async () => {
    await holdList('reviewers', 'ref', [SEED_IDS.PAGE_GETTING_STARTED])
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:reviewers`} />)

    await user.click(await editCell('Reviewers', 'Getting Started'))
    const list = screen.getByRole('dialog', { name: 'Reviewers' })
    await user.click(
      within(list).getByRole('button', { name: t('property.addListItem', { key: 'Reviewers' }) }),
    )
    await screen.findByRole('button', { name: 'Projects' })
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Projects' })).not.toBeInTheDocument(),
    )
    expect(list).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(list).not.toBeInTheDocument())
    expect(writes()).toEqual([])
  })

  it('opens a list over the table, and a press between its items leaves it open', async () => {
    await holdList('authors', 'text', ['Ann', 'Bob'])
    const user = userEvent.setup()
    render(<QueryResult expression={`${QUERY} columns:authors`} />)

    await user.click(await editCell('Authors', 'Ann, Bob'))
    const popover = screen.getByRole('dialog', { name: 'Authors' })
    await user.click(popover)
    expect(popover).toBeInTheDocument()
    expect(within(popover).getByText('Bob')).toBeInTheDocument()
  })

  describe('a date with a time', () => {
    const stored = localPartsToDatetime('2099-01-15', '09:30')
    const before = 'Jan 15, 2099 09:30'

    async function openLent(user: ReturnType<typeof userEvent.setup>) {
      await invoke('create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'lent',
        valueType: 'datetime',
        options: null,
      })
      await invoke('set_property', {
        blockId: SEED_IDS.BLOCK_MTG_1,
        key: 'lent',
        value: { ...makePropertyRow({ key: 'lent' }), value_date: stored },
      })
      mockedInvoke.mockClear()
      render(<QueryResult expression={`${QUERY} columns:lent`} />)
      await user.click(await editCell('Lent', before))
      const popover = screen.getByRole('dialog', { name: 'Lent' })
      const date = within(popover).getByRole('button')
      expect(date).toHaveFocus()
      return { popover, date }
    }

    it('is written by a press outside', async () => {
      const user = userEvent.setup()
      const { popover } = await openLent(user)
      fireEvent.change(within(popover).getByLabelText(/time/i), { target: { value: '23:45' } })
      await user.click(within(popover).getByLabelText(/time/i))
      await user.keyboard('{ArrowUp}')
      expect(popover).toBeInTheDocument()
      await user.click(screen.getByRole('columnheader', { name: /Lent/ }))

      expect(await editCell('Lent', before.replace(/\d\d:\d\d/, '23:45'))).toBeInTheDocument()
      expect(writes()).toEqual(['set_property'])
      expect(popover).not.toBeInTheDocument()
    })

    it('stays open from the date to the time, and Enter writes and closes it', async () => {
      const user = userEvent.setup()
      const { popover, date } = await openLent(user)
      // From the keyboard: Enter on the date's button opens its editor, not the cell again.
      await user.keyboard('{Enter}')
      const field = await screen.findByRole('textbox', { name: t('dateChip.inputLabel') })
      await user.type(field, '2099-01-20{Enter}')
      await waitFor(() => expect(date).toHaveFocus())
      await user.tab()
      const day = before.replace('15', '20')
      expect(await editCell('Lent', day)).toBeInTheDocument()
      const time = within(popover).getByLabelText(/time/i)
      expect(time).toHaveFocus()
      fireEvent.change(time, { target: { value: '23:45' } })
      await user.keyboard('{Enter}')

      const cell = await editCell('Lent', day.replace(/\d\d:\d\d/, '23:45'))
      expect(popover).not.toBeInTheDocument()
      expect(cell).toHaveFocus()
      expect(writes()).toEqual(['set_property', 'set_property'])
    })

    it('closes on Enter when the date was written on the way and the time is right', async () => {
      const user = userEvent.setup()
      const { popover, date } = await openLent(user)
      await typeDate(user, date, '2099-01-20')
      await waitFor(() => expect(date).toHaveFocus())
      await user.tab()
      const day = before.replace('15', '20')
      expect(await editCell('Lent', day)).toBeInTheDocument()
      await user.keyboard('{Enter}')

      await waitFor(() => expect(popover).not.toBeInTheDocument())
      expect(await editCell('Lent', day)).toHaveFocus()
      expect(writes()).toEqual(['set_property'])
    })

    it('keeps its value on Escape', async () => {
      const user = userEvent.setup()
      const { popover } = await openLent(user)
      await user.keyboard('{Escape}')

      await waitFor(() => expect(popover).not.toBeInTheDocument())
      expect(await editCell('Lent', before)).toHaveFocus()
      expect(writes()).toEqual([])
    })
  })

  it('shows an error toast and keeps the value when the write is rejected', async () => {
    const answer = mockedInvoke.getMockImplementation()
    if (!answer) throw new Error('answerInvokeFromMock set no implementation')
    mockedInvoke.mockImplementation((cmd, args) =>
      cmd === 'set_property' ? Promise.reject(new Error('disk full')) : answer(cmd, args),
    )
    const user = userEvent.setup()
    render(<QueryResult expression={QUERY} />)

    await user.click(await editCell('Project', 'alpha'))
    await user.selectOptions(screen.getByRole('combobox'), 'gamma')

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('property.saveFailed')))
    expect(await editCell('Project', 'alpha')).toBeInTheDocument()
    expect(toast).not.toHaveBeenCalled()
  })

  it('has no a11y violations with a text cell open, or a select cell', async () => {
    const user = userEvent.setup()
    const { container } = render(<QueryResult expression={QUERY} />)

    await user.click(await editCell('Context', '@office'))
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    await user.keyboard('{Escape}')
    await user.click(await editCell('Project', 'alpha'))
    expect(screen.getByRole('combobox')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('leaves the arrow keys alone while no cell is open', async () => {
    render(<QueryResult expression={QUERY} />)
    const cell = await editCell('Context', '@office')
    cell.focus()

    // `fireEvent` answers whether the event went unprevented.
    expect(fireEvent.keyDown(cell, { key: 'ArrowDown' })).toBe(true)
    expect(fireEvent.keyDown(cell, { key: 'ArrowUp' })).toBe(true)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(cell).toHaveFocus()
  })
})

describe('a query table cell and its definition', () => {
  const columns: TableColumn[] = [
    { key: 'content', label: 'Content' },
    { key: 'prop:estimate', label: 'Estimate', propKey: 'estimate' },
    { key: 'prop:created_at', label: 'Created At', propKey: 'created_at' },
  ]
  const estimate: PropertyDefinition = {
    key: 'estimate',
    value_type: 'number',
    options: null,
    created_at: '2026-01-01T00:00:00.000Z',
    builtin: false,
  }

  function renderTable(): void {
    stubInvoke(mockedInvoke, {
      list_property_defs: () => ({
        items: [estimate],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })
    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Row one', page_id: 'P1' })]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        customProps={new Map([['B1', new Map([['estimate', 'soon']])]])}
        propertyRows={{ B1: [makePropertyRow({ key: 'estimate', value_text: 'soon' })] }}
      />,
    )
  }

  it('shows the drawer’s error for a value the definition refuses, and writes nothing', async () => {
    const user = userEvent.setup()
    renderTable()

    await user.click(await editCell('Estimate', 'soon'))
    await user.keyboard('er{Enter}')

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('property.invalidNumber')))
    expect(writes()).toEqual([])
  })

  it('does not edit a key the app manages', async () => {
    renderTable()
    await editCell('Estimate', 'soon')

    expect(
      screen.queryByRole('button', { name: t('queryResult.cell.set', { column: 'Created At' }) }),
    ).not.toBeInTheDocument()
  })
})
