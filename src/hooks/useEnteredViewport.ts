import type React from 'react'
import { useCallback, useState } from 'react'

import { isPrintFilling, PRINT_FILL } from '@/lib/print-fill'

/**
 * One-shot viewport gate: returns `true` once the
 * referenced element has entered the viewport (+ `rootMargin` buffer), then
 * stays `true` — no flip-back, so a brief scroll away doesn't tear down what
 * the caller mounted. `enabled === false` starts entered (eager path).
 *
 * Callers gate expensive work on real visibility: `DaySection` mounts its
 * `BlockTree`, `AttachmentRenderer` reads the attachment bytes over IPC
 * (`loading="lazy"` on the `<img>` was decorative — the bytes were fetched in
 * the mount effect regardless of visibility, which hurt mobile memory on long
 * pages).
 *
 * The ref is a callback that observes the element it is given, so an element
 * that mounts after the hook did (a week day whose page arrives later)
 * is still observed. A print opens every gate, on the screen or not.
 */
export function useEnteredViewport<T extends HTMLElement>(
  enabled = true,
  rootMargin = '200px 0px',
): [boolean, React.RefCallback<T>] {
  // A runtime without `IntersectionObserver` has no gate to wait for, so it
  // starts entered and loads eagerly.
  const [entered, setEntered] = useState(
    () => !enabled || typeof IntersectionObserver === 'undefined' || isPrintFilling(),
  )

  const ref = useCallback(
    (el: T | null) => {
      if (!enabled || entered || !el) return
      const enter = () => setEntered(true)
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            enter()
            observer.disconnect()
          }
        },
        { rootMargin },
      )
      observer.observe(el)
      window.addEventListener(PRINT_FILL, enter)
      return () => {
        observer.disconnect()
        window.removeEventListener(PRINT_FILL, enter)
      }
    },
    [enabled, entered, rootMargin],
  )

  return [entered, ref]
}
