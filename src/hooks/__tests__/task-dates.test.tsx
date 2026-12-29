/**
 * The write of a task's dates: which date moves, what is sent and returned, and
 * what the mounted pages show after it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { fieldsToMove, movedFields, rescheduleTask, writeDates } from '@/hooks/task-dates'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'

const mockedInvoke = vi.mocked(invoke)
const TASK = { id: 'BLOCK_1' }

let seq: number

beforeEach(() => {
  vi.clearAllMocks()
  seq = 0
  stubInvoke(mockedInvoke, {
    set_property_batch: () => ({ updated: 1, op_refs: [{ device_id: 'dev', seq: ++seq }] }),
  })
})

describe('movedFields', () => {
  it.each([
    ['a task with no date', { due_date: null, scheduled_date: null }, 'due_date'],
    [
      'a task that is only scheduled',
      { due_date: null, scheduled_date: '2026-04-10' },
      'scheduled_date',
    ],
    [
      'a task with both dates',
      { due_date: '2026-04-09', scheduled_date: '2026-04-10' },
      'due_date',
    ],
  ])('moves one date of %s', (_name, task, moved) => {
    expect(movedFields(task)).toEqual([moved])
    expect(movedFields(task, [])).toEqual([moved])
  })

  it('moves the fields it is told to, whatever dates the task has', () => {
    const task = { due_date: '2026-04-09', scheduled_date: null }
    expect(movedFields(task, ['scheduled_date'])).toEqual(['scheduled_date'])
    expect(movedFields(task, ['due_date', 'scheduled_date'])).toEqual([
      'due_date',
      'scheduled_date',
    ])
  })
})

/**
 * Mounts two page stores the way the weekly view does (one provider per day
 * page): `PAGE_OWNER` holds `BLOCK_1`, `PAGE_OTHER` does not.
 */
function mountPageStores() {
  render(
    <>
      <PageBlockStoreProvider pageId="PAGE_OWNER">{null}</PageBlockStoreProvider>
      <PageBlockStoreProvider pageId="PAGE_OTHER">{null}</PageBlockStoreProvider>
    </>,
  )
  const owner = getPageStore('PAGE_OWNER')
  const other = getPageStore('PAGE_OTHER')
  if (!owner || !other) throw new Error('page stores not registered')
  const dates = { due_date: '2026-04-10', scheduled_date: '2026-04-11' }
  act(() => {
    owner.setState({
      blocks: ['BLOCK_1', 'BLOCK_3'].map((id) =>
        makeBlock({ id, page_id: 'PAGE_OWNER', ...dates }),
      ),
    })
    other.setState({ blocks: [makeBlock({ id: 'BLOCK_2', page_id: 'PAGE_OTHER', ...dates })] })
  })
  return { ownRow: (id = 'BLOCK_1') => owner.getState().blocksById.get(id), other }
}

