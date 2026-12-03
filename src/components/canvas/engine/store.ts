/**
 * CanvasStore — a canvas view's transient scene (#7214): immutable card records replaced on
 * write, with one listener set per card id, so a change re-renders only the card it touches.
 * A plain class made per mounted view and dropped with it: it persists nothing and can always
 * be rebuilt with `sceneFrom`. Not a Zustand store, whose one listener set would wake every card.
 *
 * It also holds what the camera shows: the visible set, the cards worth mounting, found through a
 * grid index over the cards as drawn; and the tier, whether cards are drawn titles-only. A card
 * is drawn at least its rect's height and grows with its text, so the height its text needs,
 * measured on screen, counts, in its shape (`fitHeight`).
 *
 * And it holds what the user is doing: the selection, either cards or one connector, never both,
 * and whether a gesture or its write is still under way, during which a read of the cards'
 * properties would put them back where they were.
 *
 * Listener keys: a card's id, its record, its text's height or whether it is selected changed;
 * `order`, the ids or their order changed; `scene`, anything did; `selection`, the selection, of
 * cards or of a connector, did; `edges`, the connectors drawn may have; `visible`, the set of
 * visible ids did; `far`, the tier flipped; `camera`, the camera moved; `idle`, the last gesture
 * or write under way ended.
 */

import { connectorDistance, fitHeight, type Point } from '@/components/canvas/engine/geometry'
import {
  drawnEdges,
  type SceneCard,
  type SceneEdge,
  sameEdges,
  sameStyle,
} from '@/components/canvas/engine/scene'
import type { CanvasRect } from '@/lib/canvas-props'

type Listener = () => void

/** Below this zoom cards show only their first line. */
const FAR_ZOOM = 0.45
/** Above this zoom they show everything again: the gap keeps a zoom near the line from flickering. */
const NEAR_ZOOM = 0.5
/** The grid index's cell, in world pixels. */
const CELL = 1024

const intersects = (a: CanvasRect, b: CanvasRect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i])

/** Each grid cell `r` touches, as its key. */
function* cellsOf(r: CanvasRect): Generator<string> {
  for (let cx = Math.floor(r.x / CELL); cx <= Math.floor((r.x + r.w) / CELL); cx++) {
    for (let cy = Math.floor(r.y / CELL); cy <= Math.floor((r.y + r.h) / CELL); cy++) {
      yield `${cx},${cy}`
    }
  }
}

/** A connector, by the cards it runs from and to. */
export type EdgeEnds = Pick<SceneEdge, 'source' | 'target'>

export const sameRect = (a: CanvasRect, b: CanvasRect): boolean =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

