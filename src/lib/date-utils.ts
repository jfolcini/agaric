/**
 * Shared date utility helpers for the journal views.
 */

import {
  addMonths,
  differenceInCalendarDays,
  eachDayOfInterval,
  endOfWeek,
  format,
  startOfWeek,
} from 'date-fns'

import { getAppLocaleTag, getDateLocale } from '@/lib/date-locale'
import { getWeekStartDay, PREFERENCES, readPreference } from '@/lib/preferences'

/** Dynamic week options — reads weekStartsOn from user preference. */
export function getWeekOptions(): { weekStartsOn: 0 | 1 } {
  return { weekStartsOn: getWeekStartDay() }
}

/** Earliest navigable journal date. */
export const MIN_JOURNAL_DATE = new Date(2020, 0, 1)

/**
 * Latest navigable journal date (1 year from today).
 *
 * A function instead of a module-load constant: frozen at import
 * time, the navigable horizon would shrink over long-running sessions
 * (after a month the app would only allow navigation 11 months ahead).
 * Callers re-evaluate per render.
 */
export function getMaxJournalDate(): Date {
  return addMonths(new Date(), 12)
}

/** Format a Date as YYYY-MM-DD. */
export function formatDate(d: Date): string {
  return format(d, 'yyyy-MM-dd')
}

/**
 * One formatter per locale and shape: a new `Intl.DateTimeFormat` costs more
 * than a format, and the journal's first render formats the day several times.
 */
const dateFormatters = new Map<string, Intl.DateTimeFormat>()

/** An `Intl` date formatter in the app's language. */
export function dateFormatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = getAppLocaleTag()
  const key = `${locale} ${JSON.stringify(options)}`
  let formatter = dateFormatters.get(key)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateFormatters.set(key, formatter)
  }
  return formatter
}

/** Format a Date as a readable string (e.g., "Mon, Jan 15 2025").
 *
 * Uses `getAppLocaleTag()` (`i18n.language`, the same source the
 * UI catalog and every `date-fns` call resolve from), not an implicit
 * `undefined`/OS-locale guess, so this can never disagree with either.
 * Pass a concrete locale string only when deterministic output is required
 * (e.g. test fixtures).
 */
