import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { focusPart } from '@/hooks/window-parts'

const at = () => document.activeElement?.id

function show(html: string): void {
  document.body.innerHTML = html
}

const SIDEBAR =
  '<div data-slot="sidebar-container"><button id="first" data-sidebar="menu-button"></button><button id="open" aria-current="page"></button><button id="other"></button></div>'
const PAGE =
  '<main data-slot="sidebar-inset"><button id="header"></button><div id="main-content" tabindex="-1"><input id="field" /></div></main>'
const PANE =
  '<aside data-slot="side-pane"><div id="pane" data-slot="scroll-area-viewport" tabindex="0"></div></aside>'

describe('focusPart', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    show('')
    vi.spyOn(Element.prototype, 'checkVisibility').mockImplementation(function (this: Element) {
      return !this.hasAttribute('hidden')
    })
  })

  it('goes round the parts there are, and back to where each was left', () => {
    show(SIDEBAR + PAGE + PANE)
    document.getElementById('field')?.focus()
    focusPart(1)
    expect(at()).toBe('pane')
    focusPart(1)
    expect(at()).toBe('open')
    document.getElementById('other')?.focus()
    focusPart(1)
    expect(at()).toBe('field')
    focusPart(-1)
    expect(at()).toBe('other')
    focusPart(-1)
    expect(at()).toBe('pane')
  })

  it('does not go back to a place left behind in the part since', () => {
    show(SIDEBAR + PAGE)
    document.getElementById('field')?.focus()
    focusPart(1)
    focusPart(1)
    expect(at()).toBe('field')
    document.getElementById('header')?.focus()
    document.getElementById('other')?.focus()
    focusPart(1)
    expect(at()).toBe('main-content')
  })

  it('takes the page itself where what had the focus is gone, and nothing where it is alone', () => {
    show(SIDEBAR + PAGE)
    document.getElementById('header')?.focus()
    focusPart(1)
    expect(at()).toBe('open')
    document.getElementById('header')?.remove()
    focusPart(1)
    expect(at()).toBe('main-content')

    show(PAGE)
    document.getElementById('header')?.focus()
    focusPart(1)
    expect(at()).toBe('header')
  })

  it('passes over a part that is hidden, as the sidebar is in Focus mode', () => {
    show(SIDEBAR.replace('<div', '<div hidden') + PAGE + PANE)
    document.getElementById('field')?.focus()
    focusPart(1)
    expect(at()).toBe('pane')
    focusPart(1)
    expect(at()).toBe('field')
  })

  it('stays where it is while a dialog is open', () => {
    show(`${SIDEBAR}${PAGE}<div role="dialog" data-state="open"><button id="in"></button></div>`)
    document.getElementById('in')?.focus()
    focusPart(1)
    expect(at()).toBe('in')
  })

  it('puts the caret behind the text of a page title', () => {
    const title =
      '<h1><div id="title" role="textbox" contenteditable="true" tabindex="0">Plan</div></h1>'
    show(SIDEBAR + PAGE.replace('<input id="field" />', title))
    document.getElementById('title')?.focus()
    focusPart(1)
    document.getSelection()?.collapse(document.body, 0)
    focusPart(1)
    expect(at()).toBe('title')
    const { anchorNode, anchorOffset } = document.getSelection() as Selection
    expect([anchorNode, anchorOffset]).toEqual([document.getElementById('title'), 1])
  })
})
