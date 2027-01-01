import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makeProjectedEntry } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useRepeatsToCome } from '@/hooks/useRepeatsToCome'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/lib/notify', () => ({ notify: { error: vi.fn() } }))

const TASK = makeBlock({ id: 'BINS', todo_state: 'TODO', due_date: '2026-12-29' })
const occurrence = (projected_date: string) => makeProjectedEntry({ projected_date, block: TASK })
const WEEK = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']

const pageOf = (day: string, next_cursor: string | null) => ({
  items: [occurrence(day)],
  next_cursor,
  has_more: next_cursor !== null,
  total_count: null,
})
const read = vi.fn((_args: unknown) => pageOf('2026-12-30', null))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 29, 23, 59) })
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ list_projected_agenda: read }))
  return () => vi.useRealTimers()
})

describe('useRepeatsToCome', () => {
  it('reads from today to the last day, every page of it', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_PAGES' })
    read
      .mockReturnValueOnce(pageOf('2026-12-30', 'C'))
      .mockReturnValueOnce(pageOf('2027-01-01', null))
    const { result } = renderHook(() => useRepeatsToCome(WEEK, true))
    await waitFor(() =>
      expect(result.current.map((e) => e.projected_date)).toEqual(['2026-12-30', '2027-01-01']),
    )
    const asked = { startDate: '2026-12-29', endDate: '2027-01-01', limit: 500 }
    expect(read.mock.calls).toEqual([
      [expect.objectContaining({ ...asked, cursor: null })],
      [expect.objectContaining({ ...asked, cursor: 'C' })],
    ])
  })

  it('reads them again when a text changes', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEXT' })
    read.mockReturnValue(pageOf('2026-12-30', null))
    const { result } = renderHook(() => useRepeatsToCome(WEEK, true))
    await waitFor(() => expect(result.current).toHaveLength(1))
    read.mockReturnValue(pageOf('2026-12-31', null))
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(result.current[0]?.projected_date).toBe('2026-12-31'))
  })

  it('reads nothing for days gone by, or when not wanted', () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_NONE' })
    renderHook(() => useRepeatsToCome(['2026-12-27', '2026-12-28'], true))
    renderHook(() => useRepeatsToCome(WEEK, false))
    expect(read).not.toHaveBeenCalled()
  })

  it('says when they could not be read', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_FAILS' })
    read.mockImplementationOnce(() => {
      throw new Error('no such table')
    })
    const { result } = renderHook(() => useRepeatsToCome(WEEK, true))
    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledExactlyOnceWith(t('duePanel.loadAgendaFailed'), {
        id: 'due-panel-load-failed',
      }),
    )
    expect(result.current).toEqual([])
  })
})
