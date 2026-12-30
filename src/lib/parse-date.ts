import { addDays, addMonths, addYears, endOfWeek } from 'date-fns'

import { formatDate, getWeekOptions, nextWeekStart } from '@/lib/date-utils'

// A Date whose time value is non-finite (NaN) renders as "Invalid time value"
// and makes date-fns `format` (via `formatDate`) throw a RangeError. The
// relative/natural paths build dates from an unbounded parsed count, so huge
// inputs (e.g. "+99999999999d", "in 99999999999 months") can overflow past the
// max representable Date. Returning null here preserves parseDate's documented
// total contract — callers rely on a null result, not a thrown exception.
function safeFormatDate(d: Date): string | null {
  if (Number.isNaN(d.getTime())) return null
  return formatDate(d)
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** The weekday (0 for Sunday) `word` is or begins, from three letters on: `fri`, `thurs`. */
export function readWeekday(word: string): number | null {
  if (word.length < 3) return null
  const day = WEEKDAYS.findIndex((name) => name.startsWith(word))
  return day === -1 ? null : day
}

function isValidDate(year: number, month: number, day: number): boolean {
  if (year < 100 || year > 9999) return false
  if (month < 1 || month > 12) return false
  if (day < 1) return false
  const maxDay = new Date(year, month, 0).getDate()
  return day <= maxDay
}

function buildDate(year: number, month: number, day: number): string | null {
  if (!isValidDate(year, month, day)) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseMonthName(name: string): number | undefined {
  return MONTH_NAMES[name.toLowerCase()]
}

// True if the given year/month/day forms a real calendar date (i.e. the
// constructed Date doesn't roll over into the following month, e.g. Feb 29 in a
// non-leap year overflowing to Mar 1).
function yearHolds(year: number, month: number, day: number): boolean {
  const d = new Date(year, month - 1, day)
  return d.getMonth() === month - 1 && d.getDate() === day
}

function defaultYear(month: number, day: number, today: Date): number {
  const currentYear = today.getFullYear()
  // Pick the natural candidate year first: this year, or next year when the
  // date has already passed this year.
  const candidate = new Date(currentYear, month - 1, day)
  const targetYear = candidate < today ? currentYear + 1 : currentYear
  // Guard against Feb 29 silently overflowing into March when the CHOSEN year
  // is not a leap year: advance to the nearest future year that can hold it.
  // This keys off whether the *chosen* year can hold the date, not just the
  // current year — otherwise, once Feb 29 has already passed in a leap year,
  // `targetYear` rolls forward to the next (non-leap) year and the date is
  // silently lost (buildDate rejects it). Only do this for an otherwise-
  // plausible month/day (month 1-12, day 1-31) that the chosen year can't
  // hold (the sole real case being Feb 29); a genuinely impossible month/day
  // is left for buildDate/isValidDate to reject, so we never loop unboundedly.
  if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && !yearHolds(targetYear, month, day)) {
    // Scan a bounded window of future years for one that can hold the date.
    // The only legitimate case is Feb 29, and a leap year occurs at least once
    // every 8 years, so an 8-year window always finds it. Impossible dates
    // (Feb 30/31, Apr/Jun/Sep/Nov 31) hold in NO year, so the bound is what
    // prevents an infinite loop — we fall through and let isValidDate reject.
    for (let year = targetYear + 1; year <= targetYear + 8; year += 1) {
      if (yearHolds(year, month, day)) return year
    }
  }
  return targetYear
}

function tryRelative(input: string, today: Date): string | null {
  const match = input.match(/^\+(\d+)([dwmy])$/i)
  if (!match) return null
  const n = Number.parseInt(match[1] as string, 10)
  const unit = match[2]?.toLowerCase()
  const result = new Date(today)
  if (unit === 'd') {
    result.setDate(result.getDate() + n)
  } else if (unit === 'w') {
    result.setDate(result.getDate() + n * 7)
  } else if (unit === 'm') {
    return safeFormatDate(addMonths(result, n))
  } else if (unit === 'y') {
    return safeFormatDate(addYears(result, n))
  }
  return safeFormatDate(result)
}

function tryNatural(input: string, today: Date): string | null {
  const lower = input.toLowerCase()

  if (lower === 'today') return formatDate(today)

  if (lower === 'tomorrow') {
    const d = new Date(today)
    d.setDate(d.getDate() + 1)
    return formatDate(d)
  }

  if (lower === 'yesterday') {
    const d = new Date(today)
    d.setDate(d.getDate() - 1)
    return formatDate(d)
  }

  if (lower === 'next week') return formatDate(nextWeekStart(today))

  if (lower === 'end of month') {
    const d = new Date(today.getFullYear(), today.getMonth() + 1, 0)
    return formatDate(d)
  }

  if (lower === 'this week') return formatDate(today)

  if (lower === 'end of week') return formatDate(endOfWeek(today, getWeekOptions()))

  if (lower === 'next month') return safeFormatDate(addMonths(today, 1))

  // addYears clamps Feb 29 to Feb 28 in a non-leap target year.
  if (lower === 'next year') return safeFormatDate(addYears(today, 1))

  // next: in the next week; this: today or later; last: strictly before today.
  const [, which, name] = lower.match(/^(next|this|last)\s+([a-z]+)$/) ?? []
  const weekday = readWeekday(name ?? '')
  if (weekday !== null) {
    const ahead = (from: Date): number => (weekday - from.getDay() + 7) % 7
    if (which === 'this') return formatDate(addDays(today, ahead(today)))
    if (which === 'last') return formatDate(addDays(today, ahead(today) - 7))
    const nextWeek = nextWeekStart(today)
    return formatDate(addDays(nextWeek, ahead(nextWeek)))
  }

  const inMatch = lower.match(/^in\s+(\d+|an?)\s+(days?|weeks?|months?|years?)$/)
  if (inMatch) {
    const n = Number.parseInt((inMatch[1] as string).replace(/^an?$/, '1'), 10)
    const unit = inMatch[2] as string
    const d = new Date(today)
    if (unit.startsWith('day')) {
      d.setDate(d.getDate() + n)
    } else if (unit.startsWith('week')) {
      d.setDate(d.getDate() + n * 7)
    } else if (unit.startsWith('month')) {
      return safeFormatDate(addMonths(d, n))
    } else if (unit.startsWith('year')) {
      return safeFormatDate(addYears(d, n))
    }
    return safeFormatDate(d)
  }

  return null
}

function tryIso(input: string): string | null {
  const match = input.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/)
  if (!match) return null
  const year = Number.parseInt(match[1] as string, 10)
  const month = Number.parseInt(match[2] as string, 10)
  const day = Number.parseInt(match[3] as string, 10)
  return buildDate(year, month, day)
}

