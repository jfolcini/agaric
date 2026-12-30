/**
 * Tests for usePageBrowserData — the data-fetch orchestration extracted
 * from `PageBrowser`. Covers the v2-cursor recovery retry, the
 * `InvalidFilter`-coded suppressed toast, the retained `displayTotalCount`
 * (adopt-first-page / ignore-cursor-null / reset-on-basis-change), and
 * the delete-decrement interceptor.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, StrictMode, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { invalidatePageBrowserData } from '@/hooks/derived-caches'
import { usePageBrowserData } from '@/hooks/usePageBrowserData'
import type { SortOption } from '@/hooks/usePageBrowserSort'
import type { BlockRow, FilterPrimitive, PageWithMetadataRow } from '@/lib/bindings'

type DeleteSetter = (updater: (prev: BlockRow[]) => BlockRow[]) => void

const deleteAdapter = vi.hoisted(() => ({
  setPages: null as DeleteSetter | null,
  onRestored: null as ((pageId: string) => void) | null,
}))

vi.mock('@/hooks/usePageDelete', () => ({
  usePageDelete: (setPages: DeleteSetter, onRestored: (pageId: string) => void) => {
    deleteAdapter.setPages = setPages
    deleteAdapter.onRestored = onRestored
    return {
      deletingId: null,
      setDeleteTarget: vi.fn(),
      confirmDialogProps: null,
    }
  },
}))

// `usePageBrowserData` calls `commands.listPagesWithMetadata`
// from `@/lib/bindings` directly. The spy now sees the real wire arguments
// `(filter, cursor, limit)` rather than the wrapper's params object, and the
// shim wraps a fulfilment in the `{ status: 'ok', data }` envelope `unwrap`
// expects.
const mockedList = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listPagesWithMetadata: (...args: unknown[]) =>
        mockedList(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})
const mockedToastError = vi.mocked(toast.error)

function page(id: string): PageWithMetadataRow {
  return { id, content: id, block_type: 'page' } as unknown as PageWithMetadataRow
}

function resp(
  items: PageWithMetadataRow[],
  opts: { cursor?: string | null; hasMore?: boolean; total?: number | null } = {},
) {
  return {
    items,
    next_cursor: opts.cursor ?? null,
    has_more: opts.hasMore ?? false,
    total_count: opts.total ?? null,
  }
}

const BASE: {
  currentSpaceId: string | null
  spaceIsReady: boolean
  sortOption: SortOption
  wireFilters: FilterPrimitive[]
  wireFiltersKey: string
  searching: boolean
} = {
  currentSpaceId: 'SPACE_A',
  spaceIsReady: true,
  sortOption: 'created',
  wireFilters: [],
  wireFiltersKey: '[]',
  searching: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  deleteAdapter.setPages = null
  deleteAdapter.onRestored = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe('usePageBrowserData', () => {
  it('reports the list as all loaded only once its last page is in', async () => {
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 2 }))
      .mockResolvedValueOnce(resp([page('B')], { hasMore: false }))

    const { result } = renderHook(() => usePageBrowserData(BASE))
    expect(result.current.allLoaded).toBe(false)
    await waitFor(() => expect(result.current.pages).toHaveLength(1))
    expect(result.current.allLoaded).toBe(false)

    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => expect(result.current.pages).toHaveLength(2))
    expect(result.current.allLoaded).toBe(true)
  })

  it('asks for 50 pages at a time, and for 100 while the search field holds text', async () => {
    mockedList.mockResolvedValue(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 900 }))
    const { result, rerender } = renderHook(usePageBrowserData, { initialProps: BASE })
    await waitFor(() => expect(result.current.pages).toHaveLength(1))

    rerender({ ...BASE, searching: true })
    await act(async () => result.current.loadMore())
    await waitFor(() => expect(result.current.pages).toHaveLength(2))

    // Typing alone reads nothing again: the pages at hand are searched at once.
    expect(mockedList.mock.calls.map(([, cursor, limit]) => [cursor, limit])).toEqual([
      [null, 50],
      ['CUR', 100],
    ])
  })

  it('retries the IPC without a cursor on a RequiresRefresh-coded validation error', async () => {
    // First page resolves; the cursor page rejects with RequiresRefresh,
    // then the cursorless retry resolves.
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 2 }))
      .mockRejectedValueOnce({ kind: 'validation', code: 'RequiresRefresh', message: 'v1 cursor' })
      .mockResolvedValueOnce(resp([page('B')], { hasMore: false }))

    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.pages.length).toBe(1))

    await act(async () => {
      result.current.loadMore()
    })

    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(3))
    // The third (recovery) call carries no cursor. On the generated binding
    // the cursor is the second positional argument, sent as an explicit
    // `null` when absent.
    expect(mockedList.mock.calls[2]?.[1]).toBeNull()
    // …and the second (rejected) call is the one that DID carry it, so the
    // assertion above can't pass vacuously.
    expect(mockedList.mock.calls[1]?.[1]).toBe('CUR')
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('surfaces the invalid-filter toast and suppresses the generic loadFailed card', async () => {
    mockedList.mockRejectedValueOnce({
      kind: 'validation',
      code: 'InvalidFilter',
      message: 'bad chip',
    })

    const { result } = renderHook(() => usePageBrowserData(BASE))

    // Exactly one report — the specific invalidFilter toast; the suppressed
    // (cancelled-shaped) re-throw keeps `isError`, the generic card, off.
    await waitFor(() => expect(mockedToastError).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.isError).toBe(false)
  })

  it('retains the first-page total across a cursor page returning null', async () => {
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 42 }))
      .mockResolvedValueOnce(resp([page('B')], { hasMore: false, total: null }))

    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.displayTotalCount).toBe(42))

    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => expect(result.current.pages.length).toBe(2))
    // The cursor page's null total must NOT blank the retained value.
    expect(result.current.displayTotalCount).toBe(42)
  })

  it('resets the retained total when the query basis changes', async () => {
    mockedList.mockResolvedValue(resp([page('A')], { total: 7 }))
    const { result, rerender } = renderHook((props) => usePageBrowserData(props), {
      initialProps: BASE,
    })
    await waitFor(() => expect(result.current.displayTotalCount).toBe(7))

    mockedList.mockResolvedValue(resp([page('Z')], { total: 3 }))
    rerender({ ...BASE, sortOption: 'alphabetical' })
    // Reset fires synchronously on the basis change, then re-adopts the
    // new first-page total once the refetch settles.
    await waitFor(() => expect(result.current.displayTotalCount).toBe(3))
  })

  it('re-shows the retained total when the basis changes but the total is unchanged (#2634)', async () => {
    // A sort switch re-keys and refetches, but never changes the count. With
    // `totalCount` derived from `data` and `keepPreviousData` keeping `data`
    // defined, the value never transitions — so the adopt effect must key on the
    // fetch settling, not on the number, or the reset-then-never-re-adopt would
    // permanently hide the chip.
    mockedList.mockResolvedValue(resp([page('A')], { total: 7 }))
    const { result, rerender } = renderHook((props) => usePageBrowserData(props), {
      initialProps: BASE,
    })
    await waitFor(() => expect(result.current.displayTotalCount).toBe(7))

    rerender({ ...BASE, sortOption: 'alphabetical' })
    // Blanks briefly on the basis change, then re-adopts the same total (7) once
    // the refetch settles — the chip must not vanish.
    await waitFor(() => expect(result.current.displayTotalCount).toBe(7))
  })

  it('removes a deleted row and decrements the total once under StrictMode', async () => {
    mockedList.mockResolvedValueOnce(resp([page('A'), page('B')], { total: 2 }))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children)
    const { result } = renderHook(() => usePageBrowserData(BASE), { wrapper })
    await waitFor(() => expect(result.current.displayTotalCount).toBe(2))

    act(() => {
      deleteAdapter.setPages?.((rows) => rows.filter((row) => row.id !== 'A'))
    })

    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['B']))
    expect(result.current.displayTotalCount).toBe(1)
  })

  it('reconciles a decremented total from page 1 after a two-page Undo refetch', async () => {
    mockedList
      // Initial two-page query: only page 1 owns the authoritative total.
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 2 }))
      .mockResolvedValueOnce(resp([page('B')], { total: null }))
      // Undo refetches every loaded page; the final cursor page is null again.
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'CUR', hasMore: true, total: 2 }))
      .mockResolvedValueOnce(resp([page('B')], { total: null }))
    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.displayTotalCount).toBe(2))

    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A', 'B']))

    act(() => {
      deleteAdapter.setPages?.((rows) => rows.filter((row) => row.id !== 'A'))
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['B']))
    expect(result.current.displayTotalCount).toBe(1)

    act(() => {
      deleteAdapter.onRestored?.('A')
    })

    await waitFor(() => {
      expect(result.current.pages.map((row) => row.id)).toEqual(['A', 'B'])
      expect(result.current.displayTotalCount).toBe(2)
    })
    expect(mockedList).toHaveBeenCalledTimes(4)
  })

  it('does not let a slower concurrent reload overwrite a newer total', async () => {
    let resolveOlder: ((value: ReturnType<typeof resp>) => void) | undefined
    let resolveNewer: ((value: ReturnType<typeof resp>) => void) | undefined
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { total: 1 }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewer = resolve
          }),
      )
    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.displayTotalCount).toBe(1))

    act(() => {
      deleteAdapter.onRestored?.('A')
    })
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(2))
    act(() => {
      deleteAdapter.onRestored?.('A')
    })
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(3))

    await act(async () => {
      resolveNewer?.(resp([page('A')], { total: 3 }))
    })
    await waitFor(() => expect(result.current.displayTotalCount).toBe(3))

    await act(async () => {
      resolveOlder?.(resp([page('A')], { total: 99 }))
    })
    expect(result.current.displayTotalCount).toBe(3)
  })

  it('keeps the optimistic decrement when the post-Undo refetch fails', async () => {
    mockedList
      .mockResolvedValueOnce(resp([page('A'), page('B')], { total: 2 }))
      .mockRejectedValueOnce(new Error('reload failed'))
    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.displayTotalCount).toBe(2))

    act(() => {
      deleteAdapter.setPages?.((rows) => rows.filter((row) => row.id !== 'A'))
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['B']))
    expect(result.current.displayTotalCount).toBe(1)

    act(() => {
      deleteAdapter.onRestored?.('A')
    })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(mockedList).toHaveBeenCalledTimes(2)
    expect(result.current.pages.map((row) => row.id)).toEqual(['B'])
    expect(result.current.displayTotalCount).toBe(1)
  })

  // A synced peer or an MCP agent creates a page while the Pages view is open.
  it('invalidatePageBrowserData refetches every loaded page from page 1', async () => {
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'C1', hasMore: true, total: 2 }))
      .mockResolvedValueOnce(resp([page('B')]))
      .mockResolvedValueOnce(
        resp([page('NEW'), page('A')], { cursor: 'C2', hasMore: true, total: 3 }),
      )
      .mockResolvedValueOnce(resp([page('B')]))
    const { result } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A']))
    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A', 'B']))

    act(() => {
      invalidatePageBrowserData()
    })

    await waitFor(() =>
      expect(result.current.pages.map((row) => row.id)).toEqual(['NEW', 'A', 'B']),
    )
    expect(result.current.displayTotalCount).toBe(3)
    expect(mockedList).toHaveBeenCalledTimes(4)
    // From page 1, then on the cursor the fresh first page handed back.
    expect(mockedList.mock.calls[2]?.[1]).toBeNull()
    expect(mockedList.mock.calls[3]?.[1]).toBe('C2')
  })

  /** Load pages A then B over two calls, then unmount the view. */
  async function loadTwoPagesAndLeave(): Promise<void> {
    mockedList
      .mockResolvedValueOnce(resp([page('A')], { cursor: 'C1', hasMore: true, total: 2 }))
      .mockResolvedValueOnce(resp([page('B')]))
    const { result, unmount } = renderHook(() => usePageBrowserData(BASE))
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A']))
    await act(async () => {
      result.current.loadMore()
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A', 'B']))
    unmount()
    mockedList.mockClear()
  }

  // Returning to the Pages view when nothing changed.
  it('a remount with no write since the last fetch sends no list call', async () => {
    await loadTwoPagesAndLeave()

    const { result } = renderHook(() => usePageBrowserData(BASE))

    expect(result.current.pages.map((row) => row.id)).toEqual(['A', 'B'])
    expect(result.current.loading).toBe(false)
    expect(mockedList).not.toHaveBeenCalled()
  })

  it('a remount after a write while unmounted refetches every loaded page', async () => {
    await loadTwoPagesAndLeave()
    invalidatePageBrowserData()
    mockedList
      .mockResolvedValueOnce(
        resp([page('NEW'), page('A')], { cursor: 'C2', hasMore: true, total: 3 }),
      )
      .mockResolvedValueOnce(resp([page('B')]))

    const { result } = renderHook(() => usePageBrowserData(BASE))

    await waitFor(() =>
      expect(result.current.pages.map((row) => row.id)).toEqual(['NEW', 'A', 'B']),
    )
    expect(mockedList).toHaveBeenCalledTimes(2)
    expect(mockedList.mock.calls[0]?.[1]).toBeNull()
    expect(mockedList.mock.calls[1]?.[1]).toBe('C2')
  })

  // Every page open moves "Last opened" without marking the list
  // stale, so that sort refetches on every return.
  it('a remount under Last opened refetches with no write since the last fetch', async () => {
    const lastOpened = { ...BASE, sortOption: 'recent' as const }
    mockedList.mockResolvedValueOnce(resp([page('A')]))
    const first = renderHook(() => usePageBrowserData(lastOpened))
    await waitFor(() => expect(first.result.current.pages.map((row) => row.id)).toEqual(['A']))
    first.unmount()
    mockedList.mockClear()
    mockedList.mockResolvedValueOnce(resp([page('B'), page('A')]))

    const { result } = renderHook(() => usePageBrowserData(lastOpened))

    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['B', 'A']))
    expect(mockedList).toHaveBeenCalledTimes(1)
    expect(mockedList.mock.calls[0]?.[0]).toMatchObject({ sort: 'last-opened' })
  })

  it('switching back to an already-fetched sort refetches it', async () => {
    mockedList.mockResolvedValueOnce(resp([page('A')]))
    const { result, rerender } = renderHook((props) => usePageBrowserData(props), {
      initialProps: BASE,
    })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A']))
    mockedList.mockResolvedValueOnce(resp([page('Z')]))
    rerender({ ...BASE, sortOption: 'alphabetical' })
    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['Z']))

    mockedList.mockResolvedValueOnce(resp([page('A2')]))
    rerender(BASE)

    await waitFor(() => expect(result.current.pages.map((row) => row.id)).toEqual(['A2']))
    expect(mockedList).toHaveBeenCalledTimes(3)
  })
})
