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
import { useCallback } from 'react'
import type { StoreApi } from 'zustand'

import type { OpRef } from '@/lib/bindings'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reloadIfRepeating, setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import type { TodoState } from '@/lib/task-states'
import { type PageBlockState, typedBlock } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

export interface UseCheckboxSyntaxParams {
  focusedBlockId: string | null
  pageStore: StoreApi<PageBlockState>
  t: TFunction
}

export type CheckboxSyntaxHandler = (state: TodoState) => void

export function useCheckboxSyntax({
  focusedBlockId,
  pageStore: own,
  t,
}: UseCheckboxSyntaxParams): CheckboxSyntaxHandler {
  return useCallback(
    (state: TodoState) => {
      const typed = typedBlock(focusedBlockId, own)
      if (!typed) return
      const { blockId, pageStore } = typed
      void pageStore.getState().optimisticWrite(blockId, ({ blocksById }) => {
        const wasTask = (blocksById.get(blockId)?.todo_state ?? null) !== null
        return {
          patch: { todo_state: state },
          send: () => setTodoState(blockId, state),
          failed: (err: unknown) => {
            if (err instanceof TaskStateKept) return
            logger.error('useCheckboxSyntax', 'setTodoState failed', { blockId, state }, err)
            notify.error(t('blockTree.setTaskStateFailed'))
          },
          commit: async ({ op_refs }: { op_refs: OpRef[] }) => {
            // The state and the style it takes off are one undo entry.
            const cleared = wasTask ? [] : await clearListStyles([blockId])
            const { rootParentId } = pageStore.getState()
            if (rootParentId) {
              useUndoStore.getState().onNewAction(rootParentId, [...op_refs, ...cleared])
            }
            void reloadIfRepeating(blockId, state, pageStore)
          },
        }
      })
    },
    [focusedBlockId, t, own],
  )
}
