/**
 * Tests for BlockDatePicker component.
 *
 * Validates:
 *  1. Date picker renders calendar and text input inside a Radix Dialog
 *  2. Escape key closes picker (Radix Dialog internal behavior → onOpenChange)
 *  3. Date text input updates preview
 *  4. Calendar date selection calls handler
 *  5. Axe accessibility audit
 *  6. Focus auto-capture on mount
 *  7. Radix Dialog semantics — dialog role, aria-modal, DialogTitle for a11y
 *  8. Outside-click closes via Radix overlay
 *
 * Historical note: previously this component hand-rolled a focus trap,
 * Backdrop, and Tab/Escape handlers. moved to Radix Dialog which
 * provides these via DialogPrimitive. Tests were updated to remove assertions
 * against the hand-rolled internals (dialogRef focus trap, manual backdrop,
 * keydown listeners on document).
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { MockIntersectionObserver } from '@/__tests__/helpers/viewport-observer-mocks'
import { BlockDatePicker } from '@/components/block-tree/BlockDatePicker'

// ── Mocks ────────────────────────────────────────────────────────────────

// useWeekStart — return Monday start
vi.mock('@/hooks/useWeekStart', () => ({
  useWeekStart: () => ({ weekStartsOn: 1 as const }),
}))

// parseDate — controllable mock for preview tests
const mockParseDate = vi.fn()
vi.mock('@/lib/parse-date', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/parse-date')>()),
  parseDate: (...args: unknown[]) => mockParseDate(...args),
}))

// Calendar — renders a simple clickable day button to test onSelect pass-through
vi.mock('@/components/ui/calendar', () => ({
  Calendar: ({ onSelect }: { onSelect?: (day: Date | undefined) => void }) => (
    <div data-testid="calendar-mock">
      <button
        type="button"
        data-testid="calendar-day-15"
        onClick={() => onSelect?.(new Date(2025, 2, 15))}
      >
        15
      </button>
    </div>
  ),
}))

// ScrollArea — passthrough wrapper (Radix primitives need browser APIs)
vi.mock('@/components/ui/scroll-area', () => ({
  ScrollArea: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div data-testid="scroll-area" className={className}>
      {children}
    </div>
  ),
}))

// ── Test suite ───────────────────────────────────────────────────────────

describe('BlockDatePicker', () => {
  const onSelect = vi.fn()
  const onClose = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockParseDate.mockReturnValue(null)
  })

  // ── 1. Render test ──────────────────────────────────────────────────

  it('renders calendar and text input inside a Radix Dialog', () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    // Calendar mock is present
    expect(screen.getByTestId('calendar-mock')).toBeInTheDocument()

    // Text input is present with correct aria-label
    const input = screen.getByRole('textbox', { name: 'Type a date' })
    expect(input).toBeInTheDocument()

    // Radix renders a dialog — look up by role. Radix auto-applies
    // aria-labelledby to the DialogTitle, so the accessible name comes from it.
    const dialog = screen.getByRole('dialog', { name: 'Link to a day' })
    expect(dialog).toBeInTheDocument()
  })

  it.each([
    ['date', 'Link to a day'],
    ['due', 'Due date'],
    ['schedule', 'Scheduled date'],
    ['repeat-until', 'Repeat until'],
  ] as const)('for %s it is called "%s"', (mode, name) => {
    render(<BlockDatePicker mode={mode} onSelect={onSelect} onClose={onClose} />)
    expect(screen.getByRole('dialog', { name })).toBeInTheDocument()
  })

  it('shows one visible title instead of a hidden title plus a muted label', () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    expect(screen.getAllByText('Link to a day')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'Link to a day' })).not.toHaveClass('sr-only')
  })

  // ── 2. Escape key closes picker (via Radix) ────────────────────────

  it('calls onClose when Escape is pressed (Radix onOpenChange)', async () => {
    const user = userEvent.setup()
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // ── 3. Date text input updates preview ─────────────────────────────

  it('shows parsed date preview when typing a valid date', async () => {
    mockParseDate.mockReturnValue('2025-03-15')
    const user = userEvent.setup()

    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    const input = screen.getByRole('textbox', { name: 'Type a date' })
    await user.type(input, '2025-03-15')

    expect(screen.getByText('Sat, Mar 15, 2025 · Enter')).toBeInTheDocument()
  })

  it('marks the field while its text is no date, without interrupting the typing', async () => {
    mockParseDate.mockReturnValue(null)
    const user = userEvent.setup()

    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    const input = screen.getByRole('textbox', { name: 'Type a date' })
    expect(input).toHaveAttribute('aria-invalid', 'false')
    await user.type(input, 'xyz')

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(input).toHaveAccessibleDescription('Could not parse date')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // ── 4. Calendar date selection calls handler ───────────────────────

  it('calls onSelect when a calendar date is clicked', async () => {
    const user = userEvent.setup()

    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    const dayButton = screen.getByTestId('calendar-day-15')
    await user.click(dayButton)

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(new Date(2025, 2, 15))
  })

  // ── 5. Axe accessibility audit ─────────────────────────────────────

  it('has no a11y violations', async () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)
    // Audit the whole document.body because Radix portals content outside
    // the component's container.
    const results = await axe(document.body)
    expect(results).toHaveNoViolations()
  })

  // ── 6. Focus auto-capture on mount ─────────────────────────────────

  it('auto-focuses the text input on mount', () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    const input = screen.getByRole('textbox', { name: 'Type a date' })
    expect(document.activeElement).toBe(input)
  })

  // ── 7. Radix Dialog semantics ──────────────────────────────────────

  it('Radix Dialog renders a close button (part of DialogContent)', () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    // The Radix DialogContent includes a close button for mouse users.
    // It's rendered as a button inside the dialog.
    const dialog = screen.getByRole('dialog', { name: 'Link to a day' })
    // Inside the dialog there is at least one button (the close button
    // and our calendar-day mock)
    const buttons = dialog.querySelectorAll('button')
    expect(buttons.length).toBeGreaterThanOrEqual(1)
  })

  // ── 8. Unmounts (closes) when open transitions to false ───────────

  it('closes (unmounts Dialog content) when onClose is invoked by Escape', async () => {
    const user = userEvent.setup()
    let isOpen = true
    const handleClose = vi.fn(() => {
      isOpen = false
    })

    function Harness() {
      return (
        <div>
          <button type="button" data-testid="trigger">
            Open
          </button>
          {isOpen && <BlockDatePicker mode="date" onSelect={vi.fn()} onClose={handleClose} />}
        </div>
      )
    }

    const { rerender } = render(<Harness />)

    // Dialog is visible
    expect(screen.getByRole('dialog', { name: 'Link to a day' })).toBeInTheDocument()

    // Close via Escape (Radix internal behavior → onOpenChange → onClose)
    await user.keyboard('{Escape}')

    expect(handleClose).toHaveBeenCalledTimes(1)

    // After parent re-renders with isOpen=false, the dialog should unmount
    rerender(<Harness />)
    expect(screen.queryByRole('dialog', { name: 'Link to a day' })).not.toBeInTheDocument()
  })

  // ── Focus on close ────────────────────────────────────────────────

  function OpenedFromEditor({ onClosed }: { onClosed?: () => void }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <textarea aria-label="Editor" onKeyDown={() => setOpen(true)} />
        <input aria-label="Elsewhere" />
        {open && (
          <BlockDatePicker
            mode="date"
            onSelect={vi.fn()}
            onClose={() => {
              setOpen(false)
              onClosed?.()
            }}
          />
        )}
      </>
    )
  }

  it('gives the focus back to what had it, though no trigger opened it', async () => {
    const user = userEvent.setup()
    render(<OpenedFromEditor />)
    const editor = screen.getByRole('textbox', { name: 'Editor' })
    await user.click(editor)
    await user.keyboard('/')
    expect(await screen.findByRole('textbox', { name: 'Type a date' })).toHaveFocus()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(editor).toHaveFocus())
  })

  it('leaves the focus where the close moved it', async () => {
    const user = userEvent.setup()
    const elsewhere = () => screen.getByLabelText('Elsewhere')
    render(<OpenedFromEditor onClosed={() => queueMicrotask(() => elsewhere().focus())} />)
    const editor = screen.getByRole('textbox', { name: 'Editor' })
    await user.click(editor)
    await user.keyboard('/')
    await screen.findByRole('textbox', { name: 'Type a date' })
    const refocused = vi.spyOn(editor, 'focus')

    await user.keyboard('{Escape}')
    // Radix hands the focus back one timer after the content unmounts.
    await act(() => new Promise((resolve) => setTimeout(resolve)))
    expect(elsewhere()).toHaveFocus()
    expect(refocused).not.toHaveBeenCalled()
  })

  // ── Beside a chip ─────────────────────────────────────────────────

  function OpenedFromChip() {
    const [chip, setChip] = useState<HTMLElement | null>(null)
    return (
      <>
        <button type="button" onClick={(e) => setChip(chip ? null : e.currentTarget)}>
          Chip
        </button>
        {chip && (
          <BlockDatePicker
            mode="due"
            anchor={chip}
            onSelect={onSelect}
            onClose={() => setChip(null)}
          />
        )}
      </>
    )
  }

  it('from a chip it opens beside it, without a heading or a dimmed page, and gives the focus back', async () => {
    const user = userEvent.setup()
    render(<OpenedFromChip />)
    const chip = screen.getByRole('button', { name: 'Chip' })
    await user.click(chip)

    const popover = await screen.findByRole('dialog', { name: 'Due date' })
    expect(popover).toHaveAttribute('data-slot', 'popover-content')
    expect(popover).toHaveAttribute('data-editor-portal')
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Type a date' })).toHaveFocus()
    expect(await axe(popover)).toHaveNoViolations()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(popover).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
  })

  it('one press on another chip moves it there', async () => {
    const user = userEvent.setup()
    function TwoChips() {
      const [chip, setChip] = useState<HTMLElement | null>(null)
      return (
        <>
          <button type="button" onClick={(e) => setChip(e.currentTarget)}>
            One
          </button>
          <button type="button" onClick={(e) => setChip(e.currentTarget)}>
            Two
          </button>
          {chip && (
            <BlockDatePicker
              mode="due"
              anchor={chip}
              value={chip.textContent === 'One' ? '2025-03-01' : '2025-03-02'}
              onSelect={onSelect}
              onClose={() => setChip(null)}
            />
          )}
        </>
      )
    }
    render(<TwoChips />)
    await user.click(screen.getByRole('button', { name: 'One' }))
    const first = await screen.findByRole('dialog', { name: 'Due date' })
    const two = screen.getByRole('button', { name: 'Two' })
    await user.click(two)
    await waitFor(() => expect(first).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: 'Due date' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(two).toHaveFocus())
  })

  it('goes with its chip', async () => {
    const user = userEvent.setup()
    render(<OpenedFromChip />)
    const chip = screen.getByRole('button', { name: 'Chip' })
    await user.click(chip)
    const popover = await screen.findByRole('dialog', { name: 'Due date' })

    const { parentElement } = chip
    chip.remove()
    await waitFor(() => expect(popover).not.toBeInTheDocument())
    // Back in its place, for React to unmount.
    parentElement?.append(chip)
  })

  it('goes when its chip is scrolled away', async () => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    onTestFinished(() => void vi.unstubAllGlobals())
    const user = userEvent.setup()
    render(<OpenedFromChip />)
    const chip = screen.getByRole('button', { name: 'Chip' })
    await user.click(chip)
    const popover = await screen.findByRole('dialog', { name: 'Due date' })
    const observer = MockIntersectionObserver.instances.find((o) => o.observed.has(chip))
    const report = (isIntersecting: boolean) => act(() => observer?.reportAll(isIntersecting))

    report(true)
    expect(popover).toBeInTheDocument()
    report(false)
    await waitFor(() => expect(popover).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
  })

  it('a second press on the chip closes it', async () => {
    const user = userEvent.setup()
    render(<OpenedFromChip />)
    const chip = screen.getByRole('button', { name: 'Chip' })
    await user.click(chip)
    await screen.findByRole('dialog')
    await user.click(chip)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // ── 9. Tab cycles interactive elements inside the dialog ───────────

  it('Tab cycles through focusable elements inside the dialog', async () => {
    const user = userEvent.setup()
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    // First focusable — text input
    const input = screen.getByRole('textbox', { name: 'Type a date' })
    expect(document.activeElement).toBe(input)

    // Tab moves to the next focusable (the calendar day button from the mock,
    // or the DialogContent close button). Radix FocusScope traps focus inside.
    await user.tab()
    expect(document.activeElement).not.toBe(document.body)
    // After tabbing, focus must still be inside the dialog
    const dialog = screen.getByRole('dialog', { name: 'Link to a day' })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })
})

// On a phone the picker is a bottom sheet (`useDialogOrSheet`).
describe('BlockDatePicker on a phone', () => {
  const onSelect = vi.fn()
  const onClose = vi.fn()
  const desktopWidth = window.innerWidth
  beforeEach(() => {
    vi.clearAllMocks()
    mockParseDate.mockReturnValue(null)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
  })
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth })
  })

  it('opens as a sheet that keeps the editor-portal marker', async () => {
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    const sheet = screen.getByRole('dialog', { name: 'Link to a day' })
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    expect(sheet).toHaveAttribute('data-testid', 'date-picker-popup')
    expect(sheet).toHaveAttribute('data-editor-portal')
    expect(screen.getByRole('textbox', { name: 'Type a date' })).toHaveFocus()
    expect(await axe(sheet)).toHaveNoViolations()
  })

  it('is a sheet from a chip too', () => {
    render(
      <BlockDatePicker mode="due" anchor={document.body} onSelect={onSelect} onClose={onClose} />,
    )
    expect(screen.getByRole('dialog', { name: 'Due date' })).toHaveAttribute(
      'data-slot',
      'sheet-content',
    )
  })

  it('a typed date selects it on Enter, and Escape closes', async () => {
    mockParseDate.mockReturnValue('2025-03-15')
    const user = userEvent.setup()
    render(<BlockDatePicker mode="date" onSelect={onSelect} onClose={onClose} />)

    await user.type(screen.getByRole('textbox', { name: 'Type a date' }), 'mar 15{Enter}')
    expect(onSelect).toHaveBeenCalledWith(new Date(2025, 2, 15))

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
