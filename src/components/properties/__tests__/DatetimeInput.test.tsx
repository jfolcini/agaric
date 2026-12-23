/**
 * DatetimeInput — a saved value coming back resets only the part that changed.
 * What it writes is pinned through its callers (`ListEditor`, `PropertyRowEditor`).
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { DatetimeInput } from '@/components/properties/DatetimeInput'
import { formatCompactDate } from '@/lib/date-utils'
import { localPartsToDatetime } from '@/lib/datetime-value'
import { t } from '@/lib/i18n'

const at = (day: string, time: string): string => localPartsToDatetime(day, time) as string
const dateField = () =>
  screen.getByRole('button', { name: t('property.datetimeDateLabel', { label: 'standup' }) })
const timeField = () => screen.getByLabelText(t('property.datetimeTimeLabel', { label: 'standup' }))

it('a time being typed stays when the day picked before it is saved', async () => {
  const user = userEvent.setup()
  const onCommit = vi.fn()
  const props = { ariaLabel: 'standup', onCommit }
  const { container, rerender } = render(
    <DatetimeInput {...props} value={at('2026-11-10', '17:54')} />,
  )

  await typeDate(user, dateField(), '2026-11-14')
  expect(onCommit).toHaveBeenLastCalledWith(at('2026-11-14', '17:54'))
  fireEvent.change(timeField(), { target: { value: '09:30' } })
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '17:54')} />)

  expect(timeField()).toHaveValue('09:30')
  fireEvent.keyDown(timeField(), { key: 'Enter' })
  expect(onCommit).toHaveBeenLastCalledWith(at('2026-11-14', '09:30'))
  expect(await axe(container)).toHaveNoViolations()
})

it('a day picked stays when the time typed before it is saved', async () => {
  const user = userEvent.setup()
  const onCommit = vi.fn()
  const props = { ariaLabel: 'standup', onCommit }
  const { rerender } = render(<DatetimeInput {...props} value={at('2026-11-10', '17:54')} />)

  fireEvent.change(timeField(), { target: { value: '09:30' } })
  fireEvent.keyDown(timeField(), { key: 'Enter' })
  await typeDate(user, dateField(), '2026-11-14')
  rerender(<DatetimeInput {...props} value={at('2026-11-10', '09:30')} />)

  fireEvent.change(timeField(), { target: { value: '10:00' } })
  fireEvent.keyDown(timeField(), { key: 'Enter' })
  expect(onCommit).toHaveBeenLastCalledWith(at('2026-11-14', '10:00'))
})

it('a value changed elsewhere shows in both fields', () => {
  const props = { ariaLabel: 'standup', onCommit: vi.fn() }
  const { rerender } = render(<DatetimeInput {...props} value={at('2026-11-10', '17:54')} />)
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '09:30')} />)
  expect(timeField()).toHaveValue('09:30')
  expect(dateField()).toHaveTextContent(formatCompactDate('2026-11-14'))
})
