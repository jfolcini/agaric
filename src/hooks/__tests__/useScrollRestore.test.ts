import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { journalPlaceKey, useScrollRestore } from '@/hooks/useScrollRestore'
import { LOADING_FRAMES } from '@/lib/while-loading'

const history = vi.hoisted(() => ({ stepped: false }))
vi.mock('@/stores/navigation-history', async (original) => ({
  ...(await original<typeof import('@/stores/navigation-history')>()),
  arrivedByStep: () => history.stepped,
}))

/**
 * Create a container element with a writable `scrollTop` property.
 * jsdom doesn't support real scrolling, so we simulate it.
 */
function createScrollContainer(): HTMLDivElement {
  document.getElementById('main-content')?.remove()
  const el = document.createElement('div')
  el.id = 'main-content'
  document.body.append(el)
  let _scrollTop = 0
  Object.defineProperty(el, 'scrollTop', {
    get: () => _scrollTop,
    set: (v: number) => {
      _scrollTop = v
    },
    configurable: true,
  })
  return el
}

/** A container whose scrollTop clamps at `max()`, as a browser's does at the content's end. */
function createClampingContainer(max: () => number): HTMLDivElement {
  document.getElementById('main-content')?.remove()
  const el = document.createElement('div')
  el.id = 'main-content'
  document.body.append(el)
  let _scrollTop = 0
  Object.defineProperty(el, 'scrollTop', {
    get: () => _scrollTop,
    set: (v: number) => {
      _scrollTop = Math.min(v, max())
    },
    configurable: true,
  })
  return el
}

