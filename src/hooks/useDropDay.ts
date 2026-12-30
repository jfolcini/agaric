/**
 * The days a dragged task can be dropped on: whatever carries `data-drop-date`,
 * an ISO date or `NO_DATE`. They are looked up under the pointer rather than
 * registered with dnd-kit, because the notes, the lists and the header are in
 * different `DndContext`s, or in none.
 */

import { type RefCallback, useCallback, useEffect, useLayoutEffect, useRef } from 'react'

/** The `data-drop-date` of a place where a task has no date. */
export const NO_DATE = 'none'

/** How a day looks while a drop on it would be taken. */
export const DROP_DAY_CLASS =
  'data-drop-over:ring-2 data-drop-over:ring-ring data-drop-over:bg-ring/5'

export interface Point {
  x: number
  y: number
}

/** The day at `point`. A virtual list's rows are drawn over its days (`DropDayBoxes`), not in them. */
export function dropDayAt({ x, y }: Point): HTMLElement | null {
  const top = document.elementFromPoint(x, y)
  const own = dropDayOf(top)
  if (own) return own
  const list = top?.closest('ul:has(> [data-drop-date])')
  if (!list) return null
  const isDay = (el: Element) => el.parentElement === list && el.matches('[data-drop-date]')
  return (document.elementsFromPoint(x, y) as HTMLElement[]).find(isDay) ?? null
}

/** The day `target` stands on, if it is on one. */
export function dropDayOf(target: EventTarget | null): HTMLElement | null {
  return (target as Element | null)?.closest<HTMLElement>('[data-drop-date]') ?? null
}

/** How long a task stays on what `useDropHold` marks before that acts, and between its turns. */
const HOLD_MS = 600
const HOLD_EVENT = 'drop-hold'

/** Marks an element that does `act` while a dragged task stays on it, again and again. */
export function useDropHold(act: () => void): RefCallback<HTMLElement> {
  const latest = useRef(act)
  useLayoutEffect(() => {
    latest.current = act
  })
  return useCallback((el: HTMLElement | null) => {
    if (!el) return
    const onHold = () => latest.current()
    el.dataset['dropHold'] = ''
    // Not a click: dnd-kit swallows those during a drag.
    el.addEventListener(HOLD_EVENT, onHold)
    return () => el.removeEventListener(HOLD_EVENT, onHold)
  }, [])
}

const DROP_END_EVENT = 'drop-end'

/** Runs `act` once when the drag under way is over, by a drop or without one. */
export function onceDragEnds(act: () => void): void {
  document.addEventListener(DROP_END_EVENT, act, { once: true })
}

/** Keeps `useDropHold`'s element under the pointer acting; the returned function follows it. */
function useHeld(): (point: Point | null) => void {
  const held = useRef<{ el: Element; timer: number } | null>(null)
  return useCallback((point) => {
    const el =
      point && (document.elementFromPoint(point.x, point.y)?.closest('[data-drop-hold]') ?? null)
    if (el === (held.current?.el ?? null)) return
    if (held.current) window.clearInterval(held.current.timer)
    held.current = el && {
      el,
      timer: window.setInterval(() => el.dispatchEvent(new Event(HOLD_EVENT)), HOLD_MS),
    }
  }, [])
}

/**
 * While `lifted`, outlines the day under the pointer, except `from`, the one the
 * task stood on, and *No date* for what never has one (`takesNoDate`). The
 * returned function reads that day's `data-drop-date` for the drop: a refetch can
 * have moved what was under the pointer since.
 */
export function useDropDay(
  lifted: boolean,
  from: string | null,
  takesNoDate = true,
): () => string | null {
  const pointer = useRef<Point | null>(null)
  const outlined = useRef<HTMLElement | null>(null)
  const hold = useHeld()

  const look = useCallback((): string | null => {
    const day = pointer.current && dropDayAt(pointer.current)
    const date = day?.dataset['dropDate']
    const over = date === from || (date === NO_DATE && !takesNoDate) ? null : day
    if (over !== outlined.current) {
      outlined.current?.removeAttribute('data-drop-over')
      over?.setAttribute('data-drop-over', '')
      outlined.current = over
    }
    return over?.dataset['dropDate'] ?? null
  }, [from, takesNoDate])

  useEffect(() => {
    if (!lifted) return
    const onPointer = (e: PointerEvent) => {
      // Not a second finger.
      if (!e.isPrimary) return
      pointer.current = { x: e.clientX, y: e.clientY }
      look()
      hold(pointer.current)
    }
    document.addEventListener('pointermove', onPointer, true)
    // The page scrolls under a pointer held still at its edge.
    document.addEventListener('scroll', look, true)
    return () => {
      document.removeEventListener('pointermove', onPointer, true)
      document.removeEventListener('scroll', look, true)
      pointer.current = null
      hold(null)
      outlined.current?.removeAttribute('data-drop-over')
      outlined.current = null
      document.dispatchEvent(new Event(DROP_END_EVENT))
    }
  }, [lifted, look, hold])

  return look
}
