/**
 * How many tasks a day in Month has room for: as many as the pane leaves each
 * week once the month fills it, and two at the least.
 */

import { type RefObject, useLayoutEffect, useState } from 'react'

const MIN_LINES = 2

/** The row of weekday names over the days, and the pane's foot. */
const AROUND_WEEKS = 29 + 24

/** A cell's padding, its number, its first words and its "3 more". */
const AROUND_TASKS = 12 + 28 + 16 + 16

/** A task's line. */
const LINE = 16

export function useMonthTaskLines(
  grid: RefObject<HTMLElement | null>,
  weeks: number,
  enabled: boolean,
): number {
  const [lines, setLines] = useState(MIN_LINES)
  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>('[data-slot="main-content"]')
    if (!enabled || !pane || !grid.current) return
    const { top } = grid.current.getBoundingClientRect()
    const above = top - pane.getBoundingClientRect().top + pane.scrollTop
    const measure = () => {
      const week = (pane.clientHeight - above - AROUND_WEEKS) / weeks
      setLines(Math.max(MIN_LINES, Math.floor((week - AROUND_TASKS) / LINE)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [grid, weeks, enabled])
  return enabled ? lines : MIN_LINES
}
