/**
 * Tests for WeeklyView component.
 *
 * Validates:
 *  1. Renders 7 DaySection components (Mon-Sun)
 *  2. Today's entry gets headingLevel="h2", others get "h3"
 *  3. All entries have compact and mode="weekly" props
 *  4. Passes agendaCountsBySource, backlinkCounts from useBatchCounts
 *  5. Forwards onNavigateToPage and onAddBlock callbacks
 *  6. Separators between day sections
 *  7. Has no a11y violations
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { useRescheduleDragSourceEnabled } from '@/hooks/useRescheduleDragSource'
import type { DayEntry } from '@/lib/date-utils'
import { useJournalStore } from '@/stores/journal'

// ── Mock useBatchCounts ─────────────────────────────────────────────
const mockBatchCounts = vi.hoisted(() => ({
  agendaCounts: {} as Record<string, number>,
  agendaCountsBySource: {} as Record<string, Record<string, number>>,
  backlinkCounts: {} as Record<string, number>,
}))

vi.mock('@/hooks/useBatchCounts', () => ({
  useBatchCounts: () => mockBatchCounts,
}))

// ── Mock useOpenTasks ───────────────────────────────────────────────
const openTasks = vi.hoisted(() => ({ tasks: [] as unknown[] }))
vi.mock('@/hooks/useOpenTasks', () => ({
  useOpenTasks: (enabled: boolean) => ({
    tasks: enabled ? openTasks.tasks : [],
    titles: new Map([['OTHER', 'Projects']]),
    loading: false,
    failed: false,
  }),
}))

// ── Mock DaySection ─────────────────────────────────────────────────
// Also surfaces `useRescheduleDragSourceEnabled()` as a data
// attribute. In production this is read several layers deeper (inside
// BlockTree → SortableBlock, which WeeklyView never renders directly — it
// mounts DaySection, which mounts BlockTree). Reading the SAME context here,
// from a component standing in for that whole subtree, verifies WeeklyView
// actually wraps its per-day content in `RescheduleDragSourceProvider` (see
// SortableBlock.reschedule-drag.test.tsx for the row-level drag-payload
// behavior once that context is enabled).
vi.mock('@/components/journal/DaySection', () => ({
  DaySection: (props: Record<string, unknown>) => {
    const entry = props['entry'] as DayEntry
    return (
      <section
        data-testid={`day-section-${entry.dateStr}`}
        data-heading-level={props['headingLevel'] as string}
        data-compact={String(!!props['compact'])}
        data-mode={props['mode'] as string}
        data-has-navigate={String(!!props['onNavigateToPage'])}
        data-lazy-mount={String(!!props['lazyMount'])}
        data-reschedule-drag-enabled={String(useRescheduleDragSourceEnabled())}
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

// ── Mock RescheduleDropZone ─────────────────────────────────────────
vi.mock('@/components/journal/RescheduleDropZone', () => ({
  RescheduleDropZone: ({ dateStr, children }: { dateStr: string; children: React.ReactNode }) => (
    <div data-testid={`reschedule-drop-zone-${dateStr}`}>{children}</div>
  ),
}))

vi.mocked(invoke)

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
  openTasks.tasks = []
  mockBatchCounts.agendaCounts = {}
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

  it('gives today headingLevel="h2" and other days "h3"', () => {
    // Set currentDate to today so the "today" check in the component matches
    const today = new Date()
    useJournalStore.setState({ currentDate: today })

    const todayStr = format(today, 'yyyy-MM-dd')

    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    const sections = screen.getAllByTestId(/^day-section-/)

    for (const section of sections) {
      const dateStr = section.getAttribute('data-testid')?.replace('day-section-', '')
      if (dateStr === todayStr) {
        expect(section).toHaveAttribute('data-heading-level', 'h2')
      } else {
        expect(section).toHaveAttribute('data-heading-level', 'h3')
      }
    }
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

  it('wraps each DaySection in a RescheduleDropZone with the correct dateStr', () => {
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

  // The shipped app had no way to REACH the reschedule-by-drag
  // handler: RescheduleDropZone (above) has accepted the
  // `application/x-block-reschedule` payload since #2708, but nothing set
  // it from a row a real user could co-render it with. WeeklyView now wraps
  // its per-day content in `RescheduleDragSourceProvider` so every day's
  // block rows (rendered several layers below, via DaySection → BlockTree →
  // SortableBlock) become native drag sources. See
  // SortableBlock.reschedule-drag.test.tsx for the row-level drag-payload
  // assertion once that context is enabled.
  it('opts every day into being a reschedule drag source (RescheduleDragSourceProvider)', () => {
    render(<WeeklyView makeDayEntry={makeDayEntry} onAddBlock={vi.fn()} />)

    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections).toHaveLength(7)
    for (const section of sections) {
      expect(section).toHaveAttribute('data-reschedule-drag-enabled', 'true')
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
    const list = screen.getByRole('list', { name: 'Tasks for Thu, Jan 16, 2025' })
    expect(screen.getByTestId('day-section-2025-01-16')).toContainElement(list)
    expect(rowsIn(list)).toHaveLength(2)
    // The other six days have none.
    expect(screen.getAllByRole('list')).toHaveLength(1)
    expect(screen.getByText('From elsewhere')).toBeInTheDocument()
    expect(screen.getByText('In Tuesday’s notes')).toBeInTheDocument()
    expect(screen.queryByText('In its own notes')).not.toBeInTheDocument()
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
    expect(within(overdue).getByRole('button')).toHaveTextContent('Overdue 1')
    expect(within(overdue).getByRole('button')).toHaveClass('text-alert-error-foreground')
    expect(within(noDate).getByRole('button')).toHaveAttribute('aria-expanded', 'false')
    expect(within(noDate).getByRole('button')).toHaveTextContent('No date 2')
    expect(screen.queryAllByTestId('day-task')).toHaveLength(0)

    await user.click(within(noDate).getByRole('button'))
    expect(within(noDate).getByRole('button', { name: /^No date/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(rowsIn(noDate)).toHaveLength(2)
    await user.click(within(overdue).getByRole('button'))
    expect(rowsIn(overdue)).toHaveLength(1)
    expect(overdue.querySelector('[data-date-kind="due"]')).toHaveTextContent('13d ago')
    // A source to drag from, not a day to drop on.
    expect(overdue.closest('[data-testid^="reschedule-drop-zone"]')).toBeNull()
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

  it('leaves out an empty Overdue and No date', () => {
    openTasks.tasks = [task('This week', '2025-01-16')]
    renderWeek()
    expect(screen.queryByRole('region', { name: 'Overdue' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'No date' })).not.toBeInTheDocument()
  })
})
