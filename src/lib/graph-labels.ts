/**
 * Which node labels the graph shows, and on which side of its node each stands. The
 * pinned labels show first, each on a side clear of the others, and of the dots, where one is;
 * then the rest, hubs first, each while its node is big enough on screen and its label clears
 * every label already placed. A side the view would cut a label on is passed over, unless
 * the node itself is out of view.
 *
 * Works in screen pixels, where every label is `LABEL_FONT_PX` tall at any
 * zoom. A label's width is estimated from its length rather than measured, so
 * the pass reads no layout, and a hidden label, which has no box to measure,
 * gets the same estimate as a shown one.
 */

import { type ForceNode, nodeRadius } from '@/lib/graph-forces'

/** On-screen label size and halo width, the same at every zoom. */
export const LABEL_FONT_PX = 12
export const LABEL_HALO_PX = 3
/** Graph units between a node's disc and its label. */
export const LABEL_GAP = 4
/** Width per character, in em: above the bundled Inter's mixed-case average, so the estimate errs wide. */
const LABEL_EM_PER_CHAR = 0.62
/** Height of a label's box, in em: its line box, ascenders to descenders. */
const LABEL_HEIGHT_EM = 1.25
/** An unpinned node is labelled only once its disc is at least this many pixels in radius on screen. */
export const LABEL_MIN_SCREEN_RADIUS = 6

export interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

/** The sides of a node its label may stand on, the first to try first. */
const SIDES = ['right', 'left', 'below', 'above'] as const
export type LabelSide = (typeof SIDES)[number]

/** Where a label sits on screen, relative to the origin: on `side` of its node, centred on it. */
export function labelBox(
  d: ForceNode,
  scale: number,
  text: string,
  side: LabelSide = 'right',
): Box {
  const x = (d.x ?? 0) * scale
  const y = (d.y ?? 0) * scale
  const away = (nodeRadius(d.degree ?? 0) + LABEL_GAP) * scale
  const width = text.length * LABEL_EM_PER_CHAR * LABEL_FONT_PX
  const height = LABEL_HEIGHT_EM * LABEL_FONT_PX
  const left = {
    right: x + away,
    left: x - away - width,
    below: x - width / 2,
    above: x - width / 2,
  }
  const top = {
    right: y - height / 2,
    left: y - height / 2,
    below: y + away,
    above: y - away - height,
  }
  return { left: left[side], right: left[side] + width, top: top[side], bottom: top[side] + height }
}

/** Where a node's disc sits on screen, as `labelBox`. */
function dotBox(d: ForceNode, scale: number): Box {
  const x = (d.x ?? 0) * scale
  const y = (d.y ?? 0) * scale
  const r = nodeRadius(d.degree ?? 0) * scale
  return { left: x - r, right: x + r, top: y - r, bottom: y + r }
}

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

function within(a: Box, view: Box): boolean {
  return (
    a.left >= view.left && a.right <= view.right && a.top >= view.top && a.bottom <= view.bottom
  )
}

/**
 * The nodes whose label shows at zoom `scale`, by id, with the side it stands on: every
 * pinned node in `pinned`'s order, then, by degree, each node whose disc is at least
 * `LABEL_MIN_SCREEN_RADIUS` on screen and whose label overlaps none already shown. `view` is
 * what of the graph is on screen, in the coordinates of `labelBox`.
 */
export function visibleLabels<N extends ForceNode>(
  nodes: readonly N[],
  scale: number,
  pinned: ReadonlySet<string>,
  textOf: (d: N) => string,
  view: Box,
): Map<string, LabelSide> {
  const shown = new Map<string, LabelSide>()
  const placed: Box[] = []
  const show = (d: N, side: LabelSide): void => {
    shown.set(d.id, side)
    placed.push(labelBox(d, scale, textOf(d), side))
  }
  const uncut = (d: N): LabelSide[] => {
    const [x, y] = [(d.x ?? 0) * scale, (d.y ?? 0) * scale]
    if (!within({ left: x, right: x, top: y, bottom: y }, view)) return []
    return SIDES.filter((side) => within(labelBox(d, scale, textOf(d), side), view))
  }
  const isFree = (d: N, side: LabelSide): boolean => {
    const box = labelBox(d, scale, textOf(d), side)
    return !placed.some((other) => overlaps(box, other))
  }

  const byId = new Map(nodes.map((d) => [d.id, d]))
  const dots = pinned.size === 0 ? [] : nodes.map((d) => dotBox(d, scale))
  // Its own dot is a gap away from it.
  const clearsDots = (d: N, side: LabelSide): boolean => {
    const box = labelBox(d, scale, textOf(d), side)
    return !dots.some((dot) => overlaps(box, dot))
  }
  for (const id of pinned) {
    const d = byId.get(id)
    if (d === undefined) continue
    const sides = uncut(d)
    const free = sides.filter((side) => isFree(d, side))
    show(d, free.find((side) => clearsDots(d, side)) ?? free[0] ?? sides[0] ?? 'right')
  }
  const candidates = nodes
    .filter(
      (d) => !pinned.has(d.id) && nodeRadius(d.degree ?? 0) * scale >= LABEL_MIN_SCREEN_RADIUS,
    )
    .toSorted((a, b) => (b.degree ?? 0) - (a.degree ?? 0))
  for (const d of candidates) {
    const side = uncut(d)[0] ?? 'right'
    if (isFree(d, side)) show(d, side)
  }
  return shown
}
