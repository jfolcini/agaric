/**
 * One write of a block's value from outside its page, and the two ways to take it
 * back: a task row's checkbox, dates and priority, moving a board card, committing a query table cell.
 * The write joins the undo stack of the block's page, so that page's own undo
 * reverses it, and the toast's Undo reverses it from the view.
 */

import {
  type DateWrite,
  fieldsToMove,
  type PlacedTask,
  RESCHEDULE_FIELDS,
  rescheduleTask,
  type TaskDates,
  type RescheduleField,
  writeDates,
  type WrittenDates,
} from '@/hooks/task-dates'
import { NO_DATE } from '@/hooks/useDropDay'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { performPageUndo, shownText } from '@/hooks/useUndoShortcuts'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { BlockRow, OpRef, TagCacheRow } from '@/lib/bindings'
import { dayFromToday, dayInSentence } from '@/lib/date-utils'
import { t, type UiCopy } from '@/lib/i18n'
import { inChunks, MAX_BATCH_BLOCK_IDS, readProperties } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { nextPriority } from '@/lib/priority-levels'
import { queryClient } from '@/lib/query-client'
import { setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { isClosedTaskState, nextTaskState, type TodoState } from '@/lib/task-states'
import { latestUndoEntry, MAX_REVERT_OPS, type UndoStackEntry, useUndoStore } from '@/stores/undo'

/** A task state when `propertyKey` is absent, else that property; no `value` clears it. */
export interface BlockValueTarget {
  propertyKey?: string
  value?: string
}

/** Every board column and inline query re-reads: rows, counts and summaries. */
function refetchQueries(): void {
  void queryClient.invalidateQueries({ queryKey: ['advancedQuery'] })
  void queryClient.invalidateQueries({ queryKey: ['queryExecution'] })
}

async function writeValue(blockId: string, target: BlockValueTarget): Promise<OpRef[]> {
  const { propertyKey, value = null } = target
  if (propertyKey === undefined) return (await setTodoState(blockId, value)).op_refs
  if (value === null) return unwrap(await commands.deleteProperty(blockId, propertyKey)).op_refs
  return unwrap(
    await commands.setProperty(blockId, propertyKey, {
      value_text: value,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    }),
  ).op_refs
}

/**
 * Reverse a write's own ops, and re-read its pages. Those ops are above each
 * page's undo stack, which does not hold them, so the stacks start over.
 */
export async function takeBack(pageIds: readonly string[], refs: OpRef[]): Promise<void> {
  try {
    for (const newestFirst of inChunks(refs.toReversed(), MAX_REVERT_OPS)) {
      unwrap(await commands.undoOps(newestFirst))
    }
    notify(t('undo.undoneMessage'), { duration: 1500 })
  } catch (err) {
    logger.warn('block-value-write', 'undoing a value write failed', { pageIds }, err)
    notify.error(t('undo.undoFailedMessage'))
    return
  }
  startPagesOver(pageIds)
  refetchQueries()
}

function startPagesOver(pageIds: readonly string[]): void {
  if (pageIds.length === 0) return
  for (const pageId of pageIds) useUndoStore.getState().reanchorAfterRemoteOps(pageId)
  reloadChangedPageStores([...pageIds], { reanchorUndo: false })
}

async function undoWrite(
  pageId: string | null,
  refs: OpRef[],
  entry: UndoStackEntry | undefined,
): Promise<void> {
  if (pageId !== null && entry !== undefined && latestUndoEntry(pageId) === entry) {
    await performPageUndo(pageId)
    refetchQueries()
  } else {
    // A later change sits above the write on its page's stack.
    await takeBack(pageId === null ? [] : [pageId], refs)
  }
}

/**
 * After a write of `block` that appended `refs`: put it on the page's undo
 * stack, re-read the queries, and `say` the message in a toast that offers Undo.
 */
export function recordBlockWrite(
  block: Pick<BlockRow, 'page_id'>,
  refs: OpRef[],
  message: UiCopy,
  say: typeof notify | typeof notify.error = notify,
): void {
  const pageId = block.page_id
  let entry: UndoStackEntry | undefined
  if (pageId !== null && refs.length > 0) {
    useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false })
    entry = latestUndoEntry(pageId)
    reloadChangedPageStores([pageId], { reanchorUndo: false })
  }
  refetchQueries()
  say(message, {
    // A write that appended nothing has nothing to take back.
    ...(refs.length > 0 && {
      action: {
        label: t('action.undo'),
        onClick: () => void undoWrite(pageId, refs, entry),
      },
    }),
  })
}

