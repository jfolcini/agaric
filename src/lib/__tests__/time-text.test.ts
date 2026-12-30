import { describe, expect, it } from 'vitest'

import { parseTimeText } from '@/lib/time-text'

describe('parseTimeText', () => {
  it.each([
    ['830', '08:30'],
    ['0830', '08:30'],
    ['8:30', '08:30'],
    ['17.45', '17:45'],
    ['17h45', '17:45'],
    ['17h', '17:00'],
    ['9 Uhr', '09:00'],
    ['9:30 Uhr', '09:30'],
    ['9 Uhr 30', '09:30'],
    ['7', '07:00'],
    ['0915p', '21:15'],
    ['9:15 p.m.', '21:15'],
    ['9 PM', '21:00'],
    ['12:05 am', '00:05'],
    ['12pm', '12:00'],
    ['  23:59 ', '23:59'],
  ])('reads %s as %s', (text, time) => {
    expect(parseTimeText(text)).toBe(time)
  })

  it.each(['', '24:00', '9:60', '13pm', '0 am', '8:3', '12345', 'noon', '9:15 PM tomorrow'])(
    'takes %j for no time',
    (text) => {
      expect(parseTimeText(text)).toBeNull()
    },
  )
})
