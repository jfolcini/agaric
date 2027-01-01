/**
 * TaskRowMarks — what a row says of its task after the text, in a block's own
 * order: priority, due, scheduled, each only when it is set. The page's name,
 * where a list shows one, comes after them.
 *
 * With a `task` each is a control that changes it: the badge steps the priority,
 * a date opens its editor. Without one they are pictures, for a row that is an
 * option of a search field or one button as a whole.
 */

import type React from 'react'
import { memo, Suspense, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DateChip, dateChipName, type DateKind } from '@/components/common/DateChip'
import { PriorityBadge, priorityLabel } from '@/components/editor/PriorityBadge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { type RowTask, setRowTaskPriority } from '@/hooks/block-value-write'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import { useToday } from '@/hooks/useToday'
import type { BlockRow } from '@/lib/bindings'
import { lazyPart } from '@/lib/lazy-with-preload'
import { nextPriorityLevel } from '@/lib/priority-levels'
import { isClosedTaskState } from '@/lib/task-states'
import { cn } from '@/lib/utils'

// Lazy: react-day-picker loads when a date first opens, not with every task list.
const DateChipEditor = lazyPart(() =>
  import('@/components/properties/DateChipEditor').then((m) => ({ default: m.DateChipEditor })),
)

interface RowDateChipProps {
  kind: DateKind
  task: RowTask
  date: string
  closed: boolean
  onDateChanged: (() => void) | undefined
  tabIndex: number | undefined
}

function RowDateChipInner({
  kind,
  task,
  date,
  closed,
  onDateChanged,
  tabIndex,
}: RowDateChipProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const editorRef = useRef<HTMLDivElement>(null)
  const rowOfRemovedChip = useRef<HTMLElement>(null)
  // *Clear* removes the chip while its editor, still fading out, has the focus: the row takes it.
  const focusRowOnRemoval = useCallback(
    (chip: HTMLButtonElement) => () => {
      const active = document.activeElement
      const row = chip.closest<HTMLElement>('li[tabindex]')
      rowOfRemovedChip.current = row
      if (active === chip || editorRef.current?.contains(active)) row?.focus()
    },
    [],
  )

  const chipButton = (
    <DateChip
      ref={focusRowOnRemoval}
      kind={kind}
      date={date}
      closed={closed}
      className={cn('two-line:touch-hit-below', kind === 'due' && 'agenda-results-due')}
      tabIndex={tabIndex}
      // The row opens its block on Enter or Space; the arrow keys are the list's from here too.
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
      }}
      // A focus handed back, by its editor or a toast that has gone, comes from no
      // element: it would open the chip's tooltip, over the title.
      onFocus={(e) => {
        if (e.relatedTarget === null) e.preventDefault()
      }}
    />
  )

  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={t('dateChip.editDate')}>
      <PopoverTrigger asChild>{chipButton}</PopoverTrigger>
      <Suspense fallback={null}>
        <PopoverContent
          ref={editorRef}
          align="start"
          className="w-auto"
          aria-label={t('dateChip.editDate')}
          data-testid={`${kind}-date-popover`}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={stopRowKeys}
          // Runs a task after the editor has gone, when the chip may have gone too.
          onCloseAutoFocus={() => {
            if (document.activeElement === document.body) rowOfRemovedChip.current?.focus()
          }}
        >
          <DateChipEditor
            task={task}
            dateType={kind}
            currentDate={date}
            onSuccess={() => {
              setOpen(false)
              onDateChanged?.()
            }}
          />
        </PopoverContent>
      </Suspense>
    </Popover>
  )
}

const RowDateChip = memo(RowDateChipInner)
RowDateChip.displayName = 'RowDateChip'

interface TaskRowMarksProps {
  /** The task the marks change; `null` draws them as pictures. */
  task: RowTask | null
  /** A finished or cancelled task's dates are not late. */
  taskState: string | null | undefined
  priority: string | null | undefined
  dueDate: string | null | undefined
  scheduledDate: string | null | undefined
  onDateChanged?: (() => void) | undefined
  /** For a list with one row in the Tab order, whose other marks leave it too. */
  tabIndex?: number | undefined
}

function TaskRowMarksInner({
  task,
  taskState,
  priority,
  dueDate,
  scheduledDate,
  onDateChanged,
  tabIndex,
}: TaskRowMarksProps): React.ReactElement {
  const closed = isClosedTaskState(taskState)
  const dateChip = (kind: DateKind, date: string) =>
    task ? (
      <RowDateChip
        kind={kind}
        task={task}
        date={date}
        closed={closed}
        onDateChanged={onDateChanged}
        tabIndex={tabIndex}
      />
    ) : (
      <DateChip kind={kind} date={date} closed={closed} />
    )
  return (
    <>
      {priority && (
        <PriorityBadge
          priority={priority}
          onCycle={
            task ? () => void setRowTaskPriority(task, nextPriorityLevel(priority)) : undefined
          }
          className="two-line:touch-hit-below"
          tabIndex={tabIndex}
        />
      )}
      {dueDate && dateChip('due', dueDate)}
      {scheduledDate && dateChip('scheduled', scheduledDate)}
    </>
  )
}

/** Memoised on its primitive props: a list re-renders on every step of its cursor. */
export const TaskRowMarks = memo(TaskRowMarksInner)
TaskRowMarks.displayName = 'TaskRowMarks'

type TaskMarks = Pick<BlockRow, 'priority' | 'due_date' | 'scheduled_date'>

export const hasTaskMarks = (block: TaskMarks): boolean =>
  Boolean(block.priority || block.due_date || block.scheduled_date)

/** The words of a block's marks, for a row or a card named by an `aria-label`. */
export function useTaskMarkNames(): (
  block: TaskMarks & Pick<BlockRow, 'todo_state'>,
) => (string | null)[] {
  const { t } = useTranslation()
  const today = useToday()
  return ({ todo_state, priority, due_date, scheduled_date }) => {
    const name = (kind: DateKind, date: string | null) =>
      date && dateChipName(kind, date, today, isClosedTaskState(todo_state), t)
    return [
      priority && priorityLabel(priority),
      name('due', due_date),
      name('scheduled', scheduled_date),
    ]
  }
}