describe('rescheduleTask', () => {
  it('writes only the dates it is given, and returns the ops of each', async () => {
    await expect(
      rescheduleTask(TASK, { due_date: '2026-04-15', scheduled_date: null }),
    ).resolves.toEqual({
      refs: [
        { device_id: 'dev', seq: 1 },
        { device_id: 'dev', seq: 2 },
      ],
    })
    await rescheduleTask(TASK, { scheduled_date: '2026-04-16' })
    expect(mockedInvoke.mock.calls.map(([, args]) => args)).toEqual([
      { blockIds: ['BLOCK_1'], key: 'due_date', value: '2026-04-15' },
      { blockIds: ['BLOCK_1'], key: 'scheduled_date', value: null },
      { blockIds: ['BLOCK_1'], key: 'scheduled_date', value: '2026-04-16' },
    ])
  })

  it('puts the dates on the task in the page that shows it, and nowhere else', async () => {
    const { ownRow, other } = mountPageStores()
    const otherBlocks = other.getState().blocks

    await act(() => rescheduleTask(TASK, { due_date: '2026-04-15' }))
    expect(ownRow()).toMatchObject({ due_date: '2026-04-15', scheduled_date: '2026-04-11' })

    await act(() => rescheduleTask(TASK, { due_date: null, scheduled_date: '2026-04-16' }))
    expect(ownRow()).toMatchObject({ due_date: null, scheduled_date: '2026-04-16' })
    expect(ownRow('BLOCK_3')).toMatchObject({
      due_date: '2026-04-10',
      scheduled_date: '2026-04-11',
    })
    expect(other.getState().blocks).toBe(otherBlocks)
  })

  it('puts a date on tasks of two pages in each of them', async () => {
    const { ownRow, other } = mountPageStores()
    const ids = ['BLOCK_1', 'BLOCK_2']
    await act(() => writeDates([{ ids, field: 'due_date', date: '2026-04-15' }]))
    expect(ownRow()?.due_date).toBe('2026-04-15')
    expect(other.getState().blocksById.get('BLOCK_2')?.due_date).toBe('2026-04-15')
  })

  it('throws a refused write, and leaves the page as it was', async () => {
    const { ownRow } = mountPageStores()
    const refusal = new Error('write failed')
    stubInvoke(mockedInvoke, { set_property_batch: () => Promise.reject(refusal) })

    await expect(rescheduleTask(TASK, { due_date: '2026-04-15' })).rejects.toBe(refusal)
    expect(ownRow()?.due_date).toBe('2026-04-10')
  })

  it('throws when the task is gone, which the command only skips', async () => {
    stubInvoke(mockedInvoke, { set_property_batch: () => ({ updated: 0, op_refs: [] }) })
    await expect(rescheduleTask(TASK, { due_date: '2026-04-15' })).rejects.toThrow('BLOCK_1')
  })
})

describe('fieldsToMove', () => {
  const DUE = '2026-12-04'
  const PLAN = '2026-12-01'
  const TO = '2026-12-07'
  it.each([
    // [what, scheduled, due, the dates that put it there, dropped on, the dates that move]
    ['its due day', PLAN, DUE, ['due_date'], TO, ['due_date']],
    ['its planned day', PLAN, DUE, ['scheduled_date'], TO, ['scheduled_date']],
    [
      'a day both dates are',
      DUE,
      DUE,
      ['due_date', 'scheduled_date'],
      TO,
      ['due_date', 'scheduled_date'],
    ],
    ['No date, undated', null, null, [], TO, ['due_date']],
    ['its notes, planned for another day', PLAN, null, [], TO, ['scheduled_date']],
    ['its notes, due another day', null, DUE, [], TO, ['due_date']],
    ['its notes, with both on other days', PLAN, DUE, [], TO, ['due_date']],
    ['its due day, to No date', PLAN, DUE, ['due_date'], null, ['due_date', 'scheduled_date']],
    ['its due day alone, to No date', null, DUE, ['due_date'], null, ['due_date']],
    ['No date, to No date', null, null, [], null, []],
    ['its due day, to its planned day', PLAN, DUE, ['due_date'], PLAN, ['due_date']],
    ['its notes, to the day it is due', PLAN, DUE, [], DUE, []],
    [
      'both, to a day one of them is',
      PLAN,
      DUE,
      ['due_date', 'scheduled_date'],
      DUE,
      ['scheduled_date'],
    ],
  ] as const)('from %s', (_what, scheduled, due, fields, to, moved) => {
    const placed = {
      task: makeBlock({ due_date: due, scheduled_date: scheduled }),
      fields: [...fields],
    }
    expect(fieldsToMove(placed, to).toSorted()).toEqual(moved)
  })

  it('is none on the day it stands under, though no date of its own is that day', () => {
    const onItsPage = { task: makeBlock({ todo_state: 'TODO' }), fields: [], date: TO }
    expect(fieldsToMove(onItsPage, TO)).toEqual([])
    expect(fieldsToMove(onItsPage, DUE)).toEqual(['due_date'])
    expect(fieldsToMove(onItsPage, null)).toEqual([])
  })
})
