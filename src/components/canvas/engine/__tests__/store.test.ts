/**
 * CanvasStore (#7214): the canvas's transient records, with one listener set per card so a change
 * re-renders only the card it touches.
 */

import { describe, expect, it, vi } from 'vitest'

import { CanvasStore } from '@/components/canvas/engine/store'

const rec = (id: string, x = 0, y = 0) => ({ id, x, y, w: 240, h: 120 })

function listen(store: CanvasStore, keys: string[]): Record<string, ReturnType<typeof vi.fn>> {
  const spies: Record<string, ReturnType<typeof vi.fn>> = {}
  for (const key of keys) {
    const spy = vi.fn()
    spies[key] = spy
    store.subscribe(key, spy)
  }
  return spies
}

describe('CanvasStore.reconcile', () => {
  it('holds the scene’s cards in order', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])

    expect(store.order).toEqual(['A', 'B'])
    expect(store.cards.get('B')).toEqual(rec('B', 300))
  })

  it('emits only for the cards that changed', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300), rec('C', 600)])
    const spies = listen(store, ['A', 'B', 'C', 'order', 'scene'])
    const kept = store.cards.get('A')

    store.reconcile([rec('A'), rec('B', 310), rec('C', 600)])

    expect(spies['B']).toHaveBeenCalledTimes(1)
    expect(spies['A']).toHaveBeenCalledTimes(0)
    expect(spies['C']).toHaveBeenCalledTimes(0)
    // The same cards in the same order: the list of cards does not re-render.
    expect(spies['order']).toHaveBeenCalledTimes(0)
    expect(spies['scene']).toHaveBeenCalledTimes(1)
    // An unchanged record keeps its identity, so its card's snapshot is stable.
    expect(store.cards.get('A')).toBe(kept)
  })

  it('takes a card whose connectors changed in place, and keeps one whose connectors are the same', () => {
    const store = new CanvasStore()
    store.reconcile([{ ...rec('A'), edges: new Map([['B', '{}']]) }, rec('B', 300)])
    const spies = listen(store, ['A', 'B'])
    const kept = store.cards.get('B')

    store.reconcile([
      { ...rec('A'), edges: new Map([['B', '{"ends":"both"}']]) },
      { ...rec('B', 300), edges: new Map() },
    ])

    expect(store.cards.get('A')?.edges).toEqual(new Map([['B', '{"ends":"both"}']]))
    expect(spies['A']).toHaveBeenCalledTimes(1)
    expect(spies['B']).toHaveBeenCalledTimes(0)
    expect(store.cards.get('B')).toBe(kept)
  })

  it('takes a card whose shape or colour changed in place', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    const spies = listen(store, ['A', 'B', 'edges'])

    store.reconcile([
      { ...rec('A'), shape: 'ellipse' },
      { ...rec('B', 300), color: 'rose' },
    ])

    expect(store.cards.get('A')?.shape).toBe('ellipse')
    expect(store.cards.get('B')?.color).toBe('rose')
    expect(spies['A']).toHaveBeenCalledTimes(1)
    expect(spies['B']).toHaveBeenCalledTimes(1)
    // A look is not a connector.
    expect(spies['edges']).toHaveBeenCalledTimes(0)
  })

  it('emits nothing when the scene is the same', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    const order = store.order
    const spies = listen(store, ['A', 'B', 'order', 'scene'])

    store.reconcile([rec('A'), rec('B', 300)])

    for (const spy of Object.values(spies)) expect(spy).toHaveBeenCalledTimes(0)
    expect(store.order).toBe(order)
  })

  it('emits for a card added, removed or reordered, and for the order', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    const spies = listen(store, ['A', 'B', 'C', 'order', 'scene'])

    store.reconcile([rec('C', 600), rec('A')])

    expect(spies['C']).toHaveBeenCalledTimes(1)
    expect(spies['B']).toHaveBeenCalledTimes(1)
    expect(spies['A']).toHaveBeenCalledTimes(0)
    expect(spies['order']).toHaveBeenCalledTimes(1)
    expect(spies['scene']).toHaveBeenCalledTimes(1)
    expect(store.order).toEqual(['C', 'A'])
    expect(store.cards.has('B')).toBe(false)
  })

  it('stops calling a listener once it unsubscribes', () => {
    const store = new CanvasStore()
    const spy = vi.fn()
    const unsubscribe = store.subscribe('A', spy)
    store.reconcile([rec('A')])
    unsubscribe()

    store.reconcile([rec('A', 50)])

    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('CanvasStore.bounds', () => {
  it('is the box around every card, or null with none', () => {
    const store = new CanvasStore()
    expect(store.bounds()).toBeNull()

    store.reconcile([rec('A', -100, 20), rec('B', 300, -40)])

    expect(store.bounds()).toEqual({ x: -100, y: -40, w: 640, h: 180 })
  })

  it('is the box around the cards named, skipping an id that is no card', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A', -100, 20), rec('B', 300, -40), rec('C', 900, 900)])

    expect(store.bounds(['A', 'B', 'gone'])).toEqual({ x: -100, y: -40, w: 640, h: 180 })
    expect(store.bounds(['gone'])).toBeNull()
  })
})

describe('CanvasStore.cardsIn', () => {
  const sorted = (ids: string[]) => ids.toSorted()

  it('finds exactly the cards that intersect the rect, wherever they sit on the grid', () => {
    const store = new CanvasStore()
    store.reconcile([
      // Spans four grid cells around (1024, 1024).
      { id: 'SPAN', x: 1000, y: 1000, w: 100, h: 100 },
      // Left of and above the origin.
      { id: 'NEG', x: -1500, y: -200, w: 240, h: 120 },
      // In the same cell as NEG's corner, but clear of the rects below.
      { id: 'NEAR_NEG', x: -1100, y: -900, w: 50, h: 50 },
      { id: 'FAR', x: 9000, y: 9000, w: 240, h: 120 },
    ])

    // Only the part of SPAN past the cell boundary.
    expect(store.cardsIn({ x: 1050, y: 1050, w: 10, h: 10 })).toEqual(['SPAN'])
    expect(store.cardsIn({ x: 1010, y: 1010, w: 5, h: 5 })).toEqual(['SPAN'])
    expect(store.cardsIn({ x: -1400, y: -150, w: 10, h: 10 })).toEqual(['NEG'])
    // A rect touching a card's edge does not intersect it.
    expect(store.cardsIn({ x: -1260, y: -200, w: 10, h: 10 })).toEqual([])
    expect(sorted(store.cardsIn({ x: -2000, y: -1000, w: 3200, h: 2200 }))).toEqual([
      'NEAR_NEG',
      'NEG',
      'SPAN',
    ])
    expect(store.cardsIn({ x: 5000, y: 5000, w: 100, h: 100 })).toEqual([])
  })

  it('follows a card that moves and forgets one that goes', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 3000)])

    store.reconcile([rec('A', 5000, 5000)])

    expect(store.cardsIn({ x: 0, y: 0, w: 100, h: 100 })).toEqual([])
    expect(store.cardsIn({ x: 3000, y: 0, w: 100, h: 100 })).toEqual([])
    expect(store.cardsIn({ x: 5100, y: 5050, w: 10, h: 10 })).toEqual(['A'])
  })
})

