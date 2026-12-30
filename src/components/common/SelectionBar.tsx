/**
 * SelectionBar — where the actions for picked rows stand: blocks, pages, and the rows of the Trash
 * and History. It floats at the foot of the pane, so nothing moves while rows are picked, and on a
 * phone takes the bottom bar's place (`PhoneNavBar`).
 */

import type React from 'react'
import { type RefObject, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

import { usePinToolbar } from '@/components/FormattingToolbar/pinned-toolbar'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { cn } from '@/lib/utils'

export function SelectionBar({
  ref,
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'ref'> & {
  ref?: RefObject<HTMLDivElement | null>
}): React.ReactElement {
  const ownRef = useRef<HTMLDivElement>(null)
  const barRef = ref ?? ownRef
  const phoneLayout = usePhoneLayout()
  usePinToolbar(phoneLayout)
  // The scrollers' foot grows with the bar, whose actions wrap, so the last row scrolls clear of
  // it, and messages stand above it (`AppToaster`).
  useLayoutEffect(() => {
    const bar = barRef.current
    if (bar === null) return
    const root = document.documentElement.style
    const fit = () =>
      root.setProperty(
        '--phone-nav-h',
        phoneLayout
          ? `calc(${bar.offsetHeight}px - var(--safe-area-bottom))`
          : `calc(${bar.offsetHeight}px + 1rem)`,
      )
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    return () => {
      observer.disconnect()
      root.removeProperty('--phone-nav-h')
    }
  }, [barRef, phoneLayout])

  const bar = (
    <div
      ref={barRef}
      // The second press of a double click on a row that the bar came up over is not for the bar.
      onClickCapture={(e) => {
        if (e.detail > 1) e.stopPropagation()
      }}
      // Wraps: a phone cannot fit the actions on one line.
      className={cn(
        'z-30 m-0 flex flex-wrap items-center bg-background',
        phoneLayout
          ? 'fixed inset-x-0 bottom-0 gap-2 border-t p-3 pb-[calc(--spacing(3)+var(--safe-area-bottom))]'
          : 'absolute right-[calc(var(--pane-gutter)+var(--side-room))] bottom-4 left-(--pane-gutter) mx-auto max-w-list gap-3 rounded-lg border p-3 shadow-(--shadow-floating)',
        className,
      )}
      {...props}
    />
  )
  // In the pane itself: the scroller would carry it along.
  const pane = document.querySelector('[data-slot="sidebar-inset"]')
  return pane === null ? bar : createPortal(bar, pane)
}
