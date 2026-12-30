/**
 * Tests for useScrollToFocus — the rAF + scrollIntoView pattern shared
 * between JournalPage (date/panel scroll) and DayPageEditor (selectedBlockId
 * Scroll).
 *
 * Validates:
 *  - noop when `targetId == null` (no scroll, no onComplete)
 *  - calls `scrollIntoView` with the provided block/inline options
 *  - omits `behavior` when caller did not provide one
 *  - downgrades `behavior: 'smooth'` to `'auto'` under
 *    `prefers-reduced-motion: reduce`
 *  - honours a custom `resolveElement` resolver
 *  - invokes `onComplete` after the scroll attempt (even when the element
 *    is not found in the DOM)
 *  - cancels the pending rAF on unmount
 */

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useScrollToFocus } from '@/hooks/useScrollToFocus'
import { LOADING_FRAMES } from '@/lib/while-loading'

let scrollSpy: ReturnType<typeof vi.spyOn>
const seededElements: HTMLElement[] = []

function seedElementById(id: string): HTMLElement {
  const el = document.createElement('div')
  el.id = id
  document.body.append(el)
  seededElements.push(el)
  return el
}

function seedElementByAttr(attr: string, value: string): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute(attr, value)
  document.body.append(el)
  seededElements.push(el)
  return el
}

async function flushRaf(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
})

afterEach(() => {
  scrollSpy.mockRestore()
  while (seededElements.length > 0) {
    const el = seededElements.pop()
    el?.parentNode?.removeChild(el)
  }
})

