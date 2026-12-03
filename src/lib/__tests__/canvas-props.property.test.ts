/**
 * canvas-props (#7214): the `canvas_rect` codec reads back what it wrote and reads anything else
 * as absent, never throwing; the marker check.
 */

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { makePropertyRow } from '@/__tests__/fixtures'
import { formatRect, isCanvasPage, parseRect } from '@/lib/canvas-props'

const arbRect = fc.record({
  x: fc.integer(),
  y: fc.integer(),
  w: fc.integer({ min: 1 }),
  h: fc.integer({ min: 1 }),
})

describe('canvas_rect codec', () => {
  it('parseRect(formatRect(r)) is r for every integer rect', () => {
    fc.assert(
      fc.property(arbRect, (r) => {
        expect(parseRect(formatRect(r))).toEqual(r)
      }),
    )
  })

  it('formatRect writes compact JSON', () => {
    expect(formatRect({ x: -10, y: 20, w: 240, h: 120 })).toBe('[-10,20,240,120]')
  })

  it('parseRect never throws, and what it returns is a valid rect', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
        const r = parseRect(text)
        if (r === null) return
        expect([r.x, r.y, r.w, r.h].every(Number.isInteger)).toBe(true)
        expect(r.w).toBeGreaterThanOrEqual(1)
        expect(r.h).toBeGreaterThanOrEqual(1)
      }),
    )
  })

  it.each([
    ['not JSON', '[0,0,240'],
    ['not an array', '{"x":0,"y":0,"w":240,"h":120}'],
    ['too few numbers', '[0,0,240]'],
    ['too many numbers', '[0,0,240,120,5]'],
    ['a fraction', '[0.5,0,240,120]'],
    ['a string member', '["0",0,240,120]'],
    ['a null member', '[null,0,240,120]'],
    ['a number too large to be finite', '[1e999,0,240,120]'],
    ['no width', '[0,0,0,120]'],
    ['a negative height', '[0,0,240,-1]'],
    ['an empty string', ''],
  ])('reads %s as absent', (_name, text) => {
    expect(parseRect(text)).toBeNull()
  })

  it('reads a missing value as absent', () => {
    expect(parseRect(null)).toBeNull()
    expect(parseRect(undefined)).toBeNull()
  })
})

describe('isCanvasPage', () => {
  it('is true only where the marker is set', () => {
    expect(isCanvasPage([makePropertyRow({ key: 'canvas', value_text: 'true' })])).toBe(true)
    expect(isCanvasPage([makePropertyRow({ key: 'canvas', value_text: 'false' })])).toBe(false)
    expect(isCanvasPage([makePropertyRow({ key: 'template', value_text: 'true' })])).toBe(false)
    expect(isCanvasPage([])).toBe(false)
    expect(isCanvasPage(undefined)).toBe(false)
  })
})
