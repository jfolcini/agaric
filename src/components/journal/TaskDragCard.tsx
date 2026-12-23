/** What follows the pointer while tasks are dragged to a day. */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { shownText } from '@/hooks/useUndoShortcuts'
import type { BlockRow } from '@/lib/bindings'

export function TaskDragCard({
  tasks,
}: {
  tasks: readonly Pick<BlockRow, 'content' | 'todo_state'>[]
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [task] = tasks
  if (task === undefined) return null
  return (
    <div
      className="flex w-fit max-w-60 items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm shadow-(--shadow-overlay)"
      data-testid="task-drag-card"
      aria-hidden="true"
    >
      {tasks.length > 1 ? (
        t('journal.tasksLifted', { count: tasks.length })
      ) : (
        <>
          <TaskCheckbox state={task.todo_state} />
          <span className="min-w-0 truncate font-note">
            {shownText(task.content ?? '') || t('common.empty')}
          </span>
        </>
      )}
    </div>
  )
}
