/**
 * What a switch of mode keeps of the scroll: the block at the top of the
 * scroller, and how far it starts below that top. The boxes are given here;
 * `e2e/page-mode-switch-seamless.spec.ts` has the real ones.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  holdScroll,
  placeOf,
  placeToKeep,
  placeToOpen,
  restoreScrollPlace,
  scrollPlace,
} from '@/editor/page-mode/page-mode-switch'

afterEach(() => {
  document.body.innerHTML = ''
})

/** The scroller, its top at 50, with the page in it. */
function scroller(rows: string): HTMLElement {
  document.body.innerHTML = `<main id="main-content" data-box="50 600"><div class="page-editor">${rows}</div></main>`
  for (const el of document.querySelectorAll<HTMLElement>('[data-box]')) {
    const [top = 0, bottom = 0] = (el.dataset['box'] ?? '').split(' ').map(Number)
    el.getBoundingClientRect = () => new DOMRect(0, top, 300, bottom - top)
  }
  return document.getElementById('main-content') as HTMLElement
}

describe('scrollPlace', () => {
  it('is the first block that shows, where its text starts', () => {
    scroller(`
      <li data-block-id="ABOVE" data-box="0 40"></li>
      <li data-block-id="TOUCHES" data-box="40 50"></li>
      <li data-block-id="HEADING" data-box="50 90"><div class="sortable-block" data-box="62 90"></div></li>
      <li data-block-id="BELOW" data-box="90 120"></li>`)
    expect(scrollPlace()).toEqual({ blockId: 'HEADING', top: 12 })
  })

  it('is negative for a block whose start is scrolled above the top', () => {
    scroller('<div data-page-block-id="LONG" data-box="20 200"></div>')
    expect(scrollPlace()).toEqual({ blockId: 'LONG', top: -30 })
  })

  it('is none with every block above the top, and none outside the app’s scroller', () => {
    scroller('<li data-block-id="ABOVE" data-box="0 40"></li>')
    expect(scrollPlace()).toBeNull()
    document.body.innerHTML = '<div class="page-editor"><li data-block-id="A"></li></div>'
    expect(scrollPlace()).toBeNull()
  })
})

describe('placeToKeep', () => {
  it('is the block at the top once the page is scrolled, and none at its top, where the title is to stay', () => {
    const box = scroller('<li data-block-id="A" data-box="60 90"></li>')
    expect(placeToKeep()).toBeNull()
    box.scrollTop = 40
    expect(placeToKeep()).toEqual({ blockId: 'A', top: 10 })
  })
})

describe('placeToOpen', () => {
  const asked = { blockId: 'ASKED', top: 3 }

  it('is where the tree still shown is scrolled to by now', () => {
    const box = scroller(
      '<div data-slot="mode-swap-outgoing"><li data-block-id="NOW" data-box="60 90"></li></div>',
    )
    box.scrollTop = 40
    expect(placeToOpen(asked)).toEqual({ blockId: 'NOW', top: 10 })
    box.scrollTop = 0
    expect(placeToOpen(asked)).toBeNull()
  })

  it('is the block at the top of a zoomed tree with nothing scrolled, as page mode shows the page', () => {
    scroller(
      '<div data-slot="mode-swap-outgoing"><a data-zoom-crumb="Z"></a><li data-block-id="Z" data-box="60 90"></li></div>',
    )
    expect(placeToOpen(asked)).toEqual({ blockId: 'Z', top: 10 })
  })

  it('is the place asked for where page mode takes over from no tree', () => {
    scroller('<div data-page-block-id="A" data-box="60 90"></div>').scrollTop = 40
    expect(placeToOpen(asked)).toBe(asked)
  })
})

describe('a journal day in the place', () => {
  const days = `
    <section id="journal-2026-03-02" data-box="-300 30"></section>
    <section id="journal-2026-03-01" data-box="30 330"></section>`

  it('is the day at the top, with no block where none shows', () => {
    scroller(days)
    const day = { id: 'journal-2026-03-01', top: -20 }
    expect(scrollPlace()).toEqual({ blockId: null, top: -20, day })
  })

  it('is scrolled to while its block is not drawn', () => {
    const box = scroller(days)
    box.scrollTop = 100
    holdScroll({ blockId: 'GONE', top: 5, day: { id: 'journal-2026-03-01', top: 15 } }, 700)()
    // 30 on screen, 20 above the scroller's top at 50, and 15 below it before.
    expect(box.scrollTop).toBe(65)
  })
})

describe('holdScroll', () => {
  it('ends the hold before it, so that one’s end does not let the browser anchor under this one', () => {
    const box = scroller('')
    const ended = vi.fn()
    const stopFirst = holdScroll(null, 100, ended)
    const stop = holdScroll(null, 200)
    expect(ended).toHaveBeenCalledOnce()

    stopFirst()
    expect(box.style.getPropertyValue('overflow-anchor')).toBe('none')
    stop()
    expect(box.style.getPropertyValue('overflow-anchor')).toBe('')
  })
})