export class CanvasStore {
  cards = new Map<string, SceneCard>()
  /** Card ids in sibling order, which is paint order; replaced, never mutated. */
  order: readonly string[] = []
  /** The ids of the cards near enough the camera to mount, in paint order; replaced, never mutated. */
  visible: readonly string[] = []
  /** Whether the camera is zoomed out far enough to draw titles only. */
  far = false
  /** The selected cards' ids; replaced, never mutated. */
  selection: ReadonlySet<string> = new Set()
  /** The selected connector, or null; never selected beside a card. */
  selectedEdge: EdgeEnds | null = null
  /** How many writes of the cards' properties were sent: a read sent before one may not hold it. */
  writeSeq = 0
  /** The gestures open and the writes not yet answered. */
  private holds = 0
  /** The world rect the visible set covers, or null before the camera is first set. */
  private view: CanvasRect | null = null
  /** The height each card's text last needed at the near tier, in world pixels. */
  private measured = new Map<string, number>()
  /** How many connectors drawn touch each card, or null once they may have changed. */
  private connectionCounts: Map<string, number> | null = null
  private grid = new Map<string, Set<string>>()
  private cellKeys = new Map<string, string[]>()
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
        const sameConnectors = held !== undefined && sameEdges(held.edges, card.edges)
        if (held && sameConnectors && sameRect(held, card) && sameStyle(held, card)) continue
        if (!sameConnectors) this.connectorsChanged()
        this.cards.set(card.id, card)
        this.index(card.id)
        this.emit(card.id)
        this.emit('scene')
      }
      for (const id of this.cards.keys()) {
        if (ids.has(id)) continue
        this.cards.delete(id)
        this.measured.delete(id)
        this.connectorsChanged()
        this.index(id)
        this.emit(id)
        this.emit('scene')
      }
      if ([...this.selection].some((id) => !ids.has(id))) {
        this.selection = new Set([...this.selection].filter((id) => ids.has(id)))
        this.emit('selection')
      }
      this.dropUndrawnEdge()
      if (scene.length !== this.order.length || scene.some((c, i) => c.id !== this.order[i])) {
        this.order = scene.map((c) => c.id)
        this.emit('order')
        this.emit('scene')
      }
      this.refreshVisible()
    })
  }

  /** Put each of `cards` that is still a card at its new rect, telling each listener once. */
  place(cards: Iterable<SceneCard>): void {
    this.batch(() => {
      for (const card of cards) {
        const held = this.cards.get(card.id)
        if (!held) continue
        if (held.edges !== card.edges) this.connectorsChanged()
        this.cards.set(card.id, card)
        this.index(card.id)
        this.emit(card.id)
        this.emit('scene')
      }
      this.dropUndrawnEdge()
      this.refreshVisible()
    })
  }

  /** Select exactly those of `ids` that are cards, and no connector. */
  select(ids: Iterable<string>): void {
    const next = new Set<string>()
    for (const id of ids) if (this.cards.has(id)) next.add(id)
    const prior = this.selection
    this.batch(() => {
      for (const id of prior) if (!next.has(id)) this.emit(id)
      for (const id of next) if (!prior.has(id)) this.emit(id)
      this.selection = next
      this.selectedEdge = null
      this.emit('selection')
      this.refreshVisible()
    })
  }

  /** Select connector `edge` alone, if it is drawn. */
  selectEdge(edge: EdgeEnds): void {
    if (!this.draws(edge)) return
    this.batch(() => {
      this.select([])
      this.selectedEdge = edge
    })
  }

  /** Whether connector `edge` is drawn: it runs between two cards of the scene. */
  private draws({ source, target }: EdgeEnds): boolean {
    return (
      source !== target &&
      this.cards.has(target) &&
      this.cards.get(source)?.edges?.has(target) === true
    )
  }

  /** Let go of the selected connector once it is no longer drawn. */
  private dropUndrawnEdge(): void {
    if (this.selectedEdge === null || this.draws(this.selectedEdge)) return
    this.selectedEdge = null
    this.emit('selection')
  }

  /** The connector drawn nearest world point `p`, if one lies within `reach` of it. */
  edgeAt(p: Point, reach: number): EdgeEnds | null {
    let nearest: EdgeEnds | null = null
    let best = reach
    for (const { source, target, edge } of drawnEdges(this.cards, this.order)) {
      const [a, b] = [this.drawnRect(source), this.drawnRect(target)]
      if (!a || !b) continue
      const d = connectorDistance(a, b, edge.ends, p)
      if (d > best) continue
      best = d
      nearest = { source, target }
    }
    return nearest
  }

  /** Whether a gesture is open or a write unanswered. */
  get busy(): boolean {
    return this.holds > 0
  }

  /** Mark a gesture, and then its write, as under way until the returned release is called. */
  hold(): () => void {
    this.holds++
    return () => {
      if (--this.holds === 0) this.emit('idle')
    }
  }

  /**
   * Show what the camera sees: transform `t` (world to screen) over a `width` × `height`
   * viewport. The visible set takes in half a viewport more each way, so a pan mounts cards
   * before they reach the edge.
   */
  setCamera(t: { x: number; y: number; k: number }, width: number, height: number): void {
    this.view = {
      x: (-t.x - width / 2) / t.k,
      y: (-t.y - height / 2) / t.k,
      w: (2 * width) / t.k,
      h: (2 * height) / t.k,
    }
    this.batch(() => {
      this.emit('camera')
      this.refreshVisible()
      const far = t.k < (this.far ? NEAR_ZOOM : FAR_ZOOM)
      if (far === this.far) return
      this.far = far
      this.emit('far')
    })
  }

  /**
   * Take the heights the cards' text needs, as measured on screen: a card whose text outgrows its
   * rect is found by it.
   */
  setMeasuredHeights(heights: Iterable<readonly [id: string, h: number]>): void {
    this.batch(() => {
      for (const [id, h] of heights) {
        if (!this.cards.has(id) || this.measured.get(id) === h) continue
        this.measured.set(id, h)
        this.index(id)
        this.emit(id)
        this.emit('scene')
      }
      this.refreshVisible()
    })
  }

  /**
   * The height card `id` needs to hold its text in its shape, or 0 before the text is first
   * measured.
   */
  textHeight(id: string): number {
    return fitHeight(this.cards.get(id)?.shape, this.measured.get(id) ?? 0)
  }

  /** A card as drawn: its rect, as tall as its text needs if that is taller. */
  private drawn(card: SceneCard): CanvasRect {
    const h = Math.max(card.h, this.textHeight(card.id))
    return { x: card.x, y: card.y, w: card.w, h }
  }

  private connectorsChanged(): void {
    this.connectionCounts = null
    this.emit('edges')
  }

  /** How many connectors drawn run to or from card `id`. */
  connections(id: string): number {
    if (this.connectionCounts === null) {
      const counts = new Map<string, number>()
      for (const { source, target } of drawnEdges(this.cards, this.order)) {
        counts.set(source, (counts.get(source) ?? 0) + 1)
        counts.set(target, (counts.get(target) ?? 0) + 1)
      }
      this.connectionCounts = counts
    }
    return this.connectionCounts.get(id) ?? 0
  }

  /** Card `id`'s drawn box, or null if it is no card. */
  drawnRect(id: string): CanvasRect | null {
    const card = this.cards.get(id)
    return card ? this.drawn(card) : null
  }

  /** The ids of the cards whose drawn box intersects `r`. */
  cardsIn(r: CanvasRect): string[] {
    const out = new Set<string>()
    for (const key of cellsOf(r)) {
      for (const id of this.grid.get(key) ?? []) {
        const card = this.cards.get(id)
        if (card && intersects(this.drawn(card), r)) out.add(id)
      }
    }
    return [...out]
  }

  /** File card `id` under the cells its drawn box touches now, or under none once it is gone. */
  private index(id: string): void {
    for (const key of this.cellKeys.get(id) ?? []) this.grid.get(key)?.delete(id)
    const card = this.cards.get(id)
    if (!card) {
      this.cellKeys.delete(id)
      return
    }
    const keys = [...cellsOf(this.drawn(card))]
    for (const key of keys) {
      let ids = this.grid.get(key)
      if (!ids) this.grid.set(key, (ids = new Set()))
      ids.add(id)
    }
    this.cellKeys.set(id, keys)
  }

  /** A selected card stays mounted wherever the camera is: the user is acting on it. */
  private refreshVisible(): void {
    const inView = new Set(this.view ? this.cardsIn(this.view) : [])
    const next = this.order.filter((id) => inView.has(id) || this.selection.has(id))
    if (sameIds(next, this.visible)) return
    this.visible = next
    this.emit('visible')
  }

  /** The box around the cards `ids`, by default every card, as drawn, or null with none. */
  bounds(ids: Iterable<string> = this.cards.keys()): CanvasRect | null {
    let x0 = Number.POSITIVE_INFINITY
    let y0 = Number.POSITIVE_INFINITY
    let x1 = Number.NEGATIVE_INFINITY
    let y1 = Number.NEGATIVE_INFINITY
    for (const id of ids) {
      const card = this.cards.get(id)
      if (!card) continue
      const c = this.drawn(card)
      x0 = Math.min(x0, c.x)
      y0 = Math.min(y0, c.y)
      x1 = Math.max(x1, c.x + c.w)
      y1 = Math.max(y1, c.y + c.h)
    }
    if (x0 === Number.POSITIVE_INFINITY) return null
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  }
}
