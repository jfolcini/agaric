import { render } from '@testing-library/react'
import { vi } from 'vitest'

/** The types of the listeners `run` puts on `target` and does not take off again. */
export function listenersLeftBy(target: EventTarget, run: () => void): string[] {
  // React's first root puts a listener of its own on the document, for good.
  render(null).unmount()
  const added = vi.spyOn(target, 'addEventListener')
  const removed = vi.spyOn(target, 'removeEventListener')
  const same = (a: unknown[], b: unknown[]) =>
    a[0] === b[0] && a[1] === b[1] && captures(a[2]) === captures(b[2])
  try {
    run()
    return added.mock.calls
      .filter((call) => !removed.mock.calls.some((other) => same(call, other)))
      .map(([type]) => type)
  } finally {
    added.mockRestore()
    removed.mockRestore()
  }
}

function captures(options: unknown): boolean {
  return typeof options === 'object' && options !== null
    ? (options as AddEventListenerOptions).capture === true
    : options === true
}
