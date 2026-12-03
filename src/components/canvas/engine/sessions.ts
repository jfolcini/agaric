/**
 * sessions — what a canvas gesture makes of the cards it began with (#7214), as pure functions:
 * a drag and a nudge move them, a marquee picks them, a modified click toggles one.
 */

import type { SceneCard } from '@/components/canvas/engine/scene'
import type { CanvasRect } from '@/lib/canvas-props'

/** The grid a dragged card lands on, in world pixels. */
export const SNAP = 10
/** How far an arrow key moves the selection, in world pixels. */
export const NUDGE = 10
/** The same with Shift held. */
export const NUDGE_FAR = 50
/** How far a press may travel, in screen pixels, and still be a click. */
export const DRAG_THRESHOLD = 4

export const snap = (v: number): number => Math.round(v / SNAP) * SNAP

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
