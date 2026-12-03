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

import { useCallback, useRef } from 'react'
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
import { reloadIfRepeating } from '@/lib/repeat-utils'
import { nextTaskState, TASK_STATE_LABEL_KEYS, type TodoState } from '@/lib/task-states'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

/**
 * Display label for a task state, for screen-reader announcements, resolved at
 * call time so it follows the language (#4555).
 */
function stateLabel(state: TodoState): string {
  return i18n.t(TASK_STATE_LABEL_KEYS[state])
}

export interface UseBlockPropertiesReturn {
  getTodoState: (blockId: string) => string | null
  handleToggleTodo: (blockId: string) => Promise<void>
  handleTogglePriority: (blockId: string) => Promise<void>
}

/**
 * #2922 — per-block toggle serialization queue. Mirrors the `enqueueMove`
 * queue in `src/stores/page-blocks.ts` (#774): a rapid Space,Space on a TODO
 * gutter used to fire two independent, concurrent Tauri calls (TODO→DOING,
 * DOING→DONE) with no guaranteed completion order — the second write could
 * land before the first, and a failed first call's optimistic-revert could
 * snap the UI back after the second call had already landed a newer state in
 * the DB.
 *
 * `enqueue(blockId, run)` chains each block's toggles into a single promise
 * per block id, so a queued second press's `run` starts only after the first
 * press's `run` (IPC + optimistic update/revert) has fully settled. Because
 * `run` captures its `current`/`nextState` snapshot from the store at the
 * time it actually executes (not when it was enqueued), the second press
 * always cycles from the state the first press settled to.
 *
 * Keyed by block id — toggles on DIFFERENT blocks stay concurrent. The chain
 * swallows a predecessor rejection (each toggle owns its own try/catch and
 * never throws) before running the next link, so one failed toggle does not
 * strand the queue. Todo and priority toggles use separate queue instances
 * (call `useToggleQueue()` once per property) since they mutate independent
 * fields and don't need to serialize against each other.
 */
function useToggleQueue() {
  const queueRef = useRef<Map<string, Promise<unknown>>>(undefined)
  queueRef.current ??= new Map()

  return useCallback(<T>(blockId: string, run: () => Promise<T>): Promise<T> => {
    const queue = queueRef.current as Map<string, Promise<unknown>>
    const prev = queue.get(blockId)
    const next: Promise<T> = prev ? prev.then(run, run) : run()
    queue.set(blockId, next)
    void next.finally(() => {
      if (queue.get(blockId) === next) queue.delete(blockId)
    })
    return next
  }, [])
}

/**
 * F-37: warn when completing a task that has unresolved `blocked_by`
 * dependencies. Mirrors the slash-command path in `useBlockSlashCommands.ts`
 * so the gutter-cycle path stays in sync. Failures are logged, not surfaced —
 * the dependency check is advisory.
 */
