/**
 * How a value typed in a filter is read: a number, a date, a range of either,
 * a `[[page]]`, or text. Quotes make any of them text.
 */

import type { PropertyValue } from '@/lib/bindings'
import { isIsoDate } from '@/lib/search-query/is-iso-date'

type Ordered = Extract<PropertyValue, { type: 'Num' | 'Date' }>

/** A finite number or an ISO date, as `infer_property_value` (Rust) reads them, else `null`. */
export function readOrdered(raw: string): Ordered | null {
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
    const value = Number(raw)
    if (Number.isFinite(value)) return { type: 'Num', value }
  }
  return isIsoDate(raw) ? { type: 'Date', value: raw } : null
}

/**
 * `from..to`, both ends included. `invalid` when only one end is a number or a
 * date, the two are of different kinds, or they are the wrong way round; `null`
 * for text that is no range.
 */
export function readRange(raw: string): { from: Ordered; to: Ordered } | 'invalid' | null {
  const dots = raw.indexOf('..')
  if (dots < 0) return null
  const from = readOrdered(raw.slice(0, dots))
  const to = readOrdered(raw.slice(dots + 2))
  if (from === null && to === null) return null
  const inOrder =
    (from?.type === 'Num' && to?.type === 'Num' && Number(from.value) <= Number(to.value)) ||
    (from?.type === 'Date' && to?.type === 'Date' && from.value <= to.value)
  return inOrder && from && to ? { from, to } : 'invalid'
}

/** The word for the page a query block is on, where a filter takes a `[[page]]`. */
export const THIS_PAGE = 'this-page'

/**
 * `raw` with the word `today` in it, alone or as an end of a range of dates, as
 * a function of the day; `null` for text without it.
 */
export function readToday(raw: string): ((today: string) => string) | null {
  const ends = raw.split('..')
  const reads =
    ends.length <= 2 &&
    ends.includes('today') &&
    ends.every((end) => end === 'today' || isIsoDate(end))
  return reads ? (today) => ends.map((end) => (end === 'today' ? today : end)).join('..') : null
}

/** The ISO day `days` after `day`. */
const LAST_DAY = '9999-12-31'

/** The ISO day `days` after `day`, and no later than the last one the engine reads. */
export function shiftDay(day: string, days: number): string {
  if (day === LAST_DAY && days > 0) return LAST_DAY
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** What `[[…]]` names, trimmed: a page's title or a chip's id. `null` without the brackets. */
export function pageRef(raw: string): string | null {
  const inner = raw.startsWith('[[') && raw.endsWith(']]') ? raw.slice(2, -2) : null
  return inner === null || inner.includes(']]') ? null : inner.trim()
}

/** Whether bare `raw` is read as anything but text, so text spelled that way needs its quotes. */
export function readsAsTyped(raw: string): boolean {
  return (
    raw === THIS_PAGE ||
    readToday(raw) !== null ||
    readOrdered(raw) !== null ||
    readRange(raw) !== null ||
    pageRef(raw) !== null
  )
}
