/**
 * Tests for the pointer sensor every drag in the app starts with: a drag is told
 * of its end however soon after its start it comes.
 */

import { DndContext, useDraggable, useSensors } from '@dnd-kit/core'
import { act, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { usePointerDragSensor } from '@/components/layout/reorder-dnd'
import { useIsTouch } from '@/hooks/useIsTouch'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

const told: string[] = []

function Row(): ReactElement {
  const { setNodeRef, listeners } = useDraggable({ id: 'row' })
  return (
    <button type="button" ref={setNodeRef} {...listeners}>
      Row
    </button>
  )
}

function List(): ReactElement {
  return (
    <DndContext
      sensors={useSensors(usePointerDragSensor())}
      onDragStart={() => told.push('start')}
      onDragEnd={() => told.push('end')}
      onDragCancel={() => told.push('cancel')}
    >
      <Row />
    </DndContext>
  )
}

beforeEach(() => {
  told.length = 0
  vi.useFakeTimers()
})

afterEach(() => vi.useRealTimers())

// Each gesture is one `act`, which holds back what React has yet to render: the busy page.
describe('usePointerDragSensor', () => {
  it('ends a drag let go of before the page has drawn its start', () => {
    render(<List />)
    const row = screen.getByRole('button', { name: 'Row' })
    const pointer = (type: string, clientY: number) =>
      row.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, clientX: 5, clientY }),
      )

    act(() => {
      pointer('pointerdown', 5)
      pointer('pointermove', 30)
      pointer('pointerup', 30)
    })

    expect(told).toEqual(['start', 'end'])
  })

  it('ends a hold lifted as it becomes a drag', () => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    render(<List />)
    const row = screen.getByRole('button', { name: 'Row' })
    const finger = (type: string, on: 'touches' | 'changedTouches') =>
      row.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          [on]: [new Touch({ identifier: 1, target: row, clientX: 5, clientY: 5 })],
        }),
      )

    act(() => {
      finger('touchstart', 'touches')
      vi.advanceTimersByTime(LONG_PRESS_DELAY)
      finger('touchend', 'changedTouches')
    })

    expect(told).toEqual(['start', 'end'])
  })
})