/**
 * Run `write`, which returns the ops it appended, and `recordBlockWrite` it; a
 * failure is the `failed` toast, and one after a part went in is `refused`. Whether
 * anything was written.
 */
async function undoableWrite(
  block: Pick<BlockRow, 'id' | 'page_id'>,
  write: () => Promise<{ refs: OpRef[]; refused?: UiCopy }>,
  toasts: { done: () => UiCopy; failed: UiCopy },
): Promise<boolean> {
  let written: Awaited<ReturnType<typeof write>>
  try {
    written = await write()
  } catch (err) {
    if (err instanceof TaskStateKept) return false
    logger.warn('block-value-write', 'writing a block value failed', { blockId: block.id }, err)
    notify.error(toasts.failed)
    return false
  }
  const { refs, refused } = written
  if (refused) recordBlockWrite(block, refs, refused, notify.error)
  else recordBlockWrite(block, refs, toasts.done())
  return true
}

/** Give `block` the target's value, then `recordBlockWrite`; a failure is the `failed` toast. */
export async function writeBlockValue(
  block: Pick<BlockRow, 'id' | 'page_id'>,
  target: BlockValueTarget,
  toasts: { done: UiCopy; failed: UiCopy },
): Promise<void> {
  await undoableWrite(block, async () => ({ refs: await writeValue(block.id, target) }), {
    done: () => toasts.done,
    failed: toasts.failed,
  })
}

/** The task a list row or a card shows. */
export type RowTask = Pick<BlockRow, 'id' | 'page_id' | 'content' | 'todo_state'>

/** A task to date, and what its toast calls it. */
type DatedTask = Pick<BlockRow, 'id' | 'page_id' | 'content'>

/** What a toast calls `task`: its first line. */
const nameOf = (task: Pick<BlockRow, 'content'>): string =>
  shownText(task.content ?? '') || t('common.empty')

function taskStateMessage(task: RowTask, state: TodoState | null): UiCopy {
  const text = nameOf(task)
  if (state === null) return t('taskRow.noTask', { text })
  if (state === 'DONE') return t('taskRow.done', { text })
  if (state === 'TODO' && isClosedTaskState(task.todo_state)) return t('taskRow.reopened', { text })
  return t('taskRow.set', { text, state })
}

function taskDatesMessage(task: Pick<BlockRow, 'content'>, dates: TaskDates): UiCopy {
  const text = nameOf(task)
  const { due_date: due, scheduled_date: scheduled } = dates
  if (due && scheduled) return t('taskRow.moved', { text, day: dayInSentence(due) })
  if (due) return t('taskRow.due', { text, day: dayInSentence(due) })
  if (scheduled) return t('taskRow.scheduled', { text, day: dayInSentence(scheduled) })
  if (due === null && scheduled === null) return t('taskRow.noDate', { text })
  return due === null ? t('taskRow.noDueDate', { text }) : t('taskRow.noScheduledDate', { text })
}

/** The due date is written first, so the one refused after it is the scheduled date. */
function scheduledRefusedMessage(tasks: readonly DatedTask[], { ids }: DateWrite): UiCopy {
  const refused = tasks.filter((task) => ids.includes(task.id))
  const [only] = refused
  if (only && refused.length === 1) return t('taskRow.scheduledFailed', { text: nameOf(only) })
  return t('taskRow.tasksScheduledFailed', { count: refused.length })
}