describe('CanvasStore visible set', () => {
  /** A 1,000 × 600 viewport, so the visible set spans 2,000 × 1,200 world px at 100 %. */
  const show = (store: CanvasStore, x: number, y: number, k = 1) =>
    store.setCamera({ x, y, k }, 1000, 600)

  it('is the viewport and half a viewport each way, in paint order', () => {
    const store = new CanvasStore()
    store.reconcile([
      rec('RIGHT_EDGE', 1490, 0),
      rec('ORIGIN'),
      rec('PAST_RIGHT', 1500, 0),
      rec('ABOVE', 0, -410),
    ])
    expect(store.visible).toEqual([])

    show(store, 0, 0)

    expect(store.visible).toEqual(['RIGHT_EDGE', 'ORIGIN', 'ABOVE'])
  })

  it('tells its listeners only when the set of ids changes', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 2000)])
    show(store, 0, 0)
    const spies = listen(store, ['visible'])
    const shown = store.visible

    // A pan that brings no card in or out.
    show(store, -10, -5)
    expect(spies['visible']).toHaveBeenCalledTimes(0)
    expect(store.visible).toBe(shown)

    // B comes into the margin.
    show(store, -600, 0)
    expect(spies['visible']).toHaveBeenCalledTimes(1)
    expect(store.visible).toEqual(['A', 'B'])

    // A card that moves within the view; then one that arrives in it.
    store.reconcile([rec('A', 10), rec('B', 2000)])
    expect(spies['visible']).toHaveBeenCalledTimes(1)
    store.reconcile([rec('A', 10), rec('B', 2000), rec('C', 300)])
    expect(spies['visible']).toHaveBeenCalledTimes(2)
    expect(store.visible).toEqual(['A', 'B', 'C'])

    // Zooming out to 10 % takes in a card 9,000 px away.
    store.reconcile([rec('A', 10), rec('B', 2000), rec('C', 300), rec('D', 9000)])
    expect(spies['visible']).toHaveBeenCalledTimes(2)
    show(store, 0, 0, 0.1)
    expect(spies['visible']).toHaveBeenCalledTimes(3)
    expect(store.visible).toEqual(['A', 'B', 'C', 'D'])
  })
})

