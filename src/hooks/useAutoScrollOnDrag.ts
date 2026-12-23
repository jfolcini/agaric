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
 * (per docs/UX.md §"JS-driven animations ignore global reduced-motion CSS").
 * When the user prefers reduced motion we skip the loop entirely: a
 * continuous edge-scroll is exactly the kind of unexpected sustained
 * motion that preference is meant to suppress, and forcing a single jump
 * per pointermove would surprise the user mid-drag instead.
 *
 * @param containerRef - ref to the scrollable container element
 * @param active - whether a drag is currently in progress
 * @param axis - the axis to scroll along
 */

import { type RefObject, useEffect, useRef } from 'react'

import { shouldReduceMotion } from '@/lib/preferences'

/** Distance in px from viewport edge that triggers auto-scroll. */
export const SCROLL_ZONE = 50

/** Maximum scroll speed in px per animation frame (~900px/s at 60fps). */
export const MAX_SPEED = 15

export function useAutoScrollOnDrag(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  axis: 'x' | 'y' = 'y',
): void {
  /** Null until the drag's first move: where the last drag ended says nothing about this one. */
  const pointer = useRef<number | null>(null)
  const rafId = useRef<number | null>(null)

  // Track pointer position via a global pointermove listener while dragging
  useEffect(() => {
    if (!active) return
    pointer.current = null

    const handlePointerMove = (e: PointerEvent) => {
      pointer.current = axis === 'x' ? e.clientX : e.clientY
    }

    document.addEventListener('pointermove', handlePointerMove)
    return () => {
      document.removeEventListener('pointermove', handlePointerMove)
    }
  }, [active, axis])

  // Run the auto-scroll RAF loop while dragging
  useEffect(() => {
    if (!active) return

    // Suppress the auto-scroll loop entirely under reduced motion. The
    // pointer-tracking effect above still runs so the drag itself works;
    // only the continuous near-edge scrolling is disabled.
    if (shouldReduceMotion()) return

    const tick = () => {
      const container = containerRef.current
      const at = pointer.current
      if (!container || at === null) {
        rafId.current = requestAnimationFrame(tick)
        return
      }

      const rect = container.getBoundingClientRect()
      const distFromStart = at - (axis === 'x' ? rect.left : rect.top)
      const distFromEnd = (axis === 'x' ? rect.right : rect.bottom) - at

      let speed = 0
      if (distFromStart < SCROLL_ZONE && distFromStart >= 0) {
        speed = -((SCROLL_ZONE - distFromStart) / SCROLL_ZONE) * MAX_SPEED
      } else if (distFromEnd < SCROLL_ZONE && distFromEnd >= 0) {
        speed = ((SCROLL_ZONE - distFromEnd) / SCROLL_ZONE) * MAX_SPEED
      }
      if (speed !== 0 && axis === 'x') container.scrollLeft += speed
      else if (speed !== 0) container.scrollTop += speed

      rafId.current = requestAnimationFrame(tick)
    }

    rafId.current = requestAnimationFrame(tick)

    return () => {
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current)
        rafId.current = null
      }
    }
  }, [active, axis, containerRef])
}
