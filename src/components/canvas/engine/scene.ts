/**
 * sceneFrom — what a canvas page draws (#7214): a card for each direct child of the page, in
 * sibling order (which is paint order), at its stored `canvas_rect`, in its `canvas_shape` and
 * `canvas_color`. A card without a valid rect waits in a grid right of the placed ones until the
 * user moves it; nothing is written for it.
 *
 * A card carries its connectors as stored, whatever their targets; only those between two cards
 * of the scene are drawn (`drawnEdges`). A target that was deleted, nested or has not synced yet
 * draws nothing and is never rewritten, so its connector is back the moment the card is.
 */

import type { PropertyRow } from '@/lib/bindings'
import {
  CANVAS_COLOR_KEY,
  CANVAS_RECT_KEY,
  CANVAS_SHAPE_KEY,
  type CanvasColor,
  type CanvasEdge,
  type CanvasRect,
  type CanvasShape,
  edgeTarget,
  parseColor,
  parseEdge,
  parseRect,
  parseShape,
} from '@/lib/canvas-props'

export interface SceneCard extends CanvasRect {
  id: string
  /** Absent for a rectangle. */
  shape?: CanvasShape
  /** Absent for no colour. */
  color?: CanvasColor
  /** Its connectors' stored values by target id; absent with none. */
  edges?: ReadonlyMap<string, string>
}

/** A connector to draw: both its ends are cards of the scene. */
export interface SceneEdge {
  source: string
  target: string
  edge: CanvasEdge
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

/** A card's size until the user sets one: an unplaced card's, and a new card's. */
export const CARD_SIZE = { w: 240, h: 120 } as const
const GAP = 40
const MIN_COLS = 4

const valueOf = (props: readonly PropertyRow[] | undefined, key: string): string | null =>
  props?.find((p) => p.key === key)?.value_text ?? null

function rectOf(props: readonly PropertyRow[] | undefined): CanvasRect | null {
  return parseRect(valueOf(props, CANVAS_RECT_KEY))
}

/** The connectors among `props` whose value reads, or null with none. */
function edgesOf(props: readonly PropertyRow[] | undefined): Map<string, string> | null {
  const edges = new Map<string, string>()
  for (const { key, value_text } of props ?? []) {
    const target = edgeTarget(key)
    if (target !== null && value_text !== null && parseEdge(value_text) !== null) {
      edges.set(target, value_text)
    }
  }
  return edges.size > 0 ? edges : null
}

/** Whether two cards are drawn in the same shape and colour. */
export const sameStyle = (a: SceneCard, b: SceneCard): boolean =>
  a.shape === b.shape && a.color === b.color

export function sameEdges(
  a: ReadonlyMap<string, string> | undefined,
  b: ReadonlyMap<string, string> | undefined,
): boolean {
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false
  for (const [target, value] of a ?? []) if (b?.get(target) !== value) return false
  return true
}

/** The connectors to draw among `cards`, in their sources' paint order `order`. */
export function drawnEdges(
  cards: ReadonlyMap<string, SceneCard>,
  order: readonly string[],
): SceneEdge[] {
  const out: SceneEdge[] = []
  for (const source of order) {
    for (const [target, value] of cards.get(source)?.edges ?? []) {
      if (target === source || !cards.has(target)) continue
      out.push({ source, target, edge: parseEdge(value) ?? {} })
    }
  }
  return out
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

/** Card `id` at `rect`, or in its slot of the grid, given the next one free if it has none. */
function placedOrSlotted(
  id: string,
  rect: CanvasRect | null,
  base: UnplacedGrid,
  slots: Map<string, number>,
): SceneCard {
  if (rect) return { id, x: rect.x, y: rect.y, w: rect.w, h: rect.h }
  const slot = slots.get(id) ?? slots.size
  slots.set(id, slot)
  return {
    id,
    x: base.x + (slot % base.cols) * (CARD_SIZE.w + GAP),
    y: base.y + Math.floor(slot / base.cols) * (CARD_SIZE.h + GAP),
    w: CARD_SIZE.w,
    h: CARD_SIZE.h,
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
    const card = placedOrSlotted(id, rects.get(id) ?? null, base, slots)
    const shape = parseShape(valueOf(propsById[id], CANVAS_SHAPE_KEY))
    const color = parseColor(valueOf(propsById[id], CANVAS_COLOR_KEY))
    const edges = edgesOf(propsById[id])
    if (shape) card.shape = shape
    if (color) card.color = color
    if (edges) card.edges = edges
    return card
  })
  return { cards, grid: { ...base, slots } }
}
