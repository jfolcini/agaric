/**
 * A task's state, dates and priority set outside its page, against the tauri-mock dispatch and read
 * back from it: what the toast says, and what its Undo and the page's own undo
 * take back.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { toast } from '@/__tests__/mocks/sonner'
import { cycleRowTaskPriority, setRowTaskDates, setRowTaskState } from '@/hooks/block-value-write'
import type { TaskDates } from '@/hooks/useBlockReschedule'
import type { BlockRow, PageSubtree } from '@/lib/bindings'
import { dayFromToday, dayInSentence } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import type { TodoState } from '@/lib/task-states'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { latestUndoEntry, useUndoStore } from '@/stores/undo'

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

/** The one toast shown: its text, and its Undo. */
function shown(): { message: string; undo: () => void } {
  expect(vi.mocked(toast)).toHaveBeenCalledOnce()
  const [message, options] = vi.mocked(toast).mock.calls[0] as unknown as [
    string,
    { action: { label: string; onClick: () => void } },
  ]
  expect(options.action.label).toBe(t('action.undo'))
  return { message, undo: options.action.onClick }
}

beforeEach(async () => {
  useUndoStore.setState({ pages: new Map() })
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
    await setRowTaskState(task('TODO', ''), 'DONE')
    expect(shown().message).toBe(t('taskRow.done', { text: t('common.empty') }))
  })

  it('Undo of a completed repeat also takes away its next occurrence', async () => {
    const before = task('TODO')
    dispatch('set_due_date', { blockId: BLOCK, date: '2026-06-01' })
    dispatch('set_property', {
      blockId: BLOCK,
      key: 'repeat',
      value: { value_text: '+1w', value_num: null, value_date: null, value_ref: null },
    })
    const ids = pageBlockIds()

    await setRowTaskState(before, 'DONE')
    expect(pageBlockIds()).toHaveLength(ids.length + 1)

    shown().undo()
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

  it('a repeating task the user keeps is not changed, and nothing is said', async () => {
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
    [{ due_date: TODAY, scheduled_date: TODAY }, '“Submit report” is due today'],
    [{ due_date: null }, '“Submit report” has no due date'],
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

  it('with the second of two dates refused, the first can still be undone', async () => {
    const row = task('TODO')
    const answer = vi.mocked(invoke).getMockImplementation()
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const { key } = (args ?? {}) as { key?: string }
      if (command === 'set_property_batch' && key === 'scheduled_date') throw new Error('disk')
      return answer?.(command, args)
    })
    expect(await setRowTaskDates(row, { due_date: TODAY, scheduled_date: TODAY })).toBe(true)
    expect(read()).toMatchObject({ due_date: TODAY, scheduled_date: null })
    const { message, undo } = shown()
    expect(message).toBe('“Submit report” is due today')
    undo()
    await vi.waitFor(() => expect(read().due_date).toBeNull())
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

describe('cycleRowTaskPriority', () => {
  it.each<[string | null, string | null, string]>([
    [null, '1', '“Submit report” is priority 1'],
    ['1', '2', '“Submit report” is priority 2'],
    ['3', null, '“Submit report” has no priority'],
  ])('%s steps to %s and says so, and Undo puts it back', async (from, to, message) => {
    const before = task('TODO')
    dispatch('set_priority', { blockId: BLOCK, level: from })

    await cycleRowTaskPriority(before)
    expect(read().priority).toBe(to)
    const said = shown()
    expect(said.message).toBe(message)

    said.undo()
    await vi.waitFor(() => expect(read().priority).toBe(from))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })

  it('a second click before the row is drawn again steps on', async () => {
    const before = task('TODO')
    await Promise.all([cycleRowTaskPriority(before), cycleRowTaskPriority(before)])
    expect(read().priority).toBe('2')
  })

  it('says a refused write failed', async () => {
    const before = task('TODO')
    refuseInvoke(vi.mocked(invoke), ['set_property_batch'])
    await cycleRowTaskPriority(before)
    expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(t('blockTree.setPriorityFailed'))
    expect(latestUndoEntry(PAGE)).toBeUndefined()
  })
})
