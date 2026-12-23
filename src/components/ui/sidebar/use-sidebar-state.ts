import * as React from 'react'

import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { hasPreference, PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

/**
 * State hook for the Sidebar primitive.
 *
 * Extracted from `sidebar.tsx` to keep the host file focused on the 22
 * sub-component renderers. Owns:
 *   - Controlled / uncontrolled `open` state persisted to localStorage.
 *   - `openMobile` Sheet visibility.
 *   - `isMobile`: whether the sidebar is the Sheet rather than pinned
 *     (`usePhoneLayout`).
 *   - `sidebarWidth` + `isResizing`, persisted to localStorage with
 *     min-width clamp and 50-vw soft cap.
 *   - `toggleSidebar` helper that respects the mobile/desktop split.
 *
 * Public API: returns the object used to seed `SidebarContext`. Consumers
 * read it via `useSidebar()` — this hook is only called inside
 * `SidebarProvider`.
 */

export const SIDEBAR_WIDTH_DEFAULT = 224
/** The narrowest width at which every view's name shows whole in every language. */
export const SIDEBAR_WIDTH_MIN = 180

export interface SidebarState {
  state: 'expanded' | 'collapsed'
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: React.Dispatch<React.SetStateAction<boolean>>
  isMobile: boolean
  toggleSidebar: () => void
  sidebarWidth: number
  setSidebarWidth: (width: number) => void
  isResizing: boolean
  setIsResizing: React.Dispatch<React.SetStateAction<boolean>>
}

export interface UseSidebarStateOptions {
  defaultOpen?: boolean | undefined
  open?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
}

export function useSidebarState({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
}: UseSidebarStateOptions): SidebarState {
  const isMobile = usePhoneLayout()
  const [openMobile, setOpenMobile] = React.useState(false)
  React.useEffect(() => {
    const close = () => setOpenMobile(false)
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, close)
    return () => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, close)
  }, [])

  // Sidebar width state — persisted in localStorage. `readPreference` returns
  // the `-1` sentinel (see PREFERENCES.sidebarWidth) when the key is
  // absent/corrupt, which always fails the `>= SIDEBAR_WIDTH_MIN` check
  // below and falls through to `SIDEBAR_WIDTH_DEFAULT`, same as the
  // pre-registry code.
  const [sidebarWidth, _setSidebarWidth] = React.useState(() => {
    const stored = readPreference(PREFERENCES.sidebarWidth)
    if (stored >= SIDEBAR_WIDTH_MIN) return Math.min(stored, window.innerWidth * 0.5)
    return SIDEBAR_WIDTH_DEFAULT
  })
  const setSidebarWidth = React.useCallback((width: number) => {
    const maxWidth = Math.floor(window.innerWidth * 0.5)
    const clamped = Math.max(SIDEBAR_WIDTH_MIN, Math.min(maxWidth, width))
    _setSidebarWidth(clamped)
    writePreference(PREFERENCES.sidebarWidth, clamped)
  }, [])

  const [isResizing, setIsResizing] = React.useState(false)

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  const [_open, _setOpen] = React.useState(() =>
    hasPreference(PREFERENCES.sidebarOpen) ? readPreference(PREFERENCES.sidebarOpen) : defaultOpen,
  )
  const open = openProp ?? _open
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === 'function' ? value(open) : value
      if (setOpenProp) {
        setOpenProp(openState)
      } else {
        _setOpen(openState)
      }

      writePreference(PREFERENCES.sidebarOpen, openState)
    },
    [setOpenProp, open],
  )

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(
    () => (isMobile ? setOpenMobile((prev) => !prev) : setOpen((prev) => !prev)),
    [isMobile, setOpen],
  )

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = open ? 'expanded' : 'collapsed'

  return {
    state,
    open,
    setOpen,
    isMobile,
    openMobile,
    setOpenMobile,
    toggleSidebar,
    sidebarWidth,
    setSidebarWidth,
    isResizing,
    setIsResizing,
  }
}
