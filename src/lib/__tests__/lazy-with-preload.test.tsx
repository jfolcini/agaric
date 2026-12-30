import { render, screen } from '@testing-library/react'
import { act, Suspense } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { lazyPart, loadLazyParts } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'

afterEach(() => {
  vi.restoreAllMocks()
})

/** A chunk whose load the test ends. */
function chunk(name: string) {
  let arrive: () => void = () => {}
  let fail: (err: Error) => void = () => {}
  const load = vi.fn(
    () =>
      new Promise<{ default: () => React.JSX.Element }>((resolve, reject) => {
        arrive = () => resolve({ default: () => <p>{name}</p> })
        fail = reject
      }),
  )
  return {
    load,
    arrive: () => act(async () => arrive()),
    fail: (e: Error) => act(async () => fail(e)),
  }
}

it('loads the parts one after another once told to, and the first use skips the fallback', async () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const [first, broken, last, late] = ['first', 'broken', 'last', 'late'].map(chunk)
  if (!first || !broken || !last || !late) throw new Error('four chunks')
  const First = lazyPart(first.load)
  lazyPart(broken.load)
  lazyPart(last.load)
  await act(async () => {})
  expect(first.load).not.toHaveBeenCalled()

  await act(async () => loadLazyParts())
  expect(first.load).toHaveBeenCalledTimes(1)
  expect(broken.load).not.toHaveBeenCalled()

  await first.arrive()
  render(
    <Suspense fallback="loading">
      <First />
    </Suspense>,
  )
  // Synchronous: a part that suspends shows the fallback here instead.
  expect(screen.getByText('first')).toBeInTheDocument()
  expect(broken.load).toHaveBeenCalledTimes(1)
  expect(last.load).not.toHaveBeenCalled()

  // One that fails is logged and holds up none after it.
  const err = new Error('no such chunk')
  await broken.fail(err)
  expect(warn).toHaveBeenCalledWith('lazyPart', 'preload failed', undefined, err)
  expect(last.load).toHaveBeenCalledTimes(1)

  // A part declared later, in a chunk of its own, loads too.
  lazyPart(late.load)
  await last.arrive()
  expect(late.load).toHaveBeenCalledTimes(1)
})
