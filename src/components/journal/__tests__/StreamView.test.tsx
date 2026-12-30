/**
 * Tests StreamView — the continuous infinite-scroll journal stream.
 *
 * Validates:
 * 1. Renders today first (top-anchored) plus older days in descending order.
 * 2. Today gets headingLevel="h2", older days "h3"; all are mode="stream",
 *    compact, and lazyMount (virtualized — DaySection mounts BlockTree only
 *    once a day enters the viewport).
 * 3. Sentinel intersection calls `loadOlder()` (scroll loads older days).
 * 4. Empty days (pageId === null) still render a DaySection (with its empty
 *    state) and never mount a BlockTree.
 * 5. Loading skeleton on first load; "reached start" footer at the horizon.
 * 6. No a11y violations.
 * 7. Mount window: StreamView wires a `useDayMountWindow` LRU into
 *    every `DaySection` — scrolling past `STREAM_MOUNT_WINDOW` days keeps
 *    the mounted set bounded (oldest evicted first), a previously-evicted
 *    day remounts when scrolled back to, and a day with focus inside it is
 *    protected from eviction.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { STREAM_MOUNT_WINDOW } from '@/hooks/useDayMountWindow'
import type { DayEntry } from '@/lib/date-utils'
import { formatDate } from '@/lib/date-utils'

// ── Mock the data hook so dates/loading/horizon are deterministic ────
const mockStream = vi.hoisted(() => ({
  dates: [] as Date[],
  pageMap: new Map<string, string>(),
  loading: false,
  loadingOlder: false,
  reachedEnd: false,
  loadOlder: vi.fn(),
  failed: false,
  retry: vi.fn(),
}))

vi.mock('@/hooks/useStreamDates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useStreamDates')>()
  return { ...actual, useStreamDates: () => mockStream }
})

// ── Mock block creation (no IPC) ──────────────────────────────────────
const mockHandleAddBlock = vi.hoisted(() => vi.fn())
// `createdPages` is a `useState` map in the real hook, so its identity is
// stable across renders; the mock must be too, or every StreamView render
// would re-mint `entries` and mask the memo bail-outs asserted below.
const mockCreatedPages = vi.hoisted(() => new Map<string, string>())
vi.mock('@/hooks/useJournalBlockCreation', () => ({
  useJournalBlockCreation: () => ({
    createdPages: mockCreatedPages,
    handleAddBlock: mockHandleAddBlock,
  }),
}))

// ── Mock DaySection to a thin probe carrying its props ────────────────
// Also surfaces the mount-window props StreamView wires in: an
// "enter-{dateStr}" button simulates that day's own IntersectionObserver
// firing (real `DaySection` reports every entry via `onVisible`), and
// `data-mounted` reflects the `mounted` prop so tests can assert the bound
// without re-implementing DaySection's real observer plumbing (that's
// covered by DaySection.test.tsx's own suite). The `id` mirrors real
// DaySection's `journal-${dateStr}` section id — StreamView's focus-eviction
// guard looks elements up by that id.
//
// The probe is `memo`'d exactly like production `DaySection` so the
// render-count assertions below measure the real shallow-compare behaviour:
// a prop object whose identity churns on every mount-set change
// defeats the bail-out for every day at once.
const renderCounts = vi.hoisted(() => new Map<string, number>())
vi.mock('@/components/journal/DaySection', async () => {
  const { memo } = await import('react')
  return {
    DaySection: memo((props: Record<string, unknown>) => {
      const entry = props['entry'] as DayEntry
      const onVisible = props['onVisible'] as ((key: string) => void) | undefined
      const mounted = onVisible ? props['mounted'] === true : true
      renderCounts.set(entry.dateStr, (renderCounts.get(entry.dateStr) ?? 0) + 1)
      return (
        <section
          id={`journal-${entry.dateStr}`}
          data-testid={`day-section-${entry.dateStr}`}
          data-heading-level={props['headingLevel'] as string}
          data-compact={String(!!props['compact'])}
          data-day-header={String(!!props['dayHeader'])}
          data-mode={props['mode'] as string}
          data-lazy-mount={String(!!props['lazyMount'])}
          data-has-page={String(entry.pageId != null)}
          data-mounted={String(mounted)}
        >
          {entry.displayDate}
          {onVisible && (
            <button
              type="button"
              data-testid={`enter-${entry.dateStr}`}
              onClick={() => onVisible(entry.dateStr)}
            >
              enter
            </button>
          )}
          {mounted && (
            <input
              data-testid={`focusable-${entry.dateStr}`}
              aria-label={`edit ${entry.dateStr}`}
            />
          )}
        </section>
      )
    }),
  }
})

vi.mock('@/components/rendering/LoadingSkeleton', () => ({
  LoadingSkeleton: () => <div data-testid="loading-skeleton" />,
}))

// ── Controllable IntersectionObserver capturing the callback ──────────
let lastObserverCallback: IntersectionObserverCallback | null = null
let observedEl: Element | null = null

class TestIntersectionObserver {
  constructor(cb: IntersectionObserverCallback) {
    lastObserverCallback = cb
  }
  observe(el: Element): void {
    observedEl = el
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

/** Simulate the sentinel entering the viewport. */
function fireIntersection(isIntersecting: boolean): void {
  lastObserverCallback?.(
    [{ isIntersecting, target: observedEl } as unknown as IntersectionObserverEntry],
    {} as IntersectionObserver,
  )
}

