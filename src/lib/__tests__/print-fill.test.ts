/**
 * A print's wait: `fillPageForPrint` resolves once nothing on the page is on its
 * way, or once the limit is up. That the page is then on paper is
 * `e2e/print-page.spec.ts`'s to show.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import { logger } from '@/lib/logger'
import {
  fillPageForPrint,
  isPrintFilling,
  PRINT_FILL,
  PRINT_FILL_LIMIT_MS,
  printWaitsFor,
} from '@/lib/print-fill'
import { queryClient } from '@/lib/query-client'

const A_WHILE_MS = 1_000

let page: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  page = document.createElement('main')
  page.id = 'main-content'
  document.body.append(page)
})

afterEach(() => {
  page.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Start the wait; `isOver` says whether the print may go ahead. */
function startFill(): { isOver: () => boolean } {
  let over = false
  void fillPageForPrint().then(() => {
    over = true
  })
  return { isOver: () => over }
}

describe('fillPageForPrint', () => {
  it('asks for the page, and says it is filling only while it waits', async () => {
    const asked = vi.fn(() => isPrintFilling())
    window.addEventListener(PRINT_FILL, asked, { once: true })

    const { isOver } = startFill()
    expect(asked).toHaveReturnedWith(true)

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(true)
    expect(isPrintFilling()).toBe(false)
  })

  it('waits for a read, for a failed one until it fails, and for the read it leads to', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    printWaitsFor(first.promise).catch(() => printWaitsFor(second.promise))
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(false)

    first.reject(new Error('gone'))
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(false)

    second.resolve()
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(true)
  })

  it('waits for a query on its way', async () => {
    const answer = deferred<string>()
    void queryClient.query({ queryKey: ['print-fill'], queryFn: () => answer.promise })
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(false)

    answer.resolve('rows')
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(true)
  })

  it.each([
    ['a spinner', { 'data-slot': 'spinner' }],
    ['a part that says it is busy', { 'aria-busy': 'true' }],
  ])('waits for %s on the page, not for one beside it', async (_, attributes) => {
    const sign = document.createElement('i')
    for (const [name, value] of Object.entries(attributes)) sign.setAttribute(name, value)
    page.append(sign)
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(false)

    page.after(sign)
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(true)
    sign.remove()
  })

  it('waits for the fonts of a formula', async () => {
    const fonts = { status: 'loading' }
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(false)

    fonts.status = 'loaded'
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(isOver()).toBe(true)
    Reflect.deleteProperty(document, 'fonts')
  })

  it('loads and decodes each picture, and goes on past a broken one', async () => {
    const drawn = deferred<void>()
    const broken = Object.assign(document.createElement('img'), {
      decode: () => Promise.reject(new Error('broken')),
    })
    const lazy = Object.assign(document.createElement('img'), {
      loading: 'lazy' as const,
      decode: () => drawn.promise,
    })
    page.append(broken, lazy)
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(lazy.loading).toBe('eager')
    expect(isOver()).toBe(false)

    drawn.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(isOver()).toBe(true)
  })

  it('gives up at the limit, and logs it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const stuck = deferred<void>()
    void printWaitsFor(stuck.promise)
    const { isOver } = startFill()

    await vi.advanceTimersByTimeAsync(PRINT_FILL_LIMIT_MS - 1)
    expect(isOver()).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(isOver()).toBe(true)
    expect(warn).toHaveBeenCalledOnce()

    // The next print does not wait for it again.
    const next = startFill()
    await vi.advanceTimersByTimeAsync(A_WHILE_MS)
    expect(next.isOver()).toBe(true)
  })
})
