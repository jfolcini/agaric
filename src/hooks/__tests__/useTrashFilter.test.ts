import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useTrashFilter } from '@/hooks/useTrashFilter'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useTrashFilter', () => {
  it('sets the text at once and the trimmed search text after 300 ms', () => {
    const { result } = renderHook(() => useTrashFilter())

    act(() => result.current.setFilterText(' apple '))
    expect(result.current.filterText).toBe(' apple ')
    expect(result.current.debouncedFilter).toBe('')

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(result.current.debouncedFilter).toBe('apple')
  })

  it('clearFilter resets both', () => {
    const { result } = renderHook(() => useTrashFilter())

    act(() => result.current.setFilterText('apple'))
    act(() => {
      vi.advanceTimersByTime(300)
    })
    act(() => result.current.clearFilter())

    expect(result.current.filterText).toBe('')
    expect(result.current.debouncedFilter).toBe('')
  })

  it('clearFilter cancels a pending update', () => {
    const { result } = renderHook(() => useTrashFilter())

    act(() => result.current.setFilterText('xyz'))
    act(() => result.current.clearFilter())
    act(() => {
      vi.advanceTimersByTime(300)
    })

    expect(result.current.debouncedFilter).toBe('')
  })
})
