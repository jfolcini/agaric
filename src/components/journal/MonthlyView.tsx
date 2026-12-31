/**
 * MonthlyView — 7-column CSS Grid calendar for the entire month.
 *
 * A compact calendar grid of the month.
 * Each cell is a MonthlyDayCell showing date number, a mark when the day has
 * a page, colored count dots, and click-to-navigate. Where the pane is wide
 * enough, a cell also has the day's first words and its open tasks, and the
 * grid fills the pane's height.
 */

import {
  addDays,
  addMonths,
  type Day,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isAfter,
  isBefore,
  isSameMonth,
  max,
  min,
  parseISO,
  startOfMonth,
  startOfWeek,
} from 'date-fns'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { countsOf, dailyTasks, projectedByDay, tasksByDay } from '@/components/agenda/task-buckets'
import { MonthDayBelow } from '@/components/journal/MonthDayBelow'
import { type MonthDayDetail, MonthlyDayCell } from '@/components/journal/MonthlyDayCell'
import { useBatchCounts } from '@/hooks/useBatchCounts'
import { useBlankPages } from '@/hooks/useBlankPages'
import { useFirstBlocks } from '@/hooks/useFirstBlocks'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useMonthTaskLines } from '@/hooks/useMonthTaskLines'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRepeatsToCome } from '@/hooks/useRepeatsToCome'
import { useSwipeSteps } from '@/hooks/useSwipeSteps'
import { useToday } from '@/hooks/useToday'
import { useWeekStart } from '@/hooks/useWeekStart'
import type { NavigateToPageFn } from '@/lib/block-events'
import { untitledOr } from '@/lib/block-title'
import { getDateLocale } from '@/lib/date-locale'
import { type DayEntry, formatDate, getMaxJournalDate, MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { firstLineText } from '@/lib/first-line-text'
import { hasFindText } from '@/lib/in-page-find/block-text'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'
import { useResolveStore } from '@/stores/resolve'

/** 720 px of grid, where a day is about 100 px wide, and the pane's two 24 px gutters. */
const WORDS_MIN_PANE_WIDTH = 768

/** Whether a task is held, to be let go on another day. */
const isTaskLifted = () => document.querySelector('[data-lifted]') !== null

/** What the agenda has of a day. */
interface DayContents {
  detail: MonthDayDetail
  /** By source, an open task once in the month. */
  counts: Record<string, number>
}

interface MonthlyViewProps {
  makeDayEntry: (d: Date) => DayEntry
  onNavigateToPage?: NavigateToPageFn | undefined
}

/** The day a key goes to: Home and End stay in the month, the others cross into the next. */
const DAY_FOR: Record<string, (day: Date, weekStartsOn: Day) => Date> = {
  ArrowRight: (day) => addDays(day, 1),
  ArrowLeft: (day) => addDays(day, -1),
  ArrowDown: (day) => addDays(day, 7),
  ArrowUp: (day) => addDays(day, -7),
  PageDown: (day) => addMonths(day, 1),
  PageUp: (day) => addMonths(day, -1),
  Home: (day, weekStartsOn) => max([startOfWeek(day, { weekStartsOn }), startOfMonth(day)]),
  End: (day, weekStartsOn) => min([endOfWeek(day, { weekStartsOn }), endOfMonth(day)]),
}

/** Whether the journal goes as far as `day`. */
const inJournal = (day: Date) =>
  !isBefore(day, MIN_JOURNAL_DATE) && !isAfter(day, getMaxJournalDate())

/** The day a key went to in a month not drawn yet. Not the view's: a month still to be read unmounts it. */
let dayToFocus: string | null = null

export function MonthlyView({
  makeDayEntry,
  onNavigateToPage,
}: MonthlyViewProps): React.ReactElement {
  const { t } = useTranslation()
  const currentDate = useJournalStore((s) => s.currentDate)
  const navigateToDate = useJournalStore((s) => s.navigateToDate)
  const setCurrentDate = useJournalStore((s) => s.setCurrentDate)
  const { weekStartsOn } = useWeekStart()
  const todayStr = useToday()

  // Compute all days to display, including padding days from adjacent months
  const entries = useMemo(() => {
    const monthStart = startOfMonth(currentDate)
    const monthEnd = endOfMonth(currentDate)
    const gridStart = startOfWeek(monthStart, { weekStartsOn })
    const gridEnd = endOfWeek(monthEnd, { weekStartsOn })
    return eachDayOfInterval({ start: gridStart, end: gridEnd }).map(makeDayEntry)
  }, [currentDate, makeDayEntry, weekStartsOn])

  const { agendaCountsBySource, backlinkCounts } = useBatchCounts(entries)

  const phoneLayout = usePhoneLayout()
  const wide = usePaneAtLeast(WORDS_MIN_PANE_WIDTH) && !phoneLayout
  // A phone's cell has room for dots alone: a tap lists the day under the grid, a second one opens it.
  const listsBelow = useIsTouch() && phoneLayout
  // A day chosen holds until the month is turned, so not for one turned away from and back to.
  const month = format(currentDate, 'yyyy-MM')
  const [chosen, setChosen] = useState<{ day: string; month: string } | null>(null)
  if (chosen !== null && chosen.month !== month) setChosen(null)
  const below = listsBelow
    ? (entries.find((e) => e.dateStr === chosen?.day) ??
      // The day the other views show: after a day was opened from here, that day.
      entries.find((e) => e.dateStr === formatDate(currentDate)))
    : undefined
  const { tasks: openTasks, titles } = useOpenTasks(true)
  const dates = useMemo(() => entries.map((e) => e.dateStr), [entries])
  const repeats = useRepeatsToCome(dates, (wide || listsBelow) && openTasks.length > 0)
  const pageIds = entries.flatMap((e) => e.pageId ?? [])
  const blank = useBlankPages(pageIds)
  const firstBlocks = useFirstBlocks(wide ? pageIds : below?.pageId ? [below.pageId] : [])
  const resolveTitle = useResolveStore((s) => s.resolveTitle)
  const resolveVersion = useResolveStore((s) => s.version)
  const { byDay, projected } = useMemo(
    () => ({
      byDay: tasksByDay(openTasks, { today: todayStr, titles }),
      projected: projectedByDay(repeats, openTasks, { today: todayStr, titles }),
    }),
    [openTasks, repeats, todayStr, titles],
  )
  const days = useMemo(() => {
    // They would fill every day.
    const daily = dailyTasks(projected)
    const textOf = (content: string | null) =>
      firstLineText(content ?? '', { title: resolveTitle, tagName: resolveTitle })
    return new Map(
      entries.map(({ dateStr, pageId }): [string, DayContents] => {
        const first = pageId ? firstBlocks[pageId] : undefined
        const tasks = byDay.get(dateStr) ?? []
        const { others: otherCounts, all: counts } = countsOf(dateStr, {
          agendaCounts: agendaCountsBySource[dateStr],
          openTasks,
          byDay,
        })
        return [
          dateStr,
          {
            detail: {
              firstBlock: first && {
                id: first.id,
                text: hasFindText(first.content) ? textOf(first.content) : '',
              },
              tasks: tasks.map((placed) => ({
                placed,
                text: untitledOr(textOf(placed.task.content)),
                pageTitle: titles.get(placed.task.page_id ?? '') ?? '',
                late: dateStr < todayStr,
              })),
              projected: (projected.get(dateStr) ?? [])
                .filter(({ block }) => !daily.has(block.id))
                .map(({ block }) => ({ id: block.id, text: untitledOr(textOf(block.content)) })),
              otherCounts,
            },
            counts,
          },
        ]
      }),
    )
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is the trigger: `resolveTitle` reads a cache that changes under it
  }, [
    entries,
    openTasks,
    titles,
    byDay,
    projected,
    firstBlocks,
    agendaCountsBySource,
    todayStr,
    resolveTitle,
    resolveVersion,
  ])

  // Day-of-week headers.
  //
  // `getDateLocale()` is resolved during render, not inside this memo: it
  // resolves off `i18n.language`, which a `[weekStartsOn]` dependency array
  // cannot see, so a language switch would leave the English weekday row
  // over a Spanish month. Resolving it during render
  // makes it a dependency the linter can check, and the resolved `Locale`
  // is referentially stable per language, so the memo still only recomputes
  // when something really changed.
  const dateLocale = getDateLocale()
  const dayHeaders = useMemo(() => {
    const headers: string[] = []
    const refDate = startOfWeek(currentDate, { weekStartsOn })
    for (let i = 0; i < 7; i++) {
      headers.push(format(addDays(refDate, i), 'EEE', { locale: dateLocale }))
    }
    return headers
  }, [currentDate, weekStartsOn, dateLocale])

  const gridRef = useRef<HTMLDivElement>(null)
  const taskLines = useMonthTaskLines(gridRef, entries.length / 7, wide)

  // Split entries into weeks (rows of 7)
  const weeks = useMemo(() => {
    const result: DayEntry[][] = []
    for (let i = 0; i < entries.length; i += 7) {
      result.push(entries.slice(i, i + 7))
    }
    return result
  }, [entries])

  // Roving tabindex over the calendar grid. The grid declares
  // role="grid", which promises arrow-key roving focus, so instead of making
  // every in-month cell a tab stop we keep a
  // single tab stop (`focusedDate`) and move it with the keys of `DAY_FOR`. A
  // neighbouring month's cell is never focusable: a key that goes to its day
  // shows that month.
  //
  // `focusedDate` is the dateStr of the in-month cell that owns the tab stop.
  // It seeds on today when today is in-month, else the first in-month day.
  const inMonthDates = useMemo(
    () => entries.filter((e) => isSameMonth(e.date, currentDate)).map((e) => e.dateStr),
    [entries, currentDate],
  )
  const defaultFocusedDate = inMonthDates.includes(todayStr) ? todayStr : (inMonthDates[0] ?? null)
  const [focusedDate, setFocusedDate] = useState<string | null>(defaultFocusedDate)

  const cellRefs = useRef(new Map<string, HTMLDivElement>())
  const registerCell = useCallback((dateStr: string, node: HTMLDivElement | null) => {
    if (node) cellRefs.current.set(dateStr, node)
    else cellRefs.current.delete(dateStr)
  }, [])

  // Reset the roving tab stop when the displayed month changes (the previous
  // focused date is no longer in this grid). Keyed on the in-month set so it
  // re-seeds exactly once per month change. A day the keys went to takes the
  // focus with it.
  useEffect(() => {
    const asked = dayToFocus !== null && inMonthDates.includes(dayToFocus) ? dayToFocus : null
    dayToFocus = null
    // oxlint-disable-next-line react/set-state-in-effect -- re-seeds the roving tab stop each month; a plain derive would discard the user's arrow-key moves; the guarded adjust is out of scope; see #4407
    setFocusedDate(
      (prev) => asked ?? (prev !== null && inMonthDates.includes(prev) ? prev : defaultFocusedDate),
    )
    if (asked !== null) cellRefs.current.get(asked)?.focus()
  }, [inMonthDates, defaultFocusedDate])

  const focusDay = useCallback((dateStr: string) => {
    setFocusedDate(dateStr)
    cellRefs.current.get(dateStr)?.focus()
  }, [])

  const handleGridKeyDown = (e: React.KeyboardEvent) => {
    if (focusedDate === null || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const day = DAY_FOR[e.key]?.(parseISO(focusedDate), weekStartsOn)
    if (day === undefined) return
    e.preventDefault()
    if (isSameMonth(day, currentDate)) {
      focusDay(formatDate(day))
      return
    }
    if (!inJournal(day)) return
    dayToFocus = formatDate(day)
    setCurrentDate(day)
  }

  const swipe = useSwipeSteps((by) => {
    const day = addMonths(currentDate, by)
    if (inJournal(day)) setCurrentDate(day)
  }, isTaskLifted)

  const handleNavigateToDate = (dateStr: string) => {
    const parts = dateStr.split('-')
    if (parts.length === 3) {
      const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
      navigateToDate(date, 'daily')
    }
  }

  const grid = (
    <div
      ref={gridRef}
      role="grid"
      aria-label={t('journal.monthlyCalendarLabel')}
      // The 1px gaps between rows and between cells let `bg-border` show
      // through as the gridlines.
      className={cn(
        // A press that slides selects no words.
        'gap-px rounded-lg overflow-hidden border border-border bg-border select-none',
        // Every week is as tall as the fullest one, so none clips its days.
        wide ? 'grid flex-1 grid-rows-[auto] auto-rows-fr' : 'flex flex-col',
      )}
      // Programmatically focusable (not a tab stop) so the grid can host the
      // arrow-key handler; the roving cell keeps the single tabindex 0.
      tabIndex={-1}
      onKeyDown={handleGridKeyDown}
      {...swipe}
    >
      {/* Day-of-week headers */}
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA grid built on CSS grid divs; a real <tr> requires <table>/<tbody> ancestry that would break the grid-cols-7 layout */}
      <div role="row" className="grid grid-cols-7 gap-px">
        {dayHeaders.map((header) => (
          <div
            key={header}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA grid cell on a CSS-grid div; a real <th> requires <table>/<tr> ancestry that would break the grid layout
            role="columnheader"
            className="bg-background py-1.5 text-center text-xs font-medium text-muted-foreground"
          >
            {header}
          </div>
        ))}
      </div>

      {/* Calendar grid rows */}
      {weeks.map((week) => {
        const weekKey = week[0]?.dateStr ?? ''
        return (
          <div
            key={weekKey}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA grid row on a CSS-grid div; a real <tr> requires <table>/<tbody> ancestry that would break the grid-cols-7 layout
            role="row"
            className={cn('grid grid-cols-7 gap-px', wide && 'min-h-24')}
          >
            {week.map((entry) => {
              const isToday = entry.dateStr === todayStr
              const isCurrentMonth = isSameMonth(entry.date, currentDate)
              const { detail, counts = {} } = days.get(entry.dateStr) ?? {}
              const backlinkCount = entry.pageId ? (backlinkCounts[entry.pageId] ?? 0) : 0

              return (
                <MonthlyDayCell
                  key={entry.dateStr}
                  ref={(node) => registerCell(entry.dateStr, node)}
                  entry={entry}
                  isToday={isToday}
                  isCurrentMonth={isCurrentMonth}
                  agendaCount={Object.values(counts).reduce((sum, count) => sum + count, 0)}
                  agendaCountsBySource={counts}
                  backlinkCount={backlinkCount}
                  detail={wide ? detail : undefined}
                  isBlank={entry.pageId !== null && blank.has(entry.pageId)}
                  taskLines={taskLines}
                  isChosen={below && entry === below}
                  onNavigateToDate={
                    !listsBelow || entry === below
                      ? handleNavigateToDate
                      : (day) => setChosen({ day, month })
                  }
                  tabIndex={isCurrentMonth && entry.dateStr === focusedDate ? 0 : -1}
                  onFocus={() => setFocusedDate(entry.dateStr)}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )

  if (!listsBelow) return grid
  return (
    <div className="space-y-4">
      {grid}
      {below && (
        <MonthDayBelow
          entry={below}
          firstBlock={days.get(below.dateStr)?.detail.firstBlock}
          tasks={byDay.get(below.dateStr) ?? []}
          projected={projected.get(below.dateStr)}
          titles={titles}
          onOpen={() => handleNavigateToDate(below.dateStr)}
          onNavigateToPage={onNavigateToPage}
        />
      )}
    </div>
  )
}
