/**
 * Tests for MonthlyView component (calendar grid layout).
 *
 * Validates:
 *  1. Grid has 7 column headers (Mon-Sun for weekStartsOn=1)
 *  2. Grid has correct number of cells (days in month + padding)
 *  3. Today cell gets isToday={true}
 *  4. Adjacent month cells get isCurrentMonth={false}
 *  5. Month cells get isCurrentMonth={true}
 *  6. Correct counts passed to cells
 *  7. Re-renders on month change
 *  8. axe audit
 *  9. Week start preference changes header order
 *  10. A wide pane gives each day its first words and tasks; a narrow one or a phone counts
 *  11. On a phone a tap lists the day under the grid, and a second one opens it
 *  12. A sideways swipe turns the month
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { es } from 'date-fns/locale/es'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow, makeProjectedEntry } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { type DayEntry, getMaxJournalDate, MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { __unregisterDateLocaleForTests, registerDateLocale } from '@/lib/i18n/locales'
import { useJournalStore } from '@/stores/journal'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// A synthetic tag rather than a real one, so the assertion proves
// the headers TRACK `i18n.language` rather than matching a locale the code
// could have hardcoded. Same helper shape as `MonthlyDayCell.test.tsx`.
const TEST_LOCALE_TAG = 'xx'

// ── Mock useBatchCounts ─────────────────────────────────────────────
const mockBatchCounts = vi.hoisted(() => ({
  agendaCountsBySource: {} as Record<string, Record<string, number>>,
  backlinkCounts: {} as Record<string, number>,
}))

vi.mock('@/hooks/useBatchCounts', () => ({
  useBatchCounts: () => mockBatchCounts,
}))

// ── Mock useWeekStart ───────────────────────────────────────────────
const mockWeekStart = vi.hoisted(() => ({
  weekStartsOn: 1 as 0 | 1,
}))

vi.mock('@/hooks/useWeekStart', () => ({
  useWeekStart: () => mockWeekStart,
}))

// ── Mock MonthlyDayCell ─────────────────────────────────────────────
// The mock forwards the roving props the real cell consumes (ref, tabIndex,
// onFocus) so the roving-tabindex / arrow-key tests below exercise
// MonthlyView's grid keyboard handler against focusable cells.
vi.mock('@/components/journal/MonthlyDayCell', () => ({
  MonthlyDayCell: (props: Record<string, unknown>) => {
    const entry = props['entry'] as DayEntry
    const isCurrentMonth = !!props['isCurrentMonth']
    const tabIndex = props['tabIndex'] as number | undefined
    return (
      <div
        ref={props['ref'] as React.Ref<HTMLDivElement> | undefined}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test mock; gridcell role mirrors MonthlyDayCell
        role="gridcell"
        data-testid={`monthly-cell-${entry.dateStr}`}
        data-date={entry.dateStr}
        data-is-today={String(!!props['isToday'])}
        data-is-current-month={String(isCurrentMonth)}
        data-agenda-count={String(props['agendaCount'])}
        data-backlink-count={String(props['backlinkCount'])}
        data-sources={Object.keys(props['agendaCountsBySource'] ?? {}).join()}
        data-detail={JSON.stringify(props['detail'])}
        data-is-blank={String(props['isBlank'])}
        aria-label={entry.displayDate}
        aria-selected={props['isChosen'] as boolean | undefined}
        onClick={() => (props['onNavigateToDate'] as (day: string) => void)(entry.dateStr)}
        onKeyDown={() => {}}
        tabIndex={!isCurrentMonth ? -1 : (tabIndex ?? 0)}
        onFocus={props['onFocus'] as React.FocusEventHandler<HTMLDivElement> | undefined}
      >
        {entry.date.getDate()}
      </div>
    )
  },
}))

vi.mocked(invoke)

import { MonthlyView } from '@/components/journal/MonthlyView'

/** Fixed date: January 2025 (31 days). */
const FIXED_DATE = new Date(2025, 0, 15) // Wed, Jan 15, 2025

/** Fixed date: February 2025 (28 days, non-leap). */
const FEB_DATE = new Date(2025, 1, 10) // Mon, Feb 10, 2025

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
  mockBatchCounts.agendaCountsBySource = {}
  mockBatchCounts.backlinkCounts = {}
  mockWeekStart.weekStartsOn = 1
  useJournalStore.setState({ currentDate: FIXED_DATE })
})

