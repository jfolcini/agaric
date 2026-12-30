/**
 * useZoomPan — the zoom-and-pan surface shared by the image lightbox and the
 * diagram viewer.
 *
 * `zoom` is a scale factor and `pan` a CSS-px translation applied before it.
 * The zoomed element takes `style` and `setNode`; the element that receives
 * gestures takes `gestureHandlers` and `setGestureNode`: the area around it,
 * with the element laid out at its middle, so that a small one is no small target.
 * The wheel and two fingers zoom about the point they are on; keys and buttons
 * about the middle of the area.
 * Inputs: `+`/`=`, `-`/`_` and `0` (back to `minZoom`) on the window, arrow
 * keys pan while zoomed, the wheel zooms (or pans, with `wheel: 'pan'`, where
 * Ctrl/⌘ + wheel and a trackpad pinch zoom), one pointer drags while zoomed,
 * two pointers pinch, and a double tap zooms in where it lands, or back out.
 */

import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const ZOOM_STEP = 0.25
const MAX_ZOOM = 4
/** What a double tap zooms to, from the fitted view; at least the natural size. */
const DOUBLE_TAP_ZOOM = 2.5
/** The longest from one tap's end to the next's in a double tap, in ms, and the furthest, in CSS px. */
const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_SLOP = 30
/** How far a finger may move and still tap, in CSS px. */
const TAP_SLOP = 10
/** The shortest sideways stroke that turns to the next picture, in CSS px. */
const SWIPE_DISTANCE = 50
/** Pixels panned per arrow-key press while zoomed in. */
const PAN_KEY_STEP = 60

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/**
 * What one wheel event multiplies the zoom by. One notch of a mouse wheel is a single event of 100
 * or more, a trackpad pinch many small ones with Ctrl held, so a notch is held to a step. The graph
 * has the same in `wheelStep`, whose module brings d3.
 */
export function wheelZoomFactor(e: WheelEvent): number {
  return Math.exp(clamp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002), -0.2, 0.2))
}

interface Point {
  x: number
  y: number
}
interface View {
  zoom: number
  pan: Point
}
type Gesture =
  | { kind: 'drag'; from: Point; pan: Point }
  | { kind: 'pinch'; distance: number; from: Point; view: View }

const MIDDLE: Point = { x: 0, y: 0 }

const distance = ([a, b]: Point[]): number => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0)
const midpoint = ([a, b]: Point[]): Point =>
  a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : MIDDLE

/** `at`, a point of the window, counted from the middle of `area`. */
function fromMiddle(area: Element, at: Point): Point {
  const box = area.getBoundingClientRect()
  return { x: at.x - box.x - box.width / 2, y: at.y - box.y - box.height / 2 }
}

export interface ZoomPanOptions {
  /** Listen for keys only while the surface is on screen. */
  active: boolean
  /** Zoom and pan return to `minZoom` whenever this changes. */
  resetKey?: unknown
  minZoom?: number
  wheel?: 'zoom' | 'pan'
  /** Called for ArrowLeft/ArrowRight while not zoomed; return true when handled. */
  onUnzoomedArrow?: ((key: 'ArrowLeft' | 'ArrowRight') => boolean) | undefined
  /** Called for a finger's sideways stroke while not zoomed, with where its content goes. */
  onUnzoomedSwipe?: ((to: 'left' | 'right') => void) | undefined
}

