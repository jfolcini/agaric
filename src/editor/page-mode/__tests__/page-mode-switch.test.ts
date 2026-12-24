/**
 * What a switch of mode keeps of the scroll: the block at the top of the
 * scroller, and how far it starts below that top. The boxes are given here;
 * `e2e/page-mode-switch-seamless.spec.ts` has the real ones.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { restoreScrollPlace, scrollPlace } from '@/editor/page-mode/page-mode-switch'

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