describe('CanvasStore far tier', () => {
  it('enters below FAR_ZOOM and leaves only above NEAR_ZOOM', () => {
    const store = new CanvasStore()
    const spies = listen(store, ['far'])
    const zoomTo = (k: number) => store.setCamera({ x: 0, y: 0, k }, 1000, 600)

    zoomTo(0.44)
    expect(store.far).toBe(true)
    zoomTo(0.47)
    expect(store.far).toBe(true)
    zoomTo(0.51)
    expect(store.far).toBe(false)
    zoomTo(0.46)
    expect(store.far).toBe(false)
    expect(spies['far']).toHaveBeenCalledTimes(2)
  })
})

describe('CanvasStore measured heights', () => {
  it('finds and bounds a card by its drawn height when its text outgrows its rect', () => {
    const store = new CanvasStore()
    store.reconcile([rec('TALL'), rec('B', 600)])
    // A 1,000 × 600 viewport centred 1,500 px below the cards' rects.
    store.setCamera({ x: 500, y: 300 - 1500, k: 1 }, 1000, 600)
    expect(store.visible).toEqual([])
    const spies = listen(store, ['visible', 'scene'])

    store.setMeasuredHeights([
      ['TALL', 3650],
      // Shorter than its rect: the rect still counts.
      ['B', 40],
    ])

    expect(store.visible).toEqual(['TALL'])
    expect(store.cardsIn({ x: 10, y: 3000, w: 10, h: 10 })).toEqual(['TALL'])
    expect(store.bounds()).toEqual({ x: 0, y: 0, w: 840, h: 3650 })
    expect(spies['visible']).toHaveBeenCalledTimes(1)
    expect(spies['scene']).toHaveBeenCalledTimes(1)

    // The same heights again change nothing.
    store.setMeasuredHeights([['TALL', 3650]])
    expect(spies['scene']).toHaveBeenCalledTimes(1)
  })
})

describe('CanvasStore drawn box of a shape', () => {
  it('is as tall as the shape needs to hold the text, and tells the card when its text grows', () => {
    const store = new CanvasStore()
    store.reconcile([
      rec('R'),
      { ...rec('E', 300), shape: 'ellipse' },
      { ...rec('D', 600), shape: 'diamond' },
    ])
    const spies = listen(store, ['R', 'E', 'D'])

    store.setMeasuredHeights([
      ['R', 100],
      ['E', 100],
      ['D', 100],
    ])

    expect(store.drawnRect('R')?.h).toBe(120)
    expect(store.drawnRect('E')?.h).toBe(Math.ceil(100 * Math.SQRT2))
    expect(store.drawnRect('D')?.h).toBe(200)
    expect(store.textHeight('D')).toBe(200)
    expect(store.cardsIn({ x: 610, y: 190, w: 1, h: 1 })).toEqual(['D'])
    expect(spies['D']).toHaveBeenCalledTimes(1)

    // Back to a rectangle, the same text needs only its own height.
    store.place([rec('D', 600)])
    expect(store.drawnRect('D')?.h).toBe(120)
    expect(store.cardsIn({ x: 610, y: 190, w: 1, h: 1 })).toEqual([])
  })
})

describe('CanvasStore.connections', () => {
  it('counts the connectors drawn to and from each card, and tells of a change to them only', () => {
    const store = new CanvasStore()
    store.reconcile([
      {
        ...rec('A'),
        edges: new Map([
          ['B', '{}'],
          ['GONE', '{}'],
        ]),
      },
      { ...rec('B', 300), edges: new Map([['A', '{}']]) },
      rec('C', 600),
    ])
    expect([store.connections('A'), store.connections('B'), store.connections('C')]).toEqual([
      2, 2, 0,
    ])
    const spies = listen(store, ['edges'])

    store.place([rec('C', 700)])
    expect(spies['edges']).toHaveBeenCalledTimes(0)

    store.place([{ ...rec('C', 700), edges: new Map([['A', '{}']]) }])
    expect(spies['edges']).toHaveBeenCalledTimes(1)
    expect([store.connections('A'), store.connections('C')]).toEqual([3, 1])

    // The card a connector dangled to arrives: it is drawn now.
    store.reconcile([...store.order.map((id) => store.cards.get(id) ?? rec(id)), rec('GONE', 900)])
    expect(spies['edges']).toHaveBeenCalledTimes(2)
    expect([store.connections('A'), store.connections('GONE')]).toEqual([4, 1])
  })
})

