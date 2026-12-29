import { fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { useFocusAddedRow } from '@/components/properties/use-focus-added-row'

function Rows() {
  const rows = useRef<HTMLDivElement>(null)
  const [keys, setKeys] = useState(['mood'])
  const focusAdded = useFocusAddedRow(rows)
  return (
    <div ref={rows}>
      {keys.map((key) => (
        <div key={key} data-property-row={key}>
          <span data-slot="filter-pill">
            <button type="button">Remove</button>
          </span>
          <input aria-label={key} defaultValue="held" />
        </div>
      ))}
      <button type="button" onClick={() => focusAdded('memo')}>
        ask
      </button>
      <button type="button" onClick={() => setKeys((k) => [...k, 'memo'])}>
        add
      </button>
    </div>
  )
}

describe('useFocusAddedRow', () => {
  it('focuses the field of the added row once it is there, over what it holds, and once', () => {
    render(<Rows />)
    fireEvent.click(screen.getByText('ask'))
    expect(document.body).toHaveFocus()
    fireEvent.click(screen.getByText('add'))
    const field = screen.getByLabelText<HTMLInputElement>('memo')
    expect(field).toHaveFocus()
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4])

    screen.getByLabelText('mood').focus()
    fireEvent.click(screen.getByText('add'))
    expect(screen.getByLabelText('mood')).toHaveFocus()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<Rows />)
    expect(await axe(container)).toHaveNoViolations()
  })
})
