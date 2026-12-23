/**
 * The scroller a virtual list stands in and where the list starts in it, for a
 * list with no scroller of its own: a box nested in the page's scroll traps the
 * swipe and the wheel. It is the nearest `ScrollArea` around the list, the main
 * pane or the side pane.
 */

import { type RefObject, useLayoutEffect, useRef, useState } from 'react'

export function useListScroller(): {
  /** The list's `ref`. */
  setListEl: (el: HTMLElement | null) => void
  scrollParentRef: RefObject<HTMLDivElement | null>
  /** From the top of the scroller's content to the list. */
  scrollMargin: number
} {
  const [listEl, setListEl] = useState<HTMLElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const scrollParentRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const scroller = listEl?.closest<HTMLDivElement>('[data-slot="scroll-area-viewport"]') ?? null
    scrollParentRef.current = scroller
    if (listEl === null || scroller === null) return
    const measure = () =>
      setScrollMargin(
        Math.round(
          listEl.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        ),
      )
    measure()
    // Anything above the list that changes height (the notes, a filter bar)
    // resizes the scroller's content.
    const observer = new ResizeObserver(measure)
    observer.observe(scroller.firstElementChild ?? scroller)
    return () => observer.disconnect()
  }, [listEl])
  return { setListEl, scrollParentRef, scrollMargin }
}