describe('CanvasStore camera', () => {
  it('tells of each move of the camera', () => {
    const store = new CanvasStore()
    const spies = listen(store, ['camera'])

    store.setCamera({ x: 0, y: 0, k: 1 }, 1000, 600)
    store.setCamera({ x: 10, y: 0, k: 1 }, 1000, 600)

    expect(spies['camera']).toHaveBeenCalledTimes(2)
  })
})

describe('CanvasStore.textHeight', () => {
  it('is the height last measured for a card’s text, 0 before any, and forgotten with the card', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    expect(store.textHeight('A')).toBe(0)

    store.setMeasuredHeights([['A', 42]])
    expect(store.textHeight('A')).toBe(42)
    expect(store.textHeight('B')).toBe(0)

    store.reconcile([rec('B', 300)])
    store.reconcile([rec('A'), rec('B', 300)])
    expect(store.textHeight('A')).toBe(0)
  })
})

describe('CanvasStore.place', () => {
  it('puts each card at its new rect, telling each listener once', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300), rec('C', 600)])
    const kept = store.cards.get('C')
    const spies = listen(store, ['A', 'B', 'C', 'order', 'scene'])

    store.place([rec('A', 10, 20), rec('B', 310, 20)])

    expect(store.cards.get('A')).toEqual(rec('A', 10, 20))
    expect(store.cards.get('B')).toEqual(rec('B', 310, 20))
    expect(store.cards.get('C')).toBe(kept)
    expect(spies['A']).toHaveBeenCalledTimes(1)
    expect(spies['B']).toHaveBeenCalledTimes(1)
    expect(spies['C']).toHaveBeenCalledTimes(0)
    expect(spies['order']).toHaveBeenCalledTimes(0)
    // Two cards moved, one telling.
    expect(spies['scene']).toHaveBeenCalledTimes(1)
  })

  it('files a moved card under where it is now', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A')])

    store.place([rec('A', 5000, 5000)])

    expect(store.cardsIn({ x: 0, y: 0, w: 240, h: 120 })).toEqual([])
    expect(store.cardsIn({ x: 5000, y: 5000, w: 10, h: 10 })).toEqual(['A'])
  })

  it('does not bring back a card that is gone', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A')])

    store.place([rec('A', 10), rec('Z', 50)])

    expect([...store.cards.keys()]).toEqual(['A'])
    expect(store.order).toEqual(['A'])
  })
})

describe('CanvasStore.select', () => {
  it('selects exactly the ids given, telling only the cards whose state changed', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300), rec('C', 600)])
    store.select(['A', 'B'])
    const spies = listen(store, ['A', 'B', 'C'])

    store.select(['B', 'C'])

    expect([...store.selection]).toEqual(['B', 'C'])
    expect(spies['A']).toHaveBeenCalledTimes(1)
    expect(spies['B']).toHaveBeenCalledTimes(0)
    expect(spies['C']).toHaveBeenCalledTimes(1)
  })

  it('leaves out an id that is not a card', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A')])

    store.select(['A', 'Z'])

    expect([...store.selection]).toEqual(['A'])
  })

  it('a card that leaves the scene leaves the selection', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    store.select(['A', 'B'])

    store.reconcile([rec('B', 300)])

    expect([...store.selection]).toEqual(['B'])
  })

  it('tells `selection` of a selection made, and of a selected card leaving the scene', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 300)])
    const spies = listen(store, ['selection'])

    store.select(['A', 'B'])
    expect(spies['selection']).toHaveBeenCalledTimes(1)
    store.reconcile([rec('A')])
    expect(spies['selection']).toHaveBeenCalledTimes(2)
    store.select([])
    expect(spies['selection']).toHaveBeenCalledTimes(3)
    // With none selected, a card leaving changes no selection.
    store.reconcile([])
    expect(spies['selection']).toHaveBeenCalledTimes(3)
  })

  it('a selected card stays mounted outside the camera’s view, and is culled once deselected', () => {
    const store = new CanvasStore()
    store.reconcile([rec('A'), rec('B', 9000)])
    store.setCamera({ x: 0, y: 0, k: 1 }, 1000, 600)
    expect(store.visible).toEqual(['A'])
    const spies = listen(store, ['visible'])

    store.select(['B'])
    expect(store.visible).toEqual(['A', 'B'])

    store.select([])
    expect(store.visible).toEqual(['A'])
    expect(spies['visible']).toHaveBeenCalledTimes(2)
  })
})

