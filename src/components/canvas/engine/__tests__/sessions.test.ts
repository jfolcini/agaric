/**
 * The canvas's gesture reducers: where a drag or a nudge puts cards, how a handle resizes
 * one, what a marquee spans, what a connect drop adds, what a toolbar's style does to a card and
 * to a connector, what deleting a connector leaves, and where a new card finds a free spot.
 */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { fitHeight, SIDES } from '@/components/canvas/engine/geometry'
import {
  besideSpot,
  CARD_GAP,
  centredOn,
  connected,
  disconnected,
  dragged,
  edgeRestyled,
  freeSpot,
  type Handle,
  HANDLES,
  MIN_CARD,
  rectBetween,
  resized,
  restyled,
  shifted,
  snap,
  spotsFrom,
  toggled,
} from '@/components/canvas/engine/sessions'
import { type CanvasRect, formatRect, parseRect } from '@/lib/canvas-props'

const rec = (id: string, x: number, y: number) => ({ id, x, y, w: 240, h: 120 })
const origin = (...cards: Array<ReturnType<typeof rec>>) => new Map(cards.map((c) => [c.id, c]))

describe('snap', () => {
  it('rounds to the nearest line of the 10 px grid, halves upward', () => {
    expect([0, 4, 5, 14.9, 15, 203].map(snap)).toEqual([0, 0, 10, 10, 20, 200])
    expect([-6, -15, -16].map(snap)).toEqual([-10, -10, -20])
  })
})

describe('dragged', () => {
  it('lands the grabbed card on the grid', () => {
    expect(dragged(origin(rec('A', 0, 0)), 'A', 203, 96)).toEqual([rec('A', 200, 100)])
  })

  it('leaves the card where it was for a travel under half a grid step, either way', () => {
    expect(dragged(origin(rec('A', 0, 0)), 'A', -4, 4)).toEqual([rec('A', 0, 0)])
  })

  it('snaps a card that sat off the grid, even with no travel', () => {
    expect(dragged(origin(rec('A', 13, 27)), 'A', 0, 0)).toEqual([rec('A', 10, 30)])
  })

  it('moves the other cards by the grabbed card’s snapped travel, keeping their offsets', () => {
    const cards = origin(rec('A', 0, 0), rec('B', 403, 7), rec('C', -55, 300))

    // B, off the grid, is grabbed: it travels (+7, -7) to land on (410, 0), and so do the others.
    expect(dragged(cards, 'B', 4, -4)).toEqual([
      rec('A', 7, -7),
      rec('B', 410, 0),
      rec('C', -48, 293),
    ])
  })

  it('leaves the origin’s records as they were', () => {
    const a = rec('A', 0, 0)
    const cards = origin(a)

    const moved = dragged(cards, 'A', 50, 50)

    expect(moved[0]).not.toBe(a)
    expect(cards.get('A')).toEqual(rec('A', 0, 0))
  })

  it('moves nothing when the grabbed card is not among them', () => {
    expect(dragged(origin(rec('A', 0, 0)), 'Z', 50, 50)).toEqual([])
  })
})

describe('shifted', () => {
  it('moves each card by the step, size untouched', () => {
    expect(shifted([rec('A', 13, 0), rec('B', 400, -5)], 10, -50)).toEqual([
      rec('A', 23, -50),
      rec('B', 410, -55),
    ])
  })
})

describe('rectBetween', () => {
  it('spans two corners whichever way the drag went', () => {
    const rect = { x: 10, y: 20, w: 30, h: 40 }
    expect(rectBetween({ x: 10, y: 20 }, { x: 40, y: 60 })).toEqual(rect)
    expect(rectBetween({ x: 40, y: 60 }, { x: 10, y: 20 })).toEqual(rect)
    expect(rectBetween({ x: 40, y: 20 }, { x: 10, y: 60 })).toEqual(rect)
  })
})

describe('toggled', () => {
  it('adds an id that was out and removes one that was in, leaving the selection it was given', () => {
    const selection = new Set(['A', 'B'])

    expect([...toggled(selection, 'C')]).toEqual(['A', 'B', 'C'])
    expect([...toggled(selection, 'A')]).toEqual(['B'])
    expect([...selection]).toEqual(['A', 'B'])
  })
})

