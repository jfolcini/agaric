/**
 * DateField: what its button says, and that a day picked in its editor is
 * handed over with the editor closed and the focus back on the button.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { DateField } from '@/components/properties/DateField'
import { formatCompactDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'

const onPick = vi.fn()
const onClear = vi.fn()
const button = () => screen.getByRole('button', { name: 'Launch value' })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('DateField', () => {
  it.each([
    ['2026-06-15', formatCompactDate('2026-06-15')],
    // A value of another type stays readable.
    ['next friday', 'next friday'],
    ['', t('taskRow.menuPickDate')],
  ])('shows %j as %j, to a screen reader too', async (value, shown) => {
    const { container } = render(
      <DateField value={value} ariaLabel="Launch value" onPick={onPick} />,
    )
    expect(button()).toHaveTextContent(shown)
    // Only the call to pick a date is dimmed.
    expect(screen.getByText(shown).classList.contains('text-muted-foreground')).toBe(value === '')
    expect(button()).toHaveAccessibleDescription(shown)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('hands over the day typed, closed, with the focus back on its button', async () => {
    const user = userEvent.setup()
    render(<DateField value="2026-06-15" ariaLabel="Launch value" onPick={onPick} />)
    await typeDate(user, button(), '2026-12-25')
    expect(onPick.mock.calls).toEqual([['2026-12-25']])
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(button()).toHaveFocus()
  })

  it('hands nothing over for the day it already has, and closes', async () => {
    const user = userEvent.setup()
    render(<DateField value="2026-06-15" ariaLabel="Launch value" onPick={onPick} />)
    await typeDate(user, button(), '2026-06-15')
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(onPick).not.toHaveBeenCalled()
  })

  it('opens on its date, offers no Clear by itself, and Escape changes nothing', async () => {
    const user = userEvent.setup()
    render(<DateField value="2026-06-15" ariaLabel="Launch value" onPick={onPick} />)
    await user.click(button())
    await screen.findByRole('textbox')
    expect(document.querySelector('[data-selected]')).toHaveAttribute('data-day', '2026-06-15')
    expect(screen.queryByRole('button', { name: t('dateChip.clear') })).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(onPick).not.toHaveBeenCalled()
  })

  it('opens as a sheet with its name on a phone, and over the sheet it is in', async () => {
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    onTestFinished(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    })
    const user = userEvent.setup()
    const { unmount } = render(<DateField value="" ariaLabel="Launch value" onPick={onPick} />)
    await user.click(button())
    expect(await screen.findByRole('heading', { name: 'Launch value' })).toBeInTheDocument()
    unmount()
    render(<DateField value="" ariaLabel="Launch value" onPick={onPick} inSheet />)
    await user.click(button())
    expect(await screen.findByRole('textbox')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Launch value' })).toBeNull()
  })

  it('closes on Clear, where a caller takes it', async () => {
    const user = userEvent.setup()
    render(
      <DateField value="2026-06-15" ariaLabel="Launch value" onPick={onPick} onClear={onClear} />,
    )
    await user.click(button())
    await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
    expect(onClear).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })
})
