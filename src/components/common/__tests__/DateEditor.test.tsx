/**
 * DateEditor: which day each of its controls hands over, and what it says of the
 * text typed into it. The writes are its callers'.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { DateEditor } from '@/components/common/DateEditor'
import { dayFromToday, formatDateDisplay } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { parseISODate } from '@/stores/journal'

const onPick = vi.fn()
const onClear = vi.fn()

const field = () => screen.getByRole('textbox', { name: t('dateChip.inputLabel') })
const parseError = () => screen.queryByText(t('property.dateParseError'))

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('DateEditor', () => {
  it.each([
    ['dateChip.today', '2099-03-11'],
    ['dateChip.tomorrow', '2099-03-12'],
    ['dateChip.nextWeek', '2099-03-16'],
  ])('%s, seen from a Wednesday, picks %s', async (label, day) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 12) })
    const user = userEvent.setup()
    render(<DateEditor value={null} onPick={onPick} />)
    await user.click(screen.getByRole('button', { name: t(label) }))
    expect(onPick.mock.calls).toEqual([[day]])
  })

  it('shows its date in the calendar, and a day picked there is handed over', async () => {
    const user = userEvent.setup()
    const { container } = render(<DateEditor value="2026-05-12" onPick={onPick} />)
    expect(container.querySelector('[data-selected]')).toHaveAttribute('data-day', '2026-05-12')
    const day = container.querySelector('[data-day="2026-05-20"] button')
    if (day === null) throw new Error('May 20 is not in view')
    await user.click(day)
    expect(onPick.mock.calls).toEqual([['2026-05-20']])
  })

  it.each([
    ['its date', '2099-03-20', '2099-03-20'],
    ['today', null, '2099-03-11'],
  ])('the down arrow goes from the field to %s in the calendar', async (_, value, day) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 12) })
    const { container } = render(<DateEditor value={value} onPick={onPick} />)
    await userEvent.setup().type(field(), '{ArrowDown}')
    expect(container.querySelector(`[data-day="${day}"] button`)).toHaveFocus()
  })

  it('takes no press while it may be the second of the double click that opened it', () => {
    vi.useFakeTimers()
    render(<DateEditor value={null} onPick={onPick} />)
    expect(screen.getByTestId('date-editor')).toHaveClass('pointer-events-none')
    act(() => {
      vi.advanceTimersByTime(349)
    })
    expect(screen.getByTestId('date-editor')).toHaveClass('pointer-events-none')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByTestId('date-editor')).not.toHaveClass('pointer-events-none')
  })

  it('takes no day, quick pick or Clear from a second click, which still turns the month', () => {
    const { container } = render(
      <DateEditor value="2026-05-12" onPick={onPick} onClear={onClear} />,
    )
    const day = container.querySelector('[data-day="2026-05-20"] button') as HTMLElement
    const today = screen.getByRole('button', { name: t('dateChip.today') })
    const clear = screen.getByRole('button', { name: t('dateChip.clear') })
    for (const control of [day, today, clear]) fireEvent.click(control, { detail: 2 })
    expect(onPick).not.toHaveBeenCalled()
    expect(onClear).not.toHaveBeenCalled()

    const next = screen.getByRole('button', { name: /next month/i })
    fireEvent.click(next, { detail: 1 })
    fireEvent.click(next, { detail: 2 })
    expect(container.querySelector('[data-day="2026-07-15"]')).toBeInTheDocument()
  })

  it('offers Clear only to a caller that takes it', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<DateEditor value="2026-05-12" onPick={onPick} />)
    expect(screen.queryByRole('button', { name: t('dateChip.clear') })).toBeNull()
    rerender(<DateEditor value="2026-05-12" onPick={onPick} onClear={onClear} />)
    await user.click(screen.getByRole('button', { name: t('dateChip.clear') }))
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
  })

  it.each(['no date', 'None'])('takes %j for Clear, where Clear is offered', async (text) => {
    const user = userEvent.setup()
    const { rerender } = render(<DateEditor value="2026-05-12" onPick={onPick} onClear={onClear} />)
    await user.type(field(), text)
    expect(screen.getByText('No date · Enter')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(onClear).toHaveBeenCalledTimes(1)

    rerender(<DateEditor value="2026-05-12" onPick={onPick} />)
    await user.keyboard('{Enter}')
    expect(parseError()).toBeInTheDocument()
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('is ready for a word, says the day it reads and hands it over on Enter', async () => {
    const user = userEvent.setup()
    render(<DateEditor value="2026-05-12" onPick={onPick} />)
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('')
    expect(field()).toHaveAttribute('placeholder', t('dateChip.placeholder'))
    expect(parseError()).toBeNull()
    await user.keyboard('tom')
    const tomorrow = parseISODate(dayFromToday(1)) as Date
    expect(
      screen.getByText(t('datePicker.typed', { date: formatDateDisplay(tomorrow) })),
    ).toBeInTheDocument()
    expect(fireEvent.keyDown(field(), { key: 'Enter' }), 'the key does nothing else').toBe(false)
    expect(onPick.mock.calls).toEqual([[dayFromToday(1)]])
  })

  it('opens on the word it is given, selected: Enter takes its day, and typing takes its place', async () => {
    const user = userEvent.setup()
    render(<DateEditor value={null} word="tomorrow" onPick={onPick} />)
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('tomorrow')
    await user.keyboard('{Enter}')
    expect(onPick.mock.calls).toEqual([[dayFromToday(1)]])
    await user.keyboard('today')
    expect(field()).toHaveValue('today')
  })

  it('does not select what was typed when the focus comes back to it', async () => {
    const user = userEvent.setup()
    render(<DateEditor value={null} word="tomorrow" onPick={onPick} />)
    await user.keyboard('next')
    act(() => field().blur())
    act(() => field().focus())
    await user.keyboard(' friday')
    expect(field()).toHaveValue('next friday')
  })

  it('shows the typed day in the calendar, across a new year, and its own again once cleared', async () => {
    const user = userEvent.setup()
    const { container } = render(<DateEditor value="2026-12-24" onPick={onPick} />)
    const selected = () => container.querySelector('[data-selected]')?.getAttribute('data-day')
    await user.type(field(), '2027-03-10')
    expect(screen.getByText('Wed, Mar 10, 2027 · Enter')).toBeInTheDocument()
    expect(selected()).toBe('2027-03-10')
    // Text that reads as no date leaves the month where it is.
    await user.type(field(), 'x')
    expect(container.querySelector('[data-day="2027-03-10"]')).toBeInTheDocument()
    await user.clear(field())
    expect(selected()).toBe('2026-12-24')
  })

  it('pages to another month than the date’s own', async () => {
    const user = userEvent.setup()
    const { container } = render(<DateEditor value="2026-12-24" onPick={onPick} />)
    await user.click(screen.getByRole('button', { name: t('calendar.nextMonth') }))
    expect(container.querySelector('[data-day="2027-01-20"]')).toBeInTheDocument()
  })

  it('says text is no date once the typing pauses, without interrupting', async () => {
    const user = userEvent.setup()
    render(<DateEditor value={null} onPick={onPick} />)
    await user.type(field(), 'tomo')
    expect(field()).toHaveAttribute('aria-invalid', 'false')
    expect(parseError()).toBeNull()

    expect(await screen.findByText(t('property.dateParseError'))).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(field()).toHaveAccessibleDescription(t('property.dateParseError'))

    await user.clear(field())
    expect(field()).toHaveAttribute('aria-invalid', 'false')
    expect(parseError()).toBeNull()
  })

  it.each(['tom', '  '])('says nothing against %j when the typing pauses', (text) => {
    vi.useFakeTimers()
    render(<DateEditor value={null} onPick={onPick} />)
    fireEvent.change(field(), { target: { value: text } })
    act(() => void vi.advanceTimersByTime(1000))
    expect(field()).toHaveAttribute('aria-invalid', 'false')
    expect(parseError()).toBeNull()
  })

  it('Enter on text that is no date says so at once and picks nothing', async () => {
    const user = userEvent.setup()
    render(<DateEditor value={null} onPick={onPick} />)
    await user.type(field(), '2026-02-30{Enter}')
    expect(parseError()).toBeInTheDocument()
    expect(onPick).not.toHaveBeenCalled()
  })

  it('has no a11y violations, with an error too', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <DateEditor value="2026-05-12" onPick={onPick} onClear={onClear} />,
    )
    expect(await axe(container)).toHaveNoViolations()
    await user.type(field(), 'zz{Enter}')
    expect(await axe(container)).toHaveNoViolations()
  })
})
