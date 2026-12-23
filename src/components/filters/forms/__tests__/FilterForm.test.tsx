import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { FilterForm, ValuesForm } from '@/components/filters/forms/FilterForm'
import { PathForm } from '@/components/filters/forms/PathForm'

const CHOICES = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
]
const add = () => screen.getByRole('button', { name: 'Add' })

describe('FilterForm', () => {
  it('adds on submit, and does not load the page anew', () => {
    const onAdd = vi.fn()
    render(
      <FilterForm canAdd onAdd={onAdd} data-testid="form">
        <input />
      </FilterForm>,
    )
    // `false`: the browser's own submit is prevented.
    expect(fireEvent.submit(screen.getByTestId('form'))).toBe(false)
    expect(onAdd).toHaveBeenCalledTimes(1)
  })
})

describe('ValuesForm', () => {
  it('adds the values left ticked, in the order they were', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    const { container } = render(<ValuesForm legend="Letters" choices={CHOICES} onAdd={onAdd} />)
    // Nothing turns the filter round unless the caller names it.
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect(await axe(container)).toHaveNoViolations()
    await user.click(screen.getByRole('checkbox', { name: 'Beta' }))
    await user.click(screen.getByRole('checkbox', { name: 'Alpha' }))
    await user.click(screen.getByRole('checkbox', { name: 'Beta' }))
    await user.click(add())
    expect(onAdd.mock.calls).toEqual([[['a'], false]])
  })

  it('turns round with the row its caller names', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(<ValuesForm legend="Letters" choices={CHOICES} excludeLabel="Leave out" onAdd={onAdd} />)
    await user.click(screen.getByRole('checkbox', { name: 'Leave out' }))
    expect(add()).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Beta' }))
    await user.click(add())
    expect(onAdd.mock.calls).toEqual([[['b'], true]])
  })
})

describe('PathForm', () => {
  it('has no row to turn it round unless its caller names one', () => {
    render(<PathForm onAdd={() => {}} />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(add()).toBeDisabled()
  })
})
