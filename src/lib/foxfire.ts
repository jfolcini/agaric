/**
 * The Foxfire look's picture of a day: a stand of slender mushrooms on their own
 * threads, which glow in dark and are drawn in dark green in light. The date seeds it,
 * so a day has one stand on every device.
 */

import { type DayPicture, seeded, spread } from '@/lib/day-picture'

interface Mushroom {
  /** Where it stands, from the left edge of the stand (0) to its right (1). */
  at: number
  /** In CSS pixels at full size; `cap` is half the cap's width. */
  height: number
  cap: number
  /** To the right, in radians, and how far its stem bows. */
  lean: number
  bend: number
  /** Its cap, from a flat dome (0) to a tall bell (1). */
  bell: number
  /** Behind the others, from 0 to 1. */
  far: number
}

/** Farthest first, as they are painted. */
const STAND: readonly Mushroom[] = [
  { at: 0.78, height: 150, cap: 13, lean: 0.1, bend: -14, bell: 0.8, far: 0.9 },
  { at: 0.22, height: 84, cap: 10, lean: -0.16, bend: 10, bell: 0.7, far: 0.55 },
  { at: 0.93, height: 178, cap: 20, lean: 0.06, bend: 14, bell: 0.4, far: 0.35 },
  { at: 0.4, height: 146, cap: 19, lean: -0.08, bend: 16, bell: 0.35, far: 0 },
  { at: 0.6, height: 214, cap: 26, lean: 0.03, bend: -20, bell: 0.55, far: 0 },
  { at: 0.8, height: 112, cap: 15, lean: 0.14, bend: -10, bell: 0.75, far: 0 },
  { at: 0.49, height: 48, cap: 7, lean: 0.1, bend: 5, bell: 0.9, far: 0 },
  { at: 0.3, height: 30, cap: 5, lean: -0.2, bend: 3, bell: 0.9, far: 0 },
]

/** Along each part: where, and the colour there. */
type Shades = readonly (readonly [at: number, color: string])[]

const COLORS = {
  light: {
    thread: 'oklch(.55 .07 168)',
    stem: [
      [0, 'oklch(.62 .05 168 / 0)'],
      [0.12, 'oklch(.50 .055 168 / .9)'],
      [1, 'oklch(.68 .065 168)'],
    ],
    cap: [
      [0, 'oklch(.44 .07 165)'],
      [1, 'oklch(.74 .085 165)'],
    ],
    rib: 'oklch(.95 .04 165 / .5)',
    under: [
      [0, 'oklch(.98 .02 160)'],
      [1, 'oklch(.86 .06 165)'],
    ],
    gill: 'oklch(.55 .08 165 / .5)',
  },
  dark: {
    thread: 'oklch(.76 .11 166)',
    stem: [
      [0, 'oklch(.60 .09 166 / 0)'],
      [0.12, 'oklch(.60 .09 166 / .55)'],
      [0.6, 'oklch(.74 .11 166 / .85)'],
      [1, 'oklch(.95 .09 166)'],
    ],
    cap: [
      [0, 'oklch(.40 .065 172)'],
      [0.35, 'oklch(.52 .09 169)'],
      [0.8, 'oklch(.74 .135 166)'],
      [1, 'oklch(.84 .15 165)'],
    ],
    rib: 'oklch(.92 .11 162 / .34)',
    under: [
      [0, 'oklch(.99 .03 160)'],
      [0.38, 'oklch(.95 .10 162)'],
      [1, 'oklch(.87 .155 165)'],
    ],
    gill: 'oklch(.66 .13 168 / .42)',
  },
} as const satisfies Record<string, Record<string, string | Shades>>

