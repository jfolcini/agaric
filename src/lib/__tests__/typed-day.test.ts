import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { parseDate } from '@/lib/parse-date'
import { linkedDays, readDateField, typedDay } from '@/lib/typed-day'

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
  ['thu', '2026-12-24'],
  ['sat', '2026-12-26'],
  ['sun', '2026-12-27'],
  ['mon', '2026-12-28'],
  ['tues', '2026-12-29'],
  ['2027-01-02', '2027-01-02'],
  ['fr', null],
  ['fridays', null],
  ['roadmap', null],
  ['', null],
])('reads %j as %j', (text, day) => {
  expect(typedDay(text)).toBe(day)
})

it.each([
  ['nov 20', ['2027-11-20', '2026-11-20']],
  ['20 nov', ['2027-11-20', '2026-11-20']],
  ['Fri, Nov 20', ['2027-11-20', '2026-11-20']],
  ['dec 24', ['2026-12-24', '2025-12-24']],
  ['feb 29', ['2028-02-29', '2024-02-29']],
  ['Fri, Nov 20, 2026', ['2026-11-20']],
  ['nov 20 2026', ['2026-11-20']],
  ['tomorrow', ['2026-12-24']],
  ['fri', ['2026-12-25']],
  ['mon plans', []],
  ['the 20', []],
  ['', []],
])('reads %j in a link as %j', (text, days) => {
  expect(linkedDays(text)).toEqual(days)
})

it('finds the last Feb 29 past a century without one', () => {
  vi.setSystemTime(new Date(2103, 5, 1, 12))
  expect(linkedDays('feb 29')).toEqual(['2104-02-29', '2096-02-29'])
})

it.each(['friday next week', 'sat tomorrow', 'monday today'])(
  'reads a weekday past before a month and day alone: %j names no day',
  (text) => {
    expect(linkedDays(text)).toEqual([])
  },
)

it('leaves a bare weekday a word for parseDate, which queries ask', () => {
  expect(parseDate('friday')).toBeNull()
})

it.each([
  ['fri', '2026-12-25'],
  [' Tom ', '2026-12-24'],
  ['tmr', '2026-12-24'],
  ['tmrw', '2026-12-24'],
  ['a week', '2026-12-30'],
  ['in a week', '2026-12-30'],
  ['next fri', '2027-01-01'],
  ['dec 31st', '2026-12-31'],
  ['3d', '2026-12-26'],
  ['2W', '2027-01-06'],
  ['1m', '2027-01-23'],
  ['1y', '2027-12-23'],
  ['3 days', '2026-12-26'],
  ['1  week', '2026-12-30'],
  ['eow', '2026-12-27'],
  ['EOM', '2026-12-31'],
  ['23rd', '2026-12-23'],
  ['31st', '2026-12-31'],
  ['15th', '2027-01-15'],
  ['2nd', '2027-01-02'],
  ['15 apr', '2027-04-15'],
  ['+3d', '2026-12-26'],
  ['2027-01-02', '2027-01-02'],
  ['0th', null],
  ['32nd', null],
  ['4 115th', null],
  ['15th x', null],
  ['3 dogs', null],
  ['3', null],
  ['tomb', null],
  ['constructor', null],
  ['', null],
])('a date field reads %j as %j', (text, day) => {
  expect(readDateField(text)).toBe(day)
})

it('a day of the month skips the months that do not have it', () => {
  // January 31, 2027: February has no 29th or 30th.
  vi.setSystemTime(new Date(2027, 0, 31, 12))
  expect(readDateField('30th')).toBe('2027-03-30')
  expect(readDateField('28th')).toBe('2027-02-28')
})

it.each(['tom', 'tmr', 'a week', 'eow', 'eom', '3d', '3 days', '15th'])(
  'only a date field takes %j: the palette and the queries keep it a word',
  (word) => {
    expect(typedDay(word)).toBeNull()
    expect(parseDate(word)).toBeNull()
  },
)

it.each([
  ['1.12.', '2027-12-01'],
  // Today is the next 23 December.
  ['23.12.', '2026-12-23'],
  ['1.1.', '2027-01-01'],
  ['29.2.', '2028-02-29'],
  ['1.13.', null],
  ['31.4.', null],
])('a date field and the palette read %j as %j, and queries do not', (text, day) => {
  expect([readDateField(text), typedDay(text)]).toEqual([day, day])
  expect(parseDate(text)).toBeNull()
})

it.each([
  ['24.12', '2026-12-24'],
  ['24.12.26', '2026-12-24'],
])('only a date field reads %j as %j: elsewhere it is a number or a version', (text, day) => {
  expect(readDateField(text)).toBe(day)
  expect([typedDay(text), parseDate(text)]).toEqual([null, null])
})

it('reads a dotted day with its year everywhere', () => {
  expect([readDateField, typedDay, parseDate].map((read) => read('1.12.2026'))).toEqual(
    Array(3).fill('2026-12-01'),
  )
})