function tryMonthName(input: string): string | null {
  // "Apr 15, 2026" or "April 15 2026"
  const m1 = input.match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i)
  if (m1) {
    const month = parseMonthName(m1[1] as string)
    if (month === undefined) return null
    const day = Number.parseInt(m1[2] as string, 10)
    const year = Number.parseInt(m1[3] as string, 10)
    return buildDate(year, month, day)
  }

  // "15 April 2026" or "15 Apr 2026"
  const m2 = input.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})$/i)
  if (m2) {
    const day = Number.parseInt(m2[1] as string, 10)
    const month = parseMonthName(m2[2] as string)
    if (month === undefined) return null
    const year = Number.parseInt(m2[3] as string, 10)
    return buildDate(year, month, day)
  }

  // "15-Apr-2026"
  const m3 = input.match(/^(\d{1,2})-([A-Za-z]+)-(\d{4})$/)
  if (m3) {
    const day = Number.parseInt(m3[1] as string, 10)
    const month = parseMonthName(m3[2] as string)
    if (month === undefined) return null
    const year = Number.parseInt(m3[3] as string, 10)
    return buildDate(year, month, day)
  }

  return null
}

function tryNoYear(input: string, today: Date): string | null {
  // "Apr 15", "April 15" or "Apr 15th"
  const m1 = input.match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?$/i)
  if (m1) {
    const month = parseMonthName(m1[1] as string)
    if (month === undefined) return null
    const day = Number.parseInt(m1[2] as string, 10)
    const year = defaultYear(month, day, today)
    return buildDate(year, month, day)
  }

  // "15 Apr" or "15 April"
  const m2 = input.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)$/i)
  if (m2) {
    const day = Number.parseInt(m2[1] as string, 10)
    const month = parseMonthName(m2[2] as string)
    if (month === undefined) return null
    const year = defaultYear(month, day, today)
    return buildDate(year, month, day)
  }

  // "MM-DD" or "MM/DD" (also handles "DD-MM" / "DD/MM" as a fallback)
  const m3 = input.match(/^(\d{1,2})[/-](\d{1,2})$/)
  if (m3) {
    const a = Number.parseInt(m3[1] as string, 10)
    const b = Number.parseInt(m3[2] as string, 10)
    // Mirror tryAmbiguousNumeric: if the first number can't be a month, it must
    // be a day → DD-MM.
    if (a > 12) {
      const year = defaultYear(b, a, today)
      return buildDate(year, b, a)
    }
    // Otherwise try MM-DD first, falling back to DD-MM.
    const mmddYear = defaultYear(a, b, today)
    const mmdd = buildDate(mmddYear, a, b)
    if (mmdd) return mmdd
    const ddmmYear = defaultYear(b, a, today)
    return buildDate(ddmmYear, b, a)
  }

  return null
}

