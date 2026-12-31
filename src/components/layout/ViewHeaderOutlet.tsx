/**
 * ViewHeaderOutlet — portal-based outlet for view-level sticky headers.
 *
 * Problem: view components render a "sticky top-0" header, but the nearest
 * scroll ancestor is App.tsx's <ScrollArea>, not the view itself. Sticky
 * positioning resolves against the nearest scrolling ancestor, so the
 * Intra-view sticky never actually sticks.
 *
 * Solution: hoist view headers to App-level, _above_ the scroll container.
 * Views opt in by wrapping their header content in <ViewHeader>, which
 * portals children into the outlet rendered by <ViewHeaderOutletSlot />.
 *
 * Lifecycle:
 *  - ViewHeaderOutletProvider owns the outlet DOM element via a ref-callback
 *    that setStates when the element attaches/detaches. Consumers re-render
 *    via context when the outlet element resolves.
 *  - ViewHeaderOutletSlot renders the host div that becomes the portal
 *    target. It sits between App.tsx's fixed <header> and the <ScrollArea>;
 *    on a touch phone, and for an open page everywhere, a second slot inside
 *    the scroller takes over, so the header scrolls away with the content.
 *  - useViewHeaderOutlet returns the outlet DOM element (or null). When the
 *    hook is used outside a provider, it returns `undefined` so consumers can
 *    fall back to inline rendering (useful for tests and isolated renders).
 *
 * Matches the "Floating UI lifecycle logging" convention in AGENTS.md: the
 * consumer (<ViewHeader>) logs at `logger.warn` when a portal mount is
 * attempted before the outlet resolves (i.e. the provider exists but the DOM
 * ref has not attached yet — indicates a mount ordering bug).
 */

import type React from 'react'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'

interface ViewHeaderOutletContextValue {
  readonly outlet: HTMLElement | null
  readonly setOutlet: React.Dispatch<React.SetStateAction<HTMLElement | null>>
  readonly bar: HTMLElement | null
  readonly setBar: React.Dispatch<React.SetStateAction<HTMLElement | null>>
}

/**
 * The context. `undefined` when no provider is mounted — consumers can detect
 * this and fall back to inline rendering (used for tests + isolated renders).
 */
const ViewHeaderOutletContext = createContext<ViewHeaderOutletContextValue | undefined>(undefined)

interface ViewHeaderOutletProviderProps {
  readonly children: React.ReactNode
}

/**
 * Owns the outlet DOM element and exposes it via context. Wrap the subtree
 * that contains both the <ViewHeaderOutletSlot /> (target) and any
 * <ViewHeader /> consumers.
 */
export function ViewHeaderOutletProvider({
  children,
}: ViewHeaderOutletProviderProps): React.ReactElement {
  const [outlet, setOutlet] = useState<HTMLElement | null>(null)
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const value: ViewHeaderOutletContextValue = useMemo(
    () => ({ outlet, setOutlet, bar, setBar }),
    [outlet, bar],
  )
  return (
    <ViewHeaderOutletContext.Provider value={value}>{children}</ViewHeaderOutletContext.Provider>
  )
}

/** A touch phone, whose top bar and view headers differ from everywhere else. */
export function useOnPhone(): boolean {
  const isTouch = useIsTouch()
  return usePhoneLayout() && isTouch
}

interface ViewHeaderOutletSlotProps {
  /**
   * This slot sits inside the scroll container and serves an open page, and every view on a
   * touch phone; the default slot serves everything else. Each renders nothing where the other
   * serves.
   */
  readonly insideScroller?: boolean
}

/**
 * The hairline is the header's own (each is a centred column), so it runs the column's width. A
 * page's runs with its text: inside the handles' room, and short of the gap a row ends in.
 */
const COLUMN_HEADER = cn(
  'pl-(--pane-gutter) pr-[calc(var(--pane-end)+var(--side-room))] pt-3 [&>*]:border-b [&>*]:border-border/40 [&>*]:pb-2',
  '[&>.page-header]:border-b-0 [&>.page-header]:pb-0 [&>.page-header]:after:mt-2 [&>.page-header]:after:mr-(--block-inset) [&>.page-header]:after:block [&>.page-header]:after:h-px [&>.page-header]:after:bg-border/40',
)