/** The light around a cap, and the fainter light of the whole stand. */
const CAP_GLOW: Shades = [
  [0, 'oklch(.84 .16 166 / .5)'],
  [0.18, 'oklch(.76 .15 166 / .24)'],
  [0.5, 'oklch(.66 .12 166 / .06)'],
  [1, 'oklch(.60 .10 166 / 0)'],
]
const STAND_GLOW: Shades = [
  [0, 'oklch(.60 .11 166 / .16)'],
  [0.5, 'oklch(.50 .09 166 / .06)'],
  [1, 'oklch(.40 .08 166 / 0)'],
]

function shaded(gradient: CanvasGradient, shades: Shades): CanvasGradient {
  for (const [at, color] of shades) gradient.addColorStop(at, color)
  return gradient
}

function glow(
  context: CanvasRenderingContext2D,
  shades: Shades,
  x: number,
  y: number,
  radius: number,
): void {
  context.fillStyle = shaded(context.createRadialGradient(x, y, 0, x, y, radius), shades)
  context.fillRect(x - radius, y - radius, radius * 2, radius * 2)
}

/** Draws `picture`; the caller has scaled `context` to CSS pixels. */
export function drawFoxfire(
  context: CanvasRenderingContext2D,
  { date, dark, stand: { left, right, ground, scale } }: DayPicture,
): void {
  const random = seeded(`fx${date}`)
  const color = COLORS[dark ? 'dark' : 'light']
  const width = right - left
  context.save()
  context.lineCap = 'round'

  /** A thread from the right along the ground, thinner as it goes, and its branches. */
  const thread = (fromX: number, fromY: number, toward: number, reach: number, branch: number) => {
    let [px, py, angle] = [fromX, fromY, toward]
    const steps = 15 + Math.floor(random() * 12)
    for (let i = 0; i < steps; i++) {
      angle += spread(random) * 0.17
      angle += (Math.PI - angle) * 0.045
      const nx = px + Math.cos(angle) * reach
      const ny = py + Math.sin(angle) * reach * 0.5
      const fade = Math.min(1, Math.max(0, (nx - left) / (width * 0.5)))
      context.globalAlpha = 0.42 * 0.7 ** branch * fade
      context.lineWidth = 0.95 * scale * 0.62 ** branch * (1 - (i / steps) * 0.55)
      context.beginPath()
      context.moveTo(px, py)
      context.quadraticCurveTo(
        px + Math.cos(angle - 0.2) * reach * 0.5,
        py + Math.sin(angle - 0.2) * reach * 0.25,
        nx,
        ny,
      )
      context.stroke()
      px = nx
      py = ny
      if (branch < 3 && random() < 0.22) {
        const side = random() < 0.5 ? -1 : 1
        thread(px, py, angle + side * (0.3 + random() * 0.45), reach * 0.8, branch + 1)
      }
    }
  }
  context.strokeStyle = color.thread
  for (let i = 0; i < 8; i++) {
    const at = ground + (1 + random() * 16) * scale
    thread(right + 10 * scale, at, Math.PI * (0.97 + random() * 0.07), 10 * scale, 0)
  }

  /** `STAND` as this day has it, in place. */
  const mushrooms = STAND.map((mushroom) => {
    const grown = 0.88 + random() * 0.2
    const height = mushroom.height * scale * grown
    const lean = mushroom.lean + spread(random) * 0.05
    const footX = left + (mushroom.at + (random() - 0.5) * 0.07) * width
    const footY = ground + (3 + random() * 7 - mushroom.far * 6) * scale
    return {
      height,
      cap: mushroom.cap * scale * (0.9 + random() * 0.2),
      bend: mushroom.bend * scale * (0.6 + random() * 0.8),
      bell: mushroom.bell,
      far: mushroom.far,
      footX,
      footY,
      topX: footX + Math.sin(lean) * height,
      topY: footY - Math.cos(lean) * height,
    }
  })

  const tallest = mushrooms.reduce((a, b) => (a.height > b.height ? a : b))
  context.globalAlpha = 1
  if (dark) {
    const { topX, topY, height, cap } = tallest
    glow(context, STAND_GLOW, topX, topY + height * 0.25, cap * 6)
  }

  for (const { height, cap, bend, bell, far, footX, footY, topX, topY } of mushrooms) {
    context.save()
    context.globalAlpha = 1 - far * 0.5
    if (dark) glow(context, CAP_GLOW, topX, topY + cap * 0.1, cap * 3.6)

    // The stem: a hair, bowed, lit from above and gone at the foot.
    const foot = footY + 3 * scale
    const half = cap * 0.045 + 0.42 * scale
    const [lowX, lowY] = [footX + bend, footY - height * 0.34]
    const [highX, highY] = [topX - bend * 0.55, footY - height * 0.72]
    context.fillStyle = shaded(context.createLinearGradient(0, foot, 0, topY), color.stem)
    context.beginPath()
    context.moveTo(footX - half * 1.55, foot)
    context.bezierCurveTo(lowX - half * 1.3, lowY, highX - half, highY, topX - half * 0.8, topY)
    context.lineTo(topX + half * 0.8, topY)
    context.bezierCurveTo(highX + half, highY, lowX + half * 1.3, lowY, footX + half * 1.55, foot)
    context.fill()

    // The cap, square on its stem.
    context.translate(topX, topY)
    context.rotate(Math.atan2(topX - highX, highY - topY) * 0.9)
    const rise = cap * (0.72 + 0.62 * bell)
    const depth = cap * (0.27 - 0.07 * bell)
    const shoulder = cap * (0.95 - 0.22 * bell)
    const crown = cap * (0.56 - 0.16 * bell)
    context.fillStyle = shaded(context.createLinearGradient(0, -rise, 0, depth), color.cap)
    context.beginPath()
    context.moveTo(-cap, 0)
    context.bezierCurveTo(-shoulder, -rise * 0.57, -crown, -rise, 0, -rise)
    context.bezierCurveTo(crown, -rise, shoulder, -rise * 0.57, cap, 0)
    context.ellipse(0, 0, cap, depth, 0, 0, Math.PI)
    context.fill()
    context.strokeStyle = color.rib
    context.lineWidth = Math.max(0.35, cap * 0.022)
    for (let i = 1; i < 15; i++) {
      const rib = Math.sin((-1 + (2 * i) / 15) * (Math.PI / 2)) * cap
      context.beginPath()
      context.moveTo(rib * 0.34, -rise * 0.66)
      context.quadraticCurveTo(rib * 0.9, -rise * 0.46, rib * 0.98, 0)
      context.stroke()
    }

    // Its underside, and the gills on it.
    context.fillStyle = shaded(context.createRadialGradient(0, 0, 0, 0, 0, cap), color.under)
    context.beginPath()
    context.ellipse(0, 0, cap, depth, 0, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = color.gill
    context.lineWidth = Math.max(0.3, cap * 0.014)
    const gills = Math.max(22, Math.round(cap * 1.5))
    for (let i = 0; i < gills; i++) {
      const angle = (i / gills) * Math.PI * 2
      const [gx, gy] = [Math.cos(angle) * cap, Math.sin(angle) * depth]
      context.beginPath()
      context.moveTo(gx * 0.2, gy * 0.2)
      context.lineTo(gx, gy)
      context.stroke()
    }
    context.restore()
  }

  // The spores in the air.
  if (dark) {
    context.fillStyle = 'oklch(.92 .09 166)'
    for (let i = 0; i < 26; i++) {
      const under = mushrooms[2 + Math.floor(random() * (mushrooms.length - 2))] ?? tallest
      const px = under.topX + spread(random) * under.cap * 2.2
      const py = under.topY + (0.1 + random() * 0.7) * under.height
      context.globalAlpha = 0.12 + random() * 0.4
      context.beginPath()
      context.arc(px, py, (0.35 + random() * 0.6) * scale, 0, Math.PI * 2)
      context.fill()
    }
  }
  context.restore()
}
