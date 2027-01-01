/**
 * Tests for useBatchPropertyRows / BatchPropertiesProvider (
 * Tier 2.4a).
 *
 * Validates:
 *  - Returns `null` outside a provider (consumer falls back to per-block fetch)
 *  - Provider with empty blockIds yields no entries and fires no IPC
 *  - Provider fetches FULL property lists via `get_batch_properties`
 *  - IPC failure logs a warning and keeps the cache empty
 *  - Re-fetches when blockIds membership changes
 *  - Does NOT re-fetch when blockIds reference changes but membership is identical
 *  - `invalidate(blockId)` triggers a refetch of the whole batch
 *  - `invalidationKey` prop bump triggers a refetch
 *  - `loading` (via `useBatchPropertyRowsLoading`) flips during initial
 *    fetch and after invalidation
 *  - #2701: a scroll settle with an overlapping window only fetches the ids
 *    NOT already cached; evicted ids are retained; `invalidate()` /
 *    `invalidationKey` bumps still force-refetch the whole current window;
 *    the data context value updates once per settle (the loading blip
 *    doesn't re-render data-only consumers, since it lives in a separate
 *    context).
 *  - #5443: an answer that lands after the window moved on is kept for its
 *    ids; an id in flight is not asked for twice; an invalidation or a space
 *    switch drops what was asked before it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import { createRef, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockLoggerWarn = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
  },
}))

import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import {
  BatchPropertiesProvider,
  type BatchPropertiesPeek,
  useBatchPropertyRows,
  useBatchPropertyRowsLoading,
} from '@/hooks/useBatchPropertyRows'
import type { PropertyRow } from '@/lib/bindings'
import { listStyleFromRows, showListStyle } from '@/lib/list-style'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

interface BatchPropertiesValue {
  get: (blockId: string) => PropertyRow[] | undefined
  invalidate: (blockId: string) => void
}

function makeWrapper(blockIds: string[]) {
  return ({ children }: { children: ReactNode }) => (
    <BatchPropertiesProvider blockIds={blockIds}>{children}</BatchPropertiesProvider>
  )
}

/** Probe captures the latest context value into the supplied collector. */
function Probe({ onResult }: { onResult: (value: BatchPropertiesValue | null) => void }) {
  const value = useBatchPropertyRows()
  onResult(value)
  return null
}

function makeRow(overrides: Partial<PropertyRow> = {}): PropertyRow {
  return {
    key: 'effort',
    value_text: '2h',
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  stubInvoke({ get_batch_properties: () => ({}) })
})

