import { parseISO, startOfWeek } from 'date-fns'
import type React from 'react'
import { type ButtonHTMLAttributes, useEffect, useMemo, useRef, useState } from 'react'
import { type CalendarDay, type Modifiers, useDayPicker } from 'react-day-picker'
import { useTranslation } from 'react-i18next'

import { countsOf, tasksByDay } from '@/components/agenda/task-buckets'
import { Calendar, type CalendarPicker } from '@/components/ui/calendar'
import { PopoverContent } from '@/components/ui/popover'
import { useBlankPages } from '@/hooks/useBlankPages'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useCalendarPageDates } from '@/hooks/useCalendarPageDates'
import { DROP_DAY_CLASS, useDropHold } from '@/hooks/useDropDay'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useToday } from '@/hooks/useToday'
import { useWeekStart } from '@/hooks/useWeekStart'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { formatDate, getCalendarMonthRange, getWeekOptions } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { requireActiveScope } from '@/lib/space-scope'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

/** Compute ~42 date strings (6 weeks) for the calendar view centred on the given month. */
function getCalendarDateRange(month: Date): string[] {
  const firstOfMonth = new Date(month.getFullYear(), month.getMonth(), 1)
  const start = startOfWeek(firstOfMonth, getWeekOptions())
  const dates: string[] = []
  for (let i = 0; i < 42; i++) {
    const d = new Date(start)
    d.setDate(d.getDate() + i)
    dates.push(formatDate(d))
  }
  return dates
}

/** Derive per-source Date arrays from the by-source agenda data. */
export function computeSourceModifiers(data: Record<string, Record<string, number>>): {
  datesWithDue: Date[]
  datesWithScheduled: Date[]
  datesWithProperty: Date[]
} {
  const datesWithDue: Date[] = []
  const datesWithScheduled: Date[] = []
  const datesWithProperty: Date[] = []
  if (!data || typeof data !== 'object') {
    return { datesWithDue, datesWithScheduled, datesWithProperty }
  }
  for (const [dateStr, sources] of Object.entries(data)) {
    if (!sources || typeof sources !== 'object') continue
    const parts = dateStr.split('-')
    if (parts.length !== 3) continue
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
    if ((sources['column:due_date'] ?? 0) > 0) datesWithDue.push(d)
    if ((sources['column:scheduled_date'] ?? 0) > 0) datesWithScheduled.push(d)
    const hasProp = Object.keys(sources).some(
      (k) => k.startsWith('property:') && (sources[k] ?? 0) > 0,
    )
    if (hasProp) datesWithProperty.push(d)
  }
  return { datesWithDue, datesWithScheduled, datesWithProperty }
}

/** Dot color classes in display order: page, due, scheduled, property. */
const DOT_MODIFIERS = [
  { key: 'hasContent', color: 'bg-primary' },
  { key: 'hasDue', color: 'bg-date-due-foreground' },
  { key: 'hasScheduled', color: 'bg-date-scheduled-foreground' },
  { key: 'hasProperty', color: 'bg-date-property-foreground' },
] as const

/**
 * Custom DayButton that renders real DOM dot indicators below the date number.
 * As the library's own does, it takes the focus when the arrow keys reach its day.
 */
function CalendarDayButton({
  day,
  modifiers,
  children,
  className,
  ...props
}: {
  day: CalendarDay
  modifiers: Modifiers
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const ref = useRef<HTMLButtonElement>(null)
  const focused = modifiers['focused']
  useEffect(() => {
    if (focused) ref.current?.focus()
  }, [focused])
  const dots = DOT_MODIFIERS.filter((d) => modifiers[d.key])

  return (
    <button
      ref={ref}
      className={cn(className, 'relative', DROP_DAY_CLASS)}
      data-drop-date={formatDate(day.date)}
      {...props}
    >
      {children}
      {dots.length > 0 && (
        <span
          className="absolute bottom-0.5 left-1/2 flex -translate-x-1/2 gap-0.5 pointer-events-none"
          data-testid="calendar-dots"
        >
          {dots.map((d) => (
            <span
              key={d.key}
              className={cn('h-[5px] w-[5px] rounded-full ring-1 ring-background', d.color)}
              aria-hidden
            />
          ))}
        </span>
      )}
    </button>
  )
}

/** An arrow, which a dragged task turns by staying on it. */
const monthButton = (to: 'previousMonth' | 'nextMonth') =>
  function MonthButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
    const { [to]: month, goToMonth } = useDayPicker()
    const ref = useDropHold(() => month && goToMonth(month))
    return <button ref={ref} {...props} />
  }
const CALENDAR_COMPONENTS = {
  DayButton: CalendarDayButton,
  PreviousMonthButton: monthButton('previousMonth'),
  NextMonthButton: monthButton('nextMonth'),
}

export interface JournalCalendarDropdownProps {
  currentDate: Date
  onSelectDate: (day: Date) => void
  onSelectWeek: (dates: Date[]) => void
}

