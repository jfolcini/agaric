/**
 * The windows of the last-edited filter: the four named ones every surface
 * offers, and what the value of an `edited:` token names.
 */

import type { LastEditedSpec } from '@/lib/bindings'
import { localDate } from '@/lib/datetime-value'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import { readRange } from '@/lib/search-query/property-value'

/** The named windows: `key` is their label's, `word` their `edited:` value. */
export const LAST_EDITED_BUCKETS = [
  { key: 'today', word: 'today', spec: { type: 'Rolling', days: 1 } },
  { key: 'thisWeek', word: 'this-week', spec: { type: 'Rolling', days: 7 } },
  { key: 'thisMonth', word: 'this-month', spec: { type: 'Rolling', days: 30 } },
  { key: 'older', word: 'older', spec: { type: 'OlderThan', days: 30 } },
] as const satisfies ReadonlyArray<{ key: string; word: string; spec: LastEditedSpec }>

// Six digits keep the engine's date arithmetic inside the years SQLite can count.
const DAYS = /^([1-9]\d{0,5})d$/
const DATE = /^([<>]=?|=)?(.*)$/

/** The last instant of a four-digit year, which an open end is sent as. */
const LAST_MS = Date.parse('9999-12-31T23:59:59.999Z')

const iso = (ms: number): string => new Date(Math.min(Math.max(ms, 0), LAST_MS)).toISOString()

/** The instants from `start` up to, not including, `end`. */
const range = (start: number, end: number): LastEditedSpec => ({
  type: 'Range',
  start: iso(start),
  end: iso(end - 1),
})

/**
 * The window an `edited:` value names, or `null` when it names none. A day is
 * the device's local day, sent as the instants it starts and ends at, because
 * the engine reads a bare date as a UTC day.
 */
export function parseEditedValue(value: string): LastEditedSpec | null {
  const bucket = LAST_EDITED_BUCKETS.find(({ word }) => word === value)
  if (bucket) return bucket.spec
  const days = DAYS.exec(value)
  if (days) return { type: 'Rolling', days: Number(days[1]) }
  const dates = readRange(value)
  if (dates !== null && dates !== 'invalid' && dates.from.type === 'Date') {
    const [from, to] = [dates.from.value, String(dates.to.value)]
    return range(localDate(from, 0, 0).getTime(), localDate(to, 24, 0).getTime())
  }
  const [, op = '', day = ''] = DATE.exec(value) ?? []
  if (!isIsoDate(day)) return null
  const start = localDate(day, 0, 0).getTime()
  const next = localDate(day, 24, 0).getTime()
  switch (op) {
    case '<': {
      return range(0, start)
    }
    case '<=': {
      return range(0, next)
    }
    case '>': {
      return range(next, Infinity)
    }
    case '>=': {
      return range(start, Infinity)
    }
    default: {
      return range(start, next)
    }
  }
}
