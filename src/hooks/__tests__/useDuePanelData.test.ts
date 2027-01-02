/**
 * Tests for useDuePanelData hook.
 *
 * Validates:
 *  - Fetches blocks on mount
 *  - Returns loading state during fetch
 *  - Resolves page titles via batchResolve
 *  - Re-fetches when date changes
 *  - Reads every open task when isToday, and none otherwise
 *  - Fetches projected entries
 *  - loadMore fetches next page with cursor
 *  - Handles fetch errors gracefully
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `listBlocks` / `batchResolve` / `queryByProperty` retired their
// hand-written wrappers; the hook calls `commands.*` and unwraps the `Result`
// envelope, so the spies resolve raw data and the mock wraps it.
const { mockedListBlocks, mockedBatchResolve, mockedQueryByProperty, mockedListProjectedAgenda } =
  vi.hoisted(() => ({
    mockedListBlocks: vi.fn(),
    mockedBatchResolve: vi.fn(),
    mockedQueryByProperty: vi.fn(),
    mockedListProjectedAgenda: vi.fn(),
  }))
// The template pages are read by the same command; these tests queue the answers of the tasks.
vi.mock('@/lib/template-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/template-utils')>()),
  loadTemplatePageIds: vi.fn(async () => new Set()),
}))

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listBlocks: (...args: unknown[]) =>
        mockedListBlocks(...args).then((data: unknown) => ({ status: 'ok', data })),
      batchResolve: (...args: unknown[]) =>
        mockedBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
      queryByProperty: (...args: unknown[]) =>
        mockedQueryByProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      listProjectedAgenda: (...args: unknown[]) =>
        mockedListProjectedAgenda(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

let mockInvalidationKey = 0
vi.mock('@/hooks/useBlockPropertyEvents', () => ({
  useBlockPropertyEvents: vi.fn(() => ({ invalidationKey: mockInvalidationKey })),
}))

// The projected-agenda failure toast must not fire after unmount.
vi.mock('@/lib/notify', () => ({
  notify: Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    promise: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
  }),
}))

import { makeBlock } from '@/__tests__/fixtures'
import { seedAgendaListBlocks } from '@/__tests__/mocks/agenda-list-blocks'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { clearProjectedCache, useDuePanelData } from '@/hooks/useDuePanelData'
import type { BlockRow, PageResponse, ResolvedBlock } from '@/lib/bindings'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedUseBlockPropertyEvents = vi.mocked(useBlockPropertyEvents)
const mockedNotifyError = vi.mocked(notify.error)

const emptyResponse = {
  items: [],
  next_cursor: null,
  has_more: false,
  total_count: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  clearProjectedCache()
  mockInvalidationKey = 0
  // The agenda fetch requires an active space (`listBlocksForAgenda`
  // short-circuits to empty otherwise). Seed one so the existing fetch tests
  // exercise the real listBlocks path.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  // Titles a test resolves are written back to the shared cache.
  useResolveStore.setState({ cache: new Map(), version: 0 })
  mockedListBlocks.mockResolvedValue(emptyResponse)
  mockedBatchResolve.mockResolvedValue([])
  mockedListProjectedAgenda.mockResolvedValue({
    items: [],
    next_cursor: null,
    has_more: false,
    total_count: null,
  })
  mockedQueryByProperty.mockResolvedValue(emptyResponse)
  // Freeze Date only (not setTimeout/setInterval — waitFor and
  // renderHook rely on real timers). Prevents midnight-boundary flakes
  // where the test's `new Date()` crosses a day boundary mid-assertion.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 3, 15, 12))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useDuePanelData', () => {
  it('fetches blocks on mount', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.blocks).toHaveLength(1)
    })
    expect(mockedListBlocks).toHaveBeenCalledWith(expect.objectContaining({ date: '2025-06-15' }), {
      kind: 'active',
      space_id: 'SPACE_1',
    })
  })

  it('renders no blocks without calling listBlocks when there is no active space (#2248)', async () => {
    // `listBlocks` has no cross-space form; with no active space the agenda
    // fetch short-circuits to empty rather than dispatching.
    useSpaceStore.setState({ currentSpaceId: null })
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.blocks).toHaveLength(0)
    expect(mockedListBlocks).not.toHaveBeenCalled()
  })

  it('is unread until the rows of its own day are in, a refused read included', async () => {
    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2025-06-15' },
    })
    expect(result.current.unread).toBe(true)
    await waitFor(() => expect(result.current.unread).toBe(false))

    mockedListBlocks.mockRejectedValue(new Error('refused'))
    rerender({ date: '2025-06-16' })
    expect(result.current.unread).toBe(true)
    await waitFor(() => expect(result.current.unread).toBe(false))
  })

  it('returns loading=true during fetch', async () => {
    let resolveBlocks!: (v: unknown) => void
    const pendingBlocks = new Promise((r) => {
      resolveBlocks = r
    })
    mockedListBlocks.mockReturnValue(pendingBlocks as Promise<PageResponse<BlockRow>>)

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    // Initially loading
    expect(result.current.loading).toBe(true)

    await act(async () => {
      resolveBlocks({ items: [], next_cursor: null, has_more: false, total_count: null })
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
  })

  it('resolves page titles via batchResolve', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Resolved Title', block_type: 'page', deleted: false },
    ])

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.pageTitles.get('PAGE1')).toBe('Resolved Title')
    })
    expect(mockedBatchResolve).toHaveBeenCalledTimes(1)
    expect(mockedBatchResolve).toHaveBeenCalledWith(['PAGE1'], {
      kind: 'active',
      space_id: 'SPACE_1',
    })
  })

  it('takes a page title the resolve store holds without calling batchResolve (#5439)', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    useResolveStore.getState().batchSet([{ id: 'PAGE1', title: 'Cached Title', deleted: false }])

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.pageTitles.get('PAGE1')).toBe('Cached Title')
    })
    expect(mockedBatchResolve).toHaveBeenCalledTimes(0)
  })

  it('re-fetches when date changes', async () => {
    mockedListBlocks.mockResolvedValue(emptyResponse)

    const { rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2025-06-15' },
    })

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2025-06-15' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })

    mockedListBlocks.mockClear()

    rerender({ date: '2025-06-16' })

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2025-06-16' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })
  })

  it('reads no open tasks for a day other than today', async () => {
    renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalled()
    })

    expect(mockedQueryByProperty).not.toHaveBeenCalled()
  })

  it('fetches projected entries on mount', async () => {
    mockedListProjectedAgenda.mockResolvedValue({
      items: [
        {
          block: makeBlock({ id: 'PROJ1', content: 'Projected task' }),
          projected_date: '2025-06-15',
          source: 'due_date',
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.projectedEntries).toHaveLength(1)
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledWith(
      '2025-06-15',
      '2025-06-15',
      null,
      20,
      // Not `expect.anything()`: the scope is the argument that keeps another
      // space's projected recurrences out of this panel, and #4411 moved it
      // from the retired wrapper to the call site, where nothing watched it.
      // The hook's two `queryByProperty` calls carry a scope too and no spec
      // here asserts any of their arguments — same shape, predates #4411, and
      // closing it means writing tests this PR has no business writing.
      { kind: 'active', space_id: 'SPACE_1' },
    )
  })

  it('handles fetch errors gracefully', async () => {
    mockedListBlocks.mockRejectedValue(new Error('network error'))
    mockedListProjectedAgenda.mockRejectedValue(new Error('network error'))

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    // Should still have empty arrays, not throw
    expect(result.current.blocks).toHaveLength(0)
    expect(result.current.projectedEntries).toHaveLength(0)
  })

  it('returns hasMore and loadMore from paginated response', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    })

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.hasMore).toBe(true)
    })

    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B2' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    await act(async () => {
      result.current.loadMore()
    })

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: 'cursor_page2' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })

    // The merged paginated list reads through `blocksRef`
    // (no `blocks` in the deps array). The post-load state must contain
    // BOTH pages' items, in order, to prove the ref is fresh by the time
    // the second `fetchBlocks` runs.
    await waitFor(() => {
      expect(result.current.blocks.map((b) => b.id)).toEqual(['B1', 'B2'])
    })
  })

  // A loadMore (fetchBlocks) that is in flight when the date/source/
  // space/invalidation changes must NOT repopulate the just-cleared list with
  // old-date blocks. The main fetch effect bumps a request token; the stale
  // loadMore captures the old token and discards its result on resolution.
  it('discards an in-flight loadMore result after the date changes (#1531)', async () => {
    // Initial fetch for date A: one block, has_more so loadMore
    // is enabled with a cursor.
    mockedListBlocks.mockResolvedValueOnce({
      items: [makeBlock({ id: 'A1' })],
      next_cursor: 'cursor_A_page2',
      has_more: true,
      total_count: null,
    })

    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2025-06-15' },
    })

    await waitFor(() => {
      expect(result.current.blocks.map((b) => b.id)).toEqual(['A1'])
      expect(result.current.hasMore).toBe(true)
    })

    // The NEXT listBlocks call is the loadMore — hold it deferred so we can
    // resolve it AFTER the date change bumps the request token.
    let resolveStaleLoadMore!: (v: PageResponse<BlockRow>) => void
    mockedListBlocks.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveStaleLoadMore = r
        }) as Promise<PageResponse<BlockRow>>,
    )

    // Fire the loadMore but do NOT resolve it yet.
    act(() => {
      result.current.loadMore()
    })

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: 'cursor_A_page2' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })

    // Navigate to date B. The main effect bumps the request
    // token, clears the list, and refetches. This call resolves immediately
    // with B's blocks.
    mockedListBlocks.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    rerender({ date: '2025-06-16' })

    await waitFor(() => {
      expect(result.current.blocks.map((b) => b.id)).toEqual(['B1'])
    })

    // NOW resolve the stale loadMore with OLD-date (date A) blocks. The guard
    // must discard this: it captured the pre-change token, which no longer
    // matches the bumped current token.
    await act(async () => {
      resolveStaleLoadMore({
        items: [makeBlock({ id: 'A2' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })
      // Flush the microtask chain after the deferred listBlocks resolves so
      // the (discarded) post-await body runs before we assert.
      await Promise.resolve()
    })

    // The stale loadMore's old-date block (A2) must NOT be appended; the list
    // must contain ONLY date B's blocks.
    expect(result.current.blocks.map((b) => b.id)).toEqual(['B1'])
    expect(result.current.blocks.map((b) => b.id)).not.toContain('A2')
  })

  it('a failed read is said of the day shown, and not of one left before it failed', async () => {
    let failLeftDay!: (err: Error) => void
    mockedListBlocks.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failLeftDay = reject)),
    )
    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2025-06-15' },
    })
    mockedListBlocks.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    rerender({ date: '2025-06-16' })
    await waitFor(() => expect(result.current.blocks.map((b) => b.id)).toEqual(['B1']))

    await act(async () => failLeftDay(new Error('disk I/O error')))
    expect(result.current.readFailed).toBe(false)

    mockedListBlocks.mockRejectedValueOnce(new Error('disk I/O error'))
    rerender({ date: '2025-06-17' })
    await waitFor(() => expect(result.current.readFailed).toBe(true))
  })

  it('filters out blocks with empty content', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [
        makeBlock({ id: 'B1', content: 'real task' }),
        makeBlock({ id: 'B2', content: null }),
        makeBlock({ id: 'B3', content: '' }),
        makeBlock({ id: 'B4', content: '   ' }),
        makeBlock({ id: 'B5', content: 'another task' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.blocks).toHaveLength(2)
    })
    expect(result.current.blocks[0]?.id).toBe('B1')
    expect(result.current.blocks[1]?.id).toBe('B5')
  })

  // Agenda and Completed must never show the same block. DonePanel
  // owns DONE, so a task both due today and completed today must leave the
  // agenda blocks AND the post-filter `totalCount` the header renders.
  //
  // Driven through the tauri-mock's real `list_blocks` (invariant 1: assert a
  // re-queried effect, not a call shape), so the DONE row is dropped by a
  // handler that HONOURS `excludeTodoStates` — the same knob the backend
  // reads. A canned response would answer the same rows however the hook
  // asked, and would still be green with the filter removed entirely.
  it('drops DONE and CANCELLED blocks from the fetched list (#5074)', async () => {
    seedAgendaListBlocks(mockedListBlocks, 'SPACE_1', [
      makeBlock({ id: 'B1', todo_state: 'TODO', content: 'still open', due_date: '2025-06-15' }),
      makeBlock({
        id: 'B2',
        todo_state: 'DONE',
        content: 'due today, done today',
        due_date: '2025-06-15',
      }),
      makeBlock({
        id: 'B3',
        todo_state: 'CANCELLED',
        content: 'cancelled, closed too',
        due_date: '2025-06-15',
      }),
    ])

    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.blocks).toHaveLength(1)
    })
    expect(result.current.blocks.map((b) => b.id)).toEqual(['B1'])
  })

  it('re-fetches blocks when invalidationKey changes', async () => {
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1', todo_state: 'TODO' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result, rerender } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.blocks).toHaveLength(1)
    })

    // Clear and prepare updated response (block now DOING)
    mockedListBlocks.mockClear()
    mockedListBlocks.mockResolvedValue({
      items: [makeBlock({ id: 'B1', todo_state: 'DOING' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    // Simulate property change event by bumping invalidationKey
    mockInvalidationKey = 1
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 1 })
    rerender()

    await waitFor(() => {
      expect(mockedListBlocks).toHaveBeenCalled()
    })

    await waitFor(() => {
      expect(result.current.blocks[0]?.todo_state).toBe('DOING')
    })
  })

  it('keeps the day rows while a property change reads them again', async () => {
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 0 })
    mockedListBlocks.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result, rerender } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.blocks.map((b) => b.id)).toEqual(['B1'])
    })

    mockedListBlocks.mockReturnValue(new Promise(() => {}) as Promise<PageResponse<BlockRow>>)
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 1 })
    rerender()

    await waitFor(() => expect(mockedListBlocks).toHaveBeenCalledTimes(2))
    expect(result.current.loading).toBe(false)
    expect(result.current.blocks.map((b) => b.id)).toEqual(['B1'])
  })

  it('a text change reads every page loaded again, and the projected entries, without loading', async () => {
    let edited = ''
    mockedListBlocks.mockImplementation(async ({ cursor }: { cursor: string | null }) => ({
      items: [
        makeBlock({ id: cursor ? 'B2' : 'B1', content: `${cursor ? 'two' : 'one'}${edited}` }),
      ],
      next_cursor: cursor ? null : 'P2',
      has_more: cursor === null,
      total_count: null,
    }))
    const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.blocks.map((b) => b.content)).toEqual(['one', 'two']))
    const projections = mockedListProjectedAgenda.mock.calls.length

    edited = ' edited'
    const loads: boolean[] = []
    act(() => recordGraphStructureChange())
    await waitFor(() => {
      loads.push(result.current.loading || result.current.unread)
      expect(result.current.blocks.map((b) => b.content)).toEqual(['one edited', 'two edited'])
    })
    expect(loads).not.toContain(true)
    expect(mockedListProjectedAgenda.mock.calls.length).toBe(projections + 1)
  })

  it('sets loading=true synchronously when the date changes', async () => {
    // First render: return blocks so loading settles to false
    mockedListBlocks.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2025-06-15' },
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.blocks).toHaveLength(1)
    })

    // Mock listBlocks to return a never-resolving promise so we can observe
    // the intermediate synchronous state before the async fetch completes.
    mockedListBlocks.mockReturnValue(new Promise(() => {}) as Promise<PageResponse<BlockRow>>)

    // Change the date — the useEffect should setLoading(true) synchronously
    rerender({ date: '2025-06-16' })

    // On the very next render, loading must be true even though the async
    // doFetch hasn't run yet. This prevents the panel from disappearing.
    expect(result.current.loading).toBe(true)
    // The old day's rows are not the new day's.
    expect(result.current.blocks).toEqual([])
  })

  it('includes ULID refs from block content in batchResolve call', async () => {
    const ULID_A = '01ABCDEFGHJKLMNPQRSTUVWXYZ'
    const ULID_B = '01ZYXWVUTSRQPNMLKJHGFEDCBA'

    mockedListBlocks.mockResolvedValue({
      items: [
        makeBlock({
          id: 'B1',
          parent_id: 'PAGE1',
          page_id: 'PAGE1',
          content: `Link to [[${ULID_A}]] and tag #[${ULID_B}]`,
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Parent Page', block_type: 'page', deleted: false },
      { id: ULID_A, title: 'Linked Page', block_type: 'page', deleted: false },
      { id: ULID_B, title: 'Tag Page', block_type: 'page', deleted: false },
    ])

    renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(mockedBatchResolve).toHaveBeenCalled()
    })

    const resolvedIds = mockedBatchResolve.mock.calls[0]?.[0] as string[]
    expect(resolvedIds).toContain('PAGE1')
    expect(resolvedIds).toContain(ULID_A)
    expect(resolvedIds).toContain(ULID_B)
  })

  it('reads every open task, page by page, on today (#7155)', async () => {
    const page = (id: string, next: string | null) => ({
      items: [makeBlock({ id, todo_state: 'TODO', due_date: null, scheduled_date: null })],
      next_cursor: next,
      has_more: next != null,
      total_count: null,
    })
    mockedQueryByProperty
      .mockResolvedValueOnce(page('P1', 'CURSOR2'))
      .mockResolvedValueOnce(page('P2', null))

    const { result } = renderHook(() => useDuePanelData({ date: '2026-04-15' }))

    await waitFor(() => {
      expect(result.current.openTasks.map((b) => b.id)).toEqual(['P1', 'P2'])
    })
    expect(result.current.openTasksLoading).toBe(false)
    expect(mockedQueryByProperty).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: 'todo_state',
        valueTextIn: ['TODO', 'DOING'],
        contentNonEmpty: true,
        cursor: 'CURSOR2',
      }),
      { kind: 'active', space_id: 'SPACE_1' },
    )
  })

  it('reads the open tasks on a later page too, and none on a past one (#7155)', async () => {
    const { rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2026-04-20' },
    })
    await waitFor(() => expect(mockedQueryByProperty).toHaveBeenCalledTimes(1))

    mockedQueryByProperty.mockClear()
    rerender({ date: '2026-04-14' })
    await waitFor(() =>
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2026-04-14' }),
        expect.anything(),
      ),
    )
    expect(mockedQueryByProperty).not.toHaveBeenCalled()
  })

  // A date step clears the shared titles (the day's own read starts over), so the
  // open tasks must resolve theirs again: the panel stays mounted from one later
  // page to the next.
  it("keeps the open tasks' page titles across a step between later pages", async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'OPEN1', page_id: 'POPEN', todo_state: 'TODO', content: 'Open' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'POPEN', title: 'Open page', block_type: 'page', deleted: false },
    ])
    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2026-04-20' },
    })
    await waitFor(() => expect(result.current.pageTitles.get('POPEN')).toBe('Open page'))

    rerender({ date: '2026-04-21' })
    await waitFor(() =>
      expect(mockedListBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2026-04-21' }),
        expect.anything(),
      ),
    )
    await waitFor(() => expect(result.current.pageTitles.get('POPEN')).toBe('Open page'))
  })

  it('open tasks batchResolve includes page ids and content ULIDs', async () => {
    const ULID_REF = '01ABCDEFGHJKLMNPQRSTUVWXYZ'
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({
          id: 'OPEN1',
          page_id: 'POPEN',
          todo_state: 'TODO',
          content: `Open ref [[${ULID_REF}]]`,
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    renderHook(() => useDuePanelData({ date: '2026-04-15' }))

    await waitFor(() => {
      const call = mockedBatchResolve.mock.calls.find(
        (args) => Array.isArray(args[0]) && (args[0] as string[]).includes('POPEN'),
      )
      expect(call?.[0]).toEqual(expect.arrayContaining(['POPEN', ULID_REF]))
    })
  })

  it('logs an open tasks fetch failure via logger.warn and lists none', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const fetchErr = new Error('queryByProperty boom')
    mockedQueryByProperty.mockRejectedValue(fetchErr)

    const { result } = renderHook(() => useDuePanelData({ date: '2026-04-15' }))

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        'useOpenTasks',
        'open tasks fetch failed',
        undefined,
        fetchErr,
      )
    })
    expect(result.current.openTasks).toEqual([])
    warnSpy.mockRestore()
  })

  it('projected batchResolve includes content ULIDs', async () => {
    const ULID_REF = '01ABCDEFGHJKLMNPQRSTUVWXYZ'

    mockedListProjectedAgenda.mockResolvedValue({
      items: [
        {
          block: makeBlock({
            id: 'PROJ1',
            parent_id: 'PPROJ',
            page_id: 'PPROJ',
            content: `Projected ref [[${ULID_REF}]]`,
          }),
          projected_date: '2025-06-15',
          source: 'due_date',
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PPROJ', title: 'Projected Parent', block_type: 'page', deleted: false },
      { id: ULID_REF, title: 'Ref Page', block_type: 'page', deleted: false },
    ])

    renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      const projectedCall = mockedBatchResolve.mock.calls.find(
        (args) => Array.isArray(args[0]) && (args[0] as string[]).includes('PPROJ'),
      )
      expect(projectedCall).toBeDefined()
      const resolvedIds = projectedCall?.[0] as string[]
      expect(resolvedIds).toContain('PPROJ')
      expect(resolvedIds).toContain(ULID_REF)
    })
  })

  it('skips inner agenda catch side-effects after unmount ()', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    // Outer listProjectedAgenda resolves so we enter the .then branch and
    // reach the read of their titles.
    mockedListProjectedAgenda.mockResolvedValue({
      items: [
        {
          block: makeBlock({
            id: 'PROJ1',
            parent_id: 'PPROJ',
            page_id: 'PPROJ',
            content: 'projected task',
          }),
          projected_date: '2025-06-15',
          source: 'due_date',
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    // Hold batchResolve pending so we can unmount before the inner
    // promise of the titles rejects.
    let rejectBatch!: (e: unknown) => void
    mockedBatchResolve.mockReturnValue(
      new Promise((_, rej) => {
        rejectBatch = rej
      }) as Promise<ResolvedBlock[]>,
    )

    const { unmount } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

    await waitFor(() => {
      expect(mockedBatchResolve).toHaveBeenCalled()
    })

    // Unmount marks stale = true; reject afterwards to fire the inner .catch.
    unmount()
    rejectBatch(new Error('nested fail'))

    // Flush microtasks so the rejection propagates to the .catch handler.
    await new Promise((resolve) => setTimeout(resolve, 0))

    const nestedCalls = warnSpy.mock.calls.filter((c) => c[1] === 'nested agenda fetch failed')
    expect(nestedCalls).toHaveLength(0)

    warnSpy.mockRestore()
  })

  // The outer projected-agenda .catch fired notify.error OUTSIDE the
  // `!stale` guard, so a fetch that rejected after unmount still raised a
  // Toast (the nested handler was already fixed for exactly this).
  describe('projected agenda failure toast (#757)', () => {
    it('shows the load-failed toast when the fetch rejects while mounted', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      mockedListProjectedAgenda.mockRejectedValue(new Error('projected boom'))

      const { result } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

      await waitFor(() => {
        expect(result.current.projectedLoading).toBe(false)
      })

      expect(mockedNotifyError).toHaveBeenCalledWith(t('duePanel.loadAgendaFailed'), {
        id: 'due-panel-load-failed',
      })
      expect(result.current.projectedEntries).toEqual([])
      warnSpy.mockRestore()
    })

    it('skips the toast and state update when the rejection lands after unmount', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

      // Hold the projected fetch pending so we can unmount before it rejects.
      let rejectProjected!: (e: unknown) => void
      mockedListProjectedAgenda.mockReturnValue(
        new Promise((_, rej) => {
          rejectProjected = rej
        }),
      )

      const { unmount } = renderHook(() => useDuePanelData({ date: '2025-06-15' }))

      await waitFor(() => {
        expect(mockedListProjectedAgenda).toHaveBeenCalled()
      })

      // Unmount marks stale = true; reject afterwards to fire the outer .catch.
      unmount()
      rejectProjected(new Error('late projected fail'))

      // Flush microtasks so the rejection propagates to the .catch handler.
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mockedNotifyError).not.toHaveBeenCalled()
      warnSpy.mockRestore()
    })
  })

  // UX live-review #7 — exclude agenda items that live on the journal
  // day's own page so a todo written in today's note isn't shown twice.
  describe('excludePageId', () => {
    it('filters out due/scheduled blocks on the current day page, keeps others', async () => {
      mockedListBlocks.mockResolvedValue({
        items: [
          makeBlock({ id: 'OWN', page_id: 'DAY_PAGE' }),
          makeBlock({ id: 'OTHER', page_id: 'OTHER_PAGE' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })

      const { result } = renderHook(() =>
        useDuePanelData({ date: '2026-04-15', excludePageId: 'DAY_PAGE' }),
      )

      await waitFor(() => {
        expect(result.current.blocks).toHaveLength(1)
      })
      const ids = result.current.blocks.map((b) => b.id)
      expect(ids).toEqual(['OTHER'])
      expect(ids).not.toContain('OWN')
    })

    it('filters the current day page out of the open tasks (isToday)', async () => {
      // isToday: date === frozen system date.
      mockedQueryByProperty.mockResolvedValue({
        items: [
          makeBlock({
            id: 'OWN_OD',
            page_id: 'DAY_PAGE',
            due_date: '2026-04-10',
            todo_state: 'TODO',
          }),
          makeBlock({
            id: 'OTHER_OD',
            page_id: 'OTHER_PAGE',
            due_date: '2026-04-10',
            todo_state: 'TODO',
          }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })

      const { result } = renderHook(() =>
        useDuePanelData({ date: '2026-04-15', excludePageId: 'DAY_PAGE' }),
      )

      await waitFor(() => {
        expect(result.current.openTasks).toHaveLength(1)
      })
      expect(result.current.openTasks.map((b) => b.id)).toEqual(['OTHER_OD'])
    })

    it('does not filter when excludePageId is undefined', async () => {
      mockedListBlocks.mockResolvedValue({
        items: [
          makeBlock({ id: 'OWN', page_id: 'DAY_PAGE' }),
          makeBlock({ id: 'OTHER', page_id: 'OTHER_PAGE' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })

      const { result } = renderHook(() => useDuePanelData({ date: '2026-04-15' }))

      await waitFor(() => {
        expect(result.current.blocks).toHaveLength(2)
      })
      expect(result.current.blocks.map((b) => b.id).toSorted()).toEqual(['OTHER', 'OWN'])
    })
  })
})

// #738 sub-3 — the projected-agenda cache (30s TTL) must be
// cleared ONLY when `invalidationKey` actually changes (a property event
// fired), NOT on every effect re-run. Before the fix, the effect deps
// included `date` + `currentSpaceId`, and any prior property event left
// `invalidationKey > 0` forever, so the unconditional `clear()` wiped the
// cache on every date navigation for the rest of the session.
describe('projected cache invalidation (#738 sub-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    clearProjectedCache()
    mockInvalidationKey = 0
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 0 })
    mockedListBlocks.mockResolvedValue(emptyResponse)
    mockedBatchResolve.mockResolvedValue([])
    mockedQueryByProperty.mockResolvedValue(emptyResponse)
    mockedListProjectedAgenda.mockResolvedValue({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    // Freeze Date so the 30s TTL window stays open across the rerenders.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 3, 15, 12))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('serves the cache on a plain date round-trip without refetching (unchanged invalidationKey)', async () => {
    const projectedFor = (date: string) => ({
      items: [
        {
          block: makeBlock({ id: `PROJ_${date}`, content: 'projected task' }),
          projected_date: date,
          source: 'due_date' as const,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListProjectedAgenda.mockImplementation((startDate: string) =>
      Promise.resolve(projectedFor(startDate)),
    )

    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2026-04-15' },
    })

    // Initial fetch for date A populates the cache.
    await waitFor(() => {
      expect(result.current.projectedEntries).toHaveLength(1)
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(1)

    // Navigate to date B (cache miss → second fetch).
    rerender({ date: '2026-04-16' })
    await waitFor(() => {
      expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(2)
    })

    // Navigate BACK to date A. invalidationKey never changed, so the
    // 30s-TTL cache must still hold A's entry → NO third fetch.
    rerender({ date: '2026-04-15' })
    await waitFor(() => {
      expect(result.current.projectedEntries[0]?.block.id).toBe('PROJ_2026-04-15')
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(2)
  })

  it('restores projected parent titles from a fresh round-trip cache hit (#3284)', async () => {
    const resolvedFor = (ids: string[]) =>
      ids.map((id) => ({
        id,
        title: `${id} title`,
        block_type: 'page' as const,
        deleted: false,
      }))
    const blocksFor = (date: string) => ({
      items: [
        makeBlock({
          id: `MAIN_${date}`,
          content: 'main task',
          page_id: `MAIN_PARENT_${date}`,
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    const projectedFor = (date: string) => ({
      items: [
        {
          block: makeBlock({
            id: `PROJ_${date}`,
            content: 'projected task',
            page_id: `PROJECTED_PARENT_${date}`,
          }),
          projected_date: date,
          source: 'due_date' as const,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    let returningToFirstDate = false
    let resolveReturningMain: ((resolved: ResolvedBlock[]) => void) | undefined

    mockedListBlocks.mockImplementation((request: { date: string | null }) => {
      if (!request.date) throw new Error('expected an agenda date')
      return Promise.resolve(blocksFor(request.date))
    })
    mockedListProjectedAgenda.mockImplementation((startDate: string) =>
      Promise.resolve(projectedFor(startDate)),
    )
    mockedBatchResolve.mockImplementation((ids: string[]) => {
      if (returningToFirstDate && ids.includes('MAIN_PARENT_2026-04-15')) {
        return new Promise((resolve) => {
          resolveReturningMain = resolve
        })
      }
      return Promise.resolve(resolvedFor(ids))
    })

    const { result, rerender } = renderHook(({ date }) => useDuePanelData({ date }), {
      initialProps: { date: '2026-04-15' },
    })

    await waitFor(() => {
      expect(result.current.pageTitles.get('PROJECTED_PARENT_2026-04-15')).toBe(
        'PROJECTED_PARENT_2026-04-15 title',
      )
    })

    rerender({ date: '2026-04-16' })
    await waitFor(() => {
      expect(result.current.pageTitles.has('PROJECTED_PARENT_2026-04-15')).toBe(false)
      expect(result.current.pageTitles.get('PROJECTED_PARENT_2026-04-16')).toBe(
        'PROJECTED_PARENT_2026-04-16 title',
      )
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(2)

    // Drop the titles the first visit cached, so the return trip's main
    // resolve goes to the backend and can be held open.
    useResolveStore.setState({ cache: new Map(), version: 0 })
    returningToFirstDate = true
    rerender({ date: '2026-04-15' })
    await waitFor(() => {
      expect(result.current.pageTitles.get('PROJECTED_PARENT_2026-04-15')).toBe(
        'PROJECTED_PARENT_2026-04-15 title',
      )
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(2)

    const finishReturningMain = resolveReturningMain
    if (!finishReturningMain) {
      throw new Error('returning main title resolution did not start')
    }
    await act(async () => {
      finishReturningMain(resolvedFor(['MAIN_PARENT_2026-04-15']))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(result.current.pageTitles.get('MAIN_PARENT_2026-04-15')).toBe(
        'MAIN_PARENT_2026-04-15 title',
      )
      expect(result.current.pageTitles.get('PROJECTED_PARENT_2026-04-15')).toBe(
        'PROJECTED_PARENT_2026-04-15 title',
      )
    })
  })

  it('clears the cache (refetches) when invalidationKey changes', async () => {
    mockedListProjectedAgenda.mockResolvedValue({
      items: [
        {
          block: makeBlock({ id: 'PROJ_A', content: 'projected task' }),
          projected_date: '2026-04-15',
          source: 'due_date',
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { result, rerender } = renderHook(() => useDuePanelData({ date: '2026-04-15' }))

    await waitFor(() => {
      expect(result.current.projectedEntries).toHaveLength(1)
    })
    expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(1)

    // A property event fires: invalidationKey changes. The same date is
    // re-rendered; the cache must be cleared and the entry refetched.
    mockInvalidationKey = 1
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 1 })
    rerender()

    await waitFor(() => {
      expect(mockedListProjectedAgenda).toHaveBeenCalledTimes(2)
    })
  })

  it('a remount after a property change made while no panel was mounted shows the new projection', async () => {
    const projection = (id: string) => ({
      items: [
        {
          block: makeBlock({ id, content: 'repeating task' }),
          projected_date: '2026-04-15',
          source: 'due_date' as const,
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedListProjectedAgenda.mockResolvedValue(projection('PROJ_BEFORE'))
    const first = renderHook(() => useDuePanelData({ date: '2026-04-15' }))
    await waitFor(() => {
      expect(first.result.current.projectedEntries.map((e) => e.block.id)).toEqual(['PROJ_BEFORE'])
    })
    first.unmount()

    // Rescheduled from the Agenda while the journal was away.
    mockedUseBlockPropertyEvents.mockReturnValue({ invalidationKey: 1 })
    mockedListProjectedAgenda.mockResolvedValue(projection('PROJ_AFTER'))

    const second = renderHook(() => useDuePanelData({ date: '2026-04-15' }))
    await waitFor(() => {
      expect(second.result.current.projectedEntries.map((e) => e.block.id)).toEqual(['PROJ_AFTER'])
    })
  })
})
