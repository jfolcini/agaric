/**
 * The canvas properties a view reads (#7214): the page's marker and a card's place. A reader
 * never throws: inbound sync skips validation, so a value that does not parse reads as absent.
 * The keys are internal (`block-utils.ts`).
 */

import type { PropertyRow } from '@/lib/bindings'

const CANVAS_MARKER_KEY = 'canvas'
export const CANVAS_RECT_KEY = 'canvas_rect'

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