export function formatDateDisplay(d: Date): string {
  return dateFormatter({
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d)
}

/** A day in full, its weekday first: "Wednesday, November 25, 2026". */
export function formatFullDate(date: Date): string {
  return dateFormatter({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(
    date,
  )
}

/** Some languages write weekdays, months and "today" in lower case; a title or a label opens with a capital. */
export function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase(getAppLocaleTag()) + text.slice(1)
}

/** A day `offset` days from today, in words: "Today", "Yesterday", "In 5 days". */
export function formatRelativeDay(offset: number): string {
  return capitalized(
    new Intl.RelativeTimeFormat(getAppLocaleTag(), { numeric: 'auto' }).format(offset, 'day'),
  )
}

/**
 * Format a canonical ISO journal page title (`yyyy-MM-dd`) for DISPLAY only,
 * using the supplied date-fns format token string.
 *
 * DISPLAY-ONLY CONTRACT — the `isoContent` argument is the journal page's
 * stored content, which is also its structural identity (exact-match lookup,
 * lexical range/sort, the `____-__-__` partial index, `validate_date_format`,
 * the ISO parsers, and "today" detection all key off it). This function does
 * NOT mutate or re-key anything; it only produces a presentation string. The
 * caller keeps passing the raw ISO content to every lookup/range/parse path.
 *
 * Supported `fmt` values:
 * - `'locale'` — the app's pre-existing localized rendering (`formatDateDisplay`,
 *   e.g. "Mon, Jun 17 2026"). This is the default, so the title is unchanged for
 *   existing users.
 * - any date-fns token string — e.g. `'yyyy-MM-dd'` (identity with the stored
 *   ISO content), `'MMMM d, yyyy'`, `'dd/MM/yyyy'`, `'EEE, MMM d'`.
 *
 * Safety:
 * - `'yyyy-MM-dd'` is an identity transform — output === input — so the
 *   ISO round-trip is trivially preserved.
 * - If `isoContent` is not a valid ISO date (e.g. a non-journal page title
 *   slipped through), the raw string is returned unchanged rather than throwing.
 *   Display never crashes the view.
 */
export function formatJournalTitle(isoContent: string, fmt: string): string {
  try {
    // The defaults only narrow `noUncheckedIndexedAccess`; a missing part reads as NaN anyway.
    const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = isoContent
      .split('-')
      .map(Number)
    const date = new Date(year, month - 1, day)
    // Formatting the date back must give the input: that rejects a wrapped
    // month or day ("2026-04-31"), an unpadded or extra field, and a day the
    // host timezone skipped ("2011-12-30" under Pacific/Apia). A non-numeric
    // part makes an Invalid Date, which `formatDate` throws on. Years before
    // 1000 are refused outright.
    if (year < 1000 || formatDate(date) !== isoContent) return isoContent
    // The default preset preserves the existing localized rendering exactly.
    if (fmt === 'locale') return formatDateDisplay(date)
    // Every preset but 'locale' carries textual tokens (MMMM/EEE/…),
    // so it must resolve through the same single locale point as the rest of
    // the app's date-fns calls, not the library default (en-US).
    return format(date, fmt, { locale: getDateLocale() })
  } catch {
    // Not a date, or an unknown/invalid token string: degrade to the raw ISO content.
    return isoContent
  }
}

/** Get the week range for a given date (respects user week-start preference). */
export function getWeekRange(d: Date): { start: Date; end: Date } {
  const opts = getWeekOptions()
  return {
    start: startOfWeek(d, opts),
    end: endOfWeek(d, opts),
  }
}

/** Build the 7 day range for a week (Mon-Sun). */
export function getWeekDays(d: Date): Date[] {
  const { start, end } = getWeekRange(d)
  return eachDayOfInterval({ start, end })
}

/** Format the week range for display: "Mar 24 - Mar 30, 2025" */
export function formatWeekRange(d: Date): string {
  const { start, end } = getWeekRange(d)
  const locale = getDateLocale()
  const startStr = format(start, 'MMM d', { locale })
  const endStr = format(end, 'MMM d, yyyy', { locale })
  return `${startStr} - ${endStr}`
}

/**
 * Locale-aware short month name ("Jan" in `en`, "ene" in `es`), for compact
 * date display.
 *
 * No hardcoded English month table, as in `agenda-sort.ts`'s
 * `formatGroupDate`: resolve through the app's date locale. `monthIndex1` is 1-12 (the caller checks the range); a fractional one falls back to 1
 * ("Jan") rather than indexing out of bounds.
 */
function monthShortLabel(monthIndex1: number): string {
  const safeIndex = Number.isInteger(monthIndex1) ? monthIndex1 : 1
  return format(new Date(2000, safeIndex - 1, 1), 'MMM', { locale: getDateLocale() })
}

/**
 * Format a YYYY-MM-DD date string compactly.
 * Same year → "Apr 15", different year → "Apr 15, 2025".
 */
export function formatCompactDate(dateStr: string): string {
  const parts = dateStr.split('-')
  if (parts.length !== 3) return dateStr
  // The defaults only narrow `noUncheckedIndexedAccess`: three parts always exist.
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = parts.map(Number)
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d)) return dateStr
  if (m < 1 || m > 12 || d < 1 || d > 31) return dateStr
  // The fallback-to-1 branch inside `monthShortLabel` is live: a fractional
  // month such as "2026-1.5-05" passes the range check above yet is not an
  // integer month index.
  const month = monthShortLabel(m)
  const day = d
  const now = new Date()
  if (y === now.getFullYear()) return `${month} ${day}`
  return `${month} ${day}, ${y}`
}

/**
 * A YYYY-MM-DD date in the word a reader near it would use, seen from `today`:
 * "Yesterday", "Today", "Tomorrow", then the weekday for the next five days,
 * then the compact date.
 */
export function formatNearDay(dateStr: string, today: string): string {
  const date = new Date(`${dateStr}T00:00`)
  const offset = differenceInCalendarDays(date, new Date(`${today}T00:00`))
  if (offset < -1 || offset > 6) return formatCompactDate(dateStr)
  if (offset > 1) return capitalized(dateFormatter({ weekday: 'long' }).format(date))
  return formatRelativeDay(offset)
}

