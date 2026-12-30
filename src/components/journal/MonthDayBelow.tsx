/** What the chosen day has, under a phone's Month: its first words and its open tasks. */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { DayTaskList } from '@/components/journal/DayTaskList'
import type { MonthDayDetail } from '@/components/journal/MonthlyDayCell'
import type { PlacedTask } from '@/hooks/task-dates'
import { useToday } from '@/hooks/useToday'
import type { ActiveProjectedAgendaEntry } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import type { DayEntry } from '@/lib/date-utils'

export function MonthDayBelow({
  entry: { dateStr, displayDate, pageId },
  firstBlock,
  tasks,
  projected,
  titles,
  onOpen,
  onNavigateToPage,
}: {
  entry: DayEntry
  firstBlock: MonthDayDetail['firstBlock']
  tasks: PlacedTask[]
  projected: ActiveProjectedAgendaEntry[] | undefined
  titles: Map<string, string>
  onOpen: () => void
  onNavigateToPage?: NavigateToPageFn | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const today = useToday()
  // A first line that is one of the tasks is written once, among them.
  const words =
    firstBlock && !tasks.some(({ task }) => task.id === firstBlock.id) ? firstBlock.text.trim() : ''
  const anyTasks = tasks.length > 0 || projected !== undefined
  return (
    <section aria-label={displayDate} className="space-y-1">
      <h2 className="font-title text-base font-semibold">
        <button
          type="button"
          className="flex min-h-(--touch-target) w-full items-center rounded-md text-left active:bg-accent/50 focus-ring-visible"
          onClick={onOpen}
        >
          {displayDate}
        </button>
      </h2>
      {words && (
        <button
          type="button"
          // The heading above is the tab stop that opens it.
          tabIndex={-1}
          className="line-clamp-3 min-h-(--touch-target) w-full rounded-md text-left text-sm text-muted-foreground wrap-anywhere"
          onClick={onOpen}
        >
          {words}
        </button>
      )}
      {anyTasks && (
        <DayTaskList
          tasks={tasks}
          projected={projected}
          titles={titles}
          label={t('journal.dayTasks', { date: displayDate })}
          headingDate={dateStr >= today ? dateStr : undefined}
          headingPageId={pageId}
          onNavigateToPage={onNavigateToPage}
        />
      )}
      {!words && !anyTasks && (
        <p className="text-sm text-muted-foreground">{t('duePanel.emptySide')}</p>
      )}
    </section>
  )
}
