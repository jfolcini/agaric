/**
 * Tests useStreamDates — windowed date list + page map backing the
 * continuous infinite-scroll journal stream.
 *
 * Validates:
 * 1. Initial window: today first, descending, STREAM_INITIAL_DAYS long.
 * 2. `loadOlder()` extends the window by STREAM_BATCH_DAYS into the past
 *    and fetches the page map for only the newly revealed days.
 * 3. The page map is built from `list_journal_pages_in_range` rows.
 * 4. `reachedEnd` flips true once the window reaches MIN_JOURNAL_DATE
 *    (and `loadOlder` then clamps).
 * 5. With empty days hidden, a growth that finds no page doubles the next.
 *    A day nothing is written on is one of those, but today and what is on screen.
 * 6. A calendar page-dates invalidation re-fetches the window in place.
 * 7. After midnight the window starts at the new day.
 * 8. A failed read shows no day it did not read, and is made again on `retry`.
 * 9. A space switch blanks the last space's days, whether or not the new
 *    space's fetch succeeds.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { formatDate } from '@/lib/date-utils'

// `useStreamDates` calls `commands.listJournalPagesInRange`
// from `@/lib/bindings` directly. The spy sees the real wire arguments
// `(startDate, endDate, scope)`; the shim wraps a fulfilment in the
// `{ status: 'ok', data }` envelope `unwrap` expects.
const listJournalPagesInRange = vi.hoisted(() => vi.fn())
const blankPages = vi.hoisted(() =>
  vi.fn<typeof import('@/stores/blank-pages').blankPages>(async () => new Set()),
)
vi.mock('@/stores/blank-pages', () => ({ blankPages }))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listJournalPagesInRange: (...args: unknown[]) =>
        listJournalPagesInRange(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

const toastError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/notify', () => ({ notify: { error: toastError } }))

// Mutable active-space id so a single test can exercise the b1
// no-active-space short-circuit by flipping it to `null`.
const spaceRef = vi.hoisted(() => ({ current: 'space-1' as string | null }))
vi.mock('@/stores/space', () => ({
  useSpaceStore: Object.assign(
    (selector: (s: { currentSpaceId: string | null }) => unknown) =>
      selector({ currentSpaceId: spaceRef.current }),
    { getState: () => ({ currentSpaceId: spaceRef.current }), subscribe: () => () => undefined },
  ),
}))

import { invalidateCalendarPageDates } from '@/hooks/useCalendarPageDates'
import { STREAM_BATCH_DAYS, STREAM_INITIAL_DAYS, useStreamDates } from '@/hooks/useStreamDates'
import { useJournalStore } from '@/stores/journal'

const TODAY = new Date(2026, 5, 20) // Sat, Jun 20, 2026

beforeEach(() => {
  vi.clearAllMocks()
  spaceRef.current = 'space-1'
  useJournalStore.setState({ streamDaysBySpace: {} })
  // `shouldAdvanceTime` lets RTL's `waitFor` real-time polling proceed while
  // `new Date()` inside the hook still resolves to the pinned `TODAY`.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(TODAY)
  listJournalPagesInRange.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useStreamDates', () => {
  it('starts with today first, descending, STREAM_INITIAL_DAYS long', async () => {
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
    expect(formatDate(result.current.dates[0] as Date)).toBe('2026-06-20')
    // Strictly descending.
    for (let i = 1; i < result.current.dates.length; i++) {
      expect((result.current.dates[i - 1] as Date).getTime()).toBeGreaterThan(
        (result.current.dates[i] as Date).getTime(),
      )
    }
  })

  it('builds the page map from list_journal_pages_in_range rows', async () => {
    listJournalPagesInRange.mockResolvedValue([
      { id: 'p-20', content: '2026-06-20' },
      { id: 'p-18', content: '2026-06-18' },
    ])
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.pageMap.get('2026-06-20')).toBe('p-20')
    expect(result.current.pageMap.get('2026-06-18')).toBe('p-18')
    expect(result.current.pageMap.has('2026-06-19')).toBe(false)
  })

  it.each([
    ['last', ['p-shown', 'p-other']],
    ['first', ['p-other', 'p-shown']],
  ])('keeps the page shown for a day while another is listed %s', async (_, ids) => {
    const page = (id: string, content = '2026-06-20') => ({ id, content })
    listJournalPagesInRange.mockResolvedValue([page('p-shown')])
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-shown'))

    listJournalPagesInRange.mockResolvedValue([
      ...ids.map((id) => page(id)),
      page('p-next', '2026-06-19'),
    ])
    act(() => invalidateCalendarPageDates())
    await waitFor(() => expect(result.current.pageMap.get('2026-06-19')).toBe('p-next'))

    expect(result.current.pageMap.get('2026-06-20')).toBe('p-shown')
  })

  it('reveals a batch at a time again once empty days are shown', async () => {
    const { result, rerender } = renderHook(({ hide }) => useStreamDates(hide), {
      initialProps: { hide: true },
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    const grow = async (): Promise<number> => {
      const before = result.current.dates.length
      act(() => result.current.loadOlder())
      await waitFor(() => expect(result.current.loadingOlder).toBe(false))
      return result.current.dates.length - before
    }
    expect([await grow(), await grow()]).toEqual([14, 28])
    rerender({ hide: false })
    expect(await grow()).toBe(STREAM_BATCH_DAYS)
  })

  it('opens with the days loaded on the visit before', async () => {
    const first = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(first.result.current.loading).toBe(false))
    act(() => first.result.current.loadOlder())
    first.unmount()

    const { result } = renderHook(() => useStreamDates(false))
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS + STREAM_BATCH_DAYS)
  })

  it('opens another space with its first days, however many this one has loaded', async () => {
    const { result, rerender } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.loadOlder())
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS + STREAM_BATCH_DAYS)

    spaceRef.current = 'space-2'
    rerender()
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
    spaceRef.current = 'space-1'
    rerender()
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS + STREAM_BATCH_DAYS)
  })

  // Each growth fetches only the revealed days, not the span from today.
  it('loadOlder fetches only the newly revealed days and merges them', async () => {
    listJournalPagesInRange.mockResolvedValueOnce([{ id: 'p-20', content: '2026-06-20' }])
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-20'))
    const initialLen = result.current.dates.length

    listJournalPagesInRange.mockResolvedValueOnce([{ id: 'p-01', content: '2026-06-01' }])
    act(() => result.current.loadOlder())
    await waitFor(() => expect(result.current.pageMap.get('2026-06-01')).toBe('p-01'))
    listJournalPagesInRange.mockResolvedValueOnce([])
    act(() => result.current.loadOlder())
    await waitFor(() => expect(result.current.loadingOlder).toBe(false))

    expect(result.current.dates).toHaveLength(initialLen + 2 * STREAM_BATCH_DAYS)
    // Wire args are positional: `(startDate, endDate, scope)`.
    const scope = { kind: 'active', space_id: 'space-1' }
    expect(listJournalPagesInRange.mock.calls).toEqual([
      ['2026-06-07', '2026-06-20', scope],
      ['2026-05-24', '2026-06-06', scope],
      ['2026-05-10', '2026-05-23', scope],
    ])
    expect(formatDate(result.current.dates.at(-1) as Date)).toBe('2026-05-10')
    expect(result.current.pageMap.get('2026-06-20')).toBe('p-20')
    expect(result.current.pageMap.get('2026-06-01')).toBe('p-01')
  })

  it.each([
    [true, [14, 28, 56, 14]],
    [false, [14, 14, 14, 14]],
  ])(
    'with empty days hidden (%s), growths that find no page reveal %j days',
    async (hide, days) => {
      const { result } = renderHook(() => useStreamDates(hide))
      await waitFor(() => expect(result.current.loading).toBe(false))

      const revealed: number[] = []
      for (const page of [[], [], [{ id: 'p-1', content: '2026-04-01' }], []]) {
        const before = result.current.dates.length
        listJournalPagesInRange.mockResolvedValueOnce(page)
        act(() => result.current.loadOlder())
        await waitFor(() => expect(result.current.loadingOlder).toBe(false))
        revealed.push(result.current.dates.length - before)
      }
      expect(revealed).toEqual(days)
    },
  )

  it('leaves out the days nothing is written on while empty ones are hidden, but not today', async () => {
    listJournalPagesInRange.mockResolvedValue([
      { id: 'p-20', content: '2026-06-20' },
      { id: 'p-19', content: '2026-06-19' },
      { id: 'p-18', content: '2026-06-18' },
    ])
    blankPages.mockImplementation(async (_, asked) => new Set(asked.filter((id) => id !== 'p-18')))
    const { result, rerender } = renderHook(({ hide }) => useStreamDates(hide), {
      initialProps: { hide: false },
    })
    const days = () => [...result.current.pageMap.keys()]
    await waitFor(() => expect(days()).toHaveLength(3))
    expect(blankPages).not.toHaveBeenCalled()

    rerender({ hide: true })
    await waitFor(() => expect(days()).toEqual(['2026-06-20', '2026-06-18']))
    expect(blankPages).toHaveBeenCalledExactlyOnceWith('space-1', ['p-19', 'p-18'])

    // The 18th is on screen, its caret may be too: emptied there, it stays.
    blankPages.mockClear()
    act(() => invalidateCalendarPageDates())
    await waitFor(() => expect(blankPages).toHaveBeenCalledExactlyOnceWith('space-1', ['p-19']))
    expect(days()).toEqual(['2026-06-20', '2026-06-18'])
    blankPages.mockResolvedValue(new Set())
  })

  it('looks for blank days no more once the stream has closed', async () => {
    let answer = (_: unknown) => {}
    listJournalPagesInRange.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const { unmount } = renderHook(() => useStreamDates(true))
    unmount()
    await act(async () => answer([{ id: 'p-19', content: '2026-06-19' }]))
    expect(blankPages).not.toHaveBeenCalled()
  })

  it('the growth after a failed one fetches the days that one missed too', async () => {
    listJournalPagesInRange.mockResolvedValueOnce([{ id: 'p-20', content: '2026-06-20' }])
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-20'))

    listJournalPagesInRange.mockRejectedValueOnce(new Error('fetch failed'))
    act(() => result.current.loadOlder())
    expect(result.current.loadingOlder).toBe(true)
    await waitFor(() => expect(result.current.loadingOlder).toBe(false))
    expect([...result.current.pageMap]).toEqual([['2026-06-20', 'p-20']])

    listJournalPagesInRange.mockResolvedValueOnce([{ id: 'p-01', content: '2026-06-01' }])
    act(() => result.current.loadOlder())
    await waitFor(() => expect(result.current.pageMap.get('2026-06-01')).toBe('p-01'))
    expect(result.current.pageMap.get('2026-06-20')).toBe('p-20')
    expect(listJournalPagesInRange.mock.calls.map(([start, end]) => [start, end])).toEqual([
      ['2026-06-07', '2026-06-20'],
      ['2026-05-24', '2026-06-06'],
      ['2026-05-10', '2026-06-06'],
    ])
  })

  it('stops at the last day read when a growth fails, and goes on once read again', async () => {
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.failed).toBe(false)

    listJournalPagesInRange.mockRejectedValueOnce(new Error('fetch failed'))
    act(() => result.current.loadOlder())
    await waitFor(() => expect(result.current.failed).toBe(true))
    // No day whose page is not known, which would look empty.
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
    expect(toastError).not.toHaveBeenCalled()

    listJournalPagesInRange.mockResolvedValueOnce([{ id: 'p-01', content: '2026-06-01' }])
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.pageMap.get('2026-06-01')).toBe('p-01'))
    expect(result.current.failed).toBe(false)
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS + STREAM_BATCH_DAYS)
  })

  it('has no day when the first read fails, and a toast alone when a later one of the same days does', async () => {
    listJournalPagesInRange.mockRejectedValueOnce(new Error('fetch failed'))
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.dates).toEqual([])
    expect(toastError).not.toHaveBeenCalled()

    act(() => result.current.retry())
    await waitFor(() => expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS))
    listJournalPagesInRange.mockRejectedValueOnce(new Error('fetch failed'))
    act(() => invalidateCalendarPageDates())
    await waitFor(() => expect(toastError).toHaveBeenCalledOnce())
    expect(result.current.failed).toBe(false)
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
  })

  it('a growth that coincides with an invalidation re-fetches the whole window', async () => {
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => {
      invalidateCalendarPageDates()
      result.current.loadOlder()
    })

    await waitFor(() => expect(listJournalPagesInRange).toHaveBeenCalledTimes(2))
    expect(listJournalPagesInRange.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      '2026-05-24',
      '2026-06-20',
    ])
  })

  // A synced peer or an MCP agent writes a day's entry while the stream is open.
  it('re-fetches the window in place when the calendar page dates are invalidated', async () => {
    const busySeen: boolean[] = []
    const { result } = renderHook(() => {
      const stream = useStreamDates(false)
      busySeen.push(stream.loading || stream.loadingOlder)
      return stream
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    busySeen.length = 0
    listJournalPagesInRange.mockResolvedValue([{ id: 'p-19', content: '2026-06-19' }])

    act(() => invalidateCalendarPageDates())

    await waitFor(() => expect(result.current.pageMap.get('2026-06-19')).toBe('p-19'))
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
    expect(busySeen).not.toContain(true)
  })

  it('starts at the new day once midnight passes', async () => {
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))
    listJournalPagesInRange.mockResolvedValue([{ id: 'p-21', content: '2026-06-21' }])

    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    })

    await waitFor(() => expect(result.current.pageMap.get('2026-06-21')).toBe('p-21'))
    expect(result.current.dates).toHaveLength(STREAM_INITIAL_DAYS)
    expect(formatDate(result.current.dates[0] as Date)).toBe('2026-06-21')
    expect(formatDate(result.current.dates[1] as Date)).toBe('2026-06-20')
  })

  it('a re-fetch that finds the same pages keeps the same pageMap', async () => {
    listJournalPagesInRange.mockResolvedValue([{ id: 'p-19', content: '2026-06-19' }])
    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.pageMap.get('2026-06-19')).toBe('p-19'))
    const before = result.current.pageMap

    act(() => invalidateCalendarPageDates())
    await waitFor(() => expect(listJournalPagesInRange).toHaveBeenCalledTimes(2))
    // The mock resolves at once, so a macrotask later the re-fetch has settled.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(result.current.pageMap).toBe(before)
  })

  describe('after a space switch', () => {
    const dayOf = (id: string) => [{ id, content: '2026-06-20' }]

    it('blanks the last space’s days behind the skeleton until the new ones land', async () => {
      listJournalPagesInRange.mockResolvedValueOnce(dayOf('p-1'))
      const { result, rerender } = renderHook(() => useStreamDates(false))
      await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-1'))

      let answer: (rows: unknown[]) => void = () => {}
      listJournalPagesInRange.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      spaceRef.current = 'space-2'
      rerender()
      expect([...result.current.pageMap]).toEqual([])
      expect(result.current.loading).toBe(true)
      expect(result.current.loadingOlder).toBe(false)

      await act(async () => answer(dayOf('p-2')))
      expect(result.current.pageMap.get('2026-06-20')).toBe('p-2')
      expect(result.current.loading).toBe(false)
    })

    it('keeps them off the screen when the new space’s fetch fails', async () => {
      listJournalPagesInRange.mockResolvedValueOnce(dayOf('p-1'))
      const { result, rerender } = renderHook(() => useStreamDates(false))
      await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-1'))

      listJournalPagesInRange.mockRejectedValueOnce(new Error('fetch failed'))
      spaceRef.current = 'space-2'
      rerender()
      await waitFor(() => expect(result.current.loading).toBe(false))
      expect([...result.current.pageMap]).toEqual([])
    })

    it('fetches the whole window on the way back, though the other space’s grew meanwhile', async () => {
      listJournalPagesInRange.mockResolvedValueOnce(dayOf('p-1'))
      const { result, rerender } = renderHook(() => useStreamDates(false))
      await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-1'))

      listJournalPagesInRange.mockRejectedValue(new Error('fetch failed'))
      spaceRef.current = 'space-2'
      rerender()
      await waitFor(() => expect(result.current.loading).toBe(false))
      act(() => result.current.loadOlder())
      await waitFor(() => expect(listJournalPagesInRange).toHaveBeenCalledTimes(3))

      listJournalPagesInRange.mockResolvedValue(dayOf('p-1'))
      spaceRef.current = 'space-1'
      rerender()
      await waitFor(() => expect(result.current.pageMap.get('2026-06-20')).toBe('p-1'))
      expect(listJournalPagesInRange.mock.calls.at(-1)).toEqual([
        '2026-06-07',
        '2026-06-20',
        { kind: 'active', space_id: 'space-1' },
      ])
    })
  })

  it('short-circuits to an empty pageMap with no active space, fetching nothing (b1)', async () => {
    // b1 — `list_journal_pages_in_range` is required-active. With no active
    // space the hook must not call the command (a Global scope is rejected
    // by the backend); the pageMap stays empty and loading resolves.
    spaceRef.current = null

    const { result } = renderHook(() => useStreamDates(false))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.pageMap.size).toBe(0)
    expect(listJournalPagesInRange).not.toHaveBeenCalled()
  })
})
