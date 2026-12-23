import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { parseDate } from '@/lib/parse-date'
import { typedDay } from '@/lib/typed-day'

beforeEach(() => {
  vi.useFakeTimers()
  // A Wednesday.
  vi.setSystemTime(new Date(2026, 11, 23, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

it.each([
  ['tomorrow', '2026-12-24'],
  [' Tomorrow ', '2026-12-24'],
  ['fri', '2026-12-25'],
  [' fri', '2026-12-25'],
  ['Friday', '2026-12-25'],
  ['wed', '2026-12-23'],
  ['tues', '2026-12-29'],
  ['2027-01-02', '2027-01-02'],
  ['fr', null],
  ['fridays', null],
  ['roadmap', null],
  ['', null],
])('reads %j as %j', (text, day) => {
  expect(typedDay(text)).toBe(day)
})

it('leaves a bare weekday a word for parseDate, which queries ask', () => {
  expect(parseDate('friday')).toBeNull()
})
