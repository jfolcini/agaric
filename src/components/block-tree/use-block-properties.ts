/**
 * useBlockProperties — hook for block property state and task cycling.
 *
 * Manages:
 * - getTodoState callback (reads from block store)
 * - handleToggleTodo callback (cycles through TODO/DOING/DONE/CANCELLED/none)
 * - handleTogglePriority callback (cycles through 1/2/3/none, or takes the step it is given)
 *
 * Uses thin commands (set_todo_state / set_priority) instead of the generic
 * set_property / delete_property, and reads state from the block store
 * instead of a separate properties cache.
 */

import { useCallback } from 'react'
import type { StoreApi } from 'zustand'

import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { inChunks, MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { nextPriority, type PriorityStep } from '@/lib/priority-levels'
import { reloadIfRepeating, setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { nextTaskState, TASK_STATE_LABEL_KEYS, type TodoState } from '@/lib/task-states'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import { MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/**
 * Display label for a task state, for screen-reader announcements, resolved at
 * call time so it follows the language.
 */
function stateLabel(state: TodoState): string {
  return i18n.t(TASK_STATE_LABEL_KEYS[state])
}

export interface UseBlockPropertiesReturn {
  getTodoState: (blockId: string) => string | null
  handleToggleTodo: (blockId: string) => Promise<void>
  /** Set the task state, as the checkbox and its menu do, and Enter in a task. */
  handleSetTodo: (blockId: string, state: TodoState | null) => Promise<void>
  handleTogglePriority: (blockId: string, next?: PriorityStep) => Promise<void>
}

/**
 * Set block `blockId`'s priority to `level`, as the priority keys
 * (Ctrl+Shift+1/2/3) do in block mode and page mode.
 */
export function setBlockPriority(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  blockId: string,
  level: string,
): Promise<void> {
  return pageStore.getState().optimisticWrite(blockId, () => ({
    patch: { priority: level },
    send: async () => {
      unwrap(await commands.setPriority(blockId, level))
    },
    failed: (err: unknown) => {
      logger.error('BlockTree', 'Failed to set priority', { blockId, priority: level }, err)
      notify.error(i18n.t('blockTree.setPriorityFailed'))
    },
    commit: () => {
      if (rootParentId) useUndoStore.getState().onNewAction(rootParentId)
    },
  }))
}

/**
 * Step each block of `ids` to its next priority, as the single cycle steps one,
 * for the block menu's bulk form.
 */
export function cyclePriorityOnBlocks(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
): Promise<boolean> {
  return setPriorityOnBlocks(pageStore, rootParentId, ids, nextPriority)
}

/** Give each block of `ids` the priority `next` makes of its own. */
export function setPriorityOnBlocks(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
  next: (current: string | null) => string | null,
): Promise<boolean> {
  return setColumnOnBlocks(pageStore, rootParentId, ids, 'priority', next)
}

const COLUMN_FAILED = {
  priority: 'blockTree.setPriorityFailed',
  due_date: 'blockTree.setDueDateFailed',
  scheduled_date: 'blockTree.setScheduledDateFailed',
} as const

/**
 * Give each block of `ids` the `column` `next` makes of its own. One
 * `set_property_batch` per target value, chunked to the backend's cap, under
 * one optimistic update and one undo entry. On a refused write, the blocks it
 * left unwritten go back to what they had unless something newer replaced it,
 * and one toast says so. Resolves whether every block was written.
 */
export async function setColumnOnBlocks(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
  column: keyof typeof COLUMN_FAILED,
  next: (current: string | null) => string | null,
): Promise<boolean> {
  const { blocksById } = pageStore.getState()
  const before = new Map(ids.map((id) => [id, blocksById.get(id)?.[column] ?? null] as const))
  const target = new Map([...before].map(([id, current]) => [id, next(current)] as const))
  const groups = new Map<string | null, string[]>()
  for (const [id, value] of target) {
    const group = groups.get(value)
    if (group) group.push(id)
    else groups.set(value, [id])
  }

  const release = pageStore.getState().holdLoads()
  const recorded = holdUndo(rootParentId)
  pageStore.setState((s) => ({
    blocks: s.blocks.map((b) =>
      target.has(b.id) ? { ...b, [column]: target.get(b.id) ?? null } : b,
    ),
  }))
  const written = new Set<string>()
  const refs: OpRef[] = []
  try {
    for (const [value, group] of groups) {
      for (let i = 0; i < group.length; i += MAX_BATCH_BLOCK_IDS) {
        const chunk = group.slice(i, i + MAX_BATCH_BLOCK_IDS)
        refs.push(...unwrap(await commands.setPropertyBatch(chunk, column, value)).op_refs)
        for (const id of chunk) written.add(id)
      }
    }
    return true
  } catch (err) {
    logger.error(
      'BlockTree',
      'Failed to set a column on blocks',
      { column, count: ids.length },
      err,
    )
    pageStore.setState((s) => ({
      blocks: s.blocks.map((b) =>
        !written.has(b.id) && target.has(b.id) && b[column] === target.get(b.id)
          ? { ...b, [column]: before.get(b.id) ?? null }
          : b,
      ),
    }))
    notify.error(i18n.t(COLUMN_FAILED[column]))
    return false
  } finally {
    release()
    if (rootParentId) {
      for (const entry of inChunks(refs, MAX_REVERT_OPS))
        useUndoStore.getState().onNewAction(rootParentId, entry)
    }
    recorded()
  }
}

/**
 * `clearLists` clears the list style of a block the cycle makes a task (a
 * task is a list kind, exclusive with bulleted and numbered): block
 * mode's command by default, page mode's own in page mode. It resolves the
 * refs of its writes, which join the state's in the cycle's undo entry;
 * page mode's resolves none, as each of its writes joins the entry by its own.
 */
export function useBlockProperties(
  clearLists: (ids: string[]) => Promise<OpRef[]> | OpRef[] = clearListStyles,
): UseBlockPropertiesReturn {
  const pageStore = usePageBlockStoreApi()

  /** Get the current todo state for a block from the block store. */
  const getTodoState = useCallback(
    (blockId: string): string | null =>
      pageStore.getState().blocksById.get(blockId)?.todo_state ?? null,
    [pageStore],
  )

  /** Step the task state from what it is to `next(current)`. */
  const writeTodoState = useCallback(
    (blockId: string, next: (current: string | null) => TodoState | null) =>
      pageStore.getState().optimisticWrite(blockId, (state) => {
        const current = state.blocksById.get(blockId)?.todo_state ?? null
        const nextState = next(current)
        return {
          patch: { todo_state: nextState },
          send: async () => (await setTodoState(blockId, nextState)).op_refs,
          failed: (err: unknown) => {
            if (err instanceof TaskStateKept) return
            notify.error(i18n.t('blockTree.setTaskStateFailed'))
          },
          commit: async (stateRefs: OpRef[]) => {
            // Only once the state is written: a refused write clears nothing.
            const refs =
              current === null && nextState !== null
                ? [...stateRefs, ...(await clearLists([blockId]))]
                : stateRefs
            const { rootParentId } = pageStore.getState()
            if (rootParentId) useUndoStore.getState().onNewAction(rootParentId, refs)

            announce(
              i18n.t('announce.taskState', {
                state: nextState ? stateLabel(nextState) : 'none',
              }),
            )
            await reloadIfRepeating(blockId, nextState, pageStore)
          },
        }
      }),
    [pageStore, clearLists],
  )

  /** Cycle through task states: none -> TODO -> DOING -> DONE -> CANCELLED -> none. */
  const handleToggleTodo = useCallback(
    (blockId: string) => writeTodoState(blockId, nextTaskState),
    [writeTodoState],
  )

  const handleSetTodo = useCallback(
    (blockId: string, state: TodoState | null) => writeTodoState(blockId, () => state),
    [writeTodoState],
  )

  /** Step to the next priority of `PRIORITY_CYCLE`, or to what `next` makes of the current one. */
  const handleTogglePriority = useCallback(
    (blockId: string, next: PriorityStep = nextPriority) =>
      pageStore.getState().optimisticWrite(blockId, (state) => {
        const nextState = next(state.blocksById.get(blockId)?.priority ?? null)
        return {
          patch: { priority: nextState },
          send: async () => {
            unwrap(await commands.setPriority(blockId, nextState))
          },
          failed: () => {
            notify.error(i18n.t('blockTree.setPriorityFailed'))
          },
          commit: () => {
            const { rootParentId } = pageStore.getState()
            if (rootParentId) useUndoStore.getState().onNewAction(rootParentId)

            const PRIORITY_LABELS: Record<string, string> = {
              '1': 'High',
              '2': 'Medium',
              '3': 'Low',
            }
            announce(
              i18n.t('announce.prioritySet', {
                level: nextState ? (PRIORITY_LABELS[nextState] ?? nextState) : 'none',
              }),
            )
          },
        }
      }),
    [pageStore],
  )

  return {
    getTodoState,
    handleToggleTodo,
    handleSetTodo,
    handleTogglePriority,
  }
}
