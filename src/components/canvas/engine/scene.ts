/**
 * sceneFrom — what a canvas page draws: a card for each direct child of the page, in
 * sibling order (which is paint order), at its stored `canvas_rect`, in its `canvas_shape` and
 * `canvas_color`. A card without a valid rect waits in a grid right of the placed ones until the
 * user moves it; nothing is written for it. A grid row is as tall as its tallest card is guessed
 * to be (`guessedHeight`): the places are given out before a card is drawn.
 *
 * A card carries its connectors as stored, whatever their targets; only those between two cards
 * of the scene are drawn (`drawnEdges`). A target that was deleted, nested or has not synced yet
 * draws nothing and is never rewritten, so its connector is back the moment the card is.
 */

import type { BlockRow, PropertyRow } from '@/lib/bindings'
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
  /** Each card's place and the height kept for it, in the order they were given out. */
  slots: ReadonlyMap<string, Slot>
}

type Slot = Pick<CanvasRect, 'x' | 'y' | 'h'>

export interface Scene {
  cards: SceneCard[]
  grid: UnplacedGrid
}

/** A card's size until the user sets one: an unplaced card's, and a new card's. */
export const CARD_SIZE = { w: 240, h: 120 } as const
const GAP = 40
const MIN_COLS = 4

/** The letters a line of a default card holds at the largest text size, and a line's height. */
const TEXT_LINE = { letters: 20, height: 24 }
/** The same of a line that starts with one, two or three `#`: larger type. */
const HEADING_LINES = [
  { letters: 12, height: 32 },
  { letters: 14, height: 28 },
  { letters: 17, height: 28 },
]
/** The letters a task's checkbox takes from each line. */
const CHECKBOX_LETTERS = 3
/** A row of a task's marks, or of *+N nested*. */
const CHIP_ROW = 28
/** A line drawn as a picture, a diagram, a query's results or an embedded block. */
const TALL_LINE = /!\[|^```mermaid|^\{\{(?:query|embed) /
const TALL_LINE_HEIGHT = 300

/** The rows `line` wraps to at `letters` a row: a word that does not fit goes whole to the next. */
function wrappedRows(line: string, letters: number): number {
  let rows = 1
  let used = 0
  for (const { length } of line.split(' ')) {
    if (used > 0 && used + length > letters) {
      rows++
      used = 0
    }
    // A word longer than a row breaks.
    const broken = Math.max(0, Math.ceil(length / letters) - 1)
    rows += broken
    used += length - broken * letters + 1
  }
  return rows
}

type SceneBlock = Pick<
  BlockRow,
  'id' | 'parent_id' | 'content' | 'todo_state' | 'priority' | 'due_date' | 'scheduled_date'
>

/** How tall `block`'s default card, over `nested` blocks, will be drawn, about, and rather too much. */
export function guessedHeight(block: Omit<SceneBlock, 'id' | 'parent_id'>, nested: number): number {
  const beside = block.todo_state ? CHECKBOX_LETTERS : 0
  // The room above and below the text.
  let height = 24
  let code = false
  for (const line of (block.content ?? '').split('\n')) {
    if (line.startsWith('```')) code = !code
    const marks = /^#{1,3} /.exec(line)?.[0].length ?? 0
    const type = HEADING_LINES[marks - 2] ?? TEXT_LINE
    // A line of code scrolls instead of wrapping.
    const rows = code ? 1 : wrappedRows(line.slice(marks), type.letters - beside)
    height += TALL_LINE.test(line) ? TALL_LINE_HEIGHT : rows * type.height
  }
  // Each date fills a row, a priority beside the first.
  const dates = Number(Boolean(block.due_date)) + Number(Boolean(block.scheduled_date))
  const chipRows = Math.max(dates, block.priority ? 1 : 0) + (nested > 0 ? 1 : 0)
  return Math.max(CARD_SIZE.h, height + chipRows * CHIP_ROW)
}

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

/** The place after the last of `slots`: a new row starts below the tallest card of the one before. */
function nextSlot(base: UnplacedGrid, slots: ReadonlyMap<string, Slot>, h: number): Slot {
  const col = slots.size % base.cols
  const lastRow = [...slots.values()].slice(-(col || base.cols))
  const y =
    col > 0
      ? (lastRow[0]?.y ?? base.y)
      : Math.max(base.y, ...lastRow.map((slot) => slot.y + slot.h + GAP))
  return { x: base.x + col * (CARD_SIZE.w + GAP), y, h }
}

/** How many blocks lie under each of the page's direct children, at any depth; `blocks` in order. */
export function nestedCounts(
  pageId: string,
  blocks: ReadonlyArray<{ id: string; parent_id: string | null }>,
): Map<string, number> {
  const counts = new Map<string, number>()
  let card = ''
  for (const { id, parent_id } of blocks) {
    if (parent_id === pageId) card = id
    counts.set(card, parent_id === pageId ? 0 : (counts.get(card) ?? 0) + 1)
  }
  return counts
}

export function sceneFrom(
  pageId: string,
  blocks: readonly SceneBlock[],
  propsById: Readonly<Record<string, readonly PropertyRow[] | undefined>>,
  prior: UnplacedGrid | null = null,
): Scene {
  const top = blocks.filter((b) => b.parent_id === pageId)
  const rects = new Map<string, CanvasRect | null>(top.map((b) => [b.id, rectOf(propsById[b.id])]))
  const placed = [...rects.values()].filter((r) => r !== null)
  const base = prior ?? newGrid(placed, top.length - placed.length)
  const slots = new Map(base.slots)
  const nested = nestedCounts(pageId, blocks)
  const place = (block: SceneBlock): CanvasRect => {
    const { id } = block
    const slot = slots.get(id) ?? nextSlot(base, slots, guessedHeight(block, nested.get(id) ?? 0))
    slots.set(id, slot)
    return { x: slot.x, y: slot.y, ...CARD_SIZE }
  }
  const cards = top.map((block): SceneCard => {
    const { id } = block
    const { x, y, w, h } = rects.get(id) ?? place(block)
    const card: SceneCard = { id, x, y, w, h }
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
