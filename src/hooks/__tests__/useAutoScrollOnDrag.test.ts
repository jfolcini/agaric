/**
 * Tests for useAutoScrollOnDrag — auto-scroll during drag near viewport edges.
 *
 * Validates:
 * - Scroll starts when pointer is near top edge
 * - Scroll starts when pointer is near bottom edge
 * - Scroll speed increases as pointer approaches edge
 * - No scroll when pointer is in the middle of the container
 * - Scroll stops when drag ends (active=false)
 * - Cleanup: RAF cancelled on unmount
 * - Pointermove listener added/removed with active state
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { putUnderPointer } from '@/__tests__/helpers/pointer-drag'
import {
  edgeSpeedY,
  MAX_SPEED,
  SCROLL_ZONE,
  useAutoScrollOnDrag,
  useAutoScrollUnderPointer,
} from '@/hooks/useAutoScrollOnDrag'

// ── RAF mock ────────────────────────────────────────────────────────────

let rafCallbacks = new Map<number, FrameRequestCallback>()
let rafIdCounter = 1

function mockRAF(cb: FrameRequestCallback): number {
  const id = rafIdCounter++
  rafCallbacks.set(id, cb)
  return id
}

function mockCancelRAF(id: number) {
  rafCallbacks.delete(id)
}

function flushRAF(count = 1) {
  for (let i = 0; i < count; i++) {
    const cbs = new Map(rafCallbacks)
    rafCallbacks = new Map()
    for (const cb of cbs.values()) {
      cb(performance.now())
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

function makeContainer(rect: Partial<DOMRect> = {}) {
  const el = document.createElement('div')
  const defaultRect = {
    top: 100,
    bottom: 600,
    left: 0,
    right: 800,
    width: 800,
    height: 500,
    x: 0,
    y: 100,
    toJSON: () => {},
  }
  el.getBoundingClientRect = vi.fn(() => ({ ...defaultRect, ...rect }) as DOMRect)

  // scrollTop needs to be writable for the test
  let _scrollTop = 200
  Object.defineProperty(el, 'scrollTop', {
    get: () => _scrollTop,
    set: (v: number) => {
      _scrollTop = v
    },
    configurable: true,
  })

  return el
}

function firePointerMove(clientY: number) {
  const event = new PointerEvent('pointermove', { isPrimary: true, clientY })
  document.dispatchEvent(event)
}

// ── Setup / teardown ─────────────────────────────────────────────────────

beforeEach(() => {
  rafCallbacks = new Map()
  rafIdCounter = 1
  vi.stubGlobal('requestAnimationFrame', mockRAF)
  vi.stubGlobal('cancelAnimationFrame', mockCancelRAF)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ── Tests ────────────────────────────────────────────────────────────────

describe('useAutoScrollOnDrag', () => {
  // 1. Scrolls up when pointer is near the top edge
  it('scrolls up when pointer is near the top edge', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    // Pointer at 120px (20px from top edge, within SCROLL_ZONE of 50px)
    act(() => firePointerMove(120))

    const initialScrollTop = container.scrollTop
    act(() => flushRAF(1))

    expect(container.scrollTop).toBeLessThan(initialScrollTop)
  })

  it('takes what covers the foot for its edge', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      scrollPaddingTop: 'auto',
      scrollPaddingBottom: '60px',
    } as CSSStyleDeclaration)
    const speed = (y: number): number => edgeSpeedY(container, y)
    expect(speed(480)).toBe(0)
    expect(speed(515)).toBeGreaterThan(0)
    expect([speed(540), speed(590)]).toEqual([MAX_SPEED, MAX_SPEED])
    expect(speed(610)).toBe(0)
  })

  // 2. Scrolls down when pointer is near the bottom edge
  it('scrolls down when pointer is near the bottom edge', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    // Pointer at 580px (20px from bottom edge)
    act(() => firePointerMove(580))

    const initialScrollTop = container.scrollTop
    act(() => flushRAF(1))

    expect(container.scrollTop).toBeGreaterThan(initialScrollTop)
  })

  it('does not scroll by where the last drag ended before this one moves', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }
    const { rerender } = renderHook(({ active }) => useAutoScrollOnDrag(ref, active), {
      initialProps: { active: true },
    })
    act(() => firePointerMove(580))
    act(() => flushRAF(1))
    expect(container.scrollTop).toBeGreaterThan(200)

    rerender({ active: false })
    rerender({ active: true })
    const before = container.scrollTop
    act(() => flushRAF(3))
    expect(container.scrollTop).toBe(before)

    act(() => firePointerMove(580))
    act(() => flushRAF(1))
    expect(container.scrollTop).toBeGreaterThan(before)
  })

  it('does not scroll a container at the top of the window before the pointer moves', () => {
    const container = makeContainer({ top: 0, bottom: 600 })
    const ref = { current: container }
    renderHook(() => useAutoScrollOnDrag(ref, true))
    act(() => flushRAF(3))
    expect(container.scrollTop).toBe(200)
  })

  // 3. Speed increases as pointer approaches edge (top)
  it('scrolls faster when pointer is closer to top edge', () => {
    const container1 = makeContainer({ top: 100, bottom: 600 })
    const ref1 = { current: container1 }

    const container2 = makeContainer({ top: 100, bottom: 600 })
    const ref2 = { current: container2 }

    // Pointer at 130px (30px from top) — slower
    const { unmount: u1 } = renderHook(() => useAutoScrollOnDrag(ref1, true))
    act(() => firePointerMove(130))
    const before1 = container1.scrollTop
    act(() => flushRAF(1))
    const delta1 = before1 - container1.scrollTop
    u1()

    // Reset RAF state
    rafCallbacks = new Map()

    // Pointer at 105px (5px from top) — faster
    const { unmount: u2 } = renderHook(() => useAutoScrollOnDrag(ref2, true))
    act(() => firePointerMove(105))
    const before2 = container2.scrollTop
    act(() => flushRAF(1))
    const delta2 = before2 - container2.scrollTop
    u2()

    expect(delta2).toBeGreaterThan(delta1)
  })

  // 4. Speed increases as pointer approaches edge (bottom)
  it('scrolls faster when pointer is closer to bottom edge', () => {
    const container1 = makeContainer({ top: 100, bottom: 600 })
    const ref1 = { current: container1 }

    const container2 = makeContainer({ top: 100, bottom: 600 })
    const ref2 = { current: container2 }

    // Pointer at 570px (30px from bottom) — slower
    const { unmount: u1 } = renderHook(() => useAutoScrollOnDrag(ref1, true))
    act(() => firePointerMove(570))
    const before1 = container1.scrollTop
    act(() => flushRAF(1))
    const delta1 = container1.scrollTop - before1
    u1()

    rafCallbacks = new Map()

    // Pointer at 595px (5px from bottom) — faster
    const { unmount: u2 } = renderHook(() => useAutoScrollOnDrag(ref2, true))
    act(() => firePointerMove(595))
    const before2 = container2.scrollTop
    act(() => flushRAF(1))
    const delta2 = container2.scrollTop - before2
    u2()

    expect(delta2).toBeGreaterThan(delta1)
  })

  it('on the x axis, scrolls sideways at the left and right edges and never vertically', () => {
    const container = makeContainer({ left: 0, right: 800 })
    let scrollLeft = 300
    Object.defineProperty(container, 'scrollLeft', {
      get: () => scrollLeft,
      set: (v: number) => {
        scrollLeft = v
      },
      configurable: true,
    })
    renderHook(() => useAutoScrollOnDrag({ current: container }, true, 'x'))

    // 20px from the right edge, at a y inside the top zone.
    act(() => {
      document.dispatchEvent(
        new PointerEvent('pointermove', { isPrimary: true, clientX: 780, clientY: 110 }),
      )
    })
    act(() => flushRAF(1))
    expect(container.scrollLeft).toBe(300 + (30 / SCROLL_ZONE) * MAX_SPEED)

    // 10px from the left edge.
    act(() => {
      document.dispatchEvent(
        new PointerEvent('pointermove', { isPrimary: true, clientX: 10, clientY: 110 }),
      )
    })
    act(() => flushRAF(1))
    expect(container.scrollLeft).toBe(
      300 + (30 / SCROLL_ZONE) * MAX_SPEED - (40 / SCROLL_ZONE) * MAX_SPEED,
    )
    expect(container.scrollTop).toBe(200)
  })

  // 5. No scroll when pointer is in the middle
  it('does not scroll when pointer is in the middle of the container', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    // Pointer at 350px — well within the safe zone
    act(() => firePointerMove(350))

    const initialScrollTop = container.scrollTop
    act(() => flushRAF(1))

    expect(container.scrollTop).toBe(initialScrollTop)
  })

  it.each([99, 601])('does not scroll with the pointer past its edge, at %i', (clientY) => {
    const container = makeContainer({ top: 100, bottom: 600 })
    renderHook(() => useAutoScrollOnDrag({ current: container }, true))
    act(() => firePointerMove(clientY))
    act(() => flushRAF(1))
    expect(container.scrollTop).toBe(200)
  })

  // 6. No scroll when active is false
  it('does not scroll when drag is not active', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, false))

    act(() => firePointerMove(110))

    const initialScrollTop = container.scrollTop
    // No RAF should have been queued
    act(() => flushRAF(1))

    expect(container.scrollTop).toBe(initialScrollTop)
  })

  // 7. Scroll stops when active changes from true to false
  it('stops scrolling when drag ends', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    const { rerender } = renderHook(({ active }) => useAutoScrollOnDrag(ref, active), {
      initialProps: { active: true },
    })

    act(() => firePointerMove(110))
    act(() => flushRAF(1))

    // Scrolling should have happened
    expect(container.scrollTop).toBeLessThan(200)

    // Reset scroll and deactivate
    container.scrollTop = 200
    rerender({ active: false })

    // Drain any queued RAF — cancelAnimationFrame should have been called
    act(() => flushRAF(1))

    expect(container.scrollTop).toBe(200)
  })

  // 8. Max speed at the very edge
  it('reaches max speed when pointer is exactly at the edge', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    // Pointer exactly at top edge (distFromTop = 0)
    act(() => firePointerMove(100))

    const before = container.scrollTop
    act(() => flushRAF(1))

    const delta = before - container.scrollTop
    expect(delta).toBeCloseTo(MAX_SPEED, 0)
  })

  // 9. Speed formula matches expectation
  it('scroll speed matches linear interpolation formula', () => {
    const container = makeContainer({ top: 100, bottom: 600 })
    const ref = { current: container }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    // Pointer at 125px → 25px from top → speed = (50-25)/50 * 15 = 7.5
    act(() => firePointerMove(125))

    const before = container.scrollTop
    act(() => flushRAF(1))

    const delta = before - container.scrollTop
    const expected = ((SCROLL_ZONE - 25) / SCROLL_ZONE) * MAX_SPEED
    expect(delta).toBeCloseTo(expected, 5)
  })

  // 10. Pointermove listener is only active during drag
  it('adds pointermove listener when active and removes when inactive', () => {
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')

    const container = makeContainer()
    const ref = { current: container }

    const { rerender, unmount } = renderHook(({ active }) => useAutoScrollOnDrag(ref, active), {
      initialProps: { active: false },
    })

    // No listener when inactive
    expect(addSpy).not.toHaveBeenCalledWith('pointermove', expect.any(Function))

    // Activate
    rerender({ active: true })
    expect(addSpy).toHaveBeenCalledWith('pointermove', expect.any(Function))

    // Deactivate — cleanup should fire
    rerender({ active: false })
    expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function))

    unmount()
    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  // 11. RAF callbacks are cleaned up on unmount
  it('cancels animation frame on unmount', () => {
    const container = makeContainer()
    const ref = { current: container }

    const { unmount } = renderHook(() => useAutoScrollOnDrag(ref, true))

    // Should have queued at least one RAF callback
    expect(rafCallbacks.size).toBeGreaterThan(0)

    unmount()

    // After unmount, the queued callback should have been cancelled
    expect(rafCallbacks.size).toBe(0)
  })

  // 12. Handles null container ref gracefully
  it('does not throw when containerRef.current is null', () => {
    const ref = { current: null }

    renderHook(() => useAutoScrollOnDrag(ref, true))

    act(() => firePointerMove(110))

    // Should not throw — just skip scrolling
    expect(() => act(() => flushRAF(1))).not.toThrow()
  })

  // 13. Reduced-motion suppresses the RAF loop entirely
  it('skips the RAF loop when prefers-reduced-motion: reduce is set', () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    try {
      const container = makeContainer({ top: 100, bottom: 600 })
      const ref = { current: container }

      renderHook(() => useAutoScrollOnDrag(ref, true))

      // No RAF should have been queued under reduced motion — the effect
      // bails out before requesting the first frame.
      expect(rafCallbacks.size).toBe(0)

      // Pointer entering the edge zone must not cause a scroll either:
      // there's no loop to react to it.
      act(() => firePointerMove(105))
      const initialScrollTop = container.scrollTop
      act(() => flushRAF(1))
      expect(container.scrollTop).toBe(initialScrollTop)
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  // 14. The app's own Animations=Off preference suppresses the loop too
  it('skips the RAF loop when the motion preference is "off" and the OS is not', () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia
    localStorage.setItem('agaric-motion', 'off')

    try {
      const container = makeContainer({ top: 100, bottom: 600 })
      const ref = { current: container }

      renderHook(() => useAutoScrollOnDrag(ref, true))

      expect(rafCallbacks.size).toBe(0)

      act(() => firePointerMove(105))
      const initialScrollTop = container.scrollTop
      act(() => flushRAF(1))
      expect(container.scrollTop).toBe(initialScrollTop)
    } finally {
      localStorage.clear()
      window.matchMedia = originalMatchMedia
    }
  })
})

describe('useAutoScrollUnderPointer', () => {
  /** A scroll area of 100 to 600 px down the page, with `more` px to scroll. */
  function area(more: number, inside?: HTMLElement): HTMLElement {
    const el = document.createElement('div')
    el.dataset['slot'] = 'scroll-area-viewport'
    el.getBoundingClientRect = () => new DOMRect(0, 100, 800, 500)
    for (const side of ['scrollTop', 'scrollLeft']) {
      let at = 0
      Object.defineProperty(el, side, {
        get: () => at,
        set: (v: number) => {
          at = Math.max(0, Math.min(more, v))
        },
      })
    }
    if (inside) el.append(inside)
    return el
  }
  /** Holds the pointer on `on`, with `behind` under it there. */
  function hold(on: Element | null, clientX: number, clientY: number, behind?: Element): void {
    putUnderPointer(on)
    if (on && behind) document.elementsFromPoint = () => [on, behind]
    const { unmount } = renderHook(() => useAutoScrollUnderPointer(true))
    act(() => {
      document.dispatchEvent(new PointerEvent('pointermove', { isPrimary: true, clientX, clientY }))
      flushRAF()
    })
    unmount()
  }

  it('scrolls the innermost area at whose edge the pointer is', () => {
    const inner = area(300)
    const page = area(300, inner)
    hold(inner, 400, 600)
    expect([inner.scrollTop, page.scrollTop]).toEqual([MAX_SPEED, 0])
  })

  it('does not follow a second finger', () => {
    const page = area(300)
    putUnderPointer(page)
    renderHook(() => useAutoScrollUnderPointer(true))
    act(() => {
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 600 }))
      flushRAF()
    })
    expect(page.scrollTop).toBe(0)
  })

  it('starts below what covers the top, and is at full speed over it', () => {
    const at = (y: number) => {
      const page = area(300)
      document.body.append(page)
      page.scrollTop = 100
      page.style.setProperty('scroll-padding-top', '40px')
      hold(page, 400, y)
      page.remove()
      return page.scrollTop - 100
    }
    expect([at(99), at(100), at(139), at(140), at(165), at(190)]).toEqual([
      0,
      -MAX_SPEED,
      -MAX_SPEED,
      -MAX_SPEED,
      -MAX_SPEED / 2,
      0,
    ])
  })

  it('scrolls the area around one that is at its end', () => {
    const inner = area(0)
    const page = area(300, inner)
    hold(inner, 400, 600)
    expect(page.scrollTop).toBe(MAX_SPEED)
  })

  it.each(['scroll', 'auto'])('scrolls sideways an area with a bar for it (%s)', (overflowX) => {
    const hidden = area(300)
    hidden.style.overflowX = 'hidden'
    hold(hidden, 800, 300)
    expect(hidden.scrollLeft).toBe(0)
    const tabs = area(300)
    tabs.style.overflowX = overflowX
    const page = area(300, tabs)
    page.style.overflowX = 'scroll'
    hold(tabs, 800, 300)
    expect([tabs.scrollLeft, tabs.scrollTop, page.scrollLeft]).toEqual([MAX_SPEED, 0, 0])
  })

  it('scrolls the area behind a bar that lies over its edge, and not behind a calendar', () => {
    const page = area(300)
    hold(document.createElement('nav'), 400, 590, page)
    expect(page.scrollTop).toBeGreaterThan(0)

    const calendar = document.createElement('div')
    calendar.setAttribute('role', 'dialog')
    const behind = area(300)
    hold(calendar, 400, 590, behind)
    expect(behind.scrollTop).toBe(0)
  })

  it('has nothing to scroll with the pointer off the window', () => {
    expect(() => hold(null, 900, 300)).not.toThrow()
  })
})
