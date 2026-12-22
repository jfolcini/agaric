/**
 * useBlockProperties — hook for block property state and task cycling.
 *
 * Manages:
 * - getTodoState callback (reads from block store)
 * - handleToggleTodo callback (cycles through TODO/DOING/DONE/CANCELLED/none)
 * - handleTogglePriority callback (cycles through 1/2/3/none)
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
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { PRIORITY_CYCLE } from '@/lib/priority-levels'
import { reloadIfRepeating, setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { nextTaskState, TASK_STATE_LABEL_KEYS, type TodoState } from '@/lib/task-states'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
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
  /** Set the task state, as Enter in a task does to the block it makes and to an empty task. */
  handleSetTodo: (blockId: string, state: TodoState | null) => Promise<void>
  handleTogglePriority: (blockId: string) => Promise<void>
}

/**
 * Warn when completing a task that has unresolved `blocked_by`
 * dependencies. Mirrors the slash-command path in `useBlockSlashCommands.ts`
 * so the gutter-cycle path stays in sync. Failures are logged, not surfaced —
 * the dependency check is advisory.
 */
function warnIfBlocked(blockId: string): void {
  // Single-key PK lookup; the hook only needs the
  // `blocked_by` row, not the full vocabulary.
  commands
    .getProperty(blockId, 'blocked_by')
    .then(unwrap)
    .then((row) => {
      const hasBlockedBy = row != null && row.value_ref != null
      if (hasBlockedBy)
        notify.warning(i18n.t('dependency.dependencyWarning'), { id: 'dependency-warning' })
    })
    .catch((err) => {
      logger.warn('useBlockProperties', 'dependency check failed', undefined, err)
    })
}

/**
 * Set block `blockId`'s priority to `level`, as the priority keys
 * (Ctrl+Shift+1/2/3) do in block mode and page mode.
 */
export async function setBlockPriority(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  blockId: string,
  level: string,
): Promise<void> {
  try {
    const release = pageStore.getState().holdLoads()
    unwrap(await commands.setPriority(blockId, level).finally(release))
    if (rootParentId) useUndoStore.getState().onNewAction(rootParentId)
    pageStore.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, priority: level } : b)),
    }))
  } catch (err) {
    logger.error('BlockTree', 'Failed to set priority', { blockId, priority: level }, err)
    notify.error(i18n.t('blockTree.setPriorityFailed'))
  }
}

/** The priority after `current` in `PRIORITY_CYCLE`; one off the cycle steps to none. */
function nextPriority(current: string | null): string | null {
  return PRIORITY_CYCLE[(PRIORITY_CYCLE.indexOf(current) + 1) % PRIORITY_CYCLE.length] ?? null
}

/**
 * Step each block of `ids` to its next priority, as the single cycle steps one,
 * for block mode's batch toolbar and the block menu's bulk form. One
 * `set_property_batch` per target value, chunked to the backend's cap, under
 * one optimistic update and one undo entry. On a refused write, the blocks it
 * left unwritten go back to their priority unless something newer replaced it,
 * and one toast says so. Resolves whether every block was written.
 */
export async function cyclePriorityOnBlocks(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
): Promise<boolean> {
  const { blocksById } = pageStore.getState()
  const before = new Map(ids.map((id) => [id, blocksById.get(id)?.priority ?? null] as const))
  const target = new Map([...before].map(([id, current]) => [id, nextPriority(current)] as const))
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
      target.has(b.id) ? { ...b, priority: target.get(b.id) ?? null } : b,
    ),
  }))
  const written = new Set<string>()
  try {
    for (const [value, group] of groups) {
      for (let i = 0; i < group.length; i += MAX_BATCH_BLOCK_IDS) {
        const chunk = group.slice(i, i + MAX_BATCH_BLOCK_IDS)
        unwrap(await commands.setPropertyBatch(chunk, 'priority', value))
        for (const id of chunk) written.add(id)
      }
    }
    return true
  } catch (err) {
    logger.error('BlockTree', 'Failed to cycle priorities', { count: ids.length }, err)
    pageStore.setState((s) => ({
      blocks: s.blocks.map((b) =>
        !written.has(b.id) && target.has(b.id) && b.priority === target.get(b.id)
          ? { ...b, priority: before.get(b.id) ?? null }
          : b,
      ),
    }))
    notify.error(i18n.t('blockTree.setPriorityFailed'))
    return false
  } finally {
    release()
    if (rootParentId && written.size > 0) useUndoStore.getState().onNewAction(rootParentId)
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

            // Warn when completing a task that has unresolved dependencies
            if (nextState === 'DONE') warnIfBlocked(blockId)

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

  /** Cycle through the priority levels: `PRIORITY_CYCLE`. */
  const handleTogglePriority = useCallback(
    (blockId: string) =>
      pageStore.getState().optimisticWrite(blockId, (state) => {
        const nextState = nextPriority(state.blocksById.get(blockId)?.priority ?? null)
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