import { StreamView } from '@/components/journal/StreamView'

const TODAY = new Date(2026, 5, 20) // Sat, Jun 20, 2026
function d(year: number, month1: number, day: number): Date {
  return new Date(year, month1 - 1, day)
}
function entryDates(): Date[] {
  return [d(2026, 6, 20), d(2026, 6, 19), d(2026, 6, 18)]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(TODAY)
  lastObserverCallback = null
  observedEl = null
  globalThis.IntersectionObserver =
    TestIntersectionObserver as unknown as typeof globalThis.IntersectionObserver
  mockStream.dates = entryDates()
  mockStream.pageMap = new Map([
    ['2026-06-20', 'page-today'],
    ['2026-06-19', 'page-yesterday'],
    // 2026-06-18 intentionally absent → empty day
  ])
  mockStream.loading = false
  mockStream.loadingOlder = false
  mockStream.reachedEnd = false
  mockStream.failed = false
  renderCounts.clear()
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('StreamView', () => {
  it('renders today first (top-anchored) then older days descending', () => {
    render(<StreamView onPageCreated={vi.fn()} />)
    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections.map((s) => s.getAttribute('data-testid'))).toEqual([
      'day-section-2026-06-20',
      'day-section-2026-06-19',
      'day-section-2026-06-18',
    ])
  })

  it('marks today h2 and older days h3, all stream/compact/lazyMount', () => {
    render(<StreamView onPageCreated={vi.fn()} />)
    const today = screen.getByTestId('day-section-2026-06-20')
    expect(today).toHaveAttribute('data-heading-level', 'h2')
    const older = screen.getByTestId('day-section-2026-06-19')
    expect(older).toHaveAttribute('data-heading-level', 'h3')
    for (const s of screen.getAllByTestId(/^day-section-/)) {
      expect(s).toHaveAttribute('data-mode', 'stream')
      expect(s).toHaveAttribute('data-compact', 'true')
      // Virtualization: BlockTree mounts lazily on viewport entry.
      expect(s).toHaveAttribute('data-lazy-mount', 'true')
    }
  })

  it('renders an empty day (no page) as a DaySection without a page', () => {
    render(<StreamView onPageCreated={vi.fn()} />)
    const emptyDay = screen.getByTestId('day-section-2026-06-18')
    expect(emptyDay).toHaveAttribute('data-has-page', 'false')
    expect(screen.getByTestId('day-section-2026-06-20')).toHaveAttribute('data-has-page', 'true')
  })

  it('separates days by spacing, not by divider rules', () => {
    const { container } = render(<StreamView onPageCreated={vi.fn()} />)

    expect(container.querySelectorAll('.border-t')).toHaveLength(0)
    expect(screen.getByTestId('journal-stream')).toHaveClass('space-y-6')
  })

  it('calls loadOlder when the sentinel intersects (scroll loads older days)', () => {
    render(<StreamView onPageCreated={vi.fn()} />)
    expect(mockStream.loadOlder).not.toHaveBeenCalled()
    fireIntersection(true)
    expect(mockStream.loadOlder).toHaveBeenCalledTimes(1)
  })

  it('does not call loadOlder when the sentinel is not intersecting', () => {
    render(<StreamView onPageCreated={vi.fn()} />)
    fireIntersection(false)
    expect(mockStream.loadOlder).not.toHaveBeenCalled()
  })

  // The sentinel observer outlives every page-map change, so its callback
  // must read the LATEST committed `loadOlder`; and while a batch is in
  // flight it must skip, or a scroll that keeps the sentinel in view stacks
  // duplicate batch loads.
  it('dispatches to the latest loadOlder and honours a later loadingOlder flip', () => {
    const originalLoadOlder = mockStream.loadOlder
    const loadOlderAtMount = vi.fn()
    const loadOlderAfterRerender = vi.fn()
    try {
      mockStream.loadOlder = loadOlderAtMount
      const { rerender } = render(<StreamView onPageCreated={vi.fn()} />)
      const observerAtMount = lastObserverCallback
      expect(observerAtMount).not.toBeNull()

      // (a) `useStreamDates` hands StreamView a fresh `loadOlder` (it re-mints
      // on every window/page-map change). The already-registered observer must
      // call the NEW one.
      mockStream.loadOlder = loadOlderAfterRerender
      rerender(<StreamView onPageCreated={vi.fn()} />)
      // No re-subscribe: same observer instance is still the live one.
      expect(lastObserverCallback).toBe(observerAtMount)

      fireIntersection(true)
      expect(loadOlderAtMount).not.toHaveBeenCalled()
      expect(loadOlderAfterRerender).toHaveBeenCalledTimes(1)

      // (b) that load is now in flight — `loadingOlder` flips false → true.
      // The same observer must see the new value and skip, or a scroll that
      // keeps the sentinel in view stacks duplicate batch loads.
      mockStream.loadingOlder = true
      rerender(<StreamView onPageCreated={vi.fn()} />)

      fireIntersection(true)
      expect(loadOlderAfterRerender).toHaveBeenCalledTimes(1)
      expect(loadOlderAtMount).not.toHaveBeenCalled()
    } finally {
      mockStream.loadOlder = originalLoadOlder
    }
  })

  // Real IntersectionObservers report on `observe()`: a fresh one after a
  // batch lands is what notices a sentinel the batch left in view.
  it('re-arms the sentinel after a batch lands, so a batch that adds no rows loads the next', () => {
    mockStream.loadingOlder = true
    const { rerender } = render(<StreamView onPageCreated={vi.fn()} />)
    const observerInFlight = lastObserverCallback

    mockStream.loadingOlder = false
    rerender(<StreamView onPageCreated={vi.fn()} />)
    expect(lastObserverCallback).not.toBe(observerInFlight)

    fireIntersection(true)
    expect(mockStream.loadOlder).toHaveBeenCalledTimes(1)
  })

  // A fetch that settles in the tick it started never renders `loadingOlder`
  // true, so the window's growth re-arms the sentinel too.
  it('re-arms the sentinel when the window grows', () => {
    const { rerender } = render(<StreamView onPageCreated={vi.fn()} />)
    const observerBefore = lastObserverCallback

    mockStream.dates = [...entryDates(), d(2026, 6, 17)]
    rerender(<StreamView onPageCreated={vi.fn()} />)
    expect(lastObserverCallback).not.toBe(observerBefore)

    fireIntersection(true)
    expect(mockStream.loadOlder).toHaveBeenCalledTimes(1)
  })

  it('hides the days with no page but keeps today when hide-empty-days is on', () => {
    localStorage.setItem('journal-stream-hide-empty-days', 'true')
    mockStream.pageMap = new Map([['2026-06-19', 'page-yesterday']])
    render(<StreamView onPageCreated={vi.fn()} />)
    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections.map((s) => s.getAttribute('data-testid'))).toEqual([
      'day-section-2026-06-20',
      'day-section-2026-06-19',
    ])
  })

  it('gives every day the title header when day headers are on', () => {
    const { unmount } = render(<StreamView onPageCreated={vi.fn()} />)
    for (const s of screen.getAllByTestId(/^day-section-/)) {
      expect(s).toHaveAttribute('data-day-header', 'false')
    }
    unmount()

    localStorage.setItem('journal-stream-day-headers', 'true')
    render(<StreamView onPageCreated={vi.fn()} />)
    const sections = screen.getAllByTestId(/^day-section-/)
    expect(sections).toHaveLength(3)
    for (const s of sections) {
      expect(s).toHaveAttribute('data-day-header', 'true')
    }
  })

  it('shows a loading skeleton (no day sections) on first load', () => {
    mockStream.loading = true
    mockStream.dates = []
    render(<StreamView onPageCreated={vi.fn()} />)
    expect(screen.getByTestId('stream-loading')).toBeInTheDocument()
    expect(screen.queryByTestId(/^day-section-/)).not.toBeInTheDocument()
  })

  it('shows the reached-start footer and no sentinel at the horizon', () => {
    mockStream.reachedEnd = true
    render(<StreamView onPageCreated={vi.fn()} />)
    expect(screen.getByTestId('stream-end')).toBeInTheDocument()
    expect(screen.queryByTestId('stream-sentinel')).not.toBeInTheDocument()
  })

  it('after a failed read, asks in place of the older days, and loads none by itself', () => {
    mockStream.failed = true
    mockStream.reachedEnd = true
    render(<StreamView onPageCreated={vi.fn()} />)
    expect(screen.getByTestId('day-section-2026-06-18')).toBeInTheDocument()
    expect(screen.queryByTestId('stream-sentinel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('stream-end')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mockStream.retry).toHaveBeenCalledOnce()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<StreamView onPageCreated={vi.fn()} />)
    expect(await axe(container)).toHaveNoViolations()
  })

  // ── Mount window ─────────────────────────────────────────────
  describe('mount window bound', () => {
    /** `n` consecutive days, most-recent (today) first — mirrors useStreamDates' order. */
    function nDaysBack(n: number): Date[] {
      return Array.from({ length: n }, (_, i) => d(2026, 6, 20 - i))
    }

    function setupDays(n: number): Date[] {
      const dates = nDaysBack(n)
      mockStream.dates = dates
      mockStream.pageMap = new Map(dates.map((dt) => [formatDate(dt), `page-${formatDate(dt)}`]))
      return dates
    }

    /** Simulate every listed day's own IntersectionObserver firing, in order. */
    function enterAll(dates: Date[]): void {
      for (const dt of dates) {
        act(() => {
          fireEvent.click(screen.getByTestId(`enter-${formatDate(dt)}`))
        })
      }
    }

    function isMountedDay(dt: Date): boolean {
      return (
        screen.getByTestId(`day-section-${formatDate(dt)}`).getAttribute('data-mounted') === 'true'
      )
    }

    // StreamView used to hand each DaySection the whole
    // `DayMountWindow` object, whose identity is re-minted on every
    // mount-set mutation, so `memo(DaySectionInner)` could never bail and a
    // single day entering the viewport re-rendered every rendered day.
    it('re-renders only the day whose mounted flag changed', () => {
      const dates = setupDays(20)
      render(<StreamView onPageCreated={vi.fn()} />)

      const before = new Map(renderCounts)
      const [entered, ...untouched] = dates
      expect(entered).toBeDefined()
      if (!entered) return
      act(() => {
        fireEvent.click(screen.getByTestId(`enter-${formatDate(entered)}`))
      })

      expect(renderCounts.get(formatDate(entered))).toBe((before.get(formatDate(entered)) ?? 0) + 1)
      for (const dt of untouched) {
        expect(renderCounts.get(formatDate(dt))).toBe(before.get(formatDate(dt)))
      }
    })

    it('passes a mount-window controller to every DaySection', () => {
      setupDays(3)
      render(<StreamView onPageCreated={vi.fn()} />)
      for (const dt of mockStream.dates) {
        expect(screen.getByTestId(`enter-${formatDate(dt)}`)).toBeInTheDocument()
      }
    })

    it('bounds the mounted day count at STREAM_MOUNT_WINDOW after scrolling past many more days', () => {
      const dates = setupDays(STREAM_MOUNT_WINDOW + 5)
      render(<StreamView onPageCreated={vi.fn()} />)

      enterAll(dates)

      const mountedCount = dates.filter(isMountedDay).length
      expect(mountedCount).toBe(STREAM_MOUNT_WINDOW)
    })

    it('evicts the oldest-visited days first, keeping the most-recently-visited window mounted', () => {
      const dates = setupDays(STREAM_MOUNT_WINDOW + 5)
      render(<StreamView onPageCreated={vi.fn()} />)

      enterAll(dates)

      const expectedMounted = new Set(dates.slice(-STREAM_MOUNT_WINDOW).map((dt) => formatDate(dt)))
      for (const dt of dates) {
        expect(isMountedDay(dt)).toBe(expectedMounted.has(formatDate(dt)))
      }
    })

    it('re-mounts a previously-evicted day when scrolled back to', () => {
      const dates = setupDays(STREAM_MOUNT_WINDOW + 2)
      render(<StreamView onPageCreated={vi.fn()} />)

      enterAll(dates)
      const firstDay = dates[0]
      expect(firstDay).toBeDefined()
      if (!firstDay) return
      expect(isMountedDay(firstDay)).toBe(false) // evicted — it was visited first

      // Scroll back up to the first day.
      act(() => {
        fireEvent.click(screen.getByTestId(`enter-${formatDate(firstDay)}`))
      })

      expect(isMountedDay(firstDay)).toBe(true)
    })

    it('protects a day with focus inside it from eviction', () => {
      const dates = setupDays(STREAM_MOUNT_WINDOW + 2)
      render(<StreamView onPageCreated={vi.fn()} />)

      const firstDay = dates[0]
      expect(firstDay).toBeDefined()
      if (!firstDay) return
      const firstDateStr = formatDate(firstDay)

      // Enter the first day, then focus an element inside it.
      act(() => {
        fireEvent.click(screen.getByTestId(`enter-${firstDateStr}`))
      })
      const focusable = screen.getByTestId(`focusable-${firstDateStr}`)
      focusable.focus()
      expect(document.activeElement).toBe(focusable)

      // Scroll through the rest — normally enough to evict the first day.
      enterAll(dates.slice(1))

      // Still mounted: the focus guard protected it.
      expect(screen.getByTestId(`day-section-${firstDateStr}`)).toHaveAttribute(
        'data-mounted',
        'true',
      )
    })

    it('keeps the day a block is being dragged from', () => {
      const dates = setupDays(STREAM_MOUNT_WINDOW + 2)
      render(<StreamView onPageCreated={vi.fn()} />)
      const first = dates[0] as Date
      enterAll([first])
      screen.getByTestId(`focusable-${formatDate(first)}`).classList.add('block-held')
      enterAll(dates.slice(1))
      expect(isMountedDay(first)).toBe(true)
    })
  })
})
