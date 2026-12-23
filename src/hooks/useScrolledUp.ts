import { useEffect, useState } from 'react'

/** Scroll travel (px) that counts as a direction, so jitter does not flicker it. */
const SCROLL_SLOP = 8

const INPUT_EVENTS = ['touchstart', 'wheel', 'keydown', 'pointerdown'] as const

/**
 * False after the user scrolls down in the view's content, true after a scroll up, whoever
 * makes it.
 */
export function useScrolledUp(): boolean {
  const [up, setUp] = useState(true)
  useEffect(() => {
    const last = new WeakMap<EventTarget, number>()
    // Scroll restore sets the position of a just-remounted view with no input behind
    // it, in as many steps as the view's content takes to load.
    let userActed = false
    const onInput = () => {
      userActed = true
    }
    // The scroll a tap leads to is the app's: Journal goes down to today.
    const onClick = () => {
      userActed = false
    }
    const onScroll = (e: Event) => {
      // A popup's own list (a Select scrolling to its chosen option) is not the
      // user reading down the screen, so only the view's content counts.
      const el = e.target
      if (!(el instanceof Element) || !el.closest('#main-content')) return
      const top = el.scrollTop
      const prev = last.get(el) ?? 0
      if (Math.abs(top - prev) < SCROLL_SLOP) return
      if (userActed || top < prev) setUp(top < prev)
      last.set(el, top)
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    document.addEventListener('click', onClick, { capture: true })
    for (const type of INPUT_EVENTS)
      document.addEventListener(type, onInput, { capture: true, passive: true })
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true })
      document.removeEventListener('click', onClick, { capture: true })
      for (const type of INPUT_EVENTS)
        document.removeEventListener(type, onInput, { capture: true })
    }
  }, [])
  return up
}
