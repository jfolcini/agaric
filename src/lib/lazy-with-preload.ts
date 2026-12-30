import { type ComponentType, lazy } from 'react'

import { logger } from '@/lib/logger'

/**
 * `lazy()` plus a `preload()` that fetches the chunk before the component first renders.
 *
 * Once preloaded, the factory hands React the module through a thenable that
 * resolves synchronously, so the first render does not suspend. A render that
 * suspends commits its Suspense fallback, and React then holds the component
 * back until 300 ms after that fallback (its Suspense fallback throttle),
 * however fast the chunk arrived.
 */
export function lazyWithPreload<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let loaded: { default: T } | undefined
  const preload = () =>
    load().then((module) => {
      loaded = module
      return module
    })
  const factory = () => {
    const module = loaded
    if (!module) return preload()
    // oxlint-disable-next-line unicorn/no-thenable -- lazy() reads a synchronous thenable without suspending; a resolved Promise still settles a microtask late
    const resolved = { then: (resolve: (m: typeof module) => void) => resolve(module) }
    return resolved as unknown as Promise<typeof module>
  }
  return Object.assign(lazy(factory), { preload })
}

let startLoadingParts: () => void
let partsLoaded = new Promise<void>((resolve) => {
  startLoadingParts = resolve
})

/**
 * `lazyWithPreload` for a part inside a view, such as a date field's calendar: its chunk loads
 * after `loadLazyParts`, one part after another, so its first use looks like every later one.
 */
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  const part = lazyWithPreload(load)
  partsLoaded = partsLoaded.then(part.preload).then(
    () => {},
    (err: unknown) => logger.warn('lazyPart', 'preload failed', undefined, err),
  )
  return part
}

/** Load every `lazyPart`, those a chunk still to come declares included. */
export function loadLazyParts(): void {
  startLoadingParts()
}
