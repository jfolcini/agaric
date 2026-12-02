// Viewport (d3-zoom) and pointer interactions for the custom engine. The world
// layer's transform is written straight to the DOM; React renders only when
// the set of cards in view changes.

import { select } from 'd3-selection'
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

import { homeViewport, markReady, registerEngine } from '../bench'
import { FAR_ZOOM } from '../geometry'
import type { Rect, Scene } from '../scene'
import { intersects, type CanvasStore } from './store'

const GRID = 10
const MIN_W = 160
const MIN_H = 80
const snap = (v: number) => Math.round(v / GRID) * GRID

export interface Visible {
  cards: string[]
  groups: string[]
}

export interface Ghost {
  source: string
  x: number
  y: number
}

type Session =
  | { kind: 'drag'; lead: string; start: [number, number]; orig: Map<string, [number, number]> }
  | { kind: 'resize'; id: string; dir: string; start: [number, number]; orig: Rect }
  | { kind: 'connect'; source: string }
  | { kind: 'marquee'; start: [number, number]; base: Set<string> }

export function useCanvasController(store: CanvasStore, scene: Scene, cull: boolean) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const transform = useRef<ZoomTransform>(zoomIdentity)
  const zoomRef = useRef<ZoomBehavior<HTMLDivElement, unknown> | null>(null)
  const viewportListeners = useRef(new Set<() => void>())
  const session = useRef<Session | null>(null)
  const [marquee, setMarquee] = useState<Rect | null>(null)
  const [ghost, setGhost] = useState<Ghost | null>(null)

  const computeVisible = useCallback(
    (t: ZoomTransform): Visible => {
      if (!cull) return { cards: [...store.cards.keys()], groups: [...store.groups.keys()] }
      const W = window.innerWidth
      const H = window.innerHeight
      const view = {
        x: (-t.x - W / 2) / t.k,
        y: (-t.y - H / 2) / t.k,
        w: (W * 2) / t.k,
        h: (H * 2) / t.k,
      }
      return {
        cards: store
          .cardsIn(view)
          .toSorted((a, b) => (store.rank.get(a) ?? 0) - (store.rank.get(b) ?? 0)),
        groups: [...store.groups.values()].filter((g) => intersects(g, view)).map((g) => g.id),
      }
    },
    [store, cull],
  )

  const [visible, setVisible] = useState<Visible>(() => {
    const h = homeViewport(scene)
    return computeVisible(zoomIdentity.translate(h.x, h.y).scale(h.k))
  })
  const visibleRef = useRef(visible)

  const refreshVisible = useCallback(() => {
    const next = computeVisible(transform.current)
    const prev = visibleRef.current
    const same =
      next.cards.length === prev.cards.length &&
      next.groups.length === prev.groups.length &&
      next.cards.every((id, i) => prev.cards[i] === id) &&
      next.groups.every((id, i) => prev.groups[i] === id)
    if (same) return
    visibleRef.current = next
    setVisible(next)
  }, [computeVisible])

  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const r = viewportRef.current?.getBoundingClientRect()
    const t = transform.current
    return [(clientX - (r?.left ?? 0) - t.x) / t.k, (clientY - (r?.top ?? 0) - t.y) / t.k]
  }

  useLayoutEffect(() => {
    const vp = viewportRef.current
    const world = worldRef.current
    if (!vp || !world) return
    const sel = select(vp)
    const apply = (t: ZoomTransform) => {
      transform.current = t
      world.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`
      vp.style.backgroundPosition = `${t.x}px ${t.y}px`
      vp.style.backgroundSize = `${20 * t.k}px ${20 * t.k}px`
      vp.dataset.zoom = t.k < FAR_ZOOM ? 'far' : 'near'
      refreshVisible()
      for (const fn of viewportListeners.current) fn()
    }
    const z = zoom<HTMLDivElement, unknown>()
      .scaleExtent([0.03, 2])
      .filter((e: Event) => {
        if (e.type === 'wheel') return (e as WheelEvent).ctrlKey
        if (e.type.startsWith('touch'))
          return !(e.target as Element).closest('.cv-card, .cv-group-label')
        const b = (e as MouseEvent).button
        return b === 1 || b === 2
      })
      .on('zoom', (e: { transform: ZoomTransform }) => apply(e.transform))
    zoomRef.current = z
    sel.call(z).on('dblclick.zoom', null)
    const h = homeViewport(scene)
    z.transform(sel, zoomIdentity.translate(h.x, h.y).scale(h.k))
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      e.preventDefault()
      z.translateBy(sel, -e.deltaX / transform.current.k, -e.deltaY / transform.current.k)
    }
    vp.addEventListener('wheel', onWheel, { passive: false })
    registerEngine({
      setViewport: (v) => z.transform(sel, zoomIdentity.translate(v.x, v.y).scale(v.k)),
      selectIds: (ids) => store.setSelection(ids),
      cardElement: (id) => vp.querySelector<HTMLElement>(`.cv-card[data-id="${id}"]`),
    })
    return () => vp.removeEventListener('wheel', onWheel)
  }, [store, scene, refreshVisible])

  useEffect(() => store.subscribe('membership', refreshVisible), [store, refreshVisible])
  useEffect(() => markReady(), [])

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const s = session.current
      if (!s) return
      const [wx, wy] = toWorld(e.clientX, e.clientY)
      if (s.kind === 'drag') {
        const lead = s.orig.get(s.lead) ?? [0, 0]
        const dx = snap(lead[0] + wx - s.start[0]) - lead[0]
        const dy = snap(lead[1] + wy - s.start[1]) - lead[1]
        store.batch(() => {
          for (const [id, [ox, oy]] of s.orig) store.setRect(id, { x: ox + dx, y: oy + dy })
        })
      } else if (s.kind === 'resize') {
        const dx = wx - s.start[0]
        const dy = wy - s.start[1]
        let { x, y, w, h } = s.orig
        if (s.dir.includes('e')) w = Math.max(MIN_W, snap(s.orig.w + dx))
        if (s.dir.includes('s')) h = Math.max(MIN_H, snap(s.orig.h + dy))
        if (s.dir.includes('w')) {
          w = Math.max(MIN_W, snap(s.orig.w - dx))
          x = s.orig.x + s.orig.w - w
        }
        if (s.dir.includes('n')) {
          h = Math.max(MIN_H, snap(s.orig.h - dy))
          y = s.orig.y + s.orig.h - h
        }
        store.setRect(s.id, { x, y, w, h })
      } else if (s.kind === 'connect') {
        setGhost({ source: s.source, x: wx, y: wy })
      } else {
        const [sx, sy] = s.start
        const r = {
          x: Math.min(sx, wx),
          y: Math.min(sy, wy),
          w: Math.abs(wx - sx),
          h: Math.abs(wy - sy),
        }
        setMarquee(r)
        store.setSelection([...s.base, ...store.cardsIn(r)])
      }
    },
    [store],
  )

  const onPointerUp = useCallback(
    (e: PointerEvent) => {
      const s = session.current
      session.current = null
      window.removeEventListener('pointermove', onPointerMove)
      if (s?.kind === 'connect') {
        const hit = document
          .elementFromPoint(e.clientX, e.clientY)
          ?.closest<HTMLElement>('.cv-card')
        const target = hit?.dataset.id
        if (target && target !== s.source) store.addEdge(s.source, target)
        setGhost(null)
      }
      setMarquee(null)
    },
    [store, onPointerMove],
  )

  const begin = (s: Session) => {
    session.current = s
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp, { once: true })
  }

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    const el = e.target as HTMLElement
    const owner = el.closest<HTMLElement>('[data-id]')
    const id = owner?.dataset.id
    const start = toWorld(e.clientX, e.clientY)
    if (id && el.closest('[data-handle]')) {
      begin({ kind: 'connect', source: id })
    } else if (id && el.closest('[data-resize]')) {
      const orig = store.rectOf(id)
      if (orig)
        begin({
          kind: 'resize',
          id,
          dir: el.closest<HTMLElement>('[data-resize]')?.dataset.resize ?? 'se',
          start,
          orig,
        })
    } else if (id && (el.closest('.cv-card') || el.closest('.cv-group-label'))) {
      if (e.shiftKey) {
        const next = new Set(store.selection)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        store.setSelection(next)
      } else if (!store.selection.has(id)) {
        store.setSelection([id])
      }
      const orig = new Map<string, [number, number]>()
      for (const sid of store.selection) {
        const r = store.rectOf(sid)
        if (r) orig.set(sid, [r.x, r.y])
        if (!store.groups.has(sid)) continue
        for (const c of store.cards.values()) if (c.group === sid) orig.set(c.id, [c.x, c.y])
      }
      if (orig.has(id)) begin({ kind: 'drag', lead: id, start, orig })
    } else if (e.pointerType !== 'touch') {
      viewportRef.current?.focus()
      const base = e.shiftKey ? new Set(store.selection) : new Set<string>()
      store.setSelection(base)
      begin({ kind: 'marquee', start, base })
    }
  }

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const focused = (e.target as HTMLElement).closest<HTMLElement>('.cv-card')?.dataset.id
    if ((e.key === 'Enter' || e.key === ' ') && focused) {
      store.setSelection([focused])
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      store.deleteSelection()
    } else if (e.key === 'Escape') {
      store.setSelection([])
    } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
      store.setSelection(store.cards.keys())
    } else if (e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 50 : GRID
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      store.batch(() => {
        for (const id of store.selection) {
          const r = store.rectOf(id)
          if (r) store.setRect(id, { x: r.x + dx, y: r.y + dy })
        }
      })
    } else {
      return
    }
    e.preventDefault()
  }

  const zoomBy = (factor: number) => {
    const vp = viewportRef.current
    if (vp && zoomRef.current) zoomRef.current.scaleBy(select(vp), factor)
  }

  const fitView = () => {
    const vp = viewportRef.current
    if (!vp || !zoomRef.current) return
    const rs = [...store.groups.values(), ...store.cards.values()]
    if (rs.length === 0) return
    const x0 = Math.min(...rs.map((r) => r.x))
    const y0 = Math.min(...rs.map((r) => r.y))
    const x1 = Math.max(...rs.map((r) => r.x + r.w))
    const y1 = Math.max(...rs.map((r) => r.y + r.h))
    const k = Math.min(vp.clientWidth / (x1 - x0), vp.clientHeight / (y1 - y0)) * 0.9
    zoomRef.current.transform(
      select(vp),
      zoomIdentity
        .translate(
          vp.clientWidth / 2 - ((x0 + x1) / 2) * k,
          vp.clientHeight / 2 - ((y0 + y1) / 2) * k,
        )
        .scale(k),
    )
  }

  const onViewport = useCallback((fn: () => void) => {
    viewportListeners.current.add(fn)
    return () => {
      viewportListeners.current.delete(fn)
    }
  }, [])

  const panTo = (wx: number, wy: number) => {
    const vp = viewportRef.current
    if (vp && zoomRef.current) zoomRef.current.translateTo(select(vp), wx, wy)
  }

  return {
    viewportRef: viewportRef as RefObject<HTMLDivElement>,
    worldRef: worldRef as RefObject<HTMLDivElement>,
    transform,
    onViewport,
    visible,
    marquee,
    ghost,
    onPointerDown,
    onKeyDown,
    zoomBy,
    fitView,
    panTo,
  }
}
