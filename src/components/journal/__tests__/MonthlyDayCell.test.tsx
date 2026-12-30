/**
 * Tests for MonthlyDayCell component.
 *
 * Validates:
 *  1. Renders date number
 *  2. Shows today highlight (an ink disc)
 *  3. Adjacent month cell dims its content (not the cell) and takes a dropped task
 *  4. Calls onNavigateToDate on click for current month
 *  5. Does NOT call onNavigateToDate for adjacent month
 *  6. Keyboard: Enter/Space triggers navigation
 *  7. Shows count dots when counts > 0
 *  8. Has aria-label with full date
 *  9. Has tabIndex 0 for current month, none for adjacent
 *  10. Marks a day that has a journal page
 *  11. In a wide cell: the first words, two tasks, and the dots of what is not written
 *  12. A task ticks and has its row's menu with a mouse, and is a picture on a touch screen
 *  13. axe audit
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { dragToTarget, putUnderPointer, releasePointer } from '@/__tests__/helpers/pointer-drag'
import { MonthlyDayCell, type MonthTask } from '@/components/journal/MonthlyDayCell'
import { RescheduleDragSourceProvider } from '@/components/journal/RescheduleDragSourceProvider'
import type { DayEntry } from '@/lib/date-utils'
import { i18n } from '@/lib/i18n'

const device = vi.hoisted(() => ({ touch: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))

const setRowTaskState = vi.hoisted(() => vi.fn(async () => {}))
const setRowTaskDates = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/hooks/block-value-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/block-value-write')>()),
  setRowTaskState,
  setRowTaskDates,
}))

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
    device.touch = false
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

  it('adjacent month cell dims its content, keeps its background, and takes a dropped task', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} />)
    const cell = screen.getByRole('gridcell')
    // Dimming the cell itself lets the grid's `bg-border` show through as a grey slab.
    expect(cell).not.toHaveClass('opacity-80')
    expect(cell).toHaveClass('[&>*]:opacity-80', 'contrast-more:[&>*]:opacity-100')
    expect(cell).toHaveClass('bg-background')
    expect(cell).toHaveAttribute('data-drop-date', '2025-01-15')
    // It would hide the cell from the pointer that carries a task.
    expect(cell).not.toHaveClass('pointer-events-none')
  })

  it('lists as many tasks as it has lines for, and counts the rest', () => {
    const placed = (id: string) => ({
      placed: { task: makeBlock({ id }), fields: [] },
      text: `Task ${id}`,
      late: false,
      pageTitle: '',
    })
    const detail = {
      firstBlock: undefined,
      tasks: ['1', '2', '3', '4'].map(placed),
      projected: [],
      otherCounts: {},
    }
    const { rerender } = render(<MonthlyDayCell {...defaultProps} detail={detail} taskLines={3} />)
    expect(screen.getAllByText(/^Task \d$/)).toHaveLength(3)
    expect(screen.getByText('1 more')).toBeInTheDocument()
    rerender(<MonthlyDayCell {...defaultProps} detail={detail} taskLines={4} />)
    expect(screen.getAllByText(/^Task \d$/)).toHaveLength(4)
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument()
  })

  it('says and marks no notes on a day that nothing is written on', () => {
    const entry = { ...makeEntry('2025-01-15'), pageId: 'PAGE' }
    const { rerender } = render(<MonthlyDayCell {...defaultProps} entry={entry} />)
    expect(screen.getByRole('gridcell')).toHaveAccessibleName(/has notes$/)
    expect(screen.getByTestId('day-has-page')).toBeInTheDocument()
    rerender(<MonthlyDayCell {...defaultProps} entry={entry} isBlank />)
    expect(screen.getByRole('gridcell')).toHaveAccessibleName('Wednesday, January 15, 2025')
    expect(screen.queryByTestId('day-has-page')).not.toBeInTheDocument()
  })

  it('current month cell does not dim its content', () => {
    render(<MonthlyDayCell {...defaultProps} />)
    expect(screen.getByRole('gridcell')).not.toHaveClass('[&>*]:opacity-80')
  })

  it('calls onNavigateToDate on click for current month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(<MonthlyDayCell {...defaultProps} onNavigateToDate={onNavigateToDate} />)

    await user.click(screen.getByRole('gridcell'))
    expect(onNavigateToDate).toHaveBeenCalledWith('2025-01-15')
  })

  it('calls onNavigateToDate on click for adjacent month', async () => {
    const user = userEvent.setup()
    const onNavigateToDate = vi.fn()
    render(
      <MonthlyDayCell
        {...defaultProps}
        isCurrentMonth={false}
        onNavigateToDate={onNavigateToDate}
      />,
    )

    await user.click(screen.getByRole('gridcell'))
    expect(onNavigateToDate).toHaveBeenCalledWith('2025-01-15')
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
    expect(cell).toHaveAttribute('aria-label', 'Wednesday, January 15, 2025')
  })

  it('#4555: aria-label full date is written as the app language writes one', async () => {
    await i18n.changeLanguage('es')
    try {
      render(<MonthlyDayCell {...defaultProps} />)
      const cell = screen.getByRole('gridcell')
      expect(cell).toHaveAttribute('aria-label', 'miércoles, 15 de enero de 2025')
    } finally {
      await i18n.changeLanguage('en')
    }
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

  describe('a wide cell writes out the day (#7592)', () => {
    const written = { ...defaultProps, entry: makeEntry('2025-01-15', 'PAGE_15') }
    const note = { id: 'NOTE', text: 'Walked to the lake' }
    const placed = (n: number, state = 'TODO') => ({
      task: makeBlock({ id: `T${n}`, page_id: 'INBOX', todo_state: state, due_date: '2025-01-15' }),
      fields: ['due_date' as const],
    })
    const task = (n: number, over: Partial<MonthTask> = {}): MonthTask => ({
      placed: placed(n),
      text: `Task ${n}`,
      late: false,
      pageTitle: 'Inbox',
      ...over,
    })
    const cell = () => screen.getByRole('gridcell')
    const DATE = 'Wednesday, January 15, 2025'

    it('keeps the mark on a page whose first block has no words', () => {
      render(
        <MonthlyDayCell
          {...written}
          detail={{ firstBlock: { id: 'N', text: ' ' }, tasks: [], projected: [], otherCounts: {} }}
        />,
      )
      expect(screen.getByTestId('day-has-page')).toBeInTheDocument()
      expect(cell()).toHaveTextContent(/^15$/)
      expect(cell()).toHaveAccessibleName(`${DATE}, has notes`)
    })

    it('shows up to three lines of the first words in place of the mark', () => {
      render(
        <MonthlyDayCell
          {...written}
          detail={{ firstBlock: note, tasks: [], projected: [], otherCounts: {} }}
        />,
      )
      expect(screen.getByText('Walked to the lake')).toHaveClass('line-clamp-3', 'text-xs')
      expect(screen.queryByTestId('day-has-page')).not.toBeInTheDocument()
      expect(cell()).toHaveAccessibleName(`${DATE}, Walked to the lake`)
    })

    it('says no more than the start of a long line in its name', () => {
      const long = 'a'.repeat(200)
      render(
        <MonthlyDayCell
          {...written}
          detail={{
            firstBlock: { id: 'NOTE', text: long },
            tasks: [],
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(cell()).toHaveTextContent(long)
      expect(cell()).toHaveAccessibleName(`${DATE}, ${'a'.repeat(119)}…`)
    })

    it('gives the words one line when the day has a task', () => {
      render(
        <MonthlyDayCell
          {...written}
          agendaCount={1}
          agendaCountsBySource={{ 'column:due_date': 1 }}
          detail={{ firstBlock: note, tasks: [task(1)], projected: [], otherCounts: {} }}
        />,
      )
      expect(screen.getByText('Walked to the lake')).toHaveClass('line-clamp-1')
      expect(screen.getByText('Task 1')).toHaveClass('truncate')
      expect(cell()).toHaveAccessibleName(`${DATE}, Walked to the lake, 1 agenda item`)
    })

    it('writes one task on a day without a page', () => {
      render(
        <MonthlyDayCell
          {...defaultProps}
          detail={{ firstBlock: undefined, tasks: [task(1)], projected: [], otherCounts: {} }}
        />,
      )
      expect(cell()).toHaveTextContent(/^15Task 1$/)
      expect(screen.queryByTestId('day-has-page')).not.toBeInTheDocument()
    })

    it('writes two tasks, and counts the rest', () => {
      const { rerender } = render(
        <MonthlyDayCell
          {...defaultProps}
          detail={{
            firstBlock: undefined,
            tasks: [task(1), task(2)],
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(cell()).toHaveTextContent(/^15Task 1Task 2$/)

      rerender(
        <MonthlyDayCell
          {...defaultProps}
          detail={{
            firstBlock: undefined,
            tasks: [task(1), task(2), task(3), task(4)],
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(cell()).toHaveTextContent(/^15Task 1Task 22 more$/)
    })

    it('writes the repeating tasks to come after the tasks, and counts them with the rest (#8023)', () => {
      const day = (tasks: MonthTask[]) => (
        <MonthlyDayCell
          {...defaultProps}
          agendaCount={tasks.length}
          detail={{
            firstBlock: note,
            tasks,
            projected: [1, 2].map((n) => ({ id: `R${n}`, text: `Repeat ${n}` })),
            otherCounts: {},
          }}
        />
      )
      const { rerender } = render(day([]))
      expect(cell()).toHaveTextContent(/^15Walked to the lakeRepeat 1Repeat 2$/)
      expect(screen.getByText('Walked to the lake')).toHaveClass('line-clamp-1')
      expect(cell()).toHaveAccessibleName(`${DATE}, Walked to the lake, 2 agenda items`)
      expect(screen.getAllByTestId('projected-entry')[0]).toHaveClass('border-dashed')

      rerender(day([task(1)]))
      expect(cell()).toHaveTextContent(/^15Walked to the lakeTask 1Repeat 11 more$/)
      rerender(day([task(1), task(2), task(3)]))
      expect(cell()).toHaveTextContent(/^15Walked to the lakeTask 1Task 23 more$/)
      expect(cell()).toHaveAccessibleName(`${DATE}, Walked to the lake, 5 agenda items`)
    })

    it('marks the task that is lifted, and no other', async () => {
      render(
        <RescheduleDragSourceProvider>
          <MonthlyDayCell
            {...defaultProps}
            detail={{
              firstBlock: undefined,
              tasks: [task(1), task(2)],
              projected: [],
              otherCounts: {},
            }}
          />
        </RescheduleDragSourceProvider>,
      )
      const liftedTasks = () =>
        within(cell())
          .getAllByText(/^Task/)
          .filter((text) => text.closest('[data-lifted]') !== null)
          .map((text) => text.textContent)
      putUnderPointer(cell())
      expect(liftedTasks()).toEqual([])
      await act(async () => dragToTarget(screen.getByText('Task 1'), cell()))
      expect(liftedTasks()).toEqual(['Task 1'])
      await act(async () => releasePointer())
      expect(liftedTasks()).toEqual([])
      // dnd-kit swallows clicks until 50 ms after a drop, and the next test's first would be one.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    })

    it('does not repeat a listed task as the words, but does one behind "more"', () => {
      const tasks = [task(1), task(2), task(3)]
      const { rerender } = render(
        <MonthlyDayCell
          {...written}
          detail={{
            firstBlock: { id: 'T2', text: 'Task 2' },
            tasks,
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(screen.getAllByText('Task 2')).toHaveLength(1)
      expect(screen.getByTestId('day-has-page')).toBeInTheDocument()

      rerender(
        <MonthlyDayCell
          {...written}
          detail={{
            firstBlock: { id: 'T3', text: 'Task 3' },
            tasks,
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(screen.getByText('Task 3')).toHaveClass('line-clamp-1')
    })

    it('writes a late task in the error colour, and only that one', () => {
      render(
        <MonthlyDayCell
          {...defaultProps}
          detail={{
            firstBlock: undefined,
            tasks: [task(1, { late: true }), task(2)],
            projected: [],
            otherCounts: {},
          }}
        />,
      )
      expect(screen.getByText('Task 1')).toHaveClass('text-alert-error-foreground')
      expect(screen.getByText('Task 2')).not.toHaveClass('text-alert-error-foreground')
    })

    const two = {
      firstBlock: undefined,
      tasks: [task(1), task(2, { placed: placed(2, 'DOING') })],
      projected: [],
      otherCounts: {},
    }

    it('ticks a task from its checkbox, which is no tab stop and does not open the day', async () => {
      const user = userEvent.setup()
      render(<MonthlyDayCell {...defaultProps} detail={two} />)
      const box = screen.getByRole('button', { name: /^Task 1/ })
      expect(box).toHaveAttribute('tabindex', '-1')
      expect(screen.getByTestId('task-checkbox-doing')).toBeInTheDocument()

      await user.click(box)
      expect(setRowTaskState).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'T1' }),
        'DONE',
      )
      await user.click(screen.getByText('Task 1'))
      expect(defaultProps.onNavigateToDate).toHaveBeenCalledExactlyOnceWith('2025-01-15')
    })

    it('opens the menu of a task’s row on a right click, and leaves the day closed', async () => {
      const user = userEvent.setup()
      render(<MonthlyDayCell {...defaultProps} detail={two} />)
      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Task 1') })
      await user.click(await screen.findByRole('menuitem', { name: /^Tomorrow/ }))
      expect(setRowTaskDates).toHaveBeenCalledTimes(1)
      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Task 1') })
      act(() => screen.getByRole('menuitem', { name: /^Tomorrow/ }).focus())
      await user.keyboard('{Enter}')
      expect(setRowTaskDates).toHaveBeenCalledTimes(2)
      expect(defaultProps.onNavigateToDate).not.toHaveBeenCalled()
    })

    it("pictures each task's state on a touch screen, with nothing in the cell to focus", () => {
      device.touch = true
      render(<MonthlyDayCell {...defaultProps} detail={two} />)
      expect(screen.getByTestId('task-checkbox-todo').closest('[aria-hidden]')).not.toBeNull()
      expect(screen.getByTestId('task-checkbox-doing')).toBeInTheDocument()
      expect(cell().querySelector('button, input, a, [tabindex]')).toBeNull()
    })

    it('has the dots of dates not written out and of links on the number’s line with their own count', () => {
      render(
        <MonthlyDayCell
          {...defaultProps}
          agendaCount={6}
          agendaCountsBySource={{ 'column:due_date': 4, 'property:birthday': 2 }}
          backlinkCount={1}
          detail={{
            firstBlock: undefined,
            tasks: [task(1)],
            projected: [],
            otherCounts: { 'column:scheduled_date': 1, 'property:birthday': 2 },
          }}
        />,
      )
      const line = screen.getByText('15').parentElement as HTMLElement
      expect(line).toHaveTextContent(/^154$/)
      expect(cell()).toHaveTextContent(/^154Task 1$/)
      expect(line.querySelector('.bg-date-property-foreground')).toBeInTheDocument()
      expect(line.querySelector('.bg-date-scheduled-foreground')).toBeInTheDocument()
      expect(line.querySelector('.bg-muted-foreground')).toBeInTheDocument()
      expect(cell().querySelector('.bg-date-due-foreground')).toBeNull()
      expect(cell()).toHaveAccessibleName(`${DATE}, 6 agenda items, 1 reference`)
    })

    it('dims a neighbouring month’s day, its words and tasks too', () => {
      render(
        <MonthlyDayCell
          {...written}
          isCurrentMonth={false}
          detail={{ firstBlock: note, tasks: [task(1)], projected: [], otherCounts: {} }}
        />,
      )
      expect(cell()).toHaveClass('[&>*]:opacity-80')
      expect(cell()).toHaveTextContent(/^15Walked to the lakeTask 1$/)
    })

    it('has no a11y violations', async () => {
      const { container } = render(
        <div role="grid">
          {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test wrapper; row role mirrors MonthlyView's grid inside role="grid" */}
          <div role="row">
            <MonthlyDayCell
              {...written}
              backlinkCount={1}
              detail={{
                firstBlock: note,
                tasks: [task(1, { late: true }), task(2), task(3)],
                projected: [],
                otherCounts: {},
              }}
            />
          </div>
        </div>,
      )
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  it('has tabIndex 0 for current month', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth />)
    const cell = screen.getByRole('gridcell')
    expect(cell).toHaveAttribute('tabindex', '0')
  })

  it('takes no focus for adjacent month, by a press neither', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} />)
    const cell = screen.getByRole('gridcell')
    expect(cell).not.toHaveAttribute('tabindex')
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

  it('adjacent-month cell takes no focus even when a roving tabIndex is supplied', () => {
    render(<MonthlyDayCell {...defaultProps} isCurrentMonth={false} tabIndex={0} />)
    expect(screen.getByRole('gridcell')).not.toHaveAttribute('tabindex')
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
