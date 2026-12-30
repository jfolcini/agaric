/**
 * Tests for useCalendarPageDates hook.
 *
 * Validates:
 * Loads pageMap from list_journal_pages_in_range on mount (follow-up)
 *  - highlightedDays derived from page-content YYYY-MM-DD strings
 *  - addPage merges a new entry without re-fetching
 *  - Multiple concurrent subscribers share ONE in-flight fetch (the
 * Perf bug fixes)
 *  - Toasts on error
 *  - Range parameters threaded through to the IPC call
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makePage } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  __resetCalendarPageDatesForTests,
  invalidateCalendarPageDates,
  PAGE_DATES_TTL_MS,
  samePageMap,
  useCalendarPageDates,
} from '@/hooks/useCalendarPageDates'
import type { BlockRow } from '@/lib/bindings'
import {
  fetchPageMap,
  journalPageMap,
  mergedDayPage,
  sameDay,
} from '@/lib/calendar-page-dates-cache'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

/**
 * What the next `list_journal_pages_in_range` answers with. Reassigned per
 * test rather than re-stubbed, so the command-keyed seam stays installed and
 * a test that needs per-call behaviour (a deferred resolve, a first-call
 * failure) owns that state explicitly instead of through a positional queue.
 */
let journalPagesResponse: () => BlockRow[] | Promise<BlockRow[]> = () => []

/** Count of `list_journal_pages_in_range` IPC round trips so far. */
function fetchCallCount(): number {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_journal_pages_in_range').length
}

const RANGE = { startDate: '2025-06-01', endDate: '2025-06-30' }

const SPACE_ID = 'SPACE_TEST'

beforeEach(() => {
  vi.clearAllMocks()
  __resetCalendarPageDatesForTests()
  // b1 — `list_journal_pages_in_range` is required-active: the hook only
  // fetches when a space is active. Seed one so the mount-fetch path runs.
  useSpaceStore.setState({
    currentSpaceId: SPACE_ID,
    availableSpaces: [{ id: SPACE_ID, name: 'Test', accent_color: null }],
    isReady: true,
  })
  // Follow-up: the underlying fetch is `list_journal_pages_in_range`,
  // which returns a flat `BlockRow[]` (not a paginated envelope).
  journalPagesResponse = () => []
  mockedInvoke.mockImplementation(
    mockInvokeCommands({ list_journal_pages_in_range: () => journalPagesResponse() }),
  )
})

afterEach(() => {
  __resetCalendarPageDatesForTests()
})

