/**
 * Tests for useJournalFollowsToday: when the journal's date moves to the new
 * today. What moves is the store's (`useJournalStore.test.ts`).
 */

import { act, fireEvent, renderHook } from '@testing-library/react'
import { addDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useJournalFollowsToday } from '@/hooks/useJournalFollowsToday'
import { formatDate } from '@/lib/date-utils'
import { useJournalStore } from '@/stores/journal'

const shownDay = () => formatDate(useJournalStore.getState().currentDate)

describe('useJournalFollowsToday', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 0))
    useJournalStore.setState({ knownToday: '2026-12-31', currentDate: new Date() })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('moves at midnight when nobody is writing', () => {
    renderHook(() => useJournalFollowsToday())
    act(() => void vi.advanceTimersByTime(59_000))
    expect(shownDay()).toBe('2026-12-31')
    act(() => void vi.advanceTimersByTime(1000))
    expect(shownDay()).toBe('2027-01-01')
  })

  it('lets the first click after a sleep do its own work: the next day is today', () => {
    renderHook(() => useJournalFollowsToday())
    vi.setSystemTime(new Date(2027, 0, 1, 8, 0))
    const nextDay = document.createElement('button')
    document.body.append(nextDay)
    nextDay.addEventListener('click', () => {
      const { currentDate, setCurrentDate } = useJournalStore.getState()
      setCurrentDate(addDays(currentDate, 1))
    })
    fireEvent.pointerDown(nextDay)
    fireEvent.click(nextDay)
    nextDay.remove()
    expect(shownDay()).toBe('2027-01-01')
  })

  it.each([
    ['a key', () => fireEvent.keyDown(document.body, { key: 'a' })],
    ['input without a key, as a phone keyboard sends', () => fireEvent.input(document.body)],
  ])('waits for a minute without writing, seen by %s', (_by, write) => {
    renderHook(() => useJournalFollowsToday())
    act(() => void vi.advanceTimersByTime(50_000))
    write()
    act(() => void vi.advanceTimersByTime(40_000))
    // Half a minute into the new day, still writing.
    write()
    act(() => void vi.advanceTimersByTime(59_000))
    expect(shownDay()).toBe('2026-12-31')
    act(() => void vi.advanceTimersByTime(1000))
    expect(shownDay()).toBe('2027-01-01')
  })
})
