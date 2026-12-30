/**
 * WeekColumns — the week in seven columns, one a day: the first words of the
 * day's notes and its open tasks, own and from other pages; at the side what is
 * overdue from before the week and what has no date, to drag onto a day.
 * Nothing here edits text: opening the day does.
 */

import { format } from 'date-fns'
import { Plus } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MoveToToday } from '@/components/agenda/MoveToToday'
import { DayDone } from '@/components/journal/DayDone'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { IconButton } from '@/components/ui/icon-button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionHeading } from '@/components/ui/section-heading'
import { typeAheadOf } from '@/editor/type-ahead'
import type { PlacedTask } from '@/hooks/task-dates'
import { NO_DATE } from '@/hooks/useDropDay'
import { useFirstBlocks } from '@/hooks/useFirstBlocks'
import { useKeepListFocus } from '@/hooks/useListKeyboardNavigation'
import { useOpenDayOnClick } from '@/hooks/useOpenDayOnClick'
import type { ActiveProjectedAgendaEntry } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { getDateLocale } from '@/lib/date-locale'
import type { DayEntry } from '@/lib/date-utils'
import { firstLineText } from '@/lib/first-line-text'
import { hasFindText } from '@/lib/in-page-find/block-text'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'
import { useResolveStore } from '@/stores/resolve'

interface TaskListsProps {
  titles: Map<string, string>
  onNavigateToPage?: NavigateToPageFn | undefined
}

interface WeekColumnsProps extends TaskListsProps {
  entries: DayEntry[]
  today: string
  byDay: Map<string, PlacedTask[]>
  /** The repeating tasks to come, by day. */
  projected: Map<string, ActiveProjectedAgendaEntry[]>
  overdue: PlacedTask[]
  noDate: PlacedTask[]
  /** The space has a task, so *No date* stands there to take it. */
  anyTasks: boolean
  /** The tasks are read: none here means none exist. */
  tasksRead: boolean
  /** Adds an empty block to the day, creating its page if needed; false when it added none. */
  onAddBlock: (dateStr: string) => Promise<boolean>
}

/** The key on a day's head: to another head, or down into the day's list. */
function moveFromHead(e: React.KeyboardEvent<HTMLButtonElement>): void {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
  const heads = [
    ...(e.currentTarget
      .closest('[data-week-columns]')
      ?.querySelectorAll<HTMLElement>('[data-day-head]') ?? []),
  ]
  const at = heads.indexOf(e.currentTarget)
  const target = {
    ArrowLeft: heads[at - 1],
    ArrowRight: heads[at + 1],
    Home: heads[0],
    End: heads.at(-1),
    ArrowDown: e.currentTarget.closest('section')?.querySelector<HTMLElement>('li[tabindex="0"]'),
  }[e.key]
  if (!target) return
  e.preventDefault()
  target.focus()
}

function DayColumn({
  entry,
  isTabStop,
  onHeadFocus,
  today,
  words,
  tasks,
  projected,
  onAddBlock,
  ...lists
}: TaskListsProps & {
  entry: DayEntry
  /** The seven heads are one tab stop, the arrow keys between them. */
  isTabStop: boolean
  onHeadFocus: () => void
  today: string
  words: string
  tasks: PlacedTask[]
  projected: ActiveProjectedAgendaEntry[] | undefined
  onAddBlock: (dateStr: string) => Promise<boolean>
}): React.ReactElement {
  const { t } = useTranslation()
  const navigateToDate = useJournalStore((s) => s.navigateToDate)
  const { date, dateStr, displayDate, pageId } = entry
  const openDay = () => navigateToDate(date, 'daily')
  const openOnClick = useOpenDayOnClick(entry, openDay)
  const isToday = dateStr === today
  return (
    <RescheduleDropZone
      dateStr={dateStr}
      className={cn(
        'flex min-w-0 rounded-none ring-inset',
        // The rows' own see-through hover would be lost on the tint.
        isToday &&
          'bg-accent/30 [&_h2_button:hover]:bg-foreground/8 [&_li:hover]:bg-foreground/8 [&_li:active]:bg-foreground/12',
      )}
    >
      <section
        id={`journal-${dateStr}`}
        aria-label={displayDate}
        // A row the arrow keys scroll to stops below the day's head.
        className="flex min-w-0 flex-1 flex-col gap-2 px-3 py-2 [&_li]:scroll-mt-7 coarse:[&_li]:scroll-mt-(--touch-target)"
      >
        <h2
          className={cn(
            // Wider than its text, over the rows' tint, and short of the drop outline.
            'sticky top-[calc(var(--recents-h)-var(--pane-gutter))] z-10 -mx-2.5 bg-background px-1.5',
            // The column's tint, on the ground that hides what scrolls under it.
            isToday && 'bg-linear-to-r from-accent/30 to-accent/30',
          )}
        >
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-md px-1 text-sm hover:bg-accent/50 coarse:min-h-(--touch-target) focus-ring-visible"
            aria-label={displayDate}
            aria-current={isToday ? 'date' : undefined}
            data-day-head=""
            tabIndex={isTabStop ? 0 : -1}
            onFocus={onHeadFocus}
            onKeyDown={moveFromHead}
            {...openOnClick}
          >
            <span className="text-muted-foreground">
              {format(date, 'EEE', { locale: getDateLocale() })}
            </span>
            <span
              className={cn(
                'inline-flex size-7 shrink-0 items-center justify-center rounded-full font-medium',
                isToday &&
                  // The border is what forced colours draw of the disc.
                  'border border-transparent bg-foreground font-semibold text-background',
              )}
            >
              {date.getDate()}
            </span>
          </button>
        </h2>
        {words && (
          <button
            type="button"
            // The day's heading above is the tab stop that opens it.
            tabIndex={-1}
            className="-mx-1 line-clamp-3 rounded-md px-1 text-left text-block-sm text-muted-foreground wrap-anywhere hover:text-foreground coarse:min-h-(--touch-target) focus-ring-visible"
            {...openOnClick}
          >
            {words}
          </button>
        )}
        {(tasks.length > 0 || projected) && (
          <DayTaskList
            tasks={tasks}
            projected={projected}
            label={t('journal.dayTasks', { date: displayDate })}
            // On a day gone by the chip says that the task is late.
            headingDate={dateStr >= today ? dateStr : undefined}
            headingPageId={pageId}
            {...lists}
          />
        )}
        <div className="mt-auto space-y-2">
          {dateStr <= today && (
            <DayDone dateStr={dateStr} pageId={pageId} onNavigateToPage={lists.onNavigateToPage} />
          )}
          <IconButton
            variant="ghost"
            size="icon-sm"
            className="-ml-2 text-muted-foreground"
            ariaLabel={t('agenda.day.addBlock')}
            tooltip={t('agenda.day.addBlock')}
            onClick={() =>
              void typeAheadOf(() => onAddBlock(dateStr)).then((added) => {
                if (added) openDay()
              })
            }
          >
            <Plus />
          </IconButton>
        </div>
      </section>
    </RescheduleDropZone>
  )
}

