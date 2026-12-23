/**
 * DateChipEditor: which column a choice writes, and when its surface may close.
 * The toast and its Undo: `block-value-write.test.ts`; the controls:
 * `DateEditor.test.tsx`.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// `setRowTaskDates` calls the generated bindings directly, so the seam this
// suite stubs is `commands.*`, answering with the envelope `unwrap` reads.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return { ...actual, commands: { ...actual.commands, setPropertyBatch: vi.fn() } }
})

import { DateChipEditor } from '@/components/properties/DateChipEditor'
import { commands } from '@/lib/bindings'
import { getTodayString } from '@/lib/date-utils'
import { t } from '@/lib/i18n'

const mockedSet = vi.mocked(commands.setPropertyBatch)
const onSuccess = vi.fn()

const TASK = { id: 'B1', page_id: 'P1', content: 'Submit report', todo_state: 'TODO' }

describe('DateChipEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedSet.mockResolvedValue({ status: 'ok', data: { updated: 1, op_refs: [] } })
  })

  it.each([
    ['due', 'due_date'],
    ['scheduled', 'scheduled_date'],
  ] as const)('writes a picked day to the %s date, then may close', async (dateType, column) => {
    const user = userEvent.setup()
    render(
      <DateChipEditor
        task={TASK}
        dateType={dateType}
        currentDate="2025-01-01"
        onSuccess={onSuccess}
      />,
    )
    await user.click(screen.getByRole('button', { name: t('dateChip.today') }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(mockedSet.mock.calls).toEqual([[['B1'], column, getTodayString()]])
  })

  it('Clear takes the date away', async () => {
    const user = userEvent.setup()
    render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-06-15" onSuccess={onSuccess} />,
    )
    await user.click(screen.getByRole('button', { name: t('dateChip.clear') }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(mockedSet.mock.calls).toEqual([[['B1'], 'due_date', null]])
  })

  it('stays open when the write fails', async () => {
    const user = userEvent.setup()
    mockedSet.mockRejectedValueOnce(new Error('Network error'))
    render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" onSuccess={onSuccess} />,
    )
    await user.click(screen.getByRole('button', { name: t('dateChip.today') }))
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task'),
    )
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <DateChipEditor task={TASK} dateType="due" currentDate="2025-01-01" onSuccess={onSuccess} />,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
