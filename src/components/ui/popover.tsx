import { Popover as PopoverPrimitive } from 'radix-ui'
import { createContext, use } from 'react'
import type * as React from 'react'

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { moveMenuFocus } from '@/hooks/useListKeyboardNavigation'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { cn } from '@/lib/utils'

// Hoisted from an inline string so twMerge only re-parses the caller's
// `className` rather than this whole base on every render.
//
// `overflow-y-auto overscroll-contain` makes every popover scroll when its
// content exceeds the cap; `overscroll-contain` stops the gesture chaining to
// the page behind it.
//
// The cap is `--radix-popover-content-available-height`, NOT `100dvh`: `dvh`
// follows the layout viewport, so anything that shrinks only the VISUAL
// viewport (a pinch zoom, the soft keyboard) leaves it reporting the full
// screen and a tall popover renders partly off-screen. The Radix var already
// measures the visible band: `PopperContent` positions with `strategy: 'fixed'`
// and no `collisionBoundary`, so `detectOverflow` falls through to the viewport
// rect, which `@floating-ui/dom` takes from `window.visualViewport`. Do NOT also
// feed the keyboard height in as bottom `collisionPadding` (see
// `EDGE_PADDING_PX` below). The primitive needs no `visualViewport`
// subscription of its own: `autoUpdate` listens to it, so an open popover
// re-runs `size()` when the viewport changes.
//
// The `calc(100dvh-4rem)` fallback keeps a sane cap where the var has no value:
// jsdom/happy-dom (nothing runs `size()`'s `apply`) and the FIRST paint of every
// popover in a real browser (Radix aliases the var to
// `--radix-popper-available-height`, unresolvable until `size()` has run once).
// `avoidCollisions={false}` would not help: it only gates `shift`/`flip`, while
// `size()` runs unconditionally.
//
// The outer `max(…, 8rem)` covers two gaps:
//
// - `var(--x, fallback)` substitutes `fallback` only when `--x` is
//   guaranteed-invalid, not when it holds a valid-but-negative length.
//   floating-ui's `size()` does not clamp `availableHeight`, so once the anchor
//   has scrolled far enough past the visible viewport the var goes negative,
//   `max-height: -40px` is invalid at computed-value time, and the popover
//   renders with no cap at all. `max(negative, 8rem)` resolves to `8rem`.
// - Nothing otherwise floors how small `size()` may shrink the cap near a
//   viewport edge; the floor makes the popover scrollable instead of a sliver.
//
//   The floor is a deliberate TRADEOFF: Radix wires
//   `shift({mainAxis: true, crossAxis: false})`, and for `top`/`bottom`
//   placements the main axis is x, so `shift` never moves content vertically and
//   `flip` only swaps sides. In a genuinely tiny visible band (a landscape
//   phone with the IME up) a popover anchored mid-band renders at the floor and
//   is clipped instead of shrinking to what would fit. Still better than the
//   `100dvh` cap, which overshot by hundreds of px.
//
// 8rem (128px) is the smallest box that still shows two coarse-pointer rows:
// 2 × 44px + this primitive's own `p-3` (24px) + 1px borders = 114px, rounded up
// to the nearest rem step. It is deliberately NOT derived from
// `e2e/formatting-toolbar-mobile.spec.ts`'s `MIN_USABLE_POPOVER_HEIGHT`: a floor
// sized to satisfy an assertion makes the assertion unfalsifiable. That spec
// asserts on the pre-floor `--radix-popover-content-available-height`, so the
// floor cannot mask a regression there.
const POPOVER_CONTENT_BASE =
  'bg-popover text-popover-foreground z-50 w-72 max-w-[calc(100vw-2rem)] max-h-[max(var(--radix-popover-content-available-height,calc(100dvh-4rem)),8rem)] overflow-y-auto overscroll-contain rounded-md border p-3 shadow-(--shadow-floating) outline-hidden origin-(--radix-popover-content-transform-origin) data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2'

/**
 * Default collision padding: 4px, so a popover never sits flush against an edge
 * of the visible viewport (including, on touch, the top edge of the keyboard).
 *
 * This must NOT carry the soft-keyboard height. The keyboard is already outside
 * the collision boundary (floating-ui measures it with `visualViewport`), and
 * `size()` subtracts BOTH vertical paddings from the available height
 * regardless of which side the popover lands on: `availableHeight` is
 * `min(height - overflow[heightSide], maximumClippingHeight)`, and
 * `maximumClippingHeight` telescopes to
 * `clippingHeight - paddingTop - paddingBottom` (`@floating-ui/core`, `size`).
 * Adding the keyboard here would subtract it twice: with a 300px keyboard on a
 * phone viewport the cap collapses to one row for EVERY popover, and where the
 * keyboard covers more than half the visible band the value goes negative and
 * the browser drops the `max-height` declaration entirely.
 *
 * The default is app-wide (every call site inherits it) and is pinned by
 * "defaults collisionPadding to EDGE_PADDING_PX" in
 * `src/components/ui/__tests__/popover.test.tsx`, which also records why nothing
 * covers the rendered 4px gap end to end. Whether it flips a popover to a
 * different side than before was not measured.
 */
