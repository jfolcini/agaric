/**
 * MonthlyDayCell — compact day cell for the monthly calendar grid.
 * Shows date number, a mark when the day has a page, colored count dots, and
 * handles click-to-navigate. A wide cell also has the day's first words and tasks.
 */

import { Repeat } from 'lucide-react'
import type React from 'react'
import { useId } from 'react'

import { TaskCheckbox, TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { QueryResultTarget } from '@/components/query/QueryResultTarget'
import { TruncatedText } from '@/components/ui/truncated-text'
import { setRowTaskState } from '@/hooks/block-value-write'
import { usePressedRow } from '@/hooks/pressed-rows'
import type { PlacedTask } from '@/hooks/task-dates'
import { DROP_DAY_CLASS } from '@/hooks/useDropDay'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useOpenDayOnClick } from '@/hooks/useOpenDayOnClick'
import { useTaskDragSource } from '@/hooks/useRescheduleDragSource'
import { getSourceColor } from '@/lib/date-property-colors'
import { type DayEntry, dateFormatter } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { clampText } from '@/lib/text-utils'
import { cn } from '@/lib/utils'

/** An open task as a cell writes it. */
export interface MonthTask {
  placed: PlacedTask
  text: string
  pageTitle: string
  late: boolean
}

/** What a wide cell writes out. */
export interface MonthDayDetail {
  /** The first block of the day's page; its text is '' when it has no words. */
  firstBlock: { id: string; text: string } | undefined
  /** The open tasks that stand under that day. */
  tasks: MonthTask[]
  /** The repeating tasks to come that day. */
  projected: { id: string; text: string }[]
  /** The day's count of each agenda source, without `tasks`. */
  otherCounts: Record<string, number>
}

const FULL_DATE = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' } as const

/** A name is heard to its end, so it has no more of a long line than a cell can show. */
const MAX_LABEL_CHARS = 120

interface MonthlyDayCellProps {
  entry: DayEntry
  isToday: boolean
  isCurrentMonth: boolean
  agendaCount: number
  agendaCountsBySource?: Record<string, number>
  backlinkCount: number
  /** Absent where a cell is too narrow for words: it then has only dots. */
  detail?: MonthDayDetail | undefined
  /** It has a page, and nothing is written on it. */
  isBlank?: boolean | undefined
  /** How many of its tasks have a line. */
  taskLines?: number
  /** Its notes and tasks are listed under the grid. */
  isChosen?: boolean | undefined
  onNavigateToDate: (dateStr: string) => void
  /**
   * Roving tabindex: MonthlyView drives a single tab stop across the
   * grid. When provided, this overrides the current month's default of 0, so
   * only the one roving cell is tabbable. Adjacent-month cells never take focus.
   */
  tabIndex?: number
  /** Notify the grid which cell took focus so it can track the roving origin. */
  onFocus?: (e: React.FocusEvent<HTMLDivElement>) => void
  /** Roving-focus target ref (React 19 ref-as-prop), set by MonthlyView. */
  ref?: React.Ref<HTMLDivElement>
}

/** One dot per agenda source and one for links, with their count. */
function CountDots({
  sources,
  hasLinks,
  count,
  className,
}: {
  sources: string[]
  hasLinks: boolean
  count: number
  className: string
}): React.ReactElement {
  return (
    <div className={cn('flex flex-wrap items-center gap-0.5', className)}>
      {/* The -foreground color tokens, for WCAG contrast against the cell
          background in both light and dark modes. */}
      {sources.map((source) => {
        const color = getSourceColor(source)
        // Derive a bg-* class from the high-contrast text-*-foreground
        // class (e.g. "text-date-due-foreground" → "bg-date-due-foreground").
        // The foreground tokens are designed for readable text on the pill
        // background, which gives us L~0.39-0.48 in light mode and L~0.80-0.84
        // in dark mode — both meet WCAG 3:1 contrast on cell bg.
        const textClass = color.light.split(' ').find((c) => c.startsWith('text-'))
        const bgClass = textClass
          ? textClass.replace(/^text-/, 'bg-')
          : (color.light.split(' ').find((c) => c.startsWith('bg-')) ?? 'bg-muted-foreground')
        return (
          <span
            key={source}
            className={cn('w-1.5 h-1.5 rounded-full', bgClass)}
            aria-hidden="true"
          />
        )
      })}
      {hasLinks && (
        // Full opacity muted-foreground so backlink dots are visible in both modes.
        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" aria-hidden="true" />
      )}
      {/* The count, right after its dots so it reads as theirs (#7040). */}
      <span className="ml-0.5 text-xs coarse:text-sm text-muted-foreground">{count}</span>
    </div>
  )
}

