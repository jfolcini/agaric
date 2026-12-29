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
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from 'date-fns'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { dailyTasks, projectedByDay, tasksByDay } from '@/components/agenda/task-buckets'
import { type MonthDayDetail, MonthlyDayCell } from '@/components/journal/MonthlyDayCell'
import { useBatchCounts } from '@/hooks/useBatchCounts'
import { useFirstBlocks } from '@/hooks/useFirstBlocks'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRepeatsToCome } from '@/hooks/useRepeatsToCome'
import { useToday } from '@/hooks/useToday'
import { useWeekStart } from '@/hooks/useWeekStart'
import type { BlockRow } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { getDateLocale } from '@/lib/date-locale'
import type { DayEntry } from '@/lib/date-utils'
import { firstLineText } from '@/lib/first-line-text'
import { hasFindText } from '@/lib/in-page-find/block-text'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'
import { useResolveStore } from '@/stores/resolve'

/** 720 px of grid, where a day is about 100 px wide, and the pane's two 24 px gutters. */
const WORDS_MIN_PANE_WIDTH = 768

/**
 * The agenda counts a task once a day, by its due date, then its scheduled one, before any
 * property or tag. One without a date is there by its page, and its dot has no date's colour.
 */
function sourceOn(task: BlockRow, day: string): string {
  if (task.due_date === day) return 'column:due_date'
  return task.scheduled_date ? 'column:scheduled_date' : 'page'
}

/** `counts`, the agenda's of a day by source, with `change` more of each of `sources`. */
function recount(
  counts: Record<string, number>,
  sources: string[],
  change: 1 | -1,
): Record<string, number> {
  const next = { ...counts }
  for (const source of sources) next[source] = (next[source] ?? 0) + change
  return Object.fromEntries(Object.entries(next).filter(([, count]) => count > 0))
}

/** What the agenda has of a day. */
interface DayContents {
  detail: MonthDayDetail
  /** By source, an open task once in the month. */
  counts: Record<string, number>
}

interface MonthlyViewProps {
  makeDayEntry: (d: Date) => DayEntry
}

