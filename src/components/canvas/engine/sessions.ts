/**
 * sessions — what a canvas gesture makes of the cards it began with, as pure functions:
 * a drag and a nudge move them, a handle resizes one, a marquee picks them, a modified click
 * toggles one, a connect drop joins two, a toolbar restyles them or a connector, and a delete
 * drops a connector.
 */

import { NORMALS, type Point, type Side } from '@/components/canvas/engine/geometry'
import { CARD_SIZE, type SceneCard } from '@/components/canvas/engine/scene'
import {
  type CanvasColor,
  type CanvasRect,
  type CanvasShape,
  type EdgeChanges,
  formatEdge,
} from '@/lib/canvas-props'

/** The grid a dragged card lands on, in world pixels. */
export const SNAP = 10
/** How far an arrow key moves the selection, in world pixels. */
export const NUDGE = 10
/** The same with Shift held. */
export const NUDGE_FAR = 50
/** How far a mouse press may travel, in screen pixels, and still be a click. */
export const DRAG_THRESHOLD = 4
/** How long after a finger's tap on a card a second one still opens its editor, in milliseconds. */
export const DOUBLE_TAP = 300

/** How near the viewport's edge a drag pans, in screen pixels. */
const EDGE = 40
/** The fastest it pans, at the edge itself, in screen pixels per millisecond. */
const EDGE_SPEED = 0.9
/** How long it takes to get up to speed: a drag that only starts near the edge moves nothing. */
export const EDGE_RAMP_MS = 400

/** How fast, and which way, the view moves on under a drag held at `p` near `viewport`'s edge. */
export function edgeSpeed(
  viewport: HTMLElement,
  { clientX, clientY }: { clientX: number; clientY: number },
): Point {
  const box = viewport.getBoundingClientRect()
  const along = (at: number, size: number): number => {
    const past = at < size / 2 ? at - EDGE : at - (size - EDGE)
    const outward = at < size / 2 ? Math.min(0, past) : Math.max(0, past)
    return EDGE_SPEED * Math.max(-1, Math.min(1, outward / EDGE))
  }
  return {
    x: along(clientX - box.left, viewport.clientWidth),
    y: along(clientY - box.top, viewport.clientHeight),
  }
}

/** The smallest card a resize leaves, in world pixels: a short word on one line. */
export const MIN_CARD = { w: 80, h: 40 } as const

export const snap = (v: number): number => Math.round(v / SNAP) * SNAP

/** A resize handle, named for the edges it moves as compass points. */
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/**
 * One axis of a resize: the span `[a, b]` with its `moving` end dragged by `d` onto the grid,
 * kept at least `min` long by holding the other end.
 */
function span(
  a: number,
  b: number,
  moving: 'start' | 'end' | null,
  d: number,
  min: number,
): [number, number] {
  if (moving === 'start') return [Math.min(snap(a + d), b - min), b]
  if (moving === 'end') return [a, Math.max(snap(b + d), a + min)]
  return [a, Math.max(b, a + min)]
}

/**
 * Card `origin` after the pointer dragged its `handle` by (`dx`, `dy`): the edges the handle names
 * land on the grid, and the opposite ones hold. It stays at least `MIN_CARD`; a handle that moves
 * the top or bottom edge also keeps it at least `textHeight` tall, the height its shape needs to
 * hold its text.
 */
export function resized(
  origin: SceneCard,
  handle: Handle,
  dx: number,
  dy: number,
  textHeight: number,
): SceneCard {
  const vertical = handle.includes('n') ? 'start' : handle.includes('s') ? 'end' : null
  // A width-only resize keeps the user's height: a card is drawn as tall as its text anyway, and
  // storing that height would keep the card tall once widened back.
  const minH = vertical === null ? MIN_CARD.h : Math.max(MIN_CARD.h, textHeight)
  const [x0, x1] = span(
    origin.x,
    origin.x + origin.w,
    handle.includes('w') ? 'start' : handle.includes('e') ? 'end' : null,
    dx,
    MIN_CARD.w,
  )
  // Dragged from the edge as drawn, which is lower than the rect's where the text outgrew it.
  const [y0, y1] = span(origin.y, origin.y + Math.max(origin.h, minH), vertical, dy, minH)
  return { ...origin, x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** `cards`, each moved by (`dx`, `dy`). */
export function shifted(cards: Iterable<SceneCard>, dx: number, dy: number): SceneCard[] {
  return Array.from(cards, (card) => ({ ...card, x: card.x + dx, y: card.y + dy }))
}

/**
 * The cards of `origin` after the pointer dragged the grabbed one by (`dx`, `dy`): it lands on
 * the grid, and the others keep their offsets from it.
 */
export function dragged(
  origin: ReadonlyMap<string, SceneCard>,
  grabbedId: string,
  dx: number,
  dy: number,
): SceneCard[] {
  const grabbed = origin.get(grabbedId)
  if (!grabbed) return []
  return shifted(
    origin.values(),
    snap(grabbed.x + dx) - grabbed.x,
    snap(grabbed.y + dy) - grabbed.y,
  )
}

/** The rect with `a` and `b` at opposite corners. */
export function rectBetween(a: { x: number; y: number }, b: { x: number; y: number }): CanvasRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  }
}

