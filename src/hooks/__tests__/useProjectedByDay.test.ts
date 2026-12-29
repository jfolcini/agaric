import { invoke } from '@tauri-apps/api/core'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makeProjectedEntry } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { projectedByDay, useProjectedByDay } from '@/hooks/useProjectedByDay'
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

describe('projectedByDay', () => {
  const entry = (
    id: string,
    projected_date: string,
    source: 'due_date' | 'scheduled_date',
    block = {},
  ) => makeProjectedEntry({ projected_date, source, block: { id, ...block } })
  const idsByDay = (days: ReturnType<typeof projectedByDay>) =>
    Object.fromEntries([...days].map(([day, entries]) => [day, entries.map((e) => e.block.id)]))
  const open = [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })]

  it('has each open task once a day, by priority, and none on a day it is on already', () => {
    const days = projectedByDay(
      [
        entry('A', '2026-12-02', 'due_date', { priority: '3' }),
        entry('A', '2026-12-02', 'scheduled_date', { priority: '3' }),
        entry('B', '2026-12-02', 'due_date', { priority: '1' }),
        entry('NOT_OPEN', '2026-12-02', 'due_date'),
        // Its due date's next turn, on the day it is scheduled for.
        entry('A', '2026-12-09', 'due_date', { scheduled_date: '2026-12-09' }),
        entry('B', '2026-12-10', 'scheduled_date', { due_date: '2026-12-10' }),
      ],
      open,
    )
    expect(idsByDay(days)).toEqual({ '2026-12-02': ['B', 'A'] })
  })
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