export function MonthlyView({ makeDayEntry }: MonthlyViewProps): React.ReactElement {
  const { t } = useTranslation()
  const currentDate = useJournalStore((s) => s.currentDate)
  const navigateToDate = useJournalStore((s) => s.navigateToDate)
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
  const { tasks: openTasks, titles } = useOpenTasks(true)
  const dates = useMemo(() => entries.map((e) => e.dateStr), [entries])
  const repeats = useRepeatsToCome(dates, wide && openTasks.length > 0)
  const firstBlocks = useFirstBlocks(wide ? entries.flatMap((e) => e.pageId ?? []) : [])
  const resolveTitle = useResolveStore((s) => s.resolveTitle)
  const resolveVersion = useResolveStore((s) => s.version)
  const days = useMemo(() => {
    const byDay = tasksByDay(openTasks, { today: todayStr, titles })
    const projected = projectedByDay(repeats, openTasks, { today: todayStr, titles })
    // They would fill every day.
    const daily = dailyTasks(projected)
    const textOf = (content: string | null) =>
      firstLineText(content ?? '', { title: resolveTitle, tagName: resolveTitle })
    return new Map(
      entries.map(({ dateStr, pageId }): [string, DayContents] => {
        const first = pageId ? firstBlocks[pageId] : undefined
        const tasks = byDay.get(dateStr) ?? []
        // Without the open tasks, which each count under one day: a dated line that is no task stays.
        const otherCounts = recount(
          agendaCountsBySource[dateStr] ?? {},
          openTasks
            .filter((task) => task.due_date === dateStr || task.scheduled_date === dateStr)
            .map((task) => sourceOn(task, dateStr)),
          -1,
        )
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
                late: dateStr < todayStr,
              })),
              projected: (projected.get(dateStr) ?? [])
                .filter(({ block }) => !daily.has(block.id))
                .map(({ block }) => ({ id: block.id, text: untitledOr(textOf(block.content)) })),
              otherCounts,
            },
            counts: recount(
              otherCounts,
              tasks.map(({ task }) => sourceOn(task, dateStr)),
              1,
            ),
          },
        ]
      }),
    )
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is the trigger: `resolveTitle` reads a cache that changes under it
  }, [
    entries,
    openTasks,
    repeats,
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
  // single tab stop (`focusedDate`) and move it with Arrow / Home / End, while
  // adjacent-month cells stay inert (never focusable).
  //
  // `focusedDate` is the dateStr of the in-month cell that owns the tab stop.
  // It seeds on today when today is in-month, else the first in-month day.
  const inMonthDates = useMemo(
    () => entries.filter((e) => isSameMonth(e.date, currentDate)).map((e) => e.dateStr),
    [entries, currentDate],
  )
  const defaultFocusedDate = inMonthDates.includes(todayStr) ? todayStr : (inMonthDates[0] ?? null)
  const [focusedDate, setFocusedDate] = useState<string | null>(defaultFocusedDate)

  // Reset the roving tab stop when the displayed month changes (the previous
  // focused date is no longer in this grid). Keyed on the in-month set so it
  // re-seeds exactly once per month change.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- re-seeds the roving tab stop each month; a plain derive would discard the user's arrow-key moves; the guarded adjust is out of scope; see #4407
    setFocusedDate((prev) =>
      prev !== null && inMonthDates.includes(prev) ? prev : defaultFocusedDate,
    )
  }, [inMonthDates, defaultFocusedDate])

  // dateStr → its index in the flat `entries` array (includes padding cells),
  // so arrow math can step by ±1 (horizontal) and ±7 (vertical) across the grid.
  const indexByDate = useMemo(() => {
    const map = new Map<string, number>()
    entries.forEach((e, i) => map.set(e.dateStr, i))
    return map
  }, [entries])

  const cellRefs = useRef(new Map<string, HTMLDivElement>())
  const registerCell = useCallback((dateStr: string, node: HTMLDivElement | null) => {
    if (node) cellRefs.current.set(dateStr, node)
    else cellRefs.current.delete(dateStr)
  }, [])

  // Move the roving tab stop to a flat-array index, skipping over any
  // out-of-month (inert) cells in the requested direction. Returns silently if
  // the move would leave the grid or no in-month cell is reachable.
  const moveFocusTo = useCallback(
    (targetIndex: number, step: number) => {
      let i = targetIndex
      while (i >= 0 && i < entries.length) {
        const entry = entries[i]
        if (entry && isSameMonth(entry.date, currentDate)) {
          setFocusedDate(entry.dateStr)
          cellRefs.current.get(entry.dateStr)?.focus()
          return
        }
        // The requested cell is padding (adjacent month) — keep stepping in the
        // same direction so an arrow press still lands on a real day.
        i += step
      }
    },
    [entries, currentDate],
  )

  const handleGridKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (focusedDate === null) return
      const cur = indexByDate.get(focusedDate)
      if (cur === undefined) return
      let target: number | null = null
      // Default horizontal step; overridden below for vertical (±7) and reverse moves.
      let step = 1
      switch (e.key) {
        case 'ArrowRight': {
          target = cur + 1
          break
        }
        case 'ArrowLeft': {
          target = cur - 1
          step = -1
          break
        }
        case 'ArrowDown': {
          target = cur + 7
          step = 7
          break
        }
        case 'ArrowUp': {
          target = cur - 7
          step = -7
          break
        }
        case 'Home': {
          // First cell of the current week row.
          target = cur - (cur % 7)
          break
        }
        case 'End': {
          // Last cell of the current week row.
          target = cur - (cur % 7) + 6
          step = -1
          break
        }
        default: {
          return
        }
      }
      e.preventDefault()
      moveFocusTo(target, step)
    },
    [focusedDate, indexByDate, moveFocusTo],
  )

  const handleNavigateToDate = (dateStr: string) => {
    const parts = dateStr.split('-')
    if (parts.length === 3) {
      const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
      navigateToDate(date, 'daily')
    }
  }

  return (
    <div
      role="grid"
      aria-label={t('journal.monthlyCalendarLabel')}
      // The 1px gaps between rows and between cells let `bg-border` show
      // through as the gridlines.
      className={cn(
        'gap-px rounded-lg overflow-hidden border border-border bg-border',
        // Every week is as tall as the fullest one, so none clips its days.
        wide ? 'grid flex-1 grid-rows-[auto] auto-rows-fr' : 'flex flex-col',
      )}
      // Programmatically focusable (not a tab stop) so the grid can host the
      // arrow-key handler; the roving cell keeps the single tabindex 0.
      tabIndex={-1}
      onKeyDown={handleGridKeyDown}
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
                  onNavigateToDate={handleNavigateToDate}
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
}
