/**
 * DatetimeInput — a saved value coming back resets only the part that changed.
 * What it writes is pinned through its callers (`ListEditor`, `PropertyRowEditor`).
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { DatetimeInput } from '@/components/properties/DatetimeInput'
import { formatCompactDate } from '@/lib/date-utils'
import { localPartsToDatetime } from '@/lib/datetime-value'
import { t } from '@/lib/i18n'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone }))
let phone = false
afterEach(() => {
  phone = false
})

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

it('a time typed after a day alone stays when that day is saved with the time it was', async () => {
  const user = userEvent.setup()
  const onCommit = vi.fn()
  const props = { ariaLabel: 'standup', onCommit, dayAlone: 'at-once' as const }
  const { rerender } = render(<DatetimeInput {...props} value={null} />)

  await typeDate(user, dateField(), '2026-11-14')
  const written = onCommit.mock.calls[0]?.[0]
  fireEvent.change(timeField(), { target: { value: '09:30' } })
  rerender(<DatetimeInput {...props} value={written} />)
  expect(timeField()).toHaveValue('09:30')
  fireEvent.keyDown(timeField(), { key: 'Enter' })
  expect(onCommit).toHaveBeenLastCalledWith(at('2026-11-14', '09:30'))

  // Once saved it is no longer being typed, and follows what another device writes.
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '09:30')} />)
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '11:15')} />)
  expect(timeField()).toHaveValue('11:15')
})

it('a part left without the other gives way to a value set elsewhere', async () => {
  const user = userEvent.setup()
  const props = { ariaLabel: 'standup', onCommit: vi.fn() }
  const { rerender } = render(<DatetimeInput {...props} value={null} />)

  await typeDate(user, dateField(), '2026-12-01')
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '09:30')} />)
  expect(dateField()).toHaveTextContent(formatCompactDate('2026-11-14'))

  fireEvent.change(timeField(), { target: { value: '' } })
  fireEvent.blur(timeField())
  rerender(<DatetimeInput {...props} value={at('2026-11-14', '11:15')} />)
  expect(timeField()).toHaveValue('11:15')
  expect(props.onCommit).not.toHaveBeenCalled()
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

it.each([
  ['empties both fields for the next one once it is written', true, ''],
  ['keeps what was typed when it was not written', false, '09:30'],
])('%s', async (_what, written, left) => {
  const user = userEvent.setup()
  render(
    <DatetimeInput
      ariaLabel="standup"
      value={null}
      onCommit={vi.fn(() => Promise.resolve(written))}
    />,
  )
  await typeDate(user, dateField(), '2026-11-14')
  fireEvent.change(timeField(), { target: { value: '09:30' } })
  fireEvent.keyDown(timeField(), { key: 'Enter' })
  await act(async () => {})
  expect(timeField()).toHaveValue(left)
  expect(dateField()).toHaveTextContent(
    written ? t('taskRow.menuPickDate') : formatCompactDate('2026-11-14'),
  )
})

it('writes the time on Enter alone, and submits no form it is in', () => {
  const onCommit = vi.fn()
  render(
    <DatetimeInput ariaLabel="standup" value={at('2026-11-10', '17:54')} onCommit={onCommit} />,
  )
  fireEvent.change(timeField(), { target: { value: '09:30' } })
  fireEvent.keyDown(timeField(), { key: 'ArrowUp' })
  expect(onCommit).not.toHaveBeenCalled()
  // False: the browser is told to leave the key alone.
  expect(fireEvent.keyDown(timeField(), { key: 'Enter' })).toBe(false)
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(at('2026-11-10', '09:30'))
})

it('a time changed and put back before the change is saved is saved again', () => {
  const onCommit = vi.fn()
  render(
    <DatetimeInput ariaLabel="standup" onCommit={onCommit} value={at('2026-11-14', '09:30')} />,
  )
  for (const time of ['11:15', '09:30']) {
    fireEvent.change(timeField(), { target: { value: time } })
    fireEvent.keyDown(timeField(), { key: 'Enter' })
  }
  expect(onCommit.mock.calls).toEqual([[at('2026-11-14', '11:15')], [at('2026-11-14', '09:30')]])
})

it.each(['MouseLeft', 'TouchA'])(
  'a day waiting for its time is written before what a press outside its calendar does (%s)',
  async (key) => {
    const user = userEvent.setup()
    const order: string[] = []
    const onCommit = vi.fn(() => void order.push('written'))
    render(
      <>
        <DatetimeInput ariaLabel="standup" value={null} onCommit={onCommit} dayAlone="on-leaving" />
        <button type="button" onClick={() => order.push('pressed')}>
          Delete property
        </button>
      </>,
    )
    await typeDate(user, dateField(), '2026-11-14')
    await user.click(dateField())
    // The calendar is no outside.
    await user.pointer({ keys: `[${key}]`, target: screen.getByRole('grid') })
    expect(order).toEqual([])
    await user.pointer({ keys: `[${key}]`, target: screen.getByText('Delete property') })
    expect(order).toEqual(['written', 'pressed'])
  },
)

// Such as the press of a select, which the browser sends no mousedown for, or a shortcut.
it('a day waiting for its time is written when the focus leaves its calendar with no press', async () => {
  const user = userEvent.setup()
  const onCommit = vi.fn()
  render(
    <>
      <DatetimeInput ariaLabel="standup" value={null} onCommit={onCommit} dayAlone="on-leaving" />
      <input aria-label="elsewhere" />
    </>,
  )
  await typeDate(user, dateField(), '2026-11-14')
  await user.click(dateField())
  act(() => screen.getByRole('grid').querySelector('button')?.focus())
  expect(onCommit).not.toHaveBeenCalled()
  act(() => screen.getByLabelText('elsewhere').focus())
  expect(onCommit).toHaveBeenCalledOnce()
})

// The page takes no focus. A phone's sheet gives it back to the button.
it.each([
  ['is written', 1, false],
  ['still waits on a phone', 0, true],
])('a day waiting for its time %s after a press on the page', async (_what, written, onPhone) => {
  phone = onPhone
  const user = userEvent.setup()
  const onCommit = vi.fn()
  render(
    <DatetimeInput ariaLabel="standup" value={null} onCommit={onCommit} dayAlone="on-leaving" />,
  )
  await typeDate(user, dateField(), '2026-11-14')
  await user.click(dateField())
  fireEvent.mouseDown(document.body)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(dateField()).toHaveFocus())
  expect(onCommit).toHaveBeenCalledTimes(written)
})

it('Escape that only closes the calendar keeps a typed time, and Escape on the date drops it', async () => {
  const user = userEvent.setup()
  render(<DatetimeInput ariaLabel="standup" value={null} onCommit={vi.fn()} />)

  await user.type(timeField(), '0930')
  await user.click(dateField())
  await screen.findByRole('grid')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(dateField()).toHaveFocus())
  expect(screen.queryByRole('grid')).toBeNull()
  expect(timeField()).toHaveValue('09:30')

  // Nothing is left to close: this one leaves the field, as in the time.
  await user.keyboard('{Escape}')
  expect(timeField()).toHaveValue('')
})
