/**
 * A task's state set outside its page, against the tauri-mock dispatch and read
 * back from it: what the toast says, and what its Undo and the page's own undo
 * take back.
 */

import { invoke } from '@tauri-apps/api/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { toast } from '@/__tests__/mocks/sonner'
import { setRowTaskState } from '@/hooks/block-value-write'
import type { BlockRow, PageSubtree } from '@/lib/bindings'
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
