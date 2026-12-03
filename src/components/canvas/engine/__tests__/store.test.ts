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
})
