import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { FiltersSheet } from '@/components/filters/FiltersSheet'

describe('FiltersSheet', () => {
  it.each([
    [0, 'Filters', ''],
    [1, 'Filters, 1 active', '1'],
    [12, 'Filters, 12 active', '12'],
  ])('with %i on, its button is named "%s" and shows "%s"', (count, name, text) => {
    render(<FiltersSheet count={count}>switches</FiltersSheet>)
    const button = screen.getByRole('button')
    expect(button).toHaveAccessibleName(name)
    expect(button).toHaveTextContent(text === '' ? /^$/ : text)
  })

  it('opens a sheet named Filters that holds its children', async () => {
    const user = userEvent.setup()
    const { baseElement } = render(<FiltersSheet count={2}>switches</FiltersSheet>)
    expect(screen.queryByText('switches')).toBeNull()
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog', { name: 'Filters' })).toHaveTextContent('switches')
    expect(await axe(baseElement)).toHaveNoViolations()
  })
})
