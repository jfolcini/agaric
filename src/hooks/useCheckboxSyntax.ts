/**
 * Checkbox-syntax handler — invoked when the user types a checkbox (`[ ]`,
 * `[/]`, `[x]`, `[-]`) at the block's start and the editor converts it into
 * the task state it stands for.
 *
 * Extracted from `useBlockSlashCommands` so the main orchestrator stays
 * focused on slash-command dispatch. Mirrors the TODO/DONE logic from the
 * `/todo` and `/done` slash commands, including the `blocked_by` dependency warning
 * on completion. A task is a list kind: once the state is written,
 * a block that held none loses its list style.
 */

import type { TFunction } from 'i18next'
import { useCallback, useRef } from 'react'
import type { StoreApi } from 'zustand'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reloadIfRepeating, setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import type { TodoState } from '@/lib/task-states'
import type { PageBlockState } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface UseCheckboxSyntaxParams {
  focusedBlockId: string | null
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  t: TFunction
}

export type CheckboxSyntaxHandler = (state: TodoState) => void

export function useCheckboxSyntax({
  focusedBlockId,
  rootParentId,
  pageStore,
  t,
}: UseCheckboxSyntaxParams): CheckboxSyntaxHandler {
  // Re-entrancy guard: prevents a rapid double-invocation on the same block
  // from queueing two in-flight `set_todo_state` calls, whose error-path
  // rollbacks would both restore the (now stale) `priorTodoState` snapshot.
  const inProgress = useRef(false)

  return useCallback(
    (state: TodoState) => {
      if (!focusedBlockId) return
      if (inProgress.current) return
      inProgress.current = true
      // Snapshot prior todo_state so the optimistic mutation can be
      // reverted if `set_todo_state` rejects.
      const priorTodoState = pageStore.getState().blocksById.get(focusedBlockId)?.todo_state ?? null
      const recorded = holdUndo(rootParentId)
      setTodoState(focusedBlockId, state)
        .finally(pageStore.getState().holdLoads())
        .then(async (set) => {
          // The state and the style it takes off are one undo entry.
          const cleared = priorTodoState === null ? await clearListStyles([focusedBlockId]) : []
          if (rootParentId) {
            useUndoStore.getState().onNewAction(rootParentId, [...set.op_refs, ...cleared])
          }
          // Warn when completing a task that has unresolved dependencies.
          // Single-key PK lookup; the check only
          // needs the `blocked_by` row, not the full vocabulary.
          if (state === 'DONE') {
            commands
              .getProperty(focusedBlockId, 'blocked_by')
              .then(unwrap)
              .then((row) => {
                const hasBlockedBy = row != null && row.value_ref != null
                if (hasBlockedBy) {
                  notify.warning(t('dependency.dependencyWarning'), { id: 'dependency-warning' })
                }
              })
              .catch((err) => {
                logger.warn('useCheckboxSyntax', 'checkbox dependency check failed', undefined, err)
              })
          }
          void reloadIfRepeating(focusedBlockId, state, pageStore)
        })
        .catch((err) => {
          if (!(err instanceof TaskStateKept)) {
            logger.error('useCheckboxSyntax', 'setTodoState failed', { focusedBlockId, state }, err)
            notify.error(t('blockTree.setTaskStateFailed'))
          }
          // Revert the optimistic mutation so UI state stays in sync
          // with the backend after a rejected `set_todo_state`.
          pageStore.setState((s) => ({
            blocks: s.blocks.map((b) =>
              b.id === focusedBlockId ? { ...b, todo_state: priorTodoState } : b,
            ),
          }))
        })
        .finally(() => {
          // Reset the re-entrancy guard once the in-flight call settles so a
          // subsequent checkbox toggle on the same block is allowed.
          inProgress.current = false
          recorded()
        })
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) => (b.id === focusedBlockId ? { ...b, todo_state: state } : b)),
      }))
    },
    [focusedBlockId, rootParentId, t, pageStore],
  )
}
