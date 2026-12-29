import { afterEach, describe, expect, it, vi } from 'vitest'

import { pinnedToolbarCover, uncoverCursor } from '@/components/FormattingToolbar/pinned-toolbar'
import { setActiveEditor } from '@/editor/active-editor'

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

describe('uncoverCursor', () => {
  /** An editor whose cursor is `up` px above the window's foot. */
  function cursorAt(up: number, hasFocus = true) {
    const dispatch = vi.fn()
    const top = window.innerHeight - up
    setActiveEditor({
      view: {
        hasFocus: () => hasFocus,
        coordsAtPos: () => ({ top, bottom: top + 20 }),
        state: { selection: { head: 1 }, tr: { scrollIntoView: () => 'scrolled' } },
        dispatch,
      },
    } as never)
    return dispatch
  }
  afterEach(() => setActiveEditor(null))

  it('scrolls a cursor under the message into view', () => {
    layOut(BAR + message('bottom'))
    const dispatch = cursorAt(80)
    uncoverCursor()
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('scrolled')
  })

  it.each([
    ['above the message', 131, true, BAR],
    ['scrolled away below the window', -1, true, BAR],
    ['of an editor not being written in', 80, false, BAR],
    ['of a desktop, which pins no toolbar', 80, true, ''],
  ])('leaves a cursor %s where it is', (_, up, hasFocus, bar) => {
    layOut(bar + message('bottom'))
    const dispatch = cursorAt(up, hasFocus)
    uncoverCursor()
    expect(dispatch).not.toHaveBeenCalled()
  })
})
