/**
 * The canvas's reading order: rows top to bottom, left to right within a row, whatever
 * order the cards come in; and the card Tab or Shift+Tab selects from what is selected.
 */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { type PlacedCard, readingOrder, tabStop } from '@/components/canvas/engine/reading-order'

const at = (id: string, x: number, y: number, w = 240, h = 120): PlacedCard => ({ id, x, y, w, h })

describe('readingOrder', () => {
  it('reads rows top to bottom and each row left to right, not the order the cards come in', () => {
    const cards = [at('C', 0, 300), at('B', 400, 0), at('D', 400, 300), at('A', 0, 0)]
    expect(readingOrder(cards)).toEqual(['A', 'B', 'C', 'D'])
  })

  it('a card whose centre is within half the row’s first card’s height of it joins that row', () => {
    // A's centre is at 60; B's at 110 is 50 below it, within 60: B reads beside A, though lower.
    // C's centre at 121 is 61 below: a new row, even though it is to the left.
    expect(readingOrder([at('B', 400, 50), at('C', 0, 61), at('A', 200, 0)])).toEqual([
      'A',
      'B',
      'C',
    ])
    // Left of A in A's row reads before A.
    expect(readingOrder([at('A', 200, 0), at('L', 0, 40)])).toEqual(['L', 'A'])
  })

  it('a tall card starts its own row by its centre, and a short one beside its top does not join it', () => {
    // Tall T spans 0–400 (centre 200); S at the top (centre 60) is the row's first card, and T's
    // centre is 140 below it, beyond S's half height: T reads after S, on the next row.
    expect(readingOrder([at('T', 0, 0, 240, 400), at('S', 400, 0)])).toEqual(['S', 'T'])
  })

  it('cards at the same place read in id order, and overlapping ones by their left edge', () => {
    expect(readingOrder([at('Y', 0, 0), at('X', 0, 0)])).toEqual(['X', 'Y'])
    expect(readingOrder([at('P', 100, 10), at('Q', 50, 0)])).toEqual(['Q', 'P'])
  })

  it('is a permutation of the cards, the same however they are shuffled', async () => {
    const card = fc.record({
      x: fc.integer({ min: -2000, max: 2000 }),
      y: fc.integer({ min: -2000, max: 2000 }),
      w: fc.integer({ min: 40, max: 600 }),
      h: fc.integer({ min: 40, max: 600 }),
    })
    await fc.assert(
      fc.property(
        fc.array(card, { maxLength: 30 }).chain((rects) => {
          const cards = rects.map((r, i) => ({ ...r, id: `card-${i}` }))
          return fc.tuple(
            fc.constant(cards),
            fc.shuffledSubarray(cards, { minLength: cards.length }),
          )
        }),
        ([cards, shuffled]) => {
          const order = readingOrder(cards)
          expect(order.toSorted()).toEqual(cards.map((c) => c.id).toSorted())
          expect(readingOrder(shuffled)).toEqual(order)
        },
      ),
    )
  })
})

describe('tabStop', () => {
  const order = ['A', 'B', 'C']
  const none = new Set<string>()

  it('with nothing selected, Tab selects the first card and Shift+Tab the last', () => {
    expect(tabStop(order, none, null, false)).toBe('A')
    expect(tabStop(order, none, null, true)).toBe('C')
  })

  it('moves to the next or previous card, and past either end to none', () => {
    expect(tabStop(order, new Set(['B']), null, false)).toBe('C')
    expect(tabStop(order, new Set(['B']), null, true)).toBe('A')
    expect(tabStop(order, new Set(['C']), null, false)).toBeNull()
    expect(tabStop(order, new Set(['A']), null, true)).toBeNull()
  })

  it('from several selected, Tab goes past the last of them and Shift+Tab before the first', () => {
    expect(tabStop(['A', 'B', 'C', 'D'], new Set(['C', 'B']), null, false)).toBe('D')
    expect(tabStop(['A', 'B', 'C', 'D'], new Set(['C', 'B']), null, true)).toBe('A')
  })

  it('from a selected connector, it moves on from the connector’s source card', () => {
    expect(tabStop(order, none, 'B', false)).toBe('C')
    expect(tabStop(order, none, 'B', true)).toBe('A')
  })

  it('with no card, there is nowhere to go', () => {
    expect(tabStop([], none, null, false)).toBeNull()
    expect(tabStop([], none, null, true)).toBeNull()
  })
})