/** `selection` with `id` added if it was out, removed if it was in. */
export function toggled(selection: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selection)
  if (!next.delete(id)) next.add(id)
  return next
}

/**
 * Card `source` with a default connector to card `target`, or null where the drop adds none: no
 * target, the source itself, or a target it already runs to, since one runs each way at most.
 */
export function connected(source: SceneCard, target: string | null): SceneCard | null {
  if (target === null || target === source.id || source.edges?.has(target) === true) return null
  return { ...source, edges: new Map(source.edges).set(target, formatEdge({})) }
}

/** A look the toolbar gives cards: a member null goes back to its default, one absent stays. */
export interface CardStyle {
  shape?: CanvasShape | null
  color?: CanvasColor | null
}

/** Card `card` in `style`. */
export function restyled(card: SceneCard, { shape, color }: CardStyle): SceneCard {
  const next = { ...card }
  if (shape === null) delete next.shape
  else if (shape !== undefined) next.shape = shape
  if (color === null) delete next.color
  else if (color !== undefined) next.color = color
  return next
}

/** Card `source` with its connector to card `target` restyled by `changes` (`formatEdge`). */
export function edgeRestyled(source: SceneCard, target: string, changes: EdgeChanges): SceneCard {
  const prior = source.edges?.get(target)
  if (prior === undefined) return source
  return { ...source, edges: new Map(source.edges).set(target, formatEdge(changes, prior)) }
}

/** Card `source` without its connector to card `target`. */
export function disconnected(source: SceneCard, target: string): SceneCard {
  if (source.edges?.has(target) !== true) return source
  const edges = new Map(source.edges)
  edges.delete(target)
  const next: SceneCard = { ...source, edges }
  if (edges.size === 0) delete next.edges
  return next
}

/** How far a card made beside another stands from it, and from each next spot tried. */
export const CARD_GAP = 80
/** The steps along a side's row a spot search tries, as multiples of a card and a gap. */
const ACROSS = [0, 1, -1, 2, -2, 3, -3] as const
/** How many rows out from the first a spot search tries. */
const ROWS = 4

type Size = Pick<CanvasRect, 'w' | 'h'>

/** A card of `size` centred on `p`, on the grid. */
export function centredOn(p: Point, size: Size = CARD_SIZE): CanvasRect {
  return { x: snap(p.x - size.w / 2), y: snap(p.y - size.h / 2), w: size.w, h: size.h }
}

/**
 * Where a card of `size` beside box `source` on its `side` goes first: a gap past that side,
 * centred on `source` along it, so the connector between them runs straight.
 */
export function besideSpot(source: CanvasRect, side: Side, size: Size = CARD_SIZE): CanvasRect {
  const out = NORMALS[side]
  return centredOn(
    {
      x: source.x + source.w / 2 + out.x * (source.w / 2 + CARD_GAP + size.w / 2),
      y: source.y + source.h / 2 + out.y * (source.h / 2 + CARD_GAP + size.h / 2),
    },
    size,
  )
}

/**
 * The spots a search from `first` tries, in order: along the row `first` sits in, across `side`'s
 * normal, nearest first and alternating, then the row one step further out, a card and a gap
 * apart each way.
 */
export function* spotsFrom(first: CanvasRect, side: Side): Generator<CanvasRect> {
  const out = NORMALS[side]
  const [stepX, stepY] = [first.w + CARD_GAP, first.h + CARD_GAP]
  for (let row = 0; row < ROWS; row++) {
    for (const across of ACROSS) {
      yield {
        ...first,
        x: first.x + (out.x * row + Math.abs(out.y) * across) * stepX,
        y: first.y + (out.y * row + Math.abs(out.x) * across) * stepY,
      }
    }
  }
}

/** The first of the spots from `first` (`spotsFrom`) that is not `taken`, or `first` if all are. */
export function freeSpot(
  first: CanvasRect,
  side: Side,
  taken: (spot: CanvasRect) => boolean,
): CanvasRect {
  for (const spot of spotsFrom(first, side)) if (!taken(spot)) return spot
  return first
}
