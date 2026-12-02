import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'

import { CardBody } from '../Card'
import { pickSides, sidePoint, type Side } from '../geometry'
import type { Rect } from '../scene'
import type { CanvasStore } from './store'
import type { Ghost } from './useCanvasController'

const SIDES: Side[] = ['top', 'right', 'bottom', 'left']
const RESIZE = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']

function useRecord<T>(store: CanvasStore, id: string, read: () => T): T {
  const subscribe = useCallback((cb: () => void) => store.subscribe(id, cb), [store, id])
  return useSyncExternalStore(subscribe, read)
}

function useVersion(store: CanvasStore): number {
  const subscribe = useCallback((cb: () => void) => store.subscribe('membership', cb), [store])
  return useSyncExternalStore(subscribe, () => store.version)
}

function ResizeHandles() {
  return RESIZE.map((d) => <div key={d} className={`cv-resize cv-resize-${d}`} data-resize={d} />)
}

const CardView = memo(({ store, id }: { store: CanvasStore; id: string }) => {
  const c = useRecord(store, id, () => store.cards.get(id))
  if (!c) return null
  return (
    <article
      className="cv-card"
      data-id={id}
      aria-roledescription="card"
      aria-label={c.data.title}
      data-selected={c.selected || undefined}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a card holds block content a <button> may not, so the article itself takes focus, as React Flow's nodes do
      tabIndex={0}
      style={{ transform: `translate(${c.x}px, ${c.y}px)`, width: c.w, height: c.h }}
    >
      <div
        className={c.selected ? 'card-frame is-selected' : 'card-frame'}
        data-color={c.data.color}
      >
        <CardBody data={c.data} />
      </div>
      {SIDES.map((s) => (
        <div key={s} className={`cv-handle cv-handle-${s}`} data-handle={s} />
      ))}
      {c.selected && <ResizeHandles />}
    </article>
  )
})

const GroupView = memo(({ store, id }: { store: CanvasStore; id: string }) => {
  const g = useRecord(store, id, () => store.groups.get(id))
  if (!g) return null
  return (
    <div
      className="cv-group"
      data-id={id}
      style={{ transform: `translate(${g.x}px, ${g.y}px)`, width: g.w, height: g.h }}
    >
      <div className={g.selected ? 'group-frame is-selected' : 'group-frame'}>
        <div className="group-label cv-group-label">{g.label}</div>
      </div>
      {g.selected && <ResizeHandles />}
    </div>
  )
})

function bezier(a: [number, number], sa: Side, b: [number, number], sb: Side): string {
  const off = Math.max(30, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.35)
  const push = ([x, y]: [number, number], s: Side): [number, number] =>
    s === 'top'
      ? [x, y - off]
      : s === 'bottom'
        ? [x, y + off]
        : s === 'left'
          ? [x - off, y]
          : [x + off, y]
  const c1 = push(a, sa)
  const c2 = push(b, sb)
  return `M${a[0]},${a[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${b[0]},${b[1]}`
}

function edgePath(a: Rect, b: Rect) {
  const [sa, sb] = pickSides(a, b)
  const p1 = sidePoint(a, sa)
  const p2 = sidePoint(b, sb)
  return { d: bezier(p1, sa, p2, sb), mid: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2] as const }
}

const EdgeView = memo(({ store, id }: { store: CanvasStore; id: string }) => {
  const e = store.edges.get(id)
  const a = useRecord(store, e?.source ?? '', () => (e ? store.cards.get(e.source) : undefined))
  const b = useRecord(store, e?.target ?? '', () => (e ? store.cards.get(e.target) : undefined))
  if (!e || !a || !b) return null
  const { d, mid } = edgePath(a, b)
  return (
    <g>
      <path className="cv-edge" d={d} markerEnd="url(#cv-arrow)" />
      {e.label && (
        <text
          className="cv-edge-label"
          x={mid[0]}
          y={mid[1]}
          textAnchor="middle"
          dominantBaseline="middle"
        >
          {e.label}
        </text>
      )}
    </g>
  )
})

export function GroupsLayer({ store, ids }: { store: CanvasStore; ids: string[] }) {
  return ids.map((id) => <GroupView key={id} store={store} id={id} />)
}

export function CardsLayer({ store, ids }: { store: CanvasStore; ids: string[] }) {
  return ids.map((id) => <CardView key={id} store={store} id={id} />)
}

export function EdgesLayer({
  store,
  cards,
  ghost,
}: {
  store: CanvasStore
  cards: string[]
  ghost: Ghost | null
}) {
  const version = useVersion(store)
  const ids = useMemo(() => {
    const out = new Set<string>()
    for (const c of cards) for (const e of store.edgesOf.get(c) ?? []) out.add(e)
    return [...out]
    // `version` re-collects after an edge is added or removed.
  }, [store, cards, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const source = ghost ? store.cards.get(ghost.source) : undefined
  return (
    <svg className="cv-edges">
      <defs>
        <marker
          id="cv-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="9"
          markerHeight="9"
          orient="auto-start-reverse"
        >
          <path d="M0,1 L9,5 L0,9 z" className="cv-arrow" />
        </marker>
      </defs>
      {ids.map((id) => (
        <EdgeView key={id} store={store} id={id} />
      ))}
      {ghost && source && (
        <path
          className="cv-edge cv-ghost"
          d={edgePath(source, { x: ghost.x, y: ghost.y, w: 0, h: 0 }).d}
          markerEnd="url(#cv-arrow)"
        />
      )}
    </svg>
  )
}
