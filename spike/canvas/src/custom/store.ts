// The custom engine's scene store: immutable records replaced on write, one
// listener set per id, a grid index for viewport and marquee queries.

import type { CardData, Rect, Scene } from '../scene'

export interface CardRec extends Rect {
  id: string
  group: string | null
  data: CardData
  selected: boolean
}

export interface GroupRec extends Rect {
  id: string
  label: string
  selected: boolean
}

export interface EdgeRec {
  id: string
  source: string
  target: string
  label: string | null
}

type Listener = () => void
const CELL = 1024

export const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

export class CanvasStore {
  cards = new Map<string, CardRec>()
  groups = new Map<string, GroupRec>()
  edges = new Map<string, EdgeRec>()
  edgesOf = new Map<string, Set<string>>()
  selection = new Set<string>()
  /** Paint order: z-order is sibling order, so the DOM keeps it. */
  rank = new Map<string, number>()
  /** Bumped when the set of cards, groups or edges changes. */
  version = 0
  private listeners = new Map<string, Set<Listener>>()
  private pending = new Set<string>()
  private batching = 0
  private grid = new Map<string, Set<string>>()
  private cellsOf = new Map<string, string[]>()
  private nextEdge = 0

  constructor(scene: Scene) {
    for (const g of scene.groups) this.groups.set(g.id, { ...g, selected: false })
    for (const c of scene.cards) {
      this.rank.set(c.id, this.rank.size)
      this.cards.set(c.id, { ...c, selected: false })
      this.index(c.id)
    }
    for (const e of scene.edges) this.linkEdge({ ...e })
    this.nextEdge = scene.edges.length
  }

  subscribe = (key: string, fn: Listener): (() => void) => {
    let set = this.listeners.get(key)
    if (!set) this.listeners.set(key, (set = new Set()))
    set.add(fn)
    return () => set.delete(fn)
  }

  batch(fn: () => void): void {
    this.batching++
    try {
      fn()
    } finally {
      if (--this.batching === 0) {
        const keys = [...this.pending]
        this.pending.clear()
        for (const k of keys) this.listeners.get(k)?.forEach((f) => f())
      }
    }
  }

  private emit(key: string): void {
    if (this.batching) this.pending.add(key)
    else this.listeners.get(key)?.forEach((f) => f())
  }

  private linkEdge(e: EdgeRec): void {
    this.edges.set(e.id, e)
    for (const end of [e.source, e.target]) {
      let set = this.edgesOf.get(end)
      if (!set) this.edgesOf.set(end, (set = new Set()))
      set.add(e.id)
    }
  }

  private index(id: string): void {
    for (const key of this.cellsOf.get(id) ?? []) this.grid.get(key)?.delete(id)
    const c = this.cards.get(id)
    if (!c) {
      this.cellsOf.delete(id)
      return
    }
    const keys: string[] = []
    for (let cx = Math.floor(c.x / CELL); cx <= Math.floor((c.x + c.w) / CELL); cx++) {
      for (let cy = Math.floor(c.y / CELL); cy <= Math.floor((c.y + c.h) / CELL); cy++) {
        const key = `${cx},${cy}`
        let set = this.grid.get(key)
        if (!set) this.grid.set(key, (set = new Set()))
        set.add(id)
        keys.push(key)
      }
    }
    this.cellsOf.set(id, keys)
  }

  cardsIn(r: Rect): string[] {
    const out = new Set<string>()
    for (let cx = Math.floor(r.x / CELL); cx <= Math.floor((r.x + r.w) / CELL); cx++) {
      for (let cy = Math.floor(r.y / CELL); cy <= Math.floor((r.y + r.h) / CELL); cy++) {
        for (const id of this.grid.get(`${cx},${cy}`) ?? []) {
          const c = this.cards.get(id)
          if (c && intersects(c, r)) out.add(id)
        }
      }
    }
    return [...out]
  }

  rectOf(id: string): Rect | undefined {
    return this.cards.get(id) ?? this.groups.get(id)
  }

  /** Move or resize a card or group. */
  setRect(id: string, r: Partial<Rect>): void {
    const card = this.cards.get(id)
    if (card) {
      this.cards.set(id, { ...card, ...r })
      this.index(id)
    } else {
      const group = this.groups.get(id)
      if (!group) return
      this.groups.set(id, { ...group, ...r })
    }
    this.emit(id)
    this.emit('geometry')
  }

  setSelection(ids: Iterable<string>): void {
    const next = new Set(ids)
    const flip = (id: string, selected: boolean) => {
      const c = this.cards.get(id)
      if (c) this.cards.set(id, { ...c, selected })
      const g = this.groups.get(id)
      if (g) this.groups.set(id, { ...g, selected })
      this.emit(id)
    }
    this.batch(() => {
      for (const id of this.selection) if (!next.has(id)) flip(id, false)
      for (const id of next) if (!this.selection.has(id)) flip(id, true)
      this.selection = next
    })
  }

  addEdge(source: string, target: string): void {
    this.linkEdge({ id: `e${this.nextEdge++}`, source, target, label: null })
    this.version++
    this.emit('membership')
  }

  deleteSelection(): void {
    for (const id of this.selection) {
      this.cards.delete(id)
      this.groups.delete(id)
      this.index(id)
      for (const eid of this.edgesOf.get(id) ?? []) {
        const e = this.edges.get(eid)
        if (!e) continue
        this.edges.delete(eid)
        this.edgesOf.get(e.source === id ? e.target : e.source)?.delete(eid)
      }
      this.edgesOf.delete(id)
    }
    this.selection = new Set()
    this.version++
    this.emit('membership')
    this.emit('geometry')
  }
}
