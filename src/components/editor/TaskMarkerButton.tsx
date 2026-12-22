/**
 * The task checkbox — the one drawing of a task's state, in a block and in the
 * Due panel, Agenda and query rows — and the button that cycles it.
 */

import { Check, X } from 'lucide-react'
import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

interface CheckboxStyle {
  className: string
  testId?: string
  /** Drawn at render, so a module that only imports this one draws no icon it does not show. */
  icon?: () => React.ReactNode
}

/**
 * A state's dot: a circle at the centre of the box's inner square, drawn as an
 * SVG that fills it, so it stays round and centred at any font size and pixel
 * ratio, where a box sized in `em` is snapped to whole pixels off centre.
 */
function TaskDot({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 12 12" className={cn('size-full', className)} aria-hidden="true">
      <circle cx="6" cy="6" r="3" fill="currentColor" />
    </svg>
  )
}

const EMPTY_STYLE: CheckboxStyle = {
  className: 'task-checkbox-empty border-muted-foreground/40 transition-colors',
  testId: 'task-checkbox-empty',
}

const TASK_CHECKBOX_STYLES: Record<string, CheckboxStyle> = {
  DONE: {
    className: 'task-checkbox-done border-task-done bg-task-done flex items-center justify-center',
    testId: 'task-checkbox-done',
    icon: () => <Check className="size-[0.75em] text-task-done-foreground" />,
  },
  DOING: {
    className:
      'task-checkbox-doing border-task-doing bg-task-doing/20 flex items-center justify-center',
    testId: 'task-checkbox-doing',
    icon: () => <TaskDot className="text-task-doing" />,
  },
  CANCELLED: {
    // CANCELLED is visually "closed but not completed" — muted grey with an X glyph.
    className:
      'task-checkbox-cancelled border-task-cancelled bg-task-cancelled/20 flex items-center justify-center',
    testId: 'task-checkbox-cancelled',
    icon: () => <X className="size-[0.75em] text-task-cancelled" />,
  },
  TODO: {
    className: 'task-checkbox-todo border-muted-foreground',
    testId: 'task-checkbox-todo',
  },
  _custom: {
    className:
      'task-checkbox-custom border-task-custom bg-task-custom/20 flex items-center justify-center',
    icon: () => <TaskDot className="text-task-custom" />,
  },
  _empty: EMPTY_STYLE,
}

export function TaskCheckbox({ state }: { state: string | null | undefined }) {
  const key = !state ? '_empty' : TASK_CHECKBOX_STYLES[state] ? state : '_custom'
  const style = TASK_CHECKBOX_STYLES[key] ?? EMPTY_STYLE
  return (
    <div
      className={cn(
        'task-checkbox size-[1em] rounded-[4px] border-2 coarse:size-[1.125em]',
        style.className,
      )}
      data-testid={style.testId}
    >
      {style.icon?.()}
    </div>
  )
}

/**
 * A task's checkbox: in a block, and in the Due panel and Agenda rows, which
 * draw a task's state with this same control.
 */
export function TaskMarkerButton({
  blockId,
  todoState,
  textId,
  onToggleTodo,
}: {
  blockId: string
  todoState: string
  /** The element holding the task's text, so each checkbox is announced with its own. */
  textId?: string | undefined
  onToggleTodo?: ((blockId: string) => void | Promise<void>) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const id = useId()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          id={id}
          type="button"
          // The 44 px target is invisible (`touch-hit-area`): as a 44 px box it
          // pushed the text away and hung the box below its line.
          className="task-marker flex flex-shrink-0 items-center justify-center p-0.5 focus-ring-visible active:scale-95 touch-hit-area"
          data-testid="task-marker"
          // Keep editor focus on click (see collapse-toggle note).
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            void onToggleTodo?.(blockId)
          }}
          // A list row opens its block on Enter or Space; this key is the toggle's.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
          aria-label={t('block.taskCycle', { state: todoState })}
          aria-labelledby={textId && `${id} ${textId}`}
        >
          <TaskCheckbox state={todoState} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {t('block.todoCycleTip', { state: todoState })}
      </TooltipContent>
    </Tooltip>
  )
}
