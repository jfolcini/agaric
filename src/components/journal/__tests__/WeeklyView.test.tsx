/**
 * Tests for WeeklyView component.
 *
 * Validates:
 *  1. Renders 7 DaySection components (Mon-Sun)
 *  2. All entries have compact and mode="weekly" props
 *  3. Passes agendaCountsBySource, backlinkCounts from useBatchCounts
 *  4. Forwards onNavigateToPage and onAddBlock callbacks
 *  5. Separators between day sections
 *  6. Has no a11y violations
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { de } from 'date-fns/locale/de'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow, makeProjectedEntry } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { QueryByPropertyRequest } from '@/lib/bindings'
import type { DayEntry } from '@/lib/date-utils'
import { i18n } from '@/lib/i18n'
import { __unregisterDateLocaleForTests, registerDateLocale } from '@/lib/i18n/locales'
import { useJournalStore } from '@/stores/journal'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// ── Mock useBatchCounts ─────────────────────────────────────────────
const mockBatchCounts = vi.hoisted(() => ({
  agendaCountsBySource: {} as Record<string, Record<string, number>>,
  backlinkCounts: {} as Record<string, number>,
}))

vi.mock('@/hooks/useBatchCounts', () => ({
  useBatchCounts: () => mockBatchCounts,
}))

// ── Mock useOpenTasks ───────────────────────────────────────────────
const openTasks = vi.hoisted(() => ({ tasks: [] as unknown[], loading: false, failed: false }))
vi.mock('@/hooks/useOpenTasks', () => ({
  useOpenTasks: (enabled: boolean) => ({
    tasks: enabled ? openTasks.tasks : [],
    titles: new Map([['OTHER', 'Projects']]),
    loading: openTasks.loading,
    failed: openTasks.failed,
  }),
}))

const mockedMoveLateTasks = vi.hoisted(() =>
  vi.fn<typeof import('@/hooks/block-value-write').moveLateTasks>(async () => true),
)
vi.mock('@/hooks/block-value-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/block-value-write')>()),
  moveLateTasks: mockedMoveLateTasks,
}))
const movedTasks = () => mockedMoveLateTasks.mock.calls.map(([tasks]) => tasks.map((row) => row.id))

// ── Repeating tasks to come ─────────────────────────────────────────
let projected: ReturnType<typeof makeProjectedEntry>[] = []
const listProjectedAgenda = () => ({
  items: projected,
  next_cursor: null,
  has_more: false,
  total_count: null,
})

// ── Mock DaySection ─────────────────────────────────────────────────
// Also surfaces `useRescheduleDragSourceEnabled()`, which in production is read
// deeper in it, by the notes (`useBlockDnD`).
vi.mock('@/components/journal/DaySection', () => ({
  DaySection: (props: Record<string, unknown>) => {
    const entry = props['entry'] as DayEntry
    return (
      <section
        data-testid={`day-section-${entry.dateStr}`}
        data-compact={String(!!props['compact'])}
        data-mode={props['mode'] as string}
        data-has-navigate={String(!!props['onNavigateToPage'])}
        data-lazy-mount={String(!!props['lazyMount'])}
        aria-label={`Journal for ${entry.displayDate}`}
      >
        <span>{entry.displayDate}</span>
        {props['otherTasks'] as React.ReactNode}
        <button
          type="button"
          data-testid={`add-block-${entry.dateStr}`}
          onClick={() => (props['onAddBlock'] as (dateStr: string) => void)(entry.dateStr)}
        >
          Add block
        </button>
        {!!props['onNavigateToPage'] && (
          <button
            type="button"
            data-testid={`navigate-${entry.dateStr}`}
            onClick={() =>
              (props['onNavigateToPage'] as (pageId: string, title?: string) => void)(
                `page-${entry.dateStr}`,
                entry.dateStr,
              )
            }
          >
            Navigate
          </button>
        )}
      </section>
    )
  },
}))

const mockedInvoke = vi.mocked(invoke)

import { WeeklyView } from '@/components/journal/WeeklyView'

/** Fixed Wednesday for deterministic tests. */
const FIXED_DATE = new Date(2025, 0, 15) // Wed, Jan 15, 2025

