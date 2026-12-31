/**
 * A task's state, dates and priority set outside its page, against the tauri-mock dispatch and read
 * back from it: what the toast says, and what its Undo and the page's own undo
 * take back.
 */

import { invoke } from '@tauri-apps/api/core'
import { render } from '@testing-library/react'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInvokeFromMock,
  holdInvoke,
  mockInvokeCommands,
  refuseInvoke,
} from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { toast } from '@/__tests__/mocks/sonner'
import {
  moveTasks,
  moveLateTasks,
  recordBlockWrite,
  setRowTaskDates,
  setRowTaskPriority,
  setRowTaskState,
  tagBlocks,
  untagBlock,
  writeBlockValue,
} from '@/hooks/block-value-write'
import { pressedRow } from '@/hooks/pressed-rows'
import type { PlacedTask, RescheduleField, TaskDates } from '@/hooks/task-dates'
import { NO_DATE } from '@/hooks/useDropDay'
import type { BlockRow, PageSubtree } from '@/lib/bindings'
import { dayFromToday, dayInSentence } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import type { TodoState } from '@/lib/task-states'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { latestUndoEntry, useUndoStore } from '@/stores/undo'
import { allUndoHolds, holdUndo } from '@/stores/undo-holds'

// PageBlockStoreProvider declares `children` as required; there are none to give.
const Provider = PageBlockStoreProvider as unknown as (props: {
  pageId: string
}) => React.ReactElement

const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const BLOCK = SEED_IDS.BLOCK_GS_1

const read = () => dispatch('get_block', { blockId: BLOCK }) as BlockRow
const pageBlockIds = () =>
  (
    dispatch('load_page_subtree', {
      rootBlockId: PAGE,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    }) as PageSubtree
  ).blocks.map((b) => b.id)

/** The seeded block as a task in `state`, showing `content`. */
function task(state: string, content = 'Submit report'): BlockRow {
  dispatch('edit_block', { blockId: BLOCK, toText: content })
  dispatch('set_todo_state', { blockId: BLOCK, state, skipOccurrence: false })
  return read()
}

/** Run `write`, whose first date goes in and whose second is refused. */
async function refuseSecondDate<T>(write: () => Promise<T>): Promise<T> {
  const { held } = holdInvoke(vi.mocked(invoke), (command) => command === 'set_property_batch')
  const written = write()
  await vi.waitFor(() => expect(held).toHaveLength(1))
  held[0]?.()
  await vi.waitFor(() => expect(held).toHaveLength(2))
  held[1]?.(new Error('disk I/O error'))
  return written
}

/** The one toast shown: its text, and its Undo. */
function shown(say: typeof toast | typeof toast.error = toast): {
  message: string
  undo: () => void
} {
  expect(vi.mocked(say)).toHaveBeenCalledOnce()
  const [message, options] = vi.mocked(say).mock.calls[0] as unknown as [
    string,
    { action: { label: string; onClick: () => void } },
  ]
  expect(options.action.label).toBe(t('action.undo'))
  return { message, undo: options.action.onClick }
}

beforeEach(async () => {
  useUndoStore.setState({ pages: new Map(), undone: new Set() })
  vi.clearAllMocks()
  await answerInvokeFromMock(vi.mocked(invoke))
})

