/**
 * The Fly agaric look's picture of a day: the red cap with its warts, seen from above.
 * The date seeds it, so a day has one cap on every device.
 */

import { type DayPicture, seeded, wobble } from '@/lib/day-picture'

const COLORS = {
  light: {
    crown: 'oklch(.60 .20 30)',
    red: 'oklch(.55 .188 28.7)',
    rim: 'oklch(.45 .162 27.5)',
    wart: 'oklch(.955 .028 86)',
    shade: 'oklch(.44 .16 27)',
  },
  dark: {
    crown: 'oklch(.53 .175 29)',
    red: 'oklch(.47 .165 28)',
    rim: 'oklch(.38 .135 27)',
    wart: 'oklch(.90 .035 84)',
    shade: 'oklch(.34 .12 27)',
  },
} as const

interface Wart {
  x: number
  y: number
  /** Which way it points from the crown, and how far out it lies, from 0 to 1. */
  angle: number
  out: number
  size: number
}

/** Large and close at the crown, small toward the rim, and none touching another. */
function placeWarts(random: () => number, radius: number): Wart[] {
  const warts: Wart[] = []
  for (let thrown = 0; thrown < 175; thrown++) {
    const out = random() ** 0.58 * 0.93
    const angle = random() * Math.PI * 2
    const size = radius * 0.092 * (1 - out * 0.66) * (0.42 + random() * 0.86)
    const x = Math.cos(angle) * out * radius
    const y = Math.sin(angle) * out * radius
    const free = warts.every(
      (other) => Math.hypot(other.x - x, other.y - y) > (other.size + size) * 1.28 + radius * 0.016,
    )
    if (free) warts.push({ x, y, angle, out, size })
  }
  return warts
}

/** The corners of a wart around its own centre, turned with the cap and flatter near its rim. */
function wartShape(random: () => number, { angle, out, size }: Wart): [number, number][] {
  const flat = Math.sqrt(1 - out ** 2 * 0.86)
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  return Array.from({ length: 9 }, (_, i) => {
    const turn = (i / 9) * Math.PI * 2
    const reach = size * (0.84 + random() * 0.3)
    const [along, across] = [Math.cos(turn) * reach * flat, Math.sin(turn) * reach]
    return [along * cos - across * sin, along * sin + across * cos]
  })
}

function fillRounded(
  context: CanvasRenderingContext2D,
  corners: [number, number][],
  x: number,
  y: number,
): void {
  const middles = corners.map(([ax, ay], i): [number, number] => {
    const [bx, by] = corners[(i + 1) % corners.length] ?? [ax, ay]
    return [x + (ax + bx) / 2, y + (ay + by) / 2]
  })
  context.beginPath()
  context.moveTo(...(middles.at(-1) ?? [x, y]))
  corners.forEach(([cx, cy], i) => {
    context.quadraticCurveTo(x + cx, y + cy, ...(middles[i] ?? [x, y]))
  })
  context.fill()
}

/** Draws `picture`; the caller has scaled `context` to CSS pixels. */
export function drawFlyAgaricCap(
  context: CanvasRenderingContext2D,
  { date, dark, cap: { x, y, radius } }: DayPicture,
): void {
  const random = seeded(`fl${date}`)
  const color = COLORS[dark ? 'dark' : 'light']
  const edge = wobble(random, 11)
  const rim = (angle: number) => radius * (0.963 + edge(angle) * 0.022)
  context.save()
  context.translate(x, y)

  context.beginPath()
  for (let i = 0; i < 180; i++) {
    const angle = (i / 90) * Math.PI
    context.lineTo(Math.cos(angle) * rim(angle), Math.sin(angle) * rim(angle))
  }
  const dome = context.createRadialGradient(
    -radius * 0.18,
    -radius * 0.22,
    radius * 0.05,
    0,
    0,
    radius,
  )
  dome.addColorStop(0, color.crown)
  dome.addColorStop(0.62, color.red)
  dome.addColorStop(0.9, color.red)
  dome.addColorStop(1, color.rim)
  context.fillStyle = dome
  context.fill()

  // The lines a wet cap shows at its rim.
  context.strokeStyle = color.rim
  context.lineWidth = radius * 0.006
  for (let i = 0; i < 150; i++) {
    const angle = ((i + (random() - 0.5) * 0.5) / 150) * Math.PI * 2
    const to = rim(angle)
    const from = to * (0.9 + random() * 0.035)
    context.globalAlpha = 0.28 + random() * 0.3
    context.beginPath()
    context.moveTo(Math.cos(angle) * from, Math.sin(angle) * from)
    context.lineTo(Math.cos(angle) * to, Math.sin(angle) * to)
    context.stroke()
  }

  for (const wart of placeWarts(random, radius)) {
    const corners = wartShape(random, wart)
    context.globalAlpha = 0.55
    context.fillStyle = color.shade
    fillRounded(context, corners, wart.x + radius * 0.008, wart.y + radius * 0.012)
    context.globalAlpha = 1
    context.fillStyle = color.wart
    fillRounded(context, corners, wart.x, wart.y)
  }
  context.restore()
}
