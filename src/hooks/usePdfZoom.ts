/**
 * usePdfZoom — sizes the pages of the pdf.js viewer in `container`: a step with `zoomBy`, back to
 * the width of the reader with `fitWidth`, and about the pointer or the fingers with Ctrl/⌘ + the
 * wheel, a trackpad pinch and a two-finger pinch.
 */

import { TouchManager } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { type RefObject, useCallback, useEffect, useRef } from 'react'

import { wheelZoomFactor } from '@/hooks/useZoomPan'

/** The pages stretch at once and are drawn sharp this long after the last step, as in pdf.js's own app. */
const REDRAW_DELAY = 400

export function usePdfZoom(
  viewerRef: RefObject<PDFViewer | null>,
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
): { zoomBy: (steps: 1 | -1) => void; fitWidth: () => void } {
  // The scale asked for. pdf.js rounds its own to hundredths, which would swallow a slow pinch.
  const wanted = useRef(0)

  const zoomAbout = useCallback(
    (x: number, y: number, factor: number, pan: [number, number] = [0, 0]) => {
      const viewer = viewerRef.current
      if (!viewer) return
      const box = viewer.container.getBoundingClientRect()
      const scale = viewer.currentScale
      const from = Math.abs(wanted.current - scale) < 0.01 ? wanted.current : scale
      wanted.current = from * factor
      viewer.updateScale({
        scaleFactor: wanted.current / scale,
        // pdf.js takes the container's own corner for the window's.
        origin: [x - box.left, y - box.top],
        pan,
        drawingDelay: REDRAW_DELAY,
      })
    },
    [viewerRef],
  )

  // Listeners of its own, not JSX props: React's wheel listener is passive, so
  // `preventDefault()` there would leave the web view zooming the whole app.
  useEffect(() => {
    const container = containerRef.current
    if (!active || !container) return
    const listening = new AbortController()
    const { signal } = listening
    container.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        zoomAbout(e.clientX, e.clientY, wheelZoomFactor(e))
      },
      { passive: false, signal },
    )
    const touch = new TouchManager({
      container,
      onPinching: ([x, y]: [number, number], before: number, now: number, dx: number, dy: number) =>
        zoomAbout(x, y, now / before, [dx, dy]),
      onPanning: (dx: number, dy: number) => viewerRef.current?.panBy(dx, dy),
      signal,
    })
    return () => {
      touch.destroy()
      listening.abort()
    }
  }, [active, containerRef, viewerRef, zoomAbout])

  const zoomBy = useCallback(
    (steps: 1 | -1) => viewerRef.current?.updateScale({ steps }),
    [viewerRef],
  )
  const fitWidth = useCallback(() => {
    if (viewerRef.current) viewerRef.current.currentScaleValue = 'page-width'
  }, [viewerRef])
  return { zoomBy, fitWidth }
}
