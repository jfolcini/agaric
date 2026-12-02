import type { Rect } from './scene'

export type Side = 'top' | 'right' | 'bottom' | 'left'

// Obsidian-style floating edges: leave and enter on the facing sides.
export function pickSides(a: Rect, b: Rect): [Side, Side] {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2)
  const dy = b.y + b.h / 2 - (a.y + a.h / 2)
  if (Math.abs(dx) * 0.75 > Math.abs(dy)) return dx > 0 ? ['right', 'left'] : ['left', 'right']
  return dy > 0 ? ['bottom', 'top'] : ['top', 'bottom']
}

export function sidePoint(r: Rect, side: Side): [number, number] {
  switch (side) {
    case 'top': {
      return [r.x + r.w / 2, r.y]
    }
    case 'right': {
      return [r.x + r.w, r.y + r.h / 2]
    }
    case 'bottom': {
      return [r.x + r.w / 2, r.y + r.h]
    }
    case 'left': {
      return [r.x, r.y + r.h / 2]
    }
  }
}

export const FAR_ZOOM = 0.45
