/**
 * WeeklyView — the week's notes and open tasks, any of which can be dragged to
 * another day. A wide pane has seven columns (`WeekColumns`); a narrower one a
 * list: each day's notes and, under them, the open tasks from other pages dated
 * that day; then what is overdue from before the week and what has no date.
 */

import type React from 'react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MoveToToday } from '@/components/agenda/MoveToToday'
import { type PlacedTask, weekTasks } from '@/components/agenda/task-buckets'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { DaySection } from '@/components/journal/DaySection'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { WeekColumns } from '@/components/journal/WeekColumns'
import { SectionCount } from '@/components/ui/section-count'
import { useBatchCounts } from '@/hooks/useBatchCounts'
import { useKeepListFocus } from '@/hooks/useListKeyboardNavigation'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { RescheduleDragSourceProvider } from '@/hooks/useRescheduleDragSource'
import { useToday } from '@/hooks/useToday'
import type { DayEntry } from '@/lib/date-utils'
import { getWeekDays } from '@/lib/date-utils'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'

interface WeeklyViewProps {
  /** The pane is wide enough for a column a day. */
  columns?: boolean | undefined
  makeDayEntry: (d: Date) => DayEntry
  onNavigateToPage?: ((pageId: string, title?: string) => void) | undefined
  onAddBlock: (dateStr: string) => Promise<boolean>
  onPageDeleted?: ((dateStr: string) => void) | undefined
}

/** A folded list after the seven days: a source to drag from, not a day to drop on. */
function FoldedTasks({
  heading,
  className,
  action,
  tasks,
  ...list
}: {
  heading: string
  className?: string
  action?: React.ReactNode
} & Pick<
  React.ComponentProps<typeof DayTaskList>,
  'tasks' | 'titles' | 'onNavigateToPage'
>): React.ReactElement | null {
  const [open, setOpen] = useState(false)
  if (tasks.length === 0) return null
  return (
    <section aria-label={heading}>
      <div className="flex items-center gap-2">
        <CollapsiblePanelHeader
          isCollapsed={!open}
          onToggle={() => setOpen((prev) => !prev)}
          className={cn('flex-1', className)}
        >
          <SectionCount label={heading} count={tasks.length} />
        </CollapsiblePanelHeader>
        {action}
      </div>
      {open && <DayTaskList tasks={tasks} label={heading} {...list} />}
    </section>
  )
}

export function WeeklyView({
  makeDayEntry,
  columns = false,
  onPageDeleted,
  ...handlers
}: WeeklyViewProps): React.ReactElement {
  const currentDate = useJournalStore((s) => s.currentDate)
  const today = useToday()
  const entries = useMemo(
    () => getWeekDays(currentDate).map(makeDayEntry),
    [currentDate, makeDayEntry],
  )
  const { tasks, titles, loading, failed } = useOpenTasks(true)
  const lists = useMemo(
    () => weekTasks(tasks, { days: entries.map((e) => e.dateStr), today }),
    [tasks, entries, today],
  )
  const shared = { entries, today, titles, ...lists, ...handlers }
  return columns ? (
    <WeekColumns {...shared} tasksRead={!loading && !failed} />
  ) : (
    <WeekList {...shared} onPageDeleted={onPageDeleted} />
  )
}

function WeekList({
  entries,
  today,
  titles,
  byDay,
  overdue,
  noDate,
  onNavigateToPage,
  onAddBlock,
  onPageDeleted,
}: Omit<React.ComponentProps<typeof WeekColumns>, 'tasksRead'> &
  Pick<WeeklyViewProps, 'onPageDeleted'>): React.ReactElement {
  const { t } = useTranslation()
  const { agendaCountsBySource, backlinkCounts } = useBatchCounts(entries)

  // A task written in one of the week's notes is there already.
  const notes = new Set(entries.map((e) => e.pageId))
  const elsewhere = ({ task }: PlacedTask) => !notes.has(task.page_id ?? '')
  const overdueElsewhere = overdue.filter(elsewhere)
  const weekRef = useRef<HTMLDivElement>(null)
  useKeepListFocus(weekRef)

  return (
    // Opts every day's `BlockTree` rows (via `SortableBlock`) into being native
    // HTML5 drag sources, as the task rows are — see `useRescheduleDragSource.tsx`
    // for why this rides a context instead of a prop.
    <RescheduleDragSourceProvider>
      <div ref={weekRef} className="space-y-6">
        {entries.map((entry) => {
          const { dateStr, displayDate, pageId } = entry
          const isToday = dateStr === today
          const dayTasks = (byDay.get(dateStr) ?? []).filter(
            ({ task }) => pageId == null || task.page_id !== pageId,
          )
          return (
            <RescheduleDropZone key={entry.dateStr} dateStr={entry.dateStr}>
              <DaySection
                entry={entry}
                headingLevel={isToday ? 'h2' : 'h3'}
                compact
                mode="weekly"
                agendaCountsBySource={agendaCountsBySource}
                backlinkCounts={backlinkCounts}
                onNavigateToPage={onNavigateToPage}
                onAddBlock={onAddBlock}
                onPageDeleted={onPageDeleted}
                lazyMount
                otherTasks={
                  dayTasks.length > 0 ? (
                    <DayTaskList
                      tasks={dayTasks}
                      titles={titles}
                      label={t('journal.dayTasks', { date: displayDate })}
                      // On a day gone by the chip says that the task is late.
                      headingDate={dateStr >= today ? dateStr : undefined}
                      onNavigateToPage={onNavigateToPage}
                    />
                  ) : undefined
                }
              />
            </RescheduleDropZone>
          )
        })}
        <FoldedTasks
          heading={t('duePanel.tabOverdue')}
          className="text-alert-error-foreground"
          action={
            <MoveToToday className="-me-3" tasks={overdueElsewhere.map(({ task }) => task)} />
          }
          tasks={overdueElsewhere}
          titles={titles}
          onNavigateToPage={onNavigateToPage}
        />
        <FoldedTasks
          heading={t('duePanel.tabNoDate')}
          tasks={noDate.filter(elsewhere)}
          titles={titles}
          onNavigateToPage={onNavigateToPage}
        />
      </div>
    </RescheduleDragSourceProvider>
  )
}
