import { afterEach, describe, expect, it, vi } from 'vitest'

import { caretRoom, pinnedToolbarCover, viewToolbarCover } from '@/lib/toolbar-cover'

/**
 * jsdom lays nothing out: the toolbar is 45 px at the window's foot, a row of chips 24 px, and a
 * message 50 px, 60 px up from the foot.
 */
function layOut(html: string): void {
  document.body.innerHTML = html
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.formatting-toolbar')) return new DOMRect(0, window.innerHeight - 45, 400, 45)
    if (this.matches('.block-metadata-row')) return new DOMRect(0, 0, 400, 24)
    if (this.matches('[data-sonner-toaster]'))
      return new DOMRect(0, window.innerHeight - 60, 400, 0)
    return new DOMRect()
  })
}

const BAR = '<div class="formatting-toolbar" data-pinned="true"></div>'
const message = (side: 'top' | 'bottom') =>
  `<ol data-sonner-toaster="" data-y-position="${side}"><li data-sonner-toast="" data-front="true"></li></ol>`
const CHIPS = '<div class="block-metadata-row"></div>'

/** The cursor in the text of the first `p`. */
const placeCursor = () =>
  window.getSelection()?.collapse(document.querySelector('p')?.firstChild ?? null, 1)

afterEach(() => {
  vi.restoreAllMocks()
  window.getSelection()?.removeAllRanges()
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

  it.each([
    [
      'block mode',
      '<li data-block-id="B1"><div class="ProseMirror" style="padding-bottom: 10px"><p>text</p></div></li>',
    ],
    ['page mode', '<div data-page-block-id="B1" style="padding-bottom: 10px"><p>text</p></div>'],
  ])('leaves the whole row clear, the room under its words too, in %s', (_mode, block) => {
    layOut(block + BAR)
    placeCursor()
    expect(pinnedToolbarCover()).toBe(45 + 10)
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

  it('reaches over a message at the foot, not one at the top', () => {
    layOut(BAR + message('bottom'))
    expect(pinnedToolbarCover()).toBe(60 + 50)
    layOut(BAR + message('top'))
    expect(pinnedToolbarCover()).toBe(45)
  })

  it('is 0 without a pinned toolbar', () => {
    layOut(`<li data-block-id="B1"><p>task</p>${CHIPS}</li>${message('bottom')}`)
    placeCursor()
    expect(pinnedToolbarCover()).toBe(0)
  })
})

describe('viewToolbarCover', () => {
  const inScroller = (bar: string) => `<div style="overflow-y: auto">${bar}</div>`

  it('is what the bar pinned at the top covers of what scrolls', () => {
    document.body.innerHTML = inScroller('<div class="formatting-toolbar"></div>')
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.matches('.formatting-toolbar')
        ? new DOMRect(0, 90, 400, 28)
        : new DOMRect(0, 80, 400, 600)
    })
    expect(viewToolbarCover()).toBe(38)
  })

  it('is 0 without a bar, and with the one pinned to the foot on touch', () => {
    expect(viewToolbarCover()).toBe(0)
    layOut(inScroller(BAR))
    expect(viewToolbarCover()).toBe(0)
  })
})

describe('caretRoom', () => {
  /** With a toolbar that covers `bar` px at the foot. */
  const room = (threshold: number, margin: number, bar = 0) => ({
    threshold: { top: threshold, bottom: bar + threshold },
    margin: { top: margin, bottom: bar + margin },
  })
  afterEach(() => document.documentElement.removeAttribute('data-pointer'))

  it('is kept while keys are pressed, and not from a press, which would move the line pressed', () => {
    expect(caretRoom()).toEqual(room(24, 48))
    document.documentElement.setAttribute('data-pointer', '')
    expect(caretRoom()).toEqual(room(0, 5))
  })
  it.each([
    [600, 24, 48],
    [118, 22.5, 22.5],
    [40, 0, 0],
  ])('fits a scroller of %i px with the toolbar at its foot', (height, threshold, margin) => {
    layOut(`<div style="overflow-y: auto">${BAR}</div>`)
    window.getSelection()?.removeAllRanges()
    vi.stubGlobal('innerHeight', height)
    expect(caretRoom()).toEqual(room(threshold, margin, 45))
    vi.unstubAllGlobals()
  })

  it('is a third of the window below in Focus mode, and never after a press', () => {
    vi.stubGlobal('innerHeight', 900)
    layOut('<div data-focus-mode="true"></div>')
    expect(caretRoom()).toEqual({
      threshold: { top: 24, bottom: 300 },
      margin: { top: 48, bottom: 300 },
    })
    document.documentElement.setAttribute('data-pointer', '')
    expect(caretRoom()).toEqual(room(0, 5))
    vi.unstubAllGlobals()
  })
})
