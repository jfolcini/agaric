/**
 * Tests for useAutocompleteSources.
 *
 * Validates:
 *  - Null anchor returns empty.
 *  - Static projections (state / priority / date) filter by prefix.
 *  - Path anchor projects path-history via the mocked module.
 *  - Tag anchor debounces, maps results, keeps stale items in-flight,
 *    and discards stale resolutions.
 *  - PropKey IPC is cached at module scope across re-renders.
 *  - IPC rejections are logged via `logger.warn` and don't throw.
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PropertyDefinition, TagCacheRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { getPathHistory } from '@/lib/path-history'
import type { AutocompleteAnchor } from '@/lib/search-query/autocomplete'

// The propKey source resolves through `propertyKeysQueryFn`
// (`@/lib/property-keys-cache`), which calls `commands.listPropertyKeys` from
// `@/lib/bindings` and unwraps the `Result` envelope. Likewise the propValue
// source resolves through `propertyValuesQueryFn`
// (`@/lib/property-values-cache`, #2927 phase 4), which calls
// `commands.listPropertyValues` directly. `listPropertyKeys` /
// `listPropertyValues` no longer exist as hand-written wrappers (dead,
// #4410) — the hoisted mocks below back the `commands.*` surface only, and
// are used directly (not via `vi.mocked(...)` on a wrapper import) for
// the assertions further down. `listTagsByPrefix` and `getPropertyDef` retired
// their hand-written wrappers too — their mocks resolve the
// `{ status: 'ok', data }` envelope the real `unwrap` at the call site expects.
const { mockListPropertyKeys, mockListPropertyValues, mockListTagsByPrefix, mockGetPropertyDef } =
  vi.hoisted(() => ({
    mockListPropertyKeys: vi.fn(),
    mockListPropertyValues: vi.fn(),
    mockListTagsByPrefix: vi.fn(),
    mockGetPropertyDef: vi.fn(),
  }))

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listPropertyKeys: mockListPropertyKeys,
      listPropertyValues: mockListPropertyValues,
      listTagsByPrefix: (...args: unknown[]) =>
        mockListTagsByPrefix(...args).then((data: unknown) => ({ status: 'ok', data })),
      getPropertyDef: (...args: unknown[]) =>
        mockGetPropertyDef(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/path-history', () => ({
  getPathHistory: vi.fn(() => [] as string[]),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { STATE_VALUES, useAutocompleteSources } from '@/hooks/useAutocompleteSources'
import { _resetPropertyKeysCacheForTest } from '@/hooks/usePropertyKeysCache'
import { _resetPropertyValuesCacheForTest } from '@/lib/property-values-cache'
import { TASK_STATE_AUTOCOMPLETE_VALUES } from '@/lib/task-states'

const mockedListPropertyKeys = mockListPropertyKeys
const mockedListPropertyValues = mockListPropertyValues
const mockedGetPropertyDef = mockGetPropertyDef
const mockedGetPathHistory = vi.mocked(getPathHistory)

function propDef(key: string, valueType: string, options?: string[]): PropertyDefinition {
  return {
    key,
    value_type: valueType,
    options: options ? JSON.stringify(options) : null,
    created_at: '2024-01-01T00:00:00Z',
    builtin: false,
  }
}

function tag(name: string, id = `T-${name}`): TagCacheRow {
  return { tag_id: id, name, usage_count: 1, updated_at: '2024-01-01T00:00:00Z' }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  _resetPropertyKeysCacheForTest()
  _resetPropertyValuesCacheForTest()
  mockedGetPathHistory.mockReturnValue([])
  mockListTagsByPrefix.mockResolvedValue([])
  mockedListPropertyKeys.mockResolvedValue({ status: 'ok', data: [] } as never)
  mockedListPropertyValues.mockResolvedValue({ status: 'ok', data: [] } as never)
  mockedGetPropertyDef.mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useAutocompleteSources', () => {
  it('offers the exact task-state vocabulary plus the none sentinel', () => {
    expect(STATE_VALUES).toBe(TASK_STATE_AUTOCOMPLETE_VALUES)
    const anchor: AutocompleteAnchor = { active: 'state', query: '', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items.map((item) => item.value)).toEqual([
      'TODO',
      'DOING',
      'DONE',
      'CANCELLED',
      'none',
    ])
  })

  it('null anchor returns empty items and not loading', () => {
    const { result } = renderHook(() => useAutocompleteSources({ anchor: null, spaceId: 'S1' }))
    expect(result.current).toEqual({ items: [], loading: false })
  })

  it('state anchor filters STATE_VALUES by prefix', () => {
    const anchor: AutocompleteAnchor = { active: 'state', query: 'T', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items).toEqual([{ value: 'TODO' }])
    expect(result.current.loading).toBe(false)
  })

  // Negated kinds carry the negation signal but share the positive
  // value vocabulary, so the popover options must be identical.
  it('notState anchor filters STATE_VALUES like the positive state kind', () => {
    const anchor: AutocompleteAnchor = { active: 'notState', query: 'T', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items).toEqual([{ value: 'TODO' }])
    expect(result.current.loading).toBe(false)
  })

  it('notPriority anchor projects the same numeric levels as priority', () => {
    const anchor: AutocompleteAnchor = { active: 'notPriority', query: '', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items.map((i) => i.value)).toEqual(['1', '2', '3', 'none'])
    expect(result.current.loading).toBe(false)
  })

  it('priority anchor projects the numeric levels + none', () => {
    // Autocomplete must offer the real numeric priority
    // values (`PRIORITY_LEVELS`), not the stale hardcoded `A/B/C` that never
    // matched the filter parser.
    const anchor: AutocompleteAnchor = { active: 'priority', query: '', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items.map((i) => i.value)).toEqual(['1', '2', '3', 'none'])
    expect(result.current.loading).toBe(false)
  })

  it('due anchor with query "to" returns only "today"', () => {
    const anchor: AutocompleteAnchor = { active: 'due', query: 'to', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items).toEqual([{ value: 'today' }])
  })

  it('edited anchor lists the four named windows and a number of days', () => {
    const at = (query: string): AutocompleteAnchor => ({ active: 'edited', query, anchor: 0 })
    const { result, rerender } = renderHook(
      ({ anchor }) => useAutocompleteSources({ anchor, spaceId: 'S1' }),
      { initialProps: { anchor: at('') } },
    )
    expect(result.current.items.map((item) => item.value)).toEqual([
      'today',
      'this-week',
      'this-month',
      'older',
      '7d',
    ])
    rerender({ anchor: at('7') })
    expect(result.current).toEqual({ items: [{ value: '7d' }], loading: false })
  })

  it('pathInclude anchor projects path-history filtered by prefix', () => {
    mockedGetPathHistory.mockReturnValue(['Journal/*', 'Archive/2024'])
    const anchor: AutocompleteAnchor = { active: 'pathInclude', query: 'j', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items).toEqual([{ value: 'Journal/*' }])
    expect(result.current.loading).toBe(false)
    expect(mockedGetPathHistory).toHaveBeenCalledWith('S1')
  })

  it('pathExclude anchor shares the same path-history projection', () => {
    mockedGetPathHistory.mockReturnValue(['Journal/*', 'Archive/2024'])
    const anchor: AutocompleteAnchor = { active: 'pathExclude', query: 'a', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    expect(result.current.items).toEqual([{ value: 'Archive/2024' }])
    expect(result.current.loading).toBe(false)
  })

  it('tag anchor: debounces IPC by 150ms and maps rows to items', async () => {
    mockListTagsByPrefix.mockResolvedValueOnce([tag('project-x'), tag('project-y')])
    const anchor: AutocompleteAnchor = { active: 'tag', query: 'pro', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))

    // Before debounce flushes: IPC not yet called, loading true.
    expect(mockListTagsByPrefix).not.toHaveBeenCalled()
    expect(result.current.loading).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    // `commands.listTagsByPrefix` is positional: (prefix, limit, scope).
    expect(mockListTagsByPrefix).toHaveBeenCalledWith('pro', 20, {
      kind: 'active',
      space_id: 'S1',
    })
    expect(result.current.items).toEqual([{ value: 'project-x' }, { value: 'project-y' }])
    expect(result.current.loading).toBe(false)
  })

  it('tag anchor: keeps the previous items that still match while a new request is in flight', async () => {
    mockListTagsByPrefix.mockResolvedValueOnce([tag('alpha'), tag('apple')])
    const anchor1: AutocompleteAnchor = { active: 'tag', query: 'a', anchor: 0 }
    const { result, rerender } = renderHook(
      ({ a }: { a: AutocompleteAnchor }) => useAutocompleteSources({ anchor: a, spaceId: 'S1' }),
      { initialProps: { a: anchor1 } },
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(result.current.items.map((i) => i.value)).toEqual(['alpha', 'apple'])

    // Second query — schedule a slower resolution so we can inspect the
    // in-flight state with the previous items still visible.
    let resolveSecond: (rows: TagCacheRow[]) => void = () => {}
    mockListTagsByPrefix.mockReturnValueOnce(
      new Promise<TagCacheRow[]>((res) => {
        resolveSecond = res
      }),
    )

    rerender({ a: { active: 'tag', query: 'ap', anchor: 0 } })
    // Not even before the debounce fires does an item the query rules out show.
    expect(result.current.items.map((i) => i.value)).toEqual(['apple'])
    // Flush the debounce so the IPC actually fires.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    expect(result.current.items.map((i) => i.value)).toEqual(['apple'])
    expect(result.current.loading).toBe(true)

    await act(async () => {
      resolveSecond([tag('Apricot')])
      await Promise.resolve()
    })
    expect(result.current.items).toEqual([{ value: 'Apricot' }])
    expect(result.current.loading).toBe(false)
  })

  it('tag anchor: stale response does NOT clobber a newer batch', async () => {
    let resolveSlow: (rows: TagCacheRow[]) => void = () => {}
    mockListTagsByPrefix.mockReturnValueOnce(
      new Promise<TagCacheRow[]>((res) => {
        resolveSlow = res
      }),
    )
    const anchor1: AutocompleteAnchor = { active: 'tag', query: 'a', anchor: 0 }
    const { result, rerender } = renderHook(
      ({ a }: { a: AutocompleteAnchor }) => useAutocompleteSources({ anchor: a, spaceId: 'S1' }),
      { initialProps: { a: anchor1 } },
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    // Slow request now in-flight; second query supersedes it.
    mockListTagsByPrefix.mockResolvedValueOnce([tag('beta')])
    rerender({ a: { active: 'tag', query: 'b', anchor: 0 } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(result.current.items).toEqual([{ value: 'beta' }])

    // Stale slow response arrives last — should be discarded.
    await act(async () => {
      resolveSlow([tag('stale')])
      await Promise.resolve()
    })
    expect(result.current.items).toEqual([{ value: 'beta' }])
  })

  it('propKey anchor: IPC called once across re-renders within the same session', async () => {
    mockedListPropertyKeys.mockResolvedValue({
      status: 'ok',
      data: ['status', 'owner', 'estimate'],
    } as never)
    const { rerender, result } = renderHook(
      ({ a }: { a: AutocompleteAnchor }) => useAutocompleteSources({ anchor: a, spaceId: 'S1' }),
      { initialProps: { a: { active: 'propKey', query: '', anchor: 0 } as AutocompleteAnchor } },
    )
    // `useQuery` notifies observers via the notifyManager's `setTimeout(0)`
    // scheduler; under fake timers that must be flushed for the resolved data
    // to reach the hook result (there is no other state update to force a
    // re-render on the propKey path).
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockedListPropertyKeys).toHaveBeenCalledTimes(1)
    expect(result.current.items.map((i) => i.value)).toEqual(['status', 'owner', 'estimate'])

    rerender({ a: { active: 'propKey', query: 'o', anchor: 0 } })
    expect(mockedListPropertyKeys).toHaveBeenCalledTimes(1)
    expect(result.current.items).toEqual([{ value: 'owner' }])

    rerender({ a: { active: 'propKey', query: 'es', anchor: 0 } })
    expect(mockedListPropertyKeys).toHaveBeenCalledTimes(1)
    expect(result.current.items).toEqual([{ value: 'estimate' }])
  })

  it('tag IPC rejection logs via logger.warn and does not throw', async () => {
    const warnSpy = vi.spyOn(logger, 'warn')
    mockListTagsByPrefix.mockRejectedValueOnce(new Error('ipc-boom'))
    const anchor: AutocompleteAnchor = { active: 'tag', query: 'x', anchor: 0 }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    expect(warnSpy).toHaveBeenCalled()
    expect(result.current.items).toEqual([])
    expect(result.current.loading).toBe(false)
  })

  it('propValue anchor: surfaces fetched usage-ranked values for the key (#1425)', async () => {
    mockedListPropertyValues.mockResolvedValue({
      status: 'ok',
      data: ['done', 'todo', 'blocked'],
    } as never)
    const anchor: AutocompleteAnchor = {
      active: 'propValue',
      key: 'status',
      query: '',
      anchor: 0,
    }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockedListPropertyValues).toHaveBeenCalledWith('status', {
      kind: 'active',
      space_id: 'S1',
    })
    // Backend order is preserved (usage-ranked).
    expect(result.current.items.map((i) => i.value)).toEqual(['done', 'todo', 'blocked'])
    expect(result.current.loading).toBe(false)
  })

  it('propValue anchor: filters fetched values by the typed prefix', async () => {
    mockedListPropertyValues.mockResolvedValue({
      status: 'ok',
      data: ['done', 'todo', 'doing'],
    } as never)
    const { result, rerender } = renderHook(
      ({ a }: { a: AutocompleteAnchor }) => useAutocompleteSources({ anchor: a, spaceId: 'S1' }),
      {
        initialProps: {
          a: { active: 'propValue', key: 'status', query: '', anchor: 0 } as AutocompleteAnchor,
        },
      },
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    rerender({ a: { active: 'propValue', key: 'status', query: 'do', anchor: 0 } })
    expect(result.current.items.map((i) => i.value)).toEqual(['done', 'doing'])
  })

  it('propValue anchor: seeds a select definition options, preferred and deduped (#1425)', async () => {
    // Definition options lead; usage values follow; the overlapping `done`
    // is de-duplicated to the select-option position.
    mockedGetPropertyDef.mockResolvedValue(propDef('status', 'select', ['todo', 'doing', 'done']))
    mockedListPropertyValues.mockResolvedValue({
      status: 'ok',
      data: ['done', 'archived'],
    } as never)
    const anchor: AutocompleteAnchor = {
      active: 'propValue',
      key: 'status',
      query: '',
      anchor: 0,
    }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockedGetPropertyDef).toHaveBeenCalledWith('S1', 'status')
    // Select options first (todo, doing, done), then non-overlapping
    // usage values (archived). `done` appears once.
    expect(result.current.items.map((i) => i.value)).toEqual(['todo', 'doing', 'done', 'archived'])
  })

  it('propValue anchor: non-select definition does not seed options', async () => {
    mockedGetPropertyDef.mockResolvedValue(propDef('owner', 'text'))
    mockedListPropertyValues.mockResolvedValue({
      status: 'ok',
      data: ['alice', 'bob'],
    } as never)
    const anchor: AutocompleteAnchor = {
      active: 'propValue',
      key: 'owner',
      query: '',
      anchor: 0,
    }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.items.map((i) => i.value)).toEqual(['alice', 'bob'])
  })

  it('propValue anchor: values IPC rejection falls back to empty without throwing', async () => {
    mockedListPropertyValues.mockRejectedValueOnce(new Error('ipc-boom'))
    const anchor: AutocompleteAnchor = {
      active: 'propValue',
      key: 'status',
      query: '',
      anchor: 0,
    }
    const { result } = renderHook(() => useAutocompleteSources({ anchor, spaceId: 'S1' }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.items).toEqual([])
    expect(result.current.loading).toBe(false)
  })
})
