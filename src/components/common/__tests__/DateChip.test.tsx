/**
 * Tests for DateChip, the one drawing of a due or a scheduled date.
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { DateChip } from '@/components/common/DateChip'
import { formatCompactDate, formatDate, formatFullDate, getTodayString } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { loadLocale } from '@/lib/i18n/set-locale'

function dayFromToday(offset: number): string {
  const d = new Date(`${getTodayString()}T00:00:00`)
  d.setDate(d.getDate() + offset)
  return formatDate(d)
}

function chipOf(container: HTMLElement): HTMLElement {
  const chip = container.querySelector<HTMLElement>('[data-date-kind]')
  if (!chip) throw new Error('no date chip rendered')
  return chip
}

describe('DateChip — the words near today (#7590)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // A Wednesday.
    vi.setSystemTime(new Date('2026-11-25T12:00:00'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await i18n.changeLanguage('en')
  })

  const DAYS = ['11-16', '11-23', '11-24', '11-25', '11-26', '11-27', '12-01', '12-02'] as const

  it.each([
    [
      'en' as const,
      ['9d ago', '2d ago', 'Yesterday', 'Today', 'Tomorrow', 'Friday', 'Tuesday', 'Dec 2'],
    ],
    [
      'de' as const,
      [
        'Vor 9 Tagen',
        'Vor 2 Tagen',
        'Gestern',
        'Heute',
        'Morgen',
        'Freitag',
        'Dienstag',
        '2. Dez.',
      ],
    ],
  ])('says each day at the boundaries (%s)', async (lng, expected) => {
    await loadLocale(lng)
    await i18n.changeLanguage(lng)
    for (const kind of ['due', 'scheduled'] as const) {
      const words = DAYS.map((day) => {
        const { container, unmount } = render(<DateChip kind={kind} date={`2026-${day}`} />)
        const text = container.querySelector('time')?.textContent
        unmount()
        return text
      })
      expect(words, kind).toEqual(expected)
    }
  })

  it("a closed task's passed date is its day, not how late it is", () => {
    const { container, rerender } = render(<DateChip kind="due" closed date="2026-11-16" />)
    expect(container.querySelector('time')).toHaveTextContent('Nov 16')
    rerender(<DateChip kind="scheduled" closed date="2026-11-16" />)
    expect(container.querySelector('time')).toHaveTextContent('Nov 16')
  })

  it('moves on at midnight, its colour with its words', () => {
    vi.setSystemTime(new Date('2026-11-25T23:59:30'))
    const { container } = render(<DateChip kind="due" date="2026-11-25" />)
    expect(container.querySelector('time')).toHaveTextContent('Today')
    act(() => void vi.advanceTimersByTime(60_000))
    expect(container.querySelector('time')).toHaveTextContent('Yesterday')
    expect(chipOf(container)).toHaveClass('bg-alert-error')
  })

  it.each([
    ['2026-11-16', '9d ago, Due Monday, November 16, 2026'],
    ['2026-11-25', 'Today, Due Wednesday, November 25, 2026'],
    // The date says the weekday itself.
    ['2026-11-27', 'Due Friday, November 27, 2026'],
    ['2026-12-02', 'Dec 2, Due Wednesday, December 2, 2026'],
  ])('its name opens with what it shows and holds the full date (%s)', (date, name) => {
    render(<DateChip kind="due" date={date} onClick={() => undefined} />)
    expect(screen.getByRole('button')).toHaveAccessibleName(name)
  })

  it('shows a date it cannot read as it is', () => {
    const { container } = render(<DateChip kind="due" date="not-a-date" />)
    expect(chipOf(container)).toHaveTextContent('not-a-datenot-a-date')
  })

  it('shows the full date in a tooltip', async () => {
    vi.useRealTimers()
    render(<DateChip kind="scheduled" date="2099-06-16" onClick={() => undefined} />)
    await userEvent.setup().hover(screen.getByRole('button'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Scheduled Tuesday, June 16, 2099')
  })
})

describe('DateChip', () => {
  it('a due date carries the flag, a scheduled date the calendar clock', () => {
    const { container } = render(
      <>
        <DateChip kind="due" date="2099-06-15" />
        <DateChip kind="scheduled" date="2099-06-16" />
      </>,
    )
    const due = container.querySelector('[data-date-kind="due"]')
    const scheduled = container.querySelector('[data-date-kind="scheduled"]')
    expect(due?.querySelector('svg')).toHaveClass('lucide-flag')
    expect(scheduled?.querySelector('svg')).toHaveClass('lucide-calendar-clock')
    expect(due).toHaveClass('due-date-chip')
    expect(scheduled).toHaveClass('scheduled-chip')
  })

  it('names itself by kind and shows the compact date', () => {
    const { container } = render(
      <>
        <DateChip kind="due" date="2099-06-15" />
        <DateChip kind="scheduled" date="2099-06-16" />
      </>,
    )
    const [due, scheduled] = [...container.querySelectorAll<HTMLElement>('[data-date-kind]')]
    expect(due).toHaveTextContent(formatCompactDate('2099-06-15'))
    expect(due).toHaveTextContent(
      t('block.dueDate', { date: formatFullDate(new Date('2099-06-15T00:00')) }),
    )
    expect(scheduled).toHaveTextContent(
      t('block.scheduledDate', { date: formatFullDate(new Date('2099-06-16T00:00')) }),
    )
  })

  it('a due date is red once past, amber today and neutral later', () => {
    const fills = [-1, 0, 1].map((offset) => {
      const { container, unmount } = render(<DateChip kind="due" date={dayFromToday(offset)} />)
      const classes = chipOf(container).className
      unmount()
      return classes
    })
    expect(fills[0]).toContain('bg-alert-error text-alert-error-foreground')
    expect(fills[1]).toContain('bg-date-due text-date-due-foreground')
    expect(fills[2]).toContain('bg-secondary text-secondary-foreground')
  })

  it('an overdue date says so by a solid flag, not by its colour alone', () => {
    const { container, rerender } = render(<DateChip kind="due" date={dayFromToday(-1)} />)
    expect(chipOf(container).querySelector('svg')).toHaveAttribute('fill', 'currentColor')
    rerender(<DateChip kind="due" date={dayFromToday(0)} />)
    expect(chipOf(container).querySelector('svg')).toHaveAttribute('fill', 'none')
  })

  it("a closed task's date is neutral and its flag an outline, whatever its day", () => {
    for (const offset of [-1, 0]) {
      const { container, unmount } = render(
        <DateChip kind="due" closed date={dayFromToday(offset)} />,
      )
      const chip = chipOf(container)
      expect(chip.className).toContain('bg-secondary text-secondary-foreground')
      expect(chip.querySelector('svg')).toHaveAttribute('fill', 'none')
      unmount()
    }
  })

  it('a scheduled date is neutral whatever its day', () => {
    for (const offset of [-1, 0, 1]) {
      const { container, unmount } = render(
        <DateChip kind="scheduled" date={dayFromToday(offset)} />,
      )
      expect(chipOf(container)).toHaveClass('bg-secondary', 'text-secondary-foreground')
      expect(chipOf(container).querySelector('svg')).toHaveAttribute('fill', 'none')
      unmount()
    }
  })

  it('is a button only when it is given something to do', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const { container, rerender } = render(<DateChip kind="due" date="2099-06-15" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(chipOf(container)).not.toHaveClass('touch-hit-area')

    rerender(<DateChip kind="due" date="2099-06-15" onClick={onClick} />)
    const button = screen.getByRole('button', {
      name: new RegExp(t('block.dueDate', { date: formatFullDate(new Date('2099-06-15T00:00')) })),
    })
    // The 44 px target is the invisible hit area, never the painted chip.
    expect(button).toHaveClass('touch-hit-area')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("a count keeps its kind: the glyph and the kind colour, with the caller's words", () => {
    const { container } = render(
      <DateChip kind="due" aria-label="4 Due items" onClick={vi.fn()}>
        4 Due
      </DateChip>,
    )
    const chip = chipOf(container)
    expect(chip).toHaveAccessibleName('4 Due items')
    expect(chip).toHaveTextContent('4 Due')
    expect(chip.querySelector('svg')).toHaveClass('lucide-flag')
    expect(chip).toHaveClass('bg-date-due', 'text-date-due-foreground')
  })

  it('has no a11y violations, as text and as a button', async () => {
    const { container } = render(
      <p>
        <DateChip kind="due" date="2099-06-15" />
        <DateChip kind="scheduled" date="2099-06-16" onClick={vi.fn()} />
      </p>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
