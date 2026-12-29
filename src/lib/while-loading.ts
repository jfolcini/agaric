/** About three seconds at 60 Hz: the longest a scroll waits for content that is still loading. */
export const LOADING_FRAMES = 180

const ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

/**
 * Run `step` now and each frame while a view's content can still load: for LOADING_FRAMES, until
 * the user acts, or until it answers false. `onEnd` runs once, at the first of those or when the
 * returned function stops it.
 */
export function whileLoading(step: () => boolean, onEnd?: () => void): () => void {
  let frames = 0
  let rafId = 0
  let ended = false
  const stop = (): void => {
    if (ended) return
    ended = true
    cancelAnimationFrame(rafId)
    for (const act of ACTS) window.removeEventListener(act, stop, true)
    onEnd?.()
  }
  const run = (): void => {
    if (step() && ++frames < LOADING_FRAMES) rafId = requestAnimationFrame(run)
    else stop()
  }
  for (const act of ACTS) window.addEventListener(act, stop, { capture: true, passive: true })
  run()
  return stop
}
