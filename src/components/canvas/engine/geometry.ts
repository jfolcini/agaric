/**
 * geometry — a card's shape and where a canvas connector runs (#7214), as pure functions.
 *
 * A card's text sits in the box inscribed in its shape, as wide and as tall as the share
 * `INSCRIBED` gives it of the card's, so a card grows taller than its text to hold it.
 *
 * Each end of a connector floats: it leaves
 * or enters its card at the midpoint of the side facing the other card, which every card shape
 * touches, so no outline is intersected. The line is a cubic Bézier along the two sides' normals.
 * An arrowhead is a filled path of its own, not an SVG `<marker>`: WebKit lacks `context-stroke`,
 * so a marker would need one definition per colour. A press finds a connector by its distance to
 * the curve and the arrowheads (`connectorDistance`), so the drawn paths take no pointer events.
 */

import type { CanvasEdge, CanvasRect, CanvasShape } from '@/lib/canvas-props'

/**
 * The share of a card's width and of its height its shape's inscribed box takes: the rectangle's
 * whole box, which its padding insets, and the largest box inside an ellipse and a diamond.
 */
export const INSCRIBED: Readonly<Record<CanvasShape | 'rectangle', number>> = {
  rectangle: 1,
  ellipse: Math.SQRT1_2,
  diamond: 0.5,
}

/**
 * The height a card of `shape`, a rectangle if none, needs to hold `textHeight` of text, up to a
 * whole pixel: a resize stores it, and a stored rect holds whole numbers (`parseRect`).
 */
export function fitHeight(shape: CanvasShape | undefined, textHeight: number): number {
  return Math.ceil(textHeight / INSCRIBED[shape ?? 'rectangle'])
}

export type Side = 'top' | 'right' | 'bottom' | 'left'

export const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left']

export interface Point {
  x: number
  y: number
}

/** Each side's outward unit normal. */
export const NORMALS: Readonly<Record<Side, Point>> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
}

/** An arrowhead's length along the line and its half-width, in world pixels. */
export const ARROW_LENGTH = 12
const ARROW_HALF_WIDTH = 6
/** How far a control point stands off its end at least, in world pixels. */
const MIN_PULL = 30

export function sidePoint(r: CanvasRect, side: Side): Point {
  switch (side) {
    case 'top': {
      return { x: r.x + r.w / 2, y: r.y }
    }
    case 'right': {
      return { x: r.x + r.w, y: r.y + r.h / 2 }
    }
    case 'bottom': {
      return { x: r.x + r.w / 2, y: r.y + r.h }
    }
    case 'left': {
      return { x: r.x, y: r.y + r.h / 2 }
    }
  }
}

/** The side of `a` facing `b`, and of `b` facing `a`: across the axis with the wider gap. */
export function facingSides(a: CanvasRect, b: CanvasRect): [Side, Side] {
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
  if (gapX >= gapY) return b.x + b.w / 2 >= a.x + a.w / 2 ? ['right', 'left'] : ['left', 'right']
  return b.y + b.h / 2 >= a.y + a.h / 2 ? ['bottom', 'top'] : ['top', 'bottom']
}

const along = (p: Point, n: Point, d: number): Point => ({ x: p.x + n.x * d, y: p.y + n.y * d })
const fmt = ({ x, y }: Point): string => `${x},${y}`
/** The direction into a card through its `side`. */
const inward = (side: Side): Point => ({ x: -NORMALS[side].x, y: -NORMALS[side].y })

/** A cubic Bézier from `from` to `to`, pulled toward `c1` and then `c2`. */
export interface Cubic {
  from: Point
  c1: Point
  c2: Point
  to: Point
}

/**
 * The curve from `from`, leaving along `fromSide`'s normal, to `to`, entering against `toSide`'s;
 * with no `toSide` it simply heads for `to`.
 */
function cubic(from: Point, fromSide: Side, to: Point, toSide: Side | null): Cubic {
  const pull = Math.max(MIN_PULL, Math.hypot(to.x - from.x, to.y - from.y) * 0.35)
  const c1 = along(from, NORMALS[fromSide], pull)
  const c2 = toSide === null ? to : along(to, NORMALS[toSide], pull)
  return { from, c1, c2, to }
}

const pathOf = (c: Cubic): string => `M${fmt(c.from)} C${fmt(c.c1)} ${fmt(c.c2)} ${fmt(c.to)}`

/** `cubic`'s curve as an SVG path. */
export function curve(from: Point, fromSide: Side, to: Point, toSide: Side | null): string {
  return pathOf(cubic(from, fromSide, to, toSide))
}