const EDGE_PADDING_PX = 4

/**
 * The title of the bottom sheet a popover is on a phone, or `null` for an
 * anchored popover. Set by `Popover`, read by its trigger, anchor and content.
 */
const PopoverSheetContext = createContext<string | null>(null)

interface PopoverProps extends React.ComponentProps<typeof PopoverPrimitive.Root> {
  /**
   * The phone form: on a phone (`usePhoneLayout`) the popover is a bottom sheet
   * with this title, in thumb reach and above the soft keyboard, whose top the
   * layout viewport ends at on Android (`MainActivity.kt`). Give it
   * to a popover holding a field to type in; one holding a small control
   * (a swatch grid, a short list) stays anchored.
   */
  sheetTitle?: string
}

function Popover({ sheetTitle, ...props }: PopoverProps) {
  if (sheetTitle === undefined) return <AnchoredPopover {...props} />
  return <PhoneSheetPopover sheetTitle={sheetTitle} {...props} />
}
Popover.displayName = 'Popover'

// The `null` keeps an anchored popover nested in a sheet one from taking the
// sheet's parts.
function AnchoredPopover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return (
    <PopoverSheetContext value={null}>
      <PopoverPrimitive.Root data-slot="popover" {...props} />
    </PopoverSheetContext>
  )
}

function PhoneSheetPopover({
  sheetTitle,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root> & { sheetTitle: string }) {
  const phoneLayout = usePhoneLayout()
  if (!phoneLayout) return <AnchoredPopover {...props} />
  return (
    <PopoverSheetContext value={sheetTitle}>
      <Sheet {...props} />
    </PopoverSheetContext>
  )
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  if (use(PopoverSheetContext) !== null) return <SheetTrigger {...props} />
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}
PopoverTrigger.displayName = 'PopoverTrigger'

function PopoverAnchor({
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  // A sheet has nothing to anchor; what the anchor wraps still renders.
  if (use(PopoverSheetContext) !== null) return <>{children}</>
  return (
    <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props}>
      {children}
    </PopoverPrimitive.Anchor>
  )
}
PopoverAnchor.displayName = 'PopoverAnchor'

/** The anchored form of `PopoverContent`, hook-free so a test can call it as a function. */
const AnchoredPopoverContent = ({
  ref,
  className,
  align = 'center',
  sideOffset = 4,
  collisionPadding = EDGE_PADDING_PX,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) => (
  <PopoverPrimitive.Portal>
    <PopoverPrimitive.Content
      ref={ref}
      data-slot="popover-content"
      align={align}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(POPOVER_CONTENT_BASE, className)}
      // As `SelectContent`: a click before Radix refocuses the trigger may have opened another popover.
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event)
        keepFocusThatMovedOn(event)
      }}
      {...props}
    />
  </PopoverPrimitive.Portal>
)

// A popover's width, height cap, padding and scroll are an anchored box's; in
// a sheet the content takes the sheet's width, padding and scroll instead.
const SHEET_BODY_RESET = 'w-auto max-w-none max-h-none overflow-visible p-0'

const PopoverSheetContent = ({
  sheetTitle,
  className,
  children,
  // Placement, which a sheet has none of.
  side: _side,
  sideOffset: _sideOffset,
  align: _align,
  alignOffset: _alignOffset,
  avoidCollisions: _avoidCollisions,
  collisionBoundary: _collisionBoundary,
  collisionPadding: _collisionPadding,
  arrowPadding: _arrowPadding,
  sticky: _sticky,
  hideWhenDetached: _hideWhenDetached,
  updatePositionStrategy: _updatePositionStrategy,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & { sheetTitle: string }) => (
  <SheetContent aria-describedby={undefined} {...props} side="bottom">
    <SheetHeader>
      <SheetTitle>{sheetTitle}</SheetTitle>
    </SheetHeader>
    <SheetBody>
      <div className={cn(className, SHEET_BODY_RESET)}>{children}</div>
    </SheetBody>
  </SheetContent>
)

/** A popover is a dialog to a screen reader, which says "dialog" and nothing else without a name. */
export type PopoverContentProps = React.ComponentProps<typeof PopoverPrimitive.Content> &
  ({ 'aria-label': string } | { 'aria-labelledby': string })

const PopoverContent = ({ onKeyDown, ...rest }: PopoverContentProps) => {
  const sheetTitle = use(PopoverSheetContext)
  const props = {
    ...rest,
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(e)
      moveMenuFocus(e)
    },
  }
  if (sheetTitle === null) return <AnchoredPopoverContent {...props} />
  return <PopoverSheetContent {...props} sheetTitle={sheetTitle} />
}

PopoverContent.displayName = 'PopoverContent'

export { AnchoredPopoverContent, Popover, PopoverAnchor, PopoverContent, PopoverTrigger }
