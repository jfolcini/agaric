/**
 * Tests for the Calendar component.
 *
 * Validates:
 *  - displayName is set
 *  - Renders the calendar with data-slot
 *  - Ref forwarding
 *  - a11y compliance via axe audit
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { Calendar, type CalendarPicker, YEAR_PICKER_SPAN } from '@/components/ui/calendar'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { SWIPE_MIN_DISTANCE } from '@/hooks/useSwipeSteps'
import { i18n } from '@/lib/i18n'
import { loadLocale } from '@/lib/i18n/set-locale'

/** Helper: querySelector that throws on null. */
function q(container: HTMLElement, selector: string): Element {
  const el = container.querySelector(selector)
  if (!el) throw new Error(`Element not found: ${selector}`)
  return el
}

describe('Calendar', () => {
  it('has displayName', () => {
    expect(Calendar.displayName).toBe('Calendar')
  })

  it('renders with data-slot="calendar"', () => {
    const { container } = render(<Calendar />)
    const el = q(container, '[data-slot="calendar"]')
    expect(el).toBeInTheDocument()
  })

  it('renders the DayPicker inside', () => {
    const { container } = render(<Calendar />)
    const rdp = container.querySelector('.rdp')
    expect(rdp).toBeInTheDocument()
  })

  it('forwards ref', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(<Calendar ref={ref} />)
    expect(ref.current).toBeInstanceOf(HTMLDivElement)
    expect(ref.current?.getAttribute('data-slot')).toBe('calendar')
  })

  it('applies custom className to the DayPicker', () => {
    const { container } = render(<Calendar className="my-custom" />)
    const rdp = q(container, '.rdp')
    expect(rdp.className).toContain('my-custom')
    expect(rdp.className).toContain('p-3')
  })

  it('has no a11y violations', async () => {
    const { container } = render(<Calendar />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // A day that is BOTH today and selected used to receive `today`'s
  // accent fill and `selected`'s primary fill at equal specificity, so the
  // winner depended on Tailwind's generated source order (non-deterministic).
  // The fix gates today's accent fill behind `[&:not([aria-selected])]:` and
  // expresses "today" via an always-on ring, so the selected/primary fill is
  // the deterministic winner and the today cue never competes for the
  // background.
  //
  // In react-day-picker v10 the `Day` component renders the `<td>` cell and
  // sets `aria-selected` on that SAME `<td>` (not on the inner button). The gate
  // therefore keys off the cell's OWN attribute (`:not([aria-selected])`), NOT a
  // descendant `:has([aria-selected])` — the latter never matches (the attribute
  // is on the cell itself) and would leave `bg-accent` applying on a
  // selected-today cell, reintroducing the collision.
  //
  // These tests assert the RUNTIME resolution of the gate — the cell's
  // real `aria-selected` state and how the `:not([aria-selected])` selector
  // resolves against it via `td.matches()`. The earlier purely-decorative
  // substring checks (`bg-primary`, `ring-2`, `text-primary-foreground`, …)
  // were dropped: jsdom does not resolve Tailwind variants, so those lines
  // only re-stated the source className; which fill actually PAINTS is a CSS
  // cascade concern for the visual/e2e layer. Two class assertions are KEPT
  // as load-bearing companions of the runtime check, not as paint checks:
  // the gated token must EXIST on the cell (else `td.matches(gate)` proves
  // nothing about the component) and no bare, un-gated `bg-accent` may come
  // from the `today` modifier (the exact #1563 regression).
  describe('today + selected styling is deterministic (#1563)', () => {
    /** The cell (`<td>`) for today's day-of-month in the rendered grid. */
    function todayCell(container: HTMLElement): Element {
      // The `today` modifier is what we are validating, and it always renders
      // the `ring-foreground` cue — so the today cell is the one carrying that
      // ring. This is a more robust locator than matching the day-of-month
      // number (which can also appear in an adjacent month's overflow row).
      const td = Array.from(container.querySelectorAll('td')).find((cell) =>
        cell.className.includes('ring-foreground'),
      )
      if (!td) throw new Error('today cell not found')
      return td
    }

    /**
     * The arbitrary-variant selector that gates the today accent, as a bare CSS
     * selector applicable to the cell itself (Tailwind compiles `[&:not(...)]:`
     * to `.<class>:not(...)`, i.e. the `&` is the element carrying the class).
     */
    const ACCENT_GATE = ':not([aria-selected])'

    it('marks today-and-selected so the accent gate excludes it (aria-selected)', () => {
      const today = new Date()
      const { container } = render(<Calendar mode="single" selected={today} defaultMonth={today} />)
      const td = todayCell(container)

      // The cell itself carries `aria-selected` in react-day-picker v10.
      expect(td.getAttribute('aria-selected')).toBe('true')

      // The gated accent token exists on the cell (companion of the runtime
      // check below — without it the gate resolution proves nothing about
      // this component's classes)...
      expect(td.className).toContain(`[&${ACCENT_GATE}]:bg-accent`)
      // ...and RUNTIME check of the gate: on a selected cell
      // `:not([aria-selected])` must NOT match, so today's gated `bg-accent`
      // is excluded and the selected/primary fill is the deterministic winner.
      expect(td.matches(ACCENT_GATE)).toBe(false)

      // The old ungated `today: 'bg-accent ...'` token must be gone — no bare
      // `bg-accent` outside a gated/variant form (the regression).
      expect(td.className).not.toMatch(/(?<![\]:])\bbg-accent\b/)
    })

    it('leaves today unselected so the accent gate includes it (aria-selected)', () => {
      const today = new Date()
      const { container } = render(<Calendar mode="single" defaultMonth={today} />)
      const td = todayCell(container)

      // Not selected → cell has no aria-selected attribute.
      expect(td.getAttribute('aria-selected')).toBeNull()

      // Gated accent token exists, and RUNTIME check: `:not([aria-selected])`
      // matches an unselected cell, so today's gated accent fill is active.
      expect(td.className).toContain(`[&${ACCENT_GATE}]:bg-accent`)
      expect(td.matches(ACCENT_GATE)).toBe(true)
    })

    it('has no a11y violations with a selected today', async () => {
      const today = new Date()
      const { container } = render(<Calendar mode="single" selected={today} defaultMonth={today} />)
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('month and year pickers', () => {
    const JUNE_2025 = new Date(2025, 5, 15)

    it('the month name opens a month grid, and a pick shows that month', async () => {
      const user = userEvent.setup()
      render(<Calendar mode="single" defaultMonth={JUNE_2025} />)

      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      const months = within(screen.getByRole('group', { name: 'Choose month' }))
      expect(months.getAllByRole('button')).toHaveLength(12)
      expect(months.getByRole('button', { name: 'Jun' })).toHaveAttribute('aria-current', 'true')
      expect(screen.queryByRole('button', { name: /next month/i })).not.toBeInTheDocument()

      await user.click(months.getByRole('button', { name: 'Mar' }))
      expect(screen.queryByRole('group', { name: 'Choose month' })).not.toBeInTheDocument()
      expect(screen.getByRole('grid', { name: 'March 2025' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'March · Choose month' })).toHaveFocus()
    })

    it('the year lists 50 years either side of this one, and a pick keeps the month', async () => {
      const user = userEvent.setup()
      const thisYear = new Date().getFullYear()
      render(<Calendar mode="single" defaultMonth={JUNE_2025} />)

      await user.click(screen.getByRole('button', { name: '2025 · Choose year' }))
      const years = within(screen.getByRole('group', { name: 'Choose year' }))
      const labels = years.getAllByRole('button').map((b) => b.textContent)
      expect(labels).toHaveLength(2 * YEAR_PICKER_SPAN + 1)
      expect(labels[0]).toBe(String(thisYear - YEAR_PICKER_SPAN))
      expect(labels.at(-1)).toBe(String(thisYear + YEAR_PICKER_SPAN))
      expect(years.getByRole('button', { name: '2025' })).toHaveAttribute('aria-current', 'true')

      await user.click(years.getByRole('button', { name: String(thisYear + YEAR_PICKER_SPAN) }))
      expect(
        screen.getByRole('grid', { name: `June ${thisYear + YEAR_PICKER_SPAN}` }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: `${thisYear + YEAR_PICKER_SPAN} · Choose year` }),
      ).toHaveFocus()
    })

    it('pressing the open picker’s caption button again goes back to the days', async () => {
      const user = userEvent.setup()
      render(<Calendar mode="single" defaultMonth={JUNE_2025} />)
      const yearButton = screen.getByRole('button', { name: '2025 · Choose year' })

      await user.click(yearButton)
      expect(yearButton).toHaveAttribute('aria-expanded', 'true')
      await user.click(yearButton)
      expect(yearButton).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('group', { name: 'Choose year' })).not.toBeInTheDocument()
      expect(screen.getByRole('grid', { name: 'June 2025' })).toBeInTheDocument()
    })

    // What the caption acts on is the month on screen, not the one the
    // calendar opened on.
    it('starts from the displayed month after paging', async () => {
      const user = userEvent.setup()
      render(<Calendar mode="single" defaultMonth={JUNE_2025} />)

      await user.click(screen.getByRole('button', { name: /next month/i }))
      await user.click(screen.getByRole('button', { name: 'July · Choose month' }))
      const months = within(screen.getByRole('group', { name: 'Choose month' }))
      expect(months.getByRole('button', { name: 'Jul' })).toHaveAttribute('aria-current', 'true')
    })

    it('reports a picked month through onMonthChange when the month is controlled', async () => {
      const user = userEvent.setup()
      const onMonthChange = vi.fn<(month: Date) => void>()
      render(<Calendar mode="single" month={JUNE_2025} onMonthChange={onMonthChange} />)

      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      await user.click(screen.getByRole('button', { name: 'Aug' }))

      expect(onMonthChange).toHaveBeenCalledTimes(1)
      expect(onMonthChange.mock.calls[0]?.[0]).toEqual(new Date(2025, 7, 1))
    })

    it('reports the open picker through onPickerChange, and null once it goes', async () => {
      const user = userEvent.setup()
      const onPickerChange = vi.fn<(picker: CalendarPicker | null) => void>()
      render(<Calendar mode="single" defaultMonth={JUNE_2025} onPickerChange={onPickerChange} />)

      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      await user.click(screen.getByRole('button', { name: '2025 · Choose year' }))
      await user.click(screen.getByRole('button', { name: '2025 · Choose year' }))
      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      await user.click(screen.getByRole('button', { name: 'Mar' }))

      expect(onPickerChange.mock.calls).toEqual([['months'], ['years'], [null], ['months'], [null]])
    })

    it.each([
      ['June · Choose month', 'Jun', 'Aug', 'Sep', 'Jan', 'Dec'],
      ['2025 · Choose year', '2025', '2028', '2029', '1975', '2075'],
    ])(
      '%s opens on the one shown, and the arrow keys go between them',
      async (button, shown, downAndLeft, right, first, last) => {
        vi.useFakeTimers({ shouldAdvanceTime: true, now: JUNE_2025 })
        onTestFinished(() => {
          vi.useRealTimers()
        })
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        const { container } = render(<Calendar mode="single" defaultMonth={JUNE_2025} />)
        await user.click(screen.getByRole('button', { name: button }))
        const pick = (name: string) => screen.getByRole('button', { name })
        expect(pick(shown)).toHaveFocus()
        expect(container.querySelectorAll('fieldset button[tabindex="0"]')).toHaveLength(1)

        await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{ArrowLeft}')
        expect(pick(downAndLeft)).toHaveFocus()
        await user.keyboard('{ArrowRight}')
        expect(pick(right)).toHaveFocus()
        await user.keyboard('{Home}{ArrowLeft}')
        expect(pick(first)).toHaveFocus()
        await user.keyboard('{End}{ArrowDown}')
        expect(pick(last)).toHaveFocus()
      },
    )

    it('Escape goes back to the days and to the month’s name, and the popover stays open', async () => {
      const user = userEvent.setup()
      render(
        <Popover defaultOpen>
          <PopoverContent aria-label="Date">
            <Calendar mode="single" defaultMonth={JUNE_2025} />
          </PopoverContent>
        </Popover>,
      )
      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('group', { name: 'Choose month' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'June · Choose month' })).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Date' })).not.toBeInTheDocument()
    })

    it('has no a11y violations with either picker open', async () => {
      const user = userEvent.setup()
      const { container } = render(<Calendar mode="single" defaultMonth={JUNE_2025} />)

      await user.click(screen.getByRole('button', { name: 'June · Choose month' }))
      expect(await axe(container)).toHaveNoViolations()
      await user.click(screen.getByRole('button', { name: '2025 · Choose year' }))
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  describe('swipe paging', () => {
    /** A one-finger drag over `el` from (200, 100), by (dx, dy). */
    function swipe(el: Element, dx: number, dy = 0): void {
      fireEvent.touchStart(el, { touches: [{ clientX: 200, clientY: 100 }] })
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: 200 + dx, clientY: 100 + dy }] })
    }

    function renderJune() {
      render(<Calendar mode="single" defaultMonth={new Date(2025, 5, 1)} />)
      return screen.getByRole('grid')
    }

    it('a left swipe shows the next month, a right swipe the previous one', () => {
      const grid = renderJune()

      swipe(grid, -(SWIPE_MIN_DISTANCE + 10))
      expect(screen.getByRole('grid')).toHaveAccessibleName('July 2025')
      swipe(screen.getByRole('grid'), SWIPE_MIN_DISTANCE + 10)
      swipe(screen.getByRole('grid'), SWIPE_MIN_DISTANCE + 10)
      expect(screen.getByRole('grid')).toHaveAccessibleName('May 2025')
    })

    it('a short or mostly vertical drag does not page', () => {
      const grid = renderJune()

      swipe(grid, -(SWIPE_MIN_DISTANCE - 1))
      swipe(grid, -80, 60)
      expect(screen.getByRole('grid')).toHaveAccessibleName('June 2025')
    })

    it('a pinch does not page', () => {
      const grid = renderJune()

      fireEvent.touchStart(grid, {
        touches: [
          { clientX: 200, clientY: 100 },
          { clientX: 260, clientY: 100 },
        ],
      })
      fireEvent.touchEnd(grid, { changedTouches: [{ clientX: 100, clientY: 100 }] })
      expect(screen.getByRole('grid')).toHaveAccessibleName('June 2025')
    })
  })

  describe('in German', () => {
    beforeEach(async () => {
      await loadLocale('de')
      await i18n.changeLanguage('de')
    })
    afterEach(async () => {
      await i18n.changeLanguage('en')
    })

    it('names the month, the weekdays, the days and its buttons in German', async () => {
      const day = new Date(2027, 4, 4)
      const { container } = render(
        <Calendar
          mode="single"
          today={day}
          selected={day}
          month={day}
          weekStartsOn={0}
          showWeekNumber
        />,
      )
      expect([...container.querySelectorAll('[scope="col"]')].map((th) => th.textContent)).toEqual([
        '',
        'So',
        'Mo',
        'Di',
        'Mi',
        'Do',
        'Fr',
        'Sa',
      ])
      for (const name of [
        'Heute, Dienstag, 4. Mai 2027, ausgewählt',
        'Mittwoch, 5. Mai 2027',
        'Mai · Monat wählen',
        'Zum vorigen Monat',
        'Zum nächsten Monat',
      ]) {
        expect(screen.getByRole('button', { name })).toBeInTheDocument()
      }
      expect(screen.getByRole('rowheader', { name: 'Woche 18' })).toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: 'Mai · Monat wählen' }))
      const months = within(screen.getByRole('group', { name: 'Monat wählen' }))
      expect(months.getByRole('button', { name: 'Dez' })).toBeInTheDocument()
    })

    it('counts the weeks around New Year as Germans do', () => {
      const { container } = render(
        <Calendar month={new Date(2027, 0, 1)} weekStartsOn={1} showWeekNumber />,
      )
      const weeks = [...container.querySelectorAll('[scope="row"]')].map((th) => th.textContent)
      expect(weeks).toEqual(['53', '01', '02', '03', '04'])
    })
  })

  describe('week numbers', () => {
    it('renders week numbers as clickable buttons when onWeekNumberClick provided', () => {
      render(
        <Calendar
          mode="single"
          defaultMonth={new Date(2026, 2, 1)}
          showWeekNumber
          weekStartsOn={1}
          onWeekNumberClick={vi.fn()}
        />,
      )
      const weekBtns = screen.getAllByRole('button', { name: /go to week \d+/i })
      expect(weekBtns.length).toBeGreaterThanOrEqual(4)
      // The number alone is 16 px tall.
      expect(weekBtns[0]).toHaveClass('touch-hit-area')
    })

    it('fires onWeekNumberClick with the week number and its dates', async () => {
      const user = userEvent.setup()
      const onWeekNumberClick = vi.fn()
      render(
        <Calendar
          mode="single"
          defaultMonth={new Date(2026, 2, 1)}
          showWeekNumber
          weekStartsOn={1}
          onWeekNumberClick={onWeekNumberClick}
        />,
      )
      const weekBtns = screen.getAllByRole('button', { name: /go to week \d+/i })
      await user.click(weekBtns[0] as HTMLElement)

      expect(onWeekNumberClick).toHaveBeenCalledTimes(1)
      expect(typeof onWeekNumberClick.mock.calls[0]?.[0]).toBe('number')
      expect(Array.isArray(onWeekNumberClick.mock.calls[0]?.[1])).toBe(true)
    })
  })

  // The `day` accent gate. In react-day-picker v10 the Day component
  // renders the <td> cell and sets `aria-selected` on that SAME <td> — not on
  // the inner DayButton. The old base class keyed the accent off a DESCENDANT
  // match (`:has([aria-selected])`), which can never fire because the attribute
  // lives on the cell itself. Consolidated here from the former
  // src/components/ui/calendar.test.tsx (which sat outside __tests__/).
  describe('day accent gate (#1793)', () => {
    // A fixed, deterministic selected day so the grid always contains a cell
    // carrying `aria-selected`. Mid-month keeps it off any outside-day edge.
    const SELECTED = new Date(2026, 5, 15) // 2026-06-15

    function renderCalendarWithSelectedDay() {
      return render(<Calendar mode="single" selected={SELECTED} defaultMonth={SELECTED} />)
    }

    function getSelectedCell(container: HTMLElement): HTMLTableCellElement {
      const cell = container.querySelector('td[aria-selected]')
      expect(cell).not.toBeNull()
      return cell as HTMLTableCellElement
    }

    it('places aria-selected on the <td> cell itself, not on a descendant', () => {
      const { container } = renderCalendarWithSelectedDay()
      const cell = getSelectedCell(container)

      expect(cell.tagName).toBe('TD')
      expect(cell.matches('[aria-selected]')).toBe(true)
      expect(cell.querySelector('[aria-selected]')).toBeNull()
    })

    it('the own-attribute selector resolves while the old descendant selector does not', () => {
      const { container } = renderCalendarWithSelectedDay()
      const cell = getSelectedCell(container)

      expect(cell.matches('[aria-selected]')).toBe(true)
      expect(container.querySelector('td[aria-selected]')).toBe(cell)

      expect(cell.matches(':has([aria-selected])')).toBe(false)
      expect(container.querySelector('td:has([aria-selected])')).toBeNull()
    })

    it('keys the day base class off the own-attribute predicate', () => {
      const { container } = renderCalendarWithSelectedDay()
      const cell = getSelectedCell(container)

      expect(cell.className).toContain('[&[aria-selected]]:bg-accent')
      expect(cell.className).not.toContain('[&:has([aria-selected])]:bg-accent')
    })

    it('has no a11y violations with a selected day', async () => {
      const { container } = renderCalendarWithSelectedDay()
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })
  })
})
