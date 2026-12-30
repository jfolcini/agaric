import type React from 'react'

import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { i18n } from '@/lib/i18n'
import { TASK_STATE_LABEL_KEYS, type TodoState } from '@/lib/task-states'
import { cn } from '@/lib/utils'

/** A task line's checkbox, to read only, naming its state to assistive tech. */
export function TaskLineCheckbox({
  state,
  className,
}: {
  state: TodoState
  className?: string
}): React.ReactElement {
  return (
    <span className={cn('inline-flex h-[1lh] shrink-0 items-center align-top', className)}>
      <TaskCheckbox state={state} />
      <span className="sr-only">{i18n.t(TASK_STATE_LABEL_KEYS[state])}</span>
    </span>
  )
}

/** A paragraph of a document or a quote, a task's checkbox leading it. */
export function renderParagraph(
  state: TodoState | undefined,
  text: React.ReactNode[],
  key: string,
): React.ReactElement {
  if (state === undefined) return <p key={key}>{text}</p>
  return (
    <p key={key} className="flex items-start gap-2" data-todo-state={state}>
      <TaskLineCheckbox state={state} />
      <span className="min-w-0">{text}</span>
    </p>
  )
}
