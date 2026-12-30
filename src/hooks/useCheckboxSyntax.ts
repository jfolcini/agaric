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
import { type PageBlockState, typedBlock } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

export interface UseCheckboxSyntaxParams {
  focusedBlockId: string | null
  pageStore: StoreApi<PageBlockState>
  t: TFunction
}

export type CheckboxSyntaxHandler = (state: TodoState | null) => void

export function useCheckboxSyntax({
  focusedBlockId,
  pageStore: own,
  t,
}: UseCheckboxSyntaxParams): CheckboxSyntaxHandler {
  // The state a typed checkbox took the place of.
  const replaced = useRef<{ blockId: string; state: string | null } | null>(null)
  return useCallback(
    (typed: TodoState | null) => {
      const block = typedBlock(focusedBlockId, own)
      if (!block) return
      const { blockId, pageStore } = block
      const { blocksById, optimisticWrite } = pageStore.getState()
      const before = blocksById.get(blockId)?.todo_state ?? null
      if (typed !== null) replaced.current = { blockId, state: before }
      const taken = replaced.current?.blockId === blockId ? replaced.current : null
      const wanted = () => typed ?? taken?.state ?? null
      const show = (from: string | null, to: string | null) =>
        pageStore.setState((s) => ({
          blocks: s.blocks.map((b) =>
            b.id === blockId && b.todo_state === from ? { ...b, todo_state: to } : b,
          ),
        }))
      // Not only once the write is sent, which waits for the one of the `- ` typed first: an
      // Enter meanwhile makes the next line what this one shows.
      show(before, wanted())
      void optimisticWrite(blockId, ({ blocksById: latest }) => {
        const state = wanted()
        // A list marker typed before this one may have taken the state off since.
        const now = latest.get(blockId)?.todo_state ?? null
        const held = now === state ? before : now
        if (typed !== null && taken !== null) taken.state = held
        return {
          patch: { todo_state: state },
          send: () => setTodoState(blockId, state),
          failed: (err: unknown) => {
            show(state, held)
            if (err instanceof TaskStateKept) return
            logger.error('useCheckboxSyntax', 'setTodoState failed', { blockId, state }, err)
            notify.error(t('blockTree.setTaskStateFailed'))
          },
          commit: async ({ op_refs }: { op_refs: OpRef[] }) => {
            // The state and the style it takes off are one undo entry.
            // Either alone can mislead: a checkbox typed after this one fills `held`, and a list
            // marker typed before it has taken off what `before` shows.
            const cleared =
              (before !== null && held !== null) || state === null
                ? []
                : await clearListStyles([blockId])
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
