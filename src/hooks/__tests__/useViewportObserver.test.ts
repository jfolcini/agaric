/**
 * Tests for useViewportObserver — IntersectionObserver lifecycle,
 * offscreen tracking, height caching, and per-id unobserve on null
 * Ref transitions (regression).
 */

import { act } from '@testing-library/react'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MockIntersectionObserver,
  stubAnimationFrames,
} from '@/__tests__/helpers/viewport-observer-mocks'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import { HYDRATION_ROWS_PER_FRAME, useViewportObserver } from '@/hooks/useViewportObserver'
import { fillPageForPrint, PRINT_FILL } from '@/lib/print-fill'

// -- Minimal renderHook (no external deps needed) -----------------------------

function renderHook<T>(
  hookFn: () => T,
  wrap?: (node: React.ReactElement) => React.ReactElement,
): {
  result: { current: T }
  unmount: () => void
} {
  const container = document.createElement('div')
  document.body.append(container)
  let root: Root

  const result = { current: undefined as unknown as T }

  function TestComponent(): null {
    result.current = hookFn()
    return null
  }

  act(() => {
    root = createRoot(container)
    const node = createElement(TestComponent)
    root.render(wrap ? wrap(node) : node)
  })

  return {
    result,
    unmount() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

// -- Setup / teardown ---------------------------------------------------------

/** Flip-on is spread across animation frames; tests run them by hand. */
let frames: ReturnType<typeof stubAnimationFrames>

beforeEach(() => {
  // Suppress "The current testing environment is not configured to support act(...)"
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  MockIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  frames = stubAnimationFrames()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Test helper — build a DOM element with a data-block-id matching `id`. */
function makeEl(id: string): HTMLElement {
  const el = document.createElement('div')
  el.dataset['blockId'] = id
  return el
}

/** A row that mounted as a placeholder (past the initial window). */
function makePlaceholderEl(id: string): HTMLElement {
  const el = makeEl(id)
  el.dataset['placeholder'] = ''
  return el
}

/** Run one animation frame inside `act`, so the flips it applies reach React. */
function runFrame(): void {
  act(() => {
    frames.runFrame()
  })
}

// -- Tests --------------------------------------------------------------------

describe('useViewportObserver', () => {
  it('creates an IntersectionObserver with default rootMargin', () => {
    const { unmount } = renderHook(() => useViewportObserver())

    expect(MockIntersectionObserver.instances).toHaveLength(1)
    expect(MockIntersectionObserver.instances[0]?.rootMargin).toBe('200px 0px')

    unmount()
  })

  it('accepts a custom rootMargin', () => {
    const { unmount } = renderHook(() => useViewportObserver('100px 0px'))

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    expect(obs.rootMargin).toBe('100px 0px')

    unmount()
  })

  // `rootMargin` expands the ROOT's rect and nothing else. With the
  // implicit (viewport) root, an intermediate `overflow` ancestor still clips
  // with no margin, so the documented 200px buffer did not exist for the block
  // list inside its `ScrollArea`: a row was virtualized away the instant it
  // crossed the container edge, leaving a bare placeholder where the block the
  // user had just edited should be.
  it('adopts the nearest scrollable ancestor as the observer root (#5066)', () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'scroll'
    document.body.append(scroller)
    const el = makeEl('B1')
    scroller.append(el)

    const { result, unmount } = renderHook(() => useViewportObserver())

    // The first observer has no root: no row has attached yet, so there is
    // nothing to discover a container from.
    expect(MockIntersectionObserver.instances[0]?.root).toBeNull()

    act(() => {
      result.current.createObserveRef('B1')(el)
    })

    // Attaching the row rebuilds the observer against the real scroll
    // container, which is what finally makes `rootMargin` mean something.
    const latest = MockIntersectionObserver.instances.at(-1) as MockIntersectionObserver
    expect(latest.root).toBe(scroller)
    expect(latest.rootMargin).toBe('200px 0px')
    expect(latest.observed.has(el)).toBe(true)

    unmount()
    scroller.remove()
  })

  it('an unchanged answer does not rebuild the observer (#5066)', async () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    document.body.append(scroller)
    const first = makeEl('B1')
    const second = makeEl('B2')
    scroller.append(first, second)

    const { result, unmount } = renderHook(() => useViewportObserver())

    act(() => {
      result.current.createObserveRef('B1')(first)
    })
    const afterFirst = MockIntersectionObserver.instances.length

    await Promise.resolve()
    act(() => {
      result.current.createObserveRef('B2')(second)
    })

    // The walk runs again in this later commit, the answer is the same
    // element, so nothing rebuilds. That is what keeps the rebuild rare.
    expect(MockIntersectionObserver.instances).toHaveLength(afterFirst)

    unmount()
    scroller.remove()
  })

  // The ordering that makes latching the first answer wrong. Radix's
  // `ScrollArea` viewport renders `overflow-y: hidden` and flips to `scroll` in
  // a passive effect, so a row attaching in that same commit walks past it and
  // finds whatever scroller sits ABOVE. Pinned with two plain divs so the test
  // states the mechanism rather than Radix's internals; the sibling below runs
  // the real component. The `await` between the attaches puts them in
  // separate commits: rows attaching in ONE commit share a single walk.
  it('re-derives the root when a nearer container becomes scrollable (#5066)', async () => {
    const outer = document.createElement('div')
    outer.style.overflowY = 'auto'
    const inner = document.createElement('div')
    inner.style.overflowY = 'hidden'
    outer.append(inner)
    document.body.append(outer)
    const first = makeEl('B1')
    const second = makeEl('B2')
    inner.append(first, second)

    const { result, unmount } = renderHook(() => useViewportObserver())

    act(() => {
      result.current.createObserveRef('B1')(first)
    })
    // `inner` is not scrollable yet, so the walk goes past it.
    expect(MockIntersectionObserver.instances.at(-1)?.root).toBe(outer)

    inner.style.overflowY = 'scroll'
    await Promise.resolve()
    act(() => {
      result.current.createObserveRef('B2')(second)
    })

    // Latching the first answer would leave the observer measuring `outer`
    // forever, with no event able to correct it.
    expect(MockIntersectionObserver.instances.at(-1)?.root).toBe(inner)

    unmount()
    outer.remove()
  })

  // The sibling above states the mechanism with plain divs; this one
  // runs the REAL `ScrollArea`, so the walk is proven against the DOM the app
  // actually renders: Radix puts a `position: relative` Root with no overflow
  // of its own between the viewport and whatever scrolls outside it, and the
  // walk has to pass through that without stopping.
  //
  // The outer scroller is what makes this falsify the latch rather than merely
  // exercise it. Without it the first attach finds nothing, and the old code
  // re-probed for as long as it had found nothing — so it reached the viewport
  // on a later attach anyway. The latch only bites once a root has been
  // adopted, so the first attach has to adopt the WRONG one.
  //
  // Both `overflowY` assignments are deliberate. Radix drives the viewport
  // between `hidden` and `scroll` from `scrollbarYEnabled`, which it decides by
  // MEASURING an overflow; jsdom does no layout, so it mounts already enabled
  // and never moves again. `scroll-area.tsx` hardcodes `type="hover"`, so in a
  // browser it is `ScrollAreaScrollbarHover` that enables the scrollbar on
  // pointerenter — after mount, and reversibly on leave, which is precisely why
  // the root cannot be decided once.
  it('adopts the real ScrollArea viewport once it becomes scrollable (#5066)', async () => {
    const { result, unmount } = renderHook(
      () => useViewportObserver(),
      (node) =>
        createElement(
          'div',
          { 'data-outer-scroller': '', style: { overflowY: 'auto' } },
          createElement(ScrollArea, null, node),
        ),
    )

    const live = document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    const outer = document.querySelector<HTMLElement>('[data-outer-scroller]')
    expect(live).not.toBeNull()
    expect(outer).not.toBeNull()
    // Both assertions below name a different element, so a lookup that
    // collapsed them onto one would make the test pass for two reasons.
    expect(outer).not.toBe(live)
    const viewport = live as HTMLElement
    const wrapper = outer as HTMLElement

    // Pre-scrollbar: the row walks straight past the viewport to `wrapper`.
    viewport.style.overflowY = 'hidden'
    const first = makeEl('B1')
    viewport.append(first)
    act(() => {
      result.current.createObserveRef('B1')(first)
    })
    expect(MockIntersectionObserver.instances.at(-1)?.root).toBe(wrapper)

    viewport.style.overflowY = 'scroll'
    const second = makeEl('B2')
    viewport.append(second)
    await Promise.resolve()
    act(() => {
      result.current.createObserveRef('B2')(second)
    })
    expect(MockIntersectionObserver.instances.at(-1)?.root).toBe(viewport)

    unmount()
  })

  it('disconnects the observer on unmount', () => {
    const { unmount } = renderHook(() => useViewportObserver())

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const spy = vi.spyOn(obs, 'disconnect')

    unmount()

    expect(spy).toHaveBeenCalledOnce()
  })

  it('observes an element via the createObserveRef(id) callback', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('BLOCK_A')
    result.current.createObserveRef('BLOCK_A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    expect(obs.observed.has(el)).toBe(true)

    unmount()
  })

  it('ignores null when no element has been observed for that id', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    // Should not throw
    result.current.createObserveRef('BLOCK_A')(null)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    expect(obs.observed.size).toBe(0)

    unmount()
  })

  it('returns the same ref callback for the same id across renders', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const first = result.current.createObserveRef('BLOCK_A')
    const second = result.current.createObserveRef('BLOCK_A')

    // Memoized — identity equality is what React relies on to avoid
    // observe/unobserve churn on each render.
    expect(second).toBe(first)

    unmount()
  })

  it('returns a distinct ref callback for each id', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const refA = result.current.createObserveRef('BLOCK_A')
    const refB = result.current.createObserveRef('BLOCK_B')

    expect(refA).not.toBe(refB)

    unmount()
  })

  // ── #755: first-commit observe gap ─────────────────────────────────────────

  it('observes elements whose refs attach during the first commit, before the observer exists (#755)', () => {
    // Ref callbacks fire during commit; the IntersectionObserver is only
    // created in the passive effect that runs *after* commit. Elements
    // mounted in the hook's first commit must be caught up when the
    // observer is created.
    const container = document.createElement('div')
    document.body.append(container)
    let root!: Root

    function TestComponent(): ReturnType<typeof createElement> {
      const viewport = useViewportObserver()
      return createElement('div', {
        ref: viewport.createObserveRef('FIRST_COMMIT'),
        'data-block-id': 'FIRST_COMMIT',
      })
    }

    act(() => {
      root = createRoot(container)
      root.render(createElement(TestComponent))
    })

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const el = container.querySelector('[data-block-id="FIRST_COMMIT"]') as Element
    expect(el).not.toBeNull()
    expect(obs.observed.has(el)).toBe(true)

    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('re-observes tracked elements when a rootMargin change rebuilds the observer (#755)', () => {
    const container = document.createElement('div')
    document.body.append(container)
    let root!: Root

    function TestComponent({ margin }: { margin: string }): ReturnType<typeof createElement> {
      const viewport = useViewportObserver(margin)
      return createElement('div', {
        ref: viewport.createObserveRef('REBUILD'),
        'data-block-id': 'REBUILD',
      })
    }

    act(() => {
      root = createRoot(container)
      root.render(createElement(TestComponent, { margin: '200px 0px' }))
    })
    act(() => {
      root.render(createElement(TestComponent, { margin: '50px 0px' }))
    })

    // Old observer disconnected, new one created with the element carried over.
    expect(MockIntersectionObserver.instances).toHaveLength(2)
    const fresh = MockIntersectionObserver.instances[1] as MockIntersectionObserver
    const el = container.querySelector('[data-block-id="REBUILD"]') as Element
    expect(fresh.rootMargin).toBe('50px 0px')
    expect(fresh.observed.has(el)).toBe(true)

    act(() => {
      root.unmount()
    })
    container.remove()
  })

  // ── regression: per-id unobserve on null transition ────────────────

  it('unobserves exactly the unmounted element when one of many blocks unmounts', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const observeSpy = vi.spyOn(obs, 'observe')
    const unobserveSpy = vi.spyOn(obs, 'unobserve')

    // Seed three distinct elements via distinct per-id ref callbacks
    const elA = makeEl('A')
    const elB = makeEl('B')
    const elC = makeEl('C')
    const refA = result.current.createObserveRef('A')
    const refB = result.current.createObserveRef('B')
    const refC = result.current.createObserveRef('C')
    refA(elA)
    refB(elB)
    refC(elC)

    expect(observeSpy).toHaveBeenCalledTimes(3)
    expect(observeSpy).toHaveBeenNthCalledWith(1, elA)
    expect(observeSpy).toHaveBeenNthCalledWith(2, elB)
    expect(observeSpy).toHaveBeenNthCalledWith(3, elC)
    expect(unobserveSpy).toHaveBeenCalledTimes(0)

    // Unmount only B
    refB(null)

    expect(unobserveSpy).toHaveBeenCalledTimes(1)
    expect(unobserveSpy).toHaveBeenCalledWith(elB)
    // A and C are still observed
    expect(obs.observed.has(elA)).toBe(true)
    expect(obs.observed.has(elB)).toBe(false)
    expect(obs.observed.has(elC)).toBe(true)

    unmount()
  })

  it('re-observes a fresh element when the same id mounts again after null', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const observeSpy = vi.spyOn(obs, 'observe')
    const unobserveSpy = vi.spyOn(obs, 'unobserve')

    const ref = result.current.createObserveRef('BLOCK_A')
    const first = makeEl('BLOCK_A')
    const second = makeEl('BLOCK_A')

    ref(first)
    ref(null)
    ref(second)

    expect(observeSpy).toHaveBeenCalledTimes(2)
    expect(observeSpy).toHaveBeenNthCalledWith(1, first)
    expect(observeSpy).toHaveBeenNthCalledWith(2, second)
    expect(unobserveSpy).toHaveBeenCalledTimes(1)
    expect(unobserveSpy).toHaveBeenCalledWith(first)

    unmount()
  })

  it('unobserves the stale element when a new element is installed without a null in between', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const unobserveSpy = vi.spyOn(obs, 'unobserve')

    const ref = result.current.createObserveRef('BLOCK_A')
    const first = makeEl('BLOCK_A')
    const second = makeEl('BLOCK_A')

    ref(first)
    // React sometimes swaps DOM nodes without firing the ref with null
    // first (e.g., keyed list reorder). The factory must defensively
    // unobserve the previous element.
    ref(second)

    expect(unobserveSpy).toHaveBeenCalledTimes(1)
    expect(unobserveSpy).toHaveBeenCalledWith(first)
    expect(obs.observed.has(second)).toBe(true)

    unmount()
  })

  it('clears stale offscreen state but keeps the measured height when a block unmounts', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const ref = result.current.createObserveRef('BLOCK_A')
    const el = makeEl('BLOCK_A')
    ref(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // Mark offscreen, cache height
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 77 } as DOMRectReadOnly,
        },
      ])
    })
    expect(result.current.isOffscreen('BLOCK_A')).toBe(true)
    expect(result.current.getHeight('BLOCK_A')).toBe(77)

    // Unmount → stale membership is cleared; the height outlives the row
    // so a later mount's placeholder starts at it.
    act(() => {
      ref(null)
    })

    expect(result.current.isOffscreen('BLOCK_A')).toBe(false)
    expect(result.current.getHeight('BLOCK_A')).toBe(77)

    unmount()
  })

  it('measures a full row as it detaches (#5329)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const ref = result.current.createObserveRef('LEFT_ON_SCREEN')
    const el = makeEl('LEFT_ON_SCREEN')
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ height: 91 } as DOMRect)
    ref(el)

    act(() => {
      ref(null)
    })

    expect(result.current.getHeight('LEFT_ON_SCREEN')).toBe(91)
    unmount()
  })

  it('hands a row measured by one mount to the next (#5329)', () => {
    const first = renderHook(() => useViewportObserver())
    const el = makeEl('REMOUNTED')
    first.result.current.createObserveRef('REMOUNTED')(el)
    const obs = MockIntersectionObserver.instances.at(-1) as MockIntersectionObserver
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 133 } as DOMRectReadOnly,
        },
      ])
    })
    first.unmount()

    const second = renderHook(() => useViewportObserver())
    expect(second.result.current.getHeight('REMOUNTED')).toBe(133)
    second.unmount()
  })

  // ── #838: callback memo map must not leak ──────────────────────────────────

  it('keeps stable ref-callback identity for a still-present id across re-renders (#838)', () => {
    // The leak fix must not regress the stable-identity contract: an id that
    // stays mounted across renders must get the *same* callback identity so
    // React never churns observe/unobserve.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const first = result.current.createObserveRef('STABLE')
    const el = makeEl('STABLE')
    first(el)

    // Re-request across (simulated) renders while the id is still present.
    const second = result.current.createObserveRef('STABLE')
    const third = result.current.createObserveRef('STABLE')

    expect(second).toBe(first)
    expect(third).toBe(first)

    unmount()
  })

  it('prunes the callback memo entry when an id disappears (no unbounded growth) (#838)', async () => {
    // Reaching into the internals would couple the test to the field name;
    // instead we prove the prune behaviourally: after a block unmounts (its
    // ref fires null), re-requesting the ref for that id yields a *fresh*
    // callback — which can only happen if the prior entry was dropped. An id
    // that never disappeared would keep returning the memoized callback.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const before = result.current.createObserveRef('GONE')
    const el = makeEl('GONE')
    before(el)

    // Sanity: still memoized while present.
    expect(result.current.createObserveRef('GONE')).toBe(before)

    // Block leaves the tree.
    before(null)

    // The prune is deferred to a microtask (so a transient null can cancel it);
    // flush it. 'GONE' never re-attaches, so the entry is dropped.
    await Promise.resolve()

    // Entry was pruned → a re-request builds a new callback identity.
    const after = result.current.createObserveRef('GONE')
    expect(after).not.toBe(before)

    unmount()
  })

  it('keeps stable identity across a StrictMode-style detach/reattach of a present id (#838)', () => {
    // React 19 StrictMode (and keyed-list / suspense reconciliation) can fire the
    // ref as el → null → el for a node that is STILL PRESENT. The transient null
    // here is NOT an unmount. If the prune deletes the memoized callback on this
    // transient null, the very next createObserveRef(id) hands React a NEW
    // function identity → React re-runs el→null→el → infinite observe/unobserve
    // churn and a broken stable-identity contract.
    const { result, unmount } = renderHook(() => useViewportObserver())
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const observeSpy = vi.spyOn(obs, 'observe')

    const cb = result.current.createObserveRef('PRESENT')
    const el1 = makeEl('PRESENT')
    const el2 = makeEl('PRESENT')

    // StrictMode mount cycle for a present node: attach, detach, re-attach.
    cb(el1)
    cb(null)
    cb(el2)

    // The id is still present (el2 attached). Re-requesting its ref across a
    // subsequent render MUST return the SAME callback identity — otherwise the
    // ref churns. This is the stable-identity contract the leak fix must keep.
    const again = result.current.createObserveRef('PRESENT')
    expect(again).toBe(cb)

    // And el2 must remain observed (no orphaned observe/unobserve churn).
    expect(obs.observed.has(el2)).toBe(true)
    expect(observeSpy).toHaveBeenCalledWith(el2)

    unmount()
  })

  it('does not grow the callback map across many page-switch cycles (#838)', async () => {
    // Simulate a long session: each "page" mounts a fresh set of block ids,
    // then every block unmounts (ref(null)) before the next page mounts. If
    // the memo map leaked, identities of *new, distinct* ids would be the
    // only thing accumulating; we assert the per-page churn fully releases by
    // checking that a re-mounted id from an earlier page is treated as new.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const idsForPage = (page: number): string[] => [`P${page}_A`, `P${page}_B`, `P${page}_C`]

    let firstPageRef!: (el: HTMLElement | null) => void
    for (let page = 0; page < 50; page++) {
      const refs = idsForPage(page).map((id) => {
        const ref = result.current.createObserveRef(id)
        ref(makeEl(id))
        if (page === 0 && id === 'P0_A') firstPageRef = ref
        return ref
      })
      // Unmount the whole page before the next one mounts.
      for (const ref of refs) ref(null)
    }

    // Flush the deferred microtask prunes queued by every ref(null) above.
    await Promise.resolve()

    // P0_A was pruned long ago; requesting it now must yield a fresh callback,
    // proving stale entries did not survive (the map did not grow unbounded).
    const reRequested = result.current.createObserveRef('P0_A')
    expect(reRequested).not.toBe(firstPageRef)

    unmount()
  })

  // ── Offscreen / height tracking ────────────────────────────────────────────

  it('marks a block as offscreen when not intersecting', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('BLOCK_A')
    result.current.createObserveRef('BLOCK_A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 42 } as DOMRectReadOnly,
        },
      ])
    })

    expect(result.current.isOffscreen('BLOCK_A')).toBe(true)

    unmount()
  })

  it('keeps a row whose player has begun, which a placeholder would take back to 0:00', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const row = (id: string, state: { paused: boolean; currentTime: number }) => {
      const el = makeEl(id)
      const audio = document.createElement('audio')
      for (const [key, value] of Object.entries(state)) {
        Object.defineProperty(audio, key, { value })
      }
      el.append(audio)
      act(() => result.current.createObserveRef(id)(el))
      return el
    }
    const rows = {
      UNTOUCHED: row('UNTOUCHED', { paused: true, currentTime: 0 }),
      STARTING: row('STARTING', { paused: false, currentTime: 0 }),
      PAUSED: row('PAUSED', { paused: true, currentTime: 12 }),
    }
    act(() => {
      MockIntersectionObserver.instances[0]?.trigger(
        Object.values(rows).map((target) => ({
          target,
          isIntersecting: false,
          boundingClientRect: { height: 60 } as DOMRectReadOnly,
        })),
      )
    })
    expect(Object.keys(rows).filter((id) => result.current.isOffscreen(id))).toEqual(['UNTOUCHED'])
    unmount()
  })

  it('caches height when a block goes offscreen', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('BLOCK_A')
    result.current.createObserveRef('BLOCK_A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 99 } as DOMRectReadOnly,
        },
      ])
    })

    expect(result.current.getHeight('BLOCK_A')).toBe(99)

    unmount()
  })

  it('marks a block as visible when it becomes intersecting again', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('BLOCK_A')
    result.current.createObserveRef('BLOCK_A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // Go offscreen
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 42 } as DOMRectReadOnly,
        },
      ])
    })
    expect(result.current.isOffscreen('BLOCK_A')).toBe(true)

    // Come back — applied on the next animation frame.
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: true,
          boundingClientRect: { height: 42 } as DOMRectReadOnly,
        },
      ])
    })
    expect(result.current.isOffscreen('BLOCK_A')).toBe(true)
    runFrame()
    expect(result.current.isOffscreen('BLOCK_A')).toBe(false)

    unmount()
  })

  it('returns undefined height for an unknown block', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    expect(result.current.getHeight('UNKNOWN')).toBeUndefined()

    unmount()
  })

  it('skips entries without a data-block-id attribute', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = document.createElement('div') // no dataset.blockId
    result.current.createObserveRef('BLOCK_A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 42 } as DOMRectReadOnly,
        },
      ])
    })

    // Nothing should be offscreen — observer callback keys on data-block-id
    expect(result.current.isOffscreen('')).toBe(false)
    expect(result.current.isOffscreen('BLOCK_A')).toBe(false)

    unmount()
  })

  // A stylesheet that arrives late lays every row out as nothing for a moment in WebKit.
  it('keeps a row drawn that is reported with no box at all', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const el = makeEl('BLANKED')
    result.current.createObserveRef('BLANKED')(el)
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const report = (width: number, height: number) =>
      act(() =>
        obs.trigger([
          {
            target: el,
            isIntersecting: false,
            boundingClientRect: { width, height } as DOMRectReadOnly,
          },
        ]),
      )

    report(0, 0)
    expect(result.current.isOffscreen('BLANKED')).toBe(false)
    expect(result.current.getHeight('BLANKED')).toBeUndefined()
    // An empty row that is laid out has its width, and goes off screen as any other.
    report(600, 0)
    expect(result.current.isOffscreen('BLANKED')).toBe(true)
    unmount()
  })

  it('handles multiple blocks going offscreen independently', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const elA = makeEl('A')
    const elB = makeEl('B')

    result.current.createObserveRef('A')(elA)
    result.current.createObserveRef('B')(elB)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // A goes offscreen, B stays visible
    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
        {
          target: elB,
          isIntersecting: true,
          boundingClientRect: { height: 50 } as DOMRectReadOnly,
        },
      ])
    })

    expect(result.current.isOffscreen('A')).toBe(true)
    expect(result.current.isOffscreen('B')).toBe(false)
    expect(result.current.getHeight('A')).toBe(30)

    unmount()
  })

  // ── #1268: BlockTree-level window notification channel ───────────────────

  it('coalesces multiple membership flips from one observer batch into one window callback', async () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const elA = makeEl('A')
    const elB = makeEl('B')
    result.current.createObserveRef('A')(elA)
    result.current.createObserveRef('B')(elB)
    const snapshots: number[] = []
    const subscriber = vi.fn(() => {
      snapshots.push(result.current.getWindowVersion())
    })
    const unsubscribe = result.current.subscribeWindow(subscriber)
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const before = result.current.getWindowVersion()

    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
        {
          target: elB,
          isIntersecting: false,
          boundingClientRect: { height: 40 } as DOMRectReadOnly,
        },
      ])
    })

    expect(result.current.getWindowVersion()).toBe(before + 2)
    expect(subscriber).not.toHaveBeenCalled()
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscriber).toHaveBeenCalledOnce()
    expect(snapshots).toEqual([before + 2])

    // A later, separate batch must schedule again. This pins the scheduled
    // flag reset after the first microtask; leaving it set would suppress all
    // future BlockTree-level notifications. The flip back on lands on the
    // next animation frame, so the frame is what bumps the version.
    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: true,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    runFrame()
    expect(result.current.getWindowVersion()).toBe(before + 3)
    expect(subscriber).toHaveBeenCalledOnce()
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscriber).toHaveBeenCalledTimes(2)
    expect(snapshots).toEqual([before + 2, before + 3])

    unsubscribe()
    unmount()
  })

  it('stops window notifications after unsubscribe', async () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const el = makeEl('A')
    result.current.createObserveRef('A')(el)
    const subscriber = vi.fn()
    const unsubscribe = result.current.subscribeWindow(subscriber)
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscriber).toHaveBeenCalledOnce()

    unsubscribe()
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: true,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscriber).toHaveBeenCalledOnce()

    unmount()
  })

  // ── #1067: viewport object identity stability ─────────────────────────────

  it('keeps a STABLE viewport object identity across offscreen flips (#1067)', () => {
    // The whole point of the fix: off-screen membership lives in a ref +
    // per-id subscription, NOT React state, so the memoized `viewport` object
    // returned to the parent never changes identity. A churning identity here
    // is what previously invalidated ALL N React.memo'd wrappers per scroll
    // tick.
    const renders: ViewportObserver[] = []
    const { result, unmount } = renderHook(() => {
      const v = useViewportObserver()
      renders.push(v)
      return v
    })

    const elA = makeEl('A')
    const elB = makeEl('B')
    result.current.createObserveRef('A')(elA)
    result.current.createObserveRef('B')(elB)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const initial = result.current

    // Flip A offscreen.
    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    // Flip B offscreen, then A back onscreen — several membership changes.
    act(() => {
      obs.trigger([
        {
          target: elB,
          isIntersecting: false,
          boundingClientRect: { height: 40 } as DOMRectReadOnly,
        },
        {
          target: elA,
          isIntersecting: true,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    runFrame()

    // Membership state is still correct…
    expect(result.current.isOffscreen('A')).toBe(false)
    expect(result.current.isOffscreen('B')).toBe(true)
    // …but the viewport object identity never changed across all those flips.
    expect(result.current).toBe(initial)
    // And the hook never re-rendered from the membership changes (ref-backed,
    // not React state). Only the initial render(s) recorded an identity.
    expect(renders.every((v) => v === initial)).toBe(true)

    unmount()
  })

  it('notifies ONLY the flipped block id subscriber, not others (#1067)', () => {
    // Each wrapper subscribes per id (useSyncExternalStore). A flip of block A
    // must notify A's subscriber and leave B's untouched — that is what makes
    // only A's row re-render.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const elA = makeEl('A')
    const elB = makeEl('B')
    result.current.createObserveRef('A')(elA)
    result.current.createObserveRef('B')(elB)

    const notifiedA = vi.fn()
    const notifiedB = vi.fn()
    const unsubA = result.current.subscribe('A', notifiedA)
    const unsubB = result.current.subscribe('B', notifiedB)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // Only A flips offscreen.
    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })

    expect(notifiedA).toHaveBeenCalledTimes(1)
    expect(notifiedB).not.toHaveBeenCalled()

    // A no-op (A already offscreen) must not re-notify.
    act(() => {
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })
    expect(notifiedA).toHaveBeenCalledTimes(1)

    unsubA()
    unsubB()
    unmount()
  })

  it('the subscribe source reflects the latest isOffscreen snapshot (#1067)', () => {
    // The subscribe/isOffscreen pair is a useSyncExternalStore source: when the
    // subscriber fires, the snapshot must already read the new value.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('A')
    result.current.createObserveRef('A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    let snapshotAtNotify: boolean | undefined
    const unsub = result.current.subscribe('A', () => {
      snapshotAtNotify = result.current.isOffscreen('A')
    })

    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })

    expect(snapshotAtNotify).toBe(true)

    unsub()
    unmount()
  })

  it('stops notifying after unsubscribe (#1067)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('A')
    result.current.createObserveRef('A')(el)
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    const cb = vi.fn()
    const unsub = result.current.subscribe('A', cb)
    unsub()

    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })

    expect(cb).not.toHaveBeenCalled()

    unmount()
  })

  it('notifies a still-mounted subscriber when its block unmounts (clears offscreen) (#1067)', () => {
    // When a block leaves the tree its membership is cleared; a subscriber that
    // is still attached for that id must be notified so its snapshot updates.
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('A')
    const ref = result.current.createObserveRef('A')
    ref(el)
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // Go offscreen.
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: false,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })

    const cb = vi.fn()
    const unsub = result.current.subscribe('A', cb)

    // Block unmounts → membership cleared → subscriber notified.
    act(() => {
      ref(null)
    })

    expect(cb).toHaveBeenCalledTimes(1)
    expect(result.current.isOffscreen('A')).toBe(false)

    unsub()
    unmount()
  })

  it('does not trigger unnecessary state updates when nothing changes', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    const el = makeEl('A')
    result.current.createObserveRef('A')(el)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver

    // Block is already visible (default), trigger intersecting — should be a no-op
    act(() => {
      obs.trigger([
        {
          target: el,
          isIntersecting: true,
          boundingClientRect: { height: 30 } as DOMRectReadOnly,
        },
      ])
    })

    expect(result.current.isOffscreen('A')).toBe(false)
    expect(frames.pending()).toBe(0)

    unmount()
  })

  // ── #5329: rows past the initial window start as placeholders ─────────────

  it.each([PRINT_FILL, 'beforeprint'])('shows every row from %s to afterprint', (event) => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const row = makeEl('A')
    act(() => result.current.createObserveRef('A')(row))
    act(() => MockIntersectionObserver.instances[0]?.reportAll(false))
    expect(result.current.isOffscreen('A')).toBe(true)

    act(() => void window.dispatchEvent(new Event(event)))
    expect(result.current.isOffscreen('A')).toBe(false)

    act(() => void window.dispatchEvent(new Event('afterprint')))
    expect(result.current.isOffscreen('A')).toBe(true)
    unmount()
  })

  it('shows every row of a list that mounts while a print waits, to afterprint', async () => {
    const filled = fillPageForPrint()
    const { result, unmount } = renderHook(() => useViewportObserver())
    expect(result.current.isOffscreen('A', true)).toBe(false)

    act(() => void window.dispatchEvent(new Event('afterprint')))
    expect(result.current.isOffscreen('A', true)).toBe(true)
    unmount()
    // The wait ends on the third frame in which nothing loads.
    for (let i = 0; i < 3; i++) await act(async () => frames.runFrame())
    await filled
  })

  it('counts an unattached row as off-screen only when it starts off-screen (#5329)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())

    // Nothing has attached: the default answer is "on screen" (render in
    // full), the initial-window answer is "off screen" (placeholder).
    expect(result.current.isOffscreen('A')).toBe(false)
    expect(result.current.isOffscreen('A', true)).toBe(true)

    // Once a full row has attached, the flag no longer matters.
    result.current.createObserveRef('A')(makeEl('A'))
    expect(result.current.isOffscreen('A', true)).toBe(false)

    unmount()
  })

  it('seeds a row that attaches as a placeholder off-screen, and only that row (#5329)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const versionBefore = result.current.getWindowVersion()

    result.current.createObserveRef('FULL')(makeEl('FULL'))
    result.current.createObserveRef('DEFERRED')(makePlaceholderEl('DEFERRED'))

    expect(result.current.isOffscreen('FULL')).toBe(false)
    expect(result.current.isOffscreen('DEFERRED')).toBe(true)
    // The metadata window hears about the seeded row, not the full one.
    expect(result.current.getWindowVersion()).toBe(versionBefore + 1)
    // No measurement exists yet: the placeholder keeps its CSS estimate.
    expect(result.current.getHeight('DEFERRED')).toBeUndefined()

    // The first callback leaves a non-intersecting seeded row alone…
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    const notified = vi.fn()
    const unsub = result.current.subscribe('DEFERRED', notified)
    act(() => {
      obs.trigger([
        {
          target: obs.observed.values().next().value as Element,
          isIntersecting: false,
          boundingClientRect: { height: 28 } as DOMRectReadOnly,
        },
      ])
    })
    expect(result.current.isOffscreen('DEFERRED')).toBe(true)
    expect(notified).not.toHaveBeenCalled()

    unsub()
    unmount()
  })

  // ── #5330: hydration is spread across animation frames ────────────────────

  it('hydrates at most HYDRATION_ROWS_PER_FRAME rows per frame, in report order (#5330)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const total = HYDRATION_ROWS_PER_FRAME * 2 + 1
    const ids = Array.from({ length: total }, (_, i) => `R${i}`)
    const els = ids.map((id) => makePlaceholderEl(id))
    ids.forEach((id, i) => result.current.createObserveRef(id)(els[i] as HTMLElement))
    const notified: string[] = []
    const unsubs = ids.map((id) => result.current.subscribe(id, () => notified.push(id)))

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.reportAll(true)
    })

    // The callback itself flips nothing: the first rows wait for a frame.
    expect(ids.filter((id) => !result.current.isOffscreen(id))).toEqual([])
    expect(notified).toEqual([])

    runFrame()
    expect(ids.filter((id) => !result.current.isOffscreen(id))).toEqual(
      ids.slice(0, HYDRATION_ROWS_PER_FRAME),
    )
    expect(notified).toEqual(ids.slice(0, HYDRATION_ROWS_PER_FRAME))

    runFrame()
    expect(ids.filter((id) => !result.current.isOffscreen(id))).toEqual(
      ids.slice(0, HYDRATION_ROWS_PER_FRAME * 2),
    )

    runFrame()
    expect(ids.filter((id) => !result.current.isOffscreen(id))).toEqual(ids)
    expect(notified).toEqual(ids)
    // The queue is drained: no frame is left scheduled.
    expect(frames.pending()).toBe(0)

    for (const unsub of unsubs) unsub()
    unmount()
  })

  it('drops a row that scrolls back out before its frame from the hydration queue (#5330)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    const elA = makePlaceholderEl('A')
    const elB = makePlaceholderEl('B')
    result.current.createObserveRef('A')(elA)
    result.current.createObserveRef('B')(elB)

    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.reportAll(true)
      // A fast scroll: A left the margin again before the frame came up.
      obs.trigger([
        {
          target: elA,
          isIntersecting: false,
          boundingClientRect: { height: 28 } as DOMRectReadOnly,
        },
      ])
    })
    runFrame()

    expect(result.current.isOffscreen('A')).toBe(true)
    expect(result.current.isOffscreen('B')).toBe(false)

    unmount()
  })

  it('cancels a pending hydration frame when the hook unmounts (#5330)', () => {
    const { result, unmount } = renderHook(() => useViewportObserver())
    result.current.createObserveRef('A')(makePlaceholderEl('A'))
    const obs = MockIntersectionObserver.instances[0] as MockIntersectionObserver
    act(() => {
      obs.reportAll(true)
    })
    expect(frames.pending()).toBe(1)

    unmount()

    expect(frames.pending()).toBe(0)
  })

  // ── #5330: one scroll-parent walk per commit ──────────────────────────────

  it('walks for the scroll parent once per commit, not once per attaching row (#5330)', async () => {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const list = document.createElement('ul')
    scroller.append(list)
    document.body.append(scroller)
    const rows = Array.from({ length: 50 }, (_, i) => makeEl(`B${i}`))
    list.append(...rows)

    const { result, unmount } = renderHook(() => useViewportObserver())
    const computed = vi.spyOn(window, 'getComputedStyle')

    // Fifty rows attach in one commit: the walk reads two ancestors (the list,
    // then the scroller) exactly once, not fifty times.
    act(() => {
      rows.forEach((row, i) => result.current.createObserveRef(`B${i}`)(row))
    })
    expect(computed).toHaveBeenCalledTimes(2)
    expect(MockIntersectionObserver.instances.at(-1)?.root).toBe(scroller)

    // A later commit walks again (#5066 relies on that).
    await Promise.resolve()
    const late = makeEl('LATE')
    list.append(late)
    act(() => {
      result.current.createObserveRef('LATE')(late)
    })
    expect(computed).toHaveBeenCalledTimes(4)

    computed.mockRestore()
    unmount()
    scroller.remove()
  })
})