function makeDayEntry(d: Date): DayEntry {
  const dateStr = format(d, 'yyyy-MM-dd')
  return {
    date: d,
    dateStr,
    displayDate: d.toLocaleDateString('en-US', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
    pageId: `page-${dateStr}`,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(openTasks, { tasks: [], loading: false, failed: false })
  projected = []
  mockBatchCounts.agendaCountsBySource = {}
  mockBatchCounts.backlinkCounts = {}
  useJournalStore.setState({ currentDate: FIXED_DATE })
})

describe('WeeklyView', () => {
  it('renders 7 DaySection components (Mon-Sun)', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    // Week of Jan 15, 2025 (Wed): Mon Jan 13 - Sun Jan 19
    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections).toHaveLength(7)

    expect(screen.getByTestId('day-section-2025-01-13')).toBeInTheDocument() // Mon
    expect(screen.getByTestId('day-section-2025-01-14')).toBeInTheDocument() // Tue
    expect(screen.getByTestId('day-section-2025-01-15')).toBeInTheDocument() // Wed
    expect(screen.getByTestId('day-section-2025-01-16')).toBeInTheDocument() // Thu
    expect(screen.getByTestId('day-section-2025-01-17')).toBeInTheDocument() // Fri
    expect(screen.getByTestId('day-section-2025-01-18')).toBeInTheDocument() // Sat
    expect(screen.getByTestId('day-section-2025-01-19')).toBeInTheDocument() // Sun
  })

  it.each([
    ['a week within one year', FIXED_DATE, 'Mon, Jan 13', 'Sun, Jan 19'],
    ['a week across New Year', new Date(2025, 0, 1), 'Mon, Dec 30, 2024', 'Sun, Jan 5, 2025'],
  ])('names the year of a day only where it says something: %s', (_, currentDate, first, last) => {
    useJournalStore.setState({ currentDate })
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    const names = screen
      .getAllByTestId(/^day-section-/)
      .map((day) => day.getAttribute('aria-label'))
    expect([names[0], names.at(-1)]).toEqual([`Journal for ${first}`, `Journal for ${last}`])
  })

  it('passes compact and mode="weekly" to all DaySections', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    const sections = screen.getAllByTestId(/^day-section-/)
    for (const section of sections) {
      expect(section).toHaveAttribute('data-compact', 'true')
      expect(section).toHaveAttribute('data-mode', 'weekly')
    }
  })

  // perf-review Tier 2 item 7: opt every day into lazy-mount so the 4-5
  // off-screen BlockTrees don't all mount on Week-view entry.
  it('opts every DaySection into lazyMount', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections).toHaveLength(7)
    for (const section of sections) {
      expect(section).toHaveAttribute('data-lazy-mount', 'true')
    }
  })

  it('forwards onAddBlock callback with the correct dateStr', async () => {
    const user = userEvent.setup()
    const onAddBlock = vi.fn()

    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={onAddBlock} />)

    await user.click(screen.getByTestId('add-block-2025-01-15'))
    expect(onAddBlock).toHaveBeenCalledWith('2025-01-15')
  })

  it('forwards onNavigateToPage callback', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()

    render(
      <WeeklyView
        makeDayEntry={makeDayEntry}
        onNavigateToPage={onNavigateToPage}
        onAddBlock={vi.fn()}
      />,
    )

    await user.click(screen.getByTestId('navigate-2025-01-13'))
    expect(onNavigateToPage).toHaveBeenCalledWith('page-2025-01-13', '2025-01-13')
  })

  it('renders without onNavigateToPage (optional prop)', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    expect(screen.queryByTestId(/^navigate-/)).not.toBeInTheDocument()
    const sections = screen.getAllByTestId(/^day-section-/)
    for (const section of sections) {
      expect(section).toHaveAttribute('data-has-navigate', 'false')
    }
  })

  it('separates day sections by spacing, not by divider rules', () => {
    const { container } = render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    expect(container.querySelectorAll('.border-t')).toHaveLength(0)
    const zones = screen.getAllByTestId(/^reschedule-drop-zone-/)
    expect(zones).toHaveLength(7)
    expect(zones[0]?.parentElement).toHaveClass('space-y-6')
  })

  it('re-renders when journal store currentDate changes', () => {
    const { rerender } = render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    // Initially: week of Jan 13-19
    expect(screen.getByTestId('day-section-2025-01-13')).toBeInTheDocument()

    // Change to next week
    useJournalStore.setState({ currentDate: new Date(2025, 0, 22) })
    rerender(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    expect(screen.getByTestId('day-section-2025-01-20')).toBeInTheDocument()
    expect(screen.queryByTestId('day-section-2025-01-13')).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <WeeklyView makeDayEntry={makeDayEntry} onNavigateToPage={vi.fn()} onAddBlock={vi.fn()} />,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('makes each day a place to drop a task on', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    // Week of Jan 15, 2025 (Wed): Mon Jan 13 - Sun Jan 19
    for (const dateStr of [
      '2025-01-13',
      '2025-01-14',
      '2025-01-15',
      '2025-01-16',
      '2025-01-17',
      '2025-01-18',
      '2025-01-19',
    ]) {
      const dropZone = screen.getByTestId(`reschedule-drop-zone-${dateStr}`)
      expect(dropZone).toBeInTheDocument()

      // DaySection should be inside the drop zone
      const daySection = screen.getByTestId(`day-section-${dateStr}`)
      expect(dropZone).toContainElement(daySection)
    }
  })
})

