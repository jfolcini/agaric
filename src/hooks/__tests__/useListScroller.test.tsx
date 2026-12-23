/** Where a virtual list starts in the scroll area it stands in. */

import { act, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useListScroller } from '@/hooks/useListScroller'

/** The observers still observing, by the element each observes. */
const observing = new Map<Element, () => void>()

class FakeResizeObserver {
  private readonly callback: () => void
  constructor(callback: () => void) {
    this.callback = callback
  }
  observe(el: Element) {
    observing.set(el, this.callback)
  }
  disconnect() {
    for (const [el, callback] of observing) if (callback === this.callback) observing.delete(el)
  }
}

beforeEach(() => {
  observing.clear()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => vi.unstubAllGlobals())

function placeAt(el: Element, top: number): void {
  el.getBoundingClientRect = () => ({ top }) as DOMRect
}

describe('useListScroller', () => {
  it('measures the list from the top of the scroll area around it, and again when what is above it grows', () => {
    render(
      <ScrollArea>
        <ul />
      </ScrollArea>,
    )
    const list = screen.getByRole('list')
    const scroller = list.closest('[data-slot="scroll-area-viewport"]') as HTMLElement
    placeAt(scroller, 50)
    scroller.scrollTop = 30
    placeAt(list, 90.4)
    const { result, unmount } = renderHook(() => useListScroller())
    act(() => result.current.setListEl(list))
    expect(result.current.scrollParentRef.current).toBe(scroller)
    expect(result.current.scrollMargin).toBe(70)

    placeAt(list, 190)
    act(() => observing.get(scroller.firstElementChild as Element)?.())
    expect(result.current.scrollMargin).toBe(170)

    unmount()
    expect(observing.size).toBe(0)
  })

  it('has no scroller where no scroll area is around the list', () => {
    const { result } = renderHook(() => useListScroller())
    act(() => result.current.setListEl(document.createElement('ul')))
    expect(result.current.scrollParentRef.current).toBeNull()
    expect(result.current.scrollMargin).toBe(0)
  })
})
