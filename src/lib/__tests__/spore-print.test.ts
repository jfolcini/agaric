import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { DayPicture } from '@/lib/day-picture'
import { drawFlyAgaricCap } from '@/lib/fly-agaric-cap'
import { drawFoxfire } from '@/lib/foxfire'
import { drawSporePrint } from '@/lib/spore-print'

/** Every call on the canvas, with the colour and strength it was made at. */
function calls(
  { radius = 164, ...picture }: Partial<DayPicture> & { radius?: number },
  draw = drawSporePrint,
): string[] {
  const log: string[] = []
  const state: Record<string, unknown> = {}
  const context = new Proxy(state, {
    get:
      (_, name: string) =>
      (...args: number[]) => {
        log.push(
          `${name}(${args.join()}) ${String(state['fillStyle'])} ${String(state['globalAlpha'])}`,
        )
        // A gradient's stops are logged as they are added; as a fill it shows its place.
        const at = log.length
        return {
          addColorStop: (...stop: unknown[]) => log.push(`stop(${stop.join()})`),
          toString: () => `gradient ${at}`,
        }
      },
    set: (_, name: string, value: unknown) => {
      state[name] = value
      if (name !== 'fillStyle' && name !== 'globalAlpha') log.push(`${name} = ${String(value)}`)
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  draw(context, {
    date: '2026-11-25',
    dark: false,
    print: { x: 178, y: 184, radius, strength: 0.95 },
    cap: { x: 178, y: 184, radius },
    stand: { left: 14, right: 232, ground: 335, scale: 1 },
    ...picture,
  })
  return log
}

/** One line for a drawing, whatever a platform's last decimals. */
const fingerprint = (log: string[]) =>
  createHash('sha256')
    .update(log.join('\n').replace(/-?\d+\.\d+(?:e-?\d+)?/g, (n) => Number(n).toFixed(6)))
    .digest('hex')

const colorOf = (log: string[]) => /oklch\([^)]*\)/.exec(log.at(-2) ?? '')?.[0]

describe('drawSporePrint', () => {
  // A past day keeps the picture it had: a change here gives every day in the journal another one.
  it('draws the picture a day has always had', () => {
    expect(fingerprint(calls({ radius: 40 }))).toBe(
      'e38572898a4cc2f0abf1c85044d3bf81607b43c65265d256ebf652719be74eae',
    )
  })

  it('draws one date the same every time, and the next day another', () => {
    const wednesday = calls({})
    expect(wednesday.length).toBeGreaterThan(10_000)
    expect(calls({})).toEqual(wednesday)
    const shape = (log: string[]) => log.map((call) => call.replace(/ oklch.*$/, ''))
    expect(shape(calls({ date: '2026-11-26' }))).not.toEqual(shape(wednesday))
    // The next Wednesday: the same colour, another print.
    const nextWeek = calls({ date: '2026-12-02' })
    expect(colorOf(nextWeek)).toBe(colorOf(wednesday))
    expect(shape(nextWeek)).not.toEqual(shape(wednesday))
  })

  it('has a colour for each weekday, others in dark', () => {
    const week = [22, 23, 24, 25, 26, 27, 28].map((day) => `2026-11-${day}`)
    const colors = [false, true].flatMap((dark) =>
      // A small print has the colour of a large one in fewer grains.
      week.map((date) => colorOf(calls({ date, dark, radius: 10 }))),
    )
    expect(new Set(colors).size).toBe(14)
    expect(colors[0]).toBe('oklch(.62 .07 82)')
  })
})

describe.each([
  {
    look: 'Fly agaric',
    draw: drawFlyAgaricCap,
    light: 'b101e43dfc1bf4bfcb53263afc02540bcc7eec960aaa1603b23ce8d219b1b9b6',
    dark: 'd14600a9e65164364eb2691bebcfaabdc4c58c3b0047790d411777e18e58136c',
  },
  {
    look: 'Foxfire',
    draw: drawFoxfire,
    light: '085ba38aa4da9c1350c0dd69d6829560809b344189afee54b59aa7fe0ab8d409',
    dark: '74a1fab029c5cd36c887a8816c8d1fef7ee8147328e9c46f81d17bba18e1b698',
  },
])('the picture of $look (#7791)', ({ draw, light, dark }) => {
  // As for the spore print: a change here gives every past day another picture.
  it('is the one a day has always had, in light and in dark', () => {
    expect(fingerprint(calls({}, draw))).toBe(light)
    // Dark at the size it has over the tasks, as at full size a scale left out changes nothing.
    const stand = { left: 104, right: 260, ground: 104, scale: 0.4 }
    expect(fingerprint(calls({ dark: true, stand }, draw))).toBe(dark)
  })

  it('is the same for one date every time, and another the next day', () => {
    const today = calls({}, draw)
    expect(today.length).toBeGreaterThan(500)
    expect(calls({}, draw)).toEqual(today)
    expect(calls({ date: '2026-11-26' }, draw)).not.toEqual(today)
  })
})
