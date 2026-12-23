/**
 * One write of a block's value from outside its page, and the two ways to take it
 * back: a task row's checkbox, moving a board card, committing a query table cell.
 * The write joins the undo stack of the block's page, so that page's own undo
 * reverses it, and the toast's Undo reverses it from the view.
 */

import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { performPageUndo, shownText } from '@/hooks/useUndoShortcuts'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { BlockRow, OpRef } from '@/lib/bindings'
import { t, type UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { isClosedTaskState, type TodoState } from '@/lib/task-states'
import { latestUndoEntry, type UndoStackEntry, useUndoStore } from '@/stores/undo'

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

async function undoWrite(
  pageId: string | null,
  refs: OpRef[],
  entry: UndoStackEntry | undefined,
): Promise<void> {
  if (pageId !== null && entry !== undefined && latestUndoEntry(pageId) === entry) {
    await performPageUndo(pageId)
  } else {
    // A later change sits above the write on its page's stack. Reversing the
    // write's own ops appends ops that stack does not hold, so it starts over.
    try {
      unwrap(await commands.undoOps(refs.toReversed()))
      notify(t('undo.undoneMessage'), { duration: 1500 })
    } catch (err) {
      logger.warn('block-value-write', 'undoing a value write failed', { pageId }, err)
      notify.error(t('undo.undoFailedMessage'))
      return
    }
    if (pageId !== null) {
      useUndoStore.getState().reanchorAfterRemoteOps(pageId)
      reloadChangedPageStores([pageId], { reanchorUndo: false })
    }
  }
  refetchQueries()
}

/**
 * After a write of `block` that appended `refs`: put it on the page's undo
 * stack, re-read the queries, and say `message` in a toast that offers Undo.
 */
export function recordBlockWrite(
  block: Pick<BlockRow, 'page_id'>,
  refs: OpRef[],
  message: string,
): void {
  const pageId = block.page_id
  let entry: UndoStackEntry | undefined
  if (pageId !== null && refs.length > 0) {
    useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false })
    entry = latestUndoEntry(pageId)
    reloadChangedPageStores([pageId], { reanchorUndo: false })
  }
  refetchQueries()
  notify(message, {
    // A write that appended nothing has nothing to take back.
    ...(refs.length > 0 && {
      action: {
        label: t('action.undo'),
        onClick: () => void undoWrite(pageId, refs, entry),
      },
    }),
  })
}

/** Give `block` the target's value, then `recordBlockWrite`; a failure is the `failed` toast. */
export async function writeBlockValue(
  block: Pick<BlockRow, 'id' | 'page_id'>,
  target: BlockValueTarget,
  toasts: { done: UiCopy; failed: UiCopy },
): Promise<void> {
  let refs: OpRef[]
  try {
    refs = await writeValue(block.id, target)
  } catch (err) {
    if (err instanceof TaskStateKept) return
    logger.warn(
      'block-value-write',
      'writing a block value failed',
      { blockId: block.id, target },
      err,
    )
    notify.error(toasts.failed)
    return
  }
  recordBlockWrite(block, refs, toasts.done)
}

/** The task a list row or a card shows. */
export type RowTask = Pick<BlockRow, 'id' | 'page_id' | 'content' | 'todo_state'>

/** What the toast says of `task` going to `state`, by its first line. */
function taskStateMessage(task: RowTask, state: TodoState): UiCopy {
  const text = shownText(task.content ?? '') || t('common.empty')
  if (state === 'DONE') return t('taskRow.done', { text })
  if (state === 'TODO' && isClosedTaskState(task.todo_state)) return t('taskRow.reopened', { text })
  return t('taskRow.set', { text, state })
}

let lastWrite: Promise<void> = Promise.resolve()

/** Set the state of a task outside its page, as its checkbox and the menu there ask. */
export function setRowTaskState(task: RowTask, state: TodoState): Promise<void> {
  const write = () => writeRowTaskState(task, state)
  lastWrite = lastWrite.then(write, write)
  return lastWrite
}

async function writeRowTaskState(task: RowTask, state: TodoState): Promise<void> {
  // A row shows its old state until its list is read again, so a double-click
  // asks for the same one twice.
  const now = await commands.getBlock(task.id)
  if (now.status === 'ok' && now.data.todo_state === state) return
  await writeBlockValue(
    task,
    { value: state },
    {
      done: taskStateMessage(task, state),
      failed: t('blockTree.setTaskStateFailed'),
    },
  )
}