/** The point at `t`, from 0 at its start to 1 at its end, of curve `c`. */
function cubicAt({ from, c1, c2, to }: Cubic, t: number): Point {
  const u = 1 - t
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return {
    x: a * from.x + b * c1.x + c * c2.x + d * to.x,
    y: a * from.y + b * c1.y + c * c2.y + d * to.y,
  }
}

/** How far `p` lies from the segment from `a` to `b`. */
function segmentDistance(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** The longest chord the curve is measured along, in world pixels: it strays well under one. */
const CHORD = 8

/** How far `p` lies from curve `c`, measured to the chords that follow it. */
export function distanceToCubic(c: Cubic, p: Point): number {
  // The control polygon is at least as long as the curve.
  const hull =
    Math.hypot(c.c1.x - c.from.x, c.c1.y - c.from.y) +
    Math.hypot(c.c2.x - c.c1.x, c.c2.y - c.c1.y) +
    Math.hypot(c.to.x - c.c2.x, c.to.y - c.c2.y)
  const steps = Math.max(1, Math.ceil(hull / CHORD))
  let best = Number.POSITIVE_INFINITY
  let prev = c.from
  for (let i = 1; i <= steps; i++) {
    const next = cubicAt(c, i / steps)
    best = Math.min(best, segmentDistance(p, prev, next))
    prev = next
  }
  return best
}

/** A filled arrowhead with its tip at `tip`, pointing along the unit vector `dir`. */
export function arrowhead(tip: Point, dir: Point): string {
  const base = along(tip, dir, -ARROW_LENGTH)
  const side = { x: -dir.y, y: dir.x }
  return `M${fmt(tip)} L${fmt(along(base, side, ARROW_HALF_WIDTH))} L${fmt(along(base, side, -ARROW_HALF_WIDTH))} Z`
}

export interface ConnectorPaths {
  /** The stroked curve. */
  line: string
  /** The filled arrowheads, or empty with none. */
  heads: string
}

/** A connector as drawn: its curve, and the tip and direction of each arrowhead. */
interface Connector {
  curve: Cubic
  tips: Array<{ tip: Point; dir: Point }>
}

/** A connector from box `a` to box `b`, with arrowheads where `ends` puts them. */
function connector(a: CanvasRect, b: CanvasRect, ends: CanvasEdge['ends']): Connector {
  const [sa, sb] = facingSides(a, b)
  const [pa, pb] = [sidePoint(a, sa), sidePoint(b, sb)]
  const [atStart, atEnd] = [ends === 'both', ends !== 'none']
  // The line stops at an arrowhead's base: under its tip a line's width would show.
  const from = atStart ? along(pa, NORMALS[sa], ARROW_LENGTH) : pa
  const to = atEnd ? along(pb, NORMALS[sb], ARROW_LENGTH) : pb
  const tips = [
    ...(atStart ? [{ tip: pa, dir: inward(sa) }] : []),
    ...(atEnd ? [{ tip: pb, dir: inward(sb) }] : []),
  ]
  return { curve: cubic(from, sa, to, sb), tips }
}

/** The paths that draw a connector from box `a` to box `b`. */
export function connectorPaths(
  a: CanvasRect,
  b: CanvasRect,
  ends: CanvasEdge['ends'],
): ConnectorPaths {
  const { curve: c, tips } = connector(a, b, ends)
  return {
    line: pathOf(c),
    heads: tips.map(({ tip, dir }) => arrowhead(tip, dir)).join(' '),
  }
}

/** How far a mouse press may land from a connector, in screen pixels, and still be on it. */
export const CONNECTOR_REACH = 6

/** How far `p` lies from the connector from box `a` to box `b` as drawn, its arrowheads included. */
export function connectorDistance(
  a: CanvasRect,
  b: CanvasRect,
  ends: CanvasEdge['ends'],
  p: Point,
): number {
  const { curve: c, tips } = connector(a, b, ends)
  const heads = tips.map(({ tip, dir }) => segmentDistance(p, along(tip, dir, -ARROW_LENGTH), tip))
  return Math.min(distanceToCubic(c, p), ...heads)
}

/**
 * The middle of the connector from box `a` to box `b`, and the direction it runs there, not of
 * unit length. Measured between the sides it joins, so its arrowheads do not move it.
 */
export function connectorMidpoint(a: CanvasRect, b: CanvasRect): { at: Point; along: Point } {
  const [sa, sb] = facingSides(a, b)
  const c = cubic(sidePoint(a, sa), sa, sidePoint(b, sb), sb)
  return {
    at: cubicAt(c, 0.5),
    along: { x: c.to.x + c.c2.x - c.c1.x - c.from.x, y: c.to.y + c.c2.y - c.c1.y - c.from.y },
  }
}
