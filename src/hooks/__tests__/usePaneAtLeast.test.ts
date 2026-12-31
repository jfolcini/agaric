import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'

let resized: () => void
const disconnect = vi.fn()

/** The pane, `width` by `height`; its size changes with the returned function. */
function mountPane(width: number, height = 800) {
  const pane = document.createElement('div')
  pane.dataset['slot'] = 'main-content'
  let size = { width, height }
  Object.defineProperty(pane, 'clientWidth', { get: () => size.width })
  Object.defineProperty(pane, 'clientHeight', { get: () => size.height })
  document.body.append(pane)
  return {
    pane,
    resize: (next: { width: number; height: number }) => {
      size = next
      act(() => resized())
    },
  }
}

beforeEach(() => {
  resized = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe() {
        resized = this.callback
      }
      disconnect = disconnect
    },
  )
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('usePaneAtLeast', () => {
  it.each([
    [1199, false],
    [1200, true],
  ])('reads a pane of %i px as it mounts', (width, wide) => {
    mountPane(width)
    const reads: boolean[] = []
    renderHook(() => reads.push(usePaneAtLeast(1200)))
    expect(reads.at(-1)).toBe(wide)
  })

  it.each([true, false])('is %s with no pane, where the caller says so', (unmeasured) => {
    const { result } = renderHook(() => usePaneAtLeast(1200, unmeasured))
    expect(result.current).toBe(unmeasured)
  })

  it('follows the pane, and keeps its height on it', () => {
    const { pane, resize } = mountPane(1300, 800)
    const { result } = renderHook(() => usePaneAtLeast(1200))
    expect(pane.style.getPropertyValue('--pane-height')).toBe('800px')

    resize({ width: 700, height: 640 })
    expect(result.current).toBe(false)
    expect(pane.style.getPropertyValue('--pane-height')).toBe('640px')
  })

  it('answers for the width it is asked about', () => {
    mountPane(1000)
    const { result, rerender } = renderHook(({ width }) => usePaneAtLeast(width), {
      initialProps: { width: 1200 },
    })
    expect(result.current).toBe(false)
    rerender({ width: 900 })
    expect(result.current).toBe(true)
  })

  it('is false with no pane, and stops watching when it unmounts', () => {
    expect(renderHook(() => usePaneAtLeast(1200)).result.current).toBe(false)
    mountPane(1300)
    renderHook(() => usePaneAtLeast(1200)).unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})