/** Compute a { start, end } date range for common filter presets. Returns null for 'overdue'. */
export function getDateRangeForFilter(
  preset: string,
  today: Date,
): { start: string; end: string } | null {
  const todayStr = formatDate(today)

  if (preset === 'today') {
    return { start: todayStr, end: todayStr }
  }

  if (preset === 'this-week') {
    const weekStart = startOfWeek(today, getWeekOptions())
    const weekEnd = endOfWeek(today, getWeekOptions())
    return { start: formatDate(weekStart), end: formatDate(weekEnd) }
  }

  if (preset === 'this-month') {
    const year = today.getFullYear()
    const month = today.getMonth()
    return {
      start: formatDate(new Date(year, month, 1)),
      end: formatDate(new Date(year, month + 1, 0)),
    }
  }

  const nextMatch = preset.match(/^next-(\d+)-days$/)
  if (nextMatch) {
    const numDays = Number.parseInt(nextMatch[1] as string, 10)
    const rangeEnd = new Date(today)
    rangeEnd.setDate(today.getDate() + numDays - 1)
    return { start: todayStr, end: formatDate(rangeEnd) }
  }

  const lastMatch = preset.match(/^last-(\d+)-days$/)
  if (lastMatch) {
    const numDays = Number.parseInt(lastMatch[1] as string, 10)
    const rangeStart = new Date(today)
    rangeStart.setDate(today.getDate() - (numDays - 1))
    return { start: formatDate(rangeStart), end: todayStr }
  }

  return null
}

/** Return today's date as a YYYY-MM-DD string. */
export function getTodayString(): string {
  return formatDate(new Date())
}

/**
 * Follow-up — return the inclusive `[startDate, endDate]` range that
 * covers the 6-week (~42-day) calendar grid centred on `date`'s month. The
 * grid begins at the first day-of-week boundary on or before the 1st of
 * `date`'s month and spans 42 consecutive days, matching what
 * `react-day-picker` renders inside `JournalCalendarDropdown`.
 *
 * Used by the journal-page and agenda-counts fetches so each query asks for
 * exactly the dates the UI displays — no off-screen results, no need to
 * paginate or cap arbitrarily.
 */
export function getCalendarMonthRange(date: Date): { startDate: string; endDate: string } {
  const firstOfMonth = new Date(date.getFullYear(), date.getMonth(), 1)
  const start = startOfWeek(firstOfMonth, getWeekOptions())
  const end = new Date(start)
  end.setDate(end.getDate() + 41)
  return { startDate: formatDate(start), endDate: formatDate(end) }
}

/**
 * Color classes for a YYYY-MM-DD due-date string.
 *
 * Past → alert-error (overdue), today → the due-date amber, apart from the
 * ink P2 chip beside it, future → neutral, like the scheduled chip:
 * only overdue and today carry a hue. `secondary`, not `muted`: muted text
 * on `--muted` is under 4.5:1.
 * Used by the inline due-date chip in `BlockInlineControls` and the agenda
 * results list.
 */
export function dueDateColor(dateStr: string): string {
  const todayStr = getTodayString()
  if (dateStr < todayStr) return 'bg-alert-error text-alert-error-foreground'
  if (dateStr === todayStr) return 'bg-date-due text-date-due-foreground'
  return 'bg-secondary text-secondary-foreground'
}

/** Check if a string is a YYYY-MM-DD date page title. */
export function isDateFormattedPage(title: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(title)
}

/**
 * A page title as a list or picker shows it: a journal page in the user's
 * journal date format, any other title unchanged. Display only: lookups,
 * matching and navigation keep the stored title.
 */
export function displayPageTitle(title: string): string {
  return isDateFormattedPage(title)
    ? formatJournalTitle(title, readPreference(PREFERENCES.journalDateFormat))
    : title
}

/**
 * `isDateFormattedPage` as a backend `PathGlob` pattern. The `[` keeps the
 * backend from substring-wrapping it, so it matches the whole title only.
 */
export const JOURNAL_PAGE_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'

export interface DayEntry {
  date: Date
  dateStr: string
  displayDate: string
  pageId: string | null
}
