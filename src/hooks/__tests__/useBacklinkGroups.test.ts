/**
 * Tests for useBacklinkGroups — the TanStack `useInfiniteQuery`-backed grouped
 * backlink read hook (#2597).
 *
 * Validates parity with the old `LinkedReferences.fetchGroups` state machine:
 *  - happy path (first page: groups, totalCount, has_more)
 *  - load-more (appends + merges by page_id; totalCount stays first-page value)
 *  - error path (isError true, no throw to the caller)
 *  - invalidationKey change triggers a refetch (F-39)
 *
 * The client is passed explicitly to `useInfiniteQuery` inside the hook, so no
 * `QueryClientProvider` wrapper is needed here.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useBacklinkGroups, type UseBacklinkGroupsParams } from '@/hooks/useBacklinkGroups'
import { queryClient } from '@/lib/query-client'

// #3332 — no per-file `vi.mock('@tauri-apps/api/core', …)`. That replaced the
// module wholesale, so `strictInvokeFallback` never installed and any IPC this
// file did not model resolved `undefined` → `{ status: 'ok' }` → SUCCESS. The
// shared strict mock from `src/test-setup.ts` stays in place; stubs below are
// keyed by COMMAND NAME, so an unmodelled command fails the test by name.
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

function baseParams(overrides: Partial<UseBacklinkGroupsParams> = {}): UseBacklinkGroupsParams {
  return {
    targetId: 'PAGE1',
    filters: [],
    sort: null,
    spaceId: 'SPACE_1',
    invalidationKey: 0,
    kind: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  // The client is a module singleton — clear cached
  // pages between tests so each case starts fresh.
  queryClient.clear()
})

describe('useBacklinkGroups', () => {
  it('happy path: returns first-page groups, totalCount and hasMore', async () => {
    const resp = {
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
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_backlinks_grouped: () => resp }))

    const { result } = renderHook(() => useBacklinkGroups(baseParams()))

    expect(result.current.loading).toBe(true)

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.groups).toHaveLength(2)
    expect(result.current.groups[0]?.page_id).toBe('P1')
    expect(result.current.groups[1]?.page_id).toBe('P2')
    expect(result.current.totalCount).toBe(5)
    expect(result.current.hasMore).toBe(true)
    expect(result.current.isError).toBe(false)
  })

  it('load-more: appends + merges by page_id, totalCount stays first-page value', async () => {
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
    // Page 2 repeats P1 (blocks must merge) and adds P3. total_count 0 mirrors
    // the backend's non-first-page contract (#2201 item 1b).
    const page2 = {
      groups: [
        makeGroup('P1', 'Page One', [{ id: 'B3', content: 'block 3' }]),
        makeGroup('P3', 'Page Three', [{ id: 'B4', content: 'block 4' }]),
      ],
      next_cursor: null,
      has_more: false,
      total_count: 0,
      filtered_count: 0,
      truncated: false,
    }
    let callCount = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_backlinks_grouped: () => {
          callCount++
          return callCount === 1 ? page1 : page2
        },
      }),
    )

    const { result } = renderHook(() => useBacklinkGroups(baseParams()))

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

    // totalCount keeps the FIRST page's value (never clobbered to 0).
    expect(result.current.totalCount).toBe(5)
    expect(result.current.hasMore).toBe(false)

    // Load-more issued a fetch with the first page's cursor.
    expect(mockedInvoke).toHaveBeenCalledWith(
      'list_backlinks_grouped',
      expect.objectContaining({ cursor: 'cursor_page2' }),
    )
  })

  it('error path: isError true, no throw to the caller', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_backlinks_grouped: () => {
          throw new Error('network failure')
        },
      }),
    )

    const { result } = renderHook(() => useBacklinkGroups(baseParams()))

    await waitFor(() => {
      expect(result.current.isError).toBe(true)
    })

    // The failure surfaces via isError; the hook never throws and groups stay
    // empty with a zero total.
    expect(result.current.groups).toHaveLength(0)
    expect(result.current.totalCount).toBe(0)
    expect(result.current.loading).toBe(false)
  })

  it('invalidationKey change triggers a refetch (F-39)', async () => {
    const resp = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: null,
      has_more: false,
      total_count: 1,
      filtered_count: 1,
      truncated: false,
    }
    mockedInvoke.mockImplementation(mockInvokeCommands({ list_backlinks_grouped: () => resp }))

    const { result, rerender } = renderHook(
      ({ invalidationKey }) => useBacklinkGroups(baseParams({ invalidationKey })),
      { initialProps: { invalidationKey: 0 } },
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    const callsBefore = mockedInvoke.mock.calls.filter(
      (c) => c[0] === 'list_backlinks_grouped',
    ).length
    expect(callsBefore).toBeGreaterThanOrEqual(1)

    // Bumping invalidationKey invalidates the prefix -> a refetch.
    rerender({ invalidationKey: 1 })

    await waitFor(() => {
      const callsAfter = mockedInvoke.mock.calls.filter(
        (c) => c[0] === 'list_backlinks_grouped',
      ).length
      expect(callsAfter).toBeGreaterThan(callsBefore)
    })
  })

  // #4962 — the F-39 test above asserts only that a second IPC fires, which was
  // just as true when the counter sat in the query key. This pins the
  // difference: the refetch happens IN PLACE, so a TODO ticked on some other
  // page no longer drops the panel to a skeleton and loses its Load-more pages.
  it('#4962: an invalidationKey bump refetches in place, keeping the loaded pages', async () => {
    const page1 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 3,
      filtered_count: 3,
      truncated: false,
    }
    const page2 = {
      groups: [makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }])],
      next_cursor: null,
      has_more: false,
      total_count: 0,
      filtered_count: 0,
      truncated: false,
    }
    // The refetch the bump triggers is parked, so the assertions below run while
    // it is IN FLIGHT — the exact window the old re-key painted a skeleton in.
    const parked = deferred<typeof page1>()
    let calls = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_backlinks_grouped: (args) => {
          calls++
          if (calls === 3) return parked.promise
          return args['cursor'] == null ? page1 : page2
        },
      }),
    )

    const { result, rerender } = renderHook(
      ({ invalidationKey }) => useBacklinkGroups(baseParams({ invalidationKey })),
      { initialProps: { invalidationKey: 0 } },
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => {
      expect(result.current.isFetchingMore).toBe(false)
    })
    expect(result.current.groups.map((g) => g.page_id)).toEqual(['P1', 'P2'])
    expect(calls).toBe(2)

    rerender({ invalidationKey: 1 })

    // The bump does refetch ...
    await waitFor(() => {
      expect(calls).toBeGreaterThanOrEqual(3)
    })
    // ... but in place: no skeleton, both loaded pages and the header count
    // still on screen while the refetch is in flight.
    expect(result.current.loading).toBe(false)
    expect(result.current.groups.map((g) => g.page_id)).toEqual(['P1', 'P2'])
    expect(result.current.totalCount).toBe(3)

    await act(async () => {
      parked.resolve(page1)
    })
    await waitFor(() => {
      expect(result.current.groups.map((g) => g.page_id)).toEqual(['P1', 'P2'])
    })
  })

  // The panel stays mounted from page to page, and a link to PAGE1 typed on
  // PAGE2 invalidates only PAGE2's prefix: returning to PAGE1 must read again,
  // not serve the entry cached before the link existed.
  it('returning to a cached target reads its backlinks again', async () => {
    let page1Blocks = [{ id: 'B1', content: 'old link' }]
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_backlinks_grouped: (args) => {
          const groups =
            args['blockId'] === 'PAGE1' ? [makeGroup('P1', 'Page One', page1Blocks)] : []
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
      ({ targetId }) => useBacklinkGroups(baseParams({ targetId })),
      { initialProps: { targetId: 'PAGE1' } },
    )
    await waitFor(() => {
      expect(blockIds()).toEqual(['B1'])
    })

    rerender({ targetId: 'PAGE2' })
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.groups).toEqual([])

    page1Blocks = [
      { id: 'B1', content: 'old link' },
      { id: 'B2', content: 'new link typed on PAGE2' },
    ]
    rerender({ targetId: 'PAGE1' })

    await waitFor(() => {
      expect(blockIds()).toEqual(['B1', 'B2'])
    })
  })

  // #3316 item 1 — the hook read `total_count` only and dropped the backend's
  // `filtered_count`, so `LinkedReferences` had nothing to pass but
  // `filteredCount={totalCount}` and the "Showing N of M backlinks" line could
  // never show two different numbers. Both counts are first-page-only: the
  // backend zeroes them on every subsequent page.
  it('#3316 item 1: surfaces filtered_count separately, from the FIRST page', async () => {
    const page1 = {
      groups: [makeGroup('P1', 'Page One', [{ id: 'B1', content: 'block 1' }])],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: 40,
      filtered_count: 4,
      truncated: false,
    }
    // Non-first pages report 0/0 by design — the merged view must keep the
    // first page's numbers, not adopt the zeroes.
    const page2 = {
      groups: [makeGroup('P2', 'Page Two', [{ id: 'B2', content: 'block 2' }])],
      next_cursor: null,
      has_more: false,
      total_count: 0,
      filtered_count: 0,
      truncated: false,
    }
    let callCount = 0
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_backlinks_grouped: () => {
          callCount++
          return callCount === 1 ? page1 : page2
        },
      }),
    )

    const { result } = renderHook(() =>
      useBacklinkGroups(baseParams({ filters: [{ type: 'TodoState', state: 'TODO' }] })),
    )
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.totalCount).toBe(40)
    expect(result.current.filteredCount).toBe(4)

    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => {
      expect(result.current.isFetchingMore).toBe(false)
    })

    expect(result.current.totalCount).toBe(40)
    expect(result.current.filteredCount).toBe(4)
  })
})

// #5415 — the grouped-backlink query carries the active space; with none
// known it resolves to an empty page without dispatching.
describe('useBacklinkGroups — no active space', () => {
  it('resolves empty without an IPC', async () => {
    mockedInvoke.mockImplementation(mockInvokeCommands({}))
    const { result } = renderHook(() => useBacklinkGroups(baseParams({ spaceId: null })))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.groups).toEqual([])
    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})
