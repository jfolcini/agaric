/**
 * One press, one move. What the move writes is in `block-value-write.test.ts`;
 * what each view hands the button is in that view's test.
 */

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { MoveToToday } from '@/components/agenda/MoveToToday'

const mockedMoveLateTasks = vi.hoisted(() =>
  vi.fn<typeof import('@/hooks/block-value-write').moveLateTasks>(),
)
vi.mock('@/hooks/block-value-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/block-value-write')>()),
  moveLateTasks: mockedMoveLateTasks,
}))

const late = (due_date: string) => [makeBlockRow({ id: 'T1', todo_state: 'TODO', due_date })]
const button = () => screen.getByRole('button', { name: 'Move to today' })

describe('MoveToToday', () => {
  beforeEach(() => {
    mockedMoveLateTasks.mockReset().mockResolvedValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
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
    expect(mockedMoveLateTasks).toHaveBeenCalledOnce()

    // Moved, then put back by Undo.
    rerender(<MoveToToday tasks={late('2099-01-01')} />)
    rerender(<MoveToToday tasks={late('2020-01-01')} />)
    await user.click(button())
    expect(mockedMoveLateTasks).toHaveBeenCalledTimes(2)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('takes the next press where nothing moved', async () => {
    const user = userEvent.setup()
    mockedMoveLateTasks.mockResolvedValue(false)
    render(<MoveToToday tasks={late('2020-01-01')} />)
    await user.click(button())
    await user.click(button())
    expect(mockedMoveLateTasks).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Tomorrow Thu, Mar 12', '2099-03-12'],
    ['Next week Mon, Mar 16', '2099-03-16'],
  ])('moves them to %s from the menu beside it', async (name, day) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 12) })
    const user = userEvent.setup()
    const tasks = late('2020-01-01')
    render(<MoveToToday tasks={tasks} />)
    await user.click(screen.getByRole('button', { name: 'Move to another day' }))
    const menu = screen.getByRole('dialog', { name: 'Move to another day' })
    expect(await axe(menu)).toHaveNoViolations()

    await user.click(within(menu).getByRole('button', { name }))
    expect(mockedMoveLateTasks).toHaveBeenCalledExactlyOnceWith(tasks, day)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('moves them to a typed date, and opens on the days the next time', async () => {
    const user = userEvent.setup()
    const tasks = late('2020-01-01')
    render(<MoveToToday tasks={tasks} />)
    const arrow = screen.getByRole('button', { name: 'Move to another day' })
    await user.click(arrow)
    await user.click(screen.getByRole('button', { name: 'Pick a date…' }))
    await user.type(await screen.findByRole('textbox'), '2099-02-03{Enter}')
    expect(mockedMoveLateTasks).toHaveBeenCalledExactlyOnceWith(tasks, '2099-02-03')

    await user.click(arrow)
    expect(screen.getByRole('button', { name: /^Tomorrow/ })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
