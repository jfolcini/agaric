import { afterEach, describe, expect, it, vi } from 'vitest'

import { LAST_EDITED_BUCKETS, parseEditedValue } from '@/lib/last-edited'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/**
 * Runs `body` in `tz`, or skips it where the worker ignores `process.env.TZ`
 * (the `pool: 'threads'` the Stryker runner forces): `offset`, the zone's
 * minutes behind UTC on 1 December 2026, must hold there.
 */
function inZone(tz: string, offset: number, body: () => void): void {
  vi.stubEnv('TZ', tz)
  if (new Date(Date.UTC(2026, 11, 1)).getTimezoneOffset() === offset) body()
}

const inNewYork = (body: () => void) => inZone('America/New_York', 300, body)
const inBerlin = (body: () => void) => inZone('Europe/Berlin', -60, body)

const FIRST = '1970-01-01T00:00:00.000Z'
const LAST = '9999-12-31T23:59:59.999Z'

describe('parseEditedValue', () => {
  it('reads each named window by its word', () => {
    expect(LAST_EDITED_BUCKETS.map(({ word }) => [word, parseEditedValue(word)])).toEqual([
      ['today', { type: 'Rolling', days: 1 }],
      ['this-week', { type: 'Rolling', days: 7 }],
      ['this-month', { type: 'Rolling', days: 30 }],
      ['older', { type: 'OlderThan', days: 30 }],
    ])
  })

  it('reads a number of days', () => {
    expect(parseEditedValue('1d')).toEqual({ type: 'Rolling', days: 1 })
    expect(parseEditedValue('120d')).toEqual({ type: 'Rolling', days: 120 })
    expect(parseEditedValue('999999d')).toEqual({ type: 'Rolling', days: 999_999 })
  })

  it.each([
    '',
    'soon',
    'Today',
    'thisWeek',
    '0d',
    '07d',
    '-7d',
    '1.5d',
    '7',
    'd',
    '7days',
    'x7d',
    '1000000d',
    '2026-13-01',
    '2026-02-30',
    '>7d',
    '>=',
    '2026-12-03..2026-12-01',
    '2026-12-01..',
    '1..5',
    '=>2026-01-01',
    '<>2026-01-01',
    'x2026-01-01',
    '2026-01-01T10:00',
  ])('refuses %j', (value) => {
    expect(parseEditedValue(value)).toBeNull()
  })

  it.each([
    ['2026-12-01', '2026-12-01T05:00:00.000Z', '2026-12-02T04:59:59.999Z'],
    ['=2026-12-01', '2026-12-01T05:00:00.000Z', '2026-12-02T04:59:59.999Z'],
    ['>2026-12-01', '2026-12-02T05:00:00.000Z', LAST],
    ['>=2026-12-01', '2026-12-01T05:00:00.000Z', LAST],
    ['<2026-12-01', FIRST, '2026-12-01T04:59:59.999Z'],
    ['<=2026-12-01', FIRST, '2026-12-02T04:59:59.999Z'],
    ['2026-12-01..2026-12-03', '2026-12-01T05:00:00.000Z', '2026-12-04T04:59:59.999Z'],
  ])('%s is a window of local days', (value, start, end) => {
    inNewYork(() => {
      expect(parseEditedValue(value)).toEqual({ type: 'Range', start, end })
    })
  })

  it('a day the clocks change on is as long as it is', () => {
    inBerlin(() => {
      expect(parseEditedValue('2026-03-29')).toEqual({
        type: 'Range',
        start: '2026-03-28T23:00:00.000Z',
        end: '2026-03-29T21:59:59.999Z',
      })
    })
  })

  it('stays inside the years the engine reads', () => {
    inNewYork(() => {
      expect(parseEditedValue('0000-01-01')).toEqual({ type: 'Range', start: FIRST, end: FIRST })
      expect(parseEditedValue('>9999-12-31')).toEqual({ type: 'Range', start: LAST, end: LAST })
    })
  })

  it.each([
    ['late in the evening west of UTC', inNewYork, new Date(Date.UTC(2026, 11, 2, 4, 30))],
    ['just after midnight east of UTC', inBerlin, new Date(Date.UTC(2026, 10, 30, 23, 30))],
  ])("today's date holds an edit made now, %s", (_name, inItsZone, now) => {
    inItsZone(() => {
      vi.useFakeTimers({ now })
      const at = new Date().toISOString()
      const holds = (value: string) => {
        const window = parseEditedValue(value)
        return window?.type === 'Range' && window.start <= at && at <= window.end
      }
      expect(['2026-11-30', '2026-12-01', '2026-12-02'].filter(holds)).toEqual(['2026-12-01'])
    })
  })
})
