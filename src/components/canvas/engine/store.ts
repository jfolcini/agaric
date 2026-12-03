/**
 * CanvasStore — a canvas view's transient scene (#7214): immutable card records replaced on
 * write, with one listener set per card id, so a change re-renders only the card it touches.
 * A plain class made per mounted view and dropped with it: it persists nothing and can always
 * be rebuilt with `sceneFrom`. Not a Zustand store, whose one listener set would wake every card.
 *
 * Listener keys: a card's id; `order`, the ids or their order changed; `scene`, anything did.
 */

import type { SceneCard } from '@/components/canvas/engine/scene'
import type { CanvasRect } from '@/lib/canvas-props'

type Listener = () => void

const sameRect = (a: CanvasRect, b: CanvasRect): boolean =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

export class CanvasStore {
  cards = new Map<string, SceneCard>()
  /** Card ids in sibling order, which is paint order; replaced, never mutated. */
  order: readonly string[] = []
  private listeners = new Map<string, Set<Listener>>()
  private pending = new Set<string>()
  private batching = 0

  subscribe = (key: string, fn: Listener): (() => void) => {
    let set = this.listeners.get(key)
    if (!set) this.listeners.set(key, (set = new Set()))
    set.add(fn)
    return () => set.delete(fn)
  }

  /** Run `fn`, telling each listener once at the end however many writes named its key. */
  private batch(fn: () => void): void {
    this.batching++
    try {
      fn()
    } finally {
      if (--this.batching === 0) {
        const keys = [...this.pending]
        this.pending.clear()
        for (const key of keys) for (const listener of this.listeners.get(key) ?? []) listener()
      }
    }
  }

  private emit(key: string): void {
    if (this.batching) this.pending.add(key)
    else for (const listener of this.listeners.get(key) ?? []) listener()
  }

  /** Take `scene` as the cards to draw, emitting only for what differs from the cards held. */
  reconcile(scene: readonly SceneCard[]): void {
    this.batch(() => {
      const ids = new Set<string>()
      for (const card of scene) {
        ids.add(card.id)
        const held = this.cards.get(card.id)
        if (held && sameRect(held, card)) continue
        this.cards.set(card.id, card)
        this.emit(card.id)
        this.emit('scene')
      }
      for (const id of this.cards.keys()) {
        if (ids.has(id)) continue
        this.cards.delete(id)
        this.emit(id)
        this.emit('scene')
      }
      if (scene.length !== this.order.length || scene.some((c, i) => c.id !== this.order[i])) {
        this.order = scene.map((c) => c.id)
        this.emit('order')
        this.emit('scene')
      }
    })
  }

  /** The box around every card, or null with none. */
  bounds(): CanvasRect | null {
    if (this.cards.size === 0) return null
    let x0 = Number.POSITIVE_INFINITY
    let y0 = Number.POSITIVE_INFINITY
    let x1 = Number.NEGATIVE_INFINITY
    let y1 = Number.NEGATIVE_INFINITY
    for (const c of this.cards.values()) {
      x0 = Math.min(x0, c.x)
      y0 = Math.min(y0, c.y)
      x1 = Math.max(x1, c.x + c.w)
      y1 = Math.max(y1, c.y + c.h)
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  }
}