function tryAmbiguousNumeric(input: string): string | null {
  // DD-MM-YYYY or MM-DD-YYYY
  const match = input.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/)
  if (!match) return null
  const a = Number.parseInt(match[1] as string, 10)
  const b = Number.parseInt(match[2] as string, 10)
  const year = Number.parseInt(match[3] as string, 10)

  // Dates with dots are written day first everywhere.
  if (input.includes('.')) return buildDate(year, b, a)
  // If first number > 12, it must be a day → DD-MM-YYYY
  if (a > 12) {
    return buildDate(year, b, a)
  }
  // Otherwise try MM-DD-YYYY first
  const mmdd = buildDate(year, a, b)
  if (mmdd) return mmdd
  // Fall back to DD-MM-YYYY
  return buildDate(year, b, a)
}

/**
 * A day written with dots and no full year: "1.12." or "1.12" is the next such
 * day, "24.12.26" a day of 2026. For a date field only: `parseDate` must not
 * take these, a query's "1.12" is a number or a version.
 */
export function parseDottedDay(input: string): string | null {
  const match = input.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2})?)?$/)
  if (!match) return null
  const [day, month] = [Number(match[1]), Number(match[2])]
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const year = match[3] === undefined ? defaultYear(month, day, today) : 2000 + Number(match[3])
  return buildDate(year, month, day)
}

/**
 * Parse a flexible date input string and normalize to YYYY-MM-DD.
 * Returns null if the input cannot be parsed.
 *
 * Supports: ISO, European, US, short year, no year, month names,
 * natural language (today, tomorrow, next/this/last Monday or mon, this week, end of week,
 * next month, next year, in 2 years, in a week), relative (+3d, +1w, +1y).
 */
export function parseDate(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed.length === 0) return null

  const today = new Date()
  today.setHours(0, 0, 0, 0)

  return (
    tryRelative(trimmed, today) ??
    tryNatural(trimmed, today) ??
    tryIso(trimmed) ??
    tryMonthName(trimmed) ??
    tryNoYear(trimmed, today) ??
    tryAmbiguousNumeric(trimmed) ??
    null
  )
}
