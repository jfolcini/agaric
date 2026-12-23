import { afterEach, describe, expect, it, vi } from 'vitest'

import { pinnedToolbarCover } from '@/components/FormattingToolbar/pinned-toolbar'

/** jsdom lays nothing out: the toolbar is 45 px at the window's foot, a row of chips 24 px. */
function layOut(html: string): void {
  document.body.innerHTML = html
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.formatting-toolbar')) return new DOMRect(0, window.innerHeight - 45, 400, 45)
    if (this.matches('.block-metadata-row')) return new DOMRect(0, 0, 400, 24)
    return new DOMRect()
  })
}

const BAR = '<div class="formatting-toolbar" data-pinned="true"></div>'
const CHIPS = '<div class="block-metadata-row"></div>'

/** The cursor in the text of the first `p`. */
const placeCursor = () =>
  window.getSelection()?.collapse(document.querySelector('p')?.firstChild ?? null, 1)

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('pinnedToolbarCover', () => {
  it.each([
    ['block mode', `<li data-block-id="B1"><p>task</p>${CHIPS}</li>`],
    ['page mode', `<div data-page-block-id="B1"><p>task</p>${CHIPS}</div>`],
  ])('is the toolbar and the chips under the edited block in %s', (_mode, block) => {
    layOut(block + BAR)
    placeCursor()
    expect(pinnedToolbarCover()).toBe(45 + 24)
  })

  it('leaves out the chips of another block', () => {
    layOut(`<li data-block-id="B1"><p>text</p></li><li data-block-id="B2">${CHIPS}</li>${BAR}`)
    placeCursor()
    expect(pinnedToolbarCover()).toBe(45)
  })

  it('is the toolbar alone while the cursor is nowhere', () => {
    layOut(`<li data-block-id="B1"><p>task</p>${CHIPS}</li>${BAR}`)
    window.getSelection()?.removeAllRanges()
    expect(pinnedToolbarCover()).toBe(45)
  })

  it('is 0 without a pinned toolbar', () => {
    layOut(`<li data-block-id="B1"><p>task</p>${CHIPS}</li>`)
    placeCursor()
    expect(pinnedToolbarCover()).toBe(0)
  })
})
