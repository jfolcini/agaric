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
