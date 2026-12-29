/**
 * Lets its child out of the reading column when the child is wider: to its own
 * content width at most, and never past the pane's padding. It starts at the
 * column's edge while the room to the right holds it, then reaches to the left
 * as well. The pane is the view's own, or the side pane's.
 */

import type React from 'react'
import { useLayoutEffect, useRef } from 'react'

export function PaneWideBox({ children }: { children: React.ReactNode }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const column = ref.current?.parentElement
    const pane = column?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!column || !pane) return
    // CSS cannot say how far the pane's edges are: the sidebar and the side pane share its row.
    const measure = () => {
      const inside = pane.getBoundingClientRect()
      const { left, right } = column.getBoundingClientRect()
      const { paddingLeft, paddingRight } = getComputedStyle(pane)
      const start = left - inside.left - parseFloat(paddingLeft)
      const end = inside.left + pane.clientWidth - parseFloat(paddingRight) - right
      ref.current?.style.setProperty('--room-start', `${Math.max(0, start)}px`)
      ref.current?.style.setProperty('--room-end', `${Math.max(0, end)}px`)
      ref.current?.style.setProperty('--column', `${column.clientWidth}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    observer.observe(column)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={ref}
      className="@container mr-[calc(-1*var(--room-end,0px))] ml-[calc(-1*var(--room-start,0px))] flex"
    >
      <div className="min-w-0 shrink basis-(--room-start)" />
      <div className="min-w-(--column) max-w-full shrink-0">{children}</div>
    </div>
  )
}
