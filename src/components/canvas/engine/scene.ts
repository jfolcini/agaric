/**
 * sceneFrom — what a canvas page draws (#7214): a card for each direct child of the page, in
 * sibling order (which is paint order), at its stored `canvas_rect`. A card without a valid rect
 * waits in a grid right of the placed ones until the user moves it; nothing is written for it.
 */

import type { PropertyRow } from '@/lib/bindings'
import { CANVAS_RECT_KEY, type CanvasRect, parseRect } from '@/lib/canvas-props'

export interface SceneCard extends CanvasRect {
  id: string
}

/**
 * Where the unplaced cards wait. Worked out the first time a view builds its scene and handed
 * back on every later build, so a card that arrives takes the next slot and none already drawn
 * moves; a slot is never given to another card.
 */
export interface UnplacedGrid {
  x: number
  y: number
  cols: number
  slots: ReadonlyMap<string, number>
}

export interface Scene {
  cards: SceneCard[]
  grid: UnplacedGrid
}

const UNPLACED_W = 240
const UNPLACED_H = 120
const GAP = 40
const MIN_COLS = 4

function rectOf(props: readonly PropertyRow[] | undefined): CanvasRect | null {
  return parseRect(props?.find((p) => p.key === CANVAS_RECT_KEY)?.value_text)
}

/** A grid right of `placed`, level with their top, about as wide as it is tall. */
function newGrid(placed: readonly CanvasRect[], unplacedCount: number): UnplacedGrid {
  const cols = Math.max(MIN_COLS, Math.ceil(Math.sqrt(unplacedCount)))
  if (placed.length === 0) return { x: 0, y: 0, cols, slots: new Map() }
  return {
    x: Math.max(...placed.map((r) => r.x + r.w)) + GAP,
    y: Math.min(...placed.map((r) => r.y)),
    cols,
    slots: new Map(),
  }
}

export function sceneFrom(
  pageId: string,
  blocks: ReadonlyArray<{ id: string; parent_id: string | null }>,
  propsById: Readonly<Record<string, readonly PropertyRow[] | undefined>>,
  prior: UnplacedGrid | null = null,
): Scene {
  const top = blocks.filter((b) => b.parent_id === pageId)
  const rects = new Map<string, CanvasRect | null>(top.map((b) => [b.id, rectOf(propsById[b.id])]))
  const placed = [...rects.values()].filter((r) => r !== null)
  const base = prior ?? newGrid(placed, top.length - placed.length)
  const slots = new Map(base.slots)
  const cards = top.map(({ id }): SceneCard => {
    const rect = rects.get(id)
    if (rect) return { id, x: rect.x, y: rect.y, w: rect.w, h: rect.h }
    const slot = slots.get(id) ?? slots.size
    slots.set(id, slot)
    return {
      id,
      x: base.x + (slot % base.cols) * (UNPLACED_W + GAP),
      y: base.y + Math.floor(slot / base.cols) * (UNPLACED_H + GAP),
      w: UNPLACED_W,
      h: UNPLACED_H,
    }
  })
  return { cards, grid: { ...base, slots } }
}
