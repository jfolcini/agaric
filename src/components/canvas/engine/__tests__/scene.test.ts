/**
 * sceneFrom (#7214): which blocks of a canvas page are cards, where each is drawn, and the grid a
 * card without a valid `canvas_rect` waits in.
 */

import { describe, expect, it } from 'vitest'

import { makeBlock, makePropertyRow } from '@/__tests__/fixtures'
import { sceneFrom } from '@/components/canvas/engine/scene'
import type { PropertyRow } from '@/lib/bindings'

const PAGE = 'PAGE'

const card = (id: string, parentId = PAGE) => makeBlock({ id, parent_id: parentId, page_id: PAGE })
const rect = (value: string): PropertyRow[] => [
  makePropertyRow({ key: 'canvas_rect', value_text: value }),
]

describe('sceneFrom', () => {
  it('draws a placed card at its stored rect, in sibling order', () => {
    const scene = sceneFrom(PAGE, [card('B'), card('A')], {
      A: rect('[10,20,300,200]'),
      B: rect('[-400,0,240,120]'),
    })

    expect(scene.cards).toEqual([
      { id: 'B', x: -400, y: 0, w: 240, h: 120 },
      { id: 'A', x: 10, y: 20, w: 300, h: 200 },
    ])
  })

  it('makes a card of each direct child of the page only', () => {
    const blocks = [card('A'), card('A1', 'A'), card('A2', 'A1'), card('B')]

    expect(sceneFrom(PAGE, blocks, {}).cards.map((c) => c.id)).toEqual(['A', 'B'])
  })

  it('lays the cards without a rect out right of the placed ones, in outline order', () => {
    const blocks = [card('U1'), card('P1'), card('U2'), card('P2'), card('U3')]
    const scene = sceneFrom(PAGE, blocks, {
      P1: rect('[0,0,240,120]'),
      P2: rect('[300,-50,200,100]'),
    })

    // The placed cards span x 0..500 and start at y -50; the grid starts one gap to their right.
    expect(scene.cards.filter((c) => c.id.startsWith('U'))).toEqual([
      { id: 'U1', x: 540, y: -50, w: 240, h: 120 },
      { id: 'U2', x: 820, y: -50, w: 240, h: 120 },
      { id: 'U3', x: 1100, y: -50, w: 240, h: 120 },
    ])
  })

  it('wraps the grid into rows', () => {
    const ids = ['U1', 'U2', 'U3', 'U4', 'U5']
    const scene = sceneFrom(
      PAGE,
      ids.map((id) => card(id)),
      {},
    )

    expect(scene.cards.map((c) => [c.x, c.y])).toEqual([
      [0, 0],
      [280, 0],
      [560, 0],
      [840, 0],
      [0, 160],
    ])
  })

  it('widens the grid for a large page', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `U${i}`)
    const scene = sceneFrom(
      PAGE,
      ids.map((id) => card(id)),
      {},
    )

    // 30 cards take six columns: the sixth is the last of the first row.
    expect(scene.cards[5]).toMatchObject({ x: 1400, y: 0 })
    expect(scene.cards[6]).toMatchObject({ x: 0, y: 160 })
  })

  it('treats a rect that does not parse, or another property, as no rect', () => {
    const scene = sceneFrom(PAGE, [card('A'), card('B'), card('C')], {
      A: rect('[0,0,240]'),
      B: [makePropertyRow({ key: 'canvas_rect', value_text: null })],
      C: [makePropertyRow({ key: 'effort', value_text: '[900,900,240,120]' })],
    })

    expect(scene.cards.map((c) => [c.id, c.x, c.y])).toEqual([
      ['A', 0, 0],
      ['B', 280, 0],
      ['C', 560, 0],
    ])
  })

  it('keeps the grid where it was first computed: a later card appends, nothing shifts', () => {
    const first = sceneFrom(PAGE, [card('P'), card('U1'), card('U2')], {
      P: rect('[0,0,240,120]'),
    })
    // P moves far right, U1 gets a rect, and a new card arrives ahead of U2 in the outline.
    const second = sceneFrom(
      PAGE,
      [card('P'), card('U1'), card('NEW'), card('U2')],
      { P: rect('[5000,5000,240,120]'), U1: rect('[40,400,240,120]') },
      first.grid,
    )

    expect(second.cards).toEqual([
      { id: 'P', x: 5000, y: 5000, w: 240, h: 120 },
      { id: 'U1', x: 40, y: 400, w: 240, h: 120 },
      { id: 'NEW', x: 840, y: 0, w: 240, h: 120 },
      { id: 'U2', x: 560, y: 0, w: 240, h: 120 },
    ])
    // U1 loses its rect again and returns to the slot it had.
    const third = sceneFrom(PAGE, [card('U1')], {}, second.grid)
    expect(third.cards).toEqual([{ id: 'U1', x: 280, y: 0, w: 240, h: 120 }])
  })

  it('is empty for a page with no blocks', () => {
    expect(sceneFrom(PAGE, [], {}).cards).toEqual([])
  })
})
