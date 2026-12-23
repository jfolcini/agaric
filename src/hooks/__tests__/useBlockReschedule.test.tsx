/**
 * The write of a task's dates: which date moves, what is sent and returned, and
 * what the mounted pages show after it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { movedDates, rescheduleTask } from '@/hooks/useBlockReschedule'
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

describe('movedDates', () => {
  it.each([
    ['a task with no date', { due_date: null, scheduled_date: null }, { due_date: '2026-04-15' }],
    [
      'a task that is only scheduled',
      { due_date: null, scheduled_date: '2026-04-10' },
      { scheduled_date: '2026-04-15' },
    ],
    [
      'a task with both dates',
      { due_date: '2026-04-09', scheduled_date: '2026-04-10' },
      { due_date: '2026-04-15' },
    ],
  ])('moves one date of %s', (_name, task, moved) => {
    expect(movedDates(task, '2026-04-15')).toEqual(moved)
    expect(movedDates(task, '2026-04-15', [])).toEqual(moved)
  })

  it('moves the fields it is told to, whatever dates the task has', () => {
    const task = { due_date: '2026-04-09', scheduled_date: null }
    expect(movedDates(task, '2026-04-15', ['scheduled_date'])).toEqual({
      scheduled_date: '2026-04-15',
    })
    expect(movedDates(task, '2026-04-15', ['due_date', 'scheduled_date'])).toEqual({
      due_date: '2026-04-15',
      scheduled_date: '2026-04-15',
    })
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
    ).resolves.toEqual([
      { device_id: 'dev', seq: 1 },
      { device_id: 'dev', seq: 2 },
    ])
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