/** The journal's date picker: the content of the `Popover` its opener (`JournalControls`) owns. */
export function JournalCalendarDropdown({
  currentDate,
  onSelectDate,
  onSelectWeek,
}: JournalCalendarDropdownProps): React.ReactElement {
  const { t } = useTranslation()
  const { weekStartsOn } = useWeekStart()
  const phoneLayout = usePhoneLayout()
  const { invalidationKey } = useBlockPropertyEvents()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [agendaBySource, setAgendaBySource] = useState<Record<string, Record<string, number>>>({})
  const [agendaLoading, setAgendaLoading] = useState(true)
  // The picker's month is CONTROLLED: with an uncontrolled
  // (`defaultMonth={currentDate}`) grid, paging the chevrons would move the
  // grid while every indicator fetch stayed pinned to `currentDate`'s month,
  // so the paged-to month would render with no page/due/scheduled/property
  // dots and nothing would re-arm `loading`/`aria-busy`.
  const [displayedMonth, setDisplayedMonth] = useState(currentDate)
  const [picker, setPicker] = useState<CalendarPicker | null>(null)

  // The marks of written days follow the DISPLAYED month too.
  const calendarRange = useMemo(() => getCalendarMonthRange(displayedMonth), [displayedMonth])
  const { pageMap, loading: pageDatesLoading } = useCalendarPageDates(calendarRange)
  const today = useToday()
  const { tasks: openTasks, titles, loading: tasksLoading } = useOpenTasks(true)
  const blank = useBlankPages(useMemo(() => [...pageMap.values()], [pageMap]))
  const writtenDays = useMemo(
    () => [...pageMap].flatMap(([day, id]) => (blank.has(id) ? [] : parseISO(day))),
    [pageMap, blank],
  )
  const loading = agendaLoading || pageDatesLoading || tasksLoading

  // Fetch agenda indicators for the month the user is actually viewing.
  // `displayedMonth` only changes when react-day-picker pages, so this does
  // not refetch for a selected-day change within the same month.
  useEffect(() => {
    let cancelled = false
    // oxlint-disable-next-line react/set-state-in-effect -- arms `aria-busy` for the agenda-count IPC this effect fires for the displayed month; loading tracks that request; see #4407
    setAgendaLoading(true)
    setAgendaBySource({})
    // No active space: nothing to count, never dispatch.
    if (currentSpaceId == null) {
      setAgendaLoading(false)
      return
    }
    const dates = getCalendarDateRange(displayedMonth)
    commands
      .countAgendaBatchBySource(dates, requireActiveScope(currentSpaceId))
      .then(unwrap)
      .then((data) => {
        if (!cancelled) {
          setAgendaBySource(data)
          setAgendaLoading(false)
        }
      })
      .catch((err: unknown) => {
        logger.warn(
          'JournalCalendarDropdown',
          'Failed to load agenda counts for calendar',
          undefined,
          err,
        )
        if (!cancelled) setAgendaLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [displayedMonth, invalidationKey, currentSpaceId])

  const { datesWithDue, datesWithScheduled, datesWithProperty } = useMemo(() => {
    const byDay = tasksByDay(openTasks, { today, titles })
    return computeSourceModifiers(
      Object.fromEntries(
        getCalendarDateRange(displayedMonth).map((day) => [
          day,
          countsOf(day, { agendaCounts: agendaBySource[day], openTasks, byDay }).all,
        ]),
      ),
    )
  }, [agendaBySource, openTasks, titles, today, displayedMonth])

  return (
    <PopoverContent
      align="end"
      className="w-auto p-2"
      aria-busy={loading}
      aria-label={t('journal.datePickerLabel')}
    >
      <Calendar
        mode="single"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opens on demand; the arrow keys start on the chosen day
        autoFocus
        // The chosen day opens too, rather than being deselected.
        required
        selected={currentDate}
        onSelect={onSelectDate}
        month={displayedMonth}
        onMonthChange={setDisplayedMonth}
        weekStartsOn={weekStartsOn}
        showWeekNumber
        showOutsideDays
        onWeekNumberClick={(_wn: number, dates: Date[]) => onSelectWeek(dates)}
        onPickerChange={setPicker}
        modifiers={{
          hasContent: writtenDays,
          hasDue: datesWithDue,
          hasScheduled: datesWithScheduled,
          hasProperty: datesWithProperty,
        }}
        components={CALENDAR_COMPONENTS}
        className={cn(
          'transition-opacity',
          phoneLayout && 'mx-auto w-fit p-0',
          loading && 'opacity-70',
        )}
      />
      {/* Color dot legend. The dots are on days, so it goes with them while a
          month or year picker shows; `invisible` keeps its line, so the sheet
          does not shrink under the finger. */}
      <ul
        aria-label={t('journal.legendLabel')}
        className={cn(
          'flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-xs coarse:pt-2 text-muted-foreground',
          picker !== null && 'invisible',
        )}
        data-testid="calendar-legend"
      >
        <li className="flex items-center gap-1">
          <span aria-hidden="true" className="h-3 w-3 rounded-full bg-primary" />
          {t('journal.legendPage')}
        </li>
        <li className="flex items-center gap-1">
          <span aria-hidden="true" className="h-3 w-3 rounded-full bg-date-due-foreground" />
          {t('journal.legendDue')}
        </li>
        <li className="flex items-center gap-1">
          <span aria-hidden="true" className="h-3 w-3 rounded-full bg-date-scheduled-foreground" />
          {t('journal.legendScheduled')}
        </li>
        <li className="flex items-center gap-1">
          <span aria-hidden="true" className="h-3 w-3 rounded-full bg-date-property-foreground" />
          {t('journal.legendProperty')}
        </li>
      </ul>
    </PopoverContent>
  )
}
