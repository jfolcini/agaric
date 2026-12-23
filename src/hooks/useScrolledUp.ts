import { type RefObject, useEffect, useState } from 'react'

/** Scroll travel (px) that counts as a direction, so jitter does not flicker it. */
const SCROLL_SLOP = 8

const INPUT_EVENTS = ['touchstart', 'wheel', 'keydown', 'pointerdown'] as const

/** The keys that scroll. After any other, a scroll is the app's: Enter in *Find in page*. */
const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '])

type Turn = 'up' | 'down'

/**
 * Tells `listener` of every scroll in the view's content: the direction, once it has
 * travelled far enough to have one, and whether the user made it.
 */
function onContentScroll(
  listener: (scroller: Element, turn: Turn | null, byUser: boolean) => void,
): () => void {
  const last = new WeakMap<EventTarget, number>()
  // Scroll restore sets the position of a just-remounted view with no input behind
  // it, in as many steps as the view's content takes to load.
  let userActed = false
  const onInput = (e: Event) => {
    if (e instanceof KeyboardEvent) userActed = SCROLL_KEYS.has(e.key)
    // A mouse's own Back and Forward buttons come after its first three.
    else userActed = !(e instanceof MouseEvent && e.button > 2)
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
    const turned = Math.abs(top - prev) >= SCROLL_SLOP
    if (turned) last.set(el, top)
    listener(el, turned ? (top < prev ? 'up' : 'down') : null, userActed)
  }
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  document.addEventListener('click', onClick, { capture: true })
  for (const type of INPUT_EVENTS)
    document.addEventListener(type, onInput, { capture: true, passive: true })
  return () => {
    document.removeEventListener('scroll', onScroll, { capture: true })
    document.removeEventListener('click', onClick, { capture: true })
    for (const type of INPUT_EVENTS) document.removeEventListener(type, onInput, { capture: true })
  }
}

/**
 * False after the user scrolls down in the view's content, true after a scroll up, whoever
 * makes it.
 */
export function useScrolledUp(): boolean {
  const [up, setUp] = useState(true)
  useEffect(
    () =>
      onContentScroll((_, turn, byUser) => {
        if (turn === 'up' || (turn === 'down' && byUser)) setUp(turn === 'up')
      }),
    [],
  )
  return up
}

/**
 * Where the reader is in the view: at its `top` until `row`'s own height has scrolled by,
 * then the way they last scrolled. A list with its own scroller does not count: `row` going
 * would give it no room.
 */
export function useScrollPast(row: RefObject<HTMLElement | null>): 'top' | Turn {
  const [at, setAt] = useState<'top' | Turn>('top')
  useEffect(
    () =>
      onContentScroll((scroller, turn, byUser) => {
        if (scroller.id !== 'main-content') return
        if (scroller.scrollTop <= (row.current?.offsetHeight ?? 0)) setAt('top')
        else if (turn !== null && byUser) setAt(turn)
        else setAt((was) => (was === 'top' ? 'up' : was))
      }),
    [row],
  )
  return at
}
