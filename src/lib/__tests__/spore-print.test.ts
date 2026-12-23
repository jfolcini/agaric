import { describe, expect, it } from 'vitest'

import { type DayPicture, drawSporePrint } from '@/lib/spore-print'

/** Every call on the canvas, with the colour and strength it was made at. */
function calls(picture: Partial<DayPicture>): string[] {
  const log: string[] = []
  const state: Record<string, unknown> = {}
  const context = new Proxy(state, {
    get:
      (_, name: string) =>
      (...args: number[]) =>
        log.push(
          `${name}(${args.join()}) ${String(state['fillStyle'])} ${String(state['globalAlpha'])}`,
        ),
    set: (_, name: string, value: unknown) => {
      state[name] = value
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  drawSporePrint(context, {
    date: '2026-11-25',
    dark: false,
    x: 178,
    y: 184,
    radius: 164,
    strength: 0.95,
    ...picture,
  })
  return log
}

const colorOf = (log: string[]) => /oklch\([^)]*\)/.exec(log.at(-2) ?? '')?.[0]

describe('drawSporePrint', () => {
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
      week.map((date) => colorOf(calls({ date, dark }))),
    )
    expect(new Set(colors).size).toBe(14)
    expect(colors[0]).toBe('oklch(.62 .07 82)')
  })
})