describe('MonthlyView', () => {
  it('renders 7 column headers (Mon-Sun for weekStartsOn=1)', () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const headers = screen.getAllByRole('columnheader')
    expect(headers).toHaveLength(7)
    expect(headers[0]).toHaveTextContent('Mon')
    expect(headers[6]).toHaveTextContent('Sun')
  })

  it('renders correct number of grid cells for January 2025 (including padding)', () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cells = screen.getAllByRole('gridcell')
    // Jan 2025 with Mon start: Dec 30, Dec 31, Jan 1-31, Feb 1, Feb 2
    // Grid start: Mon Dec 30 (week containing Jan 1)
    // Grid end: Sun Feb 2 (week containing Jan 31)
    // That's 5 weeks = 35 cells
    expect(cells.length).toBeGreaterThanOrEqual(28)
    // Should be a multiple of 7
    expect(cells.length % 7).toBe(0)
  })

  it('renders correct number of cells for February 2025', () => {
    useJournalStore.setState({ currentDate: FEB_DATE })

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cells = screen.getAllByRole('gridcell')
    // Should be a multiple of 7
    expect(cells.length % 7).toBe(0)
    // Feb 2025 has 28 days, so at least 28 cells
    expect(cells.length).toBeGreaterThanOrEqual(28)
  })

  it('marks today cell with isToday=true', () => {
    const today = new Date()
    useJournalStore.setState({ currentDate: today })

    const todayStr = format(today, 'yyyy-MM-dd')

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const todayCell = screen.getByTestId(`monthly-cell-${todayStr}`)
    expect(todayCell).toHaveAttribute('data-is-today', 'true')
  })

  it('marks adjacent month cells with isCurrentMonth=false', () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    // Jan 2025 with Monday start: Dec 30 (Mon) is the first padding cell
    const dec30Cell = screen.getByTestId('monthly-cell-2024-12-30')
    expect(dec30Cell).toBeInTheDocument()
    expect(dec30Cell).toHaveAttribute('data-is-current-month', 'false')
  })

  it('marks current month cells with isCurrentMonth=true', () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const jan15Cell = screen.getByTestId('monthly-cell-2025-01-15')
    expect(jan15Cell).toHaveAttribute('data-is-current-month', 'true')

    const jan1Cell = screen.getByTestId('monthly-cell-2025-01-01')
    expect(jan1Cell).toHaveAttribute('data-is-current-month', 'true')
  })

  it('passes correct counts to cells', () => {
    mockBatchCounts.agendaCountsBySource = {
      '2025-01-15': { 'column:due_date': 2, 'property:birthday': 1 },
    }
    mockBatchCounts.backlinkCounts = { 'page-2025-01-15': 5 }

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cell = screen.getByTestId('monthly-cell-2025-01-15')
    expect(cell).toHaveAttribute('data-agenda-count', '3')
    expect(cell).toHaveAttribute('data-backlink-count', '5')
  })

  it('re-renders when journal store currentDate changes to different month', () => {
    const { rerender } = render(<MonthlyView makeDayEntry={makeDayEntry} />)

    // Initially: January 2025
    expect(screen.getByTestId('monthly-cell-2025-01-01')).toBeInTheDocument()

    // Change to February 2025
    useJournalStore.setState({ currentDate: FEB_DATE })
    rerender(<MonthlyView makeDayEntry={makeDayEntry} />)

    expect(screen.getByTestId('monthly-cell-2025-02-01')).toBeInTheDocument()
    expect(screen.queryByTestId('monthly-cell-2025-01-15')).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    useJournalStore.setState({ currentDate: FEB_DATE })

    const { container } = render(<MonthlyView makeDayEntry={makeDayEntry} />)
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('changes header order when weekStartsOn=0 (Sunday start)', () => {
    mockWeekStart.weekStartsOn = 0

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const headers = screen.getAllByRole('columnheader')
    expect(headers).toHaveLength(7)
    expect(headers[0]).toHaveTextContent('Sun')
    expect(headers[6]).toHaveTextContent('Sat')
  })

  // #4555 / #4575 note 1 — `dayHeaders` used to call `getDateLocale()`
  // INSIDE a `useMemo` keyed only on `[weekStartsOn]`. The component
  // re-renders on a language change (it calls `useTranslation()`), but the
  // memo did not recompute, so a Spanish month kept an English weekday row.
  // Asserted on a live `changeLanguage` of the ALREADY-MOUNTED tree — a
  // fresh render would pass either way, because a first render has no stale
  // memo to serve.
  it('#4555: weekday headers follow a language change without a remount', async () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)
    expect(screen.getAllByRole('columnheader')[0]).toHaveTextContent('Mon')

    registerDateLocale(TEST_LOCALE_TAG, es)
    try {
      await act(async () => {
        await i18n.changeLanguage(TEST_LOCALE_TAG)
      })
      const headers = screen.getAllByRole('columnheader')
      expect(headers[0]).toHaveTextContent('lun')
      expect(headers[6]).toHaveTextContent('dom')
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
      __unregisterDateLocaleForTests(TEST_LOCALE_TAG)
    }
  })

  // ── #2057: roving tabindex + arrow-key navigation ───────────────────
  describe('#2057 roving tabindex / arrow-key navigation', () => {
    it('exposes exactly one tab stop across the whole grid', () => {
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const tabbable = screen
        .getAllByRole('gridcell')
        .filter((c) => c.getAttribute('tabindex') === '0')
      expect(tabbable).toHaveLength(1)
      // Jan 2025: today (2026) is out-of-month, so the first in-month day (Jan 1)
      // owns the tab stop.
      expect(tabbable[0]).toBe(screen.getByTestId('monthly-cell-2025-01-01'))
    })

    it('adjacent-month padding cells are never a tab stop (-1)', () => {
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      // Dec 30 2024 is leading padding for the Monday-start Jan 2025 grid.
      expect(screen.getByTestId('monthly-cell-2024-12-30')).toHaveAttribute('tabindex', '-1')
    })

    it('ArrowRight moves the roving focus to the next in-month day', async () => {
      const user = userEvent.setup()
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const jan1 = screen.getByTestId('monthly-cell-2025-01-01')
      jan1.focus()
      await user.keyboard('{ArrowRight}')
      const jan2 = screen.getByTestId('monthly-cell-2025-01-02')
      expect(jan2).toHaveFocus()
      expect(jan2).toHaveAttribute('tabindex', '0')
      // The old tab stop relinquished it (single tab stop invariant).
      expect(jan1).toHaveAttribute('tabindex', '-1')
    })

    it('ArrowDown moves the roving focus down one week (+7 days)', async () => {
      const user = userEvent.setup()
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const jan1 = screen.getByTestId('monthly-cell-2025-01-01')
      jan1.focus()
      await user.keyboard('{ArrowDown}')
      expect(screen.getByTestId('monthly-cell-2025-01-08')).toHaveFocus()
    })

    it.each([
      ['ArrowLeft', '2025-01-01', '2024-12-31'],
      ['ArrowUp', '2025-01-03', '2024-12-27'],
      ['ArrowRight', '2025-01-31', '2025-02-01'],
      ['ArrowDown', '2025-01-28', '2025-02-04'],
      ['PageUp', '2025-01-31', '2024-12-31'],
      // February has no 31st.
      ['PageDown', '2025-01-31', '2025-02-28'],
    ])('%s from %s shows the month of %s, with that day in focus', async (key, from, to) => {
      const user = userEvent.setup()
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      act(() => screen.getByTestId(`monthly-cell-${from}`).focus())
      await user.keyboard(`{${key}}`)
      expect(format(useJournalStore.getState().currentDate, 'yyyy-MM')).toBe(to.slice(0, 7))
      const day = screen.getByTestId(`monthly-cell-${to}`)
      expect(day).toHaveFocus()
      expect(day).toHaveAttribute('tabindex', '0')
    })

    it('keeps the focus for the day while its month is read, and takes none for a month paged to', async () => {
      const user = userEvent.setup()
      const { unmount } = render(<MonthlyView makeDayEntry={makeDayEntry} />)
      act(() => screen.getByTestId('monthly-cell-2025-01-31').focus())
      await user.keyboard('{ArrowRight}')
      unmount()
      useJournalStore.setState({ currentDate: FEB_DATE })
      expect(document.body).toHaveFocus()
      const again = render(<MonthlyView makeDayEntry={makeDayEntry} />)
      act(() => {
        useJournalStore.setState({ currentDate: FIXED_DATE })
      })
      expect(document.body).toHaveFocus()
      again.unmount()
    })

    it.each([
      ['PageUp', MIN_JOURNAL_DATE],
      ['PageDown', getMaxJournalDate()],
    ])('%s stays at the end of the journal', async (key, end) => {
      const user = userEvent.setup()
      useJournalStore.setState({ currentDate: end })
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const day = screen.getByTestId(`monthly-cell-${format(end, 'yyyy-MM-dd')}`)
      act(() => day.focus())
      await user.keyboard(`{${key}}`)
      expect(day).toHaveFocus()
      expect(useJournalStore.getState().currentDate).toBe(end)
    })

    it('Home/End jump within the current week row', async () => {
      const user = userEvent.setup()
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      // Move into the second week so Home/End land on real in-month days.
      const jan8 = screen.getByTestId('monthly-cell-2025-01-08')
      jan8.focus()
      await user.keyboard('{End}')
      // Week 2 (Mon Jan 6 – Sun Jan 12); End → Jan 12.
      expect(screen.getByTestId('monthly-cell-2025-01-12')).toHaveFocus()
      await user.keyboard('{Home}')
      // Home → Jan 6.
      expect(screen.getByTestId('monthly-cell-2025-01-06')).toHaveFocus()
    })

    it('re-seeds the tab stop to the first in-month day on month change', () => {
      const { rerender } = render(<MonthlyView makeDayEntry={makeDayEntry} />)
      expect(screen.getByTestId('monthly-cell-2025-01-01')).toHaveAttribute('tabindex', '0')

      useJournalStore.setState({ currentDate: FEB_DATE })
      rerender(<MonthlyView makeDayEntry={makeDayEntry} />)
      expect(screen.getByTestId('monthly-cell-2025-02-01')).toHaveAttribute('tabindex', '0')
      expect(screen.queryByTestId('monthly-cell-2025-01-01')).not.toBeInTheDocument()
    })
  })

  it('renders grid with role="grid" and aria-label', () => {
    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const grid = screen.getByRole('grid')
    expect(grid).toBeInTheDocument()
    expect(grid).toHaveAttribute('aria-label', t('journal.monthlyCalendarLabel'))
  })

  // ── Edge-case: leap year vs non-leap year February ──────────────────
  it.each([
    { year: 2024, expectedDays: 29, label: 'leap year (29 days)' },
    { year: 2025, expectedDays: 28, label: 'non-leap year (28 days)' },
  ])('renders February $label correctly', ({ year, expectedDays }) => {
    const febDate = new Date(year, 1, 10)
    useJournalStore.setState({ currentDate: febDate })

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cells = screen.getAllByRole('gridcell')
    expect(cells.length % 7).toBe(0)
    expect(cells.length).toBeGreaterThanOrEqual(expectedDays)

    // Feb 28 must always exist
    expect(screen.getByTestId(`monthly-cell-${year}-02-28`)).toBeInTheDocument()

    // Feb 29 only exists in a leap year
    if (expectedDays === 29) {
      expect(screen.getByTestId(`monthly-cell-${year}-02-29`)).toBeInTheDocument()
      expect(screen.getByTestId(`monthly-cell-${year}-02-29`)).toHaveAttribute(
        'data-is-current-month',
        'true',
      )
    } else {
      expect(screen.queryByTestId(`monthly-cell-${year}-02-29`)).not.toBeInTheDocument()
    }
  })

  // ── Edge-case: 6-row grid vs 5-row grid ─────────────────────────────
  it.each([
    {
      label: '6-row grid (March 2025 starts on Saturday, 31 days)',
      date: new Date(2025, 2, 15),
      expectedCells: 42,
    },
    {
      label: '5-row grid (January 2025 starts on Wednesday, 31 days)',
      date: new Date(2025, 0, 15),
      expectedCells: 35,
    },
  ])('renders $label with correct cell count', ({ date, expectedCells }) => {
    mockWeekStart.weekStartsOn = 1
    useJournalStore.setState({ currentDate: date })

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cells = screen.getAllByRole('gridcell')
    expect(cells).toHaveLength(expectedCells)
    expect(cells.length / 7).toBe(expectedCells / 7)
  })

  // ── Edge-case: empty month (no agenda / backlink data) ──────────────
  it('renders all cells with zero counts when no pages have data', () => {
    mockBatchCounts.agendaCountsBySource = {}
    mockBatchCounts.backlinkCounts = {}

    render(<MonthlyView makeDayEntry={makeDayEntry} />)

    const cells = screen.getAllByRole('gridcell')
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.length % 7).toBe(0)

    // Every cell should report zero counts
    for (const cell of cells) {
      expect(cell).toHaveAttribute('data-agenda-count', '0')
      expect(cell).toHaveAttribute('data-backlink-count', '0')
    }
  })

  describe("a wide pane's words and tasks (#7592)", () => {
    const LINKED = '01ABCDEFGHJKLMNPQRSTUVWXYZ'
    const PROJECTS = '01HZ0000000000000000PR0JCT'
    const reads = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) =>
          ['first_child_for_blocks', 'query_by_property'].includes(command),
        )
    const detailOf = (day: string) =>
      JSON.parse(screen.getByTestId(`monthly-cell-${day}`).dataset['detail'] ?? 'null')

    function mountPane(width: number) {
      const pane = document.createElement('div')
      pane.dataset['slot'] = 'main-content'
      Object.defineProperty(pane, 'clientWidth', { value: width })
      document.body.append(pane)
    }

    function stubPhone() {
      const match = (query: string) => ({
        matches: query.includes('max-device-height') || query.includes('coarse'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })
      vi.stubGlobal('matchMedia', match)
      vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(5)
    }

    beforeEach(() => {
      vi.setSystemTime(new Date(2025, 0, 15, 12))
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
      useResolveStore.setState({ cache: new Map(), version: 0 })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          first_child_for_blocks: () => ({
            'page-2025-01-10': makeBlockRow({ id: 'NOTE', content: `**Met** [[${LINKED}]]` }),
            'page-2025-01-11': makeBlockRow({ id: 'EMPTY', content: '' }),
            'page-2025-01-14': makeBlockRow({ id: 'TASK', content: `Call [[${LINKED}]]` }),
            'page-2025-01-08': makeBlockRow({ id: 'QUERY', content: '{{query todo:TODO}}' }),
          }),
          load_page_subtree: () => ({
            blocks: [makeBlockRow({ id: 'EMPTY', content: '' })],
            truncated: false,
            total: 1,
          }),
          get_properties: () => [],
          list_tags_for_block: () => [],
          list_attachments: () => [],
          get_backlinks: () => ({
            items: [],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          list_template_page_ids_in_space: () => [],
          list_projected_agenda: () => ({
            items: [
              ...['2025-01-21', '2025-01-28'].map((projected_date) =>
                makeProjectedEntry({ projected_date, block: { id: 'TASK', content: 'Bins' } }),
              ),
              ...['2025-01-27', '2025-01-28', '2025-01-29'].map((projected_date) =>
                makeProjectedEntry({ projected_date, block: { id: 'BLANK', content: 'Pills' } }),
              ),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          query_by_property: () => ({
            items: [
              makeBlockRow({
                id: 'TASK',
                page_id: PROJECTS,
                content: `Call [[${LINKED}]]`,
                todo_state: 'DOING',
                due_date: '2025-01-14',
                scheduled_date: '2025-01-13',
              }),
              makeBlockRow({
                id: 'BLANK',
                content: '![](x.png)',
                todo_state: 'TODO',
                due_date: '2025-01-15',
              }),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          batch_resolve: () => [
            { id: LINKED, title: 'Ana', block_type: 'page', deleted: false },
            { id: PROJECTS, title: 'Projects', block_type: 'page', deleted: false },
          ],
        }),
      )
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
      document.querySelector('[data-slot="main-content"]')?.remove()
    })

    it('reads the first blocks of the whole grid once, and gives each day its words and tasks', async () => {
      mountPane(768)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)

      await waitFor(() =>
        expect(detailOf('2025-01-10').firstBlock).toEqual({ id: 'NOTE', text: 'Met Ana' }),
      )
      expect(detailOf('2025-01-11').firstBlock).toEqual({ id: 'EMPTY', text: '' })
      expect(detailOf('2025-01-08').firstBlock).toEqual({ id: 'QUERY', text: '' })
      expect(detailOf('2025-01-12')).toEqual({ tasks: [], projected: [], otherCounts: {} })
      // Late, so under the day it was due and not also under the one it was planned for.
      await waitFor(() =>
        expect(detailOf('2025-01-14').tasks).toEqual([
          {
            placed: {
              task: expect.objectContaining({ id: 'TASK' }),
              date: '2025-01-14',
              // A drag moves both of the dates gone by.
              fields: ['due_date', 'scheduled_date'],
            },
            text: 'Call Ana',
            late: true,
            pageTitle: 'Projects',
          },
        ]),
      )
      expect(detailOf('2025-01-13').tasks).toEqual([])
      // Nothing is left of counts that are not in yet.
      expect(detailOf('2025-01-14').otherCounts).toEqual({})
      expect(detailOf('2025-01-15').tasks).toEqual([
        {
          placed: {
            task: expect.objectContaining({ id: 'BLANK' }),
            date: '2025-01-15',
            fields: ['due_date'],
          },
          text: 'Untitled',
          late: false,
          pageTitle: '',
        },
      ])

      // Once for the words, once for the days nothing is written on.
      const firstBlockReads = reads().filter(([command]) => command === 'first_child_for_blocks')
      expect(firstBlockReads).toHaveLength(2)
      const grid = screen.getAllByRole('gridcell').map((cell) => `page-${cell.dataset['date']}`)
      expect(grid).toHaveLength(35)
      expect(firstBlockReads[0]?.[1]).toEqual({ blockIds: grid })
    })

    it('leaves the counts of the dates it does not write out as a task', async () => {
      // The tasks: one due on the 14th and scheduled on the 13th, one due on the 15th.
      mockBatchCounts.agendaCountsBySource = {
        '2025-01-13': { 'column:due_date': 1, 'column:scheduled_date': 1 },
        '2025-01-14': { 'column:due_date': 3, 'property:birthday': 1 },
        '2025-01-15': { 'column:due_date': 1 },
      }
      mountPane(768)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)

      await waitFor(() => expect(detailOf('2025-01-15').otherCounts).toEqual({}))
      expect(detailOf('2025-01-14').otherCounts).toEqual({
        'column:due_date': 2,
        'property:birthday': 1,
      })
      expect(detailOf('2025-01-13').otherCounts).toEqual({ 'column:due_date': 1 })
      // Each cell's count is what stands there: the late task is the 14th's alone.
      const countOf = (day: string) =>
        screen.getByTestId(`monthly-cell-${day}`).dataset['agendaCount']
      expect(countOf('2025-01-13')).toBe('1')
      expect(countOf('2025-01-14')).toBe('4')
      expect(countOf('2025-01-15')).toBe('1')
    })

    it('counts a task due and scheduled on one day once, as due', async () => {
      const day = '2025-01-15'
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          first_child_for_blocks: () => ({}),
          get_properties: () => [],
          list_tags_for_block: () => [],
          list_template_page_ids_in_space: () => [],
          list_projected_agenda: () => ({
            items: [],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          query_by_property: () => ({
            items: [
              makeBlockRow({
                id: 'BOTH',
                content: 'Pack',
                todo_state: 'TODO',
                due_date: day,
                scheduled_date: day,
              }),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          batch_resolve: () => [],
        }),
      )
      mockBatchCounts.agendaCountsBySource = {
        [day]: { 'column:due_date': 1, 'column:scheduled_date': 1 },
      }
      mountPane(768)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      await waitFor(() => expect(detailOf(day).tasks).toHaveLength(1))
      expect(detailOf(day).otherCounts).toEqual({ 'column:scheduled_date': 1 })
    })

    it('gives each day its repeating tasks to come, less the daily ones (#8023)', async () => {
      mountPane(768)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const bins = [{ id: 'TASK', text: 'Bins' }]
      await waitFor(() => expect(detailOf('2025-01-21').projected).toEqual(bins))
      expect(detailOf('2025-01-28').projected).toEqual(bins)
      expect(detailOf('2025-01-27').projected).toEqual([])
      expect(detailOf('2025-01-29').projected).toEqual([])
    })

    it('counts a task without a date on its page’s day, under neither date', async () => {
      const day = '2025-01-20'
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          first_child_for_blocks: () => ({}),
          get_properties: () => [],
          list_tags_for_block: () => [],
          list_template_page_ids_in_space: () => [],
          query_by_property: () => ({
            items: [
              makeBlockRow({ id: 'BARE', content: 'Pack', todo_state: 'TODO', page_id: 'DAY' }),
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          batch_resolve: () => [{ id: 'DAY', title: day, block_type: 'page', deleted: false }],
        }),
      )
      mountPane(600)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const cell = screen.getByTestId(`monthly-cell-${day}`)
      await waitFor(() => expect(cell).toHaveAttribute('data-agenda-count', '1'))
      expect(cell).toHaveAttribute('data-sources', 'page')
    })

    it('asks for no page that is not there', async () => {
      mountPane(1000)
      render(
        <MonthlyView
          makeDayEntry={(d) => ({
            ...makeDayEntry(d),
            pageId: d.getDate() === 20 ? 'ONLY' : null,
          })}
        />,
      )
      // The day's first block, twice (its words, and whether it has any), the open tasks, and the journal template they leave out.
      await waitFor(() => expect(reads()).toHaveLength(4))
      expect(reads().find(([command]) => command === 'first_child_for_blocks')?.[1]).toEqual({
        blockIds: ['ONLY'],
      })
    })

    it.each([
      ['a pane too narrow for words', 767, false],
      ['a phone on its side', 900, true],
    ])('in %s, gives its cells their counts and no words', async (_, width, phone) => {
      if (phone) {
        stubPhone()
      }
      mountPane(width)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      // The late task is counted under the day it was due, as a wide cell lists it.
      await waitFor(() =>
        expect(screen.getByTestId('monthly-cell-2025-01-14')).toHaveAttribute(
          'data-agenda-count',
          '1',
        ),
      )
      expect(screen.getByTestId('monthly-cell-2025-01-13')).toHaveAttribute(
        'data-agenda-count',
        '0',
      )
      expect(detailOf('2025-01-10')).toBeNull()
    })

    it('says of a day whose one line is empty that nothing is written on it', async () => {
      mountPane(768)
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const blank = (day: string) => screen.getByTestId(`monthly-cell-${day}`).dataset['isBlank']
      await waitFor(() => expect(blank('2025-01-11')).toBe('true'))
      expect(blank('2025-01-10')).toBe('false')
      expect(blank('2025-01-08')).toBe('false')
    })

    describe('on a phone', () => {
      const cell = (day: string) => screen.getByTestId(`monthly-cell-${day}`)
      const shown = () => {
        const { mode, currentDate } = useJournalStore.getState()
        return [mode, format(currentDate, 'yyyy-MM-dd')]
      }

      beforeEach(() => {
        stubPhone()
        useJournalStore.setState({ mode: 'monthly' })
        mountPane(400)
      })

      it('lists the day a tap chose, today at first, and a second tap opens it', async () => {
        const user = userEvent.setup()
        const { container } = render(<MonthlyView makeDayEntry={makeDayEntry} />)
        const list = () => screen.getByRole('region')
        expect(list()).toHaveAccessibleName('Wed, Jan 15, 2025')
        expect(cell('2025-01-15')).toHaveAttribute('aria-selected', 'true')
        await waitFor(() => expect(within(list()).getAllByTestId('day-task')).toHaveLength(1))

        await user.click(cell('2025-01-10'))
        expect(list()).toHaveAccessibleName('Fri, Jan 10, 2025')
        expect(await within(list()).findByText('Met Ana')).toBeInTheDocument()
        expect(within(list()).queryByTestId('day-task')).not.toBeInTheDocument()
        expect(cell('2025-01-15')).toHaveAttribute('aria-selected', 'false')
        expect(shown()).toEqual(['monthly', '2025-01-15'])

        await user.click(cell('2025-01-21'))
        expect(await within(list()).findByText('Bins')).toBeInTheDocument()
        await user.click(cell('2025-01-12'))
        expect(list()).toHaveTextContent('No tasks here.')
        expect(await axe(container)).toHaveNoViolations()
        await user.click(cell('2025-01-12'))
        expect(shown()).toEqual(['daily', '2025-01-12'])
      })

      it('opens the day from the title over its list', async () => {
        const user = userEvent.setup()
        render(<MonthlyView makeDayEntry={makeDayEntry} />)
        await user.click(cell('2025-01-14'))
        await user.click(screen.getByRole('button', { name: 'Tue, Jan 14, 2025' }))
        expect(shown()).toEqual(['daily', '2025-01-14'])
      })

      it('writes a first line that is one of the day’s tasks once', async () => {
        render(<MonthlyView makeDayEntry={makeDayEntry} />)
        fireEvent.click(cell('2025-01-14'))
        const list = screen.getByRole('region', { name: 'Tue, Jan 14, 2025' })
        await within(list).findByTestId('day-task')
        await act(async () => {})
        expect(within(list).getAllByText(/Call/)).toHaveLength(1)
      })

      it('names the task in the menu of its row', async () => {
        render(<MonthlyView makeDayEntry={makeDayEntry} />)
        fireEvent.click(cell('2025-01-14'))
        const list = screen.getByRole('region', { name: 'Tue, Jan 14, 2025' })
        fireEvent.contextMenu(await within(list).findByText('Ana'))
        expect(await screen.findByRole('dialog', { name: 'Call Ana' })).toBeInTheDocument()
      })

      it('lists the day that was opened from it, and in another month the same day of that', () => {
        useJournalStore.setState({ currentDate: new Date(2025, 0, 10) })
        render(<MonthlyView makeDayEntry={makeDayEntry} />)
        expect(screen.getByRole('region')).toHaveAccessibleName('Fri, Jan 10, 2025')
        act(() => {
          useJournalStore.setState({ currentDate: new Date(2025, 1, 10) })
        })
        expect(screen.getByRole('region')).toHaveAccessibleName('Mon, Feb 10, 2025')
        // A day chosen is forgotten once the month is turned.
        fireEvent.click(cell('2025-02-12'))
        expect(screen.getByRole('region')).toHaveAccessibleName('Wed, Feb 12, 2025')
        act(() => {
          useJournalStore.setState({ currentDate: new Date(2025, 0, 10) })
        })
        act(() => {
          useJournalStore.setState({ currentDate: new Date(2025, 1, 10) })
        })
        expect(screen.getByRole('region')).toHaveAccessibleName('Mon, Feb 10, 2025')
      })
    })
  })

  describe('a sideways swipe', () => {
    const swipe = (dx: number) => {
      const grid = screen.getByRole('grid')
      fireEvent.touchStart(grid, { touches: [{ clientX: 200, clientY: 100 }] })
      fireEvent.touchEnd(grid, { changedTouches: [{ clientX: 200 + dx, clientY: 100 }] })
    }
    const month = () => format(useJournalStore.getState().currentDate, 'yyyy-MM')

    it('turns the month, but not past the ends of the journal', () => {
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      swipe(-80)
      expect(month()).toBe('2025-02')
      swipe(80)
      swipe(80)
      expect(month()).toBe('2024-12')
      act(() => {
        useJournalStore.setState({ currentDate: MIN_JOURNAL_DATE })
      })
      swipe(80)
      expect(month()).toBe(format(MIN_JOURNAL_DATE, 'yyyy-MM'))
      act(() => {
        useJournalStore.setState({ currentDate: getMaxJournalDate() })
      })
      swipe(-80)
      expect(month()).toBe(format(getMaxJournalDate(), 'yyyy-MM'))
    })

    it('is none while a task is held', () => {
      render(<MonthlyView makeDayEntry={makeDayEntry} />)
      const grid = screen.getByRole('grid')
      fireEvent.touchStart(grid, { touches: [{ clientX: 200, clientY: 100 }] })
      const held = document.createElement('div')
      held.dataset['lifted'] = ''
      document.body.append(held)
      fireEvent.touchMove(grid, { touches: [{ clientX: 120, clientY: 100 }] })
      // The drop comes first, and the end of the touch after it.
      held.remove()
      fireEvent.touchEnd(grid, { changedTouches: [{ clientX: 120, clientY: 100 }] })
      expect(month()).toBe('2025-01')
    })
  })
})