export function useZoomPan({
  active,
  resetKey,
  minZoom = 1,
  wheel = 'zoom',
  onUnzoomedArrow,
  onUnzoomedSwipe,
}: ZoomPanOptions) {
  const nodeRef = useRef<HTMLElement | null>(null)
  const setNode = useCallback((el: HTMLElement | null) => {
    nodeRef.current = el
  }, [])
  // State, not a ref, so the wheel effect re-attaches exactly when the DOM node
  // changes: a Radix dialog that opens mounts its content in a second pass, so
  // an effect keyed on anything else can run before the node exists.
  const [gestureNode, setGestureNode] = useState<HTMLElement | null>(null)
  const [view, setView] = useState<View>({ zoom: minZoom, pan: MIDDLE })
  const { zoom, pan } = view
  const [dragging, setDragging] = useState(false)
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<Gesture | null>(null)
  /** Where the one finger of the current touch went down; null once it is no tap or stroke. */
  const touchFrom = useRef<Point | null>(null)
  const lastTap = useRef<(Point & { time: number }) | null>(null)
  // Not `>`: zooming in and out again can end a rounding error away.
  const zoomed = zoom - minZoom > 0.001

  // Keep the scaled node from leaving the view: at most half its growth past
  // `minZoom` in each axis. Layout size is unaffected by the CSS transform.
  const clampPan = useCallback(
    (p: Point, z: number): Point => {
      const el = nodeRef.current
      if (!el || z <= minZoom) return MIDDLE
      const maxX = (el.clientWidth * (z - minZoom)) / 2
      const maxY = (el.clientHeight * (z - minZoom)) / 2
      return { x: clamp(p.x, -maxX, maxX), y: clamp(p.y, -maxY, maxY) }
    },
    [minZoom],
  )
  /** `was` at `wanted`, as far as the range goes, with what was at `from` now at `to`. */
  const zoomAbout = useCallback(
    (was: View, wanted: number, from: Point, to = from): View => {
      const z = clamp(wanted, minZoom, MAX_ZOOM)
      const grown = z / was.zoom
      const moved = {
        x: to.x - (from.x - was.pan.x) * grown,
        y: to.y - (from.y - was.pan.y) * grown,
      }
      return { zoom: z, pan: clampPan(moved, z) }
    },
    [minZoom, clampPan],
  )

  const zoomTo = useCallback(
    (z: number) => setView((was) => zoomAbout(was, z, MIDDLE)),
    [zoomAbout],
  )
  const zoomBy = useCallback(
    (delta: number) => setView((was) => zoomAbout(was, was.zoom + delta, MIDDLE)),
    [zoomAbout],
  )
  const resetZoom = useCallback(() => setView({ zoom: minZoom, pan: MIDDLE }), [minZoom])
  const panTo = useCallback(
    (to: (pan: Point) => Point) =>
      setView((was) => ({ ...was, pan: clampPan(to(was.pan), was.zoom) })),
    [clampPan],
  )
  const panBy = useCallback(
    (dx: number, dy: number) => panTo((p) => ({ x: p.x + dx, y: p.y + dy })),
    [panTo],
  )

  // A layout effect, so new content or a new fit is never painted at the old zoom.
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- returns to the fitted view when the shown content or the fit changes; wheel, drag and keys drive it afterwards; see #4407
    resetZoom()
  }, [resetKey, active, resetZoom])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent): void => {
      const pans: Record<string, Point> = {
        ArrowLeft: { x: PAN_KEY_STEP, y: 0 },
        ArrowRight: { x: -PAN_KEY_STEP, y: 0 },
        ArrowUp: { x: 0, y: PAN_KEY_STEP },
        ArrowDown: { x: 0, y: -PAN_KEY_STEP },
      }
      const handled = (): boolean => {
        const step = pans[e.key]
        // Ctrl/⌘ with these keys is the interface zoom.
        const zoomKey = e.ctrlKey || e.metaKey ? null : e.key
        if (zoomKey === '+' || zoomKey === '=') zoomBy(ZOOM_STEP)
        else if (zoomKey === '-' || zoomKey === '_') zoomBy(-ZOOM_STEP)
        else if (zoomKey === '0') resetZoom()
        else if (zoomed && step) panBy(step.x, step.y)
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          return onUnzoomedArrow?.(e.key) ?? false
        } else return false
        return true
      }
      if (handled()) e.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, zoomed, zoomBy, resetZoom, panBy, onUnzoomedArrow])

  // A native non-passive listener, not JSX `onWheel`: React's root
  // wheel listener is passive, so `preventDefault()` there is a no-op.
  useEffect(() => {
    if (!gestureNode) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      if (wheel === 'pan' && !e.ctrlKey && !e.metaKey) panBy(-e.deltaX, -e.deltaY)
      else {
        const at = fromMiddle(gestureNode, { x: e.clientX, y: e.clientY })
        setView((was) => zoomAbout(was, was.zoom * wheelZoomFactor(e), at))
      }
    }
    gestureNode.addEventListener('wheel', onWheel, { passive: false })
    return () => gestureNode.removeEventListener('wheel', onWheel)
  }, [gestureNode, wheel, zoomAbout, panBy])

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      touchFrom.current =
        e.pointerType === 'touch' && pointers.current.size === 1
          ? { x: e.clientX, y: e.clientY }
          : null
      if (pointers.current.size === 2) {
        const fingers = [...pointers.current.values()]
        gesture.current = {
          kind: 'pinch',
          distance: distance(fingers),
          from: fromMiddle(e.currentTarget, midpoint(fingers)),
          view,
        }
      } else if (zoomed) {
        gesture.current = { kind: 'drag', from: { x: e.clientX, y: e.clientY }, pan: view.pan }
      } else return
      setDragging(true)
      e.preventDefault()
      e.currentTarget.setPointerCapture?.(e.pointerId)
    },
    [view, zoomed],
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!pointers.current.has(e.pointerId)) return
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const g = gesture.current
      if (g?.kind === 'pinch' && g.distance > 0) {
        const fingers = [...pointers.current.values()]
        const wanted = (g.view.zoom * distance(fingers)) / g.distance
        setView(zoomAbout(g.view, wanted, g.from, fromMiddle(e.currentTarget, midpoint(fingers))))
      } else if (g?.kind === 'drag') {
        const moved = { x: g.pan.x + e.clientX - g.from.x, y: g.pan.y + e.clientY - g.from.y }
        panTo(() => moved)
      }
    },
    [zoomAbout, panTo],
  )

  const endGesture = useCallback((e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (!gesture.current) return
    gesture.current = null
    setDragging(false)
    e.currentTarget.releasePointerCapture?.(e.pointerId)
  }, [])

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      endGesture(e)
      const from = touchFrom.current
      touchFrom.current = null
      if (from === null) return
      const at = { x: e.clientX, y: e.clientY }
      const dx = at.x - from.x
      const dy = at.y - from.y
      if (Math.hypot(dx, dy) > TAP_SLOP) {
        lastTap.current = null
        if (!zoomed && Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > 2 * Math.abs(dy)) {
          onUnzoomedSwipe?.(dx < 0 ? 'left' : 'right')
        }
        return
      }
      const before = lastTap.current
      const twice =
        before !== null &&
        e.timeStamp - before.time <= DOUBLE_TAP_MS &&
        distance([before, at]) <= DOUBLE_TAP_SLOP
      lastTap.current = twice ? null : { ...at, time: e.timeStamp }
      if (!twice) return
      if (zoomed) resetZoom()
      else {
        const spot = fromMiddle(e.currentTarget, at)
        setView((was) => zoomAbout(was, Math.max(1, minZoom * DOUBLE_TAP_ZOOM), spot))
      }
    },
    [endGesture, zoomed, onUnzoomedSwipe, resetZoom, zoomAbout, minZoom],
  )

  return {
    zoom,
    zoomed,
    canZoomIn: zoom < MAX_ZOOM,
    dragging,
    zoomBy,
    zoomTo,
    resetZoom,
    setNode,
    setGestureNode,
    style: { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` },
    gestureHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: endGesture,
    },
  }
}
