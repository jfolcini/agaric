/** Tests for useDropDay: which day a pointer is on, and what a task held on an element does. */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { putUnderPointer } from '@/__tests__/helpers/pointer-drag'
import { dropDayAt, useDropDay, useDropHold } from '@/hooks/useDropDay'

const POINT = { x: 1, y: 1 }

describe('dropDayAt', () => {
  function renderList() {
    render(
      <>
        <p data-drop-date="behind">Page</p>
        <ul aria-label="tasks">
          <li data-testid="box" data-drop-date="2099-01-02" />
          <li>Row</li>
        </ul>
        <ul>
          <li>Row of another list</li>
        </ul>
      </>,
    )
  }
  afterEach(() => putUnderPointer(null))
  function stack(...els: Element[]) {
    document.elementFromPoint = () => els[0] ?? null
    document.elementsFromPoint = () => els
  }

  it('is the day drawn behind a row of its list', () => {
    renderList()
    stack(screen.getByText('Row'), screen.getByTestId('box'), screen.getByText('Page'))
    expect(dropDayAt(POINT)).toBe(screen.getByTestId('box'))
  })

  it('is none for a row that has no day, nor for what covers a day', () => {
    renderList()
    stack(screen.getByText('Row'), screen.getByText('Page'))
    expect(dropDayAt(POINT)).toBeNull()
    stack(screen.getByText('Row of another list'), screen.getByTestId('box'))
    expect(dropDayAt(POINT)).toBeNull()
    stack()
    expect(dropDayAt(POINT)).toBeNull()
  })
})

describe('a task held on what useDropHold marks', () => {
  const onHold = vi.fn()
  function Held({ lifted, does = onHold }: { lifted: boolean; does?: () => void }) {
    useDropDay(lifted, null)
    const ref = useDropHold(does)
    return (
      <button ref={ref} type="button">
        <span>Calendar</span>
      </button>
    )
  }
  const pass = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  const moveOn = (el: Element | null) => {
    document.elementFromPoint = (x, y) => (x === 3 && y === 7 ? el : null)
    fireEvent.pointerMove(document, { clientX: 3, clientY: 7 })
  }
  beforeEach(() => {
    vi.useFakeTimers()
    onHold.mockClear()
    return () => {
      vi.useRealTimers()
      putUnderPointer(null)
    }
  })

  it('acts after a moment, and again while it stays, however it moves on it', () => {
    render(<Held lifted />)
    moveOn(screen.getByText('Calendar'))
    pass(400)
    moveOn(screen.getByRole('button'))
    expect(onHold).not.toHaveBeenCalled()
    pass(200)
    expect(onHold).toHaveBeenCalledTimes(1)
    pass(1200)
    expect(onHold).toHaveBeenCalledTimes(3)
  })

  it('does what it was last drawn with, as an arrow whose next month is another one now', () => {
    const { rerender } = render(<Held lifted />)
    const next = vi.fn()
    rerender(<Held lifted does={next} />)
    moveOn(screen.getByRole('button'))
    pass(600)
    expect(next).toHaveBeenCalledOnce()
    expect(onHold).not.toHaveBeenCalled()
  })

  it('does not once the task has moved off, or was let go', () => {
    const { rerender } = render(<Held lifted />)
    moveOn(screen.getByText('Calendar'))
    moveOn(document.body)
    pass(2000)
    moveOn(screen.getByText('Calendar'))
    rerender(<Held lifted={false} />)
    pass(2000)
    expect(onHold).not.toHaveBeenCalled()
  })

  it('does not without a task', () => {
    render(<Held lifted={false} />)
    moveOn(screen.getByText('Calendar'))
    pass(2000)
    expect(onHold).not.toHaveBeenCalled()
  })
})
