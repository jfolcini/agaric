import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlockRow, makePage } from '@/__tests__/fixtures'
import { type TypedInvokeHandlers, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  computeSourceModifiers,
  JournalCalendarDropdown,
} from '@/components/journal/JournalCalendarDropdown'
import { Popover } from '@/components/ui/popover'
import { __resetCalendarPageDatesForTests } from '@/hooks/useCalendarPageDates'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/hooks/useBlockPropertyEvents', () => ({
  useBlockPropertyEvents: vi.fn(() => ({ invalidationKey: 0 })),
}))

vi.mock('@/components/ui/calendar', () => ({
  Calendar: (props: Record<string, unknown>) => {
    const modifiers = props['modifiers'] as Record<string, Date[]> | undefined
    const components = props['components'] as Record<string, unknown> | undefined
    return (
      <div
        data-testid="mock-calendar"
        className={(props['className'] as string) ?? undefined}
        data-has-content={modifiers?.['hasContent']?.length ?? 0}
        data-has-due={modifiers?.['hasDue']?.length ?? 0}
        data-has-scheduled={modifiers?.['hasScheduled']?.length ?? 0}
        data-has-property={modifiers?.['hasProperty']?.length ?? 0}
        data-has-day-button={components?.['DayButton'] ? 'true' : 'false'}
      >
        Calendar
      </div>
    )
  },
}))

const mockedInvoke = vi.mocked(invoke)

/** Command-keyed `invoke`; the agenda-count read resolves empty by default. */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}) {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      count_agenda_batch_by_source: () => ({}),
      list_journal_pages_in_range: () => [],
      get_properties: () => [],
      list_tags_for_block: () => [],
      query_by_property: () => emptyPage,
      list_template_page_ids_in_space: () => [],
      first_child_for_blocks: (args) =>
        Object.fromEntries(
          (args['blockIds'] as string[]).map((id) => [
            id,
            makeBlockRow({ id, content: 'Written' }),
          ]),
        ),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
      ...handlers,
    }),
  )
}

/** The dropdown is a `PopoverContent`: its opener (`JournalControls`) owns the root. */
function renderOpen(ui: React.ReactElement) {
  return render(<Popover open>{ui}</Popover>)
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetCalendarPageDatesForTests()
  // Both reads carry the active space, so seed one; the no-space arm
  // below clears it.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1', availableSpaces: [], isReady: true })
  stubInvoke()
})

