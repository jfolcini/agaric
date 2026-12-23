import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { compareValues, useQuerySorting } from '@/hooks/useQuerySorting'
import type { PropertyRow } from '@/lib/bindings'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

describe('compareValues', () => {
  it('returns 0 when both values are null', () => {
    expect(compareValues(null, null, 'asc')).toBe(0)
    expect(compareValues(null, null, 'desc')).toBe(0)
  })

  it('sorts null last in ascending', () => {
    expect(compareValues(null, 'a', 'asc')).toBeGreaterThan(0)
    expect(compareValues('a', null, 'asc')).toBeLessThan(0)
    // Also beside a value that comes after the word "null".
    expect(compareValues(null, 'zeta', 'asc')).toBeGreaterThan(0)
    expect(compareValues('zeta', null, 'asc')).toBeLessThan(0)
  })

  it('sorts null first in descending', () => {
    expect(compareValues(null, 'a', 'desc')).toBeLessThan(0)
    expect(compareValues('a', null, 'desc')).toBeGreaterThan(0)
  })

  it('compares strings ascending', () => {
    expect(compareValues('alpha', 'beta', 'asc')).toBeLessThan(0)
    expect(compareValues('beta', 'alpha', 'asc')).toBeGreaterThan(0)
    expect(compareValues('same', 'same', 'asc')).toBe(0)
  })

  it('compares a number with a text as text', () => {
    expect(compareValues(2, 'ten', 'asc')).toBeLessThan(0)
    expect(compareValues('ten', 2, 'asc')).toBeGreaterThan(0)
  })

  it('compares strings descending', () => {
    expect(compareValues('alpha', 'beta', 'desc')).toBeGreaterThan(0)
    expect(compareValues('beta', 'alpha', 'desc')).toBeLessThan(0)
    // -0 and 0 are equivalent for sorting purposes
    expect(compareValues('same', 'same', 'desc')).toBeCloseTo(0)
  })
})

