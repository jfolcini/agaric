import { ScrollArea as ScrollAreaPrimitive } from 'radix-ui'
import type * as React from 'react'

import { cn } from '@/lib/utils'

// Added optional `orientation` + `viewportRef` / `viewportClassName`
// / `viewportProps` props so ScrollArea can be used as the one-and-only
// scroll primitive per AGENTS.md § "Mandatory patterns" (ScrollArea for
// every scrollable container, bare `overflow-*` forbidden). Defaults
// preserve the prior vertical-only behaviour — all existing call-sites
// continue to work unchanged.
type ScrollAreaProps = React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  /** Which scrollbar(s) to render. Defaults to 'vertical' for backward compat. */
  orientation?: 'vertical' | 'horizontal' | 'both' | undefined
  /**
   * Ref to the scroll viewport (the element that actually scrolls). Needed by
   * virtualization libraries (@tanstack/react-virtual, etc.) that must observe
   * the real scroll element rather than the outer Root.
   */
  viewportRef?: React.Ref<HTMLDivElement> | undefined
  /** Extra classes applied to the viewport (e.g. padding that must live inside the scroller). */
  viewportClassName?: string | undefined
  /**
   * Extra props applied to the viewport (e.g. role, tabIndex, aria-label
   * for listbox semantics; arbitrary `data-*` attributes for test or
   * styling hooks). The intersection with `Record<...>` lets callers
   * thread `data-*` flags without `as` casts at the callsite — Radix's
   * generated viewport prop type doesn't include an index signature for
   * `data-*` even though they're valid HTML.
   */
  viewportProps?:
    | (React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Viewport> &
        Record<`data-${string}`, string | undefined>)
    | undefined
}

const ScrollArea = ({
  ref,
  className,
  children,
  orientation = 'vertical',
  viewportRef,
  viewportClassName,
  viewportProps,
  ...props
}: ScrollAreaProps) => {
  // LAYOUT: when the Root's height comes from a constraint (`max-h-*`,
  // `flex-1`, …) rather than an explicit/definite height, a percentage
  // height (`h-full`) on the Radix viewport falls back to `auto` per CSS
  // §10.5 and grows to its content height — overflowing the Root, getting
  // clipped by `overflow-hidden`, and leaving nothing to scroll. Making
  // the Root a flex column and the viewport a `flex-auto min-h-0` child
  // sizes the viewport to the Root's *resolved* height without relying on
  // percentage resolution, so tall content overflows and scrolls. Width
  // already resolves fine via normal block layout, so this is only needed
  // for vertically-scrolling areas; horizontal-only areas keep `h-full`.
  const scrollsVertically = orientation === 'vertical' || orientation === 'both'
  return (
    <ScrollAreaPrimitive.Root
      ref={ref}
      data-slot="scroll-area"
      type="hover"
      className={cn('relative overflow-hidden', scrollsVertically && 'flex flex-col', className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        {...viewportProps}
        className={cn(
          'w-full rounded-[inherit] transition-[color,box-shadow] focus-ring-visible focus-visible:-outline-offset-3',
          // Its cursor row has the ring (`list-cursor`).
          'aria-[activedescendant]:focus-visible:outline-none',
          scrollsVertically ? 'flex-auto min-h-0' : 'h-full',
          viewportClassName,
          viewportProps?.className,
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      {(orientation === 'vertical' || orientation === 'both') && (
        <ScrollBar orientation="vertical" />
      )}
      {(orientation === 'horizontal' || orientation === 'both') && (
        <ScrollBar orientation="horizontal" />
      )}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}
ScrollArea.displayName = 'ScrollArea'

/**
 * A view's one long list, in a view that is a `flex flex-1 flex-col`. It is as tall as its rows,
 * and scrolls where they need more than the room the rest of the view leaves, so the page around
 * it does not scroll too. In a low window it keeps 16rem, and the page scrolls. The basis is 0 for
 * the rows not to count in the page's height; without a set minimum they would, and a virtualized
 * list would mount them all.
 */
const ViewListScrollArea = ({
  hasRows = true,
  after,
  ...props
}: ScrollAreaProps & {
  /** Without rows it asks for no room: the view's empty state stands in its place. */
  hasRows?: boolean | undefined
  /** What stands right under the last row, and stays in view under a list that scrolls. */
  after?: React.ReactNode
}) => (
  <div className={cn('flex flex-[1_1_0px] flex-col gap-4', hasRows ? 'min-h-64' : 'min-h-0')}>
    <ScrollArea {...props} />
    {after}
  </div>
)
ViewListScrollArea.displayName = 'ViewListScrollArea'

const ScrollBar = ({
  ref,
  className,
  orientation = 'vertical',
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) => (
  <ScrollAreaPrimitive.ScrollAreaScrollbar
    ref={ref}
    data-slot="scroll-area-scrollbar"
    orientation={orientation}
    className={cn(
      'flex touch-none p-px transition-colors select-none',
      orientation === 'vertical' && 'h-full w-1.5 border-l border-l-transparent coarse:w-2',
      orientation === 'horizontal' && 'h-1.5 flex-col border-t border-t-transparent coarse:h-2',
      className,
    )}
    {...props}
  >
    <ScrollAreaPrimitive.ScrollAreaThumb
      data-slot="scroll-area-thumb"
      className="relative flex-1 rounded-full bg-border"
    />
  </ScrollAreaPrimitive.ScrollAreaScrollbar>
)

ScrollBar.displayName = 'ScrollBar'

/**
 * `viewportProps` for a horizontal ScrollArea whose content usually fits, such
 * as a diagram or an equation. Radix sets `overflow-x: scroll`, meant for its
 * own hidden bar; with the native bars index.css turns back on, that keeps an
 * empty scrollbar under content that fits. `auto` shows one only on overflow.
 */
const SCROLL_ONLY_WHEN_WIDER = { style: { overflowX: 'auto' } } as const

export { SCROLL_ONLY_WHEN_WIDER, ScrollArea, ScrollBar, ViewListScrollArea }
