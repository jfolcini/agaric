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
 *    on a touch phone a second slot inside the scroller takes over, so the
 *    header scrolls away with the content. A narrow mouse window
 *    keeps the outer slot.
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

interface ViewHeaderOutletSlotProps {
  /** Extra classes merged onto the outlet host element. */
  readonly className?: string
  /**
   * This slot sits inside the scroll container and serves on a touch phone;
   * the default slot serves everywhere else. Each renders nothing where the
   * other serves.
   */
  readonly insideScroller?: boolean
}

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
  className,
  insideScroller = false,
}: ViewHeaderOutletSlotProps): React.ReactElement | null {
  const ctx = useContext(ViewHeaderOutletContext)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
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
  if (insideScroller !== (isTouch && phoneLayout)) return null
  return (
    <div
      ref={refCallback}
      data-slot="view-header-outlet"
      data-testid="view-header-outlet"
      className={cn(
        'shrink-0 empty:hidden',
        insideScroller ? 'bg-background' : 'relative',
        className,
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
 * Room in App's top bar, from the menu button to the bar's own controls, for a
 * phone view that names itself there (`HeaderBar`), or after the journal's own for
 * its day's. While it holds something the bar hides the view's label, and while that
 * is a Back (`data-bar-back`) the menu button too.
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

/** Puts `children` in the top bar; inline without a provider. The caller keeps it to phones. */
export function HeaderBar({ children }: { readonly children: React.ReactNode }): React.ReactNode {
  const ctx = useContext(ViewHeaderOutletContext)
  if (ctx === undefined) return children
  return ctx.bar && createPortal(children, ctx.bar)
}