describe('useQuerySorting', () => {
  const blockA = makeBlock({ id: 'A', content: 'Alpha' })
  const blockB = makeBlock({ id: 'B', content: 'Beta' })
  const blockC = makeBlock({ id: 'C', content: 'Charlie' })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns results unchanged when no sorting applied', () => {
    const results = [blockB, blockA, blockC]
    const { result } = renderHook(() => useQuerySorting({ results }))

    expect(result.current.sortedResults).toBe(results)
    expect(result.current.sortKey).toBeNull()
    expect(result.current.sortDir).toBe('asc')
  })

  it('sorts by content ascending', () => {
    const results = [blockB, blockA, blockC]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('content')
    })

    expect(result.current.sortKey).toBe('content')
    expect(result.current.sortDir).toBe('asc')
    expect(result.current.sortedResults.map((b) => b.content)).toEqual(['Alpha', 'Beta', 'Charlie'])
  })

  it('sorts by content descending on second click', () => {
    const results = [blockB, blockA, blockC]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('content')
    })
    act(() => {
      result.current.handleColumnSort('content')
    })

    expect(result.current.sortDir).toBe('desc')
    expect(result.current.sortedResults.map((b) => b.content)).toEqual(['Charlie', 'Beta', 'Alpha'])
  })

  it('toggles direction on same key', () => {
    const results = [blockA, blockB]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('content')
    })
    expect(result.current.sortDir).toBe('asc')

    act(() => {
      result.current.handleColumnSort('content')
    })
    expect(result.current.sortDir).toBe('desc')

    act(() => {
      result.current.handleColumnSort('content')
    })
    expect(result.current.sortDir).toBe('asc')
  })

  it('resets to ascending when switching to a different key', () => {
    const results = [
      makeBlock({ id: 'A', content: 'Alpha', todo_state: 'DONE' }),
      makeBlock({ id: 'B', content: 'Beta', todo_state: 'TODO' }),
    ]
    const { result } = renderHook(() => useQuerySorting({ results }))

    // Sort by content, then toggle to desc
    act(() => {
      result.current.handleColumnSort('content')
    })
    act(() => {
      result.current.handleColumnSort('content')
    })
    expect(result.current.sortDir).toBe('desc')

    // Switch to todo_state — should reset to asc
    act(() => {
      result.current.handleColumnSort('todo_state')
    })
    expect(result.current.sortKey).toBe('todo_state')
    expect(result.current.sortDir).toBe('asc')
  })

  it('null values sort last in ascending', () => {
    const results = [
      makeBlock({ id: 'A', content: 'Alpha', priority: null }),
      makeBlock({ id: 'B', content: 'Beta', priority: '1' }),
      makeBlock({ id: 'C', content: 'Charlie', priority: '2' }),
    ]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('priority')
    })

    expect(result.current.sortedResults.map((b) => b.priority)).toEqual(['1', '2', null])
  })

  it('null values sort first in descending', () => {
    const results = [
      makeBlock({ id: 'A', content: 'Alpha', priority: null }),
      makeBlock({ id: 'B', content: 'Beta', priority: '1' }),
      makeBlock({ id: 'C', content: 'Charlie', priority: '2' }),
    ]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('priority')
    })
    act(() => {
      result.current.handleColumnSort('priority')
    })

    expect(result.current.sortDir).toBe('desc')
    expect(result.current.sortedResults.map((b) => b.priority)).toEqual([null, '2', '1'])
  })

  function property(key: string, value: Partial<PropertyRow>): PropertyRow {
    return {
      key,
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
      ...value,
    }
  }

  /** The ids of `blockA`, `blockB` and `blockC` after one click on `key`'s heading. */
  function sortedBy(key: string, propertyRows: Record<string, PropertyRow[]>) {
    const results = [blockA, blockB, blockC]
    const { result } = renderHook(() => useQuerySorting({ results, propertyRows }))
    act(() => {
      result.current.handleColumnSort(`prop:${key}`)
    })
    return () => result.current.sortedResults.map((b) => b.id)
  }

  it('sorts by a property column, a block without the property last', () => {
    const ids = sortedBy('area', {
      A: [property('area', { value_text: 'gamma' })],
      C: [property('area', { value_text: 'beta' })],
    })
    expect(ids()).toEqual(['C', 'A', 'B'])
  })

  it('sorts numbers by size, not as text', () => {
    const ids = sortedBy('pages', {
      A: [property('pages', { value_num: 1000 })],
      B: [property('pages', { value_num: 96 })],
      C: [property('pages', { value_num: 250 })],
    })
    expect(ids()).toEqual(['B', 'C', 'A'])
  })

  it('sorts pages by their titles, also when a title arrives later', () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE' })
    useResolveStore.setState({ cache: new Map(), version: 0 })
    useResolveStore.getState().batchSet([
      { id: 'REF1', title: 'Zoe', deleted: false },
      { id: 'REF3', title: 'Mia', deleted: false },
    ])
    const ids = sortedBy('author', {
      A: [property('author', { value_ref: 'REF1' })],
      B: [property('author', { value_list: ['REF2', 'REF1'] })],
      C: [property('author', { value_ref: 'REF3' })],
    })
    expect(ids()).toEqual(['C', 'B', 'A'])
    act(() => useResolveStore.getState().set('REF2', 'Ada', false))
    expect(ids()).toEqual(['B', 'C', 'A'])
  })

  // A list sorts by its first item; one holding only a longer first
  // item's prefix ties with it rather than sorting before it, as its joined
  // text would.
  it('sorts a list column by its first item, a block without it last', () => {
    const ids = sortedBy('authors', {
      B: [property('authors', { value_list: ['Ann', 'Zed'] })],
      C: [property('authors', { value_list: ['Ann'] })],
    })
    expect(ids()).toEqual(['B', 'C', 'A'])
  })

  it('is stable for rows with equal sort keys', () => {
    const results = [
      makeBlock({ id: 'A', content: 'same' }),
      makeBlock({ id: 'B', content: 'same' }),
      makeBlock({ id: 'C', content: 'same' }),
    ]
    const { result } = renderHook(() => useQuerySorting({ results }))

    act(() => {
      result.current.handleColumnSort('content')
    })

    expect(result.current.sortedResults.map((b) => b.id)).toEqual(['A', 'B', 'C'])
  })
})
