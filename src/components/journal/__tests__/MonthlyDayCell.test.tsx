/**
 * Tests for MonthlyDayCell component.
 *
 * Validates:
 *  1. Renders date number
 *  2. Shows today highlight (an ink disc)
 *  3. Adjacent month cell dims its content (not the cell) and has pointer-events-none
 *  4. Calls onNavigateToDate on click for current month
 *  5. Does NOT call onNavigateToDate for adjacent month
 *  6. Keyboard: Enter/Space triggers navigation
 *  7. Shows count dots when counts > 0
 *  8. Has aria-label with full date
 *  9. Has tabIndex 0 for current month, -1 for adjacent
 *  10. Marks a day that has a journal page
 *  11. axe audit
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { es } from 'date-fns/locale/es'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { MonthlyDayCell } from '@/components/journal/MonthlyDayCell'
import type { DayEntry } from '@/lib/date-utils'
import { i18n } from '@/lib/i18n'
import { registerDateLocale, __unregisterDateLocaleForTests } from '@/lib/i18n/locales'

// Falsification helper: see the matching comment in
// `src/lib/__tests__/date-utils.test.ts` for why a plain 'xx' tag (rather
// than a real locale) proves TRACKING of `i18n.language`, not a literal.
const TEST_LOCALE_TAG = 'xx'

async function withTestLocale<T>(run: () => T | Promise<T>): Promise<T> {
  registerDateLocale(TEST_LOCALE_TAG, es)
  await i18n.changeLanguage(TEST_LOCALE_TAG)
  try {
    return await run()
  } finally {
    await i18n.changeLanguage('en')
    __unregisterDateLocaleForTests(TEST_LOCALE_TAG)
  }
}

function makeEntry(dateStr: string, pageId: string | null = null): DayEntry {
  const parts = dateStr.split('-')
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
  return {
    date,
    dateStr,
    displayDate: date.toLocaleDateString('en-US', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
    pageId,
  }
}

describe('MonthlyDayCell', () => {
  const defaultProps = {
    entry: makeEntry('2025-01-15'),
    isToday: false,
    isCurrentMonth: true,
    agendaCount: 0,
    backlinkCount: 0,
    onNavigateToDate: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders date number', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    expect(screen.getByText('15')).toBeInTheDocument()
  })

  it('shows today highlight as an ink disc', () => {
    const { container } = render(<MonthlyDayCell {...defaultProps} isToday />)
    // Today is ink, not the brand red, which read as overdue.
    const dateSpan = container.querySelector('.bg-foreground')
    expect(dateSpan).toBeInTheDocument()
    expect(dateSpan).toHaveTextContent('15')
  })

  it('adjacent month cell dims its content, keeps its background, and has pointer-events-none', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} />)
    const cell = screen.getByRole('gridcell')
    // Dimming the cell itself lets the grid's `bg-border` show through as a grey slab.
    expect(cell).not.toHaveClass('opacity-40')
    expect(cell).toHaveClass('[&>*]:opacity-40')
    expect(cell).toHaveClass('bg-background')
    expect(cell).toHaveClass('pointer-events-none')
  })

  it('current month cell does not dim its content', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    expect(screen.getByRole('gridcell')).not.toHaveClass('[&>*]:opacity-40')
  })

  it('calls onNavigateToDate on click for current month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(<MonthlyDayCell {...defaultProps} onNavigateToDate={onNavigateToDate} />)

    await user.click(screen.getByRole('gridcell'))
    expect(onNavigateToDate).toHaveBeenCalledWith('2025-01-15')
  })

  it('does NOT call onNavigateToDate for adjacent month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(
      <MonthlyDayCell
        {...defaultProps}
        isCurrentMonth={false}
        onNavigateToDate={onNavigateToDate}
      />,
    )

    // pointer-events-none prevents actual clicks, but we test the handler logic
    const cell = screen.getByRole('gridcell')
    // Force fire click even though pointer-events-none
    await user.click(cell)
    expect(onNavigateToDate).not.toHaveBeenCalled()
  })

  it('keyboard: Enter triggers navigation for current month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(<MonthlyDayCell {...defaultProps} onNavigateToDate={onNavigateToDate} />)

    const cell = screen.getByRole('gridcell')
    cell.focus()

    await user.keyboard('{Enter}')
    expect(onNavigateToDate).toHaveBeenCalledWith('2025-01-15')
  })

  it('keyboard: Space triggers navigation for current month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(<MonthlyDayCell {...defaultProps} onNavigateToDate={onNavigateToDate} />)

    const cell = screen.getByRole('gridcell')
    cell.focus()

    await user.keyboard(' ')
    expect(onNavigateToDate).toHaveBeenCalledWith('2025-01-15')
  })

  it('shows count dots when counts > 0', () => {
    const { container } = render(
      <MonthlyDayCell
        {...defaultProps}
        agendaCount={2}
        agendaCountsBySource={{ 'column:due_date': 2 }}
        backlinkCount={1}
      />,
    )

    // Should have dots rendered (small rounded-full elements)
    // 1 dot per agendaCountsBySource entry + 1 dot for backlinkCount > 0 = 2
    const dots = container.querySelectorAll('.rounded-full.w-1\\.5')
    expect(dots).toHaveLength(2)
  })

  // Count dots must use high-contrast -foreground color tokens so
  // they meet WCAG contrast against the cell background in both themes.
  it('source dots use the -foreground color token for contrast', () => {
    const { container } = render(
      <MonthlyDayCell
        {...defaultProps}
        agendaCount={3}
        agendaCountsBySource={{
          'column:due_date': 2,
          'column:scheduled_date': 1,
        }}
        backlinkCount={0}
      />,
    )

    // Source dots should resolve to the high-contrast -foreground background
    // classes (bg-date-due-foreground, bg-date-scheduled-foreground), NOT the
    // low-lightness fill tokens (bg-date-due, bg-date-scheduled).
    const dueDot = container.querySelector('.bg-date-due-foreground')
    const schedDot = container.querySelector('.bg-date-scheduled-foreground')
    expect(dueDot).toBeInTheDocument()
    expect(schedDot).toBeInTheDocument()

    // The faint pill-background tokens must NOT be used for dots.
    expect(container.querySelector('.bg-date-due:not(.bg-date-due-foreground)')).toBeNull()
    expect(
      container.querySelector('.bg-date-scheduled:not(.bg-date-scheduled-foreground)'),
    ).toBeNull()
  })

  // Backlink dot at full opacity (previously /40 → unreadable in dark).
  it('backlink dot uses full-opacity muted-foreground', () => {
    const { container } = render(
      <MonthlyDayCell {...defaultProps} agendaCount={0} backlinkCount={3} />,
    )

    // The backlink dot should use bg-muted-foreground without an /opacity suffix.
    const dots = container.querySelectorAll('.rounded-full.w-1\\.5')
    expect(dots).toHaveLength(1)
    const backlinkDot = dots[0] as HTMLElement
    expect(backlinkDot.className).toContain('bg-muted-foreground')
    expect(backlinkDot.className).not.toContain('bg-muted-foreground/40')
  })

  // Axe pass in dark mode — with dark class applied to <html>
  it('no a11y violations in dark mode with count dots', async () => {
    document.documentElement.classList.add('dark')
    try {
      const { container } = render(
        <div role="grid">
          {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test wrapper; row children provide focus targets; row role mirrors MonthlyView's grid inside role="grid" */}
          <div role="row">
            <MonthlyDayCell
              {...defaultProps}
              agendaCount={2}
              agendaCountsBySource={{ 'column:due_date': 2 }}
              backlinkCount={1}
            />
          </div>
        </div>,
      )

      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    } finally {
      document.documentElement.classList.remove('dark')
    }
  })

  it('shows total count badge when counts > 0', () => {
    render(<MonthlyDayCell {...defaultProps} agendaCount={3} backlinkCount={2} />)

    // Total = 5
    expect(screen.getByText('5')).toBeInTheDocument()
  })

  it('does not show count dots when all counts are 0', () => {
    const { container } = render(
      <MonthlyDayCell {...defaultProps} agendaCount={0} backlinkCount={0} />,
    )

    // No small dots should be rendered
    const dots = container.querySelectorAll('.w-1\\.5')
    expect(dots).toHaveLength(0)
  })

  // Use the canonical focus-ring-visible utility, not the legacy 2px ring.
  it('#1092: gridcell uses the canonical focus-ring-visible utility (no legacy 2px ring)', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    const cell = screen.getByRole('gridcell')
    expect(cell.className).toContain('focus-ring-visible')
    expect(cell.className).not.toContain('focus-visible:ring-2')
    expect(cell.className).not.toContain('focus-visible:ring-ring')
  })

  it('has aria-label with full date', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    const cell = screen.getByRole('gridcell')
    // format(new Date(2025, 0, 15), 'EEEE, MMMM d, yyyy') = 'Wednesday, January 15, 2025'
    expect(cell).toHaveAttribute('aria-label', 'Wednesday, January 15, 2025')
  })

  // The `fullDate` half of the aria-label used to call
  // `format(entry.date, 'EEEE, MMMM d, yyyy')` with no `locale:`, so it was
  // always English regardless of `i18n.language`. Pins the tracking
  // behaviour (the label follows the app locale — the same source the UI
  // catalog resolves from) rather than a literal — this fails if the call
  // site reverts to a bare, locale-less `format()`.
  it('#4555: aria-label full-date text follows the app date locale', async () => {
    await withTestLocale(() => {
      render(<MonthlyDayCell {...defaultProps} />)
      const cell = screen.getByRole('gridcell')
      expect(cell).toHaveAttribute('aria-label', 'miércoles, enero 15, 2025')
    })
  })

  // Dots/badge are aria-hidden and the explicit aria-label overrides
  // inner text, so the day's density must be folded into the aria-label for
  // screen-reader users.
  it('#1730: folds agenda + backlink counts into aria-label (pluralized)', () => {
    render(<MonthlyDayCell {...defaultProps} agendaCount={3} backlinkCount={1} />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute(
      'aria-label',
      'Wednesday, January 15, 2025, 3 agenda items, 1 reference',
    )
  })

  it('#1730: aria-label omits a count category that is zero', () => {
    render(<MonthlyDayCell {...defaultProps} agendaCount={1} backlinkCount={0} />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute('aria-label', 'Wednesday, January 15, 2025, 1 agenda item')
  })

  it('#1730: aria-label is the bare date when there are no counts', () => {
    render(<MonthlyDayCell {...defaultProps} agendaCount={0} backlinkCount={0} />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute('aria-label', 'Wednesday, January 15, 2025')
  })

  describe('a day with a journal page (#7592)', () => {
    const written = { ...defaultProps, entry: makeEntry('2025-01-15', 'PAGE_15') }

    it('carries a square mark on the line of its number', () => {
      render(<MonthlyDayCell {...written} />)
      const mark = screen.getByTestId('day-has-page')
      expect(mark).toHaveClass('rounded-[1px]', 'bg-foreground/60')
      expect(mark).toHaveAttribute('aria-hidden', 'true')
      expect(mark.parentElement).toHaveTextContent('15')
    })

    it('says so after the date and before the counts', () => {
      render(<MonthlyDayCell {...written} agendaCount={3} backlinkCount={1} />)
      expect(screen.getByRole('gridcell')).toHaveAccessibleName(
        'Wednesday, January 15, 2025, has notes, 3 agenda items, 1 reference',
      )
    })

    it('a day without one has no mark', () => {
      render(<MonthlyDayCell {...defaultProps} agendaCount={3} />)
      expect(screen.queryByTestId('day-has-page')).not.toBeInTheDocument()
    })
  })

  it('has tabIndex 0 for current month', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute('tabindex', '0')
  })

  it('has tabIndex -1 for adjacent month', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute('tabindex', '-1')
  })

  // The cell itself keeps a >=44px coarse-pointer floor. #7040: the floor
  // fits the date and its count line, so a week without counts is as tall as the rest.
  it('cell meets the 44px coarse-pointer minimum height', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    const cell = screen.getByRole('gridcell')
    expect(cell.className).toContain('coarse:min-h-16')
  })

  // Roving tabindex — MonthlyView passes an explicit tabIndex so only
  // one in-month cell is a tab stop. The prop overrides the default for
  // in-month cells; adjacent-month cells stay inert (-1) regardless.
  it('honours an explicit roving tabIndex for an in-month cell', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth tabIndex={-1} />)
    expect(screen.getByRole('gridcell')).toHaveAttribute('tabindex', '-1')
  })

  it('roving tabIndex=0 makes the in-month cell the tab stop', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth tabIndex={0} />)
    expect(screen.getByRole('gridcell')).toHaveAttribute('tabindex', '0')
  })

  it('adjacent-month cell stays -1 even when a roving tabIndex is supplied', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} tabIndex={0} />)
    expect(screen.getByRole('gridcell')).toHaveAttribute('tabindex', '-1')
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <div role="grid">
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test wrapper; row role mirrors MonthlyView's grid inside role="grid" */}
        <div role="row">
          <MonthlyDayCell {...defaultProps} entry={makeEntry('2025-01-15', 'PAGE_15')} />
        </div>
      </div>,
    )
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('has no a11y violations when gridcell is focused', async () => {
    const { container } = render(
      <div role="grid">
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test wrapper; row role mirrors MonthlyView's grid inside role="grid" */}
        <div role="row">
          <MonthlyDayCell {...defaultProps} />
        </div>
      </div>,
    )
    const cell = screen.getByRole('gridcell')
    cell.focus()
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})
