/**
 * useAutoScrollOnDrag — auto-scrolls a container when the drag pointer
 * approaches its start or end edge on `axis`: top and bottom for `'y'`, left
 * and right for `'x'`. The edges come from the container's live rect each frame.
 *
 * Uses requestAnimationFrame for smooth 60fps scrolling with speed that
 * increases proportionally as the pointer gets closer to the edge.
 *
 * Honours the motion preference (`shouldReduceMotion`) — the global CSS rule covers
 * CSS animations, but this JS-driven RAF loop has to opt out manually
 * (per docs/UX.md, "JS-driven animations ignore global reduced-motion CSS").
 * When the user prefers reduced motion we skip the loop entirely: a
 * continuous edge-scroll is exactly the kind of unexpected sustained
 * motion that preference is meant to suppress, and forcing a single jump
 * per pointermove would surprise the user mid-drag instead.
 *
 * `useAutoScrollUnderPointer` does it for whichever scroll area the pointer is
 * over, where a drag passes several.
 */

import { type RefObject, useCallback, useEffect, useRef } from 'react'

import type { Point } from '@/hooks/useDropDay'
import { shouldReduceMotion } from '@/lib/preferences'

/** Distance in px from viewport edge that triggers auto-scroll. */
export const SCROLL_ZONE = 50

/** Maximum scroll speed in px per animation frame (~900px/s at 60fps). */
export const MAX_SPEED = 15

/** `coveredStart` and `coveredEnd` px at the ends are under something, and as good as the edge. */
function edgeSpeed(
  at: number,
  start: number,
  end: number,
  coveredStart = 0,
  coveredEnd = 0,
): number {
  const distFromStart = Math.max(at - start - coveredStart, Math.min(at - start, 0))
  const distFromEnd = Math.max(end - coveredEnd - at, Math.min(end - at, 0))
  if (distFromStart < SCROLL_ZONE && distFromStart >= 0) {
    return -((SCROLL_ZONE - distFromStart) / SCROLL_ZONE) * MAX_SPEED
  }
  if (distFromEnd < SCROLL_ZONE && distFromEnd >= 0) {
    return ((SCROLL_ZONE - distFromEnd) / SCROLL_ZONE) * MAX_SPEED
  }
  return 0
}

/**
 * How far to scroll `area` in a frame for a pointer at `y`: the row of recent pages covers its top,
 * a phone's bottom bar its foot.
 */
export function edgeSpeedY(area: HTMLElement, y: number): number {
  const { top, bottom } = area.getBoundingClientRect()
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(area)
  const covered = [scrollPaddingTop, scrollPaddingBottom].map((px) => Number.parseFloat(px) || 0)
  return edgeSpeed(y, top, bottom, ...covered)
}

/** Runs `scroll` with the pointer's place in every frame of a drag. */
function useScrollFrames(active: boolean, scroll: (pointer: Point) => void): void {
  /** Null until the drag's first move: where the last drag ended says nothing about this one. */
  const pointer = useRef<Point | null>(null)
  const rafId = useRef<number | null>(null)

  // Track pointer position via a global pointermove listener while dragging
  useEffect(() => {
    if (!active) return
    pointer.current = null

    const handlePointerMove = (e: PointerEvent) => {
      // Not a second finger.
      if (e.isPrimary) pointer.current = { x: e.clientX, y: e.clientY }
    }

    document.addEventListener('pointermove', handlePointerMove)
    return () => {
      document.removeEventListener('pointermove', handlePointerMove)
    }
  }, [active])

  // Run the auto-scroll RAF loop while dragging
  useEffect(() => {
    if (!active) return

    // Suppress the auto-scroll loop entirely under reduced motion. The
    // pointer-tracking effect above still runs so the drag itself works;
    // only the continuous near-edge scrolling is disabled.
    if (shouldReduceMotion()) return

    const tick = () => {
      if (pointer.current) scroll(pointer.current)
      rafId.current = requestAnimationFrame(tick)
    }

    rafId.current = requestAnimationFrame(tick)

    return () => {
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current)
        rafId.current = null
      }
    }
  }, [active, scroll])
}

/**
 * @param containerRef - ref to the scrollable container element
 * @param active - whether a drag is currently in progress
 * @param axis - the axis to scroll along
 */
export function useAutoScrollOnDrag(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  axis: 'x' | 'y' = 'y',
): void {
  const scroll = useCallback(
    (pointer: Point) => {
      const container = containerRef.current
      if (!container) return
      if (axis === 'x') {
        const rect = container.getBoundingClientRect()
        const speed = edgeSpeed(pointer.x, rect.left, rect.right)
        if (speed !== 0) container.scrollLeft += speed
      } else {
        const speed = edgeSpeedY(container, pointer.y)
        if (speed !== 0) container.scrollTop += speed
      }
    },
    [axis, containerRef],
  )
  useScrollFrames(active, scroll)
}

const SCROLL_AREA = '[data-slot="scroll-area-viewport"]'

/** Scrolls the innermost scroll area under `pointer` that is near an edge and has more past it. */
function scrollAreaUnder({ x, y }: Point): void {
  const under = document.elementsFromPoint(x, y)
  if (under[0]?.closest('[role="dialog"]')) return
  // Not only the topmost element's: a phone's bottom bar lies over the page's end.
  let area = under.find((el) => el.closest(SCROLL_AREA))?.closest<HTMLElement>(SCROLL_AREA)
  while (area) {
    const { scrollTop, scrollLeft } = area
    area.scrollTop += edgeSpeedY(area, y)
    // Without a scrollbar for it, the sideways overflow is hidden, not scrolled.
    if (area.style.overflowX === 'scroll') {
      const { left, right } = area.getBoundingClientRect()
      area.scrollLeft += edgeSpeed(x, left, right)
    }
    if (area.scrollTop !== scrollTop || area.scrollLeft !== scrollLeft) return
    area = area.parentElement?.closest<HTMLElement>(SCROLL_AREA)
  }
}

export function useAutoScrollUnderPointer(active: boolean): void {
  useScrollFrames(active, scrollAreaUnder)
}
