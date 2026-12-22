/**
 * Tests for DateChipEditor component.
 *
 * Validates:
 *  1. Renders quick date options (Today, Tomorrow, Next week, Clear)
 *  2. Clicking "Today" calls setDueDate with today's date
 *  3. Clicking "Clear" calls setDueDate with null
 *  4. Natural language input works (typing + Enter)
 *  5. axe(container) a11y audit
 *  6. Popover opens and closes correctly (integration with Popover wrapper)
 *  7. Clicking "Tomorrow" calls setDueDate with tomorrow's date
 *  8. Clicking "Next week" calls setDueDate with date +7 days
 *  9. Uses setScheduledDate when dateType is 'scheduled'
 * 10. Shows toast on success and error
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// ── Mocks ──────────────────────────────────────────────────────────────

// `useBlockReschedule` calls the generated bindings directly, so the
// seam this suite stubs is `commands.*`, not the retired hand-written
// wrapper. Spreading `actual.commands` keeps every other command real, and
// the resolved `{ status: 'ok' }` envelope means the production `unwrap`
// runs for real instead of being bypassed by a wrapper-level mock.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setDueDate: vi.fn(),
      setScheduledDate: vi.fn(),
    },
  }
})

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}))

import { DateChipEditor } from '@/components/properties/DateChipEditor'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { announce } from '@/lib/announcer'
import { commands } from '@/lib/bindings'
import { formatDate, getTodayString } from '@/lib/date-utils'

const mockedSetDueDate = vi.mocked(commands.setDueDate)
const mockedSetScheduledDate = vi.mocked(commands.setScheduledDate)
const mockedToast = vi.mocked(toast)
const mockedAnnounce = vi.mocked(announce)

function todayStr(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return formatDate(d)
}

function tomorrowStr(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + 1)
  return formatDate(d)
}

function nextWeekStr(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + 7)
  return formatDate(d)
}

describe('DateChipEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedSetDueDate.mockResolvedValue({ status: 'ok', data: {} as never })
    mockedSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} as never })
  })

  // 1. Renders quick date options
  it('renders quick date options (Today, Tomorrow, Next week, Clear)', () => {
    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />)

    expect(screen.getByTestId('quick-today')).toHaveTextContent('Today')
    expect(screen.getByTestId('quick-tomorrow')).toHaveTextContent('Tomorrow')
    expect(screen.getByTestId('quick-next-week')).toHaveTextContent('Next week')
    expect(screen.getByTestId('quick-clear')).toHaveTextContent('Clear')
  })

  // Opening the editor on a block that already has a date
  // pre-fills the input with that ISO value so the user can edit (not
  // re-enter from scratch).
  it('pre-fills the input with currentDate', () => {
    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2026-05-04" />)

    expect(screen.getByRole('textbox')).toHaveValue('2026-05-04')
  })

  it('starts with an empty input when currentDate is null', () => {
    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  // 2. Clicking "Today" calls setDueDate with today's date
  it('clicking "Today" calls setDueDate with today\'s date', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(
      <DateChipEditor blockId="B1" dateType="due" currentDate="2025-01-01" onSuccess={onSuccess} />,
    )

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedSetDueDate).toHaveBeenCalledWith('B1', todayStr())
    })
    await waitFor(() => {
      expect(mockedToast.success).toHaveBeenCalledWith('Date updated')
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // 3. Clicking "Clear" calls setDueDate with null
  it('clicking "Clear" calls setDueDate with null', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(
      <DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" onSuccess={onSuccess} />,
    )

    await user.click(screen.getByTestId('quick-clear'))

    await waitFor(() => {
      expect(mockedSetDueDate).toHaveBeenCalledWith('B1', null)
    })
    await waitFor(() => {
      expect(mockedToast.success).toHaveBeenCalledWith('Date cleared')
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // 4. Natural language input works
  it('natural language input: typing "tomorrow" and pressing Enter calls setDueDate', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} onSuccess={onSuccess} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'tomorrow')

    // Preview appears after the 300ms NL parse debounce (useDateInput).
    await waitFor(
      () => {
        expect(screen.getByText(/Parsed:/)).toBeInTheDocument()
      },
      { timeout: 2000 },
    )

    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(mockedSetDueDate).toHaveBeenCalledWith('B1', tomorrowStr())
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // 4b. Invalid input shows parse error
  it('shows parse error for invalid input', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'not-a-date')

    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
  })

  // Invalid input also marks the input itself as invalid
  it('sets aria-invalid + border-destructive on the input when parse fails', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')

    // Helper: detect the unconditional `border-destructive` class (separate from
    // the `aria-invalid:border-destructive` Tailwind variant that the Input
    // primitive bakes in for free).
    const hasStandaloneBorderDestructive = (el: HTMLElement) =>
      el.className.split(/\s+/).includes('border-destructive')

    // Initial state: not invalid
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(hasStandaloneBorderDestructive(input)).toBe(false)

    await user.type(input, 'xyz')

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(hasStandaloneBorderDestructive(input)).toBe(true)
  })

  // Clearing the input restores the valid state
  it('clears aria-invalid when input becomes empty', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    const hasStandaloneBorderDestructive = (el: HTMLElement) =>
      el.className.split(/\s+/).includes('border-destructive')

    await user.type(input, 'xyz')
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))

    await user.clear(input)
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(hasStandaloneBorderDestructive(input)).toBe(false)
  })

  it('opens on the date it edits without an error or an offer to apply it', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />)

    const input = screen.getByRole('textbox')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText('Could not parse date')).not.toBeInTheDocument()

    // Typed away and back: the date shown is the task's own again.
    await user.type(input, 'zz')
    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
    await user.type(input, '{Backspace}{Backspace}')
    expect(input).toHaveValue('2025-06-15')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText(/2025-06-15/)).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(mockedSetDueDate).not.toHaveBeenCalled()
  })

  it('shows no error while the text is still being typed', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'tomo')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText('Could not parse date')).not.toBeInTheDocument()
  })

  it('junk typed after a date applies nothing, however soon Enter is pressed', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />)

    const input = screen.getByRole('textbox')
    await user.clear(input)
    expect(input, 'an empty field is no error').toHaveAttribute('aria-invalid', 'false')
    await user.type(input, 'tomorrow')
    expect(await screen.findByText(/press Enter/i)).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'false')
    await user.type(input, 'zz{Enter}')
    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
    expect(screen.queryByText(/press Enter/i)).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(mockedSetDueDate).not.toHaveBeenCalled()
  })

  it('says a date that does not exist is none, instead of offering it', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, '2026-02-30')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText('2026-02-30')).not.toBeInTheDocument()
  })

  it('Enter applies the text as it stands, not the date it last parsed as', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor blockId="B1" dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'tomorrow')
    await screen.findByText(/press Enter/i)
    await user.clear(input)
    await user.type(input, 'today')
    expect(fireEvent.keyDown(input, { key: 'Enter' }), 'the key does nothing else').toBe(false)
    await waitFor(() => expect(mockedSetDueDate).toHaveBeenCalledTimes(1))
    expect(mockedSetDueDate).toHaveBeenCalledWith('B1', getTodayString())
  })

  // 5. axe a11y audit
  it('a11y: no violations', async () => {
    const { container } = render(
      <DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 6. Popover opens and closes correctly
  it('popover opens on trigger click and shows DateChipEditor', async () => {
    const user = userEvent.setup()

    render(
      <Popover>
        <PopoverTrigger>Open Date Editor</PopoverTrigger>
        <PopoverContent>
          <DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />
        </PopoverContent>
      </Popover>,
    )

    // DateChipEditor should not be visible initially
    expect(screen.queryByTestId('date-chip-editor')).not.toBeInTheDocument()

    // Click to open
    await user.click(screen.getByText('Open Date Editor'))

    // Now the editor should be visible
    await waitFor(() => {
      expect(screen.getByTestId('date-chip-editor')).toBeInTheDocument()
    })
  })

  // 7. Clicking "Tomorrow" calls setDueDate with tomorrow's date
  it('clicking "Tomorrow" calls setDueDate with tomorrow\'s date', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-tomorrow'))

    await waitFor(() => {
      expect(mockedSetDueDate).toHaveBeenCalledWith('B1', tomorrowStr())
    })
  })

  // 8. Clicking "Next week" calls setDueDate with +7 days
  it('clicking "Next week" calls setDueDate with date +7 days', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-next-week'))

    await waitFor(() => {
      expect(mockedSetDueDate).toHaveBeenCalledWith('B1', nextWeekStr())
    })
  })

  // 9. Uses setScheduledDate when dateType is 'scheduled'
  it('uses setScheduledDate when dateType is "scheduled"', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="scheduled" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedSetScheduledDate).toHaveBeenCalledWith('B1', todayStr())
    })
    expect(mockedSetDueDate).not.toHaveBeenCalled()
  })

  // 10. Shows error toast when API call fails
  it('shows error toast when API call fails', async () => {
    const user = userEvent.setup()
    mockedSetDueDate.mockRejectedValueOnce(new Error('Network error'))

    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedToast.error).toHaveBeenCalledWith('Failed to update date')
    })
  })

  // Screen-reader announcements paired with date-chip toast feedback
  it('announces date updated when applying a new date', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith(`Date updated to ${todayStr()}`)
    })
  })

  it('announces date cleared when clearing the date', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor blockId="B1" dateType="due" currentDate="2025-06-15" />)

    await user.click(screen.getByTestId('quick-clear'))

    await waitFor(() => {
      expect(mockedAnnounce).toHaveBeenCalledWith('Date cleared')
    })
  })
})
