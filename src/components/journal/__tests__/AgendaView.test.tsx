/**
 * Tests for AgendaView component.
 *
 * Validates:
 *  1. Smoke render with filter builder, sort controls, and results
 *  2. Loading state shows on initial mount
 *  3. Renders agenda results with blocks from executeAgendaFilters
 *  4. Empty state when no blocks returned
 *  5. Error state clears blocks gracefully
 *  6. Resolves page titles via batchResolve
 *  7. Passes onNavigateToPage down to AgendaResults
 *  8. Filter changes trigger re-fetch (via AgendaFilterBuilder callback)
 *  9. Clear filters resets to empty filter array
 * 10. Load more routes through loadMoreAgendaFilters (active filters) /
 *     loadMoreUnfilteredAgenda (no filters)
 * 11. Sort/group controls pass through to AgendaResults
 * 12. A11y audit passes (axe)
 * 13. A block-property change re-runs the query
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// ── Mock agenda-filters ─────────────────────────────────────────────
// The pure range helpers stay real: the projection plan reads them.
vi.mock('@/lib/agenda-filters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agenda-filters')>()),
  executeAgendaFilters: vi.fn(),
  loadMoreAgendaFilters: vi.fn(),
  loadMoreUnfilteredAgenda: vi.fn(),
}))

// AgendaView now calls the generated `commands.batchResolve`,
// so mocking only the hand-written wrapper no longer intercepts it. Back the
// generated surface instead, resolving the same typed-result envelope
// `unwrap` expects. #4412 — `queryByProperty` retired its wrapper too, so it is
// mocked on the same generated surface.
const mockedBatchResolve = vi.hoisted(() => vi.fn())
const mockedQueryByProperty = vi.hoisted(() => vi.fn())
const mockedListProjectedAgenda = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      batchResolve: (...args: unknown[]) =>
        mockedBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
      queryByProperty: (...args: unknown[]) =>
        mockedQueryByProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      listProjectedAgenda: (...args: unknown[]) =>
        mockedListProjectedAgenda(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

// ── Mock logger ─────────────────────────────────────────────────────
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// ── Capture props from AgendaFilterBuilder ──────────────────────────
const { filterChangeRef } = vi.hoisted(() => ({
  filterChangeRef: { current: null as ((filters: unknown[]) => void) | null },
}))

vi.mock('@/components/agenda/AgendaFilterBuilder', () => ({
  AgendaFilterBuilder: (props: {
    filters: unknown[]
    onFiltersChange: unknown
    trailing?: React.ReactNode
  }) => {
    filterChangeRef.current = props.onFiltersChange as (filters: unknown[]) => void
    return (
      <div
        data-testid="agenda-filter-builder"
        data-filter-count={Array.isArray(props.filters) ? props.filters.length : 0}
      >
        AgendaFilterBuilder
        {props.trailing}
      </div>
    )
  },
}))

vi.mock('@/components/agenda/AgendaSortGroupControls', () => ({
  AgendaSortGroupControls: (props: {
    groupBy: string
    sortBy: string
    onGroupByChange: unknown
    onSortByChange: unknown
  }) => (
    <div
      data-testid="agenda-sort-group-controls"
      data-group-by={props.groupBy}
      data-sort-by={props.sortBy}
    >
      AgendaSortGroupControls
    </div>
  ),
}))

// ── Capture props from AgendaResults ────────────────────────────────
const { clearFiltersRef, loadMoreRef, retryRef } = vi.hoisted(() => ({
  clearFiltersRef: { current: null as (() => void) | null },
  loadMoreRef: { current: null as (() => void) | null },
  retryRef: { current: null as (() => void) | null },
}))

vi.mock('@/components/agenda/AgendaResults', () => ({
  AgendaResults: (props: {
    blocks: unknown[]
    loading: boolean
    error?: boolean
    onRetry?: () => void
    hasMore: boolean
    hasActiveFilters: boolean
    onClearFilters: () => void
    onLoadMore: () => void
    onNavigateToPage?: unknown
    pageTitles: Map<string, string>
    groupBy: string
    sortBy: string
    projected?: { entries: unknown[] }
  }) => {
    clearFiltersRef.current = props.onClearFilters
    loadMoreRef.current = props.onLoadMore
    retryRef.current = props.onRetry ?? null
    return (
      <div
        data-testid="agenda-results"
        data-block-count={Array.isArray(props.blocks) ? props.blocks.length : 0}
        data-loading={String(props.loading)}
        data-error={String(!!props.error)}
        data-has-more={String(props.hasMore)}
        data-has-active-filters={String(props.hasActiveFilters)}
        data-has-navigate={String(!!props.onNavigateToPage)}
        data-group-by={props.groupBy}
        data-sort-by={props.sortBy}
        data-page-titles={JSON.stringify([...props.pageTitles.entries()])}
        data-projected-count={props.projected?.entries.length ?? 0}
      >
        AgendaResults
      </div>
    )
  },
}))

// ── Mock notify (load-more retry surface) ────────────────────
vi.mock('@/lib/notify', () => ({
  notify: {
    retry: vi.fn(),
  },
}))

import { makeBlock as _makeBlock, makeProjectedEntry } from '@/__tests__/fixtures'
import { deferred } from '@/__tests__/helpers/invoke'
import { AgendaView } from '@/components/journal/AgendaView'
import {
  executeAgendaFilters,
  loadMoreAgendaFilters,
  loadMoreUnfilteredAgenda,
} from '@/lib/agenda-filters'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { getTodayString } from '@/lib/date-utils'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { notify } from '@/lib/notify'
import { useSpaceStore } from '@/stores/space'

const mockedNotifyRetry = vi.mocked(notify.retry)
const mockedExecuteAgendaFilters = vi.mocked(executeAgendaFilters)
const mockedLoadMoreAgendaFilters = vi.mocked(loadMoreAgendaFilters)
const mockedLoadMoreUnfilteredAgenda = vi.mocked(loadMoreUnfilteredAgenda)

/** Shared factory + domain defaults for AgendaView tests. */
const makeBlock = (overrides: Parameters<typeof _makeBlock>[0] = {}) =>
  _makeBlock({
    id: 'B1',
    block_type: 'block',
    content: 'test block',
    parent_id: 'PAGE1',
    page_id: 'PAGE1',
    due_date: '2025-06-15',
    ...overrides,
  })