describe('resized', () => {
  it('leaves a rect a stored one can be read back from, for every shape, handle and travel', async () => {
    const whole = fc.integer({ min: -5000, max: 5000 })
    await fc.assert(
      fc.property(
        fc.record({ x: whole, y: whole, w: fc.integer({ min: 1, max: 2000 }) }),
        fc.integer({ min: 1, max: 2000 }),
        fc.constantFrom(undefined, 'ellipse' as const, 'diamond' as const),
        // The text box's `offsetHeight`, a whole number of pixels.
        fc.integer({ min: 0, max: 3000 }),
        fc.constantFrom(...HANDLES),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        (rect, h, shape, text, handle, dx, dy) => {
          const card = { id: 'A', ...rect, h, ...(shape && { shape }) }
          const next = resized(card, handle, dx, dy, fitHeight(shape, text))
          expect(parseRect(formatRect(next))).not.toBeNull()
        },
      ),
    )
  })

  /** 240 × 120 at (100, 100): its right edge is at 340 and its bottom at 220. */
  const card = { id: 'A', x: 100, y: 100, w: 240, h: 120 }
  const box = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => [x, y, w, h]

  it('moves the edges each handle names onto the grid, and holds the opposite ones', () => {
    const cases: ReadonlyArray<readonly [Handle, [x: number, y: number, w: number, h: number]]> = [
      ['e', [100, 100, 260, 120]],
      ['w', [120, 100, 220, 120]],
      ['s', [100, 100, 240, 140]],
      ['n', [100, 120, 240, 100]],
      ['se', [100, 100, 260, 140]],
      ['nw', [120, 120, 220, 100]],
      ['ne', [100, 120, 260, 100]],
      ['sw', [120, 100, 220, 140]],
    ]
    for (const [handle, want] of cases) {
      expect([handle, box(resized(card, handle, 23, 17, 0))]).toEqual([handle, want])
    }
  })

  it('lands a moving edge on the grid and leaves a held edge off it where it was', () => {
    const offGrid = { id: 'A', x: 13, y: 27, w: 240, h: 120 }

    // The right edge at 253 and the bottom at 147 snap with no travel; the left and top hold.
    expect(box(resized(offGrid, 'se', 0, 0, 0))).toEqual([13, 27, 237, 123])
    expect(box(resized(offGrid, 'nw', 0, 0, 0))).toEqual([10, 30, 243, 117])
  })

  it('stops at the minimum size, holding the opposite edges', () => {
    expect(box(resized(card, 'se', -500, -500, 0))).toEqual([100, 100, MIN_CARD.w, MIN_CARD.h])
    expect(box(resized(card, 'nw', 500, 500, 0))).toEqual([
      340 - MIN_CARD.w,
      220 - MIN_CARD.h,
      MIN_CARD.w,
      MIN_CARD.h,
    ])
  })

  it('brings a card smaller than the minimum up to it, on either axis', () => {
    const small = { id: 'A', x: 0, y: 0, w: 50, h: 20 }

    expect(box(resized(small, 'e', 0, 0, 0))).toEqual([0, 0, MIN_CARD.w, MIN_CARD.h])
  })

  it('never leaves the card shorter than its text needs, holding the opposite edge', () => {
    expect(box(resized(card, 's', 0, -500, 75))).toEqual([100, 100, 240, 75])
    expect(box(resized(card, 'n', 0, 500, 75))).toEqual([100, 145, 240, 75])
    // Text shorter than the minimum: the minimum counts.
    expect(box(resized(card, 's', 0, -500, 30))).toEqual([100, 100, 240, MIN_CARD.h])
  })

  it('resizes a card its text outgrew from the edge it is drawn at', () => {
    // Drawn 200 tall, its bottom at 300, though its rect is 120 tall.
    expect(box(resized(card, 's', 0, 20, 200))).toEqual([100, 100, 240, 220])
    expect(box(resized(card, 'n', 0, -20, 200))).toEqual([100, 80, 240, 220])
    // A width-only resize keeps the rect's height: the card still grows to its text when drawn.
    expect(box(resized(card, 'e', 20, 0, 200))).toEqual([100, 100, 260, 120])
  })

  it('a card narrowed until its text outgrows it, then widened back, keeps the height it had', () => {
    const short = { id: 'A', x: 0, y: 300, w: 240, h: 60 }

    // Narrowed, its text wraps onto more lines and needs 122: the card is drawn that tall.
    const narrowed = resized(short, 'e', -120, 0, 122)
    expect(box(narrowed)).toEqual([0, 300, 120, 60])
    // Widened back, its text needs 40 again.
    expect(box(resized(narrowed, 'e', 120, 0, 40))).toEqual([0, 300, 240, 60])
    // The same from the left edge.
    expect(box(resized(resized(short, 'w', 120, 0, 122), 'w', -120, 0, 40))).toEqual([
      0, 300, 240, 60,
    ])
  })

  it('leaves the record it was given as it was', () => {
    const before = { ...card }

    resized(card, 'se', 100, 100, 0)

    expect(card).toEqual(before)
  })
})