describe('useBatchPropertyRows', () => {
  it('returns null outside a provider', () => {
    const { result } = renderHook(() => useBatchPropertyRows())
    expect(result.current).toBeNull()
  })

  it('provider returns empty map / loading=false when blockIds is empty', async () => {
    const { result } = renderHook(
      () => ({ data: useBatchPropertyRows(), loading: useBatchPropertyRowsLoading() }),
      { wrapper: makeWrapper([]) },
    )

    expect(result.current.data?.get('ANY')).toBeUndefined()
    expect(result.current.loading).toBe(false)

    await Promise.resolve()

    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
    expect(batchCalls).toHaveLength(0)
  })

  it('provider fetches full lists via IPC and publishes them', async () => {
    const r1 = makeRow({ key: 'blocked_by', value_ref: 'X' })
    stubInvoke({ get_batch_properties: () => ({ B1: [r1], B2: [] }) })

    const { result } = renderHook(() => useBatchPropertyRows(), {
      wrapper: makeWrapper(['B1', 'B2', 'B3']),
    })

    await waitFor(() => {
      expect(result.current?.get('B1')?.length).toBe(1)
    })

    expect(result.current?.get('B2')?.length).toBe(0)
    // B3 was requested and the response omitted it (no properties) —
    // the provider caches `[]` (not `undefined`) so the delta-fetch cache
    // can tell "confirmed empty" apart from "never fetched" (only the
    // latter needs a refetch when it re-enters a window).
    expect(result.current?.get('B3')).toEqual([])

    expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', {
      blockIds: ['B1', 'B2', 'B3'],
    })
  })

  it('logs warning and stays at empty cache on IPC failure', async () => {
    stubInvoke({
      get_batch_properties: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(
      () => ({ data: useBatchPropertyRows(), loading: useBatchPropertyRowsLoading() }),
      { wrapper: makeWrapper(['B1']) },
    )

    await waitFor(() => {
      expect(mockLoggerWarn).toHaveBeenCalled()
    })

    expect(result.current.data?.get('B1')).toBeUndefined()
    expect(result.current.loading).toBe(false)

    const [scope, message] = mockLoggerWarn.mock.calls[0] as [string, string]
    expect(scope).toBe('BatchPropertiesProvider')
    expect(message).toBe('batch properties fetch failed')
  })

  it('refetches when blockIds membership changes', async () => {
    stubInvoke({
      get_batch_properties: (args) => {
        const ids = (args as { blockIds: string[] }).blockIds
        const out: Record<string, PropertyRow[]> = {}
        if (ids.includes('A')) out['A'] = [makeRow({ key: 'a' })]
        if (ids.includes('B')) out['B'] = [makeRow({ key: 'b' })]
        return out
      },
    })

    const observed: Array<BatchPropertiesValue | null> = []
    const collect = (v: BatchPropertiesValue | null) => observed.push(v)

    const { rerender } = render(
      <BatchPropertiesProvider blockIds={['A']}>
        <Probe onResult={collect} />
      </BatchPropertiesProvider>,
    )

    await waitFor(() => {
      expect(observed.at(-1)?.get('A')?.length).toBe(1)
    })
    expect(observed.at(-1)?.get('B')).toBeUndefined()

    rerender(
      <BatchPropertiesProvider blockIds={['A', 'B']}>
        <Probe onResult={collect} />
      </BatchPropertiesProvider>,
    )

    await waitFor(() => {
      expect(observed.at(-1)?.get('B')?.length).toBe(1)
    })
    expect(observed.at(-1)?.get('A')?.length).toBe(1)

    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
    expect(batchCalls).toHaveLength(2)
  })

  it('does NOT refetch when blockIds reference changes but membership is identical', async () => {
    stubInvoke({
      get_batch_properties: () => ({
        A: [makeRow({ key: 'a' })],
        B: [makeRow({ key: 'b' })],
      }),
    })

    const observed: Array<BatchPropertiesValue | null> = []
    const collect = (v: BatchPropertiesValue | null) => observed.push(v)

    const { rerender } = render(
      <BatchPropertiesProvider blockIds={['A', 'B']}>
        <Probe onResult={collect} />
      </BatchPropertiesProvider>,
    )

    await waitFor(() => {
      expect(observed.at(-1)?.get('A')?.length).toBe(1)
    })

    // New array literal, same membership
    rerender(
      <BatchPropertiesProvider blockIds={['A', 'B']}>
        <Probe onResult={collect} />
      </BatchPropertiesProvider>,
    )
    // Reordered — sorted key is identical
    rerender(
      <BatchPropertiesProvider blockIds={['B', 'A']}>
        <Probe onResult={collect} />
      </BatchPropertiesProvider>,
    )

    await Promise.resolve()

    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
    expect(batchCalls).toHaveLength(1)
  })

  it('invalidate(blockId) triggers refetch', async () => {
    let callCount = 0
    stubInvoke({
      get_batch_properties: () => {
        callCount += 1
        return {
          A:
            callCount === 1
              ? [makeRow({ key: 'a' })]
              : [makeRow({ key: 'a' }), makeRow({ key: 'a2' })],
        }
      },
    })

    const { result } = renderHook(() => useBatchPropertyRows(), {
      wrapper: makeWrapper(['A']),
    })

    await waitFor(() => {
      expect(result.current?.get('A')?.length).toBe(1)
    })

    act(() => {
      result.current?.invalidate('A')
    })

    await waitFor(() => {
      expect(result.current?.get('A')?.length).toBe(2)
    })

    const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
    expect(batchCalls).toHaveLength(2)
  })

  // A refetch that changes only a list's items is fresh data, not
  // the cached rows again.
  it('a refetch that changes only a list publishes the new items', async () => {
    let callCount = 0
    stubInvoke({
      get_batch_properties: () => {
        callCount += 1
        const items = callCount === 1 ? ['a'] : ['a', 'b']
        return { A: [makeRow({ key: 'tags', value_text: null, value_list: items })] }
      },
    })

    const { result } = renderHook(() => useBatchPropertyRows(), {
      wrapper: makeWrapper(['A']),
    })
    await waitFor(() => {
      expect(result.current?.get('A')?.[0]?.value_list).toEqual(['a'])
    })

    act(() => {
      result.current?.invalidate('A')
    })

    await waitFor(() => {
      expect(result.current?.get('A')?.[0]?.value_list).toEqual(['a', 'b'])
    })
  })

  it('invalidationKey prop bump triggers a refetch', async () => {
    stubInvoke({ get_batch_properties: () => ({ A: [makeRow({ key: 'a' })] }) })

    const { rerender } = render(
      <BatchPropertiesProvider blockIds={['A']} invalidationKey="v0">
        <Probe onResult={() => {}} />
      </BatchPropertiesProvider>,
    )

    await waitFor(() => {
      const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
      expect(calls).toHaveLength(1)
    })

    rerender(
      <BatchPropertiesProvider blockIds={['A']} invalidationKey="v1">
        <Probe onResult={() => {}} />
      </BatchPropertiesProvider>,
    )

    await waitFor(() => {
      const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
      expect(calls).toHaveLength(2)
    })
  })

  it('loading is true during initial fetch and after invalidate', async () => {
    let resolveFetch!: (val: Record<string, PropertyRow[]>) => void
    stubInvoke({
      get_batch_properties: () =>
        new Promise<Record<string, PropertyRow[]>>((resolve) => {
          resolveFetch = resolve
        }),
    })

    const { result } = renderHook(
      () => ({ data: useBatchPropertyRows(), loading: useBatchPropertyRowsLoading() }),
      { wrapper: makeWrapper(['A']) },
    )

    expect(result.current.loading).toBe(true)

    await act(async () => {
      resolveFetch({ A: [makeRow({ key: 'a' })] })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.data?.get('A')?.length).toBe(1)

    act(() => {
      result.current.data?.invalidate('A')
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(true)
    })

    await act(async () => {
      resolveFetch({ A: [makeRow({ key: 'a2' })] })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // Delta fetching + single context commit per scroll settle
  // -------------------------------------------------------------------------

  describe('windowed scroll settle (#2701)', () => {
    function mockBatchInvoke() {
      stubInvoke({
        get_batch_properties: (args) => {
          const ids = (args as { blockIds: string[] }).blockIds
          const out: Record<string, PropertyRow[]> = {}
          for (const id of ids) {
            out[id] = [makeRow({ key: `k-${id}` })]
          }
          return out
        },
      })
    }

    it('only fetches ids NOT already cached when the window overlaps', async () => {
      mockBatchInvoke()

      const observed: Array<BatchPropertiesValue | null> = []
      const collect = (v: BatchPropertiesValue | null) => observed.push(v)

      const { rerender } = render(
        <BatchPropertiesProvider blockIds={['A', 'B', 'C']}>
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(observed.at(-1)?.get('C')?.length).toBe(1)
      })
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', {
        blockIds: ['A', 'B', 'C'],
      })

      mockedInvoke.mockClear()

      // Scroll settle: window shifts from [A,B,C] to [B,C,D] — B and C are
      // already cached, only D is new.
      rerender(
        <BatchPropertiesProvider blockIds={['B', 'C', 'D']}>
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(observed.at(-1)?.get('D')?.length).toBe(1)
      })

      const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
      expect(batchCalls).toHaveLength(1)
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', { blockIds: ['D'] })

      // A scrolled out of the window but stays readable from the cache
      // (evicted entries are retained, not refetched on re-entry).
      expect(observed.at(-1)?.get('A')?.length).toBe(1)
    })

    it('re-entering a previously-fetched id does not refetch it', async () => {
      mockBatchInvoke()

      const { rerender } = render(
        <BatchPropertiesProvider blockIds={['A', 'B']}>
          <Probe onResult={() => {}} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
        expect(calls).toHaveLength(1)
      })

      // Scroll away — A drops out of the window.
      rerender(
        <BatchPropertiesProvider blockIds={['B']}>
          <Probe onResult={() => {}} />
        </BatchPropertiesProvider>,
      )
      await Promise.resolve()

      // Scroll back — A re-enters the window. No new IPC should fire since
      // A is still in the cache.
      rerender(
        <BatchPropertiesProvider blockIds={['A', 'B']}>
          <Probe onResult={() => {}} />
        </BatchPropertiesProvider>,
      )
      await Promise.resolve()

      const batchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
      expect(batchCalls).toHaveLength(1)
    })

    it('invalidate() force-refetches the whole current window, not just missing ids', async () => {
      mockBatchInvoke()

      const observed: Array<BatchPropertiesValue | null> = []
      const collect = (v: BatchPropertiesValue | null) => observed.push(v)

      render(
        <BatchPropertiesProvider blockIds={['A', 'B']}>
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(observed.at(-1)?.get('B')?.length).toBe(1)
      })

      mockedInvoke.mockClear()

      act(() => {
        observed.at(-1)?.invalidate('A')
      })

      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
        expect(calls).toHaveLength(1)
      })

      // Both A and B are refetched — not just A (the argument is a legacy
      // per-block hint; invalidate() always refreshes the whole window).
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', {
        blockIds: ['A', 'B'],
      })
    })

    it('invalidationKey bump (block:properties-changed) still refetches affected ids', async () => {
      mockBatchInvoke()

      const observed: Array<BatchPropertiesValue | null> = []
      const collect = (v: BatchPropertiesValue | null) => observed.push(v)

      const { rerender } = render(
        <BatchPropertiesProvider blockIds={['A']} invalidationKey="v0">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(observed.at(-1)?.get('A')?.length).toBe(1)
      })

      mockedInvoke.mockClear()

      // Simulates AgendaResults/BlockTree wiring `invalidationKey` to
      // `useBlockPropertyEvents().invalidationKey` — a debounced
      // `block:properties-changed` event bumps the key.
      rerender(
        <BatchPropertiesProvider blockIds={['A']} invalidationKey="v1">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
        expect(calls).toHaveLength(1)
      })
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', { blockIds: ['A'] })
    })

    it('invalidationKey bump while a previously-cached id is OFF the current window purges it, so scrolling back refetches fresh instead of serving stale data', async () => {
      mockBatchInvoke()

      const observed: Array<BatchPropertiesValue | null> = []
      const collect = (v: BatchPropertiesValue | null) => observed.push(v)

      const { rerender } = render(
        <BatchPropertiesProvider blockIds={['A', 'B']} invalidationKey="v0">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )
      await waitFor(() => {
        expect(observed.at(-1)?.get('A')?.length).toBe(1)
      })

      // Scroll away — A and B drop out of the window; C and D scroll in.
      rerender(
        <BatchPropertiesProvider blockIds={['C', 'D']} invalidationKey="v0">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )
      await waitFor(() => {
        expect(observed.at(-1)?.get('D')?.length).toBe(1)
      })

      mockedInvoke.mockClear()

      // A property edit on A fires elsewhere (A is off-window — e.g. an
      // Agenda/DuePanel edit, or a recurring-task rollover). This bumps the
      // GLOBAL `block:properties-changed` invalidationKey, which carries no
      // id information — the provider can only force-refetch its CURRENT
      // window [C, D].
      rerender(
        <BatchPropertiesProvider blockIds={['C', 'D']} invalidationKey="v1">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )
      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
        expect(calls).toHaveLength(1)
      })
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', { blockIds: ['C', 'D'] })

      mockedInvoke.mockClear()

      // Scroll back to A, B at the same invalidationKey ('v1' — no further
      // edits happened). Since the invalidation above could not know A was
      // the mutated id, A's cache entry must have been purged (not silently
      // retained as pre-mutation data) — re-entering the window must
      // trigger a fresh fetch, not a cache hit serving stale data.
      rerender(
        <BatchPropertiesProvider blockIds={['A', 'B']} invalidationKey="v1">
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_batch_properties')
        expect(calls).toHaveLength(1)
      })
      expect(mockedInvoke).toHaveBeenCalledWith('get_batch_properties', {
        blockIds: ['A', 'B'],
      })
    })

    it('data context value updates once per settle — the loading blip does not re-render data-only consumers', async () => {
      mockBatchInvoke()

      const observed: Array<BatchPropertiesValue | null> = []
      const collect = (v: BatchPropertiesValue | null) => observed.push(v)

      const { rerender } = render(
        <BatchPropertiesProvider blockIds={['A']}>
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(observed.at(-1)?.get('A')?.length).toBe(1)
      })

      // Scroll settle: window grows to include a new id (B), forcing a real
      // fetch cycle (setLoading(true) → resolve → setPropertiesByBlock).
      rerender(
        <BatchPropertiesProvider blockIds={['A', 'B']}>
          <Probe onResult={collect} />
        </BatchPropertiesProvider>,
      )
      // The rerender() call itself produces one Probe render (new `children`
      // element identity from the test harness) — snapshot the count here so
      // the assertion below isolates just the async fetch cycle.
      const rendersAfterRerenderCommit = observed.length

      await waitFor(() => {
        expect(observed.at(-1)?.get('B')?.length).toBe(1)
      })

      // Exactly one additional Probe render for the whole async fetch cycle:
      // `loading` lives in a separate context, so the setLoading(true) blip
      // that precedes the data landing does not re-render a consumer that
      // only reads `useBatchPropertyRows()`.
      expect(observed.length - rendersAfterRerenderCommit).toBe(1)
    })
  })

  // -------------------------------------------------------------------------
  // Answers that land after the window moved on
  // -------------------------------------------------------------------------

  describe('answers that land after the window moved on (#5443)', () => {
    interface HeldCall {
      ids: string[]
      resolve: (record: Record<string, PropertyRow[]>) => void
    }

    /** Every call stays unanswered until the test answers it. */
    function holdBatchInvoke(): HeldCall[] {
      const held: HeldCall[] = []
      stubInvoke({
        get_batch_properties: (args) =>
          new Promise<Record<string, PropertyRow[]>>((resolve) => {
            held.push({ ids: (args as { blockIds: string[] }).blockIds, resolve })
          }),
      })
      return held
    }

    function rowsFor(ids: string[], value: string): Record<string, PropertyRow[]> {
      return Object.fromEntries(ids.map((id) => [id, [makeRow({ value_text: value })]]))
    }

    function renderProvider(blockIds: string[], invalidationKey = 'k|S1') {
      const observed: Array<BatchPropertiesValue | null> = []
      const loading: boolean[] = []
      function LoadingProbe() {
        loading.push(useBatchPropertyRowsLoading())
        return null
      }
      const tree = (ids: string[], key: string) => (
        <BatchPropertiesProvider blockIds={ids} invalidationKey={key}>
          <Probe onResult={(v) => observed.push(v)} />
          <LoadingProbe />
        </BatchPropertiesProvider>
      )
      const { rerender } = render(tree(blockIds, invalidationKey))
      return {
        observed,
        loading,
        rerender: (ids: string[], key = invalidationKey) => rerender(tree(ids, key)),
      }
    }

    it('keeps an answer for its ids after the window moved on, and does not ask for them again', async () => {
      const held = holdBatchInvoke()
      const { observed, loading, rerender } = renderProvider(['A'])
      await waitFor(() => expect(held).toHaveLength(1))

      rerender(['B'])
      await waitFor(() => expect(held).toHaveLength(2))
      await act(async () => {
        held[0]?.resolve(rowsFor(['A'], 'a'))
        held[1]?.resolve(rowsFor(['B'], 'b'))
      })

      expect(observed.at(-1)?.get('A')?.[0]?.value_text).toBe('a')
      expect(observed.at(-1)?.get('B')?.[0]?.value_text).toBe('b')
      expect(loading.at(-1)).toBe(false)

      rerender(['A', 'B'])
      await act(async () => {})
      expect(held.map((c) => c.ids)).toEqual([['A'], ['B']])
    })

    it('does not ask again for an id whose answer is still in flight', async () => {
      const held = holdBatchInvoke()
      const { observed, loading, rerender } = renderProvider(['A'])
      await waitFor(() => expect(held).toHaveLength(1))

      rerender(['A', 'B'])
      await waitFor(() => expect(held).toHaveLength(2))
      expect(held.map((c) => c.ids)).toEqual([['A'], ['B']])
      expect(loading.at(-1)).toBe(true)

      await act(async () => {
        held[0]?.resolve(rowsFor(['A'], 'a'))
      })
      expect(loading.at(-1)).toBe(true)
      await act(async () => {
        held[1]?.resolve(rowsFor(['B'], 'b'))
      })
      expect(observed.at(-1)?.get('A')?.[0]?.value_text).toBe('a')
      expect(loading.at(-1)).toBe(false)
    })

    it('an invalidation asks again and drops the answer asked for before it', async () => {
      const held = holdBatchInvoke()
      const { observed, rerender } = renderProvider(['A'], 'k0|S1')
      await waitFor(() => expect(held).toHaveLength(1))

      // A `block:properties-changed` bump while A's first answer is in flight.
      rerender(['A'], 'k1|S1')
      await waitFor(() => expect(held).toHaveLength(2))
      expect(held.map((c) => c.ids)).toEqual([['A'], ['A']])

      await act(async () => {
        held[1]?.resolve(rowsFor(['A'], 'after'))
      })
      await act(async () => {
        held[0]?.resolve(rowsFor(['A'], 'before'))
      })
      expect(observed.at(-1)?.get('A')?.[0]?.value_text).toBe('after')
    })

    it('a space switch drops what was in flight, so those ids are asked for again', async () => {
      const held = holdBatchInvoke()
      const { observed, loading, rerender } = renderProvider(['A', 'B'], 'k|S1')
      await waitFor(() => expect(held).toHaveLength(1))

      // Every id in view is already asked for: no new call, still loading.
      rerender(['A'])
      expect(loading.at(-1)).toBe(true)
      rerender(['A'], 'k|S2')
      await waitFor(() => expect(held).toHaveLength(2))
      await act(async () => {
        held[0]?.resolve(rowsFor(['A', 'B'], 'S1'))
        held[1]?.resolve(rowsFor(['A'], 'S2'))
      })
      expect(observed.at(-1)?.get('A')?.[0]?.value_text).toBe('S2')
      expect(observed.at(-1)?.get('B')).toBeUndefined()

      rerender(['A', 'B'], 'k|S2')
      await waitFor(() => expect(held).toHaveLength(3))
      expect(held.map((c) => c.ids)).toEqual([['A', 'B'], ['A'], ['B']])
    })
  })

  it('load reads blocks in the window again and others too, which are then not asked for in it', async () => {
    const asked: unknown[] = []
    const row = makeRow()
    stubInvoke({
      get_batch_properties: (args) => {
        asked.push((args as { blockIds: string[] }).blockIds)
        return asked.length === 1 ? { B1: [] } : { B1: [row], B2: [row] }
      },
    })
    const ref = createRef<BatchPropertiesPeek>()
    const tree = (ids: string[]) => (
      <BatchPropertiesProvider ref={ref} blockIds={ids}>
        <Probe onResult={() => {}} />
      </BatchPropertiesProvider>
    )
    const { rerender } = render(tree(['B1']))
    await waitFor(() => expect(ref.current?.peek('B1')).toEqual([]))

    await act(() => ref.current?.load(['B1', 'B2']))
    expect(ref.current?.peek('B1')).toEqual([row])
    expect(ref.current?.peek('B2')).toEqual([row])
    rerender(tree(['B1', 'B2']))
    expect(asked).toEqual([['B1'], ['B1', 'B2']])
  })

  // A list style shows before its write answers.
  describe('a shown list style', () => {
    function renderPeeked(blockIds: string[]) {
      const ref = createRef<BatchPropertiesPeek>()
      const observed: Array<BatchPropertiesValue | null> = []
      const tree = (key: string) => (
        <BatchPropertiesProvider ref={ref} blockIds={blockIds} invalidationKey={key}>
          <Probe onResult={(v) => observed.push(v)} />
        </BatchPropertiesProvider>
      )
      const { rerender } = render(tree('k1'))
      return {
        peek: (id: string) => ref.current?.peek(id),
        styleOf: (id: string) => listStyleFromRows(ref.current?.peek(id)),
        renderedStyleOf: (id: string) => listStyleFromRows(observed.at(-1)?.get(id)),
        invalidate: (key: string) => rerender(tree(key)),
      }
    }
    const styled = (style: string) => makeRow({ key: 'listStyle', value_text: style })

    it('is read at once and rendered, beside the block’s other rows', async () => {
      const effort = makeRow()
      stubInvoke({ get_batch_properties: () => ({ B1: [effort] }) })
      const { peek, styleOf, renderedStyleOf } = renderPeeked(['B1'])
      await waitFor(() => expect(peek('B1')).toEqual([effort]))

      act(() => {
        showListStyle('B1', 'bullet')
        expect(styleOf('B1')).toBe('bullet')
      })
      expect(renderedStyleOf('B1')).toBe('bullet')
      expect(peek('B1')).toEqual([effort, styled('bullet')])
    })

    it('a written one stays', async () => {
      stubInvoke({ get_batch_properties: () => ({ B1: [styled('ordered')] }) })
      const { styleOf, renderedStyleOf } = renderPeeked(['B1'])
      await waitFor(() => expect(styleOf('B1')).toBe('ordered'))

      act(() => {
        showListStyle('B1', 'bullet')(true)
      })
      expect(styleOf('B1')).toBe('bullet')
      expect(renderedStyleOf('B1')).toBe('bullet')
    })

    it('a refused write puts back the style shown before', async () => {
      stubInvoke({ get_batch_properties: () => ({ B1: [styled('ordered')] }) })
      const { styleOf, renderedStyleOf } = renderPeeked(['B1'])
      await waitFor(() => expect(styleOf('B1')).toBe('ordered'))

      act(() => {
        showListStyle('B1', 'none')(false)
      })
      expect(styleOf('B1')).toBe('ordered')
      expect(renderedStyleOf('B1')).toBe('ordered')
    })

    it('a refused write leaves a style shown since', async () => {
      stubInvoke({ get_batch_properties: () => ({ B1: [] }) })
      const { styleOf, renderedStyleOf } = renderPeeked(['B1'])
      await waitFor(() => expect(styleOf('B1')).toBe('none'))

      let refuse: (written: boolean) => void = () => undefined
      act(() => {
        refuse = showListStyle('B1', 'bullet')
        showListStyle('B1', 'ordered')
      })
      act(() => refuse(false))
      expect(styleOf('B1')).toBe('ordered')
      expect(renderedStyleOf('B1')).toBe('ordered')
    })

    // Enter in a list shows the new line's bullet, and then its write shows it again.
    it('a refused write shown twice puts back the style from before both', async () => {
      stubInvoke({ get_batch_properties: () => ({ B1: [] }) })
      const { styleOf, renderedStyleOf } = renderPeeked(['B1'])
      await waitFor(() => expect(styleOf('B1')).toBe('none'))

      act(() => {
        const onEnter = showListStyle('B1', 'bullet')
        const onWrite = showListStyle('B1', 'bullet')
        onWrite(false)
        onEnter(false)
      })
      expect(styleOf('B1')).toBe('none')
      expect(renderedStyleOf('B1')).toBe('none')
    })

    it('holds over a fetch that answers before the write settles, and not after', async () => {
      const held: Array<(rows: Record<string, PropertyRow[]>) => void> = []
      stubInvoke({
        get_batch_properties: () =>
          new Promise<Record<string, PropertyRow[]>>((resolve) => {
            held.push(resolve)
          }),
      })
      const { styleOf, invalidate } = renderPeeked(['B1'])
      await waitFor(() => expect(held).toHaveLength(1))

      let settle: (written: boolean) => void = () => undefined
      act(() => {
        settle = showListStyle('B1', 'bullet')
      })
      await act(async () => {
        held[0]?.({ B1: [] })
      })
      expect(styleOf('B1')).toBe('bullet')

      act(() => settle(true))
      invalidate('k2')
      await waitFor(() => expect(held).toHaveLength(2))
      await act(async () => {
        held[1]?.({ B1: [] })
      })
      expect(styleOf('B1')).toBe('none')
    })
  })
})
