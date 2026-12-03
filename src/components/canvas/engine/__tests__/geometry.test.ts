/**
 * geometry (#7214): how tall a card's shape must be to hold its text; where a connector leaves and
 * enters its cards, the curve between them and the arrowheads drawn at its ends; how far a point
 * lies from a connector, and where its middle is.
 */

import { describe, expect, it } from 'vitest'

import {
  ARROW_LENGTH,
  connectorDistance,
  connectorMidpoint,
  connectorPaths,
  distanceToCubic,
  facingSides,
  fitHeight,
  sidePoint,
} from '@/components/canvas/engine/geometry'

const box = (x: number, y: number, w = 240, h = 120) => ({ x, y, w, h })

/** The points of a path's commands, in order. */
const points = (d: string): Array<[number, number]> =>
  [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])])

describe('fitHeight', () => {
  it('is the text’s height in a rectangle, √2 times it in an ellipse, twice it in a diamond', () => {
    expect(fitHeight(undefined, 100)).toBe(100)
    // Rounded up to a whole pixel: a rect stores whole numbers (`parseRect`).
    expect(fitHeight('ellipse', 100)).toBe(Math.ceil(100 * Math.SQRT2))
    expect(fitHeight('diamond', 100)).toBe(200)
  })

  it('needs no height for no text', () => {
    expect(fitHeight('diamond', 0)).toBe(0)
  })
})

describe('sidePoint', () => {
  it('is the midpoint of each side', () => {
    const r = box(100, 50, 200, 80)
    expect(sidePoint(r, 'top')).toEqual({ x: 200, y: 50 })
    expect(sidePoint(r, 'right')).toEqual({ x: 300, y: 90 })
    expect(sidePoint(r, 'bottom')).toEqual({ x: 200, y: 130 })
    expect(sidePoint(r, 'left')).toEqual({ x: 100, y: 90 })
  })
})

describe('facingSides', () => {
  it('joins cards side by side at the sides that face, whichever is the source', () => {
    expect(facingSides(box(0, 0), box(400, 0))).toEqual(['right', 'left'])
    expect(facingSides(box(400, 0), box(0, 0))).toEqual(['left', 'right'])
  })

  it('joins stacked cards at top and bottom, whichever is the source', () => {
    expect(facingSides(box(0, 0), box(0, 300))).toEqual(['bottom', 'top'])
    expect(facingSides(box(0, 300), box(0, 0))).toEqual(['top', 'bottom'])
  })

  it('picks the axis with the wider gap for cards apart on both', () => {
    // 160 apart across, 180 down.
    expect(facingSides(box(0, 0), box(400, 300))).toEqual(['bottom', 'top'])
    // 260 apart across, 80 down.
    expect(facingSides(box(0, 0), box(500, 200))).toEqual(['right', 'left'])
  })

  it('measures the gap between the boxes, so a tall card sits beside one lower than its top', () => {
    // A card drawn 300 tall reaches down past the other's top: they sit side by side.
    expect(facingSides(box(0, 0, 240, 300), box(300, 250))).toEqual(['right', 'left'])
  })
})

describe('connectorPaths', () => {
  const a = box(0, 0)
  const b = box(400, 0)

  it('runs a curve along the side normals and ends in an arrow whose tip is on the target', () => {
    const { line, heads } = connectorPaths(a, b, undefined)

    const [start, c1, c2, end] = points(line)
    expect(start).toEqual([240, 60])
    // Each control point lies out along its side's normal.
    expect(c1?.[1]).toBe(60)
    expect(c1?.[0]).toBeGreaterThan(240)
    expect(c2?.[1]).toBe(60)
    expect(c2?.[0]).toBeLessThan(400 - ARROW_LENGTH)
    // The line stops at the arrow's base, so its end does not show past the tip.
    expect(end).toEqual([400 - ARROW_LENGTH, 60])
    const [tip, ...base] = points(heads)
    expect(tip).toEqual([400, 60])
    expect(base).toHaveLength(2)
    for (const [x] of base) expect(x).toBe(400 - ARROW_LENGTH)
  })

  it('draws no arrow for `none`, and one at each end for `both`', () => {
    const none = connectorPaths(a, b, 'none')
    expect(none.heads).toBe('')
    expect(points(none.line).at(-1)).toEqual([400, 60])

    const both = connectorPaths(a, b, 'both')
    const tips = points(both.heads).filter((_, i) => i % 3 === 0)
    expect(tips).toEqual([
      [240, 60],
      [400, 60],
    ])
    expect(points(both.line)[0]).toEqual([240 + ARROW_LENGTH, 60])
  })

  it('points the arrow into the target from any side', () => {
    const [tip, left, right] = points(connectorPaths(box(0, 0), box(0, 300), undefined).heads)
    expect(tip).toEqual([120, 300])
    expect(left?.[1]).toBe(300 - ARROW_LENGTH)
    expect(right?.[1]).toBe(300 - ARROW_LENGTH)
  })
})

