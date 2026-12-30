import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { useMonthTaskLines } from '@/hooks/useMonthTaskLines'

describe('useMonthTaskLines', () => {
  afterEach(() => document.body.replaceChildren())

  /** The lines of a month of `weeks` in a pane `height` tall, with 80 px over the grid. */
  function linesIn(height: number, weeks = 5, enabled = true) {
    const pane = document.createElement('main')
    pane.dataset['slot'] = 'main-content'
    Object.defineProperty(pane, 'clientHeight', { value: height })
    const grid = document.createElement('div')
    grid.getBoundingClientRect = () => ({ top: 80 }) as DOMRect
    pane.append(grid)
    document.body.append(pane)
    return renderHook(() => useMonthTaskLines({ current: grid }, weeks, enabled)).result.current
  }

  // What is left of the pane, 133 px less, is the weeks': 72 px of each are not for tasks.
  it.each([
    [600, 5, 2],
    [133 + 5 * (72 + 16 * 4) - 1, 5, 3],
    [133 + 5 * (72 + 16 * 4), 5, 4],
    [133 + 5 * (72 + 16 * 4), 6, 2],
    [1400, 5, 11],
  ])('in a pane %i px tall, a month of %i weeks has room for %i', (height, weeks, lines) => {
    expect(linesIn(height, weeks)).toBe(lines)
  })

  it('has two where the cells have no words', () => {
    expect(linesIn(1400, 5, false)).toBe(2)
  })
})
