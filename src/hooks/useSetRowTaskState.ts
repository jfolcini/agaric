/**
 * useSetRowTaskState — sets the state of a task in a list row (Due panel,
 * Agenda), as its checkbox asks. The row's
 * list refetches on the property-change event the write emits.
 */

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { announce } from '@/lib/announcer'
import { setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { reportIpcError } from '@/lib/report-ipc-error'
import { TASK_STATE_LABEL_KEYS, type TodoState } from '@/lib/task-states'

/** Returns `(blockId, state) => …`, which never rejects: a refused write is reported. */
export function useSetRowTaskState(): (blockId: string, state: TodoState) => Promise<void> {
  const { t } = useTranslation()
  return useCallback(
    async (blockId: string, state: TodoState) => {
      try {
        await setTodoState(blockId, state)
        announce(t('announce.taskState', { state: t(TASK_STATE_LABEL_KEYS[state]) }))
      } catch (err) {
        if (err instanceof TaskStateKept) return
        reportIpcError('useSetRowTaskState', 'blockTree.setTaskStateFailed', err, t, {
          blockId,
          state,
        })
      }
    },
    [t],
  )
}
