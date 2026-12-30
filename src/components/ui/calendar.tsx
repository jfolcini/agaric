/**
 * Calendar — a shadcn-style wrapper around react-day-picker v10.
 *
 * Provides Tailwind styling consistent with the app's design system.
 * Supports week numbers (clickable) and Monday-start weeks. The caption's
 * month and year are buttons that swap the day grid for a month grid or a
 * year list, and a horizontal swipe over the day grid pages the month.
 */

import { format } from 'date-fns'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type * as React from 'react'
import { createContext, use, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type CalendarMonth,
  type CustomComponents,
  DayPicker,
  type DayPickerProps,
  Nav,
  useDayPicker,
} from 'react-day-picker'
import { useTranslation } from 'react-i18next'

import { Button, buttonVariants } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { getDateLocale } from '@/lib/date-locale'
import { i18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export type CalendarProps = DayPickerProps & {
  /** Called when a week number is clicked with the week number and the dates in that week. */
  onWeekNumberClick?: (weekNumber: number, dates: Date[]) => void
  /** Called when a month or year picker replaces the day grid, and with null when it goes. */
  onPickerChange?: (picker: CalendarPicker | null) => void
  ref?: React.Ref<HTMLDivElement>
}

/** The picker the caption's month or year button shows in place of the day grid. */
export type CalendarPicker = 'months' | 'years'

/** The year list runs this many years either side of the current year. */
export const YEAR_PICKER_SPAN = 50

/** A horizontal swipe shorter than this does not page the month (px). */
export const SWIPE_MIN_DISTANCE = 50

// Hoisted to module scope: `buttonVariants` arguments are literal, so the
// resulting class strings never change between renders. Computing once at
// module load avoids redundant work on every render of <Calendar>.
const NAV_BUTTON_CLASS = cn(
  buttonVariants({ variant: 'outline' }),
  'pointer-events-auto size-7 bg-transparent p-0 opacity-50 hover:opacity-100 coarse:size-10',
)
const DAY_BUTTON_CLASS = cn(
  buttonVariants({ variant: 'ghost' }),
  'size-8 p-0 font-normal tabular-nums aria-selected:opacity-100 coarse:size-(--touch-target)',
)

// Hoisted to module scope: the entire `classNames` skeleton is composed of
// literal strings (no closure / prop / state dependencies), so it can be
// shared across every render. The render body spreads caller-supplied
// `classNames` on top of this base.
const BASE_CLASS_NAMES = {
  root: 'rdp',
  months: 'flex flex-col sm:flex-row gap-2 relative',
  month: 'flex flex-col gap-4',
  month_caption:
    'flex items-center justify-center gap-0.5 coarse:gap-2 pt-1 text-sm font-medium h-10',
  // The nav strip lies over the caption; only its chevrons take the pointer.
  nav: 'pointer-events-none absolute top-0 inset-x-0 flex items-center justify-between h-10 pt-1 px-1',
  button_previous: NAV_BUTTON_CLASS,
  button_next: NAV_BUTTON_CLASS,
  // `touch-pan-y`: the page keeps vertical scrolling, a horizontal drag is the
  // month swipe's.
  month_grid: 'w-full border-collapse space-y-1 touch-pan-y',
  weekdays: 'flex',
  weekday: 'text-muted-foreground rounded-md w-8 font-normal text-xs coarse:w-(--touch-target)',
  week: 'flex w-full mt-2',
  // In react-day-picker v10 the `Day` component renders the `<td>` cell and
  // sets `aria-selected` on that SAME `<td>`, NOT on the inner DayButton. A
  // descendant `:has([aria-selected])` therefore never matches (the attribute
  // lives on `&`, not a child). Key the accent off the cell's OWN attribute
  // `&[aria-selected]`, as the `today` gate does.
  day: cn(
    'relative p-0 text-center text-sm focus-within:relative focus-within:z-20 [&[aria-selected]]:bg-accent [&[aria-selected].outside]:bg-accent/50 first:[&[aria-selected]]:rounded-l-md last:[&[aria-selected]]:rounded-r-md',
    'h-8 w-8 coarse:h-(--touch-target) coarse:w-(--touch-target)',
  ),
  day_button: DAY_BUTTON_CLASS,
  range_end: 'day-range-end',
  // react-day-picker v10 puts the `selected` class on the `<td>`, where the
  // day's `[&[aria-selected]]:bg-accent` out-ranks a bare `bg-primary` and
  // left cream text on a pale accent cell. The primary fill goes on the inner
  // button instead (upstream shadcn's split): accent cell, primary button.
  selected:
    'rounded-md [&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:hover:bg-primary [&>button]:hover:text-primary-foreground [&>button]:focus:bg-primary [&>button]:focus:text-primary-foreground',
  // When a day is BOTH today and selected, react-day-picker applies the `today`
  // and `selected` class sets to the SAME day cell. `today`'s accent fill and
  // `selected`'s primary fill are equal-specificity, so the winner would
  // depend on Tailwind's generated source order (non-deterministic).
  // Make the outcome explicit: the accent fill applies ONLY when the cell is not
  // selected, so a selected-today cell always keeps the primary fill, and the
  // always-on ring carries the "today" cue without competing for the
  // background. In react-day-picker v10 the `Day` component renders the `<td>`
  // cell and puts `aria-selected` on that SAME `<td>` (verified against
  // node_modules: components/Day.js renders a bare `<td>`, and DayPicker.js sets
  // `aria-selected` on it — NOT on the inner button). So the gate must key off
  // the cell's OWN attribute with `[&:not([aria-selected])]:`; a descendant
  // `:has([aria-selected])` check would never match (the attribute is on `&`,
  // not a child) and would fail to gate the accent on a selected-today cell.
  today:
    'rounded-md ring-1 ring-foreground [&:not([aria-selected])]:bg-accent [&:not([aria-selected])]:text-accent-foreground',
  outside: 'outside text-muted-foreground aria-selected:text-muted-foreground opacity-70',
  disabled: 'text-muted-foreground opacity-50',
  range_middle: 'aria-selected:bg-accent aria-selected:text-accent-foreground',
  hidden: 'invisible',
  week_number:
    'flex h-8 w-8 items-center justify-center text-xs text-muted-foreground coarse:h-(--touch-target)',
  week_number_header: 'text-xs text-muted-foreground w-8',
} as const

// Hoisted to module scope: react-day-picker works its month out again when the
// identity changes. Each name is read from the catalog as it is asked for.
const LABELS: NonNullable<DayPickerProps['labels']> = {
  labelDayButton: (date, { today, selected }) => {
    const day = format(date, 'PPPP', { locale: getDateLocale() })
    const named = today ? i18n.t('calendar.dayToday', { day }) : day
    return selected ? i18n.t('calendar.daySelected', { day: named }) : named
  },
  labelPrevious: () => i18n.t('calendar.previousMonth'),
  labelNext: () => i18n.t('calendar.nextMonth'),
  labelWeekNumber: (weekNum) => i18n.t('calendar.week', { weekNum }),
}

// Hoisted to module scope (no closure deps) so its identity is stable across
// every <Calendar> render — react-day-picker's `components` map otherwise sees
// a brand-new component each render and remounts the chevrons.
const CalendarChevron = ({
  orientation,
  ...chevronProps
}: {
  orientation?: 'left' | 'right' | 'up' | 'down'
} & React.HTMLAttributes<SVGElement>) => {
  const Icon = orientation === 'left' ? ChevronLeft : ChevronRight
  return <Icon className="size-4" {...chevronProps} />
}

// Custom WeekNumber component to make week numbers clickable.
//
// react-day-picker v10 removed the `onWeekNumberClick` prop; the sanctioned
// replacement is to supply a custom `WeekNumber` component (`week: CalendarWeek`
// + th attrs).
//
// IMPORTANT: the default WeekNumber renders a <th>, and the parent Week renders
// a <tr>. If we returned a bare <button> here, the DOM would become
// <tr><button>...</button></tr> — which triggers React 19's "In HTML, <button>
// cannot be a child of <tr>" hydration warning. Wrap the interactive element in
// a <th> so the <tr><th>... nesting stays valid and forward the week-number
// cell's ARIA / styling attributes onto the <th> (not the <button>).
//
// Defined at module scope (factory closed over the click handler) so the
// component identity is stable across renders once memoized by the caller.
const makeWeekNumber = (
  onWeekNumberClick: (weekNumber: number, dates: Date[]) => void,
): CustomComponents['WeekNumber'] => {
  const WeekNumber: CustomComponents['WeekNumber'] = ({ week, children, ...thProps }) => {
    const dates = week.days.map((d) => d.date)
    const weekNum = week.weekNumber
    return (
      <th {...thProps}>
        <button
          type="button"
          className="text-xs text-muted-foreground w-8 text-center cursor-pointer hover:text-foreground hover:bg-accent rounded-md transition-colors focus-ring-visible"
          onClick={() => onWeekNumberClick(weekNum, dates)}
          aria-label={i18n.t('journal.goToWeek', { weekNum })}
        >
          {children}
        </button>
      </th>
    )
  }
  return WeekNumber
}

interface CalendarViewState {
  /** The picker shown in place of the day grid, or null for the day grid. */
  picker: CalendarPicker | null
  togglePicker: (view: CalendarPicker) => void
  /** Back to the day grid, focus on the caption button that opened the picker. */
  closePicker: () => void
  toggleRefs: Record<CalendarPicker, React.RefObject<HTMLButtonElement | null>>
}

// The custom components below are module-scope so react-day-picker never
// remounts them; the picker state reaches them through this context. Only
// <Calendar> renders them, inside its provider, so the default is never read.
const CalendarViewContext = createContext({} as CalendarViewState)

/** The first day of the displayed month: DayPicker always shows one. */
function useDisplayedMonth(): Date {
  return (useDayPicker().months[0] as CalendarMonth).date
}

const CAPTION_BUTTON_CLASS =
  'cursor-pointer rounded-md px-1.5 py-1 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground focus-ring-visible touch-hit-area'

// The month and the year each open their picker. The default caption label
// stays, visually hidden, as the live region that announces paging.
const CalendarMonthCaption: CustomComponents['MonthCaption'] = ({
  calendarMonth,
  displayIndex: _displayIndex,
  children,
  ...divProps
}) => {
  const { t } = useTranslation()
  const { formatters } = useDayPicker()
  const { picker, togglePicker, toggleRefs } = use(CalendarViewContext)
  const month = format(calendarMonth.date, 'LLLL', { locale: getDateLocale() })
  const year = formatters.formatYearDropdown(calendarMonth.date)
  return (
    <div {...divProps}>
      <span className="sr-only">{children}</span>
      <button
        type="button"
        ref={toggleRefs.months}
        className={CAPTION_BUTTON_CLASS}
        aria-expanded={picker === 'months'}
        aria-label={`${month} · ${t('journal.chooseMonth')}`}
        onClick={() => togglePicker('months')}
      >
        {month}
      </button>
      <button
        type="button"
        ref={toggleRefs.years}
        className={CAPTION_BUTTON_CLASS}
        aria-expanded={picker === 'years'}
        aria-label={`${year} · ${t('journal.chooseYear')}`}
        onClick={() => togglePicker('years')}
      >
        {year}
      </button>
    </div>
  )
}

// The chevrons page the day grid, so they leave with it.
const CalendarNav: CustomComponents['Nav'] = (props) => {
  const { picker } = use(CalendarViewContext)
  return <Nav {...props} hidden={picker !== null} />
}

/** Touch handlers that page the month on a horizontal swipe. */
function useMonthSwipe() {
  const { previousMonth, nextMonth, goToMonth } = useDayPicker()
  const start = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const touch = e.touches[0]
      // A second finger is a pinch, not a swipe.
      start.current =
        e.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const from = start.current
      const touch = e.changedTouches[0]
      start.current = null
      if (from === null || !touch) return
      const dx = touch.clientX - from.x
      const dy = touch.clientY - from.y
      if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < 2 * Math.abs(dy)) return
      const target = dx < 0 ? nextMonth : previousMonth
      if (target) goToMonth(target)
    },
  }
}

