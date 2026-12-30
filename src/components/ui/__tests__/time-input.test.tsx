import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { TimeInput } from '@/components/ui/time-input'

const onTime = vi.fn()

function Field({ start = '09:00' }: { start?: string }) {
  const [time, setTime] = useState(start)
  return (
    <TimeInput
      aria-label="time"
      value={time}
      onTime={(next) => {
        onTime(next)
        setTime(next)
      }}
    />
  )
}

const field = () => screen.getByLabelText('time')

afterEach(() => {
  onTime.mockReset()
  vi.restoreAllMocks()
})

it('reads what was typed once, on Enter, and shows it as a time', async () => {
  const user = userEvent.setup()
  const { container } = render(<Field />)
  await user.clear(field())
  await user.type(field(), '0915p')
  expect(onTime).not.toHaveBeenCalled()
  expect(field()).toHaveAttribute('data-unsaved', 'true')

  await user.keyboard('{Enter}')
  expect(onTime).toHaveBeenCalledExactlyOnceWith('21:15')
  expect(field()).toHaveValue('21:15')
  expect(field()).not.toHaveAttribute('data-unsaved')
  expect(await axe(container)).toHaveNoViolations()
})

it('reads it on leaving too', async () => {
  const user = userEvent.setup()
  render(<Field />)
  await user.clear(field())
  await user.type(field(), '830')
  await user.tab()
  expect(onTime).toHaveBeenCalledExactlyOnceWith('08:30')
})

it('shows the last time again for text that is none, and on Escape', async () => {
  const user = userEvent.setup()
  render(<Field />)
  await user.clear(field())
  await user.type(field(), '9:75{Enter}')
  expect(onTime).toHaveBeenCalledExactlyOnceWith('09:00')
  expect(field()).toHaveValue('09:00')

  await user.type(field(), '1{Escape}')
  expect(field()).toHaveValue('09:00')
  expect(onTime).toHaveBeenCalledOnce()
})

it('a cleared field is no time', async () => {
  const user = userEvent.setup()
  render(<Field />)
  await user.clear(field())
  await user.tab()
  expect(onTime).toHaveBeenCalledExactlyOnceWith('')
  expect(field()).toHaveValue('')
})

it('stays the system’s own field on a phone', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)')
  render(<Field />)
  expect(field()).toHaveAttribute('type', 'time')
  fireEvent.change(field(), { target: { value: '18:30' } })
  expect(onTime).toHaveBeenCalledExactlyOnceWith('18:30')
})