describe('CanvasStore.hold', () => {
  it('is busy until every hold is released, then says it is idle once', () => {
    const store = new CanvasStore()
    const spies = listen(store, ['idle'])
    expect(store.busy).toBe(false)

    const [first, second] = [store.hold(), store.hold()]
    expect(store.busy).toBe(true)

    first()
    expect(store.busy).toBe(true)
    expect(spies['idle']).toHaveBeenCalledTimes(0)

    second()
    expect(store.busy).toBe(false)
    expect(spies['idle']).toHaveBeenCalledTimes(1)
  })
})

describe('CanvasStore connector selection', () => {
  /** Alpha at (0, 0) running to Beta at (400, 0), and Gamma at (0, 300). */
  function linked(): CanvasStore {
    const store = new CanvasStore()
    store.reconcile([
      { ...rec('A'), edges: new Map([['B', '{}']]) },
      rec('B', 400),
      rec('C', 0, 300),
    ])
    return store
  }

  it('selects a drawn connector alone, and selecting cards takes it off', () => {
    const store = linked()
    store.select(['A', 'C'])
    const spies = listen(store, ['A', 'C', 'selection'])

    store.selectEdge({ source: 'A', target: 'B' })

    expect(store.selectedEdge).toEqual({ source: 'A', target: 'B' })
    expect([...store.selection]).toEqual([])
    expect(spies['A']).toHaveBeenCalledTimes(1)
    expect(spies['C']).toHaveBeenCalledTimes(1)
    expect(spies['selection']).toHaveBeenCalledTimes(1)

    store.select(['B'])
    expect(store.selectedEdge).toBeNull()
    expect([...store.selection]).toEqual(['B'])
  })

  it('selects no connector that is not drawn', () => {
    const store = linked()
    store.selectEdge({ source: 'A', target: 'C' })
    store.selectEdge({ source: 'B', target: 'A' })
    expect(store.selectedEdge).toBeNull()
  })

  it('lets go of the connector once it is no longer drawn', () => {
    const store = linked()
    store.selectEdge({ source: 'A', target: 'B' })
    const spies = listen(store, ['selection'])

    // Its source drops it.
    store.place([rec('A')])
    expect(store.selectedEdge).toBeNull()
    expect(spies['selection']).toHaveBeenCalledTimes(1)

    // Its target leaves the canvas.
    const again = linked()
    again.selectEdge({ source: 'A', target: 'B' })
    again.reconcile([{ ...rec('A'), edges: new Map([['B', '{}']]) }, rec('C', 0, 300)])
    expect(again.selectedEdge).toBeNull()
  })

  it('keeps the connector selected while its source moves or restyles it', () => {
    const store = linked()
    store.selectEdge({ source: 'A', target: 'B' })
    store.place([{ ...rec('A', 0, 40), edges: new Map([['B', '{"line":"dashed"}']]) }])
    expect(store.selectedEdge).toEqual({ source: 'A', target: 'B' })
  })
})

describe('CanvasStore.edgeAt', () => {
  it('finds the connector drawn within the reach of a point, the nearest of several', () => {
    const store = new CanvasStore()
    // Alpha → Beta runs along y = 60, Gamma → Delta along y = 200.
    store.reconcile([
      { ...rec('A'), edges: new Map([['B', '{}']]) },
      rec('B', 400),
      { ...rec('C', 0, 140), edges: new Map([['D', '{}']]) },
      rec('D', 400, 140),
    ])

    expect(store.edgeAt({ x: 320, y: 65 }, 6)).toEqual({ source: 'A', target: 'B' })
    expect(store.edgeAt({ x: 320, y: 67 }, 6)).toBeNull()
    expect(store.edgeAt({ x: 320, y: 67 }, 8)).toEqual({ source: 'A', target: 'B' })
    // Both within reach: the nearer one, whichever is painted first.
    expect(store.edgeAt({ x: 320, y: 70 }, 500)).toEqual({ source: 'A', target: 'B' })
    expect(store.edgeAt({ x: 320, y: 190 }, 500)).toEqual({ source: 'C', target: 'D' })
  })

  it('measures to a card as drawn, as tall as its text', () => {
    const store = new CanvasStore()
    store.reconcile([{ ...rec('A'), edges: new Map([['B', '{}']]) }, rec('B', 400)])
    // Both texts need 200 px: the connector runs at y = 100, between the cards' drawn middles.
    store.setMeasuredHeights([
      ['A', 200],
      ['B', 200],
    ])

    expect(store.edgeAt({ x: 320, y: 100 }, 6)).toEqual({ source: 'A', target: 'B' })
    expect(store.edgeAt({ x: 320, y: 60 }, 6)).toBeNull()
  })
})