describe('useScrollToFocus', () => {
  it('is a no-op when targetId is null', async () => {
    const onComplete = vi.fn()
    renderHook(() => useScrollToFocus(null, { onComplete }))

    await flushRaf()

    expect(scrollSpy).not.toHaveBeenCalled()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('is a no-op when targetId is undefined', async () => {
    const onComplete = vi.fn()
    renderHook(() => useScrollToFocus(undefined, { onComplete }))

    await flushRaf()

    expect(scrollSpy).not.toHaveBeenCalled()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('scrolls the element looked up by id and forwards block/inline', async () => {
    seedElementById('journal-2026-04-20')

    renderHook(() => useScrollToFocus('journal-2026-04-20', { block: 'start', inline: 'nearest' }))

    await flushRaf()

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(scrollSpy.mock.calls[0]?.[0]).toEqual({ block: 'start', inline: 'nearest' })
  })

  it('omits the behavior option when the caller does not provide one', async () => {
    seedElementByAttr('data-block-id', 'BLOCK_X')

    renderHook(() =>
      useScrollToFocus('BLOCK_X', {
        block: 'nearest',
        resolveElement: (id) => document.querySelector(`[data-block-id="${id}"]`),
      }),
    )

    await flushRaf()

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    const call = scrollSpy.mock.calls[0]?.[0] as ScrollIntoViewOptions
    expect(call).toEqual({ block: 'nearest' })
    expect(call).not.toHaveProperty('behavior')
  })

  it('forwards behavior when provided', async () => {
    seedElementById('panel-due')

    renderHook(() => useScrollToFocus('panel-due', { behavior: 'smooth', block: 'start' }))

    await flushRaf()

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(scrollSpy.mock.calls[0]?.[0]).toMatchObject({ behavior: 'smooth', block: 'start' })
  })

  it('downgrades smooth → auto under prefers-reduced-motion', async () => {
    seedElementById('panel-due')

    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    renderHook(() => useScrollToFocus('panel-due', { behavior: 'smooth', block: 'start' }))

    await flushRaf()

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(scrollSpy.mock.calls[0]?.[0]).toMatchObject({ behavior: 'auto', block: 'start' })

    window.matchMedia = originalMatchMedia
  })

  it('uses a custom resolveElement resolver when provided', async () => {
    const block = seedElementByAttr('data-block-id', 'BLOCK_Y')
    const resolveElement = vi.fn((id: string) => document.querySelector(`[data-block-id="${id}"]`))

    renderHook(() => useScrollToFocus('BLOCK_Y', { block: 'nearest', resolveElement }))

    await flushRaf()

    expect(resolveElement).toHaveBeenCalledWith('BLOCK_Y')
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    // Confirm the spy was called on the resolved element specifically.
    expect(scrollSpy.mock.contexts[0]).toBe(block)
  })

  it('invokes onComplete after a successful scroll', async () => {
    seedElementById('panel-done')
    const onComplete = vi.fn()

    renderHook(() => useScrollToFocus('panel-done', { block: 'start', onComplete }))

    await flushRaf()

    expect(scrollSpy).toHaveBeenCalledTimes(1)
    expect(onComplete).toHaveBeenCalledWith('panel-done')
  })

  it('invokes onComplete even when the element is not found', async () => {
    const onComplete = vi.fn()

    renderHook(() => useScrollToFocus('missing-id', { onComplete }))

    await flushRaf()

    expect(scrollSpy).not.toHaveBeenCalled()
    expect(onComplete).toHaveBeenCalledWith('missing-id')
  })

  it('cancels the pending requestAnimationFrame on unmount', async () => {
    seedElementById('panel-due')
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame')
    const onComplete = vi.fn()

    const { unmount } = renderHook(() => useScrollToFocus('panel-due', { onComplete }))
    unmount()

    expect(cancelSpy).toHaveBeenCalled()

    // Drain the rAF tick to confirm the cancelled callback never fired.
    await flushRaf()
    expect(scrollSpy).not.toHaveBeenCalled()
    expect(onComplete).not.toHaveBeenCalled()

    cancelSpy.mockRestore()
  })

  it('scrolls again when content that loads later moves the target, until the user acts', async () => {
    const el = seedElementById('late')
    let top = 100
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top, 10, 10))
    renderHook(() => useScrollToFocus('late', { block: 'start' }))
    await flushRaf()
    await flushRaf()
    expect(scrollSpy).toHaveBeenCalledTimes(1)

    top = 400
    await flushRaf()
    await flushRaf()
    expect(scrollSpy).toHaveBeenCalledTimes(2)

    window.dispatchEvent(new Event('wheel'))
    top = 700
    await flushRaf()
    await flushRaf()
    expect(scrollSpy).toHaveBeenCalledTimes(2)
  })

  it('a wheel during a smooth scroll stops it where it is', async () => {
    const scroller = document.createElement('div')
    scroller.dataset['slot'] = 'scroll-area-viewport'
    const scrollTo = vi.fn()
    Object.assign(scroller, { scrollTo })
    document.body.append(scroller)
    scroller.append(seedElementById('gliding'))
    renderHook(() => useScrollToFocus('gliding', { behavior: 'smooth' }))
    await flushRaf()
    scroller.scrollTop = 120
    expect(scrollTo).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('wheel'))
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 120, behavior: 'instant' })
    scroller.remove()
  })

  it('scrolls with no options at all', async () => {
    seedElementById('plain')
    renderHook(() => useScrollToFocus('plain'))
    await flushRaf()
    expect(scrollSpy.mock.calls[0]?.[0]).toStrictEqual({})
  })

  it('scrolls once to a target that is drawn later', async () => {
    renderHook(() => useScrollToFocus('drawn-later'))
    await flushRaf()
    seedElementById('drawn-later')
    await flushRaf()
    await flushRaf()
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('does not take its own scroll for content that moved the target', async () => {
    const viewport = seedElementByAttr('data-slot', 'scroll-area-viewport')
    const el = document.createElement('div')
    el.id = 'in-viewport'
    viewport.append(el)
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 400 - viewport.scrollTop, 10, 10),
    )
    scrollSpy.mockImplementation(() => {
      viewport.scrollTop = 300
    })
    renderHook(() => useScrollToFocus('in-viewport'))
    await flushRaf()
    await flushRaf()
    await flushRaf()
    expect(viewport.scrollTop).toBe(300)
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('stops following on unmount', async () => {
    const el = seedElementById('left')
    let top = 100
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top, 10, 10))
    const { unmount } = renderHook(() => useScrollToFocus('left'))
    await flushRaf()
    unmount()
    top = 400
    await flushRaf()
    await flushRaf()
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('follows for LOADING_FRAMES, then leaves the page alone', () => {
    vi.useFakeTimers()
    try {
      const el = seedElementById('slow')
      let top = 100
      vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top, 10, 10))
      const listen = vi.spyOn(window, 'addEventListener')
      const cancel = vi.spyOn(window, 'cancelAnimationFrame')
      renderHook(() => useScrollToFocus('slow'))
      for (let frame = 1; frame < LOADING_FRAMES; frame++) vi.advanceTimersToNextFrame()
      expect(listen).toHaveBeenCalledWith('wheel', expect.any(Function), {
        capture: true,
        passive: true,
      })
      top = 400
      vi.advanceTimersToNextFrame()
      expect(scrollSpy).toHaveBeenCalledTimes(2)

      top = 700
      vi.advanceTimersToNextFrame()
      vi.advanceTimersToNextFrame()
      expect(scrollSpy).toHaveBeenCalledTimes(2)

      // It listens no longer.
      cancel.mockClear()
      window.dispatchEvent(new Event('wheel'))
      expect(cancel).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })
})