describe('connected', () => {
  const source = { ...rec('A', 0, 0), edges: new Map([['C', '{"line":"dashed"}']]) }

  it('adds a default connector to the target, keeping the source’s others and its place', () => {
    const next = connected(source, 'B')

    expect(next).toEqual({
      ...rec('A', 0, 0),
      edges: new Map([
        ['C', '{"line":"dashed"}'],
        ['B', '{}'],
      ]),
    })
    // The source's record is new; the one the gesture snapshotted is left as it was.
    expect(source.edges).toEqual(new Map([['C', '{"line":"dashed"}']]))
  })

  it('adds the first connector of a card with none', () => {
    expect(connected(rec('A', 0, 0), 'B')?.edges).toEqual(new Map([['B', '{}']]))
  })

  it('adds nothing where one already runs that way, nor for no target or the source itself', () => {
    expect(connected(source, 'C')).toBeNull()
    expect(connected(source, null)).toBeNull()
    expect(connected(source, 'A')).toBeNull()
  })
})

describe('restyled', () => {
  it('sets what the style names, takes off what it sets to null, and keeps the rest', () => {
    const card = { ...rec('A', 10, 20), shape: 'ellipse' as const, color: 'blue' as const }

    expect(restyled(card, { shape: 'diamond' })).toEqual({ ...card, shape: 'diamond' })
    expect(restyled(card, { color: null })).toEqual({ ...rec('A', 10, 20), shape: 'ellipse' })
    expect(restyled(card, { shape: null })).toEqual({ ...rec('A', 10, 20), color: 'blue' })
    expect(restyled(rec('B', 0, 0), { color: 'rose' })).toEqual({
      ...rec('B', 0, 0),
      color: 'rose',
    })
    // A new record: the one the gesture snapshotted stays as it was.
    expect(card.shape).toBe('ellipse')
  })
})

describe('edgeRestyled', () => {
  const source = {
    ...rec('A', 0, 0),
    edges: new Map([
      ['B', '{"wobble":3,"ends":"both"}'],
      ['C', '{}'],
    ]),
  }

  it('restyles the one connector, keeping its unknown members and the card’s other connectors', () => {
    const next = edgeRestyled(source, 'B', { line: 'dashed', ends: null })

    expect(next).toEqual({
      ...rec('A', 0, 0),
      edges: new Map([
        ['B', '{"wobble":3,"line":"dashed"}'],
        ['C', '{}'],
      ]),
    })
    expect(source.edges.get('B')).toBe('{"wobble":3,"ends":"both"}')
  })

  it('leaves a card with no connector to the target as it was', () => {
    expect(edgeRestyled(source, 'Z', { line: 'dotted' })).toBe(source)
  })
})

describe('disconnected', () => {
  it('drops the connector to the target and keeps the others', () => {
    const source = {
      ...rec('A', 0, 0),
      edges: new Map([
        ['B', '{}'],
        ['C', '{"line":"dotted"}'],
      ]),
    }

    expect(disconnected(source, 'B')).toEqual({
      ...rec('A', 0, 0),
      edges: new Map([['C', '{"line":"dotted"}']]),
    })
    expect(source.edges.size).toBe(2)
  })

  it('leaves no connectors at all once the last one goes, and a card without it as it was', () => {
    const source = { ...rec('A', 0, 0), edges: new Map([['B', '{}']]) }
    expect(disconnected(source, 'B')).toEqual(rec('A', 0, 0))
    expect(disconnected(source, 'Z')).toBe(source)
  })
})

