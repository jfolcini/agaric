import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'

import { followReading } from '@/lib/speech/follow-reading'

/** A row of block `id` whose top lies at `top` px of the window; returns what scrolls to it. */
function row(id: string, top: number, attribute = 'data-block-id'): Mock {
  const el = document.createElement('div')
  el.setAttribute(attribute, id)
  el.getBoundingClientRect = () => new DOMRect(0, top, 100, 20)
  const scrollTo = vi.fn()
  el.scrollIntoView = scrollTo
  document.body.append(el)
  return scrollTo
}

beforeEach(() => {
  document.body.replaceChildren()
  vi.stubGlobal('innerHeight', 600)
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('followReading', () => {
  it.each(['data-block-id', 'data-page-block-id'])(
    'brings the next block into view, by its %s',
    (attribute) => {
      row('A', 580, attribute)
      const next = row('B', 600, attribute)
      followReading('B', 'A')
      vi.runAllTimers()
      expect(next).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' })
    },
  )

  it('starts at the first block wherever the page is', () => {
    const first = row('A', -900)
    followReading('A', null)
    vi.runAllTimers()
    expect(first).toHaveBeenCalledOnce()
  })

  it('leaves a later jump to the row no room for the message', () => {
    const room: string[] = []
    row('A', 700).mockImplementation(function (this: HTMLElement) {
      room.push(this.style.scrollMarginBottom)
    })
    followReading('A', null)
    vi.runAllTimers()
    document.querySelector('[data-block-id="A"]')?.scrollIntoView()
    expect(room).toEqual(['0px', ''])
  })

  it.each([600, -20])('leaves a reader who scrolled away from the last block, at %i', (top) => {
    row('A', top)
    const next = row('B', top + 20)
    followReading('B', 'A')
    vi.runAllTimers()
    expect(next).not.toHaveBeenCalled()
  })

  it('stays away over a folded section too, whose blocks have no row', () => {
    row('A', -20)
    const last = followReading('folded', 'A')
    expect(last).toBe('A')
    const next = row('B', 0)
    expect(followReading('B', last)).toBe('B')
    vi.runAllTimers()
    expect(next).not.toHaveBeenCalled()
  })

  it('does not scroll again for the next sentence of the same block', () => {
    const same = row('A', 100)
    followReading('A', 'A')
    vi.runAllTimers()
    expect(same).not.toHaveBeenCalled()
  })
})
