/** Which row PageUp / PageDown lands on; `e2e/editor-keyboard-6537.spec.ts` drives the real scroll. */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { scrollPage } from '@/components/block-tree/page-step'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const rect = (el: Element, top: number, bottom: number) =>
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 100, bottom - top))

/** Rows a, b, c in a scroller 0 to 400 high; `under` is what is drawn at the caret's height. */
function setup({ scrolls = true, under = '' } = {}) {
  document.body.innerHTML = `
    <div id="scroller" style="overflow-y: auto">
      <ul><li data-block-id="a"><p id="editor"></p></li><li data-block-id="b"></li>
      <li data-block-id="c"><span id="in-c"></span></li></ul>
      <li data-block-id="other"></li><section id="references"></section>
    </div>`
  const find = (selector: string) => document.querySelector(selector) as HTMLElement
  const scroller = find('#scroller')
  rect(scroller, 0, 400)
  let scrollTop = 1000
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (to: number) => {
      if (scrolls) scrollTop = to
    },
  })
  const elementsFromPoint = vi.fn(() => (under === '' ? [] : [find(under)]))
  Object.assign(document, { elementsFromPoint })
  const page = (direction: 1 | -1, y = 50) =>
    scrollPage(find('#editor'), { x: 10, y }, direction, ['a', 'b', 'c'])
  return { page, scroller, find, elementsFromPoint }
}

describe('scrollPage', () => {
  it('scrolls a page less what stays in view, and takes the row at the caret’s height', () => {
    const { page, scroller } = setup({ under: '#in-c' })
    expect(page(1)).toBe('c')
    expect(scroller.scrollTop).toBe(1320)
    page(-1)
    expect(scroller.scrollTop).toBe(1000)
  })

  it('reads a caret scrolled out of view at the nearest edge of the view', () => {
    const { page, elementsFromPoint } = setup({ under: '#in-c' })
    page(1, -900)
    page(1, 900)
    expect(elementsFromPoint.mock.calls).toEqual([
      [10, 1],
      [10, 399],
    ])
  })

  it('goes to the first or last row where the page does not scroll further', () => {
    const { page } = setup({ scrolls: false, under: '#in-c' })
    expect(page(-1)).toBe('a')
    expect(page(1)).toBe('c')
  })

  it('takes no row of another list, and past the text the last row only while it shows', () => {
    expect(setup({ under: 'li[data-block-id="other"]' }).page(1)).toBeNull()

    const { page, find } = setup({ under: '#references' })
    rect(find('li[data-block-id="c"]'), -40, -10)
    expect(page(1)).toBeNull()
    rect(find('li[data-block-id="c"]'), -10, 20)
    expect(page(1)).toBe('c')
  })
})