describe('new card spots', () => {
  const box = (x: number, y: number, w = 240, h = 120): CanvasRect => ({ x, y, w, h })
  const overlaps = (a: CanvasRect, b: CanvasRect): boolean =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  const takenBy =
    (cards: readonly CanvasRect[]) =>
    (spot: CanvasRect): boolean =>
      cards.some((c) => overlaps(c, spot))

  it('centres a default card on a point, on the grid', () => {
    expect(centredOn({ x: 723, y: 257 })).toEqual(box(600, 200))
    expect(centredOn({ x: 0, y: 0 }, { w: 100, h: 50 })).toEqual(box(-50, -20, 100, 50))
  })

  it('puts the first spot one gap past the side, centred along it, on the grid', () => {
    const source = box(0, 0)
    expect(CARD_GAP).toBe(80)
    expect(SIDES.map((side) => besideSpot(source, side))).toEqual([
      box(0, -200),
      box(320, 0),
      box(0, 200),
      box(-320, 0),
    ])
    // A source taller and wider than the grid steps: centred on it, then snapped.
    expect(besideSpot(box(0, 0, 245, 170), 'right')).toEqual(box(330, 30))
    expect(besideSpot(box(0, 0, 245, 170), 'bottom')).toEqual(box(0, 250))
  })

  it('tries the row along the side, nearest first and alternating, then the row one step out', () => {
    const spots = [...spotsFrom(box(320, 0), 'right')]
    expect(spots.slice(0, 8)).toEqual([
      box(320, 0),
      box(320, 200),
      box(320, -200),
      box(320, 400),
      box(320, -400),
      box(320, 600),
      box(320, -600),
      box(640, 0),
    ])
    expect(spots).toHaveLength(28)
    expect(spots.at(-1)).toEqual(box(1280, -600))
    expect([...spotsFrom(box(0, 200), 'bottom')].slice(0, 3)).toEqual([
      box(0, 200),
      box(320, 200),
      box(-320, 200),
    ])
    expect([...spotsFrom(box(-320, 0), 'left')][7]).toEqual(box(-640, 0))
    expect([...spotsFrom(box(0, -200), 'top')][7]).toEqual(box(0, -400))
  })

  it('takes the first spot no card overlaps', () => {
    // Beta sits where the first spot right of Alpha would be; Gamma lies below Alpha.
    const cards = [box(0, 0), box(400, 0), box(0, 300)]
    expect(freeSpot(box(320, 0), 'right', takenBy(cards))).toEqual(box(320, 200))
    expect(freeSpot(box(0, 200), 'bottom', takenBy(cards))).toEqual(box(320, 200))
    // A card that only touches a spot's edge leaves it free.
    expect(freeSpot(box(320, 0), 'right', takenBy([box(560, 0)]))).toEqual(box(320, 0))
  })

  it('falls back to the first spot when every spot it tries is taken', () => {
    expect(freeSpot(box(320, 0), 'right', () => true)).toEqual(box(320, 0))
  })

  it('never lands on a card it was given while a spot it tries is free', async () => {
    const spot = fc
      .record({
        x: fc.integer({ min: -100, max: 100 }),
        y: fc.integer({ min: -100, max: 100 }),
        w: fc.integer({ min: 1, max: 60 }),
        h: fc.integer({ min: 1, max: 60 }),
      })
      .map(({ x, y, w, h }) => box(x * 10, y * 10, w * 10, h * 10))
    await fc.assert(
      fc.property(
        spot,
        fc.constantFrom(...SIDES),
        fc.array(spot, { maxLength: 40 }),
        (first, side, cards) => {
          const taken = takenBy(cards)
          const found = freeSpot(first, side, taken)
          const tried = [...spotsFrom(first, side)]
          expect(tried).toContainEqual(found)
          if (tried.some((s) => !taken(s))) expect(taken(found)).toBe(false)
          else expect(found).toEqual(first)
        },
      ),
    )
  })
})