describe('useCalendarPageDates', () => {
  it('starts with empty pageMap and loading=true, then resolves', async () => {
    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    expect(result.current.pageMap.size).toBe(0)
    expect(result.current.loading).toBe(true)
    expect(result.current.fetchedThisMount).toBe(false)

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    // The map came from this mount's own round trip.
    expect(result.current.fetchedThisMount).toBe(true)
  })

  describe('boot prefetch seed (#5438)', () => {
    it('seeds synchronously from a settled prefetch and counts it as this mount’s fetch', async () => {
      journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]
      await fetchPageMap(SPACE_ID, RANGE.startDate, RANGE.endDate)

      const { result } = renderHook(() => useCalendarPageDates(RANGE))

      // No loading frame: the map is there on the first render.
      expect(result.current.loading).toBe(false)
      expect(result.current.pageMap.get('2025-06-15')).toBe('P1')
      expect(result.current.fetchedThisMount).toBe(true)
      // The effect's cache hit settles without a second round trip or a
      // change of mind.
      await act(async () => {})
      expect(result.current.fetchedThisMount).toBe(true)
      expect(result.current.loading).toBe(false)
      expect(fetchCallCount()).toBe(1)
    })

    it('a later mount served from the cache is not this mount’s fetch', async () => {
      const first = renderHook(() => useCalendarPageDates(RANGE))
      await waitFor(() => {
        expect(first.result.current.loading).toBe(false)
      })
      expect(first.result.current.fetchedThisMount).toBe(true)
      first.unmount()

      const second = renderHook(() => useCalendarPageDates(RANGE))
      expect(second.result.current.loading).toBe(false)
      expect(second.result.current.fetchedThisMount).toBe(false)
      await act(async () => {})
      expect(second.result.current.fetchedThisMount).toBe(false)
      expect(fetchCallCount()).toBe(1)

      // An invalidation re-fetches in place, and that round trip is this mount's.
      act(() => {
        invalidateCalendarPageDates()
      })
      await waitFor(() => {
        expect(second.result.current.fetchedThisMount).toBe(true)
      })
      expect(fetchCallCount()).toBe(2)
    })
  })

  // `JournalPage` stays mounted across a space switch, and the
  // hook only blanks `loading` / `pageMap` in its effect, one render later.
  // The flag is read in that same render by `useJournalAutoCreate`, which
  // would otherwise take the old space's map as the new space's answer and
  // create a second page for today.
  describe('fetchedThisMount is tied to the space and range it was fetched for', () => {
    interface Seen {
      spaceId: string | null
      range: string
      fetched: boolean
      loading: boolean
      map: Map<string, string>
    }

    /** One entry per render, so the switch render itself can be inspected. */
    function renderObserved(initialRange = RANGE) {
      const seen: Seen[] = []
      const rendered = renderHook(
        (range: { startDate: string; endDate: string }) => {
          const spaceId = useSpaceStore((s) => s.currentSpaceId)
          const dates = useCalendarPageDates(range)
          seen.push({
            spaceId,
            range: range.startDate,
            fetched: dates.fetchedThisMount,
            loading: dates.loading,
            map: dates.pageMap,
          })
          return dates
        },
        { initialProps: initialRange },
      )
      return { ...rendered, seen }
    }

    it('a space switch reads as not fetched in the very render it happens', async () => {
      journalPagesResponse = () => [makePage({ id: 'P_A', content: '2025-06-15' })]
      const { result, seen } = renderObserved()
      await waitFor(() => {
        expect(result.current.fetchedThisMount).toBe(true)
      })
      const mapA = result.current.pageMap
      journalPagesResponse = () => [makePage({ id: 'P_B', content: '2025-06-16' })]

      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
      })

      // The switch render still carries space A's map with `loading` false;
      // the flag is the only thing that says it is not B's.
      const switchRender = seen.find((r) => r.spaceId === 'SPACE_B')
      expect(switchRender).toMatchObject({ fetched: false, loading: false, map: mapA })
      // Every render under B before B's own fetch lands reads as not fresh.
      for (const underB of seen.filter((r) => r.spaceId === 'SPACE_B' && r.map === mapA)) {
        expect(underB.fetched).toBe(false)
      }

      await waitFor(() => {
        expect(result.current.pageMap.get('2025-06-16')).toBe('P_B')
      })
      expect(result.current.fetchedThisMount).toBe(true)
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_journal_pages_in_range',
        expect.objectContaining({ scope: { kind: 'active', space_id: 'SPACE_B' } }),
      )
    })

    it('a range change reads as not fetched in the very render it happens', async () => {
      journalPagesResponse = () => [makePage({ id: 'P_JUNE', content: '2025-06-15' })]
      const { result, rerender, seen } = renderObserved()
      await waitFor(() => {
        expect(result.current.fetchedThisMount).toBe(true)
      })
      const juneMap = result.current.pageMap
      journalPagesResponse = () => [makePage({ id: 'P_JULY', content: '2025-07-04' })]

      rerender({ startDate: '2025-07-01', endDate: '2025-07-31' })

      const switchRender = seen.find((r) => r.range === '2025-07-01')
      expect(switchRender).toMatchObject({ fetched: false, loading: false, map: juneMap })
      for (const underJuly of seen.filter((r) => r.range === '2025-07-01' && r.map === juneMap)) {
        expect(underJuly.fetched).toBe(false)
      }

      await waitFor(() => {
        expect(result.current.pageMap.get('2025-07-04')).toBe('P_JULY')
      })
      expect(result.current.fetchedThisMount).toBe(true)
      expect(fetchCallCount()).toBe(2)
    })

    it('a switch back to a range this mount already fetched is served from the cache, so it is not fresh', async () => {
      const { result, rerender } = renderObserved()
      await waitFor(() => {
        expect(result.current.fetchedThisMount).toBe(true)
      })
      rerender({ startDate: '2025-07-01', endDate: '2025-07-31' })
      await waitFor(() => {
        expect(result.current.fetchedThisMount).toBe(true)
      })

      rerender(RANGE)
      await waitFor(() => {
        expect(result.current.loading).toBe(false)
      })
      // June's entry was claimed by this mount's first read; the cache hit
      // is not a round trip, so a caller that creates on absence must probe.
      expect(result.current.fetchedThisMount).toBe(false)
      expect(fetchCallCount()).toBe(2)
    })

    it('a range change into a prefetched range shows its map at once, never the loading state', async () => {
      const { result, rerender, seen } = renderObserved()
      await waitFor(() => {
        expect(result.current.loading).toBe(false)
      })
      journalPagesResponse = () => [makePage({ id: 'P_JULY', content: '2025-07-04' })]
      await fetchPageMap(SPACE_ID, '2025-07-01', '2025-07-31')

      rerender({ startDate: '2025-07-01', endDate: '2025-07-31' })

      expect(seen.filter((r) => r.range === '2025-07-01' && r.loading)).toEqual([])
      expect(result.current.pageMap.get('2025-07-04')).toBe('P_JULY')
      // Nobody had read the prefetch yet, so it counts as this mount's round trip.
      await waitFor(() => {
        expect(result.current.fetchedThisMount).toBe(true)
      })
      expect(fetchCallCount()).toBe(2)
    })
  })

  it('populates pageMap with pages returned by list_journal_pages_in_range', async () => {
    journalPagesResponse = () => [
      makePage({ id: 'P1', content: '2025-06-15' }),
      makePage({ id: 'P2', content: '2025-06-16' }),
    ]

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.pageMap.get('2025-06-15')).toBe('P1')
    expect(result.current.pageMap.get('2025-06-16')).toBe('P2')
    expect(result.current.pageMap.size).toBe(2)
  })

  // Two devices made the day while apart, and the sync's merge has yet to join them.
  it.each([
    ['last', ['P_SHOWN', 'P_OTHER']],
    ['first', ['P_OTHER', 'P_SHOWN']],
  ])('keeps the page shown for a day while another is listed %s', async (_, ids) => {
    const { result } = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    act(() => result.current.addPage('2025-06-15', 'P_SHOWN'))

    journalPagesResponse = () => [
      ...ids.map((id) => makePage({ id, content: '2025-06-15' })),
      makePage({ id: 'P_NEXT', content: '2025-06-16' }),
    ]
    act(() => invalidateCalendarPageDates())
    await waitFor(() => {
      expect(result.current.pageMap.get('2025-06-16')).toBe('P_NEXT')
    })

    expect(result.current.pageMap.get('2025-06-15')).toBe('P_SHOWN')
  })

  it('passes startDate/endDate/scope to the IPC call', async () => {
    renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_journal_pages_in_range',
        expect.objectContaining({
          startDate: '2025-06-01',
          endDate: '2025-06-30',
          scope: { kind: 'active', space_id: SPACE_ID },
        }),
      )
    })
  })

  it('short-circuits to an empty pageMap with no active space, dispatching nothing (b1)', async () => {
    // b1 — `list_journal_pages_in_range` is required-active. With no active
    // space the hook must not dispatch (a Global scope is rejected by the
    // backend); the pageMap stays empty and loading resolves.
    useSpaceStore.setState({ currentSpaceId: null })

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.pageMap.size).toBe(0)
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_journal_pages_in_range', expect.anything())
  })

  it('exposes highlightedDays derived from pageMap keys', async () => {
    journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.highlightedDays).toHaveLength(1)
    const [day] = result.current.highlightedDays
    expect(day?.getFullYear()).toBe(2025)
    expect(day?.getMonth()).toBe(5) // 0-indexed June
    expect(day?.getDate()).toBe(15)
  })

  it('addPage merges a new entry into pageMap without re-fetching', async () => {
    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const callsBefore = mockedInvoke.mock.calls.length

    act(() => {
      result.current.addPage('2025-06-20', 'PNEW')
    })

    expect(result.current.pageMap.get('2025-06-20')).toBe('PNEW')
    // No additional invoke calls
    expect(mockedInvoke.mock.calls.length).toBe(callsBefore)
  })

  it('addPage from before a space switch leaves the new space’s days alone', async () => {
    const { result } = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const { addPage } = result.current

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => addPage('2025-06-20', 'PNEW'))

    expect(result.current.pageMap.has('2025-06-20')).toBe(false)
  })

  it('addPage is a no-op when the entry already matches', async () => {
    journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const before = result.current.pageMap

    act(() => {
      result.current.addPage('2025-06-15', 'P1')
    })

    // Same Map reference — no rerender churn for redundant updates
    expect(result.current.pageMap).toBe(before)
  })

  it('two concurrent subscribers with the same range share ONE in-flight fetch', async () => {
    // Render two separate hook instances simultaneously. With the inflight
    // dedupe in place, only one IPC call should fire when the range key
    // matches.
    const a = renderHook(() => useCalendarPageDates(RANGE))
    const b = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(a.result.current.loading).toBe(false)
      expect(b.result.current.loading).toBe(false)
    })

    const fetchCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_journal_pages_in_range',
    )
    expect(fetchCalls).toHaveLength(1)
  })

  it('different ranges trigger independent fetches', async () => {
    // Two subscribers asking for different months must each fire their
    // own IPC — the dedupe key includes the date range.
    const a = renderHook(() =>
      useCalendarPageDates({ startDate: '2025-06-01', endDate: '2025-06-30' }),
    )
    const b = renderHook(() =>
      useCalendarPageDates({ startDate: '2025-07-01', endDate: '2025-07-31' }),
    )

    await waitFor(() => {
      expect(a.result.current.loading).toBe(false)
      expect(b.result.current.loading).toBe(false)
    })

    const fetchCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_journal_pages_in_range',
    )
    expect(fetchCalls).toHaveLength(2)
  })

  it('issues a single un-paginated fetch', async () => {
    // Replaces the cursor-paginated `list_blocks` loop with a
    // single `list_journal_pages_in_range` call.
    journalPagesResponse = () => [
      makePage({ id: 'P1', content: '2025-06-01' }),
      makePage({ id: 'P2', content: '2025-06-02' }),
    ]

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const fetchCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_journal_pages_in_range',
    )
    expect(fetchCalls).toHaveLength(1)

    expect(result.current.pageMap.get('2025-06-01')).toBe('P1')
    expect(result.current.pageMap.get('2025-06-02')).toBe('P2')
    expect(result.current.pageMap.size).toBe(2)
  })

  it('shows toast on fetch failure', async () => {
    journalPagesResponse = () => Promise.reject(new Error('boom'))

    const { result } = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining('calendar'),
      expect.objectContaining({ id: 'journal-load-calendar-failed' }),
    )
  })

  it('with showsFailure, says that the days are not known until a retry reads them', async () => {
    journalPagesResponse = () => Promise.reject(new Error('boom'))
    const { result } = renderHook(() => useCalendarPageDates({ ...RANGE, showsFailure: true }))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()

    journalPagesResponse = () => []
    act(() => result.current.retry())
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.failed).toBe(false)

    // Days that are known stay when a later read of them fails.
    journalPagesResponse = () => Promise.reject(new Error('boom'))
    act(() => invalidateCalendarPageDates())
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledOnce())
    expect(result.current.failed).toBe(false)
  })

  // The dedupe used to be in-flight ONLY: the slot was dropped the
  // instant the fetch settled, so a SUCCESSIVE subscriber (the calendar
  // dropdown, which unmounts on close and remounts on reopen) paid a fresh
  // IPC round trip every time. The settled result is now retained per range.
  it('a successive subscriber after the fetch settles reuses the cached result (#3626)', async () => {
    const first = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })

    expect(fetchCallCount()).toBe(1)

    first.unmount()

    // Wait a microtask so the inflight cleanup has a chance to run.
    await Promise.resolve()

    const second = renderHook(() => useCalendarPageDates(RANGE))

    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    // The count, not merely the data: a fix that re-fetched but rendered the
    // same map would look identical to the user and silently regress.
    expect(fetchCallCount()).toBe(1)
  })

  it('the cached result still carries the fetched page map to the second subscriber (#3626)', async () => {
    journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]

    const first = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })
    first.unmount()

    const second = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    expect(second.result.current.pageMap.get('2025-06-15')).toBe('P1')
    expect(fetchCallCount()).toBe(1)
  })

  it('invalidateCalendarPageDates forces the next subscriber to re-fetch (#3626)', async () => {
    const first = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })
    first.unmount()

    act(() => {
      invalidateCalendarPageDates()
    })

    const second = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    expect(fetchCallCount()).toBe(2)
  })

  it('a fetch in flight when the cache is invalidated does not repopulate it (#3626)', async () => {
    // The epoch guard: a response issued BEFORE the invalidation describes a
    // pre-mutation world and must not be promoted into the cache when it
    // lands, or the invalidation is silently undone by the very request it
    // was racing.
    let release: (rows: BlockRow[]) => void = () => {}
    let deferred = true
    journalPagesResponse = () => {
      if (!deferred) return []
      deferred = false
      return new Promise<BlockRow[]>((resolve) => {
        release = resolve
      })
    }

    // Unmounted before the invalidation, so only the cache — not a mounted
    // re-fetch — decides whether the second subscriber fetches.
    const first = renderHook(() => useCalendarPageDates(RANGE))
    first.unmount()
    invalidateCalendarPageDates()
    await act(async () => {
      release([])
      await Promise.resolve()
    })

    const second = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    expect(fetchCallCount()).toBe(2)
  })

  it('a cached range expires after PAGE_DATES_TTL_MS (#3626)', async () => {
    const first = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })
    first.unmount()

    const now = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + PAGE_DATES_TTL_MS + 1)
    try {
      const second = renderHook(() => useCalendarPageDates(RANGE))
      await waitFor(() => {
        expect(second.result.current.loading).toBe(false)
      })
      expect(fetchCallCount()).toBe(2)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('a rejected fetch is not cached — the next subscriber retries (#3626)', async () => {
    let attempts = 0
    journalPagesResponse = () => {
      attempts += 1
      return attempts === 1 ? Promise.reject(new Error('boom')) : []
    }

    const first = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })
    first.unmount()

    const second = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    expect(fetchCallCount()).toBe(2)
  })

  it('addPage keeps the cache correct instead of invalidating it (#3626)', async () => {
    const first = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false)
    })

    act(() => {
      first.result.current.addPage('2025-06-20', 'PNEW')
    })
    first.unmount()

    const second = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(second.result.current.loading).toBe(false)
    })

    // Still one fetch — and the locally created page is there, so the cache
    // is fresh by MERGE rather than by being thrown away.
    expect(fetchCallCount()).toBe(1)
    expect(second.result.current.pageMap.get('2025-06-20')).toBe('PNEW')
  })

  it('addPage does not leak a date into a cached range that excludes it (#3626)', async () => {
    const june = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(june.result.current.loading).toBe(false)
    })

    act(() => {
      june.result.current.addPage('2025-07-04', 'PJULY')
    })
    june.unmount()

    const juneAgain = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(juneAgain.result.current.loading).toBe(false)
    })

    expect(juneAgain.result.current.pageMap.has('2025-07-04')).toBe(false)
  })

  // A synced peer or an MCP agent writes a day's entry while the journal is open.
  it('a mounted subscriber re-fetches in place on invalidateCalendarPageDates', async () => {
    journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]
    const loadingSeen: boolean[] = []
    const { result } = renderHook(() => {
      const dates = useCalendarPageDates(RANGE)
      loadingSeen.push(dates.loading)
      return dates
    })
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    loadingSeen.length = 0
    journalPagesResponse = () => [
      makePage({ id: 'P1', content: '2025-06-15' }),
      makePage({ id: 'P2', content: '2025-06-16' }),
    ]

    act(() => {
      invalidateCalendarPageDates()
    })

    await waitFor(() => {
      expect(result.current.pageMap.get('2025-06-16')).toBe('P2')
    })
    expect(result.current.pageMap.size).toBe(2)
    // Never back to the skeleton: that would unmount the journal's day editors.
    expect(loadingSeen).not.toContain(true)
    expect(fetchCallCount()).toBe(2)
  })

  it('a re-fetch that finds the same pages keeps the same pageMap', async () => {
    journalPagesResponse = () => [makePage({ id: 'P1', content: '2025-06-15' })]
    const { result } = renderHook(() => useCalendarPageDates(RANGE))
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    const before = result.current.pageMap

    const debugSpy = vi.spyOn(logger, 'debug')

    act(() => {
      invalidateCalendarPageDates()
    })

    // Logged right after the re-fetch's `setPageMap`, so the map below is settled.
    await waitFor(() => {
      expect(debugSpy).toHaveBeenCalledWith(
        'useCalendarPageDates',
        'journal pages loaded',
        expect.objectContaining({ pageCount: 1 }),
      )
    })
    expect(fetchCallCount()).toBe(2)
    expect(result.current.pageMap).toBe(before)
    debugSpy.mockRestore()
  })
})

