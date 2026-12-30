/**
 * SelectionBar: it floats in the pane rather than in the scroller, and the second press of a double
 * click presses nothing in it, though it does in a menu it opened. Its place at the foot and the room it claims are
 * `BatchActionToolbar.test.tsx`'s and `e2e/nothing-moves.spec.ts`'s.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { SelectionBar } from '@/components/common/SelectionBar'

describe('SelectionBar', () => {
  it('floats in the pane, outside what scrolls', async () => {
    const { container } = render(
      <main data-slot="sidebar-inset">
        <div data-testid="scroller" />
      </main>,
    )
    render(
      <SelectionBar data-testid="bar">
        <button type="button">Delete</button>
      </SelectionBar>,
      { container: screen.getByTestId('scroller') },
    )
    expect(screen.getByTestId('bar').parentElement).toBe(screen.getByRole('main'))
    expect(await axe(container)).toHaveNoViolations()
  })

  it('hears a press, and not the second one of a double click', () => {
    const onClick = vi.fn()
    render(
      <SelectionBar>
        <button type="button" onClick={onClick}>
          Delete
        </button>
      </SelectionBar>,
    )
    const button = screen.getByRole('button', { name: 'Delete' })
    fireEvent.click(button, { detail: 2 })
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(button, { detail: 1 })
    // A key's click counts none.
    fireEvent.click(button, { detail: 0 })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('leaves a double click in what it opened alone', () => {
    const onClick = vi.fn()
    const next = (
      <button type="button" onClick={onClick}>
        Next month
      </button>
    )
    render(<SelectionBar>{createPortal(next, document.body)}</SelectionBar>)
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }), { detail: 2 })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