function SideList({
  heading,
  className,
  action,
  tasks,
  ...lists
}: TaskListsProps & {
  heading: string
  className?: string
  action?: React.ReactNode
  tasks: PlacedTask[]
}): React.ReactElement {
  return (
    <section aria-label={heading}>
      <SectionHeading
        level={2}
        size="sub"
        count={tasks.length}
        action={action}
        className={cn('mb-1 text-muted-foreground', className)}
      >
        {heading}
      </SectionHeading>
      <DayTaskList tasks={tasks} label={heading} {...lists} />
    </section>
  )
}

export function WeekColumns({
  entries,
  today,
  byDay,
  projected,
  overdue,
  noDate,
  anyTasks,
  tasksRead,
  onAddBlock,
  ...lists
}: WeekColumnsProps): React.ReactElement {
  const { t } = useTranslation()
  const firstBlocks = useFirstBlocks(entries.flatMap((e) => e.pageId ?? []))
  const resolveTitle = useResolveStore((s) => s.resolveTitle)
  // `resolveTitle` reads a cache that changes under it.
  useResolveStore((s) => s.version)
  const weekRef = useRef<HTMLDivElement>(null)
  useKeepListFocus(weekRef)
  const [headInUse, setHeadInUse] = useState(today)
  const tabStop = (entries.find((e) => e.dateStr === headInUse) ?? entries[0])?.dateStr
  return (
    <div ref={weekRef} data-week-columns="" className="flex flex-1 gap-6">
      <div
        // A narrower indent than the notes' leaves a title more of its column.
        className="grid [--block-task-shift:1.625rem] min-w-0 flex-1 grid-cols-7 divide-x divide-border overflow-clip rounded-lg border border-border"
      >
        {entries.map((entry) => {
          const tasks = byDay.get(entry.dateStr) ?? []
          const first = entry.pageId ? firstBlocks[entry.pageId] : undefined
          const listed = tasks.some(({ task }) => task.id === first?.id)
          const words =
            first?.content && !listed && hasFindText(first.content)
              ? firstLineText(first.content, { title: resolveTitle, tagName: resolveTitle })
              : ''
          return (
            <DayColumn
              key={entry.dateStr}
              entry={entry}
              isTabStop={entry.dateStr === tabStop}
              onHeadFocus={() => setHeadInUse(entry.dateStr)}
              today={today}
              words={words}
              tasks={tasks}
              projected={projected.get(entry.dateStr)}
              onAddBlock={onAddBlock}
              {...lists}
            />
          )
        })}
      </div>
      {/* Not on the scroll area itself: it sets its own `position`. */}
      <div data-testid="week-side" className="sticky top-(--recents-h) w-60 shrink-0 self-start">
        <ScrollArea
          // The rows' tint and focus ring reach 12 px past their text (`DayTaskList`).
          className="-mx-3 max-h-[calc(var(--pane-height)-var(--recents-h)-2*var(--pane-gutter))]"
          viewportClassName="px-3 [&>div]:space-y-6"
        >
          {overdue.length > 0 && (
            <SideList
              heading={t('duePanel.tabOverdue')}
              className="text-alert-error-foreground"
              action={<MoveToToday className="-me-3" tasks={overdue.map(({ task }) => task)} />}
              tasks={overdue}
              {...lists}
            />
          )}
          {anyTasks && (
            <RescheduleDropZone dateStr={NO_DATE} className="-mx-3 px-3 ring-inset">
              <SideList heading={t('duePanel.tabNoDate')} tasks={noDate} {...lists} />
            </RescheduleDropZone>
          )}
          {/* The side stays in a week with neither, so the columns keep their width. */}
          {tasksRead && overdue.length + noDate.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('duePanel.emptyTab')}</p>
          )}
        </ScrollArea>
      </div>
    </div>
  )
}