function warnIfBlocked(blockId: string): void {
  // Single-key PK lookup; the hook only needs the
  // `blocked_by` row, not the full vocabulary the FE used to ship.
  commands
    .getProperty(blockId, 'blocked_by')
    .then(unwrap)
    .then((row) => {
      const hasBlockedBy = row != null && row.value_ref != null
      if (hasBlockedBy)
        notify.warning(i18n.t('dependency.dependencyWarning'), { id: 'dependency-warning' })
    })
    .catch((err) => {
      logger.warn('useBlockProperties', 'F-37 dependency check failed', undefined, err)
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
    unwrap(await commands.setPriority(blockId, level))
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
  }
}

/**
 * `clearLists` clears the list style of a block the cycle makes a task (#5691
 * D3: a task is a list kind, exclusive with bulleted and numbered): block
 * mode's command by default, page mode's own in page mode. It resolves the
 * refs of its writes, which join the state's in the cycle's undo entry (#6156);
 * page mode's resolves none, as each of its writes joins the entry by its own.
 */
export function useBlockProperties(
  clearLists: (ids: string[]) => Promise<OpRef[]> | OpRef[] = clearListStyles,
): UseBlockPropertiesReturn {
  const pageStore = usePageBlockStoreApi()
  const enqueueTodoToggle = useToggleQueue()
  const enqueuePriorityToggle = useToggleQueue()

  /** Get the current todo state for a block from the block store. */
  const getTodoState = useCallback(
    (blockId: string): string | null =>
      pageStore.getState().blocksById.get(blockId)?.todo_state ?? null,
    [pageStore],
  )

  /** Cycle through task states: none -> TODO -> DOING -> DONE -> CANCELLED -> none. */
  const handleToggleTodo = useCallback(
    (blockId: string) =>
      enqueueTodoToggle(blockId, async () => {
        const current = pageStore.getState().blocksById.get(blockId)?.todo_state ?? null
        const nextState = nextTaskState(current)

        // Optimistic update (before IPC) to prevent race on rapid toggles. A
        // reload meanwhile (another task's repeat, a sync) waits for the write.
        const release = pageStore.getState().holdLoads()
        pageStore.setState((s) => ({
          blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, todo_state: nextState } : b)),
        }))

        let refs: OpRef[]
        try {
          refs = unwrap(await commands.setTodoState(blockId, nextState)).op_refs
        } catch {
          // #2922 — only revert if nothing newer has superseded this call's
          // write. `enqueueTodoToggle` already prevents another queued
          // toggle on this block from starting while this IPC is in flight,
          // but an external write (sync echo, undo, concurrent editor) can
          // still land on the block during the await — don't clobber it by
          // reverting to a now-stale `current`.
          const live = pageStore.getState().blocksById.get(blockId)?.todo_state ?? null
          if (live === nextState) {
            pageStore.setState((s) => ({
              blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, todo_state: current } : b)),
            }))
          }
          notify.error(i18n.t('blockTree.setTaskStateFailed'))
          return
        } finally {
          // Before this toggle's own repeat reload, which would wait on it.
          release()
        }

        // Only once the state is written: a refused write clears nothing.
        if (current === null && nextState !== null) {
          refs = [...refs, ...(await clearLists([blockId]))]
        }
        const { rootParentId } = pageStore.getState()
        if (rootParentId) useUndoStore.getState().onNewAction(rootParentId, refs)

        // F-37: warn when completing a task that has unresolved dependencies
        if (nextState === 'DONE') warnIfBlocked(blockId)

        announce(
          i18n.t('announce.taskState', {
            state: nextState ? stateLabel(nextState) : 'none',
          }),
        )
        if (nextState === 'DONE') await reloadIfRepeating(blockId, pageStore)
      }),
    [pageStore, enqueueTodoToggle, clearLists],
  )

  /** Cycle through the priority levels: `PRIORITY_CYCLE`. */
  const handleTogglePriority = useCallback(
    (blockId: string) =>
      enqueuePriorityToggle(blockId, async () => {
        const current = pageStore.getState().blocksById.get(blockId)?.priority ?? null
        const nextState = nextPriority(current)

        // Optimistic update (before IPC) to prevent race on rapid toggles
        pageStore.setState((s) => ({
          blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, priority: nextState } : b)),
        }))

        try {
          unwrap(await commands.setPriority(blockId, nextState))
          const { rootParentId } = pageStore.getState()
          if (rootParentId) useUndoStore.getState().onNewAction(rootParentId)
        } catch {
          // #2922 — see the matching guard in handleToggleTodo: only revert
          // if nothing newer has superseded this call's write.
          const live = pageStore.getState().blocksById.get(blockId)?.priority ?? null
          if (live === nextState) {
            pageStore.setState((s) => ({
              blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, priority: current } : b)),
            }))
          }
          notify.error(i18n.t('blockTree.setPriorityFailed'))
          return
        }

        const PRIORITY_LABELS: Record<string, string> = { '1': 'High', '2': 'Medium', '3': 'Low' }
        announce(
          i18n.t('announce.prioritySet', {
            level: nextState ? (PRIORITY_LABELS[nextState] ?? nextState) : 'none',
          }),
        )
      }),
    [pageStore, enqueuePriorityToggle],
  )

  return {
    getTodoState,
    handleToggleTodo,
    handleTogglePriority,
  }
}
