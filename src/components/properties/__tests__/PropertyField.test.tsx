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

it.each([
  ['a text', false, 'first', 'second'],
  ['a number', true, '1', '2'],
])(
  '%s changed and put back before the change is saved is saved again',
  async (_, number, first, second) => {
    const user = userEvent.setup()
    onSave.mockReset()
    render(
      <PropertyField label="p" value={first} number={number} ariaLabel="Value" onSave={onSave} />,
    )
    await user.clear(field())
    await user.type(field(), `${second}{Enter}`)
    await user.clear(field())
    await user.type(field(), `${first}{Enter}`)
    expect(onSave.mock.calls).toEqual([[second], [first]])
  },
)
