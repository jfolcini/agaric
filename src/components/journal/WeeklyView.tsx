/**
 * WeeklyView — the week as a list: each day's notes and, under them, the open
 * tasks from other pages dated that day; then what is overdue from before the
 * week and what has no date. Any task can be dragged to another day.
 */

import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type PlacedTask, weekTasks } from '@/components/agenda/task-buckets'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { DaySection } from '@/components/journal/DaySection'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { SectionCount } from '@/components/ui/section-count'
import { useBatchCounts } from '@/hooks/useBatchCounts'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { RescheduleDragSourceProvider } from '@/hooks/useRescheduleDragSource'
import { useToday } from '@/hooks/useToday'
import type { DayEntry } from '@/lib/date-utils'
import { getWeekDays } from '@/lib/date-utils'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'

interface WeeklyViewProps {
  makeDayEntry: (d: Date) => DayEntry
  onNavigateToPage?: ((pageId: string, title?: string) => void) | undefined
  onAddBlock: (dateStr: string) => Promise<boolean>
  onPageDeleted?: ((dateStr: string) => void) | undefined
}

/** A folded list after the seven days: a source to drag from, not a day to drop on. */
function FoldedTasks({
  heading,
  className,
  tasks,
  ...list
}: {
  heading: string
  className?: string
} & Pick<
  React.ComponentProps<typeof DayTaskList>,
  'tasks' | 'titles' | 'onNavigateToPage'
>): React.ReactElement | null {
  const [open, setOpen] = useState(false)
  if (tasks.length === 0) return null
  return (
    <section aria-label={heading}>
      <CollapsiblePanelHeader
        isCollapsed={!open}
        onToggle={() => setOpen((prev) => !prev)}
        className={cn('-mx-3 w-[calc(100%+1.5rem)]', className)}
      >
        <SectionCount label={heading} count={tasks.length} />
      </CollapsiblePanelHeader>
      {open && <DayTaskList tasks={tasks} label={heading} {...list} />}
    </section>
  )
}

export function WeeklyView({
  makeDayEntry,
  onNavigateToPage,
  onAddBlock,
  onPageDeleted,
}: WeeklyViewProps): React.ReactElement {
  const currentDate = useJournalStore((s) => s.currentDate)
  const todayStr = useToday()
  const { t } = useTranslation()

  const entries = useMemo(
    () => getWeekDays(currentDate).map(makeDayEntry),
    [currentDate, makeDayEntry],
  )

  const { agendaCountsBySource, backlinkCounts } = useBatchCounts(entries)

  const { tasks, titles } = useOpenTasks(true)
  const { byDay, overdue, noDate } = useMemo(() => {
    const week = weekTasks(tasks, { days: entries.map((e) => e.dateStr), today: todayStr })
    // A task written in one of the week's notes is there already.
    const notes = new Set(entries.map((e) => e.pageId).filter((id) => id != null))
    const elsewhere = ({ task }: PlacedTask) => task.page_id == null || !notes.has(task.page_id)
    return {
      byDay: week.byDay,
      overdue: week.overdue.filter(elsewhere),
      noDate: week.noDate.filter(elsewhere),
    }
  }, [tasks, entries, todayStr])

  return (
    // Opts every day's `BlockTree` rows (via `SortableBlock`) into being native
    // HTML5 drag sources, as the task rows are — see `useRescheduleDragSource.tsx`
    // for why this rides a context instead of a prop.
    <RescheduleDragSourceProvider>
      <div className="space-y-6">
        {entries.map((entry) => {
          const { dateStr, displayDate, pageId } = entry
          const isToday = dateStr === todayStr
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
                      headingDate={dateStr >= todayStr ? dateStr : undefined}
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
          tasks={overdue}
          titles={titles}
          onNavigateToPage={onNavigateToPage}
        />
        <FoldedTasks
          heading={t('duePanel.tabNoDate')}
          tasks={noDate}
          titles={titles}
          onNavigateToPage={onNavigateToPage}
        />
      </div>
    </RescheduleDragSourceProvider>
  )
}