describe('WeeklyView — the week’s open tasks (#7591)', () => {
  // The week is Jan 13 to 19, 2025, and today its Wednesday.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIXED_DATE })
    return () => vi.useRealTimers()
  })

  const task = (content: string, due: string | null, page: string | null = 'OTHER') =>
    makeBlock({
      id: content.toUpperCase().replaceAll(/\W/g, '_'),
      content,
      todo_state: 'TODO',
      due_date: due,
      scheduled_date: null,
      page_id: page,
    })
  const renderWeek = () =>
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={async () => true} />)
  const rowsIn = (el: HTMLElement) => within(el).queryAllByTestId('day-task')

  it('lists a task under its day, but not one written in that day’s notes', () => {
    openTasks.tasks = [
      task('From elsewhere', '2025-01-16'),
      task('In its own notes', '2025-01-16', 'page-2025-01-16'),
      task('In Tuesday’s notes', '2025-01-16', 'page-2025-01-14'),
    ]
    renderWeek()
    const list = screen.getByRole('list', { name: 'Tasks for Thu, Jan 16' })
    expect(screen.getByTestId('day-section-2025-01-16')).toContainElement(list)
    expect(rowsIn(list)).toHaveLength(2)
    // The other six days have none.
    expect(screen.getAllByRole('list')).toHaveLength(1)
    expect(screen.getByText('From elsewhere')).toBeInTheDocument()
    expect(screen.getByText('In Tuesday’s notes')).toBeInTheDocument()
    expect(screen.queryByText('In its own notes')).not.toBeInTheDocument()
  })

  it('lists a repeating task on the days it comes back on, with no checkbox and no drag (#8023)', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ list_projected_agenda: listProjectedAgenda }),
    )
    useSpaceStore.setState({ currentSpaceId: 'SPACE_REPEAT' })
    const bins = task('Put the bins out', '2025-01-15')
    openTasks.tasks = [bins, task('Call Ana', '2025-01-17')]
    projected = ['2025-01-17', '2025-01-19'].map((projected_date) =>
      makeProjectedEntry({ block: bins, projected_date, source: 'due_date' }),
    )
    const onNavigateToPage = vi.fn()
    const { container } = render(
      <WeeklyView
        makeDayEntry={makeDayEntry}
        onAddBlock={async () => true}
        onNavigateToPage={onNavigateToPage}
      />,
    )
    const user = userEvent.setup()
    const friday = screen.getByTestId('day-section-2025-01-17')
    const repeat = await within(friday).findByTestId('projected-entry')
    expect(repeat).toHaveTextContent(/^Put the bins outProjected$/)
    expect(repeat).toHaveClass('border-dashed', 'text-muted-foreground')
    expect(within(repeat).queryByRole('button')).not.toBeInTheDocument()
    // On Sunday it is the only thing there; on Wednesday it is the task itself.
    expect(within(screen.getByTestId('day-section-2025-01-19')).getAllByRole('list')).toHaveLength(
      1,
    )
    expect(screen.getAllByTestId('projected-entry')).toHaveLength(2)
    expect(await axe(container)).toHaveNoViolations()

    // The arrow keys go from the task on to the repeat, and Enter opens it once.
    act(() => rowsIn(friday)[0]?.focus())
    await user.keyboard('{ArrowDown}')
    expect(repeat).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onNavigateToPage).toHaveBeenCalledExactlyOnceWith('OTHER', 'Projects', bins.id)
  })

  it('says a date only on a day gone by, where it is late', () => {
    openTasks.tasks = [
      task('Late', '2025-01-14'),
      task('Now', '2025-01-15'),
      task('Coming', '2025-01-16'),
    ]
    renderWeek()
    const chips = ['2025-01-14', '2025-01-15', '2025-01-16'].map(
      (day) =>
        screen.getByTestId(`day-section-${day}`).querySelector('[data-date-kind]')?.textContent,
    )
    expect(chips).toEqual(['Yesterday', undefined, undefined])
  })

  it('folds what is overdue and what has no date under the week, with their counts', async () => {
    const user = userEvent.setup()
    openTasks.tasks = [
      task('Old', '2025-01-02'),
      task('Undated one', null),
      task('Undated two', null),
      task('Undated in the notes', null, 'page-2025-01-14'),
      task('Old in the notes', '2025-01-02', 'page-2025-01-14'),
    ]
    const { container } = renderWeek()
    const overdue = screen.getByRole('region', { name: 'Overdue' })
    const noDate = screen.getByRole('region', { name: 'No date' })
    const overdueHead = within(overdue).getByRole('button', { name: /^Overdue/ })
    expect(overdueHead).toHaveTextContent('Overdue 1')
    expect(overdueHead).toHaveClass('text-alert-error-foreground')
    await user.click(within(overdue).getByRole('button', { name: 'Move to today' }))
    expect(movedTasks()).toEqual([['OLD']])
    expect(within(noDate).getByRole('button')).toHaveAttribute('aria-expanded', 'false')
    expect(within(noDate).getByRole('button')).toHaveTextContent('No date 2')
    expect(screen.queryAllByTestId('day-task')).toHaveLength(0)

    await user.click(within(noDate).getByRole('button'))
    expect(within(noDate).getByRole('button', { name: /^No date/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(rowsIn(noDate)).toHaveLength(2)
    await user.click(overdueHead)
    expect(rowsIn(overdue)).toHaveLength(1)
    expect(overdue.querySelector('[data-date-kind="due"]')).toHaveTextContent('13d ago')
    // A source to drag from, not a day to drop on.
    expect(overdue.closest('[data-drop-date]')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('follows the tasks as they change', () => {
    openTasks.tasks = [task('First', '2025-01-16')]
    const { rerender } = renderWeek()
    openTasks.tasks = [task('Second', '2025-01-16')]
    rerender(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={async () => true} />)
    expect(screen.getAllByTestId('day-task')).toHaveLength(1)
    expect(screen.getByText('Second')).toBeInTheDocument()
  })

  it('lists a task of no page on a day with no note', () => {
    openTasks.tasks = [task('Loose', '2025-01-16', null), task('Loose, undated', null, null)]
    render(
      <WeeklyView
        makeDayEntry={(d) => ({ ...makeDayEntry(d), pageId: null })}
        onAddBlock={async () => true}
      />,
    )
    expect(rowsIn(screen.getByTestId('day-section-2025-01-16'))).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'No date' })).toBeInTheDocument()
  })

  it('leaves out an empty Overdue, and No date where there is no task to go there', () => {
    openTasks.tasks = [task('This week', '2025-01-16')]
    const { unmount } = renderWeek()
    expect(screen.queryByRole('region', { name: 'Overdue' })).not.toBeInTheDocument()
    const noDate = screen.getByRole('region', { name: 'No date' })
    expect(noDate).toHaveTextContent('No date 0')
    expect(noDate.closest('[data-drop-date]')).toHaveAttribute('data-drop-date', 'none')
    unmount()
    openTasks.tasks = []
    renderWeek()
    expect(screen.queryByRole('region', { name: 'No date' })).not.toBeInTheDocument()
  })
})

describe('WeeklyView — seven columns (#7591)', () => {
  // The week is Jan 13 to 19, 2025, and today its Wednesday.
  const LINKED = '01HZ00000000000000000LINKD'
  const DAY_HEAD = /^\w{3}, Jan \d+, 2025$/
  let firstBlocks: Record<string, ReturnType<typeof makeBlockRow>> = {}
  /** What was finished, by day. */
  let done: Record<string, ReturnType<typeof makeBlockRow>[]> = {}
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIXED_DATE })
    firstBlocks = {}
    done = {}
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        first_child_for_blocks: () => firstBlocks,
        query_by_property: (args) => {
          const { key, valueDate } = args['request'] as QueryByPropertyRequest
          return {
            items: (key === 'completed_at' && done[valueDate ?? '']) || [],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }
        },
        list_projected_agenda: listProjectedAgenda,
        batch_resolve: () => [{ id: LINKED, title: 'Ana', block_type: 'page', deleted: false }],
      }),
    )
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    useJournalStore.setState({ mode: 'weekly' })
    return () => vi.useRealTimers()
  })

  const task = (id: string, due: string | null, page = 'OTHER') =>
    makeBlock({
      id,
      content: `Task ${id}`,
      todo_state: 'TODO',
      due_date: due,
      scheduled_date: null,
      page_id: page,
    })
  const renderColumns = (onAddBlock: (day: string) => Promise<boolean> = async () => true) =>
    render(<WeeklyView columns makeDayEntry={makeDayEntry} onAddBlock={onAddBlock} />)
  const column = (day: string) => screen.getByTestId(`reschedule-drop-zone-2025-01-${day}`)
  const textsIn = (el: HTMLElement) =>
    within(el)
      .queryAllByTestId('day-task')
      .map((row) => row.textContent)
  const openedDay = () => {
    const { mode, currentDate } = useJournalStore.getState()
    return [mode, format(currentDate, 'yyyy-MM-dd')]
  }

  it('has a column a day, with its weekday and number, and mounts no notes', async () => {
    const { container } = renderColumns()
    expect(screen.queryAllByTestId(/^day-section-/)).toHaveLength(0)
    const heads = screen.getAllByRole('button', { name: DAY_HEAD })
    expect(heads.map((head) => head.textContent)).toEqual([
      'Mon13',
      'Tue14',
      'Wed15',
      'Thu16',
      'Fri17',
      'Sat18',
      'Sun19',
    ])
    // Today alone has the disc and the tint.
    expect(heads.map((head) => head.querySelector('.bg-foreground')?.textContent)).toEqual([
      undefined,
      undefined,
      '15',
      ...Array.from({ length: 4 }),
    ])
    expect(heads[3]).toHaveAccessibleName('Thu, Jan 16, 2025')
    expect(column('15')).toHaveClass('bg-accent/30')
    expect(column('16')).not.toHaveClass('bg-accent/30')
    // The side says that it is empty, and keeps its place.
    expect(screen.getByTestId('week-side')).toHaveTextContent('No tasks here.')
    expect(screen.queryByRole('region', { name: 'No date' })).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it.each(['loading', 'failed'] as const)('does not say that there are none while %s', (state) => {
    openTasks[state] = true
    renderColumns()
    expect(screen.getByTestId('week-side')).not.toHaveTextContent('No tasks here.')
  })

  it('has what was finished on a day folded at its foot, and asks for no day to come', async () => {
    const user = userEvent.setup()
    const row = (id: string, page_id: string) =>
      makeBlockRow({ id, content: `Did ${id}`, todo_state: 'DONE', page_id })
    done = {
      '2025-01-14': [row('A', LINKED), row('B', 'page-2025-01-14')],
      '2025-01-17': [row('C', LINKED)],
    }
    const { container } = renderColumns()
    const fold = await within(column('14')).findByRole('button', { name: 'Completed 2' })
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(textsIn(column('14'))).toEqual([])
    await user.click(fold)
    // The day's own page is not named.
    expect(textsIn(column('14'))).toEqual(['Did AAna', 'Did B'])
    for (const day of ['13', '15', '17']) {
      expect(
        within(column(day)).queryByRole('button', { name: /^Completed/ }),
      ).not.toBeInTheDocument()
    }
    expect(await axe(container)).toHaveNoViolations()
  })

  it('opens the day from its head', async () => {
    const user = userEvent.setup()
    renderColumns()
    await user.click(within(column('17')).getByRole('button', { name: DAY_HEAD }))
    expect(openedDay()).toEqual(['daily', '2025-01-17'])
  })

  it('goes between the heads with the arrow keys, one tab stop for the seven, and down into a day', async () => {
    const user = userEvent.setup()
    openTasks.tasks = [
      makeBlock({ id: 'T', content: 'Call', todo_state: 'TODO', due_date: '2025-01-16' }),
    ]
    renderColumns()
    const heads = screen.getAllByRole('button', { name: DAY_HEAD })
    const stops = () => heads.flatMap((head) => (head.tabIndex === 0 ? head.textContent : []))
    // Today's, until one is used.
    expect(stops()).toEqual(['Wed15'])
    act(() => heads[2]?.focus())
    await user.keyboard('{ArrowRight}')
    expect(heads[3]).toHaveFocus()
    expect(stops()).toEqual(['Thu16'])
    await user.keyboard('{End}{ArrowRight}')
    expect(heads[6]).toHaveFocus()
    await user.keyboard('{Home}{ArrowLeft}')
    expect(heads[0]).toHaveFocus()
    // A day with no list has nothing below.
    await user.keyboard('{ArrowDown}')
    expect(heads[0]).toHaveFocus()
    act(() => heads[3]?.focus())
    await user.keyboard('{ArrowDown}')
    expect(within(column('16')).getByTestId('day-task')).toHaveFocus()
  })

  it('says which day is today', () => {
    renderColumns()
    const current = screen
      .getAllByRole('button', { name: DAY_HEAD })
      .filter((head) => head.getAttribute('aria-current') === 'date')
    expect(current.map((head) => head.closest('section')?.id)).toEqual(['journal-2025-01-15'])
  })

  it('lists the day’s own tasks and others’, naming only the others’ page', () => {
    openTasks.tasks = [
      task('OTHERS', '2025-01-16'),
      task('OWN', '2025-01-16', 'page-2025-01-16'),
      task('LATE', '2025-01-14'),
      task('NOW', '2025-01-15'),
    ]
    renderColumns()
    expect(textsIn(column('15'))).toEqual(['Task NOWProjects'])
    expect(textsIn(column('16'))).toEqual(['Task OTHERSProjects', 'Task OWN'])
    expect(textsIn(column('14'))).toEqual(['Task LATEYesterdayProjects'])
    expect(
      within(column('16')).getByRole('list', { name: 'Tasks for Thu, Jan 16, 2025' }),
    ).toBeInTheDocument()
  })

  it('has a repeating task in the column of each day it comes back on (#8023)', async () => {
    const bins = task('BINS', '2025-01-15')
    openTasks.tasks = [bins, task('ANA', '2025-01-17')]
    projected = ['2025-01-17', '2025-01-19'].map((projected_date) =>
      makeProjectedEntry({ block: bins, projected_date, source: 'due_date' }),
    )
    renderColumns()
    const sunday = await within(column('19')).findByTestId('projected-entry')
    expect(sunday).toHaveTextContent('Task BINS')
    expect(textsIn(column('17'))).toHaveLength(1)
    expect(within(column('17')).getByTestId('projected-entry')).toHaveTextContent('Task BINS')
    expect(screen.getAllByTestId('projected-entry')).toHaveLength(2)
  })

  it('has what is overdue and undated at the side, those of the week’s notes too', async () => {
    openTasks.tasks = [
      task('OLD', '2025-01-02', 'page-2025-01-14'),
      task('OLDER', '2025-01-01'),
      task('UNDATED', null, 'page-2025-01-14'),
      task('LOOSE', null),
    ]
    const { container } = renderColumns()
    const overdue = screen.getByRole('region', { name: 'Overdue' })
    const noDate = screen.getByRole('region', { name: 'No date' })
    expect(within(overdue).getByRole('heading')).toHaveTextContent('Overdue 2')
    expect(
      within(overdue).getByRole('heading').closest('.text-alert-error-foreground'),
    ).toBeInTheDocument()
    expect(textsIn(overdue)[1]).toContain('13d ago')
    expect(within(noDate).getByRole('heading')).toHaveTextContent('No date 2')
    expect(textsIn(noDate)).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Move to today' }))
    expect(movedTasks()).toEqual([['OLDER', 'OLD']])
    expect(screen.getByTestId('week-side')).not.toHaveTextContent('No tasks here.')
    // A source to drag from, not a day to drop on.
    expect(overdue.closest('[data-drop-date]')).toBeNull()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows the first words of a day’s notes, which open it', async () => {
    const user = userEvent.setup()
    firstBlocks = {
      'page-2025-01-14': makeBlockRow({ id: 'NOTE', content: '# **Called** Ana\nthen left' }),
    }
    renderColumns()
    const words = await within(column('14')).findByRole('button', { name: 'Called Ana' })
    // The head opens the day too, and is the one tab stop for it.
    expect(words).toHaveAttribute('tabindex', '-1')
    await user.click(words)
    expect(openedDay()).toEqual(['daily', '2025-01-14'])
  })

  it('names what the first words link to, renamed too, beside other tasks', async () => {
    openTasks.tasks = [task('OTHERS', '2025-01-14')]
    firstBlocks = {
      'page-2025-01-14': makeBlockRow({ id: 'NOTE', content: `Met [[${LINKED}]]` }),
    }
    useResolveStore.setState({ cache: new Map(), version: 0 })
    renderColumns()
    await within(column('14')).findByText('Met Ana')
    act(() => useResolveStore.getState().set(LINKED, 'Anna', false))
    expect(within(column('14')).getByText('Met Anna')).toBeInTheDocument()
  })

  it('writes the weekdays in the language of the app', async () => {
    registerDateLocale('qaa', de)
    try {
      await act(() => i18n.changeLanguage('qaa'))
      renderColumns()
      expect(within(column('15')).getByRole('heading')).toHaveTextContent('Mi.15')
    } finally {
      await act(() => i18n.changeLanguage('en'))
      __unregisterDateLocaleForTests('qaa')
    }
  })

  it('leaves out first words that a listed task says, or that there are none of', async () => {
    openTasks.tasks = [task('FIRST', '2025-01-16', 'page-2025-01-16')]
    firstBlocks = {
      'page-2025-01-14': makeBlockRow({ id: 'NOTE', content: 'Words' }),
      'page-2025-01-16': makeBlockRow({ id: 'FIRST', content: 'Task FIRST' }),
      'page-2025-01-17': makeBlockRow({ id: 'PICTURE', content: '![](attachment:X)' }),
      'page-2025-01-18': makeBlockRow({ id: 'EMPTY', content: '' }),
    }
    renderColumns()
    await screen.findByText('Words')
    expect(screen.getAllByText('Task FIRST')).toHaveLength(1)
    // A head and a "+".
    expect(within(column('17')).getAllByRole('button')).toHaveLength(2)
    expect(within(column('18')).getAllByRole('button')).toHaveLength(2)
  })

  it.each([
    ['opens the day with it', true, ['daily', '2025-01-18']],
    ['stays when it adds none', false, ['weekly', '2025-01-15']],
  ])('"+" adds a block and %s', async (_name, added, opened) => {
    const user = userEvent.setup()
    const onAddBlock = vi.fn(async () => added)
    renderColumns(onAddBlock)
    await user.click(within(column('18')).getByRole('button', { name: 'Add block' }))
    expect(onAddBlock).toHaveBeenCalledExactlyOnceWith('2025-01-18')
    await waitFor(() => expect(openedDay()).toEqual(opened))
  })
})