describe('holdScroll on the way to page mode', () => {
  it('keeps the block page mode draws where it was as a picture above it grows, until a wheel turns', () => {
    vi.useFakeTimers()
    try {
      const box = scroller(`
        <li data-block-id="A" data-box="60 100"></li>
        <div data-page-block-id="A" data-box="200 240"></div>`)
      const row = document.querySelector('[data-page-block-id]') as HTMLElement
      let above = 200
      row.getBoundingClientRect = () => new DOMRect(0, above - box.scrollTop, 300, 40)
      holdScroll({ blockId: 'A', top: 12 }, null, undefined, 'page')
      expect(box.scrollTop).toBe(138)

      above += 300
      vi.advanceTimersToNextFrame()
      expect(box.scrollTop).toBe(438)

      window.dispatchEvent(new Event('wheel'))
      above += 300
      vi.advanceTimersToNextFrame()
      expect(box.scrollTop).toBe(438)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays put while page mode does not draw the block', () => {
    const box = scroller('<li data-block-id="A" data-box="200 240"></li>')
    box.scrollTop = 100
    holdScroll({ blockId: 'A', top: 12 }, null, undefined, 'page')()
    expect(box.scrollTop).toBe(100)
  })
})

describe('placeOf', () => {
  it('is where a block starts, and none for one that starts out of view', () => {
    scroller(`
      <li data-block-id="CUT" data-box="20 200"></li>
      <li data-block-id="IN" data-box="200 240"></li>`)
    const box = document.getElementById('main-content') as HTMLElement
    Object.defineProperty(box, 'clientHeight', { value: 550 })
    expect(placeOf('IN')).toEqual({ blockId: 'IN', top: 150 })
    expect(placeOf('CUT')).toBeNull()
    expect(placeOf('ELSEWHERE')).toBeNull()
  })
})

describe('restoreScrollPlace', () => {
  /** Change what `row` draws, and let whoever watches it hear. */
  async function redraw(row: HTMLElement): Promise<void> {
    row.append(document.createElement('div'))
    await Promise.resolve()
  }

  it('scrolls until the block, as the mode draws it, starts where it did', () => {
    const box = scroller(`
      <li data-block-id="A" data-box="0 40"></li>
      <div data-page-block-id="ABOVE" data-box="150 190"></div>
      <div data-page-block-id="A" data-box="200 240"></div>`)
    box.scrollTop = 100
    restoreScrollPlace({ blockId: 'A', top: 12 }, 'page')
    // It starts 150 below the top, and is to start 12 below it.
    expect(box.scrollTop).toBe(238)
  })

  it('with no mode named, scrolls to the block in the mode on screen', () => {
    const box = scroller(`
      <li data-block-id="A" data-box="60 100"></li>
      <li data-block-id="B" data-box="200 240"></li>`)
    box.scrollTop = 100
    restoreScrollPlace({ blockId: 'B', top: 12 })
    expect(box.scrollTop).toBe(238)
  })

  it('restores the place again once a placeholder draws its heading, rows above it grown too', async () => {
    const box = scroller('<li data-block-id="H" data-placeholder data-box="200 240"></li>')
    box.scrollTop = 100
    const again = vi.fn(() => expect(box.scrollTop).toBe(278))
    restoreScrollPlace({ blockId: 'H', top: 12 }, 'blocks', again)
    expect(box.scrollTop).toBe(238)
    expect(again).not.toHaveBeenCalled()

    // Scrolled, the row started 12 below the top, at 62: the rows above it grew by 16.
    const row = document.querySelector('li') as HTMLElement
    row.getBoundingClientRect = () => new DOMRect(0, 78, 300, 64)
    const drawn = document.createElement('div')
    drawn.className = 'sortable-block'
    drawn.getBoundingClientRect = () => new DOMRect(0, 78 + 24, 300, 40)
    row.append(drawn)
    await vi.waitFor(() => expect(box.scrollTop).toBe(238 + 16 + 24))
    expect(again).toHaveReturnedTimes(1)

    await redraw(row)
    expect(box.scrollTop).toBe(278)
  })

  it('leaves the scrolling to the reader once a block that was drawn already is in place', async () => {
    const box = scroller('<li data-block-id="A" data-box="200 240"></li>')
    restoreScrollPlace({ blockId: 'A', top: 12 }, 'blocks')
    expect(box.scrollTop).toBe(138)

    await redraw(document.querySelector('li') as HTMLElement)
    expect(box.scrollTop).toBe(138)
  })

  it('stays put when the mode does not draw the block', () => {
    const box = scroller('<li data-block-id="A" data-box="200 240"></li>')
    box.scrollTop = 100
    restoreScrollPlace({ blockId: 'A', top: 12 }, 'page')
    expect(box.scrollTop).toBe(100)
  })
})