/**
 * The negative margins cancel the viewport's padding so the header spans the pane as it does
 * outside. A header holding the view's search field (`data-sticky-search`) keeps it at the top;
 * sticky offsets count from inside that padding, hence the negative `top`. That one row is 44 px
 * high with 36 px controls, so it needs little padding of its own.
 */
const PHONE_HEADER =
  '-ml-(--pane-gutter) -mr-(--pane-end) -mt-(--pane-gutter) mb-4 border-b border-border/40 bg-background pl-(--pane-gutter) pr-(--pane-end) py-3 space-y-2 has-[[data-sticky-search]]:sticky has-[[data-sticky-search]]:-top-(--pane-gutter) has-[[data-sticky-search]]:z-10 has-[[data-sticky-search]]:mb-1 has-[[data-sticky-search]]:py-0.5'

/**
 * The outlet host element. Renders a div whose ref registers itself with the
 * provider so <ViewHeader> portals its children here.
 *
 * Positioned above the <ScrollArea> in App.tsx so sticky is no longer needed —
 * the outlet itself sits outside the scroll container and naturally stays
 * visible while the view scrolls. There it is `relative` for the journal day's
 * picture (`DayPicture`), which hangs from its top.
 */
export function ViewHeaderOutletSlot({
  insideScroller = false,
}: ViewHeaderOutletSlotProps): React.ReactElement | null {
  const ctx = useContext(ViewHeaderOutletContext)
  const onPhone = useOnPhone()
  const onPage = useNavigationStore((s) => s.currentView === 'page-editor')
  // If the slot is used outside a provider we silently render an empty host —
  // the consumer warnings will surface the real problem (a <ViewHeader> with
  // no outlet).
  const setOutlet = ctx?.setOutlet
  const refCallback = useCallback(
    (el: HTMLDivElement | null) => {
      if (el === null || setOutlet === undefined) return
      setOutlet(el)
      // The two slots swap in separate commits, so the other may have attached first.
      return () => setOutlet((current) => (current === el ? null : current))
    },
    [setOutlet],
  )
  if (insideScroller !== (onPhone || onPage)) return null
  return (
    <div
      ref={refCallback}
      data-slot="view-header-outlet"
      data-testid="view-header-outlet"
      className={cn(
        'shrink-0 empty:hidden',
        onPhone ? PHONE_HEADER : COLUMN_HEADER,
        // Spans the pane, over the viewport's padding, with the pane's gap under it.
        !onPhone &&
          (insideScroller
            ? '-ml-(--pane-gutter) -mr-(--pane-end) -mt-(--pane-gutter) mb-(--pane-gutter)'
            : 'relative'),
      )}
    />
  )
}

/**
 * Returns the current outlet element (or `null` when inside a provider but
 * the DOM ref has not attached yet). Returns `undefined` when the hook is
 * used outside a provider — consumers can use this to fall back to inline
 * rendering.
 */
export function useViewHeaderOutlet(): HTMLElement | null | undefined {
  const ctx = useContext(ViewHeaderOutletContext)
  if (ctx === undefined) return undefined
  return ctx.outlet
}

/**
 * Room in App's top bar, from the menu button or Forward to the bar's own controls, for
 * an open page's or a Settings section's part (`HeaderBar`), or after the journal's own for
 * its day's. While it holds something the bar hides the view's label, and while that
 * is a Back (`marksBack`) the menu button too.
 */
export function HeaderBarSlot({ className }: { readonly className?: string }): React.ReactElement {
  const ctx = useContext(ViewHeaderOutletContext)
  return (
    <div
      ref={ctx?.setBar}
      data-slot="header-bar"
      className={cn('peer flex min-w-0 flex-1 items-center gap-1 empty:hidden', className)}
    />
  )
}

/** Puts `children` in the top bar; inline without a provider. */
export function HeaderBar({ children }: { readonly children: React.ReactNode }): React.ReactNode {
  const ctx = useContext(ViewHeaderOutletContext)
  if (ctx === undefined) return children
  return ctx.bar && createPortal(children, ctx.bar)
}