const PICKER_BUTTON_CLASS = 'w-full tabular-nums'

const MONTH_COLUMNS = 3
const YEAR_COLUMNS = 4

/** Moves the focus in a picker of `columns` columns with the arrow keys, Home and End. */
function movePick(e: React.KeyboardEvent<HTMLButtonElement>, columns: number): void {
  const picks = [...(e.currentTarget.closest('fieldset')?.querySelectorAll('button') ?? [])]
  const at = picks.indexOf(e.currentTarget)
  const to = {
    ArrowLeft: at - 1,
    ArrowRight: at + 1,
    ArrowUp: at - columns,
    ArrowDown: at + columns,
    Home: 0,
    End: picks.length - 1,
  }[e.key]
  if (to === undefined) return
  e.preventDefault()
  picks[to]?.focus()
}

function MonthPicker() {
  const { t } = useTranslation()
  const { goToMonth } = useDayPicker()
  const { closePicker } = use(CalendarViewContext)
  const displayed = useDisplayedMonth()
  const currentRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => currentRef.current?.focus(), [])
  return (
    <fieldset aria-label={t('journal.chooseMonth')} className="h-full min-w-0">
      <div className="grid h-full grid-cols-3 content-evenly gap-2">
        {Array.from({ length: 12 }, (_, index) => {
          const month = new Date(displayed.getFullYear(), index, 1)
          const current = index === displayed.getMonth()
          return (
            <Button
              key={index}
              ref={current ? currentRef : undefined}
              // One tab stop: the arrow keys go between the months.
              tabIndex={current ? 0 : -1}
              variant={current ? 'default' : 'ghost'}
              size="sm"
              className={PICKER_BUTTON_CLASS}
              aria-current={current || undefined}
              onKeyDown={(e) => movePick(e, MONTH_COLUMNS)}
              onClick={() => {
                goToMonth(month)
                closePicker()
              }}
            >
              {format(month, 'LLL', { locale: getDateLocale() })}
            </Button>
          )
        })}
      </div>
    </fieldset>
  )
}

