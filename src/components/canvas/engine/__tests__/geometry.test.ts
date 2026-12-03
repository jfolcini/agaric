/**
 * geometry (#7214): how tall a card's shape must be to hold its text; where a connector leaves and
 * enters its cards, the curve between them and the arrowheads drawn at its ends.
 */

import { describe, expect, it } from 'vitest'

import {
  ARROW_LENGTH,
  connectorPaths,
  facingSides,
  fitHeight,
  INSCRIBED,
  sidePoint,
} from '@/components/canvas/engine/geometry'

const box = (x: number, y: number, w = 240, h = 120) => ({ x, y, w, h })

/** The points of a path's commands, in order. */
const points = (d: string): Array<[number, number]> =>
  [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])])

describe('fitHeight', () => {
  it('is the text’s height in a rectangle, √2 times it in an ellipse, twice it in a diamond', () => {
    expect(fitHeight(undefined, 100)).toBe(100)
    expect(fitHeight('ellipse', 100)).toBeCloseTo(100 * Math.SQRT2, 9)
    expect(fitHeight('diamond', 100)).toBe(200)
  })

  it('makes the shape’s inscribed box exactly as tall as the text', () => {
    for (const shape of [undefined, 'ellipse', 'diamond'] as const) {
      expect(fitHeight(shape, 57) * INSCRIBED[shape ?? 'rectangle']).toBeCloseTo(57, 9)
    }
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
