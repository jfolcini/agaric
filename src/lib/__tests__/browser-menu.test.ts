import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { stopContextMenu, withholdBrowserMenu } from '../browser-menu'

/** Whether a right click at 10, 10 on `selector` still opens the webview's menu. */
function opens(selector: string): boolean {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 10,
    clientY: 10,
  })
  document.querySelector(selector)?.dispatchEvent(event)
  return !event.defaultPrevented
}

/** Selects the paragraph's text, drawn from 0, 0 to `right`, 20. */
function select(right: number): void {
  const range = document.createRange()
  range.selectNodeContents(document.querySelector('p') as Element)
  range.getClientRects = () => [new DOMRect(0, 0, right, 20)] as unknown as DOMRectList
  vi.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
  } as unknown as Selection)
}

describe('withholdBrowserMenu', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<main><p>text</p><input /><textarea></textarea><a href="#x">link</a><img alt="" /><audio></audio></main>'
    document.addEventListener('contextmenu', withholdBrowserMenu)
  })
  afterEach(() => {
    document.removeEventListener('contextmenu', withholdBrowserMenu)
    vi.restoreAllMocks()
  })

  it.each(['main', 'p', 'a'])('keeps the menu away from %s', (selector) => {
    expect(opens(selector)).toBe(false)
  })

  it.each(['input', 'textarea', 'img', 'audio'])('leaves the menu to %s', (selector) => {
    expect(opens(selector)).toBe(true)
  })

  it('leaves the menu, with its Copy, to selected text under the pointer', () => {
    select(50)
    expect(opens('p')).toBe(true)
  })

  it('keeps the menu away beside selected text, where it holds Reload', () => {
    select(5)
    expect(opens('p')).toBe(false)
  })

  it('keeps the menu away from what stops the event before the document', () => {
    const paragraph = document.querySelector('p') as Element
    paragraph.addEventListener('contextmenu', (nativeEvent) =>
      stopContextMenu({
        nativeEvent,
        stopPropagation: () => nativeEvent.stopPropagation(),
      } as unknown as React.MouseEvent),
    )
    expect(opens('p')).toBe(false)
  })
})
