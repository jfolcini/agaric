/**
 * useConnectSession — drawing a connector by dragging a card's side dot (#7214). While the button
 * is down a preview runs from the dot to the pointer, and over another card it snaps to the side
 * facing the source, the card marked as the target; the preview is written to the DOM, so a frame
 * renders nothing in React. Dropping on that card stores a default connector on the source, as
 * one write and one undo step (`commit.ts`). A drop on the source, on empty canvas or on a card
 * the source already runs to writes nothing, and neither does a cancelled drag.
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
  drawnBox,
  type Point,
  type Side,
  SIDES,
  sidePoint,
} from '@/components/canvas/engine/geometry'
import { connected } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import type { CanvasRect } from '@/lib/canvas-props'

/** A press on a connect dot: the dot's card and side. */
export interface DotPress {
  cardId: string
  side: Side
}

export interface ConnectSession extends DotPress {
  gesture: Gesture
  /** The card under the pointer, other than the source: the one a drop connects to. */
  target: string | null
}

/** The connect dot `target` is, or is inside, or null. */
export function dotUnder(target: Element): DotPress | null {
  const dot = target.closest<HTMLElement>('[data-dot-for]')
  const side = SIDES.find((s) => s === dot?.dataset['side'])
  const cardId = dot?.dataset['dotFor']
  return cardId === undefined || side === undefined ? null : { cardId, side }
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

/** Card `id` as drawn, or undefined once it is gone. */
export function drawnCard(store: CanvasStore, id: string): CanvasRect | undefined {
  const card = store.cards.get(id)
  return card && drawnBox(card, store.textHeight(id))
}

export interface Connect {
  /** The preview's root (`ConnectPreview`). */
  previewRef: React.RefObject<HTMLDivElement | null>
  /** Begin from the dot pressed, or refuse with a message (`beginGesture`). */
  begin: (dot: DotPress) => ConnectSession | null
  move: (session: ConnectSession, e: { clientX: number; clientY: number }) => void
  /** End the drag, connecting to the card under the pointer if `commit`. */
  end: (session: ConnectSession, commit: boolean) => void
}

export function useConnectSession(
  store: CanvasStore,
  pageId: string,
  viewportRef: React.RefObject<HTMLDivElement | null>,
): Connect {
  const previewRef = useRef<HTMLDivElement>(null)

  const draw = (session: ConnectSession, pointer: Point): void => {
    const root = previewRef.current
    const from = drawnCard(store, session.cardId)
    if (!root || !from) return
    const to = session.target === null ? undefined : drawnCard(store, session.target)
    // Over a card, the connector the drop would draw; elsewhere a line from the dot.
    const paths: ConnectorPaths = to
      ? connectorPaths(from, to, undefined)
      : { line: curve(sidePoint(from, session.side), session.side, pointer, null), heads: '' }
    root.hidden = false
    root.querySelector('[data-part="line"]')?.setAttribute('d', paths.line)
    root.querySelector('[data-part="heads"]')?.setAttribute('d', paths.heads)
    const mark = root.querySelector<HTMLElement>('[data-part="target"]')
    if (!mark) return
    mark.hidden = to === undefined
    if (to === undefined) return
    mark.style.transform = `translate(${to.x}px, ${to.y}px)`
    mark.style.width = `${to.w}px`
    mark.style.height = `${to.h}px`
  }

  return {
    previewRef,
    begin: (dot) => {
      const gesture = beginGesture(store, [dot.cardId])
      return gesture === null ? null : { ...dot, gesture, target: null }
    },
    move: (session, e) => {
      const viewport = viewportRef.current
      if (!viewport) return
      const pointer = worldAt(viewport, e.clientX, e.clientY)
      const hit = cardAt(store, pointer)
      session.target = hit === session.cardId ? null : hit
      draw(session, pointer)
    },
    end: (session, commit) => {
      if (previewRef.current) previewRef.current.hidden = true
      const source = store.cards.get(session.cardId)
      const next = commit && source ? connected(source, session.target) : null
      if (next === null) {
        cancelGesture(store, session.gesture)
        return
      }
      store.place([next])
      void commitGesture(store, pageId, session.gesture, 'canvas.connectFailed')
    },
  }
}
