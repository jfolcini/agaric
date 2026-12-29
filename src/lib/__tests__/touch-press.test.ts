import { describe, expect, it } from 'vitest'

import { takesSidewaysDrag } from '@/lib/touch-press'

function element(style: string, scrollWidth = 100): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute('style', style)
  Object.defineProperty(el, 'clientWidth', { value: 100 })
  Object.defineProperty(el, 'scrollWidth', { value: scrollWidth })
  return el
}

describe('takesSidewaysDrag', () => {
  it.each([
    ['a wide scroller', 'overflow-x: auto', 300, true],
    ['one whose bar always shows', 'overflow-x: scroll', 300, true],
    ['a scroller its content fits', 'overflow-x: auto', 100, false],
    ['a clipped text', 'overflow-x: hidden', 300, false],
    ['a grip', 'touch-action: none', 100, true],
    ['a plain element', '', 100, false],
  ])('%s: %#', (_name, style, scrollWidth, takes) => {
    const el = element(style, scrollWidth)
    document.body.append(el)
    expect(takesSidewaysDrag(el)).toBe(takes)
    el.remove()
  })
})
