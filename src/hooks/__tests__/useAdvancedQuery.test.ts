/**
 * Tests for useAdvancedQuery.
 *
 * Validates that the hook threads the new engine inputs (fulltext / sort /
 * groupBy / aggregates) into `runAdvancedQuery`, surfaces `groups` and
 * `aggregates` from the response, and handles grouped pagination over the same
 * cursor. IPC is mocked at the hand-written wrapper boundary.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

// `runAdvancedQuery` and `batchResolve` retired their
// hand-written wrappers; the hook calls `commands.*` and unwraps the `Result`
// envelope, so the spies resolve raw data and the mock wraps it.
const { mockedResolve, mockedRun } = vi.hoisted(() => ({
  mockedResolve: vi.fn(),
  mockedRun: vi.fn(),
}))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      batchResolve: (...args: unknown[]) =>
        mockedResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
      runAdvancedQuery: (...args: unknown[]) =>
        mockedRun(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { makeBlockRow } from '@/__tests__/fixtures'
import { useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import type {
  AdvancedQueryResponse,
  AggregateSpec,
  FilterExpr,
  GroupSpec,
  QueryGroup,
  SortKey,
} from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const SPACE = 'SPACE_A'

function makeResponse(over: Partial<AdvancedQueryResponse> = {}): AdvancedQueryResponse {
  return { rows: [], nextCursor: null, hasMore: false, totalCount: 0, ...over }
}

beforeEach(() => {
  vi.clearAllMocks()
  // The TanStack client is a module-level singleton shared across tests; clear
  // its cache so a prior test's cached pages can't satisfy this test's query.
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: SPACE })
  mockedResolve.mockResolvedValue([])
  mockedRun.mockResolvedValue(makeResponse())
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('useAdvancedQuery — D2 inputs', () => {
  // The engine requires a space; with none known nothing runs.
  it('dispatches nothing while there is no active space', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.results).toEqual([])
    expect(mockedRun).not.toHaveBeenCalled()
    expect(mockedResolve).not.toHaveBeenCalled()
  })

  it('omits the optional inputs entirely when unset (minimal wire shape)', async () => {
    renderHook(() => useAdvancedQuery({ filters: [] }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith({
      spaceId: SPACE,
      filter: { type: 'And', children: [] },
      limit: 50,
    })
  })

  it('asks for the days a word names, which the engine does not read', async () => {
    const filterExpr: FilterExpr = {
      type: 'Leaf',
      primitive: { type: 'DueDate', predicate: { type: 'On', date: 'this-week' } },
    }
    renderHook(() => useAdvancedQuery({ filters: [], filterExpr }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)
    expect(mockedRun.mock.calls[0]?.[0].filter).toEqual({
      type: 'Leaf',
      primitive: { type: 'DueDate', predicate: { type: 'Between', from: day, to: day } },
    })
  })

  it('threads fulltext / sort / aggregates into the request', async () => {
    const sort: SortKey[] = [{ source: { type: 'Relevance' } }]
    const aggregates: AggregateSpec[] = [{ op: 'count', target: null }]
    renderHook(() => useAdvancedQuery({ filters: [], fulltext: '  hello  ', sort, aggregates }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith({
      spaceId: SPACE,
      filter: { type: 'And', children: [] },
      limit: 50,
      fulltext: 'hello', // trimmed
      sort,
      aggregates,
    })
  })

  it('asks for weeks from a Sunday where weeks start on one', async () => {
    writePreference(PREFERENCES.weekStart, 0)
    onTestFinished(() => writePreference(PREFERENCES.weekStart, 1))
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(mockedRun).toHaveBeenCalledWith(expect.objectContaining({ weekStartsSunday: true }))
  })

  it('drops a stale Relevance sort key when no full-text term is set', async () => {
    // The engine rejects `SortSource::Relevance` without a `fulltext` term;
    // the picker only offers it while a term is set, but a stale key can
    // survive the term being cleared. The hook must sanitise it out.
    const sort: SortKey[] = [
      { source: { type: 'Relevance' } },
      { source: { type: 'Column', name: 'created' }, desc: true },
    ]
    renderHook(() => useAdvancedQuery({ filters: [], sort }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith({
      spaceId: SPACE,
      filter: { type: 'And', children: [] },
      limit: 50,
      // Relevance dropped; the Column key survives.
      sort: [{ source: { type: 'Column', name: 'created' }, desc: true }],
    })
  })

  it('leaves out a property sort until its property is picked', async () => {
    const byProperty = (key: string): SortKey => ({ source: { type: 'Property', key } })
    const sort = [byProperty(''), byProperty('rating')]
    renderHook(() => useAdvancedQuery({ filters: [], sort }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun.mock.calls[0]?.[0]).toMatchObject({ sort: [byProperty('rating')] })
  })

  it('keeps the Relevance sort key when a full-text term IS set', async () => {
    const sort: SortKey[] = [{ source: { type: 'Relevance' } }]
    renderHook(() => useAdvancedQuery({ filters: [], fulltext: 'hi', sort }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith(expect.objectContaining({ fulltext: 'hi', sort }))
  })

  it('does NOT send a whitespace-only fulltext', async () => {
    renderHook(() => useAdvancedQuery({ filters: [], fulltext: '   ' }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    const arg = mockedRun.mock.calls[0]?.[0] as Record<string, unknown>
    expect(arg).not.toHaveProperty('fulltext')
  })

  it('sends a pre-compiled filterExpr VERBATIM, bypassing the flat filters', async () => {
    const filterExpr: FilterExpr = {
      type: 'Or',
      children: [
        { type: 'Leaf', primitive: { type: 'Tag', tag: 'a' } },
        { type: 'Not', child: { type: 'Leaf', primitive: { type: 'Tag', tag: 'b' } } },
      ],
    }
    // A non-empty flat `filters` is also supplied to prove `filterExpr` wins.
    renderHook(() => useAdvancedQuery({ filters: [{ type: 'Tag', tag: 'ignored' }], filterExpr }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith({
      spaceId: SPACE,
      filter: filterExpr, // verbatim; flat `filters` ignored
      limit: 50,
    })
  })

  it('falls back to the flat conjunction when no filterExpr is supplied', async () => {
    renderHook(() => useAdvancedQuery({ filters: [{ type: 'Tag', tag: 'x' }] }))
    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    expect(mockedRun).toHaveBeenCalledWith({
      spaceId: SPACE,
      filter: { type: 'And', children: [{ type: 'Leaf', primitive: { type: 'Tag', tag: 'x' } }] },
      limit: 50,
    })
  })

  it('surfaces global aggregates from the response', async () => {
    mockedRun.mockResolvedValue(
      makeResponse({ aggregates: [{ op: 'count', value: null, count: 7 }] }),
    )
    const { result } = renderHook(() =>
      useAdvancedQuery({ filters: [], aggregates: [{ op: 'count', target: null }] }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.aggregates).toEqual([{ op: 'count', value: null, count: 7 }])
    expect(result.current.groups).toBeNull()
  })
})

// The error banner shows the failure through `formatErrorForDisplay`.
describe('useAdvancedQuery — a rejected query', () => {
  it('shows an Error without its Rust display prefix', async () => {
    mockedRun.mockRejectedValue(new Error('Validation error: sort key unknown'))
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))

    await waitFor(() => {
      expect(result.current.error).toBe('sort key unknown')
    })
  })

  it('translates a coded validation refusal by its code', async () => {
    mockedRun.mockRejectedValue({ kind: 'validation', code: 'InvalidFilter', message: 'bad key' })
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))

    await waitFor(() => {
      expect(result.current.error).toBe(t('pageBrowser.filter.invalidFilter'))
    })
  })

  it('shows the generic copy for a storage failure', async () => {
    mockedRun.mockRejectedValue({ kind: 'database', message: 'Database error: locked' })
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))

    await waitFor(() => {
      expect(result.current.error).toBe(t('query.failed'))
    })
  })
})

describe('useAdvancedQuery — grouped mode', () => {
  const groupBy: GroupSpec = { key: { type: 'Tag' } }

  function makeGroup(over: Partial<QueryGroup> = {}): QueryGroup {
    return { key: 'Tag', count: 3, members: [], ...over }
  }

  it('surfaces groups and total GROUP count, leaving results empty', async () => {
    mockedRun.mockResolvedValue(
      makeResponse({
        groups: [makeGroup({ key: 'project', count: 2 })],
        totalCount: 1,
      }),
    )
    const { result } = renderHook(() => useAdvancedQuery({ filters: [], groupBy }))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(mockedRun).toHaveBeenCalledWith(expect.objectContaining({ groupBy }))
    expect(result.current.groups).toHaveLength(1)
    expect(result.current.groups?.[0]).toMatchObject({ key: 'project', count: 2 })
    expect(result.current.results).toEqual([])
    expect(result.current.totalCount).toBe(1)
  })

  it('says what the groups are of while those of the next grouping are read', async () => {
    mockedRun
      .mockResolvedValueOnce(makeResponse({ groups: [makeGroup({ key: 'TODO' })] }))
      .mockReturnValueOnce(new Promise(() => {}))
    const state: GroupSpec = { key: { type: 'State' } }
    const { result, rerender } = renderHook(
      (by: GroupSpec) => useAdvancedQuery({ filters: [], groupBy: by }),
      { initialProps: state },
    )
    await waitFor(() => expect(result.current.groups).toHaveLength(1))

    rerender({ key: { type: 'DateBucket', source: 'due', unit: 'week' } })
    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(2))
    expect(result.current.groups?.[0]?.key).toBe('TODO')
    expect(result.current.groupedBy).toEqual(state)
  })

  it('paginates over groups via the same cursor', async () => {
    mockedRun
      .mockResolvedValueOnce(
        makeResponse({
          groups: [makeGroup({ key: 'g1' })],
          nextCursor: 'GCUR',
          hasMore: true,
          totalCount: 2,
        }),
      )
      .mockResolvedValueOnce(makeResponse({ groups: [makeGroup({ key: 'g2' })], totalCount: null }))

    const { result } = renderHook(() => useAdvancedQuery({ filters: [], groupBy }))
    await waitFor(() => expect(result.current.groups).toHaveLength(1))
    expect(result.current.hasMore).toBe(true)

    result.current.handleLoadMore()
    await waitFor(() => expect(result.current.groups).toHaveLength(2))
    // Second call carried the group-level cursor.
    expect(mockedRun).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'GCUR', groupBy }))
    expect(result.current.groups?.map((g) => g.key)).toEqual(['g1', 'g2'])
  })

  it('resolves the titles of the keys and the members inside each group', async () => {
    mockedRun.mockResolvedValue(
      makeResponse({
        groups: [
          makeGroup({
            key: 'DONE',
            groups: [
              makeGroup({
                key: 'PAGE_1',
                members: [{ id: 'B1', page_id: 'PAGE_2' } as QueryGroup['members'][number]],
              }),
              // The rows on no page.
              makeGroup({ key: '' }),
            ],
            groupCount: 2,
          }),
        ],
      }),
    )
    renderHook(() =>
      useAdvancedQuery({
        filters: [],
        groupBy: { key: { type: 'State' }, inner: { type: 'Page' } },
      }),
    )
    await waitFor(() =>
      expect(mockedResolve).toHaveBeenCalledWith(['PAGE_2', 'PAGE_1'], expect.anything()),
    )
  })
})

describe('useAdvancedQuery — a change made elsewhere', () => {
  const leaf = (value: string): FilterExpr => ({
    type: 'Leaf',
    primitive: { type: 'State', values: [value], exclude: false },
  })
  const askedFor = (value: string): unknown[] =>
    mockedRun.mock.calls.filter(([request]) => JSON.stringify(request.filter).includes(value))

  it.each([
    ['the graph structure', recordGraphStructureChange],
    ['a block property', recordBlockPropertyChange],
  ])('re-reads every loaded page in place when %s changes', async (_axis, record) => {
    let content = 'before'
    mockedRun.mockImplementation(async ({ cursor }: { cursor?: string }) =>
      makeResponse(
        cursor === undefined
          ? { rows: [makeBlockRow({ id: 'A', content })], nextCursor: 'C1', hasMore: true }
          : { rows: [makeBlockRow({ id: 'B', content })] },
      ),
    )
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    act(() => result.current.handleLoadMore())
    await waitFor(() => expect(result.current.results).toHaveLength(2))

    content = 'after'
    act(() => record())

    await waitFor(() =>
      expect(result.current.results.map((row) => [row.id, row.content])).toEqual([
        ['A', 'after'],
        ['B', 'after'],
      ]),
    )
  })

  // `loading` dims the rows and takes no press on them.
  it('leaves the rows in reach while it reads them again', async () => {
    mockedRun.mockResolvedValue(makeResponse({ rows: [makeBlockRow({ id: 'A' })] }))
    const { result } = renderHook(() => useAdvancedQuery({ filters: [] }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    let answer: () => void = () => {}
    mockedRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(makeResponse({ rows: [makeBlockRow({ id: 'B' })] }))
        }),
    )

    act(() => recordGraphStructureChange())
    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(2))

    expect(result.current.results.map((row) => row.id)).toEqual(['A'])
    expect(result.current.loading).toBe(false)
    answer()
    await waitFor(() => expect(result.current.results.map((row) => row.id)).toEqual(['B']))
  })

  it('reads each column of a board once', async () => {
    const { result } = renderHook(() => [
      useAdvancedQuery({ filters: [], filterExpr: leaf('TODO') }),
      useAdvancedQuery({ filters: [], filterExpr: leaf('DONE') }),
    ])
    await waitFor(() => expect(result.current.every((column) => !column.loading)).toBe(true))
    mockedRun.mockClear()

    act(() => recordBlockPropertyChange())

    await waitFor(() => expect(mockedRun).toHaveBeenCalled())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(askedFor('TODO')).toHaveLength(1)
    expect(askedFor('DONE')).toHaveLength(1)
  })
})
