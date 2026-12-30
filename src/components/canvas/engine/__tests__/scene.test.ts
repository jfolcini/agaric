/**
 * sceneFrom: which blocks of a canvas page are cards, where each is drawn, the grid a
 * card without a valid `canvas_rect` waits in, each card's shape and colour, and its connectors;
 * which connectors are drawn.
 */

import { describe, expect, it } from 'vitest'

import { makeBlock, makePropertyRow } from '@/__tests__/fixtures'
import {
  drawnEdges,
  guessedHeight,
  nestedCounts,
  sameEdges,
  sceneFrom,
  type SceneCard,
} from '@/components/canvas/engine/scene'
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

  it('starts a row below the tallest card of the one before, also for a card that arrives later', () => {
    const texts = (...lines: number[]) =>
      lines.map((n, i) =>
        makeBlock({ id: `U${i}`, parent_id: PAGE, content: Array(n).fill('line').join('\n') }),
      )
    const places = (scene: ReturnType<typeof sceneFrom>) => scene.cards.map((c) => [c.x, c.y, c.h])
    // Twenty lines of 24 px, and one more line's height around them.
    const first = sceneFrom(PAGE, texts(1, 20, 1, 1, 1), {})
    expect(places(first)).toEqual([
      [0, 0, 120],
      [280, 0, 120],
      [560, 0, 120],
      [840, 0, 120],
      [0, 544, 120],
    ])

    // The row the sixth joins is as tall as it, for the ninth. A text that grew moves no card.
    const second = sceneFrom(PAGE, texts(30, 20, 1, 1, 1, 10, 1, 1, 1), {}, first.grid)
    expect(places(second)).toEqual([
      ...places(first),
      [280, 544, 120],
      [560, 544, 120],
      [840, 544, 120],
      [0, 848, 120],
    ])
  })

  it('is empty for a page with no blocks', () => {
    expect(sceneFrom(PAGE, [], {}).cards).toEqual([])
  })
})

describe('guessedHeight', () => {
  it.each([
    ['a short line', 'Alpha', 120],
    ['no text', null, 120],
    ['a line of 200 letters, over ten', 'a'.repeat(200), 264],
    ['words of which one fits a row', Array(9).fill('a'.repeat(12)).join(' '), 240],
    ['words of which two fit a row', Array(9).fill('a'.repeat(9)).join(' '), 144],
    ['a word of two rows after a short one', `a ${'b'.repeat(30)} ${'c '.repeat(60)}`, 240],
    [
      'code, whose long lines scroll',
      `\`\`\`js\n${'x'.repeat(200)}\n${'y\n'.repeat(6)}\`\`\``,
      240,
    ],
    ['a picture between two lines', 'a\n![](attachment:A)\nb', 372],
    ['a diagram', '```mermaid\ngraph TD\n```', 372],
    ['a query', '{{query tag:work}}', 324],
    ['an embedded block', '{{embed ((01HZ00000000000000000000AA))}}', 324],
    ['a first heading of 100 letters', `# ${'a'.repeat(98)}`, 312],
    ['a second heading of 100 letters', `## ${'a'.repeat(97)}`, 220],
    ['a third heading of 100 letters', `### ${'a'.repeat(96)}`, 192],
    ['a tag, no heading', `#${'a'.repeat(99)}`, 144],
  ])('%s', (_what, content, height) => {
    expect(guessedHeight(makeBlock({ content }), 0)).toBe(height)
  })

  it.each([
    ['a checkbox, which narrows the text', { todo_state: 'TODO' }, 0, 312],
    ['a priority', { priority: '1' }, 0, 292],
    ['a priority beside a date', { priority: '1', due_date: '2020-01-02' }, 0, 292],
    ['two dates', { due_date: '2020-01-02', scheduled_date: '2020-01-01' }, 0, 320],
    ['nested blocks', {}, 3, 292],
  ])('of ten lines, with %s', (_what, over, nested, height) => {
    expect(guessedHeight(makeBlock({ content: 'a'.repeat(199), ...over }), nested)).toBe(height)
  })

  it('counts the blocks nested under a card for its row', () => {
    const blocks = ['A', 'B', 'C', 'D', 'E'].map((id) =>
      makeBlock({ id, parent_id: PAGE, content: 'line\n'.repeat(3) }),
    )
    const nested = makeBlock({ id: 'A1', parent_id: 'A' })
    const fifth = (all: typeof blocks) => sceneFrom(PAGE, all, {}).cards[4]?.y

    expect(fifth(blocks)).toBe(160)
    expect(fifth([...blocks.slice(0, 1), nested, ...blocks.slice(1)])).toBe(188)
  })
})

