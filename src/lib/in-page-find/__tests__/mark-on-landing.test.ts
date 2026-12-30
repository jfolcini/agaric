import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clear, paint } from '@/lib/in-page-find/highlighter'
import { markOnLanding } from '@/lib/in-page-find/mark-on-landing'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

vi.mock('@/lib/in-page-find/highlighter', () => ({ clear: vi.fn(), paint: vi.fn() }))

function show(id: string, text: string): HTMLElement {
  const row = document.createElement('div')
  row.dataset['blockId'] = id
  row.textContent = text
  document.body.append(row)
  return row
}

const lastMarked = () =>
  vi
    .mocked(paint)
    .mock.lastCall?.[0].map(({ node, start, end }) => node.nodeValue?.slice(start, end))

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  useInPageFindStore.setState({ open: false })
})
afterEach(() => {
  vi.runAllTimers()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('markOnLanding', () => {
  it('marks the words once the block shows, again in its new text, for two seconds', () => {
    markOnLanding('B1', 'red roses')
    show('B2', 'red roses elsewhere')
    vi.advanceTimersByTime(1000)
    expect(paint).not.toHaveBeenCalled()

    const row = show('B1', 'Two Red roses')
    vi.advanceTimersByTime(100)
    expect(lastMarked()).toEqual(['Red roses'])
    row.textContent = 'edited: red roses, red roses'
    vi.advanceTimersByTime(100)
    expect(lastMarked()).toEqual(['red roses', 'red roses'])

    vi.advanceTimersByTime(1700)
    expect(clear).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300)
    expect(clear).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the marks to an open find bar', () => {
    show('B1', 'red')
    markOnLanding('B1', 'red')
    vi.advanceTimersByTime(100)
    useInPageFindStore.setState({ open: true })
    vi.advanceTimersByTime(5000)
    expect(paint).toHaveBeenCalledTimes(1)
    expect(clear).not.toHaveBeenCalled()
  })

  it('gives up on a block that never shows', () => {
    markOnLanding('B1', 'red')
    vi.advanceTimersByTime(5100)
    expect(vi.getTimerCount()).toBe(0)
    expect(clear).not.toHaveBeenCalled()
  })

  it('a second landing takes the first one’s place', () => {
    show('B1', 'red')
    show('B2', 'blue')
    markOnLanding('B1', 'red')
    vi.advanceTimersByTime(100)
    markOnLanding('B2', 'blue')
    expect(clear).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(100)
    expect(lastMarked()).toEqual(['blue'])
    expect(vi.getTimerCount()).toBe(1)
  })
})
