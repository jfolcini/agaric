/**
 * DateChipEditor: what each of its controls writes, and what it says of the
 * text typed into it. The toast and its Undo: `block-value-write.test.ts`.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// ── Mocks ──────────────────────────────────────────────────────────────

// `setRowTaskDates` calls the generated bindings directly, so the seam this
// suite stubs is `commands.*`, answering with the envelope `unwrap` reads.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return { ...actual, commands: { ...actual.commands, setPropertyBatch: vi.fn() } }
})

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
import { commands } from '@/lib/bindings'
import { formatDate, getTodayString } from '@/lib/date-utils'

const mockedSet = vi.mocked(commands.setPropertyBatch)

const TASK = { id: 'B1', page_id: 'P1', content: 'Submit report', todo_state: 'TODO' }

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
    mockedSet.mockResolvedValue({ status: 'ok', data: { updated: 1, op_refs: [] } })
  })

  // Renders quick date options
  it('renders quick date options (Today, Tomorrow, Next week, Clear)', () => {
    render(<DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" />)

    expect(screen.getByTestId('quick-today')).toHaveTextContent('Today')
    expect(screen.getByTestId('quick-tomorrow')).toHaveTextContent('Tomorrow')
    expect(screen.getByTestId('quick-next-week')).toHaveTextContent('Next week')
    expect(screen.getByTestId('quick-clear')).toHaveTextContent('Clear')
  })

  // Opening the editor on a block that already has a date
  // pre-fills the input with that ISO value so the user can edit (not
  // re-enter from scratch).
  it('pre-fills the input with currentDate', () => {
    render(<DateChipEditor task={TASK} dateType="due" currentDate="2026-05-04" />)

    expect(screen.getByRole('textbox')).toHaveValue('2026-05-04')
  })

  it('starts with an empty input when currentDate is null', () => {
    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  // Clicking "Today" writes today's date
  it('clicking "Today" writes today\'s date', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" onSuccess={onSuccess} />,
    )

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', todayStr())
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // Clicking "Clear" writes null
  it('clicking "Clear" writes null', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" onSuccess={onSuccess} />,
    )

    await user.click(screen.getByTestId('quick-clear'))

    await waitFor(() => {
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', null)
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // Natural language input works
  it('natural language input: typing "tomorrow" and pressing Enter writes it', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()

    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} onSuccess={onSuccess} />)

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
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', tomorrowStr())
    })
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled()
    })
  })

  // Invalid input shows parse error
  it('shows parse error for invalid input', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'not-a-date')

    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
  })

  // Invalid input also marks the input itself as invalid
  it('marks the input invalid, and says why, when parse fails', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')

    // Initial state: not invalid
    expect(input).toHaveAttribute('aria-invalid', 'false')

    await user.type(input, 'xyz')

    expect(await screen.findByText('Could not parse date')).toBeInTheDocument()
    // It comes and goes with every pause while typing, so it interrupts nobody.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Could not parse date')
  })

  // Clearing the input restores the valid state
  it('clears aria-invalid when input becomes empty', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')

    await user.type(input, 'xyz')
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))

    await user.clear(input)
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText('Could not parse date')).toBeNull()
  })

  it('opens on the date it edits without an error or an offer to apply it', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" />)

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
    expect(mockedSet).not.toHaveBeenCalled()
  })

  it('shows no error while the text is still being typed', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'tomo')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByText('Could not parse date')).not.toBeInTheDocument()
  })

  it('junk typed after a date applies nothing, however soon Enter is pressed', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" />)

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
    expect(mockedSet).not.toHaveBeenCalled()
  })

  it('says a date that does not exist is none, instead of offering it', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, '2026-02-30')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText('2026-02-30')).not.toBeInTheDocument()
  })

  it('Enter applies the text as it stands, not the date it last parsed as', async () => {
    const user = userEvent.setup()
    render(<DateChipEditor task={TASK} dateType="due" currentDate={null} />)

    const input = screen.getByRole('textbox')
    await user.type(input, 'tomorrow')
    await screen.findByText(/press Enter/i)
    await user.clear(input)
    await user.type(input, 'today')
    expect(fireEvent.keyDown(input, { key: 'Enter' }), 'the key does nothing else').toBe(false)
    await waitFor(() => expect(mockedSet).toHaveBeenCalledTimes(1))
    expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', getTodayString())
  })

  // axe a11y audit
  it('a11y: no violations', async () => {
    const { container } = render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // Popover opens and closes correctly
  it('popover opens on trigger click and shows DateChipEditor', async () => {
    const user = userEvent.setup()

    render(
      <Popover>
        <PopoverTrigger>Open Date Editor</PopoverTrigger>
        <PopoverContent>
          <DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" />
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

  // Clicking "Tomorrow" writes tomorrow's date
  it('clicking "Tomorrow" writes tomorrow\'s date', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-tomorrow'))

    await waitFor(() => {
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', tomorrowStr())
    })
  })

  // Clicking "Next week" writes +7 days
  it('clicking "Next week" writes date +7 days', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-next-week'))

    await waitFor(() => {
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'due_date', nextWeekStr())
    })
  })

  // Writes the scheduled date when dateType is 'scheduled'
  it('writes the scheduled date when dateType is "scheduled"', async () => {
    const user = userEvent.setup()

    render(<DateChipEditor task={TASK} dateType="scheduled" currentDate="2025-01-01" />)

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() => {
      expect(mockedSet).toHaveBeenCalledWith(['B1'], 'scheduled_date', todayStr())
    })
    expect(mockedSet).toHaveBeenCalledTimes(1)
  })

  // Its surface closes on success only.
  it('stays open when the write fails', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()
    mockedSet.mockRejectedValueOnce(new Error('Network error'))
    render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" onSuccess={onSuccess} />,
    )

    await user.click(screen.getByTestId('quick-today'))

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task'),
    )
    expect(onSuccess).not.toHaveBeenCalled()
  })
})