/**
 * Run `write`, of the dates of `tasks`, all of the page of `first`, as one undoable change.
 * With one date in and the other refused, the toast says which did not change,
 * and its Undo takes back the one that did. Whether any was written.
 */
function undoableDates(
  first: DatedTask,
  tasks: readonly DatedTask[],
  write: () => Promise<WrittenDates>,
  done: () => UiCopy,
): Promise<boolean> {
  return undoableWrite(
    first,
    async () => {
      const { refs, refused } = await write()
      return { refs, ...(refused && { refused: scheduledRefusedMessage(tasks, refused) }) }
    },
    { done, failed: t('journal.rescheduleFailed') },
  )
}

let lastWrite: Promise<void> = Promise.resolve()

/** Run `write` after the row write before it, which it may repeat or step on from. */
function inTurn(write: () => Promise<void>): Promise<void> {
  lastWrite = lastWrite.then(write, write)
  return lastWrite
}

/**
 * Set the state of a task outside its page, as its checkbox and the menu there
 * ask, or step it to the `'next'` one, as `cycleTaskState` does in the text.
 */
export function setRowTaskState(task: RowTask, to: TodoState | 'next'): Promise<void> {
  return inTurn(async () => {
    // A row shows its old state until its list is read again, so a double-click
    // asks for the same one twice, and a second key press steps on from the first.
    const now = await commands.getBlock(task.id)
    const current = now.status === 'ok' ? now.data.todo_state : task.todo_state
    const state = to === 'next' ? nextTaskState(current) : to
    if (now.status === 'ok' && current === state) return
    await writeBlockValue(task, state === null ? {} : { value: state }, {
      done: taskStateMessage(task, state),
      failed: t('blockTree.setTaskStateFailed'),
    })
  })
}

/** Step the priority of a task outside its page to the next one, as its badge there does. */
export function cycleRowTaskPriority(task: RowTask): Promise<void> {
  return inTurn(async () => {
    let priority: string | null
    await undoableWrite(
      task,
      async () => {
        // Read, not the row's own: a second click may come before the list is read again.
        priority = nextPriority(unwrap(await commands.getBlock(task.id)).priority)
        const set = unwrap(await commands.setPropertyBatch([task.id], 'priority', priority))
        return { refs: set.op_refs }
      },
      {
        done: () =>
          priority
            ? t('taskRow.priority', { text: nameOf(task), priority })
            : t('taskRow.noPriority', { text: nameOf(task) }),
        failed: t('blockTree.setPriorityFailed'),
      },
    )
  })
}

/** Write `dates` on a task outside its page. Whether they were written. */
export function setRowTaskDates(task: DatedTask, dates: TaskDates): Promise<boolean> {
  return undoableDates(
    task,
    [task],
    () => rescheduleTask(task, dates),
    () => taskDatesMessage(task, dates),
  )
}

/**
 * Give each of `tasks` today's date in place of one that has passed, due or
 * scheduled. A repeating task stays: a batch does not run its rule. The toast
 * says how many moved and how many stayed, and its Undo takes all of them back.
 * Whether any moved.
 */
