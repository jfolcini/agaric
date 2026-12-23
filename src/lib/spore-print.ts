/**
 * The Spore print look's picture of a day: the powder that falls between a
 * mushroom's gills, and nothing where the stem stood. The date seeds it, so a day
 * has one picture on every device; the weekday colours it.
 */

/** Sunday first, as `Date#getDay` counts. */
const COLORS = {
  light: [
    'oklch(.62 .07 82)',
    'oklch(.58 .10 45)',
    'oklch(.52 .12 38)',
    'oklch(.43 .085 48)',
    'oklch(.40 .075 340)',
    'oklch(.34 .06 300)',
    'oklch(.47 .065 110)',
  ],
  dark: [
    'oklch(.84 .06 88)',
    'oklch(.77 .09 45)',
    'oklch(.70 .11 38)',
    'oklch(.76 .085 62)',
    'oklch(.70 .08 340)',
    'oklch(.70 .07 300)',
    'oklch(.76 .07 110)',
  ],
} as const

export interface DayPicture {
  /** `YYYY-MM-DD`. */
  date: string
  dark: boolean
  /** The print's centre and radius, and how strong it is, from 0 to 1. */
  x: number
  y: number
  radius: number
  strength: number
}

type Random = () => number

function seeded(seed: string): Random {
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
const spread = (random: Random) => (random() + random() + random() + random() - 2) / 1.15

/** A smooth wobble around the circle, through `points` random values. */
function wobble(random: Random, points: number): (angle: number) => number {
  const values = Array.from({ length: points }, random)
  return (angle) => {
    const turn = (((angle / (Math.PI * 2)) % 1) + 1) % 1
    const at = Math.floor(turn * points)
    const between = turn * points - at
    const ease = between * between * (3 - 2 * between)
    const value = (i: number) => values[i % points] ?? 0
    return value(at) * (1 - ease) + value(at + 1) * ease
  }
}

/** Draws `picture`; the caller has scaled `context` to CSS pixels. */
export function drawSporePrint(
  context: CanvasRenderingContext2D,
  { date, dark, x, y, radius, strength }: DayPicture,
): void {
  const random = seeded(`sp${date}`)
  const color = COLORS[dark ? 'dark' : 'light'][new Date(`${date}T12:00`).getDay()] ?? ''
  context.save()
  context.translate(x, y)
  context.fillStyle = color

  const coarse = wobble(random, 7)
  const fine = wobble(random, 23)
  const density = wobble(random, 9)
  const count = Math.round(86 + random() * 22)
  const stem = 0.115 + random() * 0.03
  const twist = (random() - 0.5) * 0.1
  const rim = (angle: number) => radius * (0.9 + coarse(angle) * 0.085 + fine(angle) * 0.03)

  /** Each gill's angle, where along the radius it starts, and how wide it is. */
  const gills: [angle: number, start: number, width: number][] = []
  for (let i = 0; i < count; i++) {
    const angle = ((i + (random() - 0.5) * 0.35) / count) * Math.PI * 2
    const gap = Math.PI / count
    gills.push([angle, stem + random() * 0.035, 1])
    // The short ones between two full ones start further out.
    gills.push([angle + gap, 0.46 + random() * 0.12, 0.8])
    if (random() < 0.92) gills.push([angle + gap * 0.5, 0.68 + random() * 0.1, 0.62])
    if (random() < 0.92) gills.push([angle + gap * 1.5, 0.68 + random() * 0.1, 0.62])
  }

  for (const [angle, start, width] of gills) {
    const from = radius * start
    const to = rim(angle) * (0.965 + random() * 0.03)
    const half = radius * 0.0105 * width
    /** A point `along` the gill, from 0 to 1, and `aside` of its line. */
    const point = (along: number, aside: number): [number, number] => {
      const r = from + (to - from) * along
      const a = angle + twist * along * along + aside / r
      return [Math.cos(a) * r, Math.sin(a) * r]
    }

    // A wedge: hair-thin at the stem, wider at the rim, and round at its end.
    context.globalAlpha = strength * (0.3 + density(angle) * 0.34) * (0.8 + random() * 0.3)
    const halfAt = (along: number) =>
      half *
      (0.22 + 0.78 * Math.min(1, along / 0.86)) *
      (along > 0.93 ? 1 - ((along - 0.93) / 0.07) ** 2 * 0.86 : 1)
    const steps = [0.2, 0.4, 0.6, 0.8, 0.93, 0.965, 1]
    context.beginPath()
    context.moveTo(...point(0, 0))
    for (const step of steps) context.lineTo(...point(step, halfAt(step)))
    for (const step of steps.toReversed()) context.lineTo(...point(step, -halfAt(step)))
    context.closePath()
    context.fill()

    // The powder on it.
    const grains = Math.round(radius * 0.62 * (1 - start) * width + 6)
    for (let i = 0; i < grains; i++) {
      const [px, py] = point(random() ** 0.62, spread(random) * half * 1.05)
      context.globalAlpha = strength * (0.18 + random() * 0.42)
      const size = 0.35 + random() * 0.55
      context.fillRect(px - size / 2, py - size / 2, size, size)
    }
  }

  // Dust on the rim, and what drifted past it.
  for (let i = 0; i < radius * 9; i++) {
    const angle = random() * Math.PI * 2
    const r = rim(angle) * (0.955 + spread(random) * 0.022)
    context.globalAlpha = strength * (0.2 + random() * 0.45)
    const size = 0.4 + random() * 0.7
    context.fillRect(Math.cos(angle) * r, Math.sin(angle) * r, size, size)
  }
  for (let i = 0; i < Math.round(radius * 7); i++) {
    const angle = random() * Math.PI * 2
    const out = 0.97 + random() ** 3.4 * 0.3
    const r = rim(angle) * out
    const alpha = strength * (0.55 - (out - 0.97) * 1.5) * (0.35 + random() * 0.6)
    if (alpha <= 0) continue
    context.globalAlpha = alpha
    const size = 0.4 + random() * random() * 1.3
    context.beginPath()
    context.arc(Math.cos(angle) * r, Math.sin(angle) * r, size * 0.6, 0, Math.PI * 2)
    context.fill()
  }
  context.restore()
}
