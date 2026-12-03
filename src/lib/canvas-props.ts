/**
 * The canvas properties a view reads (#7214): the page's marker, a card's place, shape, colour and
 * connectors. A reader never throws: inbound sync skips validation, so a value that does not
 * parse reads as absent, which for a shape is a rectangle and for a colour none. A writer deletes
 * a key to go back to its default. The keys are internal (`block-utils.ts`).
 */

import { ULID_RE } from '@/editor/markdown-common'
import type { PropertyRow } from '@/lib/bindings'
import { CANVAS_EDGE_KEY_PREFIX } from '@/lib/block-utils'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

export const CANVAS_MARKER_KEY = 'canvas'
export const CANVAS_RECT_KEY = 'canvas_rect'
export const CANVAS_SHAPE_KEY = 'canvas_shape'
export const CANVAS_COLOR_KEY = 'canvas_color'

/** A card's place in world pixels; `h` is the user's minimum height. */
export interface CanvasRect {
  x: number
  y: number
  w: number
  h: number
}

/** Whether a page's own properties mark it a canvas. */
export function isCanvasPage(props: readonly PropertyRow[] | undefined): boolean {
  return props?.some((p) => p.key === CANVAS_MARKER_KEY && p.value_text === 'true') ?? false
}

/** A `canvas_rect` value's rect, or null when it is absent or not four integers with a size. */
export function parseRect(value: string | null | undefined): CanvasRect | null {
  if (value == null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length !== 4 || !parsed.every(Number.isInteger)) return null
  const [x, y, w, h] = parsed as [number, number, number, number]
  return w >= 1 && h >= 1 ? { x, y, w, h } : null
}

/** The `canvas_rect` value for a rect: compact JSON `[x,y,w,h]`. */
export function formatRect({ x, y, w, h }: CanvasRect): string {
  return `[${x},${y},${w},${h}]`
}

/** The key on a card that holds its connector to card `targetId`: one key per connector. */
export function edgeKey(targetId: string): string {
  return `${CANVAS_EDGE_KEY_PREFIX}${targetId}`
}

/** The target of a connector key, or null for a key that is not one. */
export function edgeTarget(key: string): string | null {
  if (!key.startsWith(CANVAS_EDGE_KEY_PREFIX)) return null
  const target = key.slice(CANVAS_EDGE_KEY_PREFIX.length)
  return ULID_RE.test(target) ? target : null
}

/** A card's shape other than the default rectangle. */
export type CanvasShape = 'ellipse' | 'diamond'

/** A `canvas_shape` value's shape, or null, a rectangle, for one absent or unknown. */
export function parseShape(value: string | null | undefined): CanvasShape | null {
  return value === 'ellipse' || value === 'diamond' ? value : null
}

/** An accent token, as `--accent-<name>` names it. */
export type CanvasColor = (typeof TAG_COLOR_PRESETS)[number]['name']

const isColor = (v: unknown): v is CanvasColor => TAG_COLOR_PRESETS.some((p) => p.name === v)

/** A `canvas_color` value's accent, or null, no colour, for one absent or unknown. */
export function parseColor(value: string | null | undefined): CanvasColor | null {
  return isColor(value) ? value : null
}

/** A connector's look. Each member is absent at its default: solid, an arrow at the target. */
export interface CanvasEdge {
  line?: 'dashed' | 'dotted'
  ends?: 'none' | 'both'
  color?: CanvasColor
  label?: string
}

const EDGE_MEMBERS: { readonly [K in keyof Required<CanvasEdge>]: (v: unknown) => boolean } = {
  line: (v) => v === 'dashed' || v === 'dotted',
  ends: (v) => v === 'none' || v === 'both',
  color: isColor,
  // Characters, not UTF-16 units, so an emoji counts as one.
  label: (v) => typeof v === 'string' && v.trim() !== '' && Array.from(v).length <= 200,
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function edgeObject(value: string | null | undefined): Record<string, unknown> | null {
  if (value == null) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * A `canvas_edge_*` value's look, or null when it is absent or not a JSON object. A member that
 * is unknown or invalid is left out, so it draws as its default.
 */
export function parseEdge(value: string | null | undefined): CanvasEdge | null {
  const raw = edgeObject(value)
  if (raw === null) return null
  const edge: Record<string, unknown> = {}
  for (const [key, valid] of Object.entries(EDGE_MEMBERS)) {
    if (valid(raw[key])) edge[key] = raw[key]
  }
  return edge as CanvasEdge
}

/** Changes to a connector's look: a member null goes back to its default, one absent stays. */
export type EdgeChanges = { readonly [K in keyof CanvasEdge]?: CanvasEdge[K] | null }

/**
 * The `canvas_edge_*` value for `prior` with `changes` applied: a member set to null goes back to
 * its default, which is written as no member. Whatever else `prior` holds, a member this version
 * does not know or cannot read included, is kept for the version that wrote it.
 */
export function formatEdge(changes: EdgeChanges, prior: string | null = null): string {
  const next = edgeObject(prior) ?? {}
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key]
    else next[key] = value
  }
  return JSON.stringify(next)
}