describe('useScrollRestore', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    vi.useFakeTimers()
    container = createScrollContainer()
  })

  afterEach(() => {
    vi.useRealTimers()
    container.remove()
  })

  it('restores scroll position when returning to a previous view', () => {
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    // Simulate scrolling in journal view
    act(() => {
      container.scrollTop = 200
      container.dispatchEvent(new Event('scroll'))
    })

    // Switch to pages
    rerender({ viewKey: 'pages' })

    // Process the restore rAF (pages has no saved position → 0)
    act(() => {
      vi.advanceTimersByTime(16)
    })

    // Scroll in pages view
    act(() => {
      container.scrollTop = 500
      container.dispatchEvent(new Event('scroll'))
    })

    // Switch back to journal
    rerender({ viewKey: 'journal' })

    // Process the restore rAF
    act(() => {
      vi.advanceTimersByTime(16)
    })

    expect(container.scrollTop).toBe(200)
  })

  it('defaults to scroll position 0 for a new view', () => {
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    // Scroll in journal
    act(() => {
      container.scrollTop = 300
      container.dispatchEvent(new Event('scroll'))
    })

    // Switch to search (never visited)
    rerender({ viewKey: 'search' })

    act(() => {
      vi.advanceTimersByTime(16)
    })

    expect(container.scrollTop).toBe(0)
  })

  it('does not modify scroll position on initial render', () => {
    container.scrollTop = 100

    renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    act(() => {
      vi.advanceTimersByTime(16)
    })

    // Should remain at 100, not reset to 0
    expect(container.scrollTop).toBe(100)
  })

  it('saves scroll position independently per view', () => {
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    // Scroll journal to 150
    act(() => {
      container.scrollTop = 150
      container.dispatchEvent(new Event('scroll'))
    })

    // Switch to pages, scroll to 400
    rerender({ viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    act(() => {
      container.scrollTop = 400
      container.dispatchEvent(new Event('scroll'))
    })

    // Switch to tags, scroll to 750
    rerender({ viewKey: 'tags' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    act(() => {
      container.scrollTop = 750
      container.dispatchEvent(new Event('scroll'))
    })

    // Return to pages — should restore 400
    rerender({ viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    expect(container.scrollTop).toBe(400)

    // Return to journal — should restore 150
    rerender({ viewKey: 'journal' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    expect(container.scrollTop).toBe(150)
  })

  // The App shell's scroll viewport only mounts after the boot
  // gate resolves, so the hook's first render sees `null`. Passing the
  // element as state must re-fire the attach effect once it appears —
  // previously (RefObject signature) the first view never got a scroll
  // listener until the first navigation.
  it('attaches once the container mounts after the first render (boot view)', () => {
    const { rerender } = renderHook(
      ({ el, viewKey }: { el: HTMLElement | null; viewKey: string }) =>
        useScrollRestore(el, viewKey),
      { initialProps: { el: null as HTMLElement | null, viewKey: 'journal' } },
    )

    // Boot resolves: the viewport element appears WITHOUT a viewKey change.
    rerender({ el: container, viewKey: 'journal' })

    // Scroll the boot view — the listener must already be attached.
    act(() => {
      container.scrollTop = 250
      container.dispatchEvent(new Event('scroll'))
    })

    // Navigate away and back; the boot view's position is restored.
    rerender({ el: container, viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    rerender({ el: container, viewKey: 'journal' })
    act(() => {
      vi.advanceTimersByTime(16)
    })

    expect(container.scrollTop).toBe(250)
  })

  it('attaches a passive scroll listener', () => {
    const spy = vi.spyOn(container, 'addEventListener')

    renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    expect(spy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true })

    spy.mockRestore()
  })

  it('removes scroll listener on cleanup', () => {
    const spy = vi.spyOn(container, 'removeEventListener')

    const { unmount } = renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal' },
    })

    unmount()

    expect(spy).toHaveBeenCalledWith('scroll', expect.any(Function))

    spy.mockRestore()
  })

  it('cancels the pending restore rAF on unmount', () => {
    // Stub RAF/cAF so we can capture the id and assert cancellation.
    const rafMock = vi.fn((_cb: FrameRequestCallback) => 42)
    const cancelMock = vi.fn()
    vi.stubGlobal('requestAnimationFrame', rafMock)
    vi.stubGlobal('cancelAnimationFrame', cancelMock)

    try {
      const { rerender, unmount } = renderHook(
        ({ viewKey }) => useScrollRestore(container, viewKey),
        {
          initialProps: { viewKey: 'journal' },
        },
      )

      // Coming back to a place schedules the rAF.
      container.scrollTop = 200
      container.dispatchEvent(new Event('scroll'))
      rerender({ viewKey: 'pages' })
      rerender({ viewKey: 'journal' })

      expect(rafMock).toHaveBeenCalledTimes(1)

      unmount()

      expect(cancelMock).toHaveBeenCalledWith(42)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('restores a position its view can only hold once the content arrives (#7040)', () => {
    let max = 1000
    const el = createClampingContainer(() => max)
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    act(() => {
      el.scrollTop = 600
      el.dispatchEvent(new Event('scroll'))
    })
    rerender({ viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })

    // Back on the page, whose blocks are still loading: nothing to scroll yet.
    max = 0
    rerender({ viewKey: 'page' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    expect(el.scrollTop).toBe(0)

    max = 1000
    act(() => {
      vi.advanceTimersByTime(32)
    })
    expect(el.scrollTop).toBe(600)
    el.remove()
  })

  it('stops restoring once the user scrolls by hand', () => {
    let max = 1000
    const el = createClampingContainer(() => max)
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    act(() => {
      el.scrollTop = 600
      el.dispatchEvent(new Event('scroll'))
    })
    rerender({ viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    max = 0
    rerender({ viewKey: 'page' })
    act(() => {
      vi.advanceTimersByTime(16)
      el.dispatchEvent(new Event('wheel'))
    })

    max = 1000
    act(() => {
      vi.advanceTimersByTime(32)
    })
    expect(el.scrollTop).toBe(0)
    el.remove()
  })

  it.each([
    { left: 0, to: 'a new view', by: 'before its first frame' },
    { left: 600, to: 'a view left scrolled elsewhere', by: 'once its content arrives' },
  ])('leaves $to where it scrolls itself $by', ({ left }) => {
    let max = 2000
    const el = createClampingContainer(() => max)
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    act(() => {
      el.scrollTop = left
      el.dispatchEvent(new Event('scroll'))
    })
    rerender({ viewKey: 'pages' })
    act(() => {
      vi.advanceTimersByTime(16)
    })

    max = 0
    rerender({ viewKey: 'page' })
    max = 2000
    el.scrollTop = 1500
    act(() => {
      vi.advanceTimersByTime(64)
    })
    expect(el.scrollTop).toBe(1500)
    el.remove()
  })

  it('opens at the top a view left scrolled down that lands on a block of its own', () => {
    let max = 2000
    const el = createClampingContainer(() => max)
    const { rerender } = renderHook(
      ({ viewKey, landing }) => useScrollRestore(el, viewKey, landing),
      { initialProps: { viewKey: 'page', landing: false } },
    )
    act(() => {
      el.scrollTop = 600
      el.dispatchEvent(new Event('scroll'))
    })
    rerender({ viewKey: 'search', landing: false })

    // The block is the first one: the view has nothing to scroll, before or after it has loaded.
    max = 0
    rerender({ viewKey: 'page', landing: true })
    max = 2000
    act(() => {
      vi.advanceTimersByTime(64)
    })
    rerender({ viewKey: 'page', landing: false })
    act(() => {
      vi.advanceTimersByTime(64)
    })
    expect(el.scrollTop).toBe(0)

    // The top is where it was left from now on.
    rerender({ viewKey: 'search', landing: false })
    rerender({ viewKey: 'page', landing: false })
    expect(el.scrollTop).toBe(0)
    el.remove()
  })

  /** A page left at 600 and opened again while it holds nothing, with a way to fill it. */
  function reopened() {
    let max = 1000
    const el = createClampingContainer(() => max)
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    el.scrollTop = 600
    el.dispatchEvent(new Event('scroll'))
    rerender({ viewKey: 'pages' })
    max = 0
    rerender({ viewKey: 'page' })
    return { el, load: () => (max = 1000) }
  }

  function frames(count: number) {
    for (let frame = 0; frame < count; frame++) vi.advanceTimersToNextFrame()
  }

  it.each([
    { waited: LOADING_FRAMES - 2, result: 'restores what loads just before', top: 600 },
    { waited: LOADING_FRAMES - 1, result: 'leaves what loads after', top: 0 },
  ])('waits LOADING_FRAMES: $result', ({ waited, top }) => {
    const { el, load } = reopened()
    frames(waited)
    load()
    frames(3)
    expect(el.scrollTop).toBe(top)
    el.remove()
  })

  it.each([
    { how: 'an arrow or a tab', stepped: false, top: 0 },
    { how: 'Back', stepped: true, top: 200 },
  ])('opens a week of the journal reached by $how at $top', ({ stepped, top }) => {
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(container, viewKey), {
      initialProps: { viewKey: 'journal:weekly:2026-03-02' },
    })
    act(() => {
      container.scrollTop = 200
      container.dispatchEvent(new Event('scroll'))
    })
    rerender({ viewKey: 'journal:daily:2026-03-04' })
    history.stepped = stepped
    rerender({ viewKey: 'journal:weekly:2026-03-02' })
    history.stepped = false
    expect(container.scrollTop).toBe(top)
  })

  it('leaves the view where it scrolls itself above the place it was left at', () => {
    const { el, load } = reopened()
    load()
    el.scrollTop = 300
    frames(3)
    expect(el.scrollTop).toBe(300)
    el.remove()
  })

  it('holds the place until a press, as on the scrollbar, and then leaves it to the reader', () => {
    const { el, load } = reopened()
    load()
    frames(3)
    expect(el.scrollTop).toBe(600)
    window.dispatchEvent(new Event('pointerdown'))
    el.scrollTop = 200
    frames(3)
    expect(el.scrollTop).toBe(200)
    el.remove()
  })

  it('leaves a view that scrolled up by itself there, unless its content got shorter', () => {
    const { el, load } = reopened()
    let height = 1100
    Object.defineProperty(el, 'clientHeight', { get: () => 100 })
    Object.defineProperty(el, 'scrollHeight', { get: () => height })
    load()
    frames(3)
    height = 300
    el.scrollTop = 200
    frames(1)
    expect(el.scrollTop).toBe(600)
    height = 1100
    frames(1)
    el.scrollTop = 200
    frames(3)
    expect(el.scrollTop).toBe(200)
    el.remove()
  })

  it('holds on through a loading state that shrinks and is filled within a frame', () => {
    let height = 380
    const el = createClampingContainer(() => height - 100)
    Object.defineProperty(el, 'clientHeight', { get: () => 100 })
    Object.defineProperty(el, 'scrollHeight', { get: () => height })
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    height = 1100
    el.scrollTop = 300
    el.dispatchEvent(new Event('scroll'))
    rerender({ viewKey: 'pages' })
    height = 380
    rerender({ viewKey: 'page' })
    expect(el.scrollTop).toBe(280)

    el.scrollTop = 276
    height = 1100
    frames(1)
    expect(el.scrollTop).toBe(300)
    el.remove()
  })

  it('comes back to the block that was at the top, wherever it now is, with no scroll anchoring meanwhile', () => {
    const el = createClampingContainer(() => 5000)
    el.innerHTML = '<li data-block-id="A"></li>'
    const row = el.firstElementChild as HTMLElement
    let blockAt = 620
    row.getBoundingClientRect = () => new DOMRect(0, blockAt - el.scrollTop, 300, 40)
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(el, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    el.scrollTop = 600
    el.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(100)
    rerender({ viewKey: 'pages' })

    row.remove()
    rerender({ viewKey: 'page' })
    expect(el.scrollTop).toBe(600)
    expect(el.style.getPropertyValue('overflow-anchor')).toBe('none')
    el.append(row)
    blockAt = 900
    frames(1)
    expect(el.scrollTop).toBe(880)
    frames(LOADING_FRAMES)
    expect(el.style.getPropertyValue('overflow-anchor')).toBe('')

    // What it was held at is where it is left.
    rerender({ viewKey: 'pages' })
    rerender({ viewKey: 'page' })
    expect(el.scrollTop).toBe(880)
    el.remove()
  })
})

describe('the place the app was hidden at', () => {
  const hide = () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.restoreAllMocks()
  }

  it('opens its view there at the next start, once, and no other view', () => {
    localStorage.removeItem('agaric:lastPlace')
    const before = createScrollContainer()
    const first = renderHook(() => useScrollRestore(before, 'page'))
    before.scrollTop = 420
    hide()
    first.unmount()

    const again = createScrollContainer()
    const { rerender } = renderHook(({ viewKey }) => useScrollRestore(again, viewKey), {
      initialProps: { viewKey: 'page' },
    })
    expect(again.scrollTop).toBe(420)
    rerender({ viewKey: 'pages' })
    expect(again.scrollTop).toBe(0)

    const other = createScrollContainer()
    const elsewhere = renderHook(({ viewKey }) => useScrollRestore(other, viewKey), {
      initialProps: { viewKey: 'search' },
    })
    expect(other.scrollTop).toBe(0)
    elsewhere.rerender({ viewKey: 'page' })
    expect(other.scrollTop).toBe(0)
    other.remove()
  })

  it.each([
    ['a place that is none', { viewKey: 'page', place: { blockId: 7, top: 1 }, top: 420 }],
    ['a day that is none', { viewKey: 'page', place: { blockId: 'B', top: 1, day: 3 }, top: 420 }],
  ])('is not taken from a stored value with %s', (_, stored) => {
    localStorage.setItem('agaric:lastPlace', JSON.stringify(stored))
    const container = createScrollContainer()
    renderHook(() => useScrollRestore(container, 'page'))
    expect(container.scrollTop).toBe(0)
  })

  it('is still the old one when the app is hidden before the view has drawn that far', () => {
    localStorage.setItem(
      'agaric:lastPlace',
      JSON.stringify({ viewKey: 'page', place: null, top: 420 }),
    )
    const loading = createClampingContainer(() => 100)
    const { unmount } = renderHook(() => useScrollRestore(loading, 'page'))
    expect(loading.scrollTop).toBeLessThan(420)
    hide()
    unmount()

    const again = createScrollContainer()
    renderHook(() => useScrollRestore(again, 'page'))
    expect(again.scrollTop).toBe(420)
  })
})

describe('journalPlaceKey', () => {
  it('is one for a whole week, another for the week after, and one for the Agenda', () => {
    const key = (day: number) => journalPlaceKey('weekly', new Date(2026, 2, day))
    expect(key(3)).toBe(key(5))
    expect(key(3)).not.toBe(key(12))
    expect(key(3)).not.toBe(journalPlaceKey('daily', new Date(2026, 2, 3)))
    expect(journalPlaceKey('agenda', new Date(2026, 2, 3))).toBe('agenda')
  })
})
