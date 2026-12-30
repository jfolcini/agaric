/**
 * Tests for useSidebarRailDrag hook.
 *
 * Validates:
 *  - `onPointerDown` with no movement is treated as a click → toggle.
 *  - `onPointerDown` with horizontal drag past 2-px hysteresis sets
 *    isResizing=true and updates width.
 *  - Incremental drags from a collapsed state survive below the icon threshold.
 *  - Dragging below SIDEBAR_WIDTH_ICON_PX collapses the sidebar.
 *  - Unmounting mid-drag detaches the document-level listeners.
 *  - Ignores non-primary mouse buttons.
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useSidebarRailDrag } from '@/components/ui/sidebar/use-sidebar-rail-drag'

function makePointerEvent(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  clientX: number,
): PointerEvent {
  const event = new Event(type, { bubbles: true }) as Event & { clientX: number }
  event.clientX = clientX
  return event as unknown as PointerEvent
}

function makeReactPointerEvent(clientX: number, button = 0): React.PointerEvent {
  return {
    button,
    clientX,
    preventDefault: vi.fn(),
  } as unknown as React.PointerEvent
}

function defaultOptions(overrides: Partial<Parameters<typeof useSidebarRailDrag>[0]> = {}) {
  return {
    open: true,
    sidebarWidth: 200,
    setSidebarWidth: vi.fn(),
    setOpen: vi.fn(),
    setIsResizing: vi.fn(),
    toggleSidebar: vi.fn(),
    ...overrides,
  }
}

describe('useSidebarRailDrag', () => {
  afterEach(() => {
    document.documentElement.style.cursor = ''
    document.body.style.userSelect = ''
  })

  it('pointerdown with no movement is treated as a click → toggleSidebar', () => {
    const opts = defaultOptions()
    const { result } = renderHook(() => useSidebarRailDrag(opts))

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(100))
    })

    // Pointerup without any movement.
    act(() => {
      document.dispatchEvent(makePointerEvent('pointerup', 100))
    })

    expect(opts.toggleSidebar).toHaveBeenCalledTimes(1)
    expect(opts.setIsResizing).not.toHaveBeenCalled()
    expect(opts.setSidebarWidth).not.toHaveBeenCalled()
  })

  it('horizontal drag past 2-px hysteresis triggers isResizing + width update', () => {
    const opts = defaultOptions()
    const { result } = renderHook(() => useSidebarRailDrag(opts))

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(100))
    })

    act(() => {
      document.dispatchEvent(makePointerEvent('pointermove', 120)) // delta=20
    })

    expect(opts.setIsResizing).toHaveBeenCalledWith(true)
    // start width 200 + delta 20 = 220
    expect(opts.setSidebarWidth).toHaveBeenCalledWith(220)

    act(() => {
      document.dispatchEvent(makePointerEvent('pointerup', 120))
    })

    // Final pointerup releases resize lock.
    expect(opts.setIsResizing).toHaveBeenLastCalledWith(false)
    // toggleSidebar should NOT fire (we moved).
    expect(opts.toggleSidebar).not.toHaveBeenCalled()
  })

  it('unfolds once the edge is dragged past 120px, and follows it from there', () => {
    const opts = defaultOptions({ open: false, sidebarWidth: 200 })
    const { result } = renderHook(() => useSidebarRailDrag(opts))
    const dragTo = (x: number) =>
      act(() => {
        document.dispatchEvent(makePointerEvent('pointermove', x))
      })

    act(() => result.current.onPointerDown(makeReactPointerEvent(48)))
    dragTo(119)
    expect(opts.setOpen).not.toHaveBeenCalled()
    expect(opts.setSidebarWidth).not.toHaveBeenCalled()
    dragTo(120)
    expect(opts.setOpen).toHaveBeenCalledExactlyOnceWith(true)
    dragTo(190)
    expect(opts.setSidebarWidth).toHaveBeenLastCalledWith(190)
    expect(opts.setOpen).toHaveBeenCalledOnce()
  })

  it('folds under 120px and unfolds in the same drag', () => {
    const opts = defaultOptions({ sidebarWidth: 200 })
    const { result } = renderHook(() => useSidebarRailDrag(opts))

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(200))
      document.dispatchEvent(makePointerEvent('pointermove', 119))
    })
    expect(opts.setOpen).toHaveBeenLastCalledWith(false)
    act(() => {
      document.dispatchEvent(makePointerEvent('pointermove', 60))
      document.dispatchEvent(makePointerEvent('pointermove', 150))
    })
    expect(vi.mocked(opts.setOpen).mock.calls).toEqual([[false], [true]])
    act(() => {
      document.dispatchEvent(makePointerEvent('pointerup', 150))
    })
    expect(opts.setIsResizing).toHaveBeenLastCalledWith(false)
    expect(opts.toggleSidebar).not.toHaveBeenCalled()
  })

  it('pointercancel ends a drag without falling back to a click', () => {
    const opts = defaultOptions()
    const { result } = renderHook(() => useSidebarRailDrag(opts))

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(100))
      document.dispatchEvent(makePointerEvent('pointermove', 120))
      document.dispatchEvent(makePointerEvent('pointercancel', 120))
    })

    expect(opts.setIsResizing).toHaveBeenLastCalledWith(false)
    expect(opts.toggleSidebar).not.toHaveBeenCalled()
    expect(document.documentElement.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')

    document.dispatchEvent(makePointerEvent('pointermove', 200))
    document.dispatchEvent(makePointerEvent('pointerup', 200))
    expect(opts.setSidebarWidth).toHaveBeenCalledTimes(1)
  })

  it('ignores non-primary mouse buttons', () => {
    const opts = defaultOptions()
    const { result } = renderHook(() => useSidebarRailDrag(opts))

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(100, 2)) // right-click
    })
    act(() => {
      document.dispatchEvent(makePointerEvent('pointermove', 200))
      document.dispatchEvent(makePointerEvent('pointerup', 200))
    })

    expect(opts.setSidebarWidth).not.toHaveBeenCalled()
    expect(opts.toggleSidebar).not.toHaveBeenCalled()
    expect(opts.setIsResizing).not.toHaveBeenCalled()
  })

  it('unmount mid-drag restores the prior global styles and detaches listeners', () => {
    const opts = defaultOptions()
    const { result, unmount } = renderHook(() => useSidebarRailDrag(opts))

    document.documentElement.style.cursor = 'wait'
    document.body.style.userSelect = 'text'

    act(() => {
      result.current.onPointerDown(makeReactPointerEvent(100))
    })

    unmount()

    expect(document.documentElement.style.cursor).toBe('wait')
    expect(document.body.style.userSelect).toBe('text')

    // After unmount, dispatching a move/up should not call any setters.
    document.dispatchEvent(makePointerEvent('pointermove', 200))
    document.dispatchEvent(makePointerEvent('pointerup', 200))

    expect(opts.setSidebarWidth).not.toHaveBeenCalled()
    expect(opts.toggleSidebar).not.toHaveBeenCalled()
  })
})
