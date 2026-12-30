import { beforeEach, describe, expect, it } from 'vitest'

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
  beforeEach(() => show(''))

  it('goes round the parts there are, and back to where each was left', () => {
    show(SIDEBAR + PAGE + PANE)
    document.getElementById('field')?.focus()
    expect(focusPart(1)).toBe(true)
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

  it('takes the page itself where what had the focus is gone, and nothing where it is alone', () => {
    show(SIDEBAR + PAGE)
    document.getElementById('header')?.focus()
    focusPart(1)
    expect(at()).toBe('open')
    document.getElementById('header')?.remove()
    focusPart(1)
    expect(at()).toBe('main-content')

    show(PAGE)
    expect(focusPart(1)).toBe(false)
  })
})
