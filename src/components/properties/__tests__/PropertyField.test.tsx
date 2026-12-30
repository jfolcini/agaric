/** What a property's text field hands over to be saved, and when. */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PropertyField } from '@/components/properties/PropertyField'

const onSave = vi.fn()
const field = () => screen.getByRole('textbox', { name: 'Value' })

function renderField(propKey: string, value: string) {
  onSave.mockReset()
  return render(
    <PropertyField
      propKey={propKey}
      label={propKey}
      value={value}
      ariaLabel="Value"
      onSave={onSave}
    />,
  )
}

it('hands over a repeat in words as its rule, and shows that', async () => {
  const user = userEvent.setup()
  const { container } = renderField('repeat', 'daily')
  await user.clear(field())
  await user.type(field(), 'Every 2 weeks')
  await user.tab()
  expect(onSave).toHaveBeenCalledExactlyOnceWith('+2w')
  expect(field()).toHaveValue('+2w')
  expect(await axe(container)).toHaveNoViolations()
})

it('offers a text that was refused once, until it is edited', async () => {
  const user = userEvent.setup()
  renderField('repeat', 'daily')
  await user.clear(field())
  await user.type(field(), 'fortnight')
  for (let leave = 0; leave < 3; leave++) {
    await user.click(field())
    await user.tab()
  }
  expect(onSave).toHaveBeenCalledExactlyOnceWith('fortnight')
  expect(field()).toHaveValue('fortnight')

  await user.type(field(), 'x{Backspace}')
  await user.tab()
  expect(onSave).toHaveBeenCalledTimes(2)
})