describe('setRowTaskState', () => {
  it.each<[string, TodoState, string]>([
    ['TODO', 'DONE', 'Done: “Submit report”'],
    ['CANCELLED', 'DONE', 'Done: “Submit report”'],
    ['DONE', 'TODO', 'Open again: “Submit report”'],
    ['CANCELLED', 'TODO', 'Open again: “Submit report”'],
    ['DOING', 'TODO', 'Submit report: TODO'],
    ['TODO', 'DOING', 'Submit report: DOING'],
    ['DONE', 'CANCELLED', 'Submit report: CANCELLED'],
  ])('%s to %s says %s, and Undo puts the state back', async (from, to, message) => {
    const before = task(from)
    await setRowTaskState(before, to)
    expect(read().todo_state).toBe(to)
    const said = shown()
    expect(said.message).toBe(message)

    said.undo()
    await vi.waitFor(() => expect(read().todo_state).toBe(from))
  })

  it('steps to the next state from the one the task has, not the one its row still shows', async () => {
    // A copy: the mock hands out the row it goes on writing to.
    const drawn = { ...task('TODO') }
    await Promise.all([setRowTaskState(drawn, 'next'), setRowTaskState(drawn, 'next')])
    expect(read().todo_state).toBe('DONE')
  })

  it('steps a cancelled task to no task, says so, and Undo puts it back', async () => {
    await setRowTaskState(task('CANCELLED'), 'next')
    expect(read().todo_state).toBeNull()
    const said = shown()
    expect(said.message).toBe('“Submit report” is no longer a task')
    said.undo()
    await vi.waitFor(() => expect(read().todo_state).toBe('CANCELLED'))
  })

  it('a second click before the row is drawn again changes nothing', async () => {
    const before = task('TODO')
    await Promise.all([setRowTaskState(before, 'DONE'), setRowTaskState(before, 'DONE')])
    shown().undo()
    await vi.waitFor(() => expect(read().todo_state).toBe('TODO'))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('names the task by its first line, shortened, and an empty one as empty', async () => {
    await setRowTaskState(task('TODO', `**Send** ${'the invoice '.repeat(9)}\nsecond line`), 'DONE')
    expect(shown().message).toBe('Done: “Send the invoice the invoice the invoic…”')

    vi.mocked(toast).mockClear()
    await setRowTaskState({ ...task('TODO', ''), content: null }, 'DONE')
    expect(shown().message).toBe(t('taskRow.done', { text: t('common.empty') }))
  })

  it.each<[TodoState, TodoState]>([
    ['TODO', 'DONE'],
    // The row may be behind: TODO is still written where it shows TODO already.
    ['DOING', 'TODO'],
  ])('writes over %s although the block could not be read first: %s', async (state, to) => {
    const drawn = { ...task('TODO') }
    task(state)
    // As the backend refuses: the bindings hand on an `Error` as a throw.
    vi.mocked(invoke).mockImplementationOnce(
      mockInvokeCommands({
        get_block: () => Promise.reject({ kind: 'database', message: 'disk I/O error' }),
      }),
    )
    await setRowTaskState(drawn, to)
    expect(invoke).toHaveBeenNthCalledWith(1, 'get_block', { blockId: BLOCK })
    expect(read().todo_state).toBe(to)
  })

  it('a completed repeat says when it is back, and Undo takes that one away too', async () => {
    const before = task('TODO')
    dispatch('set_due_date', { blockId: BLOCK, date: '2026-06-01' })
    dispatch('set_scheduled_date', { blockId: BLOCK, date: '2026-05-30' })
    dispatch('set_property', {
      blockId: BLOCK,
      key: 'repeat',
      value: { value_text: '+1w', value_num: null, value_date: null, value_ref: null },
    })
    const ids = pageBlockIds()

    await setRowTaskState(before, 'DONE')
    expect(pageBlockIds()).toHaveLength(ids.length + 1)

    const said = shown()
    // The first of its two days, where the lists have it.
    expect(said.message).toBe(`Done: “Submit report”. Next: ${dayInSentence('2026-06-06')}`)
    said.undo()
    await vi.waitFor(() => expect(pageBlockIds()).toEqual(ids))
    expect(read().todo_state).toBe('TODO')
  })

  it('is one step of the task’s page, whose own undo takes it back too', async () => {
    await setRowTaskState(task('DOING'), 'DONE')
    expect(latestUndoEntry(PAGE)).toBeDefined()
    await useUndoStore.getState().undo(PAGE)
    expect(read().todo_state).toBe('DOING')
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('a repeating task the user keeps is drawn as it was, and nothing is said', async () => {
    const before = task('TODO')
    dispatch('set_property', {
      blockId: BLOCK,
      key: 'repeat',
      value: { value_text: '+1w', value_num: null, value_date: null, value_ref: null },
    })
    const set = setRowTaskState(before, 'CANCELLED')
    await answerRepeatCancel(null)
    await set
    expect(read().todo_state).toBe('TODO')
    expect(pressedRow(BLOCK)?.todo_state).toBe('TODO')
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('says a refused write failed, and leaves the undo stack alone', async () => {
    const before = task('TODO')
    refuseInvoke(vi.mocked(invoke), ['set_todo_state'])
    await setRowTaskState(before, 'DONE')
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(
      t('blockTree.setTaskStateFailed'),
    )
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })
})

describe('setRowTaskDates', () => {
  const TODAY = dayFromToday(0)
  const LATER = dayFromToday(40)

  it.each<[TaskDates, string]>([
    [{ due_date: TODAY }, '“Submit report” is due today'],
    [{ due_date: dayFromToday(1) }, '“Submit report” is due tomorrow'],
    [{ due_date: LATER }, `“Submit report” is due ${dayInSentence(LATER)}`],
    [{ scheduled_date: TODAY }, '“Submit report” is scheduled for today'],
    [{ due_date: TODAY, scheduled_date: TODAY }, '“Submit report” moved to today'],
    [{ due_date: null }, '“Submit report” has no due date'],
    [{ due_date: null, scheduled_date: null }, '“Submit report” has no date'],
    [{ scheduled_date: null }, '“Submit report” has no scheduled date'],
  ])('%j says %s, and Undo puts back exactly that', async (dates, message) => {
    task('TODO')
    dispatch('set_due_date', { blockId: BLOCK, date: '2026-06-01' })
    dispatch('set_scheduled_date', { blockId: BLOCK, date: '2026-05-20' })
    dispatch('set_priority', { blockId: BLOCK, level: '2' })
    const before = read()

    await expect(setRowTaskDates(before, dates)).resolves.toBe(true)
    expect(read()).toMatchObject({ ...dates, priority: '2' })
    const said = shown()
    expect(said.message).toBe(message)

    said.undo()
    await vi.waitFor(() =>
      expect(read()).toMatchObject({
        due_date: '2026-06-01',
        scheduled_date: '2026-05-20',
        priority: '2',
      }),
    )
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('two dates are one step of the page’s own undo', async () => {
    await setRowTaskDates(task('TODO'), { due_date: TODAY, scheduled_date: TODAY })
    await useUndoStore.getState().undo(PAGE)
    expect(read()).toMatchObject({ due_date: null, scheduled_date: null })
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('with the second of two dates refused, says so, and Undo takes back the first', async () => {
    const row = task('TODO')
    const written = refuseSecondDate(() =>
      setRowTaskDates(row, { due_date: TODAY, scheduled_date: TODAY }),
    )
    expect(await written).toBe(true)
    expect(read()).toMatchObject({ due_date: TODAY, scheduled_date: null })
    const { message, undo } = shown(toast.error)
    expect(message).toBe('Failed to change the scheduled date of “Submit report”')
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    undo()
    await vi.waitFor(() => expect(read().due_date).toBeNull())
  })

  it('Undo takes back the last write alone, and the page keeps the one before it', async () => {
    await setRowTaskDates(task('TODO'), { due_date: TODAY })
    const first = latestUndoEntry(PAGE)
    vi.mocked(toast).mockClear()
    await setRowTaskDates(read(), { due_date: LATER })

    shown().undo()
    await vi.waitFor(() => expect(read().due_date).toBe(TODAY))
    expect(first).toBeDefined()
    expect(latestUndoEntry(PAGE)).toBe(first)
  })

  it('Undo takes back its own write once the page has lost its history', async () => {
    // The page is saving a text of its own, whose step is to go above this one's.
    const saved = holdUndo(PAGE)
    await setRowTaskDates(task('TODO'), { due_date: LATER })
    saved()
    await setRowTaskPriority(read(), '1')
    useUndoStore.getState().reanchorAfterRemoteOps(PAGE)

    const undo = vi.mocked(toast).mock.calls[0]?.[1]?.action as { onClick: () => void }
    undo.onClick()
    await vi.waitFor(() => expect(read().due_date).toBeNull())
    expect(read().priority).toBe('1')
  })

  it('Undo after a later change takes back its own write alone', async () => {
    const row = task('TODO')
    await setRowTaskDates(row, { due_date: LATER })
    const { undo } = shown()
    await setRowTaskPriority(read(), '1')
    const later = latestUndoEntry(PAGE)
    expect(read().priority).toBe('1')

    undo()
    await vi.waitFor(() => expect(read().due_date).toBeNull())
    expect(read().priority).toBe('1')
    // The later change is still the page's to undo.
    expect(later).toBeDefined()
    await vi.waitFor(() =>
      expect(useUndoStore.getState().pages.get(PAGE)?.undoStack).toEqual([later]),
    )
  })

  it('says an Undo that was refused failed', async () => {
    await setRowTaskDates(task('TODO'), { due_date: LATER })
    const { undo } = shown()
    await setRowTaskPriority(read(), '1')
    refuseInvoke(vi.mocked(invoke), ['undo_op'])
    undo()
    await vi.waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('undo.undoFailedMessage')),
    )
    expect(read().due_date).toBe(LATER)
  })

  it('says a refused write failed, and that it was not written', async () => {
    const before = task('TODO')
    refuseInvoke(vi.mocked(invoke), ['set_property_batch'])
    await expect(setRowTaskDates(before, { due_date: TODAY })).resolves.toBe(false)
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('journal.rescheduleFailed'))
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })
})

describe('moveTasks', () => {
  const OTHER = SEED_IDS.BLOCK_GS_2
  const DAY = dayFromToday(40)
  const said = dayInSentence(DAY)
  const DUE = '2026-06-01'
  const PLAN = '2026-05-20'
  const datesOf = (blockId: string) => {
    const { due_date, scheduled_date } = dispatch('get_block', { blockId }) as BlockRow
    return [due_date, scheduled_date]
  }
  function dated(blockId: string, due: string | null, plan: string | null): BlockRow {
    dispatch('set_todo_state', { blockId, state: 'TODO', skipOccurrence: false })
    dispatch('set_due_date', { blockId, date: due })
    dispatch('set_scheduled_date', { blockId, date: plan })
    return dispatch('get_block', { blockId }) as BlockRow
  }

  it.each<[RescheduleField[], string, (string | null)[], string]>([
    [['due_date'], DAY, [DAY, PLAN], `is due ${said}`],
    [['scheduled_date'], DAY, [DUE, DAY], `is scheduled for ${said}`],
    [['due_date', 'scheduled_date'], DAY, [DAY, DAY], `moved to ${said}`],
    [['scheduled_date'], NO_DATE, [null, null], 'has no date'],
  ])(
    'by %j to %s dates it %j and says it %s; Undo puts both back',
    async (fields, to, dates, words) => {
      task('TODO')
      await moveTasks([{ task: dated(BLOCK, DUE, PLAN), fields }], to)
      expect(datesOf(BLOCK)).toEqual(dates)
      const { message, undo } = shown()
      expect(message).toBe(`“Submit report” ${words}`)

      undo()
      await vi.waitFor(() => expect(datesOf(BLOCK)).toEqual([DUE, PLAN]))
      expect(latestUndoEntry(PAGE)).toBeUndefined()
    },
  )

  it('a task losing its one date has no date, whichever it was', async () => {
    await moveTasks([{ task: dated(BLOCK, DUE, null), fields: ['due_date'] }], NO_DATE)
    expect(shown().message).toMatch(/has no date$/)
  })

  it.each([
    [DAY, [DAY, null], [null, DAY], `2 tasks moved to ${said}`],
    [NO_DATE, [null, null], [null, null], '2 tasks have no date'],
  ])('several to %s are one change, taken back by one Undo', async (to, one, two, message) => {
    const first = dated(BLOCK, DUE, null)
    const second = dated(OTHER, null, PLAN)
    await moveTasks(
      [
        { task: first, fields: ['due_date'] },
        { task: second, fields: ['scheduled_date'] },
      ],
      to,
    )
    expect([datesOf(BLOCK), datesOf(OTHER)]).toEqual([one, two])
    const toasted = shown()
    expect(toasted.message).toBe(message)
    toasted.undo()
    await vi.waitFor(() =>
      expect([datesOf(BLOCK), datesOf(OTHER)]).toEqual([
        [DUE, null],
        [null, PLAN],
      ]),
    )
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it.each<[RescheduleField, string]>([
    ['due_date', `2 tasks are due ${said}`],
    ['scheduled_date', `2 tasks are scheduled for ${said}`],
  ])('says which date it is when %s moved of every task', async (field, message) => {
    const tasks = [BLOCK, OTHER].map((id) => ({ task: dated(id, DUE, PLAN), fields: [field] }))
    await moveTasks(tasks, DAY)
    expect(shown().message).toBe(message)
  })

  it('names no date when a task moved both and the other its due one', async () => {
    await moveTasks(
      [
        { task: dated(BLOCK, DUE, DUE), fields: ['due_date', 'scheduled_date'] },
        { task: dated(OTHER, DUE, PLAN), fields: ['due_date'] },
      ],
      DAY,
    )
    expect(shown().message).toBe(`2 tasks moved to ${said}`)
  })

  it.each([
    [[BLOCK], DAY, 'Failed to change the scheduled date of “Submit report”'],
    [[BLOCK], NO_DATE, 'Failed to change the scheduled date of “Submit report”'],
    [[BLOCK, OTHER], DAY, 'Failed to change the scheduled date of 2 tasks'],
  ])('of %j to %s with the scheduled date refused, says so', async (ids, to, message) => {
    task('TODO')
    const lifted = ids.map((id) => ({
      task: dated(id, DUE, PLAN),
      fields: ['due_date', 'scheduled_date'] satisfies RescheduleField[],
    }))
    await refuseSecondDate(() => moveTasks(lifted, to))
    const due = to === NO_DATE ? null : to
    expect(ids.map(datesOf)).toEqual(ids.map(() => [due, PLAN]))
    const toasted = shown(toast.error)
    expect(toasted.message).toBe(message)
    expect(vi.mocked(toast)).not.toHaveBeenCalled()

    toasted.undo()
    await vi.waitFor(() => expect(ids.map(datesOf)).toEqual(ids.map(() => [DUE, PLAN])))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('names the one task of several whose scheduled date was refused', async () => {
    task('TODO')
    const lifted: PlacedTask[] = [
      { task: dated(OTHER, DUE, PLAN), fields: ['due_date'] },
      { task: dated(BLOCK, DUE, DUE), fields: ['due_date', 'scheduled_date'] },
    ]
    await refuseSecondDate(() => moveTasks(lifted, DAY))
    expect(shown(toast.error).message).toBe(
      'Failed to change the scheduled date of “Submit report”',
    )
  })

  it('leaves out one of several that was there already', async () => {
    task('TODO')
    await moveTasks(
      [
        { task: dated(BLOCK, DUE, null), fields: ['due_date'] },
        { task: dated(OTHER, null, DAY), fields: ['scheduled_date'] },
      ],
      DAY,
    )
    expect(shown().message).toBe(`“Submit report” is due ${said}`)
  })

  it('writes and says nothing for a task that is there already', async () => {
    await moveTasks([{ task: dated(BLOCK, DAY, PLAN), fields: [] }], DAY)
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('says a refused write failed', async () => {
    const before = dated(BLOCK, DUE, null)
    refuseInvoke(vi.mocked(invoke), ['set_property_batch'])
    await moveTasks([{ task: before, fields: ['due_date'] }], DAY)
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('journal.rescheduleFailed'))
    expect(datesOf(BLOCK)).toEqual([DUE, null])
  })
})

describe('setRowTaskPriority', () => {
  it.each<[string | null, string | null, string]>([
    [null, '1', '“Submit report” is priority 1'],
    ['1', '2', '“Submit report” is priority 2'],
    ['3', null, '“Submit report” has no priority'],
  ])('%s to %s says so, and Undo puts it back', async (from, to, message) => {
    const before = task('TODO')
    dispatch('set_priority', { blockId: BLOCK, level: from })

    await setRowTaskPriority(before, to)
    expect(read().priority).toBe(to)
    const said = shown()
    expect(said.message).toBe(message)

    said.undo()
    await vi.waitFor(() => expect(read().priority).toBe(from))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('says a refused write failed', async () => {
    const before = task('TODO')
    refuseInvoke(vi.mocked(invoke), ['set_property_batch'])
    await setRowTaskPriority(before, '1')
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('blockTree.setPriorityFailed'))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })
})

describe('moveLateTasks', () => {
  const TODAY = dayFromToday(0)
  const PAST = dayFromToday(-3)
  const COMING = dayFromToday(5)
  const get = (blockId: string) => dispatch('get_block', { blockId }) as BlockRow
  const datesOf = (id: string) => [get(id).due_date, get(id).scheduled_date]

  /** A seeded block as an open task with these dates. */
  function late(blockId: string, due: string | null, scheduled: string | null): BlockRow {
    dispatch('set_todo_state', { blockId, state: 'TODO', skipOccurrence: false })
    dispatch('set_due_date', { blockId, date: due })
    dispatch('set_scheduled_date', { blockId, date: scheduled })
    return get(blockId)
  }

  it('moves only the dates that have passed, repeating tasks too, and one Undo takes all back', async () => {
    const { BLOCK_GS_1, BLOCK_GS_2, BLOCK_QN_1, BLOCK_QN_2, BLOCK_PROJ_1 } = SEED_IDS
    const before: [string, string | null, string | null][] = [
      [BLOCK_GS_1, PAST, COMING],
      [BLOCK_GS_2, null, PAST],
      [BLOCK_QN_1, PAST, PAST],
      [BLOCK_QN_2, PAST, null],
      [BLOCK_PROJ_1, PAST, null],
    ]
    const tasks = before.map(([id, due, scheduled]) => late(id, due, scheduled))
    const value = { value_text: '+1w', value_num: null, value_date: null, value_ref: null }
    dispatch('set_property', { blockId: BLOCK_PROJ_1, key: 'repeat', value })

    await moveLateTasks(tasks, TODAY)
    expect(before.map(([id]) => datesOf(id))).toEqual([
      [TODAY, COMING],
      [null, TODAY],
      [TODAY, TODAY],
      [TODAY, null],
      [TODAY, null],
    ])
    const said = shown()
    expect(said.message).toBe('5 tasks moved to today')

    said.undo()
    await vi.waitFor(() =>
      expect(before.map(([id]) => datesOf(id))).toEqual(before.map(([, ...dates]) => dates)),
    )
    expect(vi.mocked(toast)).toHaveBeenLastCalledWith(
      'Undid 5 changes',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Redo' }) }),
    )
  })

  it('is the newest step of each task’s page, above the one before it', async () => {
    const row = late(BLOCK, PAST, null)
    await setRowTaskDates(row, { due_date: dayFromToday(-1) })
    const older = latestUndoEntry(PAGE)
    expect(older).toBeDefined()
    vi.clearAllMocks()
    const reread = vi.spyOn(queryClient, 'invalidateQueries')
    await moveLateTasks([read()], dayFromToday(0))
    const { message, undo } = shown()
    expect(message).toBe('1 task moved to today')
    const steps = () => useUndoStore.getState().pages.get(PAGE)?.undoStack
    expect(steps()).toHaveLength(2)
    expect(reread).toHaveBeenCalledWith({ queryKey: ['advancedQuery'] })

    // Its Undo takes it from under a later one.
    await setRowTaskPriority(read(), '1')
    const later = latestUndoEntry(PAGE)
    reread.mockClear()
    undo()
    await vi.waitFor(() => expect(steps()).toEqual([later, older]))
    expect(reread).toHaveBeenCalledWith({ queryKey: ['advancedQuery'] })
  })

  it('leaves a date of today as it is', async () => {
    await setRowTaskDates(late(BLOCK, PAST, null), { due_date: TODAY })
    const step = latestUndoEntry(PAGE)
    vi.mocked(invoke).mockClear()
    expect(await moveLateTasks([read()], dayFromToday(0))).toBe(false)
    expect(invoke).not.toHaveBeenCalledWith('set_property_batch', expect.anything())
    // Nothing was written, so the page's undo goes on.
    expect(step).toBeDefined()
    expect(latestUndoEntry(PAGE)).toBe(step)
  })

  it('takes more tasks than one batch may hold', async () => {
    const row = late(BLOCK, PAST, null)
    const missing = Array.from({ length: MAX_BATCH_BLOCK_IDS }, (_, i) => ({ ...row, id: `M${i}` }))
    await moveLateTasks([...missing, row], dayFromToday(0))
    // The backend refuses a longer list; the mock takes it.
    const sizes = vi
      .mocked(invoke)
      .mock.calls.filter(([name]) => name === 'set_property_batch')
      .map(([, args]) => (args as { blockIds: string[] }).blockIds.length)
    expect(sizes).toEqual([MAX_BATCH_BLOCK_IDS, 1])
    expect(datesOf(BLOCK)).toEqual([TODAY, null])
  })

  it('moves them to another day, and says which', async () => {
    await moveLateTasks([late(BLOCK, PAST, null)], dayFromToday(1))
    expect(datesOf(BLOCK)).toEqual([dayFromToday(1), null])
    expect(shown().message).toBe('1 task moved to tomorrow')
  })

  it('moves a task that is on no page, and is a step of none', async () => {
    expect(await moveLateTasks([{ ...late(BLOCK, PAST, null), page_id: null }], TODAY)).toBe(true)
    expect(datesOf(BLOCK)).toEqual([TODAY, null])
    expect([...useUndoStore.getState().pages.keys()]).toEqual([])
  })

  it('says it failed when the second write is refused, and offers Undo for the first', async () => {
    const row = late(BLOCK, PAST, PAST)
    const { held } = holdInvoke(vi.mocked(invoke), (command) => command === 'set_property_batch')
    const moved = moveLateTasks([row], dayFromToday(0))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    held[0]?.()
    await vi.waitFor(() => expect(held).toHaveLength(2))
    held[1]?.(new Error('disk I/O error'))
    expect(await moved).toBe(true)
    expect(datesOf(BLOCK)).toEqual([TODAY, PAST])
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    const [message, options] = vi.mocked(toast.error).mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ]
    expect(message).toBe(t('taskRow.tasksMoveFailed'))
    options.action.onClick()
    await vi.waitFor(() => expect(datesOf(BLOCK)).toEqual([PAST, PAST]))
  })

  it('says it failed when the write is refused, and moves nothing', async () => {
    const row = late(BLOCK, PAST, null)
    const warn = vi.spyOn(logger, 'warn')
    refuseInvoke(vi.mocked(invoke), ['set_property_batch'])
    expect(await moveLateTasks([row], TODAY)).toBe(false)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'block-value-write',
      'moving late tasks failed',
      { count: 1 },
      expect.anything(),
    )
    warn.mockRestore()
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('taskRow.tasksMoveFailed'))
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(datesOf(BLOCK)).toEqual([PAST, null])
  })
})

describe('tagBlocks', () => {
  const OTHER = SEED_IDS.BLOCK_GS_2
  const WORK = { tag_id: SEED_IDS.TAG_WORK, name: 'work' }
  const tagsOf = (blockId: string) => dispatch('list_tags_for_block', { blockId }) as string[]
  const row = (blockId: string) => dispatch('get_block', { blockId }) as BlockRow

  it('tags every block, says so, and its Undo untags only what it tagged', async () => {
    dispatch('add_tag', { blockId: BLOCK, tagId: WORK.tag_id })
    await tagBlocks([row(BLOCK), row(OTHER)], WORK)
    expect([tagsOf(BLOCK), tagsOf(OTHER)]).toEqual([[WORK.tag_id], [WORK.tag_id]])
    const said = shown()
    expect(said.message).toBe('2 blocks are tagged #work')

    said.undo()
    await vi.waitFor(() => expect(tagsOf(OTHER)).toEqual([]))
    expect(tagsOf(BLOCK)).toEqual([WORK.tag_id])
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('says a refused write failed', async () => {
    refuseInvoke(vi.mocked(invoke), ['add_tags_by_ids'])
    await tagBlocks([row(OTHER)], WORK)
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('blockContext.tagFailed'))
    expect(tagsOf(OTHER)).toEqual([])
  })

  it('does nothing for no blocks', async () => {
    await tagBlocks([], WORK)
    expect(vi.mocked(invoke)).not.toHaveBeenCalled()
  })
})

describe('untagBlock', () => {
  const tagsOf = () => dispatch('list_tags_for_block', { blockId: BLOCK }) as string[]

  beforeEach(() => {
    dispatch('add_tag', { blockId: BLOCK, tagId: SEED_IDS.TAG_WORK })
  })

  it('takes the tag off, says so, and its Undo puts it back', async () => {
    expect(await untagBlock(read(), SEED_IDS.TAG_WORK, 'work')).toBe(true)
    expect(tagsOf()).toEqual([])
    const said = shown()
    expect(said.message).toBe(t('blockContext.untagged', { tag: 'work' }))
    expect(said.message).toContain('#work')

    said.undo()
    await vi.waitFor(() => expect(tagsOf()).toEqual([SEED_IDS.TAG_WORK]))
  })

  it('says a refused write failed', async () => {
    refuseInvoke(vi.mocked(invoke), ['remove_tag'])
    expect(await untagBlock(read(), SEED_IDS.TAG_WORK, 'work')).toBe(false)
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('blockContext.untagFailed'))
    expect(tagsOf()).toEqual([SEED_IDS.TAG_WORK])
  })
})

it('writeBlockValue sets and clears a property and the task state, each with an Undo', async () => {
  const saying = { done: t('common.empty'), failed: t('common.empty') }
  const effort = () =>
    (dispatch('get_properties', { blockId: BLOCK }) as { key: string; value_text: string }[])
      .filter(({ key }) => key === 'effort')
      .map(({ value_text }) => value_text)
  const block = task('TODO')

  await writeBlockValue(block, { propertyKey: 'effort', value: '2h' }, saying)
  expect(effort()).toEqual(['2h'])
  await writeBlockValue(block, { propertyKey: 'effort' }, saying)
  expect(effort()).toEqual([])
  expect(read().todo_state).toBe('TODO')

  await writeBlockValue(block, { value: 'DOING' }, saying)
  expect(read().todo_state).toBe('DOING')
  vi.mocked(toast).mockClear()
  await writeBlockValue(block, {}, saying)
  expect(read().todo_state).toBeNull()

  shown().undo()
  await vi.waitFor(() => expect(read().todo_state).toBe('DOING'))
})

/** The mounted pages of `pageIds`, as spies on what reads each again. */
function openPages(pageIds: string[]) {
  return pageIds.map((pageId) => {
    render(createElement(Provider, { pageId }))
    const state = getPageStore(pageId)?.getState()
    if (state === undefined) throw new Error(`no store for ${pageId}`)
    return vi.spyOn(state, 'load')
  })
}

it.each<[string, (row: BlockRow) => Promise<boolean>]>([
  ['a row', (row) => setRowTaskDates(row, { due_date: dayFromToday(0) })],
  ['*Move to today*', (row) => moveLateTasks([row], dayFromToday(0))],
])(
  'a date set from %s reads the task’s page again, and no other, and is a step of its undo',
  async (_from, write) => {
    const loads = openPages([PAGE, SEED_IDS.PAGE_QUICK_NOTES])
    task('TODO')
    dispatch('set_due_date', { blockId: BLOCK, date: dayFromToday(-3) })
    expect(await write(read())).toBe(true)
    expect(loads.map((load) => load.mock.calls.length)).toEqual([1, 0])
    expect(latestUndoEntry(PAGE)).toBeDefined()
  },
)

it('the Undo of a block on no page takes its write back and reads no page again', async () => {
  const loads = openPages([PAGE])
  await setRowTaskDates({ ...task('TODO'), page_id: null }, { due_date: dayFromToday(0) })
  shown().undo()
  await vi.waitFor(() => expect(read().due_date).toBeNull())
  await vi.waitFor(() =>
    expect(vi.mocked(toast)).toHaveBeenLastCalledWith(t('undo.undoneMessage'), { duration: 1500 }),
  )
  expect(loads[0]).not.toHaveBeenCalled()
})

it('a write that appended nothing offers no Undo and leaves its page alone', () => {
  const loads = openPages([PAGE])
  recordBlockWrite({ page_id: PAGE }, [], t('common.empty'))
  expect(vi.mocked(toast)).toHaveBeenCalledExactlyOnceWith(t('common.empty'))
  expect(latestUndoEntry(PAGE)).toBeUndefined()
  expect(loads[0]).not.toHaveBeenCalled()
})

it('a write and each way to take it back read the boards and inline queries again', async () => {
  const keys = [['advancedQuery', 'x'], ['queryExecution', 'x'], ['taggedItems']]
  const rest = () => {
    for (const key of keys) queryClient.setQueryData(key, [])
  }
  const reread = () => keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)
  rest()
  await setRowTaskDates(task('TODO'), { due_date: dayFromToday(0) })
  expect(reread()).toEqual([true, true, false])

  rest()
  shown().undo()
  await vi.waitFor(() => expect(reread()).toEqual([true, true, false]))
  expect(read().due_date).toBeNull()

  vi.mocked(toast).mockClear()
  await setRowTaskDates(read(), { due_date: dayFromToday(0) })
  const { undo } = shown()
  await setRowTaskPriority(read(), '1')
  rest()
  undo()
  await vi.waitFor(() => expect(reread()).toEqual([true, true, false]))
})

it.each<[string, (row: BlockRow) => Promise<unknown>]>([
  ['a state', (row) => setRowTaskState(row, 'DONE')],
  ['a priority', (row) => setRowTaskPriority(row, '1')],
  ['a date', (row) => setRowTaskDates(row, { due_date: dayFromToday(0) })],
  ['*Move to today*', (row) => moveLateTasks([row], dayFromToday(0))],
])('%s holds every undo from the click until it is a step', async (_what, write) => {
  task('TODO')
  dispatch('set_due_date', { blockId: BLOCK, date: dayFromToday(-3) })
  const writing = write(read())
  let held = true
  // Bounded, so a write that never gets there fails instead of hanging.
  for (let i = 0; i < 1000 && !useUndoStore.getState().pages.has(PAGE); i++) {
    held &&= allUndoHolds().length > 0
    await Promise.resolve()
  }
  expect(held).toBe(true)
  expect(useUndoStore.getState().pages.has(PAGE)).toBe(true)
  await writing
  expect(allUndoHolds()).toEqual([])
})

it('writeBlockValue writes the value and says what it was given to say', async () => {
  const toasts = { done: t('common.empty'), failed: t('blockTree.setPriorityFailed') }
  await writeBlockValue(task('TODO'), { value: 'DOING' }, toasts)
  expect(read().todo_state).toBe('DOING')
  expect(shown().message).toBe(toasts.done)
})

it.each<[string, (row: BlockRow) => Promise<unknown>]>([
  ['a date', (row) => setRowTaskDates(row, { due_date: dayFromToday(0) })],
  ['*Move to today*', (row) => moveLateTasks([row], dayFromToday(0))],
])('a priority just pressed is drawn and held until %s moves the row', async (_what, move) => {
  const row = task('TODO')
  await setRowTaskPriority(row, '1')
  expect(pressedRow(BLOCK)).toEqual({ priority: '1' })
  const moving = move(row)
  expect(pressedRow(BLOCK)).toBeUndefined()
  await moving
})
