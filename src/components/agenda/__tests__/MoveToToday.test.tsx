/**
 * One press, one move. What the move writes is in `block-value-write.test.ts`;
 * what each view hands the button is in that view's test.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { MoveToToday } from '@/components/agenda/MoveToToday'

const mockedMoveToToday = vi.hoisted(() =>
  vi.fn<typeof import('@/hooks/block-value-write').moveToToday>(),
)
vi.mock('@/hooks/block-value-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/block-value-write')>()),
  moveToToday: mockedMoveToToday,
}))

const late = (due_date: string) => [makeBlockRow({ id: 'T1', todo_state: 'TODO', due_date })]
const button = () => screen.getByRole('button', { name: 'Move to today' })

describe('MoveToToday', () => {
  beforeEach(() => {
    mockedMoveToToday.mockReset().mockResolvedValue(true)
  })

  it('takes one press, by key or mouse, until the list is read again', async () => {
    const user = userEvent.setup()
    const { container, rerender } = render(<MoveToToday tasks={late('2020-01-01')} />)
    button().focus()
    await user.keyboard('{Enter}{Enter}')
    await user.dblClick(button())
    // The same tasks in a new array are the same list.
    rerender(<MoveToToday tasks={late('2020-01-01')} />)
    await user.click(button())
    expect(mockedMoveToToday).toHaveBeenCalledOnce()

    // Moved, then put back by Undo.
    rerender(<MoveToToday tasks={late('2099-01-01')} />)
    rerender(<MoveToToday tasks={late('2020-01-01')} />)
    await user.click(button())
    expect(mockedMoveToToday).toHaveBeenCalledTimes(2)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('takes the next press where nothing moved', async () => {
    const user = userEvent.setup()
    mockedMoveToToday.mockResolvedValue(false)
    render(<MoveToToday tasks={late('2020-01-01')} />)
    await user.click(button())
    await user.click(button())
    expect(mockedMoveToToday).toHaveBeenCalledTimes(2)
  })
})
