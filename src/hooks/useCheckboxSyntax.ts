/**
 * Checkbox-syntax handler — invoked when the user types a checkbox (`[ ]`,
 * `[/]`, `[x]`, `[-]`) at the block's start and the editor converts it into
 * the task state it stands for.
 *
 * Extracted from `useBlockSlashCommands` so the main orchestrator stays
 * focused on slash-command dispatch. Mirrors the TODO/DONE logic from the
 * `/todo` and `/done` slash commands, including the `blocked_by` dependency warning
 * on completion. A task is a list kind: once the state is written,
 * a block that held none loses its list style. An undo that gives the checkbox
 * back as text (`null`) gives the block the state it had.
 */

import type { TFunction } from 'i18next'
import { useCallback, useRef } from 'react'
import type { StoreApi } from 'zustand'

import type { OpRef } from '@/lib/bindings'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reloadIfRepeating, setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import type { TodoState } from '@/lib/task-states'
import type { PageBlockState } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

export interface UseCheckboxSyntaxParams {
  focusedBlockId: string | null
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  t: TFunction
}

export type CheckboxSyntaxHandler = (state: TodoState | null) => void

export function useCheckboxSyntax({
  focusedBlockId,
  rootParentId,
  pageStore,
  t,
}: UseCheckboxSyntaxParams): CheckboxSyntaxHandler {
  // The state a typed checkbox took the place of.
  const replaced = useRef<{ blockId: string; state: string | null } | null>(null)
  return useCallback(
    (typed: TodoState | null) => {
      if (!focusedBlockId) return
      void pageStore.getState().optimisticWrite(focusedBlockId, ({ blocksById }) => {
        const was = blocksById.get(focusedBlockId)?.todo_state ?? null
        const before = replaced.current?.blockId === focusedBlockId ? replaced.current.state : null
        const state = typed ?? before
        if (typed !== null) replaced.current = { blockId: focusedBlockId, state: was }
        return {
          patch: { todo_state: state },
          send: () => setTodoState(focusedBlockId, state),
          failed: (err: unknown) => {
            if (err instanceof TaskStateKept) return
            logger.error('useCheckboxSyntax', 'setTodoState failed', { focusedBlockId, state }, err)
            notify.error(t('blockTree.setTaskStateFailed'))
          },
          commit: async ({ op_refs }: { op_refs: OpRef[] }) => {
            // The state and the style it takes off are one undo entry.
            const cleared =
              was !== null || state === null ? [] : await clearListStyles([focusedBlockId])
            if (rootParentId) {
              useUndoStore.getState().onNewAction(rootParentId, [...op_refs, ...cleared])
            }
            void reloadIfRepeating(focusedBlockId, state, pageStore)
          },
        }
      })
    },
    [focusedBlockId, rootParentId, t, pageStore],
  )
}
