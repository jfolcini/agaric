/**
 * Tests for BuiltinDateFields component.
 *
 * Validates:
 *  - Renders due date when provided
 *  - Renders scheduled date when provided
 *  - Renders both dates when both are provided
 *  - Returns null when neither date is provided
 *  - Shows separator when hasCustomProperties is true
 *  - Hides separator when hasCustomProperties is false
 *  - Clear button calls onClearDate
 *  - A day picked in the date editor calls onSaveDate
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { BuiltinDateFields } from '@/components/properties/BuiltinDateFields'
import { dayFromToday, formatCompactDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('BuiltinDateFields', () => {
  it('renders due date when provided', () => {
    render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate={null}
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(screen.getByText('Due')).toBeInTheDocument()
    expect(screen.getByText(formatCompactDate('2026-06-15'))).toBeInTheDocument()
  })

  it('renders scheduled date when provided', () => {
    render(
      <BuiltinDateFields
        dueDate={null}
        scheduledDate="2026-07-01"
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(screen.getByText('Scheduled')).toBeInTheDocument()
    expect(screen.getByText(formatCompactDate('2026-07-01'))).toBeInTheDocument()
  })

  it('renders both dates when both are provided', () => {
    render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate="2026-07-01"
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(screen.getByText('Due')).toBeInTheDocument()
    expect(screen.getByText('Scheduled')).toBeInTheDocument()
  })

  it('returns null when neither date is provided', () => {
    const { container } = render(
      <BuiltinDateFields
        dueDate={null}
        scheduledDate={null}
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(container.innerHTML).toBe('')
  })

  it('shows separator when hasCustomProperties is true', () => {
    const { container } = render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate={null}
        hasCustomProperties
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(container.querySelector('.border-t')).toBeInTheDocument()
  })

  it('hides separator when hasCustomProperties is false', () => {
    const { container } = render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate={null}
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    expect(container.querySelector('.border-t')).not.toBeInTheDocument()
  })

  it('clear button calls onClearDate for due_date', async () => {
    const user = userEvent.setup()
    const onClearDate = vi.fn()
    render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate={null}
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={onClearDate}
      />,
    )

    const clearBtn = screen.getByRole('button', { name: 'Clear due date' })
    await user.click(clearBtn)

    expect(onClearDate).toHaveBeenCalledWith('due_date')
  })

  it('clear button calls onClearDate for scheduled_date', async () => {
    const user = userEvent.setup()
    const onClearDate = vi.fn()
    render(
      <BuiltinDateFields
        dueDate={null}
        scheduledDate="2026-07-01"
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={onClearDate}
      />,
    )

    const clearBtn = screen.getByRole('button', { name: 'Clear scheduled date' })
    await user.click(clearBtn)

    expect(onClearDate).toHaveBeenCalledWith('scheduled_date')
  })

  it('writes the day typed in the date editor', async () => {
    const user = userEvent.setup()
    const onSaveDate = vi.fn()
    render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate={null}
        hasCustomProperties={false}
        onSaveDate={onSaveDate}
        onClearDate={vi.fn()}
      />,
    )

    await typeDate(user, screen.getByRole('button', { name: 'Due value' }), 'tom')

    expect(onSaveDate.mock.calls).toEqual([['due_date', dayFromToday(1)]])
  })

  it.each([
    ['Due value', { dueDate: '2026-06-15' }, { dueDate: '2026-06-16' }],
    ['Scheduled value', { scheduledDate: '2026-06-15' }, { scheduledDate: '2026-06-16' }],
  ])(
    'the date editor of %s stays open, with its text, when the day picked before is saved',
    async (name, before, after) => {
      const user = userEvent.setup()
      const props = {
        dueDate: null,
        scheduledDate: null,
        hasCustomProperties: false,
        onSaveDate: vi.fn(),
        onClearDate: vi.fn(),
      }
      const { rerender } = render(<BuiltinDateFields {...props} {...before} />)
      await user.click(screen.getByRole('button', { name }))
      const typed = await screen.findByRole('textbox', { name: t('dateChip.inputLabel') })
      await user.type(typed, '2026-07')
      rerender(<BuiltinDateFields {...props} {...after} />)
      expect(screen.getByRole('textbox', { name: t('dateChip.inputLabel') })).toHaveValue('2026-07')
    },
  )

  it('renders icons for date fields', () => {
    render(
      <BuiltinDateFields
        dueDate="2026-06-15"
        scheduledDate="2026-07-01"
        hasCustomProperties={false}
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )

    const dueLabel = screen.getByText('Due').closest('[data-slot="property-label"]') as HTMLElement
    expect(dueLabel.querySelector('svg')).toBeInTheDocument()

    const scheduledLabel = screen
      .getByText('Scheduled')
      .closest('[data-slot="property-label"]') as HTMLElement
    expect(scheduledLabel.querySelector('svg')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <BuiltinDateFields
        dueDate="2025-06-15"
        scheduledDate="2025-07-01"
        hasCustomProperties
        onSaveDate={vi.fn()}
        onClearDate={vi.fn()}
      />,
    )
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
