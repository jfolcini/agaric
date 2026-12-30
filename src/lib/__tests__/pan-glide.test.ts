/** The glide after a flick, through d3-zoom's own touch handling: what it asks the view to move by. */

import { select } from 'd3-selection'
import { zoom, zoomTransform } from 'd3-zoom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { glideAfterFlick } from '@/lib/pan-glide'
import * as preferences from '@/lib/preferences'

afterEach(() => {
  vi.restoreAllMocks()
})

/** A finger at (`x`, `y`) at time `at`. */
type Touched = readonly [at: number, x: number, y: number]

function surface() {
  const element = document.createElement('div')
  const behavior = zoom<HTMLDivElement, unknown>().extent([
    [0, 0],
    [400, 400],
  ])
  glideAfterFlick(behavior)
  select(element).call(behavior)
  const glide = vi.spyOn(behavior, 'translateBy').mockImplementation(() => {})
  const send = (type: string, fingers: readonly Touched[]): void => {
    const touches = fingers.map(([, clientX, clientY], identifier) => ({
      identifier,
      clientX,
      clientY,
    }))
    const event = new Event(type, { bubbles: true, cancelable: true })
    const at = fingers[0]?.[0]
    Object.defineProperties(event, {
      timeStamp: { value: at },
      touches: { value: type === 'touchend' ? [] : touches },
      changedTouches: { value: touches },
    })
    element.dispatchEvent(event)
  }
  /** One finger along `path`, lifted where it ends at time `lift`. */
  const swipe = (path: readonly Touched[], lift: number): void => {
    path.forEach((p, i) => send(i === 0 ? 'touchstart' : 'touchmove', [p]))
    const [, x, y] = path.at(-1) as Touched
    send('touchend', [[lift, x, y]])
  }
  return { element, behavior, glide, send, swipe }
}

/** 100 px right and 50 px down in 50 ms, after the press. */
const FLICK: Touched[] = [
  [0, 0, 0],
  [16, 20, 10],
  [66, 120, 60],
]

describe('glideAfterFlick', () => {
  it("carries on at the finger's speed, in the view's own units", () => {
    const { element, behavior, glide, swipe } = surface()
    behavior.scaleTo(select(element), 2)

    swipe(FLICK, 70)

    expect(glide).toHaveBeenCalledTimes(1)
    // 2 px/ms and 1 px/ms, for 200 ms, at zoom 2.
    expect(glide.mock.calls[0]?.slice(1)).toEqual([200, 100])
  })

  it.each([
    { name: 'a finger held still before it lifts', path: FLICK, lift: 400 },
    {
      name: 'a slow drag',
      path: [
        [0, 0, 0],
        [16, 1, 0],
        [66, 6, 0],
      ] as Touched[],
      lift: 70,
    },
  ])('does not glide after $name', ({ path, lift }) => {
    const { element, glide, swipe } = surface()

    swipe(path, lift)

    expect(zoomTransform(element).x).toBeGreaterThan(0)
    expect(glide).not.toHaveBeenCalled()
  })

  it('does not glide after a pinch', () => {
    const { element, glide, send } = surface()

    send('touchstart', [
      [0, 100, 100],
      [0, 200, 100],
    ])
    send('touchmove', [
      [16, 90, 100],
      [16, 210, 100],
    ])
    send('touchmove', [
      [32, 50, 100],
      [32, 300, 100],
    ])
    send('touchend', [
      [40, 50, 100],
      [40, 300, 100],
    ])

    expect(zoomTransform(element).k).toBeGreaterThan(1)
    expect(glide).not.toHaveBeenCalled()
  })

  it('does not glide under reduced motion', () => {
    vi.spyOn(preferences, 'shouldReduceMotion').mockReturnValue(true)
    const { glide, swipe } = surface()

    swipe(FLICK, 70)

    expect(glide).not.toHaveBeenCalled()
  })

  it('goes straight between two places at one zoom, and as d3 does between two zooms', () => {
    const { behavior } = surface()
    const between = behavior.interpolate()

    expect(between([0, 0, 400], [1000, 500, 400])(0.5)).toEqual([500, 250, 400])
    expect(between([0, 0, 400], [0, 0, 100])(0.5)[2]).toBeCloseTo(200)
  })
})
