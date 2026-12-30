import { afterEach, describe, expect, it, vi } from 'vitest'

import { focusTitleAbove, onLastLine } from '@/lib/page-title-focus'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const find = (selector: string) => document.querySelector(selector) as HTMLElement

describe('focusTitleAbove', () => {
  const TITLE = '<header><h1><div role="textbox" tabindex="0">Garden</div></h1></header>'

  it('puts the caret behind the title of the page the editor is in', () => {
    document.body.innerHTML = `${TITLE}<div class="page-editor"><p id="editor"></p></div>`
    expect(focusTitleAbove(find('#editor'))).toBe(true)
    expect(find('[role="textbox"]')).toHaveFocus()
    expect(window.getSelection()?.anchorNode).toBe(find('[role="textbox"]'))
    expect(window.getSelection()?.anchorOffset).toBe(1)
  })

  it('is false in a journal day, which has no title to go to', () => {
    document.body.innerHTML = `${TITLE}<p id="editor"></p>`
    expect(focusTitleAbove(find('#editor'))).toBe(false)
    expect(find('[role="textbox"]')).not.toHaveFocus()
  })
})

describe('onLastLine', () => {
  it.each([
    ['on the first of two lines', { bottom: 40, height: 20 }, false],
    ['on the last', { bottom: 60, height: 20 }, true],
    ['in an empty field, whose caret has no box', { bottom: 0, height: 0 }, true],
  ])('%s', (_, caret, last) => {
    document.body.innerHTML = '<div id="field">Garden</div>'
    const field = find('#field')
    window.getSelection()?.selectAllChildren(field)
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ bottom: 62 } as DOMRect)
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(caret as DOMRect)
    expect(onLastLine(field)).toBe(last)
  })
})
