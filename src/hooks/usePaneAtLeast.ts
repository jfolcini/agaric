/**
 * Whether the view's pane (the window less the sidebar and the side pane) is at
 * least `width` px wide. A media query cannot say: the side pane splits the
 * same row. The first read is in a layout effect, so a view opens in its
 * layout; until then, and with no pane in the document, it is `unmeasured`.
 *
 * It also keeps the pane's height on the pane as `--pane-height`, for a column
 * that sticks inside it: the bars above the pane come and go.
 */

import { useLayoutEffect, useState } from 'react'

export function usePaneAtLeast(width: number, unmeasured = false): boolean {
  const [wide, setWide] = useState(unmeasured)
  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>('[data-slot="main-content"]')
    if (!pane) return
    const measure = () => {
      pane.style.setProperty('--pane-height', `${pane.clientHeight}px`)
      setWide(pane.clientWidth >= width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [width])
  return wide
}
