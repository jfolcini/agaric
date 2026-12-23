/** Tests for DayTaskList: its rows, its one tab stop, its steps, and a drag from it onto a day. */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { PlacedTask } from '@/components/agenda/task-buckets'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import type { RescheduleField } from '@/hooks/useBlockReschedule'
import { t } from '@/lib/i18n'

const mockedInvoke = vi.mocked(invoke)
const TITLES = new Map([['PAGE_1', 'Projects']])

function placed(
  id: string,
  dates: { due?: string; scheduled?: string } = {},
  fields: RescheduleField[] = [],
): PlacedTask {
  return {
    task: makeBlock({
      id,
      content: `Task ${id}`,
      todo_state: 'TODO',
      page_id: 'PAGE_1',
      due_date: dates.due ?? null,
      scheduled_date: dates.scheduled ?? null,
    }),
    fields,
  }
}

/** A drag's data, kept as a browser keeps it. */
function dataTransfer() {
  const data = new Map<string, string>()
  return {
    get types() {
      return [...data.keys()]
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: '',
    dropEffect: '',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      get_block: () => makeBlockRow({ id: 'T', due_date: null, scheduled_date: null }),
      set_property_batch: () => ({ updated: 1, op_refs: [] }),
    }),
  )
})

describe('DayTaskList', () => {
  it('lists each task with its page, leaving out the heading’s own date', async () => {
    const { container } = render(
      <DayTaskList
        label="Tasks for Friday"
        headingDate="2099-01-02"
        titles={TITLES}
        tasks={[placed('A', { due: '2099-01-02', scheduled: '2099-01-01' })]}
      />,
    )
    const row = within(screen.getByRole('list', { name: 'Tasks for Friday' })).getByRole('listitem')
    expect(row).toHaveTextContent('Task A')
    expect(row).toHaveTextContent('Projects')
    expect(row.querySelector('[data-date-kind="due"]')).toBeNull()
    expect(row.querySelector('[data-date-kind="scheduled"]')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('leaves out the page its heading stands for', () => {
    render(
      <DayTaskList label="Friday" headingPageId="PAGE_1" titles={TITLES} tasks={[placed('A')]} />,
    )
    expect(screen.getByTestId('day-task')).not.toHaveTextContent('Projects')
  })

  it('is one tab stop; arrows move in it and Enter opens the task in its page', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    render(
      <DayTaskList
        label="No date"
        titles={TITLES}
        tasks={[placed('A'), placed('B')]}
        onNavigateToPage={onNavigateToPage}
      />,
    )
    const rows = screen.getAllByTestId('day-task')
    expect(rows.map((row) => row.tabIndex)).toEqual([0, -1])
    rows[0]?.focus()
    await user.keyboard('{ArrowDown}')
    expect(rows[1]).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onNavigateToPage).toHaveBeenCalledExactlyOnceWith('PAGE_1', 'Projects', 'B')
  })

  it('opens a clicked task, End reaches the last, and its keys do not scroll the week', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    render(
      <DayTaskList
        label="No date"
        titles={TITLES}
        tasks={[placed('A'), placed('B'), placed('C')]}
        onNavigateToPage={onNavigateToPage}
      />,
    )
    const rows = screen.getAllByTestId('day-task')
    rows[0]?.focus()
    await user.keyboard('{End}')
    expect(rows[2]).toHaveFocus()
    // `fireEvent` returns false for an event whose default was prevented.
    expect(fireEvent.keyDown(rows[2] as HTMLElement, { key: 'ArrowUp' })).toBe(false)
    expect(fireEvent.keyDown(rows[1] as HTMLElement, { key: 'x' })).toBe(true)
    await user.click(screen.getByText('Task A'))
    expect(onNavigateToPage).toHaveBeenCalledExactlyOnceWith('PAGE_1', 'Projects', 'A')
  })

  it('names a page with no title, and a task with no text', () => {
    const { task, fields } = placed('A')
    render(
      <DayTaskList
        label="No date"
        titles={new Map()}
        tasks={[{ task: { ...task, content: '' }, fields }]}
      />,
    )
    expect(screen.getByTestId('day-task')).toHaveTextContent(t('duePanel.emptyContent'))
    expect(screen.getByTestId('day-task')).toHaveTextContent(t('duePanel.untitled'))
  })

  it('draws 50 tasks, then 50 more on demand', async () => {
    const user = userEvent.setup()
    const tasks = Array.from({ length: 100 }, (_, i) => placed(`T${i}`))
    const { rerender } = render(
      <DayTaskList label="No date" titles={TITLES} tasks={[...tasks, placed('LAST')]} />,
    )
    expect(screen.getAllByTestId('day-task')).toHaveLength(50)
    await user.click(screen.getByRole('button', { name: /load more/i }))
    expect(screen.getAllByTestId('day-task')).toHaveLength(100)
    rerender(<DayTaskList label="No date" titles={TITLES} tasks={tasks} />)
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument()
  })

  it('a tap that closes a date’s sheet on a phone does not open the task', async () => {
    const width = window.innerWidth
    window.innerWidth = 500
    onTestFinished(() => {
      window.innerWidth = width
    })
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    render(
      <DayTaskList
        label="Friday"
        titles={TITLES}
        tasks={[placed('A', { due: '2099-01-05' }, ['scheduled_date'])]}
        onNavigateToPage={onNavigateToPage}
      />,
    )
    await user.click(screen.getByRole('button', { name: /Due Monday/ }))
    await screen.findByRole('dialog', { name: t('dateChip.editDate') })
    fireEvent.click(document.querySelector('[data-slot="sheet-overlay"]') as Element)
    expect(onNavigateToPage).not.toHaveBeenCalled()
  })

  const DATES = { due: '2099-01-05', scheduled: '2099-01-02' }
  it.each([
    ['its scheduled day', DATES, ['scheduled_date'], ['scheduled_date']],
    ['its due day', DATES, ['due_date'], ['due_date']],
    [
      'a list both dates put it in',
      DATES,
      ['due_date', 'scheduled_date'],
      ['due_date', 'scheduled_date'],
    ],
    ['the undated', {}, [], ['due_date']],
  ] as const)(
    'dragged from %s to a day, moves the dates that put it there',
    async (_name, dates, fields, moved) => {
      render(
        <>
          <DayTaskList label="From" titles={TITLES} tasks={[placed('T', dates, [...fields])]} />
          <RescheduleDropZone dateStr="2099-01-03">Saturday</RescheduleDropZone>
        </>,
      )
      const drag = { dataTransfer: dataTransfer() }
      fireEvent.dragStart(screen.getByTestId('day-task'), drag)
      fireEvent.drop(screen.getByTestId('reschedule-drop-zone-2099-01-03'), drag)
      const setters = () =>
        mockedInvoke.mock.calls.filter(([command]) => command.startsWith('set_'))
      await waitFor(() =>
        expect(setters()).toEqual(
          moved.map((key) => ['set_property_batch', { blockIds: ['T'], key, value: '2099-01-03' }]),
        ),
      )
    },
  )
})
