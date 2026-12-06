import { startOfWeek } from 'date-fns'
import type React from 'react'
import { type ButtonHTMLAttributes, useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarDay, Modifiers } from 'react-day-picker'
import { useTranslation } from 'react-i18next'

import { Calendar, type CalendarPicker } from '@/components/ui/calendar'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useCalendarPageDates } from '@/hooks/useCalendarPageDates'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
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

/** Custom DayButton that renders real DOM dot indicators below the date number. */
function CalendarDayButton({
  day: _day,
  modifiers,
  children,
  className,
  ...props
}: {
  day: CalendarDay
  modifiers: Modifiers
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const dots = DOT_MODIFIERS.filter((d) => modifiers[d.key])

  return (
    <button className={cn(className, 'relative')} {...props}>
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

export interface JournalCalendarDropdownProps {
  currentDate: Date
  onSelectDate: (day: Date) => void
  onSelectWeek: (dates: Date[]) => void
  onClose: () => void
}

export function JournalCalendarDropdown({
  currentDate,
  onSelectDate,
  onSelectWeek,
  onClose,
}: JournalCalendarDropdownProps): React.ReactElement {
  const { t } = useTranslation()
  const { weekStartsOn } = useWeekStart()
  const phoneLayout = usePhoneLayout()
  const { invalidationKey } = useBlockPropertyEvents()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const calRef = useRef<HTMLDivElement>(null)
  const [flipAbove, setFlipAbove] = useState(false)
  const [shiftLeft, setShiftLeft] = useState(0)
  const [agendaBySource, setAgendaBySource] = useState<Record<string, Record<string, number>>>({})
  const [agendaLoading, setAgendaLoading] = useState(true)
  // #3340 — the picker's month is CONTROLLED. It used to be uncontrolled
  // (`defaultMonth={currentDate}`) with react-day-picker's prev/next nav
  // rendered, so paging the chevrons moved the grid while every indicator
  // fetch stayed pinned to `currentDate`'s month: the paged-to month rendered
  // with no page/due/scheduled/property dots at all (bar the leading outside
  // days that happen to fall inside the fetched 42-day window), and nothing
  // re-armed `loading`/`aria-busy` to signal that data was missing.
  const [displayedMonth, setDisplayedMonth] = useState(currentDate)
  const [picker, setPicker] = useState<CalendarPicker | null>(null)

  // Journal-page highlights follow the DISPLAYED month too. This used to be
  // computed by each caller off `currentDate` and passed down as a
  // `highlightedDays` prop; the callers cannot see the paged-to month, so the
  // range now lives here, next to the state that drives it.
  const calendarRange = useMemo(() => getCalendarMonthRange(displayedMonth), [displayedMonth])
  const { highlightedDays, loading: pageDatesLoading } = useCalendarPageDates(calendarRange)
  const loading = agendaLoading || pageDatesLoading

  // Fetch agenda indicators for the month the user is actually viewing.
  // `displayedMonth` only changes when react-day-picker pages, so this does
  // not refetch for a selected-day change within the same month.
  useEffect(() => {
    let cancelled = false
    // oxlint-disable-next-line react/set-state-in-effect -- arms `aria-busy` for the agenda-count IPC this effect fires for the displayed month; loading tracks that request; see #4407
    setAgendaLoading(true)
    setAgendaBySource({})
    // #5415 — no active space: nothing to count, never dispatch.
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

  const { datesWithDue, datesWithScheduled, datesWithProperty } = useMemo(
    () => computeSourceModifiers(agendaBySource),
    [agendaBySource],
  )

  // Restore focus to the element that opened the dropdown (the trigger button)
  // when it unmounts via ANY dismiss path — Escape, backdrop click, or
  // date/week select (all unmount this component). Without this, focus
  // falls to <body> and keyboard/SR users are stranded after each date jump
  // (WCAG 2.4.3 Focus Order). Mirrors TemplatePicker; no focus trap is added,
  // preserving the intentional non-modal design (CR-A11Y, #151, #1101).
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    return () => {
      previouslyFocused?.focus?.()
    }
  }, [])

  // Escape key closes the calendar; the bottom sheet closes itself on Escape.
  useEffect(() => {
    if (phoneLayout) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose, phoneLayout])

  // Check if calendar overflows viewport and flip above / shift horizontally
  useEffect(() => {
    const el = calRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()

    // Use visualViewport for accurate height (handles virtual keyboard)
    const vh = window.visualViewport?.height ?? window.innerHeight

    if (rect.bottom > vh - 8) {
      setFlipAbove(true)
    }
    // Prevent horizontal overflow on narrow viewports
    if (rect.left < 8) {
      setShiftLeft(8 - rect.left)
    }
  }, [])

  const content = (
    <>
      <Calendar
        mode="single"
        selected={currentDate}
        onSelect={(day) => day && onSelectDate(day)}
        month={displayedMonth}
        onMonthChange={setDisplayedMonth}
        weekStartsOn={weekStartsOn}
        showWeekNumber
        showOutsideDays
        onWeekNumberClick={(_wn: number, dates: Date[]) => onSelectWeek(dates)}
        onPickerChange={setPicker}
        modifiers={{
          hasContent: highlightedDays,
          hasDue: datesWithDue,
          hasScheduled: datesWithScheduled,
          hasProperty: datesWithProperty,
        }}
        components={{ DayButton: CalendarDayButton }}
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
          'flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-xs text-muted-foreground',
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
    </>
  )

  // A phone is narrower than the anchored panel (#5925): it opens as a bottom
  // sheet instead, edge to edge so the 44 px day cells still fit.
  if (phoneLayout) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="bottom"
          className="px-2"
          aria-busy={loading}
          aria-describedby={undefined}
        >
          <SheetHeader className="px-2">
            <SheetTitle>{t('journal.datePickerLabel')}</SheetTitle>
          </SheetHeader>
          {content}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <>
      <div role="presentation" className="fixed inset-0 z-40" onClick={onClose} />
      <div
        ref={calRef}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- anchored non-modal dropdown; a native <dialog> brings the top-layer/modal show() semantics this intentionally avoids (see comment below)
        role="dialog"
        // Intentionally NOT aria-modal: this is a lightweight anchored dropdown.
        // It does not trap focus or auto-focus on open, so claiming modality
        // would mislead assistive tech (CR-A11Y, #151). The backdrop is only a
        // click-to-dismiss helper, not a true modal barrier.
        aria-busy={loading}
        aria-label={t('journal.datePickerLabel')}
        className={cn(
          'absolute right-0 z-50 rounded-md border bg-popover p-2 shadow-(--shadow-floating) animate-in fade-in-0 zoom-in-95',
          flipAbove
            ? 'bottom-full mb-1 origin-bottom-right slide-in-from-bottom-2'
            : 'top-full mt-1 origin-top-right slide-in-from-top-2',
        )}
        // `translate`, not `transform`: the entry keyframes own `transform`.
        style={shiftLeft > 0 ? { translate: `${shiftLeft}px 0` } : undefined}
      >
        {content}
      </div>
    </>
  )
}