/**
 * A task: with a mouse its checkbox ticks and a right click opens the menu of a
 * task's row. A finger has no aim for either in a cell, so there the checkbox is
 * a picture of the state.
 */
function TaskLine({ placed, text, pageTitle, late }: MonthTask): React.ReactElement {
  const { setNodeRef, pickUp, isLifted } = useTaskDragSource(placed)
  const isTouch = useIsTouch()
  const textId = useId()
  const task = { ...placed.task, ...usePressedRow(placed.task.id) }
  const line = (
    <div
      ref={setNodeRef}
      data-lifted={isLifted || undefined}
      // On its parts: a dimmed day sets the opacity of the line itself.
      className="flex items-center gap-1 px-1 text-xs data-lifted:*:opacity-50"
      {...pickUp}
    >
      {isTouch || task.todo_state === null ? (
        <span className="shrink-0" aria-hidden="true">
          <TaskCheckbox state={task.todo_state} />
        </span>
      ) : (
        <TaskMarkerButton
          blockId={task.id}
          todoState={task.todo_state}
          textId={textId}
          // The grid is one tab stop, and its keys move between days.
          tabIndex={-1}
          onSetTodo={(_id, state) => setRowTaskState(task, state)}
        />
      )}
      <TruncatedText id={textId} className={cn(late && 'text-alert-error-foreground')}>
        {text}
      </TruncatedText>
    </div>
  )
  return isTouch ? (
    line
  ) : (
    <QueryResultTarget block={task} pageTitle={pageTitle}>
      {line}
    </QueryResultTarget>
  )
}

/**
 * A line for each of `tasks`, then for each
 * of `projected`, as many as a day has room for, and how many more there are.
 */
function TaskLines({
  tasks,
  projected,
  lines,
}: Pick<MonthDayDetail, 'tasks' | 'projected'> & { lines: number }): React.ReactElement {
  const more = tasks.length + projected.length - lines
  return (
    <>
      {tasks.slice(0, lines).map((task) => (
        <TaskLine key={task.placed.task.id} {...task} />
      ))}
      {projected.slice(0, Math.max(0, lines - tasks.length)).map(({ id, text }) => (
        <div
          key={id}
          data-testid="projected-entry"
          className="flex items-center gap-1 rounded-sm border border-dashed border-muted-foreground/30 px-[calc(0.25rem-1px)] text-xs text-muted-foreground"
        >
          <Repeat className="size-3 shrink-0" aria-hidden="true" />
          <TruncatedText>{text}</TruncatedText>
        </div>
      ))}
      {more > 0 && (
        <p className="px-1 text-xs text-muted-foreground">
          {t('journal.dayCellMoreTasks', { count: more })}
        </p>
      )}
    </>
  )
}

/**
 * The decorative mark and dots are aria-hidden, and an aria-label overrides any
 * inner text, so the cell's name says what the day has.
 */
function dayLabel(
  entry: DayEntry,
  hasNotes: boolean,
  words: string,
  agendaCount: number,
  backlinkCount: number,
): string {
  const parts = [dateFormatter(FULL_DATE).format(entry.date)]
  if (words) parts.push(clampText(words, MAX_LABEL_CHARS))
  else if (hasNotes) parts.push(t('journal.dayCellHasNotes'))
  if (agendaCount > 0) parts.push(t('journal.dayCellAgendaCount', { count: agendaCount }))
  if (backlinkCount > 0) parts.push(t('journal.dayCellBacklinkCount', { count: backlinkCount }))
  return parts.join(', ')
}

const NO_LINES: Omit<MonthDayDetail, 'otherCounts'> = {
  firstBlock: undefined,
  tasks: [],
  projected: [],
}