describe('computeSourceModifiers', () => {
  it('returns empty arrays for null/undefined data', () => {
    const result = computeSourceModifiers(null as unknown as Record<string, Record<string, number>>)
    expect(result.datesWithDue).toHaveLength(0)
    expect(result.datesWithScheduled).toHaveLength(0)
    expect(result.datesWithProperty).toHaveLength(0)
  })

  it('returns empty arrays for empty object', () => {
    const result = computeSourceModifiers({})
    expect(result.datesWithDue).toHaveLength(0)
    expect(result.datesWithScheduled).toHaveLength(0)
    expect(result.datesWithProperty).toHaveLength(0)
  })

  it('detects due dates from column:due_date source', () => {
    const data = {
      '2025-06-15': { 'column:due_date': 2 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithDue).toHaveLength(1)
    expect(result.datesWithDue[0]?.getFullYear()).toBe(2025)
    expect(result.datesWithDue[0]?.getMonth()).toBe(5)
    expect(result.datesWithDue[0]?.getDate()).toBe(15)
  })

  it('detects scheduled dates from column:scheduled_date source', () => {
    const data = {
      '2025-06-20': { 'column:scheduled_date': 1 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithScheduled).toHaveLength(1)
    expect(result.datesWithScheduled[0]?.getDate()).toBe(20)
  })

  it('detects property dates from property: prefixed sources', () => {
    const data = {
      '2025-06-25': { 'property:deadline': 3 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithProperty).toHaveLength(1)
    expect(result.datesWithProperty[0]?.getDate()).toBe(25)
  })

  it('handles multiple dates with mixed sources', () => {
    const data = {
      '2025-06-10': { 'column:due_date': 1, 'column:scheduled_date': 2 },
      '2025-06-11': { 'property:custom': 1 },
      '2025-06-12': { 'column:due_date': 0, 'column:scheduled_date': 0 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithDue).toHaveLength(1)
    expect(result.datesWithScheduled).toHaveLength(1)
    expect(result.datesWithProperty).toHaveLength(1)
  })

  it('skips entries with invalid date strings', () => {
    const data = {
      invalid: { 'column:due_date': 1 },
      '2025-06-15': { 'column:due_date': 1 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithDue).toHaveLength(1)
  })

  it('skips entries where sources is not an object', () => {
    const data = {
      '2025-06-15': null as unknown as Record<string, number>,
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithDue).toHaveLength(0)
  })

  it('ignores zero-count sources', () => {
    const data = {
      '2025-06-15': { 'column:due_date': 0, 'property:test': 0 },
    }
    const result = computeSourceModifiers(data)
    expect(result.datesWithDue).toHaveLength(0)
    expect(result.datesWithProperty).toHaveLength(0)
  })
})

/** `list_journal_pages_in_range` is required-active — seed a space to run it. */
function seedSpace(): void {
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
}

describe('JournalCalendarDropdown', () => {
  const defaultProps = {
    currentDate: new Date(2025, 5, 15),
    onSelectDate: vi.fn(),
    onSelectWeek: vi.fn(),
  }

  it('renders a dialog with date picker label', () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    expect(screen.getByRole('dialog', { name: /date picker/i })).toBeInTheDocument()
  })

  it('does NOT claim aria-modal (it is a non-trapping anchored dropdown)', () => {
    // CR-A11Y: aria-modal="true" would lie to assistive tech, as the
    // popover does not trap focus.
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    expect(screen.getByRole('dialog', { name: /date picker/i })).not.toHaveAttribute('aria-modal')
  })

  it('renders the calendar component', () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    expect(screen.getByTestId('mock-calendar')).toBeInTheDocument()
  })

  // No active space: no count is requested.
  it('fetches nothing while there is no active space', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    await screen.findByRole('dialog', { name: /date picker/i })

    expect(mockedInvoke).not.toHaveBeenCalledWith('count_agenda_batch_by_source', expect.anything())
  })

  it('fetches agenda counts on mount', async () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'count_agenda_batch_by_source',
        expect.objectContaining({
          dates: expect.arrayContaining([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]),
        }),
      )
    })
  })

  it('marks the dialog aria-busy and dims the calendar while the fetch is pending, then clears both on resolve', async () => {
    let resolveFetch: (value: Record<string, Record<string, number>>) => void = () => {}
    const pending = new Promise<Record<string, Record<string, number>>>((resolve) => {
      resolveFetch = resolve
    })
    stubInvoke({ count_agenda_batch_by_source: () => pending })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    // While the fetch is hanging: aria-busy is "true" and the calendar is dimmed.
    const dialog = screen.getByRole('dialog', { name: /date picker/i })
    expect(dialog).toHaveAttribute('aria-busy', 'true')
    const calendar = screen.getByTestId('mock-calendar')
    expect(calendar.className).toContain('opacity-70')

    // Resolve the fetch.
    resolveFetch({})

    // After resolution: aria-busy flips to "false" and the opacity dim is gone.
    await waitFor(() => {
      expect(dialog).toHaveAttribute('aria-busy', 'false')
    })
    expect(screen.getByTestId('mock-calendar').className).not.toContain('opacity-70')
  })

  it('derives highlighted days from the journal-page fetch and passes them as modifiers', async () => {
    seedSpace()
    stubInvoke({
      list_journal_pages_in_range: () => [
        makePage({ id: 'P1', content: '2025-06-10' }),
        makePage({ id: 'P2', content: '2025-06-20' }),
      ],
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(screen.getByTestId('mock-calendar')).toHaveAttribute('data-has-content', '2')
    })
  })

  it('marks no day that nothing is written on', async () => {
    seedSpace()
    stubInvoke({
      list_journal_pages_in_range: () => [
        makePage({ id: 'P1', content: '2025-06-10' }),
        makePage({ id: 'P2', content: '2025-06-20' }),
      ],
      first_child_for_blocks: () => ({
        P1: makeBlockRow({ id: 'L1', content: 'Written' }),
        P2: makeBlockRow({ id: 'L2', content: '' }),
      }),
    })
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    await waitFor(() =>
      expect(screen.getByTestId('mock-calendar')).toHaveAttribute('data-has-content', '1'),
    )
  })

  it('marks an open task with two dates under one day, as the lists do', async () => {
    seedSpace()
    stubInvoke({
      // Late, so it is under the day it was due; a line that is no task keeps its date.
      query_by_property: () => ({
        ...emptyPage,
        items: [
          makeBlockRow({
            id: 'T1',
            todo_state: 'TODO',
            scheduled_date: '2025-06-10',
            due_date: '2025-06-12',
          }),
        ],
      }),
      count_agenda_batch_by_source: () => ({
        '2025-06-10': { 'column:scheduled_date': 1 },
        '2025-06-12': { 'column:due_date': 1 },
        '2025-06-20': { 'column:due_date': 1 },
      }),
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(screen.getByTestId('mock-calendar')).toHaveAttribute('data-has-scheduled', '0')
      expect(screen.getByTestId('mock-calendar')).toHaveAttribute('data-has-due', '2')
    })
  })

  it('passes custom DayButton component to Calendar instead of inline styles', () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    // No inline <style> tag should be present
    const styleEl = document.querySelector('style')
    expect(styleEl).toBeNull()

    // Calendar should receive a custom DayButton component
    const calendar = screen.getByTestId('mock-calendar')
    expect(calendar).toHaveAttribute('data-has-day-button', 'true')
  })

  it('has no a11y violations', async () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    await waitFor(async () => {
      const results = await axe(screen.getByRole('dialog', { name: /date picker/i }))
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with highlighted days', async () => {
    seedSpace()
    stubInvoke({
      list_journal_pages_in_range: () => [makePage({ id: 'P1', content: '2025-06-10' })],
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)
    await waitFor(() => {
      expect(screen.getByTestId('mock-calendar')).toHaveAttribute('data-has-content', '1')
    })
    const results = await axe(screen.getByRole('dialog', { name: /date picker/i }))
    expect(results).toHaveNoViolations()
  })

  // -----------------------------------------------------------------------
  // Error-path tests (mockRejectedValueOnce)
  // -----------------------------------------------------------------------

  it('still renders calendar when countAgendaBatchBySource rejects', async () => {
    stubInvoke({
      count_agenda_batch_by_source: () => Promise.reject(new Error('Backend unavailable')),
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'count_agenda_batch_by_source',
        expect.objectContaining({ dates: expect.any(Array) }),
      )
    })

    expect(screen.getByRole('dialog', { name: /date picker/i })).toBeInTheDocument()
    expect(screen.getByTestId('mock-calendar')).toBeInTheDocument()
  })

  it('logs warning when countAgendaBatchBySource rejects', async () => {
    stubInvoke({
      count_agenda_batch_by_source: () => Promise.reject(new Error('DB connection lost')),
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'JournalCalendarDropdown',
        'Failed to load agenda counts for calendar',
        undefined,
        expect.objectContaining({ message: 'DB connection lost' }),
      )
    })
  })

  it('shows zero agenda-source dots when countAgendaBatchBySource rejects', async () => {
    stubInvoke({ count_agenda_batch_by_source: () => Promise.reject(new Error('Timeout')) })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalled()
    })

    const calendar = screen.getByTestId('mock-calendar')
    expect(calendar).toHaveAttribute('data-has-due', '0')
    expect(calendar).toHaveAttribute('data-has-scheduled', '0')
    expect(calendar).toHaveAttribute('data-has-property', '0')
  })

  it('does not crash on non-Error rejection from countAgendaBatchBySource', async () => {
    stubInvoke({
      count_agenda_batch_by_source: () => Promise.reject('string error without Error wrapper'),
    })

    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    await waitFor(() => {
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        'JournalCalendarDropdown',
        'Failed to load agenda counts for calendar',
        undefined,
        'string error without Error wrapper',
      )
    })

    expect(screen.getByRole('dialog', { name: /date picker/i })).toBeInTheDocument()
  })

  // ── Calendar dot legend ─────────────────────────────────────────────

  it('renders color dot legend with all 4 source labels inside the dropdown', () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    const legend = screen.getByTestId('calendar-legend')
    expect(legend).toBeInTheDocument()

    // All 4 legend labels should be present
    expect(within(legend).getByText('Page')).toBeInTheDocument()
    expect(within(legend).getByText('Due')).toBeInTheDocument()
    expect(within(legend).getByText('Scheduled')).toBeInTheDocument()
    expect(within(legend).getByText('Property')).toBeInTheDocument()
  })

  it('exposes the legend as a labelled list with one <li> per source', () => {
    renderOpen(<JournalCalendarDropdown {...defaultProps} />)

    // The legend container is the labelled list itself (role="list" → <ul>)
    const legend = screen.getByRole('list', { name: /calendar dot legend/i })
    expect(legend).toBe(screen.getByTestId('calendar-legend'))

    // Four labelled <li> items, one per dot/label pair
    const items = within(legend).getAllByRole('listitem')
    expect(items).toHaveLength(4)
    expect(items.map((li) => li.textContent?.trim())).toEqual([
      'Page',
      'Due',
      'Scheduled',
      'Property',
    ])
  })
})
