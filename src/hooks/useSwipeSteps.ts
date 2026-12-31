/** A finger's sideways swipe, as a step to the next page or back to the one before. */

import { useRef } from 'react'

/** How far a finger goes, in px, before it turns the page. */
export const SWIPE_MIN_DISTANCE = 50

/**
 * Touch props that call `step` with 1 for a swipe to the left, as one turns a page, and -1 to the
 * right. A finger that `isHolding` something on its way carries it, and swipes nothing.
 */
export function useSwipeSteps(step: (by: 1 | -1) => void, isHolding?: () => boolean) {
  const start = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const touch = e.touches[0]
      // A second finger is a pinch, not a swipe.
      start.current =
        e.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null
    },
    // Asked on the way: what was held is let go before the end is heard.
    onTouchMove: () => {
      if (start.current !== null && isHolding?.()) start.current = null
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const from = start.current
      const touch = e.changedTouches[0]
      start.current = null
      if (from === null || !touch) return
      const dx = touch.clientX - from.x
      const dy = touch.clientY - from.y
      if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < 2 * Math.abs(dy)) return
      step(dx < 0 ? 1 : -1)
    },
  }
}