describe('distanceToCubic', () => {
  const pt = (x: number, y: number) => ({ x, y })

  it('is the distance to a straight curve, and to its nearer end past either end', () => {
    const straight = { from: pt(0, 0), c1: pt(100, 0), c2: pt(200, 0), to: pt(300, 0) }

    expect(distanceToCubic(straight, pt(150, 5))).toBeCloseTo(5, 6)
    expect(distanceToCubic(straight, pt(-4, 3))).toBeCloseTo(5, 6)
    expect(distanceToCubic(straight, pt(304, -3))).toBeCloseTo(5, 6)
    expect(distanceToCubic(straight, pt(42, 0))).toBeCloseTo(0, 6)
  })

  it('follows the bend, not the chord between the ends', () => {
    // A U from (0, 0) down to (50, 75) and back up to (100, 0).
    const bend = { from: pt(0, 0), c1: pt(0, 100), c2: pt(100, 100), to: pt(100, 0) }

    expect(distanceToCubic(bend, pt(50, 75))).toBeCloseTo(0, 1)
    expect(distanceToCubic(bend, pt(50, 80))).toBeCloseTo(5, 1)
    // Inside the U: 35 from its bottom, though 40 from the chord.
    expect(distanceToCubic(bend, pt(50, 40))).toBeCloseTo(35, 1)
    // Measured along chords: within a tenth of a pixel of the true 11.35.
    expect(Math.abs(distanceToCubic(bend, pt(-10, 20)) - 11.35)).toBeLessThan(0.1)
  })
})

describe('connectorDistance', () => {
  const a = box(0, 0)
  const b = box(400, 0)

  it('is the distance to the curve as drawn', () => {
    expect(connectorDistance(a, b, undefined, { x: 320, y: 66 })).toBeCloseTo(6, 6)
    expect(connectorDistance(a, b, undefined, { x: 320, y: 50 })).toBeCloseTo(10, 6)
  })

  it('reaches along an arrowhead to its tip, past where the line stops', () => {
    // The line stops 12 px short of Beta; the arrow's tip is on Beta's edge.
    expect(connectorDistance(a, b, undefined, { x: 399, y: 60 })).toBeCloseTo(0, 6)
    expect(connectorDistance(a, b, 'both', { x: 241, y: 60 })).toBeCloseTo(0, 6)
    expect(connectorDistance(a, b, 'none', { x: 399, y: 60 })).toBeCloseTo(0, 6)
  })

  it('follows a connector between stacked cards', () => {
    expect(connectorDistance(a, box(0, 300), undefined, { x: 124, y: 210 })).toBeCloseTo(4, 6)
  })
})

describe('connectorMidpoint', () => {
  it('is halfway between the facing sides, with the direction the connector runs there', () => {
    const across = connectorMidpoint(box(0, 0), box(400, 0))
    expect(across.at).toEqual({ x: 320, y: 60 })
    expect(across.along.y).toBe(0)
    expect(across.along.x).toBeGreaterThan(0)

    const down = connectorMidpoint(box(0, 0), box(0, 300))
    expect(down.at).toEqual({ x: 120, y: 210 })
    expect(down.along.x).toBe(0)
    expect(down.along.y).toBeGreaterThan(0)
  })
})
