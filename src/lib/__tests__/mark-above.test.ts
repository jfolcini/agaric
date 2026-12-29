import { describe, expect, it } from 'vitest'

import { markAbove } from '../mark-above'

function pane(): { pane: HTMLElement; bars: HTMLElement[] } {
  document.body.innerHTML = '<main><section><i></i><i></i></section></main>'
  const bars = [...document.querySelectorAll<HTMLElement>('i')]
  return { pane: document.querySelector('main') as HTMLElement, bars }
}

describe('markAbove', () => {
  it('keeps the value on the ancestor until the cleanup runs', () => {
    const { pane: main, bars } = pane()
    const cleanup = markAbove('main', 'data-at', 'down')(bars[0] ?? null)
    expect(main.getAttribute('data-at')).toBe('down')
    cleanup?.()
    expect(main.hasAttribute('data-at')).toBe(false)
  })

  // Each day of the week view has a bar over its selected blocks.
  it('stays until the last of several elements is gone', () => {
    const { pane: main, bars } = pane()
    const marks = markAbove('main', 'data-bar')
    const [first, second] = bars.map((bar) => marks(bar))
    first?.()
    expect(main.getAttribute('data-bar')).toBe('')
    second?.()
    expect(main.hasAttribute('data-bar')).toBe(false)
  })

  it('does nothing without the ancestor, or as a ref that detaches', () => {
    const { pane: main, bars } = pane()
    expect(markAbove('header', 'data-bar')(bars[0] ?? null)).toBeUndefined()
    expect(markAbove('main', 'data-bar')(null)).toBeUndefined()
    expect(main.hasAttribute('data-bar')).toBe(false)
  })
})