export async function moveToToday(tasks: readonly BlockRow[]): Promise<boolean> {
  const today = dayFromToday(0)
  const refs: OpRef[] = []
  let moving: BlockRow[] = []
  let failed = false
  try {
    const props = await readProperties(tasks.map((task) => task.id))
    moving = tasks.filter((task) => !props[task.id]?.some((prop) => prop.key === 'repeat'))
    for (const field of RESCHEDULE_FIELDS) {
      const late = moving.filter((task) => task[field] != null && task[field] < today)
      for (const chunk of inChunks(late, MAX_BATCH_BLOCK_IDS)) {
        const ids = chunk.map((task) => task.id)
        refs.push(...unwrap(await commands.setPropertyBatch(ids, field, today)).op_refs)
      }
    }
  } catch (err) {
    logger.warn('block-value-write', 'moving tasks to today failed', { count: tasks.length }, err)
    failed = true
  }
  const pageIds = [...new Set(moving.flatMap((task) => task.page_id ?? []))]
  const undo = refs.length > 0 && {
    action: { label: t('action.undo'), onClick: () => void takeBack(pageIds, refs) },
  }
  if (undo) {
    startPagesOver(pageIds)
    refetchQueries()
  }
  if (failed) {
    // One of the writes may be in: its Undo takes it back.
    notify.error(t('taskRow.moveToTodayFailed'), { ...undo })
    return refs.length > 0
  }
  const kept = tasks.length - moving.length
  const message = [
    moving.length > 0 && t('taskRow.movedToToday', { count: moving.length }),
    kept > 0 && t('taskRow.repeatingNotMoved', { count: kept }),
  ]
  notify(message.filter(Boolean).join(', '), { ...undo })
  return refs.length > 0
}

/** `moved` is the one date that moved, and of every task; `null` where that is not so. */
function movedMessage(
  tasks: readonly PlacedTask[],
  to: string | null,
  moved: RescheduleField | null,
): UiCopy {
  const [first] = tasks
  if (first && tasks.length === 1) {
    if (to === null) return t('taskRow.noDate', { text: nameOf(first.task) })
    return taskDatesMessage(
      first.task,
      moved === null ? { due_date: to, scheduled_date: to } : { [moved]: to },
    )
  }
  const count = tasks.length
  if (to === null) return t('taskRow.tasksNoDate', { count })
  const day = dayInSentence(to)
  if (moved === null) return t('taskRow.tasksMoved', { count, day })
  return moved === 'due_date'
    ? t('taskRow.tasksDue', { count, day })
    : t('taskRow.tasksScheduled', { count, day })
}

/**
 * Give dragged tasks the `data-drop-date` they were let go on. A list row lifts
 * one task and a note's grip its own tree's selection, so they are of one page,
 * and one Undo there takes all of them back.
 */
export async function moveTasks(lifted: readonly PlacedTask[], day: string): Promise<void> {
  const to = day === NO_DATE ? null : day
  const moving = lifted.filter((placed) => fieldsToMove(placed, to).length > 0)
  const [first] = moving
  if (!first) return
  const moves = RESCHEDULE_FIELDS.map((field) => ({
    field,
    date: to,
    ids: moving.flatMap((placed) =>
      fieldsToMove(placed, to).includes(field) ? [placed.task.id] : [],
    ),
  })).filter(({ ids }) => ids.length > 0)
  const [move, other] = moves
  const moved = move && !other ? move.field : null
  await undoableDates(
    first.task,
    moving.map(({ task }) => task),
    () => writeDates(moves),
    () => movedMessage(moving, to, moved),
  )
}

/** Tag `blocks`, all of one page. It is one change: one Undo takes the tag off all of them. */
export async function tagBlocks(
  blocks: readonly Pick<BlockRow, 'id' | 'page_id'>[],
  tag: Pick<TagCacheRow, 'tag_id' | 'name'>,
): Promise<void> {
  const [first] = blocks
  if (!first) return
  const ids = blocks.map((block) => block.id)
  await undoableWrite(
    first,
    async () => ({ refs: unwrap(await commands.addTagsByIds(ids, tag.tag_id)).op_refs }),
    {
      done: () => t('blockContext.tagged', { count: ids.length, tag: tag.name }),
      failed: t('blockContext.tagFailed'),
    },
  )
}

/** Take an attached tag off a block. Whether it was written. */
export async function untagBlock(
  block: Pick<BlockRow, 'id' | 'page_id'>,
  tagId: string,
  name: string,
): Promise<boolean> {
  return undoableWrite(
    block,
    async () => ({ refs: unwrap(await commands.removeTag(block.id, tagId)).op_refs }),
    {
      done: () => t('blockContext.untagged', { tag: name }),
      failed: t('blockContext.untagFailed'),
    },
  )
}
