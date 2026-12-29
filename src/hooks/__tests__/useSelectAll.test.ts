import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useSelectAll } from '@/hooks/useSelectAll'

function setup(first: { hasMore: boolean; loading?: boolean }) {
  const loadMore = vi.fn()
  const selectAll = vi.fn()
  const selected: ReadonlySet<string> = new Set()
  const base = { basis: 'a', loading: false, isError: false, loadMore, selected, selectAll }
  const { result, rerender } = renderHook((props) => useSelectAll(props), {
    initialProps: { ...base, ...first },
  })
  return {
    result,
    loadMore,
    selectAll,
    /** The list as it is now. */
    list: (now: Partial<typeof base> & { hasMore: boolean }) => rerender({ ...base, ...now }),
  }
}

describe('useSelectAll', () => {
  it('selects at once when the whole list is read', () => {
    const { result, loadMore, selectAll } = setup({ hasMore: false })
    act(() => result.current.selectAll())
    expect(selectAll).toHaveBeenCalledOnce()
    expect(loadMore).not.toHaveBeenCalled()
    expect(result.current.selectingAll).toBe(false)
  })

  it('reads one page after the other, then selects once', () => {
    const { result, loadMore, selectAll, list } = setup({ hasMore: true })
    act(() => result.current.selectAll())
    expect(loadMore).toHaveBeenCalledTimes(1)
    list({ hasMore: true, loading: true })
    expect(loadMore).toHaveBeenCalledTimes(1)
    list({ hasMore: true })
    expect(loadMore).toHaveBeenCalledTimes(2)
    list({ hasMore: true, loading: true })
    expect(result.current.selectingAll).toBe(true)
    expect(selectAll).not.toHaveBeenCalled()
    list({ hasMore: false })
    expect(selectAll).toHaveBeenCalledOnce()
    expect(result.current.selectingAll).toBe(false)
  })

  it.each([
    ['a page fails', { hasMore: true, isError: true }],
    ['the list becomes another', { hasMore: false, basis: 'b' }],
  ])('selects nothing once %s', (_name, now) => {
    const { result, selectAll, list } = setup({ hasMore: true })
    act(() => result.current.selectAll())
    list(now)
    list({ hasMore: false, basis: 'basis' in now ? now.basis : 'a' })
    expect(selectAll).not.toHaveBeenCalled()
    expect(result.current.selectingAll).toBe(false)
  })

  it('a row unticked meanwhile, or a clear, drops the one under way', () => {
    const { result, selectAll, list } = setup({ hasMore: true })
    act(() => result.current.selectAll())
    const selected: ReadonlySet<string> = new Set()
    list({ hasMore: true, selected })
    list({ hasMore: false, selected })
    expect(selectAll).not.toHaveBeenCalled()
  })
})