function YearPicker() {
  const { t } = useTranslation()
  const { goToMonth } = useDayPicker()
  const { closePicker } = use(CalendarViewContext)
  const displayed = useDisplayedMonth()
  const viewportRef = useRef<HTMLDivElement>(null)
  const currentRef = useRef<HTMLButtonElement>(null)
  const [thisYear] = useState(() => new Date().getFullYear())
  const years = Array.from(
    { length: 2 * YEAR_PICKER_SPAN + 1 },
    (_, i) => thisYear - YEAR_PICKER_SPAN + i,
  )

  // Open on the displayed year, centred. `scrollIntoView` would also scroll
  // the page or sheet around the calendar.
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const current = currentRef.current
    if (!viewport || !current) return
    const v = viewport.getBoundingClientRect()
    const c = current.getBoundingClientRect()
    viewport.scrollTop += c.top - v.top - (v.height - c.height) / 2
    current.focus({ preventScroll: true })
  }, [])

  return (
    <ScrollArea className="h-full" viewportRef={viewportRef}>
      <fieldset aria-label={t('journal.chooseYear')} className="grid min-w-0 grid-cols-4 gap-2 p-1">
        {years.map((year) => {
          const current = year === displayed.getFullYear()
          return (
            <Button
              key={year}
              ref={current ? currentRef : undefined}
              tabIndex={current ? 0 : -1}
              variant={current ? 'default' : 'ghost'}
              size="sm"
              className={PICKER_BUTTON_CLASS}
              aria-current={current || undefined}
              onKeyDown={(e) => movePick(e, YEAR_COLUMNS)}
              onClick={() => {
                goToMonth(new Date(year, displayed.getMonth(), 1))
                closePicker()
              }}
            >
              {year}
            </Button>
          )
        })}
      </fieldset>
    </ScrollArea>
  )
}

