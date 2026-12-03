/**
 * Tests for useUnlinkedReferences — the TanStack `useInfiniteQuery`-backed
 * grouped *unlinked*-reference read hook (#2597, surface 2).
 *
 * Validates parity with the old `UnlinkedReferences.fetchGroups` state machine:
 *  - happy path (first page: groups, totalCount, truncated, has_more)
 *  - load-more (appends + merges by page_id; no mutation of prior objects)
 *  - error path (isError true, no throw to the caller)
 *  - totalCount/truncated derive from the LAST page (differs from
 *    useBacklinkGroups' first-page rule)
 *
 * The client is passed explicitly to `useInfiniteQuery` inside the hook, so no
 * `QueryClientProvider` wrapper is needed here.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  useUnlinkedReferences,
  type UseUnlinkedReferencesParams,
} from '@/hooks/useUnlinkedReferences'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { queryClient } from '@/lib/query-client'

// #3332 — the shared strict `invoke` mock from `src/test-setup.ts` stays in
// place (no per-file module mock), so an IPC this file does not model fails the
// test by name instead of resolving `undefined` into a phantom success.
const mockedInvoke = vi.mocked(invoke)

function makeGroup(
  pageId: string,
  pageTitle: string | null,
  blocks: Array<{ id: string; content: string }>,
) {
  return {
    page_id: pageId,
    page_title: pageTitle,
    blocks: blocks.map((b) =>
      makeBlockRow({ id: b.id, content: b.content, parent_id: pageId, page_id: pageId }),
    ),
  }
}

function baseParams(
  overrides: Partial<UseUnlinkedReferencesParams> = {},
): UseUnlinkedReferencesParams {
  return {
    pageId: 'PAGE1',
    filters: [],
    sort: null,
    spaceId: 'SPACE_1',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  // The client is a module singleton — clear cached
  // pages between tests so each case starts fresh.
  queryClient.clear()
})

describe('useUnlinkedReferences', () => {
  // A mention turning into a link (or back) is a content edit: no property
  // event fires, so the graph-structure counter is what refreshes this list.
  it('refetches when the graph structure changes', async () => {
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }]),
        makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 2,
      filtered_count: 2,
      truncated: false,
    }
    let calls = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: () => {
          calls += 1
          return calls === 1 ? resp : { ...resp, groups: [], total_count: 0, filtered_count: 0 }
        },
      }),
    )
    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))
    await waitFor(() => {
      expect(result.current.groups).toHaveLength(2)
    })

    act(() => {
      recordGraphStructureChange()
    })
    await waitFor(() => {
      expect(result.current.groups).toHaveLength(0)
    })
    expect(calls).toBe(2)
  })

  // The counter must not move `countIdentity`: a bump invalidates the query but
  // the header keeps the count it knows until the new answer lands, else every
  // typing burst on the page flashes "No unlinked references" (#3733/#3735).
  it('keeps the carried count while a structure-triggered refetch is in flight', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 12,
      filtered_count: 12,
      truncated: false,
    }
    let calls = 0
    let releaseSecond: (value: typeof resp) => void = () => {}
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: () => {
          calls += 1
          if (calls === 1) return resp
          return new Promise<typeof resp>((resolve) => {
            releaseSecond = resolve
          })
        },
      }),
    )
    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))
    await waitFor(() => {
      expect(result.current.totalCount).toBe(12)
    })

    act(() => {
      recordGraphStructureChange()
    })
    await waitFor(() => {
      expect(calls).toBe(2)
    })
    // Second fetch parked: the header still knows 12 AND the list is still
    // rendered — an invalidation refetches in place, a re-key would have
    // emptied both into a skeleton.
    expect(result.current.totalCount).toBe(12)
    expect(result.current.groups).toHaveLength(1)
    expect(result.current.loading).toBe(false)

    await act(async () => {
      releaseSecond({ ...resp, total_count: 13, filtered_count: 13 })
    })
    await waitFor(() => {
      expect(result.current.totalCount).toBe(13)
    })
  })

  it('happy path: returns first-page groups, totalCount, truncated and hasMore', async () => {
    const resp = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }]),
        makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }]),
      ],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 5,
      filtered_count: 5,
      truncated: true,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_unlinked_references: () => resp }))

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))

    expect(result.current.loading).toBe(true)

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.groups).toHaveLength(2)
    expect(result.current.groups[0]?.page_id).toBe('P1')
    expect(result.current.groups[1]?.page_id).toBe('P2')
    expect(result.current.totalCount).toBe(5)
    expect(result.current.truncated).toBe(true)
    expect(result.current.hasMore).toBe(true)
    expect(result.current.isError).toBe(false)
    // The exported query key mirrors the hook's read location exactly. The
    // trailing element is the #3316 item-2 group limit (20 = panel expanded).
    expect(result.current.queryKey).toEqual([
      'unlinkedReferences',
      'SPACE_1',
      'PAGE1',
      [],
      null,
      20,
    ])
  })

  it('load-more: appends + merges by page_id without mutating prior objects', async () => {
    const page1 = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }]),
        makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }]),
      ],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 5,
      filtered_count: 5,
      truncated: false,
    }
    // Page 2 repeats P1 (blocks must merge) and adds P3.
    const page2 = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B3', content: 'block 3' }]),
        makeGroup('P3', 'Page Three', [{ id: 'B4', content: 'block 4' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 5,
      filtered_count: 5,
      truncated: false,
    }
    let callCount = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: () => {
          callCount++
          return callCount === 1 ? page1 : page2
        },
      }),
    )

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.groups).toHaveLength(2)

    // Capture the prior-render P1 group + its blocks array to assert no mutation.
    const priorP1 = result.current.groups.find((g) => g.page_id === 'P1')
    const priorP1Blocks = priorP1?.blocks
    expect(priorP1?.blocks).toHaveLength(1)

    await act(async () => {
      result.current.loadMore()
    })

    await waitFor(() => {
      expect(result.current.isFetchingMore).toBe(false)
    })

    // P1 merged (B1 + B3), P2 unchanged, P3 appended — first-appearance order.
    expect(result.current.groups.map((g) => g.page_id)).toEqual(['P1', 'P2', 'P3'])
    const mergedP1 = result.current.groups.find((g) => g.page_id === 'P1')
    expect(mergedP1?.blocks.map((b) => b.id)).toEqual(['B1', 'B3'])
    // The prior-render P1 object was not mutated (#1529).
    expect(priorP1?.blocks).toBe(priorP1Blocks)
    expect(priorP1?.blocks).toHaveLength(1)
    expect(mergedP1).not.toBe(priorP1)
    expect(result.current.hasMore).toBe(false)

    // Load-more issued a fetch with the first page's cursor.
    expect(mockedInvoke).toHaveBeenCalledWith(
      'list_unlinked_references',
      expect.objectContaining({ cursor: 'cursor_page2' }),
    )
  })

  it('error path: isError true, no throw to the caller', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: () => {
          throw new Error('network failure')
        },
      }),
    )

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))

    await waitFor(() => {
      expect(result.current.isError).toBe(true)
    })

    // The failure surfaces via isError; the hook never throws and groups stay
    // empty with a zero total.
    expect(result.current.groups).toHaveLength(0)
    expect(result.current.totalCount).toBe(0)
    expect(result.current.truncated).toBe(false)
    expect(result.current.loading).toBe(false)
  })

  it('totalCount/truncated derive from the LAST page (per-fetch, not first-page)', async () => {
    // Unlike useBacklinkGroups, the old fetchGroups set total_count/truncated on
    // EVERY fetch. So a load-more whose last page reports different values must
    // surface the LAST page's numbers.
    const page1 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 10,
      filtered_count: 10,
      truncated: true,
    }
    const page2 = {
      groups: [makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }])],
      next_cursor: null,
      has_more: false,
      total_count: 7,
      filtered_count: 7,
      truncated: false,
    }
    let callCount = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: () => {
          callCount++
          return callCount === 1 ? page1 : page2
        },
      }),
    )

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    // First page's values.
    expect(result.current.totalCount).toBe(10)
    expect(result.current.truncated).toBe(true)

    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => {
      expect(result.current.isFetchingMore).toBe(false)
    })

    // After load-more, the LAST page's values win (7, false) — not the first.
    expect(result.current.totalCount).toBe(7)
    expect(result.current.truncated).toBe(false)
  })

  // #3316 item 1 — the hook used to read `total_count` only and drop
  // `filtered_count`, so the component had no post-filter number to render and
  // passed `filteredCount={totalCount}`: "Showing 40 of 40" above 4 rows.
  it('#3316 item 1: surfaces the backend filtered_count separately from totalCount', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      // Pre-filter total is 40; the active filter leaves 4.
      total_count: 40,
      filtered_count: 4,
      truncated: false,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_unlinked_references: () => resp }))

    const { result } = renderHook(() =>
      useUnlinkedReferences(baseParams({ filters: [{ type: 'TodoState', state: 'TODO' }] })),
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.totalCount).toBe(40)
    expect(result.current.filteredCount).toBe(4)
  })

  // #3316 item 2 — `UnlinkedReferences` is mounted for every page and starts
  // collapsed, so the full 20-group page (up to 20 x MAX_BLOCKS_PER_GROUP block
  // rows, fetched + JSON-serialised over IPC) was paid for on every page open
  // for a list nobody had opened. #5422 — a collapsed panel with no filters
  // needs only the counts, which `count_unlinked_references` answers without
  // resolving or grouping a single match.
  it('#5422: a collapsed, unfiltered panel asks for the count only; expanding lists the full page', async () => {
    const countOnly = {
      groups: [],
      next_cursor: null,
      has_more: false,
      total_count: 40,
      filtered_count: 40,
      truncated: true,
    }
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 40,
      filtered_count: 40,
      truncated: true,
    }
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        count_unlinked_references: () => countOnly,
        list_unlinked_references: () => resp,
      }),
    )

    const { result, rerender } = renderHook(
      ({ collapsed }: { collapsed: boolean }) => useUnlinkedReferences(baseParams({ collapsed })),
      { initialProps: { collapsed: true } },
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const callsOf = (cmd: string) => mockedInvoke.mock.calls.filter((c) => c[0] === cmd)
    expect(callsOf('count_unlinked_references')).toEqual([
      [
        'count_unlinked_references',
        { pageId: 'PAGE1', scope: { kind: 'active', space_id: 'SPACE_1' } },
      ],
    ])
    expect(callsOf('list_unlinked_references')).toHaveLength(0)
    expect(result.current.totalCount).toBe(40)
    expect(result.current.filteredCount).toBe(40)
    expect(result.current.truncated).toBe(true)
    expect(result.current.groups).toEqual([])

    // Expanding re-keys the query and pulls the real page size.
    rerender({ collapsed: false })
    await waitFor(() => {
      expect(callsOf('list_unlinked_references')).toHaveLength(1)
    })
    expect(callsOf('list_unlinked_references')).toEqual([
      ['list_unlinked_references', expect.objectContaining({ filters: null, limit: 20 })],
    ])
    expect(callsOf('count_unlinked_references')).toHaveLength(1)
  })

  // #3316 item 2 — a filtered panel's header shows the POST-filter count, which
  // only the list path computes, so a collapsed panel with filters still asks
  // for one group rather than the count.
  it('#3316 item 2: a collapsed panel with filters requests one group, not the count', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 40,
      filtered_count: 4,
      truncated: false,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_unlinked_references: () => resp }))
    const filters = [{ type: 'Contains' as const, query: 'needle' }]

    const { result } = renderHook(() =>
      useUnlinkedReferences(baseParams({ collapsed: true, filters })),
    )
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'list_unlinked_references')).toEqual([
      [
        'list_unlinked_references',
        {
          pageId: 'PAGE1',
          filters,
          sort: null,
          cursor: null,
          limit: 1,
          scope: { kind: 'active', space_id: 'SPACE_1' },
        },
      ],
    ])
    expect(result.current.filteredCount).toBe(4)
  })

  // #3738 note 2 — the counts already survive the `groupLimit` re-key (#3733
  // note 2), but `truncated` did not, so it flipped true → false → true across
  // an expand while the numbers rendered right next to it held steady. It is
  // the same "two adjacent statements about the same fetch disagree" defect the
  // carry was introduced to remove.
  it('#3738 note 2: truncated survives the collapsed→expanded re-key with the counts', async () => {
    const collapsedCount = {
      groups: [],
      next_cursor: null,
      has_more: false,
      total_count: 12,
      filtered_count: 12,
      truncated: true,
    }
    // The expanded fetch never settles, so the new key holds no data at all —
    // exactly the window the carry exists for.
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        count_unlinked_references: () => collapsedCount,
        list_unlinked_references: () => new Promise(() => {}),
      }),
    )

    const { result, rerender } = renderHook(
      ({ collapsed }: { collapsed: boolean }) => useUnlinkedReferences(baseParams({ collapsed })),
      { initialProps: { collapsed: true } },
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.truncated).toBe(true)
    expect(result.current.totalCount).toBe(12)

    rerender({ collapsed: false })

    await waitFor(() => {
      expect(
        mockedInvoke.mock.calls.filter((c) => c[0] === 'list_unlinked_references'),
      ).toHaveLength(1)
    })
    // Mid-re-key: the counts are carried…
    expect(result.current.totalCount).toBe(12)
    expect(result.current.filteredCount).toBe(12)
    // …and so is the flag rendered beside them.
    expect(result.current.truncated).toBe(true)
  })

  // #3738 note 1 — the carry deliberately also spans a FAILED fetch: `data` is
  // `undefined` for an errored key exactly as it is for a pending one. Dropping
  // it would make the whole panel disappear under the click that expanded it.
  it('#3738 note 1: a failed expand keeps the count already known for that identity', async () => {
    const collapsedCount = {
      groups: [],
      next_cursor: null,
      has_more: false,
      total_count: 12,
      filtered_count: 12,
      truncated: false,
    }
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        count_unlinked_references: () => collapsedCount,
        list_unlinked_references: () => {
          throw new Error('expand failed')
        },
      }),
    )

    const { result, rerender } = renderHook(
      ({ collapsed }: { collapsed: boolean }) => useUnlinkedReferences(baseParams({ collapsed })),
      { initialProps: { collapsed: true } },
    )
    await waitFor(() => {
      expect(result.current.totalCount).toBe(12)
    })

    rerender({ collapsed: false })
    await waitFor(() => {
      expect(result.current.isError).toBe(true)
    })

    // The count was never unknown — only the bigger page failed to arrive.
    expect(result.current.totalCount).toBe(12)
    expect(result.current.groups).toHaveLength(0)
  })

  // #3738 note 8 — the optimistic "Link it" removal has to reach EVERY limit
  // variant, so the key it targets is exported without the limit too.
  it('#3738 note 8: exports the limit-free key prefix that matches both variants', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_unlinked_references: () => resp }))

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.queryKeyPrefix).toEqual([
      'unlinkedReferences',
      'SPACE_1',
      'PAGE1',
      [],
      null,
    ])
    // It is exactly the read key minus the trailing group limit, so
    // `setQueriesData` prefix-matching cannot drift from where the hook reads.
    expect(result.current.queryKey).toEqual([...result.current.queryKeyPrefix, 20])
  })

  // The panel stays mounted from page to page, and an edit made on PAGE2
  // invalidates only PAGE2's prefix: returning to PAGE1 must read again, not
  // serve the entry cached before the edit.
  it('returning to a cached page reads its mentions again', async () => {
    let page1Blocks = [{ id: 'B1', content: 'old mention' }]
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_unlinked_references: (args) => {
          const groups =
            args['pageId'] === 'PAGE1' ? [makeGroup('P1', 'Page One', page1Blocks)] : []
          return {
            groups,
            next_cursor: null,
            has_more: false,
            total_count: groups.length,
            filtered_count: groups.length,
            truncated: false,
          }
        },
      }),
    )
    const blockIds = () => result.current.groups.flatMap((g) => g.blocks.map((b) => b.id))

    const { result, rerender } = renderHook(
      ({ pageId }) => useUnlinkedReferences(baseParams({ pageId })),
      { initialProps: { pageId: 'PAGE1' } },
    )
    await waitFor(() => {
      expect(blockIds()).toEqual(['B1'])
    })

    rerender({ pageId: 'PAGE2' })
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.groups).toEqual([])

    page1Blocks = [
      { id: 'B1', content: 'old mention' },
      { id: 'B2', content: 'new mention typed on PAGE2' },
    ]
    rerender({ pageId: 'PAGE1' })

    await waitFor(() => {
      expect(blockIds()).toEqual(['B1', 'B2'])
    })
  })

  // #3316 item 2 (b) — `pageId` is part of the query key, so a session that
  // visits N pages leaves N observer-less cache entries; each must be collectable.
  it('#3316 item 2: per-pageId entries have a finite gcTime', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_unlinked_references: () => resp }))

    const { result } = renderHook(() => useUnlinkedReferences(baseParams()))
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const entry = queryClient.getQueryCache().find({ queryKey: result.current.queryKey })
    expect(entry).toBeDefined()
    expect(entry?.gcTime).toBe(5 * 60 * 1000)
    expect(entry?.gcTime).toBeLessThan(Number.POSITIVE_INFINITY)
  })
})

// #5415 — the unlinked-reference query carries the active space; with none
// known it resolves to an empty page without dispatching.
describe('useUnlinkedReferences — no active space', () => {
  it('resolves empty without an IPC', async () => {
    mockedInvoke.mockImplementation(mockInvokeCommands({}))
    const { result } = renderHook(() => useUnlinkedReferences(baseParams({ spaceId: null })))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.groups).toEqual([])
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})
