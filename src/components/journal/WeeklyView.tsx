/**
 * WeeklyView — the week's notes and open tasks, any of which can be dragged to
 * another day. A wide pane has seven columns (`WeekColumns`); a narrower one a
 * list: each day's notes and, under them, the open tasks from other pages under
 * that day; then what is overdue from before the week and what has no date.
 */

import type React from 'react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MoveToToday } from '@/components/agenda/MoveToToday'
import { projectedByDay, weekTasks } from '@/components/agenda/task-buckets'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { DaySection } from '@/components/journal/DaySection'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { WeekColumns } from '@/components/journal/WeekColumns'
import { SectionCount } from '@/components/ui/section-count'
import type { PlacedTask } from '@/hooks/task-dates'
import { useBatchCounts } from '@/hooks/useBatchCounts'
import { NO_DATE } from '@/hooks/useDropDay'
import { useJournalDateFormat } from '@/hooks/useJournalDateFormat'
import { useKeepListFocus } from '@/hooks/useListKeyboardNavigation'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { useRepeatsToCome } from '@/hooks/useRepeatsToCome'
import { useToday } from '@/hooks/useToday'
import type { DayEntry } from '@/lib/date-utils'
import { formatDayWithoutYear, getWeekDays } from '@/lib/date-utils'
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

/** A folded list after the seven days. */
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
>): React.ReactElement {
  const [open, setOpen] = useState(false)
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
  const days = useMemo(() => entries.map((e) => e.dateStr), [entries])
  const anyTasks = tasks.length > 0
  const repeats = useRepeatsToCome(days, anyTasks)
  const lists = useMemo(
    () => ({
      ...weekTasks(tasks, { weekStart: days[0] ?? today, today, titles }),
      projected: projectedByDay(repeats, tasks, { today, titles }),
    }),
    [tasks, repeats, days, today, titles],
  )
  const shared = { entries, today, titles, anyTasks, ...lists, ...handlers }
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
  projected,
  overdue,
  noDate,
  anyTasks,
  onNavigateToPage,
  onAddBlock,
  onPageDeleted,
}: Omit<React.ComponentProps<typeof WeekColumns>, 'tasksRead'> &
  Pick<WeeklyViewProps, 'onPageDeleted'>): React.ReactElement {
  const { t } = useTranslation()
  const { agendaCountsBySource, backlinkCounts } = useBatchCounts(entries)
  // The view's title names the week's year; a format the person picked is kept whole.
  const { journalDateFormat } = useJournalDateFormat()
  const days = useMemo(() => {
    const oneYear = new Set(entries.map((e) => e.date.getFullYear())).size === 1
    if (journalDateFormat !== 'locale' || !oneYear) return entries
    return entries.map((e) => ({ ...e, displayDate: formatDayWithoutYear(e.date) }))
  }, [entries, journalDateFormat])

  // A task written in one of the week's notes is there already.
  const notes = new Set(entries.map((e) => e.pageId))
  const elsewhere = ({ task }: PlacedTask) => !notes.has(task.page_id ?? '')
  const lateElsewhere = overdue.filter(elsewhere)
  const weekRef = useRef<HTMLDivElement>(null)
  useKeepListFocus(weekRef)

  return (
    <div ref={weekRef} className="space-y-6">
      {days.map((entry) => {
        const { dateStr, displayDate, pageId } = entry
        const isToday = dateStr === today
        const dayTasks = (byDay.get(dateStr) ?? []).filter(
          ({ task }) => pageId == null || task.page_id !== pageId,
        )
        const toCome = projected.get(dateStr) ?? []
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
                dayTasks.length + toCome.length > 0 ? (
                  <DayTaskList
                    tasks={dayTasks}
                    projected={toCome}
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
      <div data-slot="below-notes" className="space-y-6 empty:hidden">
        {lateElsewhere.length > 0 && (
          <FoldedTasks
            heading={t('duePanel.tabOverdue')}
            className="text-alert-error-foreground"
            action={<MoveToToday className="-me-3" tasks={lateElsewhere.map(({ task }) => task)} />}
            tasks={lateElsewhere}
            titles={titles}
            onNavigateToPage={onNavigateToPage}
          />
        )}
        {anyTasks && (
          <RescheduleDropZone dateStr={NO_DATE}>
            <FoldedTasks
              heading={t('duePanel.tabNoDate')}
              tasks={noDate.filter(elsewhere)}
              titles={titles}
              onNavigateToPage={onNavigateToPage}
            />
          </RescheduleDropZone>
        )}
      </div>
    </div>
  )
}