// While a picker shows, the day grid stays laid out but invisible under it,
// so the popover or sheet around the calendar keeps its size.
const CalendarMonthGrid: CustomComponents['MonthGrid'] = ({ className, ...tableProps }) => {
  const { picker } = use(CalendarViewContext)
  const swipe = useMonthSwipe()
  if (picker === null) return <table className={className} {...tableProps} {...swipe} />
  return (
    <div className="relative">
      <table className={cn(className, 'invisible')} {...tableProps} />
      <div className="absolute inset-0">
        {picker === 'months' ? <MonthPicker /> : <YearPicker />}
      </div>
    </div>
  )
}

const Calendar = ({
  ref,
  className,
  classNames,
  showOutsideDays = true,
  onWeekNumberClick,
  onPickerChange,
  components: componentsProp,
  ...props
}: CalendarProps) => {
  const [picker, setPicker] = useState<CalendarPicker | null>(null)
  const monthToggleRef = useRef<HTMLButtonElement>(null)
  const yearToggleRef = useRef<HTMLButtonElement>(null)
  const view = useMemo<CalendarViewState>(() => {
    const toggleRefs = { months: monthToggleRef, years: yearToggleRef }
    const show = (next: CalendarPicker | null) => {
      setPicker(next)
      onPickerChange?.(next)
    }
    return {
      picker,
      togglePicker: (toggled) => show(picker === toggled ? null : toggled),
      closePicker: () => {
        // The pressed picker button unmounts with the picker; focus would
        // otherwise fall to <body>.
        if (picker !== null) toggleRefs[picker].current?.focus()
        show(null)
      },
      toggleRefs,
    }
  }, [picker, onPickerChange])
  useEffect(() => {
    if (picker === null) return
    // Ahead of the popover's or sheet's own listener, a capture one at the document: Escape
    // goes back to the days, not out of the calendar.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      view.closePicker()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [picker, view])
  // Build the custom-components map once per dependency change so each custom
  // component keeps a stable identity across renders (react-day-picker remounts
  // any component whose reference changes). The interactive WeekNumber is only
  // added when its click handler is supplied.
  const components = useMemo<Partial<CustomComponents>>(
    () => ({
      Chevron: CalendarChevron,
      MonthCaption: CalendarMonthCaption,
      MonthGrid: CalendarMonthGrid,
      Nav: CalendarNav,
      ...(onWeekNumberClick ? { WeekNumber: makeWeekNumber(onWeekNumberClick) } : {}),
      ...componentsProp,
    }),
    [onWeekNumberClick, componentsProp],
  )
  return (
    <div ref={ref} data-slot="calendar" data-editor-portal="">
      <CalendarViewContext value={view}>
        <DayPicker
          locale={getDateLocale()}
          labels={LABELS}
          showOutsideDays={showOutsideDays}
          className={cn('p-3', className)}
          classNames={{
            ...BASE_CLASS_NAMES,
            ...classNames,
          }}
          components={components}
          {...props}
        />
      </CalendarViewContext>
    </div>
  )
}
Calendar.displayName = 'Calendar'

export { Calendar }
