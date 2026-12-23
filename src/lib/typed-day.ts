import { formatDate } from '@/lib/date-utils'
import { parseDate } from '@/lib/parse-date'

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

/**
 * The ISO day a typed text names, or null. On top of `parseDate`, a weekday or
 * its beginning (`fri`) is that day of the coming week, today included.
 * `parseDate` must not take those: queries use it to tell a date from a word.
 */
export function typedDay(text: string): string | null {
  const word = text.trim().toLowerCase()
  const weekday = word.length >= 3 ? WEEKDAYS.find((day) => day.startsWith(word)) : undefined
  return parseDate(weekday === undefined ? word : `this ${weekday}`)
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
 * `eow`, `eom`, `3d`, `3 days` and `15th`. `typedDay` must not take those: the
 * palette and the link picker would offer a day for the page or tag "tom".
 */
export function readDateField(text: string): string | null {
  const word = text.trim().toLowerCase()
  const nth = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(word)
  if (nth) return nextDayOfMonth(Number(nth[1]))
  if (/^\d+[dwmy]$/.test(word)) return parseDate(`+${word}`)
  if (/^\d+ +[a-z]+$/.test(word)) return parseDate(`in ${word}`) ?? parseDate(word)
  return typedDay(SHORT_WORDS.get(word) ?? word)
}
