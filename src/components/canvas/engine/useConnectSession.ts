/**
 * useConnectSession — drawing a connector by dragging a card's side dot. While the button
 * is down a preview runs from the dot to the pointer, and over another card it snaps to the side
 * facing the source, the card marked as the target; the preview is written to the DOM, so a frame
 * renders nothing in React. Dropping on that card stores a default connector on the source, as
 * one write and one undo step (`commit.ts`), and selects it. A drop on a card the source already
 * runs to selects that connector, since one runs each way at most; it, a drop on the source and a
 * cancelled drag write nothing. A drop on empty canvas adds a card there, connected from the source
 * (`useNewCard`). The card menu's *Connect to…* stores its connector the same way
 * (`storeConnector`).
 *
 * The card under the pointer is found by its world point in the store's grid index, not by the
 * DOM: the viewport captures the pointer, so every move is the viewport's.
 */

import { zoomTransform } from 'd3-zoom'
import type React from 'react'
import { useRef } from 'react'

import {
  beginGesture,
  cancelGesture,
  commitGesture,
  type Gesture,
} from '@/components/canvas/commit'
import {
  type ConnectorPaths,
  connectorPaths,
  curve,
  type Point,
  type Side,
  SIDES,
  sidePoint,
} from '@/components/canvas/engine/geometry'
import { connected } from '@/components/canvas/engine/sessions'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'

/** A press on a connect dot: the dot's card and side. */
export interface DotPress {
  cardId: string
  side: Side
}

export interface ConnectSession extends DotPress {
  gesture: Gesture
  /** The card under the pointer, other than the source: the one a drop connects to. */
  target: string | null
  /** The world point under the pointer while it is over empty canvas: where a drop adds a card. */
  drop: Point | null
}

/** The connect dot `target` is, or is inside, or null. */
export function dotUnder(target: Element): DotPress | null {
  const dot = target.closest<HTMLElement>('[data-dot-for]')
  const side = SIDES.find((s) => s === dot?.dataset['side'])
  const cardId = dot?.dataset['dotFor']
  return cardId === undefined || side === undefined ? null : { cardId, side }
}

/** The connector whose label `target` is in, as `EdgeLabels` marks it, or null. */
export function labelUnder(target: Element): EdgeEnds | null {
  const chip = target.closest<HTMLElement>('[data-edge-label]')
  const [source, to] = [chip?.dataset['edgeSource'], chip?.dataset['edgeTarget']]
  return source === undefined || to === undefined ? null : { source, target: to }
}

/** The world point the viewport shows at screen point (`clientX`, `clientY`). */
export function worldAt(viewport: HTMLElement, clientX: number, clientY: number): Point {
  const box = viewport.getBoundingClientRect()
  const [x, y] = zoomTransform(viewport).invert([
    clientX - box.left - viewport.clientLeft,
    clientY - box.top - viewport.clientTop,
  ])
  return { x, y }
}

/** The topmost card drawn under world point `p`, or null over empty canvas. */
export function cardAt(store: CanvasStore, p: Point): string | null {
  const hits = new Set(store.cardsIn({ x: p.x, y: p.y, w: 0, h: 0 }))
  if (hits.size === 0) return null
  return store.order.findLast((id) => hits.has(id)) ?? null
}

/**
 * End `gesture`, begun on card `source`, by storing a default connector from it to card `target`
 * as one write and one undo step (`commit.ts`), and selecting it; resolves whether the write was
 * saved. Null, with the gesture cancelled and nothing sent, where `connected` adds none: no target,
 * the source itself, or a card it already runs to. The dot's drop and the card menu's *Connect to…*
 * both connect through it.
 */
export function storeConnector(
  store: CanvasStore,
  pageId: string,
  gesture: Gesture,
  source: string,
  target: string | null,
): Promise<boolean> | null {
  const card = store.cards.get(source)
  const next = card ? connected(card, target) : null
  if (next === null) {
    cancelGesture(store, gesture)
    return null
  }
  store.place([next])
  if (target !== null) store.selectEdge({ source, target })
  return commitGesture(store, pageId, gesture, 'canvas.connectFailed')
}

export interface Connect {
  /** The preview's root (`ConnectPreview`). */
  previewRef: React.RefObject<HTMLDivElement | null>
  /** Begin from the dot pressed, or refuse with a message (`beginGesture`). */
  begin: (dot: DotPress) => ConnectSession | null
  move: (session: ConnectSession, e: { clientX: number; clientY: number }) => void
  /** End the drag, connecting to what is under the pointer if `commit`. */
  end: (session: ConnectSession, commit: boolean) => void
}

export function useConnectSession(
  store: CanvasStore,
  pageId: string,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  /** Add a card centred on world point `at`, connected from card `source` (`useNewCard`). */
  createConnected: (source: string, at: Point) => void,
): Connect {
  const previewRef = useRef<HTMLDivElement>(null)

  const draw = (session: ConnectSession, pointer: Point): void => {
    const root = previewRef.current
    const from = store.drawnRect(session.cardId)
    if (!root || !from) return
    const to = session.target === null ? null : store.drawnRect(session.target)
    // Over a card, the connector the drop would draw; elsewhere a line from the dot.
    const paths: ConnectorPaths = to
      ? connectorPaths(from, to, undefined)
      : { line: curve(sidePoint(from, session.side), session.side, pointer, null), heads: '' }
    root.hidden = false
    root.querySelector('[data-part="line"]')?.setAttribute('d', paths.line)
    root.querySelector('[data-part="heads"]')?.setAttribute('d', paths.heads)
    const mark = root.querySelector<HTMLElement>('[data-part="target"]')
    if (!mark) return
    mark.hidden = to === null
    if (to === null) return
    mark.style.transform = `translate(${to.x}px, ${to.y}px)`
    mark.style.width = `${to.w}px`
    mark.style.height = `${to.h}px`
  }

  return {
    previewRef,
    begin: (dot) => {
      const gesture = beginGesture(store, [dot.cardId])
      return gesture === null ? null : { ...dot, gesture, target: null, drop: null }
    },
    move: (session, e) => {
      const viewport = viewportRef.current
      if (!viewport) return
      const pointer = worldAt(viewport, e.clientX, e.clientY)
      const hit = cardAt(store, pointer)
      session.target = hit === session.cardId ? null : hit
      session.drop = hit === null ? pointer : null
      draw(session, pointer)
    },
    end: (session, commit) => {
      if (previewRef.current) previewRef.current.hidden = true
      if (commit && session.drop !== null) createConnected(session.cardId, session.drop)
      const target = commit ? session.target : null
      const saving = storeConnector(store, pageId, session.gesture, session.cardId, target)
      if (saving === null && target !== null) store.selectEdge({ source: session.cardId, target })
    },
  }
}
