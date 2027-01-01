/**
 * usePdfZoom: what Ctrl + the wheel asks of the pdf.js viewer. The buttons, the keys and the
 * fingers are in `e2e/pdf-viewer-keys.spec.ts`.
 */

import { fireEvent, renderHook } from '@testing-library/react'
import type { PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { expect, it, vi } from 'vitest'

import { usePdfZoom } from '@/hooks/usePdfZoom'

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  TouchManager: class {
    destroy(): void {}
  },
}))

/** A viewer that rounds its scale to hundredths, as pdf.js does. */
function mount(active = true) {
  const container = document.createElement('div')
  const viewer = {
    container,
    currentScale: 1,
    updateScale: vi.fn(({ scaleFactor }: { scaleFactor: number }) => {
      viewer.currentScale = Math.round(viewer.currentScale * scaleFactor * 100) / 100
    }),
  }
  const { unmount } = renderHook(() =>
    usePdfZoom({ current: viewer as unknown as PDFViewer }, { current: container }, active),
  )
  return { container, viewer, unmount }
}

/** One wheel event, and whether the web view was left to act on it. */
function wheel(target: HTMLElement, deltaY: number, ctrlKey: boolean): boolean {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
  // The test DOM's own constructor drops it.
  Object.defineProperty(event, 'ctrlKey', { value: ctrlKey })
  return fireEvent(target, event)
}

it('adds up the small steps of a trackpad pinch, each less than pdf.js rounds to', () => {
  const { container, viewer } = mount()
  for (let i = 0; i < 100; i++) wheel(container, -0.4, true)
  expect(viewer.currentScale).toBeCloseTo(Math.exp(0.4), 1)
})

it('leaves the wheel without Ctrl, and one after it is gone, to the page', () => {
  const { container, viewer, unmount } = mount()
  expect(wheel(container, -100, false)).toBe(true)
  expect(wheel(container, -100, true)).toBe(false)
  expect(viewer.updateScale).toHaveBeenCalledOnce()
  unmount()
  wheel(container, -100, true)
  expect(viewer.updateScale).toHaveBeenCalledOnce()
})