describe('mergedDayPage', () => {
  const DAY = '2025-06-15'

  async function named(id: string): Promise<void> {
    journalPagesResponse = () => [makePage({ id, content: DAY })]
    await fetchPageMap(SPACE_ID, DAY, DAY)
  }

  it.each([
    ['the page left of its day once it is gone', ['P_KEPT'], 'P_KEPT'],
    ['none while it is live beside another', ['P_KEPT', 'P_OWN'], null],
    ['none when its day has no page left', [], null],
  ])('names %s', async (_, live, expected) => {
    await named('P_OWN')
    journalPagesResponse = () => live.map((id) => makePage({ id, content: DAY }))

    expect(await mergedDayPage('P_OWN', SPACE_ID)).toBe(expected)
    expect(mockedInvoke).toHaveBeenLastCalledWith('list_journal_pages_in_range', {
      startDate: DAY,
      endDate: DAY,
      scope: { kind: 'active', space_id: SPACE_ID },
    })
  })

  it('asks nothing for a page no day was shown on', async () => {
    expect(await mergedDayPage('P_NOTES', SPACE_ID)).toBeNull()
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('sameDay', () => {
  it('joins two pages one day has been shown on, and no others', () => {
    for (const [id, content] of [
      ['P_OWN', '2025-06-15'],
      ['P_KEPT', '2025-06-15'],
      ['P_NEXT', '2025-06-16'],
    ] as const) {
      journalPageMap([makePage({ id, content })])
    }

    expect(sameDay('P_OWN', 'P_KEPT')).toBe(true)
    expect(sameDay('P_OWN', 'P_NEXT')).toBe(false)
    expect(sameDay('P_NOTES', 'P_OTHER')).toBe(false)
  })
})

describe('samePageMap', () => {
  it('is true for maps with the same entries', () => {
    expect(samePageMap(new Map([['2025-06-15', 'P1']]), new Map([['2025-06-15', 'P1']]))).toBe(true)
  })

  it('is false when a date maps to another page or the sizes differ', () => {
    const a = new Map([['2025-06-15', 'P1']])
    expect(samePageMap(a, new Map([['2025-06-15', 'P2']]))).toBe(false)
    expect(samePageMap(a, new Map([...a, ['2025-06-16', 'P3']]))).toBe(false)
    expect(samePageMap(new Map([...a, ['2025-06-16', 'P3']]), a)).toBe(false)
  })
})
