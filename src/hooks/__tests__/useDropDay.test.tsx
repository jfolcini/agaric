/** Tests for useDropDay: which day a pointer is on, and what a task held on an element does. */

import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { putUnderPointer } from '@/__tests__/helpers/pointer-drag'
import { dropDayAt, onceDragEnds, useDropDay, useDropHold } from '@/hooks/useDropDay'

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

describe('the day under a lifted task', () => {
  it('is outlined as the page scrolls it under a still pointer, and none once let go', () => {
    const { rerender } = render(<Days lifted />)
    putUnderPointer(screen.getByText('Friday'))
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 1, clientY: 1 })
    expect(outlined()).toEqual(['Friday'])

    putUnderPointer(screen.getByText('Saturday'))
    // A scroll does not bubble.
    fireEvent.scroll(screen.getByRole('list'))
    expect(outlined()).toEqual(['Saturday'])

    rerender(<Days lifted={false} />)
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 1, clientY: 1 })
    fireEvent.scroll(screen.getByRole('list'))
    expect(outlined()).toEqual([])
  })

  it('is no longer looked for once the drag is over', () => {
    const left = listenersLeftBy(document, () => {
      const { result, unmount } = renderHook(() => useDropDay(true, null))
      expect(result.current()).toBeNull()
      unmount()
    })
    expect(left).toEqual([])
  })

  function Days({ lifted }: { lifted: boolean }) {
    useDropDay(lifted, null)
    return (
      <ul>
        <li data-drop-date="2099-01-02">Friday</li>
        <li data-drop-date="2099-01-03">Saturday</li>
      </ul>
    )
  }
  const outlined = () =>
    screen
      .getAllByRole('listitem')
      .flatMap((day) => (day.hasAttribute('data-drop-over') ? day.textContent : []))
  afterEach(() => putUnderPointer(null))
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
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 3, clientY: 7 })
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

it('onceDragEnds acts at the end of the drag under way, and of no later one', () => {
  const ended = vi.fn()
  const { rerender } = renderHook(({ lifted }) => useDropDay(lifted, null), {
    initialProps: { lifted: true },
  })
  onceDragEnds(ended)
  expect(ended).not.toHaveBeenCalled()
  for (const lifted of [false, true, false]) rerender({ lifted })
  expect(ended).toHaveBeenCalledTimes(1)
})
