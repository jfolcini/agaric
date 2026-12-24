/**
 * Overlays that stay mounted while they close, as they do in the app: the test DOM runs no CSS
 * animation, so Radix's `Presence` unmounts them at once and a test cannot see what they show
 * on their way out.
 */

import { onTestFinished, vi } from 'vitest'

/** For the rest of the test, a closing overlay plays an exit that never ends. */
export function playExitAnimations(): void {
  const real = window.getComputedStyle.bind(window)
  const animationOf = (el: Element) =>
    el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'
  const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation(
    (el, pseudo) =>
      new Proxy(real(el, pseudo), {
        get: (style, key) =>
          key === 'animationName' ? animationOf(el) : (Reflect.get(style, key) as unknown),
      }),
  )
  onTestFinished(() => styles.mockRestore())
}
