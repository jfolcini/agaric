/** What the looks' pictures of a journal day (`LOOKS`) are drawn from: the date seeds each. */

export interface DayPicture {
  /** `YYYY-MM-DD`. */
  date: string
  dark: boolean
  /** Where each look's drawing stands, in CSS pixels; `strength` is from 0 to 1. */
  print: { x: number; y: number; radius: number; strength: number }
  cap: { x: number; y: number; radius: number }
  stand: { left: number; right: number; ground: number; scale: number }
}

type Random = () => number

export function seeded(seed: string): Random {
  let state = 2166136261
  for (const char of seed) {
    state ^= char.charCodeAt(0)
    state = Math.imul(state, 16777619)
  }
  return () => {
    state += 0x6d2b79f5
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Near a bell curve around 0. */
export const spread = (random: Random) => (random() + random() + random() + random() - 2) / 1.15

/** A smooth wobble around the circle, through `points` random values. */
export function wobble(random: Random, points: number): (angle: number) => number {
  const values = Array.from({ length: points }, random)
  return (angle) => {
    // A turn on, since the first gill can stand just before 0.
    const turn = angle / (Math.PI * 2) + 1
    const at = Math.floor(turn * points)
    const between = turn * points - at
    const ease = between * between * (3 - 2 * between)
    const value = (i: number) => values[i % points] ?? 0
    return value(at) * (1 - ease) + value(at + 1) * ease
  }
}
