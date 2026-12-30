import { fireEvent, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'

let top = 100
const anchor = document.createElement('button')
anchor.getBoundingClientRect = () => new DOMRect(0, top, 10, 10)
const close = vi.fn()

const scrollTo = (next: number): void => {
  top = next
  fireEvent.scroll(document)
}

beforeEach(() => {
  top = 100
  close.mockClear()
})

describe('useCloseOnScroll', () => {
  it('closes once the anchor has moved more than a line, counted from where the menu opened', () => {
    renderHook(() => useCloseOnScroll({ current: anchor }, true, close))
    scrollTo(80)
    scrollTo(68)
    expect(close).not.toHaveBeenCalled()
    scrollTo(67)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('hears nothing while closed, or without an anchor', () => {
    renderHook(() => useCloseOnScroll({ current: anchor }, false, close))
    renderHook(() => useCloseOnScroll(undefined, true, close))
    scrollTo(0)
    expect(close).not.toHaveBeenCalled()
  })

  it('ignores a scroll that leaves the anchor where it is, as in the menu’s own list', () => {
    renderHook(() => useCloseOnScroll({ current: anchor }, true, close))
    scrollTo(100)
    expect(close).not.toHaveBeenCalled()
  })
})
