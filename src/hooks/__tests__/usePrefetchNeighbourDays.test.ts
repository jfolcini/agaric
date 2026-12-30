/**
 * usePrefetchNeighbourDays: the days beside the one shown are read ahead, once
 * its own notes are in and the user has stayed on it.
 */

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const prefetchPageSubtree = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prefetch-page-subtree', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/prefetch-page-subtree')>()),
  prefetchPageSubtree,
}))

const stores = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  getPageStore: (pageId: string) => stores.get(pageId),
}))

import { usePrefetchNeighbourDays } from '@/hooks/usePrefetchNeighbourDays'
import { PAGE_PREFETCH_DWELL_MS } from '@/lib/prefetch-page-subtree'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const PAGES = new Map([
  ['2024-12-31', 'BEFORE'],
  ['2025-01-01', 'SHOWN'],
  ['2025-01-03', 'NEXT_BUT_ONE'],
  ['2025-01-02', 'AFTER'],
])
const readAhead = () => prefetchPageSubtree.mock.calls.map(([, pageId]) => pageId)
const pass = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })
const stay = () => pass(PAGE_PREFETCH_DWELL_MS)

describe('usePrefetchNeighbourDays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    prefetchPageSubtree.mockClear()
    useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  })
  afterEach(() => {
    vi.useRealTimers()
    stores.clear()
  })

  it('reads the days on either side after a moment, and none of a day passed over', () => {
    const { rerender } = renderHook(
      ({ dateStr }) => usePrefetchNeighbourDays({ dateStr, pageId: null }, PAGES),
      { initialProps: { dateStr: '2025-01-03' } },
    )
    pass(PAGE_PREFETCH_DWELL_MS - 1)
    rerender({ dateStr: '2025-01-01' })
    stay()
    expect(prefetchPageSubtree.mock.calls).toEqual([
      ['SPACE', 'BEFORE'],
      ['SPACE', 'AFTER'],
    ])
  })

  it('waits for the notes of the day shown', () => {
    const store = createPageBlockStore('SHOWN')
    stores.set('SHOWN', store)
    store.setState({ loading: true, blocks: [] })
    renderHook(() => usePrefetchNeighbourDays({ dateStr: '2025-01-01', pageId: 'SHOWN' }, PAGES))
    stay()
    act(() => store.setState({}))
    expect(readAhead()).toEqual([])
    act(() => store.setState({ loading: false }))
    expect(readAhead()).toEqual(['BEFORE', 'AFTER'])
    act(() => store.setState({ loading: true }))
    act(() => store.setState({ loading: false }))
    expect(readAhead()).toHaveLength(2)
  })

  it('reads nothing outside Day, nor before the pages of the days are known', () => {
    renderHook(() => usePrefetchNeighbourDays(null, PAGES))
    renderHook(() => usePrefetchNeighbourDays({ dateStr: '2025-01-01', pageId: 'SHOWN' }, null))
    stay()
    expect(readAhead()).toEqual([])
  })
})