describe('nestedCounts', () => {
  it('counts the blocks under each card, at any depth', () => {
    const blocks = [
      card('A'),
      card('A1', 'A'),
      card('A2', 'A1'),
      card('B'),
      card('C'),
      card('C1', 'C'),
    ]

    expect([...nestedCounts(PAGE, blocks)]).toEqual([
      ['A', 2],
      ['B', 0],
      ['C', 1],
    ])
  })
})

// Connector keys name their target by ULID.
const A = '01HZ00000000000000000000AA'
const B = '01HZ00000000000000000000BB'
const C = '01HZ00000000000000000000CC'
const edge = (target: string, value: string | null = '{}') =>
  makePropertyRow({ key: `canvas_edge_${target}`, value_text: value })

describe('sceneFrom shape and colour', () => {
  it('draws a card in its stored shape and colour, and one with none, or with values it does not know, as a plain rectangle', () => {
    const style = (shape: string, color: string): PropertyRow[] => [
      ...rect('[0,0,240,120]'),
      makePropertyRow({ key: 'canvas_shape', value_text: shape }),
      makePropertyRow({ key: 'canvas_color', value_text: color }),
    ]
    const scene = sceneFrom(PAGE, [card('A'), card('B'), card('C')], {
      A: style('diamond', 'amber'),
      B: style('hexagon', 'teal'),
      C: rect('[0,0,240,120]'),
    })

    expect(scene.cards).toEqual([
      { id: 'A', x: 0, y: 0, w: 240, h: 120, shape: 'diamond', color: 'amber' },
      { id: 'B', x: 0, y: 0, w: 240, h: 120 },
      { id: 'C', x: 0, y: 0, w: 240, h: 120 },
    ])
  })
})

describe('sceneFrom connectors', () => {
  it('carries each card’s connectors by target, as their stored values', () => {
    const scene = sceneFrom(PAGE, [card(A), card(B)], {
      [A]: [...rect('[0,0,240,120]'), edge(B, '{"line":"dashed","route":"elbow"}'), edge(C)],
      [B]: rect('[400,0,240,120]'),
    })

    expect(scene.cards).toEqual([
      {
        id: A,
        x: 0,
        y: 0,
        w: 240,
        h: 120,
        edges: new Map([
          [B, '{"line":"dashed","route":"elbow"}'],
          // A target that is not a card of this page is still carried: it may come back.
          [C, '{}'],
        ]),
      },
      { id: B, x: 400, y: 0, w: 240, h: 120 },
    ])
  })

  it('reads a connector whose value does not parse, or whose key names no ULID, as none', () => {
    const scene = sceneFrom(PAGE, [card(A)], {
      [A]: [
        edge(B, 'not json'),
        edge(C, null),
        makePropertyRow({ key: 'canvas_edge_beta', value_text: '{}' }),
      ],
    })

    expect(scene.cards[0]).not.toHaveProperty('edges')
  })
})

describe('drawnEdges', () => {
  const at = (id: string, x: number, edges?: Array<[string, string]>): SceneCard => ({
    id,
    x,
    y: 0,
    w: 240,
    h: 120,
    ...(edges ? { edges: new Map(edges) } : {}),
  })
  const cards = (...list: SceneCard[]) => new Map(list.map((c) => [c.id, c]))

  it('draws a connector whose ends are both cards, both ways, in the source cards’ paint order', () => {
    const all = cards(
      at(A, 0, [
        [B, '{}'],
        [C, '{"ends":"both","line":"wavy"}'],
      ]),
      at(B, 400, [[A, '{"color":"blue"}']]),
      at(C, 800),
    )

    expect(drawnEdges(all, [B, A, C])).toEqual([
      { source: B, target: A, edge: { color: 'blue' } },
      { source: A, target: B, edge: {} },
      { source: A, target: C, edge: { ends: 'both' } },
    ])
  })

  it('draws no connector whose target is not a card, and none from a card to itself', () => {
    const all = cards(
      at(A, 0, [
        [A, '{}'],
        [B, '{}'],
        [C, '{}'],
      ]),
      at(C, 800),
    )

    expect(drawnEdges(all, [A, C])).toEqual([{ source: A, target: C, edge: {} }])
  })
})

describe('sameEdges', () => {
  it('compares connectors by target and value, none and an empty set alike', () => {
    expect(sameEdges(undefined, new Map())).toBe(true)
    expect(sameEdges(new Map([[B, '{}']]), new Map([[B, '{}']]))).toBe(true)
    expect(sameEdges(new Map([[B, '{}']]), new Map([[B, '{"ends":"none"}']]))).toBe(false)
    expect(sameEdges(new Map([[B, '{}']]), new Map([[C, '{}']]))).toBe(false)
    expect(sameEdges(new Map([[B, '{}']]), undefined)).toBe(false)
    expect(sameEdges(undefined, new Map([[B, '{}']]))).toBe(false)
  })
})
