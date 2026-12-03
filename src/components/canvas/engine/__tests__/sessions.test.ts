/** The canvas's gesture reducers (#7214): where a drag or a nudge puts cards, what a marquee spans. */

import { describe, expect, it } from 'vitest'

import { dragged, rectBetween, shifted, snap, toggled } from '@/components/canvas/engine/sessions'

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
