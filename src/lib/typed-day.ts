import { formatDate } from '@/lib/date-utils'
import { parseDate, parseDottedDay } from '@/lib/parse-date'

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

/**
 * The ISO day a typed text names, or null. On top of `parseDate`, a weekday or
 * its beginning (`fri`) is that day of the coming week, today included, and `25.12.` the next
 * 25 December. `parseDate` must not take those: queries use it to tell a date from a word or a
 * number. Without its last dot, `1.2` stays a number here too.
 */
export function typedDay(text: string): string | null {
  const word = text.trim().toLowerCase()
  const weekday = word.length >= 3 ? WEEKDAYS.find((day) => day.startsWith(word)) : undefined
  if (weekday !== undefined) return parseDate(`this ${weekday}`)
  return parseDate(word) ?? (word.endsWith('.') ? parseDottedDay(word) : null)
}

/** `nov 20` or `20 nov`, its year perhaps after it. */
const MONTH_DAY = /^(?:[a-z]+\s+\d{1,2}|\d{1,2}\s+[a-z]+)(?<year>,?\s+\d{4})?$/i

/**
 * The ISO days a link's text names: the one `typedDay` reads and, for a month and
 * day without a year (`nov 20`), the last one that went by. The weekday a day is
 * shown with (`Fri, Nov 20`) is read past.
 */
export function linkedDays(text: string): string[] {
  const [, weekday, rest] = /^([a-z]{3,}),?\s+(.+)$/i.exec(text.trim()) ?? []
  const isWeekday = WEEKDAYS.some((day) => day.startsWith(weekday?.toLowerCase() ?? '-'))
  const shown = isWeekday && MONTH_DAY.test(rest ?? '') ? (rest ?? '') : text.trim()
  const next = typedDay(shown)
  if (next === null) return []
  const read = MONTH_DAY.exec(shown)
  if (read === null || read.groups?.['year'] !== undefined) return [next]
  const before = parseDate(`${Number(next.slice(0, 4)) - 1}${next.slice(4)}`)
  return before === null ? [next] : [next, before]
}

const SHORT_WORDS = new Map([
  ['tom', 'tomorrow'],
  ['eow', 'end of week'],
  ['eom', 'end of month'],
])

/** The next `15th`, today included, in a month long enough to have it. */
function nextDayOfMonth(day: number): string | null {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  // Two months in a row can miss it: on January 31, the next 30th is in March.
  for (const ahead of [0, 1, 2]) {
    const date = new Date(today.getFullYear(), today.getMonth() + ahead, day)
    if (date.getDate() === day && date >= today) return formatDate(date)
  }
  return null
}

/**
 * The ISO day a date field's text names, or null. On top of `typedDay`, `tom`,
 * `eow`, `eom`, `3d`, `3 days`, `15th` and `1.12`. `typedDay` must not take those: the
 * palette and the link picker would offer a day for the page or tag "tom".
 */
export function readDateField(text: string): string | null {
  const word = text.trim().toLowerCase()
  const nth = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(word)
  if (nth) return nextDayOfMonth(Number(nth[1]))
  return (
    typedDay(SHORT_WORDS.get(word) ?? word) ??
    parseDottedDay(word) ??
    parseDate(`+${word}`) ??
    parseDate(`in ${word}`)
  )
}
