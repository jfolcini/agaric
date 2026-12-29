import { invoke } from '@tauri-apps/api/core'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makeProjectedEntry } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useProjectedByDay } from '@/hooks/useProjectedByDay'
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

describe('useProjectedByDay', () => {
  it('reads from today to the last day, every page of it', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_PAGES' })
    read
      .mockReturnValueOnce(pageOf('2026-12-30', 'C'))
      .mockReturnValueOnce(pageOf('2027-01-01', null))
    const tasks = [TASK]
    const { result } = renderHook(() => useProjectedByDay(WEEK, tasks))
    await waitFor(() => expect([...result.current.keys()]).toEqual(['2026-12-30', '2027-01-01']))
    const asked = { startDate: '2026-12-29', endDate: '2027-01-01', limit: 500 }
    expect(read.mock.calls).toEqual([
      [expect.objectContaining({ ...asked, cursor: null })],
      [expect.objectContaining({ ...asked, cursor: 'C' })],
    ])
  })

  it('reads nothing for days gone by, or with no open task', () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_NONE' })
    const tasks = [TASK]
    renderHook(() => useProjectedByDay(['2026-12-27', '2026-12-28'], tasks))
    renderHook(() => useProjectedByDay(WEEK, []))
    expect(read).not.toHaveBeenCalled()
  })

  it('says when they could not be read', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_FAILS' })
    read.mockImplementationOnce(() => {
      throw new Error('no such table')
    })
    const tasks = [TASK]
    const { result } = renderHook(() => useProjectedByDay(WEEK, tasks))
    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledExactlyOnceWith(t('duePanel.loadAgendaFailed'), {
        id: 'due-panel-load-failed',
      }),
    )
    expect(result.current.size).toBe(0)
  })
})
