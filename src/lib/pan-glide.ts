/**
 * A flick's glide, shared by the graph and the canvas: a finger still moving as it lifts leaves
 * the view gliding on and slowing down, as a list does. A mouse stops where it lets go, and a
 * trackpad's system sends its own glide as wheel events.
 */

import { select } from 'd3-selection'
import { type D3ZoomEvent, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'

import { shouldReduceMotion } from '@/lib/preferences'

/** How far back from the lift the finger's speed is read, in milliseconds. */
const FLICK_WINDOW_MS = 100
/** The slowest a finger lifts, in screen pixels per millisecond, and still flicks. */
const FLICK_MIN_SPEED = 0.3
const GLIDE_MS = 600

const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3

/** Have `behavior`'s view glide on after a flick, unless motion is reduced; `onGlide` as one begins. */
export function glideAfterFlick<E extends Element>(
  behavior: ZoomBehavior<E, unknown>,
  onGlide?: () => void,
): void {
  let samples: { at: number; transform: ZoomTransform }[] = []

  // d3's own zooms out and back in on the way between two places at one zoom.
  const zooming = behavior.interpolate()
  behavior.interpolate((a, b) =>
    a[2] === b[2]
      ? (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2]]
      : zooming(a, b),
  )

  behavior.on('start.glide', () => {
    samples = []
  })
  behavior.on('zoom.glide', ({ sourceEvent, transform }: D3ZoomEvent<E, unknown>) => {
    if (sourceEvent?.type === 'touchmove') samples.push({ at: sourceEvent.timeStamp, transform })
  })
  behavior.on('end.glide', function (this: E, { sourceEvent }: D3ZoomEvent<E, unknown>) {
    if (sourceEvent?.type !== 'touchend' || shouldReduceMotion()) return
    const recent = samples.filter(({ at }) => sourceEvent.timeStamp - at <= FLICK_WINDOW_MS)
    const [first, last] = [recent[0], recent.at(-1)]
    // Two fingers that pinched were not flicking.
    if (!first || !last || last.at === first.at || first.transform.k !== last.transform.k) return
    const ms = last.at - first.at
    const vx = (last.transform.x - first.transform.x) / ms
    const vy = (last.transform.y - first.transform.y) / ms
    if (Math.hypot(vx, vy) < FLICK_MIN_SPEED) return
    // The curve starts out three times as fast as its average: at the finger's own speed.
    const { k } = last.transform
    const reach = GLIDE_MS / 3 / k
    behavior.translateBy(
      select(this).transition().duration(GLIDE_MS).ease(easeOutCubic),
      vx * reach,
      vy * reach,
    )
    onGlide?.()
  })
}
