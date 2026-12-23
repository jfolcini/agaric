/**
 * Tests for useSidebarState hook.
 *
 * Validates:
 *  - Returns the initial state shape exposed by SidebarContext.
 *  - Controlled / uncontrolled `open` handoff via openProp / onOpenChange.
 *  - `setOpen` is remembered on this device and read at the next mount.
 *  - `sidebarWidth` reads / clamps / writes via localStorage.
 *  - `toggleSidebar` flips desktop (`open`) state — mobile path is tested
 *    indirectly via the sidebar component tests.
 */

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MIN,
  useSidebarState,
} from '@/components/ui/sidebar/use-sidebar-state'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'

beforeEach(() => {
  // Default to desktop viewport so isMobile is false.
  Object.defineProperty(window, 'innerWidth', {
    value: 1024,
    configurable: true,
    writable: true,
  })
  localStorage.clear()
})

describe('useSidebarState', () => {
  it('returns expanded state with defaultOpen=true', () => {
    const { result } = renderHook(() => useSidebarState({ defaultOpen: true }))
    expect(result.current.open).toBe(true)
    expect(result.current.state).toBe('expanded')
    expect(result.current.openMobile).toBe(false)
    expect(result.current.isResizing).toBe(false)
  })

  it('returns collapsed state with defaultOpen=false', () => {
    const { result } = renderHook(() => useSidebarState({ defaultOpen: false }))
    expect(result.current.open).toBe(false)
    expect(result.current.state).toBe('collapsed')
  })

  it.each([
    { defaultOpen: true, chosen: false, state: 'collapsed' },
    { defaultOpen: false, chosen: true, state: 'expanded' },
  ])('setOpen($chosen) outlives the mount, over defaultOpen=$defaultOpen', (c) => {
    const first = renderHook(() => useSidebarState({ defaultOpen: c.defaultOpen }))
    act(() => {
      first.result.current.setOpen(c.chosen)
    })
    expect(first.result.current.state).toBe(c.state)
    first.unmount()

    const next = renderHook(() => useSidebarState({ defaultOpen: c.defaultOpen }))
    expect(next.result.current.open).toBe(c.chosen)
    expect(next.result.current.state).toBe(c.state)
  })

  it('controlled mode delegates to onOpenChange and does not write internal state', () => {
    const onOpenChange = vi.fn()
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useSidebarState({ defaultOpen: true, open, onOpenChange }),
      { initialProps: { open: true } },
    )

    expect(result.current.open).toBe(true)

    act(() => {
      result.current.setOpen(false)
    })

    expect(onOpenChange).toHaveBeenCalledWith(false)
    // External "open" prop still true → hook stays open until parent re-renders.
    expect(result.current.open).toBe(true)

    rerender({ open: false })
    expect(result.current.open).toBe(false)
  })

  it('sidebarWidth seeds from localStorage when valid', () => {
    localStorage.setItem('sidebar_width', '200')
    const { result } = renderHook(() => useSidebarState({}))
    expect(result.current.sidebarWidth).toBe(200)
  })

  it('sidebarWidth falls back to default when localStorage missing', () => {
    const { result } = renderHook(() => useSidebarState({}))
    expect(result.current.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('sidebarWidth clamps below SIDEBAR_WIDTH_MIN to default', () => {
    localStorage.setItem('sidebar_width', '50') // below min
    const { result } = renderHook(() => useSidebarState({}))
    expect(result.current.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT)
  })

  it('setSidebarWidth clamps and persists to localStorage', () => {
    const { result } = renderHook(() => useSidebarState({}))

    act(() => {
      result.current.setSidebarWidth(180)
    })
    expect(result.current.sidebarWidth).toBe(180)
    expect(localStorage.getItem('sidebar_width')).toBe('180')

    // Too small → clamps to the minimum.
    act(() => {
      result.current.setSidebarWidth(10)
    })
    expect(result.current.sidebarWidth).toBe(SIDEBAR_WIDTH_MIN)
    expect(localStorage.getItem('sidebar_width')).toBe(String(SIDEBAR_WIDTH_MIN))

    // Too big → clamps to 50% of innerWidth (1024 * 0.5 = 512).
    act(() => {
      result.current.setSidebarWidth(9999)
    })
    expect(result.current.sidebarWidth).toBe(512)
    expect(localStorage.getItem('sidebar_width')).toBe('512')
  })

  it('shuts the phone drawer with every other overlay, and stops listening once unmounted', () => {
    const left = listenersLeftBy(window, () => {
      const { result, unmount } = renderHook(() => useSidebarState({}))
      act(() => {
        result.current.setOpenMobile(true)
      })
      expect(result.current.openMobile).toBe(true)
      act(() => {
        window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      })
      expect(result.current.openMobile).toBe(false)
      unmount()
    })
    expect(left).not.toContain(CLOSE_ALL_OVERLAYS_EVENT)
  })

  it('toggleSidebar flips desktop open state via functional update', () => {
    const { result } = renderHook(() => useSidebarState({ defaultOpen: true }))

    act(() => {
      result.current.toggleSidebar()
    })
    expect(result.current.open).toBe(false)

    act(() => {
      result.current.toggleSidebar()
    })
    expect(result.current.open).toBe(true)
  })
})
