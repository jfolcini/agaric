/**
 * FilterBar — the shared filter-bar layout: chips on their own row,
 * then Add filter, Clear all and the view's trailing controls.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { FilterBar } from '@/components/filters/FilterBar'

function renderBar(hasChips: boolean, onClearAll = vi.fn()) {
  return render(
    <FilterBar
      hasChips={hasChips}
      chips={<span>chip</span>}
      addFilter={<button type="button">Add filter</button>}
      onClearAll={onClearAll}
      trailing={<span>trailing</span>}
    />,
  )
}

describe('FilterBar', () => {
  it('leaves out the chips row and Clear all without chips', () => {
    const { container } = renderBar(false)
    expect(container.querySelector('[data-slot="filter-bar-chips"]')).toBeNull()
    expect(screen.queryByText('chip')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
    expect(screen.getByText('trailing')).toBeInTheDocument()
  })

  it('puts the chips on a row above Add filter, then Clear all, then the trailing controls', () => {
    const { container } = renderBar(true)
    const chipsRow = container.querySelector('[data-slot="filter-bar-chips"]')
    const actionsRow = container.querySelector('[data-slot="filter-bar-actions"]')
    expect(chipsRow?.textContent).toBe('chip')
    expect(chipsRow?.nextElementSibling).toBe(actionsRow)
    expect([...(actionsRow?.children ?? [])].map((el) => el.textContent)).toEqual([
      'Add filter',
      'Clear all',
      'trailing',
    ])
  })

  it('clears on a click, and the focus stays where it was', async () => {
    const onClearAll = vi.fn()
    renderBar(true, onClearAll)
    const addFilter = screen.getByRole('button', { name: 'Add filter' })
    addFilter.focus()
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(onClearAll).toHaveBeenCalledOnce()
    expect(addFilter).toHaveFocus()
  })

  it('as a line has the chips alone, and is absent without one', () => {
    const bar = (hasChips: boolean) => (
      <FilterBar line hasChips={hasChips} chips={<span>chip</span>} addFilter={<b>add</b>} />
    )
    const { container, rerender } = render(bar(true))
    expect(screen.getByText('chip')).toBeInTheDocument()
    expect(screen.queryByText('add')).toBeNull()
    rerender(bar(false))
    expect(container).toBeEmptyDOMElement()
  })

  it('has no a11y violations', async () => {
    const { container } = renderBar(true)
    expect(await axe(container)).toHaveNoViolations()
  })
})