export function MonthlyDayCell({
  entry,
  isToday,
  isCurrentMonth,
  agendaCount,
  agendaCountsBySource,
  backlinkCount,
  detail,
  isBlank,
  taskLines = 2,
  isChosen,
  onNavigateToDate,
  tabIndex,
  onFocus,
  ref,
}: MonthlyDayCellProps): React.ReactElement {
  const dayNumber = entry.date.getDate()
  const { firstBlock, tasks, projected } = detail ?? NO_LINES
  const words =
    firstBlock && !tasks.slice(0, taskLines).some(({ placed }) => placed.task.id === firstBlock.id)
      ? firstBlock.text.trim()
      : ''

  const openDay = useOpenDayOnClick(entry, () => onNavigateToDate(entry.dateStr))
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ' ') && isCurrentMonth) {
      e.preventDefault()
      onNavigateToDate(entry.dateStr)
    }
  }

  // Roving tabindex: the grid passes an explicit `tabIndex` so exactly
  // one in-month cell is a tab stop. Adjacent-month cells take no focus, not
  // even from a press: the grid would take one for its tab stop and have none.
  const resolvedTabIndex = isCurrentMonth ? (tabIndex ?? 0) : undefined

  const dotCounts = detail?.otherCounts ?? agendaCountsBySource ?? {}
  const dotCount =
    backlinkCount +
    (detail ? Object.values(dotCounts).reduce((sum, count) => sum + count, 0) : agendaCount)
  const dots = dotCount > 0 && (
    <CountDots
      className={detail ? 'ml-auto' : 'mt-1'}
      sources={Object.keys(dotCounts)}
      hasLinks={backlinkCount > 0}
      count={dotCount}
    />
  )

  const hasNotes = entry.pageId !== null && !isBlank
  return (
    <div
      ref={ref}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA grid cell on a CSS-grid div; a real <td> requires <table>/<tr> ancestry that would break the calendar grid layout
      role="gridcell"
      aria-label={dayLabel(entry, hasNotes, words, agendaCount + projected.length, backlinkCount)}
      aria-selected={isChosen}
      tabIndex={resolvedTabIndex}
      data-date={entry.dateStr}
      data-drop-date={entry.dateStr}
      className={cn(
        'relative cursor-pointer bg-background p-1.5 min-h-[80px] coarse:min-h-16 transition-colors hover:bg-accent/30 focus-ring-visible',
        // A task lifted out of the cell keeps the press, and its shade read as a second target.
        'active:not-has-data-lifted:bg-accent/50',
        !isCurrentMonth &&
          '[&>*]:opacity-80 contrast-more:[&>*]:opacity-100 forced-colors:[&>*]:opacity-100',
        // The next cell would cover an outline outside this one.
        'ring-inset',
        DROP_DAY_CLASS,
        isChosen && 'bg-accent',
        // The tint alone would let the gridlines' colour through.
        'data-drop-over:bg-background',
      )}
      {...openDay}
      onClick={(e) => {
        const target = e.target as Element
        // A menu a task opened is in the cell for React alone.
        if (e.currentTarget.contains(target) && !target.closest('.task-marker')) openDay.onClick(e)
      }}
      onKeyDown={handleKeyDown}
      onFocus={onFocus}
    >
      {/* Date number, and at the end of its line the mark of a day with a page whose
          words are not shown */}
      <div className="flex items-center justify-between">
        <span
          className={cn(
            // The whole cell is the tap target, so the marker needs no 44 px size of
            // its own; at 44 px it overflowed a phone-width cell.
            'inline-flex items-center justify-center text-sm font-medium h-7 px-1 shrink-0',
            isToday &&
              // The border is what forced colours draw of the disc.
              'my-0.5 size-6 rounded-full border border-transparent bg-foreground px-0 text-background font-semibold',
          )}
        >
          {dayNumber}
        </span>
        {detail && dots}
        {hasNotes && !words && (
          <span
            data-testid="day-has-page"
            // Square and grey, apart from the round, coloured dots of the counts. On
            // a 360 px phone it keeps off today's disc by going into the cell's padding.
            className={cn(
              'size-1.5 shrink-0 max-sm:-mr-0.75 rounded-[1px] bg-foreground/60 forced-colors:bg-[CanvasText]',
              detail && 'ml-1',
            )}
            aria-hidden="true"
          />
        )}
      </div>

      {!detail && dots}
      {words && (
        <p
          className={cn(
            'px-1 text-xs wrap-anywhere',
            tasks.length + projected.length > 0 ? 'line-clamp-1' : 'line-clamp-3',
          )}
        >
          {words}
        </p>
      )}
      {detail && <TaskLines tasks={tasks} projected={projected} lines={taskLines} />}
    </div>
  )
}
