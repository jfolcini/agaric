/**
 * useTaskStateCycle — moves a task in a list row (Due panel, Agenda) to its
 * next state, the step a click on a block's checkbox takes. The row's
 * list refetches on the property-change event the write emits.
 */

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { announce } from '@/lib/announcer'
import { setTodoState, TaskStateKept } from '@/lib/repeat-utils'
import { reportIpcError } from '@/lib/report-ipc-error'
import { nextTaskState, TASK_STATE_LABEL_KEYS } from '@/lib/task-states'

/** Returns `(blockId, current) => …`, which never rejects: a refused write is reported. */
export function useTaskStateCycle(): (blockId: string, current: string) => Promise<void> {
  const { t } = useTranslation()
  return useCallback(
    async (blockId: string, current: string) => {
      const next = nextTaskState(current)
      try {
        await setTodoState(blockId, next)
        announce(t('announce.taskState', { state: next ? t(TASK_STATE_LABEL_KEYS[next]) : 'none' }))
      } catch (err) {
        if (err instanceof TaskStateKept) return
        reportIpcError('useTaskStateCycle', 'blockTree.setTaskStateFailed', err, t, {
          blockId,
          next,
        })
      }
    },
    [t],
  )
}