beforeEach(() => {
  vi.clearAllMocks()
  // Page-title resolution carries the active space.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  filterChangeRef.current = null
  clearFiltersRef.current = null
  loadMoreRef.current = null
  retryRef.current = null
  // Default: no blocks, no errors
  mockedExecuteAgendaFilters.mockResolvedValue({
    blocks: [],
    hasMore: false,
    cursor: null,
  })
  mockedBatchResolve.mockResolvedValue([])
  mockedQueryByProperty.mockResolvedValue({
    items: [],
    next_cursor: null,
    has_more: false,
    total_count: null,
  })
  mockedLoadMoreAgendaFilters.mockResolvedValue({
    blocks: [],
    hasMore: false,
    cursor: null,
  })
  mockedLoadMoreUnfilteredAgenda.mockResolvedValue({
    blocks: [],
    hasMore: false,
    cursor: null,
  })
  mockedListProjectedAgenda.mockResolvedValue({
    items: [],
    next_cursor: null,
    has_more: false,
    total_count: null,
  })
  // The view keeps its filters, grouping and sorting there.
  localStorage.clear()
})

type Page1 = Awaited<ReturnType<typeof executeAgendaFilters>>

describe('AgendaView', () => {
  // 1. Smoke render with all three child sections
  it('renders filter builder, sort controls, and results', async () => {
    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    expect(screen.getByTestId('agenda-filter-builder')).toBeInTheDocument()
    expect(screen.getByTestId('agenda-sort-group-controls')).toBeInTheDocument()
    expect(screen.getByTestId('agenda-results')).toBeInTheDocument()
  })

  it('keeps its filters while a task is open, and each space its own', async () => {
    const queried = () => mockedExecuteAgendaFilters.mock.lastCall?.slice(0, 2)
    const priority = [{ dimension: 'priority' as const, values: ['1'] }]
    const first = render(<AgendaView />)
    await waitFor(() => expect(filterChangeRef.current).not.toBeNull())
    act(() => filterChangeRef.current?.(priority))
    await waitFor(() => expect(queried()).toEqual([priority, 'SPACE_1']))
    // Opening a task unmounts the view.
    first.unmount()
    mockedExecuteAgendaFilters.mockClear()

    render(<AgendaView />)
    await waitFor(() => expect(queried()).toEqual([priority, 'SPACE_1']))
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_2' })
    })
    await waitFor(() =>
      expect(queried()).toEqual([[{ dimension: 'status', values: ['TODO', 'DOING'] }], 'SPACE_2']),
    )
  })

  // 2. Loading state on initial mount
  it('shows loading state while fetching', async () => {
    // Never-resolving promise to keep loading
    mockedExecuteAgendaFilters.mockReturnValue(new Promise(() => {}))

    render(<AgendaView />)

    // Should show loading initially
    expect(await screen.findByTestId('agenda-results')).toHaveAttribute('data-loading', 'true')
  })

  // 3. Renders agenda results with blocks
  it('renders blocks from executeAgendaFilters', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [
        makeBlock({ id: 'B1', parent_id: 'PAGE1' }),
        makeBlock({ id: 'B2', parent_id: 'PAGE1' }),
        makeBlock({ id: 'B3', parent_id: 'PAGE2', page_id: 'PAGE2' }),
      ],
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '3')
    })

    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
  })

  // 4. Empty state when no blocks returned
  it('renders zero blocks in empty state', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [],
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '0')
  })

  // 5. Error state clears blocks gracefully
  it('clears blocks on error', async () => {
    // First render succeeds with blocks
    mockedExecuteAgendaFilters.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B1' })],
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '1')
    })

    // Now simulate filter change that errors
    mockedExecuteAgendaFilters.mockRejectedValueOnce(new Error('backend error'))

    // Trigger filter change
    filterChangeRef.current?.([{ dimension: 'status', values: ['TODO'] }])

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '0')
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })
  })

  // 5b. Initial query failure surfaces the error state (not the
  // benign empty state) and Retry re-runs the filters.
  it('#1345: surfaces error state on query failure and Retry re-runs filters', async () => {
    mockedExecuteAgendaFilters.mockRejectedValueOnce(new Error('backend down'))

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-error', 'true')
    })
    // Failure must NOT masquerade as a loading or empty-success state.
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '0')

    // Retry re-invokes the query; a now-successful run drops the error and
    // shows the fetched block.
    mockedExecuteAgendaFilters.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B_AFTER_RETRY' })],
      hasMore: false,
      cursor: null,
    })

    expect(retryRef.current).not.toBeNull()
    retryRef.current?.()

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-error', 'false')
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '1')
    })
    expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2)
  })

  // 5c. A load-more failure surfaces a retryable notification wired
  // to the load-more callback (not swallowed silently).
  it('#1345: load-more failure calls notify.retry with the load-more callback', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B1' })],
      hasMore: true,
      cursor: 'cursor_page2',
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'true')
    })

    mockedLoadMoreAgendaFilters.mockRejectedValueOnce(new Error('load more failed'))

    loadMoreRef.current?.()

    await waitFor(() => {
      expect(mockedNotifyRetry).toHaveBeenCalledTimes(1)
    })
    // Invoking the retry callback handed to notify.retry re-attempts the page.
    const retryArg = mockedNotifyRetry.mock.calls[0]?.[1]
    retryArg?.()
    await waitFor(() => {
      expect(mockedLoadMoreAgendaFilters).toHaveBeenCalledTimes(2)
    })
  })

  it('draws the first rows with their pages’ titles, or an undated task would jump to its day', async () => {
    const titles = deferred<{ id: string; title: string; block_type: string; deleted: boolean }[]>()
    mockedBatchResolve.mockReturnValue(titles.promise)
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B1', page_id: 'DAY' })],
      hasMore: false,
      cursor: null,
    })
    render(<AgendaView />)
    await waitFor(() => expect(mockedBatchResolve).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '0')
    await act(async () =>
      titles.resolve([{ id: 'DAY', title: '2026-11-27', block_type: 'page', deleted: false }]),
    )
    const results = screen.getByTestId('agenda-results')
    await waitFor(() => expect(results).toHaveAttribute('data-block-count', '1'))
    expect(JSON.parse(results.dataset['pageTitles'] ?? '[]')).toEqual([['DAY', '2026-11-27']])
  })

  it('reads the tasks again when the day turns: the date filters count from today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-11-25T23:50:00'))
      render(<AgendaView />)
      await waitFor(() => expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(1))
      vi.setSystemTime(new Date('2026-11-26T08:00:00'))
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      await waitFor(() => expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })

  // 6. Resolves page titles via batchResolve
  it('resolves page titles via batchResolve', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [
        makeBlock({ id: 'B1', parent_id: 'PAGE1' }),
        makeBlock({ id: 'B2', parent_id: 'PAGE2', page_id: 'PAGE2' }),
      ],
      hasMore: false,
      cursor: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'First Page', block_type: 'page', deleted: false },
      { id: 'PAGE2', title: 'Second Page', block_type: 'page', deleted: false },
    ])

    render(<AgendaView />)

    await waitFor(() => {
      const results = screen.getByTestId('agenda-results')
      const titles = JSON.parse(results.getAttribute('data-page-titles') ?? '[]')
      expect(titles).toEqual(
        expect.arrayContaining([
          ['PAGE1', 'First Page'],
          ['PAGE2', 'Second Page'],
        ]),
      )
    })

    expect(mockedBatchResolve).toHaveBeenCalledWith(['PAGE1', 'PAGE2'], {
      kind: 'active',
      space_id: 'SPACE_1',
    })
  })

  // 6a. Projected occurrences reach AgendaResults with their pages' titles
  it("passes projected occurrences down and resolves their task's page title", async () => {
    mockedListProjectedAgenda.mockResolvedValue({
      // Today lies inside the week Agenda mode projects with no date filter.
      items: [
        makeProjectedEntry({
          projected_date: getTodayString(),
          block: { page_id: 'PAGE9', due_date: '2000-01-01' },
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE9', title: 'Chores', block_type: 'page', deleted: false },
    ])

    render(<AgendaView />)

    await waitFor(() => {
      const results = screen.getByTestId('agenda-results')
      expect(results).toHaveAttribute('data-projected-count', '1')
      expect(JSON.parse(results.getAttribute('data-page-titles') ?? '[]')).toEqual([
        ['PAGE9', 'Chores'],
      ])
    })
  })

  // 6b. Resolves page_ids for page grouping
  it('resolves page_ids via batchResolve', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [
        makeBlock({ id: 'B1', parent_id: 'PARENT1', page_id: 'PAGEROOT1' }),
        makeBlock({ id: 'B2', parent_id: 'PARENT2', page_id: 'PAGEROOT2' }),
        makeBlock({ id: 'B3', parent_id: 'PARENT2', page_id: null }),
      ],
      hasMore: false,
      cursor: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGEROOT1', title: 'Page Root One', block_type: 'page', deleted: false },
      { id: 'PAGEROOT2', title: 'Page Root Two', block_type: 'page', deleted: false },
    ])

    render(<AgendaView />)

    await waitFor(() => {
      const results = screen.getByTestId('agenda-results')
      const titles = JSON.parse(results.getAttribute('data-page-titles') ?? '[]')
      expect(titles).toEqual(
        expect.arrayContaining([
          ['PAGEROOT1', 'Page Root One'],
          ['PAGEROOT2', 'Page Root Two'],
        ]),
      )
    })

    // batchResolve should only be called with page_ids (deduplicated, nulls removed)
    expect(mockedBatchResolve).toHaveBeenCalledTimes(1)
    const resolvedIds = mockedBatchResolve.mock.calls[0]?.[0] as string[]
    expect(resolvedIds).toContain('PAGEROOT1')
    expect(resolvedIds).toContain('PAGEROOT2')
    // parent_ids should NOT be included (source now only collects page_id)
    expect(resolvedIds).not.toContain('PARENT1')
    expect(resolvedIds).not.toContain('PARENT2')
    // null page_id should not be included
    expect(resolvedIds).not.toContain(null)
  })

  // 7. Passes onNavigateToPage down to AgendaResults
  it('passes onNavigateToPage to AgendaResults', async () => {
    const onNavigate = vi.fn()

    render(<AgendaView onNavigateToPage={onNavigate} />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-navigate', 'true')
  })

  // 7b. Without onNavigateToPage, results get false
  it('AgendaResults gets data-has-navigate=false without onNavigateToPage', async () => {
    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-navigate', 'false')
  })

  // A task ticked elsewhere, by a synced peer or by an MCP agent.
  it('re-runs the agenda query when the block-property counter moves', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B1' }), makeBlock({ id: 'B2' })],
      hasMore: false,
      cursor: null,
    })
    render(<AgendaView />)
    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '2')
    })

    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B2' })],
      hasMore: false,
      cursor: null,
    })
    act(() => {
      recordBlockPropertyChange()
    })

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '1')
    })
    expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2)
  })

  // 8. Filter changes trigger re-fetch
  it('filter changes trigger re-fetch', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [],
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(1)
    // Agenda now opens with a TODO+DOING status filter by default.
    // `executeAgendaFilters` now takes `spaceId` as
    // its second positional arg (the seeded space).
    expect(mockedExecuteAgendaFilters).toHaveBeenCalledWith(
      [{ dimension: 'status', values: ['TODO', 'DOING'] }],
      'SPACE_1',
      expect.anything(),
    )

    // Simulate filter change from AgendaFilterBuilder
    mockedExecuteAgendaFilters.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B_FILTERED' })],
      hasMore: false,
      cursor: null,
    })

    filterChangeRef.current?.([{ dimension: 'status', values: ['TODO'] }])

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '1')
    })

    expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2)
    // `executeAgendaFilters` now takes `spaceId` as
    // its second positional arg (the seeded space).
    expect(mockedExecuteAgendaFilters).toHaveBeenLastCalledWith(
      [{ dimension: 'status', values: ['TODO'] }],
      'SPACE_1',
      expect.anything(),
    )
  })

  // 8b. AgendaFilterBuilder shows updated filter count
  it('AgendaFilterBuilder shows updated filter count after change', async () => {
    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    // Agenda now opens with 1 default filter (TODO+DOING status).
    expect(screen.getByTestId('agenda-filter-builder')).toHaveAttribute('data-filter-count', '1')

    // Replace with a different filter via AgendaFilterBuilder
    mockedExecuteAgendaFilters.mockResolvedValueOnce({
      blocks: [],
      hasMore: false,
      cursor: null,
    })

    filterChangeRef.current?.([
      { dimension: 'status', values: ['TODO', 'DOING'] },
      { dimension: 'priority', values: ['1'] },
    ])

    await waitFor(() => {
      expect(screen.getByTestId('agenda-filter-builder')).toHaveAttribute('data-filter-count', '2')
    })
  })

  it('does not ask for a filter without values, while its chip stays (#8049)', async () => {
    render(<AgendaView />)
    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })
    act(() =>
      filterChangeRef.current?.([
        { dimension: 'status', values: [] },
        { dimension: 'priority', values: ['1'] },
      ]),
    )
    await waitFor(() => {
      expect(mockedExecuteAgendaFilters).toHaveBeenLastCalledWith(
        [{ dimension: 'priority', values: ['1'] }],
        'SPACE_1',
        expect.anything(),
      )
    })
    expect(screen.getByTestId('agenda-filter-builder')).toHaveAttribute('data-filter-count', '2')
  })

  // 9. #1744 — "Clear filters" restores the DEFAULT view (TODO + DOING),
  // NOT an empty filter array (which would broaden to the completed-
  // inclusive unfiltered superset). The label means "neutral reset to
  // default", so DONE must stay excluded after a clear.
  it('clearing filters restores the default TODO+DOING view (not an unfiltered superset)', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [],
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    // First narrow to a non-default filter so "Clear filters" is offered.
    filterChangeRef.current?.([{ dimension: 'status', values: ['TODO'] }])

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute(
        'data-has-active-filters',
        'true',
      )
    })

    // Now clear filters via AgendaResults callback.
    mockedExecuteAgendaFilters.mockResolvedValueOnce({
      blocks: [],
      hasMore: false,
      cursor: null,
    })

    clearFiltersRef.current?.()

    await waitFor(() => {
      // Clear restores the default (a single TODO+DOING status filter), so
      // the view is no longer "actively filtered" beyond the default…
      expect(screen.getByTestId('agenda-results')).toHaveAttribute(
        'data-has-active-filters',
        'false',
      )
      // …but the filter is NOT emptied — the default chip remains.
      expect(screen.getByTestId('agenda-filter-builder')).toHaveAttribute('data-filter-count', '1')
    })

    // The fetch after clear must re-run with the default TODO+DOING filter
    // (DONE excluded), NOT an empty array (which would route to the
    // completed-inclusive unfiltered superset).
    //
    // The `agendaFilters` state update (which drives the
    // `data-has-active-filters`/`data-filter-count` attributes above) commits
    // synchronously with render, but the `useEffect` that actually invokes
    // `executeAgendaFilters` is a passive effect that can still be pending
    // when React flushes that render. `waitFor` above can observe the new
    // attributes and resolve one microtask before the effect calls the mock,
    // so asserting on the mock immediately afterwards was flaky — confirmed
    // by reproducing the failure: the mock's last recorded call was still the
    // *previous* (TODO-only) filter, not the post-clear default. Poll for the
    // mock call too instead of assuming the DOM assertions above already
    // imply it happened.
    await waitFor(() => {
      expect(mockedExecuteAgendaFilters).toHaveBeenLastCalledWith(
        [{ dimension: 'status', values: ['TODO', 'DOING'] }],
        'SPACE_1',
        expect.anything(),
      )
    })
    expect(mockedExecuteAgendaFilters).not.toHaveBeenLastCalledWith(
      [],
      'SPACE_1',
      expect.anything(),
    )
  })

  // 10. Load more — with active filters, routes through loadMoreAgendaFilters
  //
  // Cursor-namespace fix (agenda-loadmore-cursor-namespace-2026-05-13): page 2
  // of an active-filter agenda must re-run filtered_blocks_query with the
  // saved filter payload + cursor, NOT query_by_property (whose keyset
  // namespace is incompatible with the filtered_blocks_query cursor).
  it('load more routes through loadMoreAgendaFilters when filters are active', async () => {
    // Page 1 reports the `today` its date translation used; the
    // view must thread it into every load-more of the same run.
    const page1Today = new Date('2025-03-15T12:00:00')
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B1' })],
      hasMore: true,
      cursor: 'cursor_page2',
      today: page1Today,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'true')
    })

    // Page 2 comes from the filtered helper — same IPC that minted the cursor.
    mockedLoadMoreAgendaFilters.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B2' })],
      hasMore: false,
      cursor: null,
    })

    loadMoreRef.current?.()

    await waitFor(() => {
      // Default agenda filters (TODO + DOING) are forwarded so the backend
      // continues the AND-intersection, along with page 1's `today`.
      expect(mockedLoadMoreAgendaFilters).toHaveBeenCalledWith(
        [{ dimension: 'status', values: ['TODO', 'DOING'] }],
        'cursor_page2',
        'SPACE_1',
        page1Today,
      )
    })

    // Critically: queryByProperty must NOT be touched when filters are active.
    expect(mockedQueryByProperty).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '2')
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'false')
    })
  })

  // 10a. A page asked for before the list was re-read belongs to the old list.
  describe('a load-more the list has moved on from', () => {
    const results = () => screen.getByTestId('agenda-results')
    const other = [{ dimension: 'status', values: ['DONE'] }]

    /** Page 1 of the default filters is on screen, and page 2 on its way. */
    async function renderWithPage2OnItsWay() {
      const page2 = deferred<Awaited<ReturnType<typeof loadMoreAgendaFilters>>>()
      mockedExecuteAgendaFilters.mockResolvedValue({
        blocks: [makeBlock({ id: 'OLD1' })],
        hasMore: true,
        cursor: 'old-page2',
      })
      mockedLoadMoreAgendaFilters.mockReturnValue(page2.promise)
      render(<AgendaView />)
      await waitFor(() => expect(results()).toHaveAttribute('data-block-count', '1'))
      act(() => loadMoreRef.current?.())
      return page2
    }

    const OLD_PAGE_2 = {
      blocks: [makeBlock({ id: 'OLD2' }), makeBlock({ id: 'OLD3' })],
      hasMore: true,
      cursor: 'old-page3',
    }

    it.each<[string, () => void]>([
      ['the filter', () => filterChangeRef.current?.(other)],
      ['the space', () => useSpaceStore.setState({ currentSpaceId: 'SPACE_2' })],
    ])('%s changed: adds no row and keeps the new cursor', async (_what, change) => {
      const page2 = await renderWithPage2OnItsWay()
      mockedExecuteAgendaFilters.mockResolvedValue({
        blocks: [makeBlock({ id: 'NEW1' })],
        hasMore: true,
        cursor: 'new-page2',
      })
      act(change)
      await waitFor(() => expect(results()).toHaveAttribute('data-loading', 'false'))

      await act(async () => page2.resolve(OLD_PAGE_2))
      expect(results()).toHaveAttribute('data-block-count', '1')

      act(() => loadMoreRef.current?.())
      expect(mockedLoadMoreAgendaFilters.mock.calls.map((call) => call[1])).toEqual([
        'old-page2',
        'new-page2',
      ])
    })

    it.each<[string, () => void]>([
      ['task', () => recordBlockPropertyChange()],
      ['text', () => recordGraphStructureChange()],
    ])('a %s changed: page 2 comes in, and both are read again in place', async (_what, change) => {
      const page2 = await renderWithPage2OnItsWay()
      act(change)
      await act(async () => page2.resolve(OLD_PAGE_2))
      await waitFor(() => expect(results()).toHaveAttribute('data-block-count', '3'))

      await waitFor(() => expect(mockedLoadMoreAgendaFilters).toHaveBeenCalledTimes(2))
      expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2)
      expect(results()).toHaveAttribute('data-block-count', '3')
      expect(results()).toHaveAttribute('data-loading', 'false')
    })

    it('stays loading while the new list is on its way', async () => {
      const page2 = await renderWithPage2OnItsWay()
      mockedExecuteAgendaFilters.mockReturnValue(new Promise(() => undefined))
      act(() => filterChangeRef.current?.(other))

      await act(async () => page2.resolve(OLD_PAGE_2))

      expect(results()).toHaveAttribute('data-loading', 'true')
    })

    it('fails without a toast', async () => {
      const page2 = await renderWithPage2OnItsWay()
      act(() => filterChangeRef.current?.(other))

      await act(async () => page2.reject(new Error('locked')))

      expect(mockedNotifyRetry).not.toHaveBeenCalled()
    })

    it('is not asked for again by the Retry of a toast it left', async () => {
      const page2 = await renderWithPage2OnItsWay()
      await act(async () => page2.reject(new Error('locked')))
      const retry = mockedNotifyRetry.mock.calls[0]?.[1]
      act(() => filterChangeRef.current?.(other))
      await waitFor(() => expect(mockedExecuteAgendaFilters).toHaveBeenCalledTimes(2))

      act(() => retry?.())

      expect(mockedLoadMoreAgendaFilters).toHaveBeenCalledTimes(1)
    })
  })

  it.each<[string, (page1: ReturnType<typeof deferred<Page1>>) => void]>([
    ['answers', (page1) => page1.resolve({ blocks: [], hasMore: false, cursor: null })],
    ['fails', (page1) => page1.reject(new Error('locked'))],
  ])(
    'keeps the list of the current filters when the previous one %s late',
    async (_how, settle) => {
      const old = deferred<Page1>()
      mockedExecuteAgendaFilters.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
        blocks: [makeBlock({ id: 'NEW1' })],
        hasMore: false,
        cursor: null,
      })
      render(<AgendaView />)
      const results = await screen.findByTestId('agenda-results')
      act(() => filterChangeRef.current?.([{ dimension: 'status', values: ['DONE'] }]))
      await waitFor(() => expect(results).toHaveAttribute('data-block-count', '1'))

      await act(async () => settle(old))

      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '1')
    },
  )

  it('draws the rows Load more adds with their pages’ titles too', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({ blocks: [], hasMore: true, cursor: 'c2' })
    mockedLoadMoreAgendaFilters.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B2', page_id: 'DAY_OF_MORE' })],
      hasMore: false,
      cursor: null,
    })
    const titles = deferred<{ id: string; title: string; block_type: string; deleted: boolean }[]>()
    mockedBatchResolve.mockReturnValue(titles.promise)
    render(<AgendaView />)
    const results = () => screen.getByTestId('agenda-results')
    await waitFor(() => expect(results()).toHaveAttribute('data-has-more', 'true'))
    act(() => loadMoreRef.current?.())
    await waitFor(() => expect(mockedBatchResolve).toHaveBeenCalledTimes(1))
    expect(results()).toHaveAttribute('data-block-count', '0')
    await act(async () =>
      titles.resolve([
        { id: 'DAY_OF_MORE', title: '2026-11-27', block_type: 'page', deleted: false },
      ]),
    )
    await waitFor(() => expect(results()).toHaveAttribute('data-block-count', '1'))
  })

  // 10b. Load more — no filters routes through loadMoreUnfilteredAgenda,
  // which resumes the merged due/scheduled/undated windows from the
  // composite cursor minted by executeAgendaFilters.
  it('load more routes through loadMoreUnfilteredAgenda when no filters are active', async () => {
    // First mount with the default TODO+DOING filter, then have the user
    // remove every filter chip (builder emits []) so the unfiltered branch
    // is exercised on load-more. #1744 — "Clear filters" no longer empties
    // the filter (it restores the default), so the only path into the
    // no-filter branch is the filter builder emptying out.
    mockedExecuteAgendaFilters.mockImplementation((filters) =>
      Promise.resolve(
        filters.length === 0
          ? {
              blocks: [makeBlock({ id: 'B1' }), makeBlock({ id: 'B3' })],
              hasMore: true,
              cursor: 'agenda-unfiltered:{"due":"DUE_C2"}',
            }
          : { blocks: [makeBlock({ id: 'B1' })], hasMore: true, cursor: 'cursor_filtered' },
      ),
    )

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'true')
    })

    // User clears all filter chips via the filter builder → empty filters →
    // no-filter (unfiltered superset) branch.
    filterChangeRef.current?.([])

    // Load more only once the unfiltered page 1 has landed: the filter change
    // commits before its re-run starts, and a re-run landing after the
    // load-more replaces the appended page.
    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '2')
    })

    mockedLoadMoreUnfilteredAgenda.mockResolvedValueOnce({
      blocks: [makeBlock({ id: 'B2' })],
      hasMore: false,
      cursor: null,
    })

    loadMoreRef.current?.()

    await waitFor(() => {
      expect(mockedLoadMoreUnfilteredAgenda).toHaveBeenCalledWith(
        'agenda-unfiltered:{"due":"DUE_C2"}',
        'SPACE_1',
      )
    })

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '3')
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'false')
    })

    // The filtered helper is NOT used on the no-filter branch, and the
    // legacy todo_state queryByProperty fallback is gone entirely.
    expect(mockedLoadMoreAgendaFilters).not.toHaveBeenCalled()
    expect(mockedQueryByProperty).not.toHaveBeenCalled()
  })

  // 11. Sort/group controls pass through to AgendaResults
  it('passes default sort/group values to results', async () => {
    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    // Default values from useAgendaPreferences (localStorage empty → 'date' / 'priority')
    expect(screen.getByTestId('agenda-sort-group-controls')).toHaveAttribute(
      'data-group-by',
      'date',
    )
    expect(screen.getByTestId('agenda-sort-group-controls')).toHaveAttribute(
      'data-sort-by',
      'priority',
    )
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-group-by', 'date')
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-sort-by', 'priority')
  })

  // 12. Container has correct data-testid and class
  it('has agenda-view container', async () => {
    render(<AgendaView />)

    expect(await screen.findByTestId('agenda-view')).toBeInTheDocument()
  })

  // Default filter hides DONE tasks by restricting status to TODO+DOING
  it('mounts with default status filter (TODO + DOING)', async () => {
    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    // One default filter pill should be present on first render.
    expect(screen.getByTestId('agenda-filter-builder')).toHaveAttribute('data-filter-count', '1')
    // The untouched default is NOT considered "actively filtered":
    // an empty default agenda should show "No tasks", not "No matches" +
    // a Clear that would reset to the very same default.
    expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-active-filters', 'false')

    // The backend query should be called with the active-states filter,
    // Not an empty array (which would include DONE). Phase 4
    // adds `spaceId` (the seeded space).
    expect(mockedExecuteAgendaFilters).toHaveBeenCalledWith(
      [{ dimension: 'status', values: ['TODO', 'DOING'] }],
      'SPACE_1',
      expect.anything(),
    )
    // Explicitly: the default must NOT be an empty filter array.
    expect(mockedExecuteAgendaFilters).not.toHaveBeenCalledWith([], 'SPACE_1', expect.anything())
  })

  // 13. hasMore passed to AgendaResults
  it('passes hasMore to AgendaResults', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock()],
      hasMore: true,
      cursor: 'some_cursor',
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-has-more', 'true')
    })
  })

  // 14. No silent client-side truncation: every fetch path is
  // backend-windowed, so a hard 200-slice would drop rows the cursor
  // had already moved past (unrecoverable for the user).
  it('#721: renders every fetched block without a 200-cap', async () => {
    const manyBlocks = Array.from({ length: 250 }, (_, i) =>
      makeBlock({ id: `B${i}`, parent_id: `P${i % 10}`, page_id: `P${i % 10}` }),
    )
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: manyBlocks,
      hasMore: false,
      cursor: null,
    })

    render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-block-count', '250')
    })
  })

  // A11y: no violations
  it('a11y: no violations', async () => {
    mockedExecuteAgendaFilters.mockResolvedValue({
      blocks: [makeBlock({ id: 'B1' })],
      hasMore: false,
      cursor: null,
    })

    const { container } = render(<AgendaView />)

    await waitFor(() => {
      expect(screen.getByTestId('agenda-results')).toHaveAttribute('data-loading', 'false')
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // JournalPage drops its own h1 in agenda mode, so AgendaView must put the
  // Agenda title at the top of the header it portals above the filter bar.
  it('renders the Agenda h1 before the filter and sort controls', async () => {
    render(<AgendaView />)
    const filterBuilder = await screen.findByTestId('agenda-filter-builder')

    const heading = screen.getByRole('heading', { level: 1, name: 'Agenda' })
    expect(
      heading.compareDocumentPosition(filterBuilder) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      heading.compareDocumentPosition(screen.getByTestId('agenda-sort-group-controls')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  // AgendaView's filter/sort header is now hoisted to the App-level
  // outlet via <ViewHeader>, so the per-view wrapper no longer uses sticky
  // positioning. The header content must still render (via the ViewHeader
  // inline fallback used in isolated tests), but there must be no element
  // with the old `sticky top-0` classes on this component's subtree.
  it('no sticky top-0 on the header wrapper', async () => {
    const { container } = render(<AgendaView />)
    await waitFor(() => {
      expect(screen.getByTestId('agenda-filter-builder')).toBeInTheDocument()
    })
    // Header children still render.
    expect(screen.getByTestId('agenda-filter-builder')).toBeInTheDocument()
    expect(screen.getByTestId('agenda-sort-group-controls')).toBeInTheDocument()
    // But nothing in the subtree has the old sticky-positioning classes.
    const sticky = container.querySelector('.sticky.top-0')
    expect(sticky).toBeNull()
  })
})
