/**
 * Tests for useZoomPan — the surface the lightbox and the diagram
 * viewer share. The lightbox's own suite pins keys, buttons and wheel zoom;
 * these cover a fitted `minZoom`, wheel panning, and what fingers do: the pinch,
 * the double tap and the sideways stroke.
 */
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useZoomPan, type ZoomPanOptions } from '@/hooks/useZoomPan'

function Surface(props: Partial<ZoomPanOptions>): React.ReactElement {
  const { setNode, setGestureNode, style, gestureHandlers } = useZoomPan({
    active: true,
    ...props,
  })
  return (
    <div ref={setGestureNode} {...gestureHandlers} data-testid="area">
      <div ref={setNode} style={style} data-testid="surface" />
    </div>
  )
}

const transform = () => screen.getByTestId('surface').style.transform

function shown(): { x: number; y: number; zoom: number } {
  const [x, y, zoom] = [...transform().matchAll(/-?[\d.]+(?:e-?\d+)?/g)].map(Number)
  return { x: x ?? Number.NaN, y: y ?? Number.NaN, zoom: zoom ?? Number.NaN }
}

/** happy-dom's WheelEvent init drops the position and the modifier keys. */
function wheelAt(at: { x: number; y: number }, deltaY: number, ctrlKey = false): WheelEvent {
  const event = new WheelEvent('wheel', { deltaY, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: at.x },
    clientY: { value: at.y },
    ctrlKey: { value: ctrlKey },
  })
  return event
}

/** A 400 × 200 surface in the middle of an area that covers 100..900 × 50..450. */
function layOut(): HTMLElement {
  const surface = screen.getByTestId('surface')
  Object.defineProperty(surface, 'clientWidth', { value: 400 })
  Object.defineProperty(surface, 'clientHeight', { value: 200 })
  const area = screen.getByTestId('area')
  area.getBoundingClientRect = () => new DOMRect(100, 50, 800, 400)
  return area
}

/** One finger down at `from` and up at `to`, `after` ms into the test; React reads 0 as no time. */
function stroke(area: HTMLElement, from: { x: number; y: number }, to = from, after = 1): void {
  const finger = { pointerId: 1, pointerType: 'touch' }
  fireEvent.pointerDown(area, { ...finger, clientX: from.x, clientY: from.y })
  const up = createEvent.pointerUp(area, { ...finger, clientX: to.x, clientY: to.y })
  Object.defineProperty(up, 'timeStamp', { value: after })
  fireEvent(area, up)
}

/** The spot of the surface at `at`, in its own unscaled pixels from its middle. */
function spot(at: { x: number; y: number }): { x: number; y: number } {
  const { x, y, zoom } = shown()
  return { x: (at.x - 500 - x) / zoom, y: (at.y - 250 - y) / zoom }
}

describe('useZoomPan', () => {
  it('starts at minZoom and returns to it on 0', () => {
    render(<Surface minZoom={0.5} />)
    expect(transform()).toContain('scale(0.5)')
    fireEvent.keyDown(window, { key: '+' })
    expect(transform()).toContain('scale(0.75)')
    fireEvent.keyDown(window, { key: '0' })
    expect(transform()).toContain('scale(0.5)')
  })

  it('leaves Ctrl/⌘ with + - 0 to the interface zoom', () => {
    render(<Surface />)
    fireEvent.keyDown(window, { key: '=', ctrlKey: true })
    fireEvent.keyDown(window, { key: '+', metaKey: true })
    expect(transform()).toContain('scale(1)')
    fireEvent.keyDown(window, { key: '=' })
    fireEvent.keyDown(window, { key: '-', ctrlKey: true })
    fireEvent.keyDown(window, { key: '0', metaKey: true })
    expect(transform()).toContain('scale(1.25)')
  })

  it('pans on a plain wheel and zooms on Ctrl + wheel in pan mode', () => {
    render(<Surface wheel="pan" />)
    // The pan limit comes from the zoomed content; the wheel lands around it.
    const surface = screen.getByTestId('surface')
    Object.defineProperty(surface, 'clientWidth', { value: 400 })
    Object.defineProperty(surface, 'clientHeight', { value: 400 })
    const area = screen.getByTestId('area')
    fireEvent(area, wheelAt({ x: 0, y: 0 }, -10, true))
    expect(shown().zoom).toBeCloseTo(1.105, 3)
    fireEvent.wheel(area, { deltaY: 15, deltaX: 0 })
    expect(shown()).toMatchObject({ x: 0, y: -15 })
    expect(shown().zoom).toBeCloseTo(1.105, 3)
  })

  it('zooms by the ratio two pointers spread apart', () => {
    render(<Surface />)
    const area = screen.getByTestId('area')
    fireEvent.pointerDown(area, { pointerId: 1, clientX: 100, clientY: 0 })
    fireEvent.pointerDown(area, { pointerId: 2, clientX: 140, clientY: 0 })
    fireEvent.pointerMove(area, { pointerId: 2, clientX: 180, clientY: 0 })
    expect(transform()).toContain('scale(2)')
    fireEvent.pointerUp(area, { pointerId: 2 })
    fireEvent.pointerUp(area, { pointerId: 1 })
    expect(transform()).toContain('scale(2)')
  })

  it('keeps what the wheel is on, up to the last zoom and back to the fitted view', () => {
    render(<Surface />)
    const area = layOut()
    const at = { x: 620, y: 190 }
    for (let i = 0; i < 4; i++) fireEvent(area, wheelAt(at, -100))
    expect(shown().zoom).toBeCloseTo(Math.exp(0.8), 5)
    expect(spot(at).x).toBeCloseTo(120, 5)
    expect(spot(at).y).toBeCloseTo(-60, 5)
    for (let i = 0; i < 10; i++) fireEvent(area, wheelAt(at, -100))
    expect(shown().zoom).toBe(4)
    expect(spot(at).x).toBeCloseTo(120, 5)
    for (let i = 0; i < 20; i++) fireEvent(area, wheelAt(at, 100))
    expect(shown()).toEqual({ x: 0, y: 0, zoom: 1 })
  })

  it('keeps what two fingers are on, and carries it along with them', () => {
    render(<Surface />)
    const area = layOut()
    fireEvent.pointerDown(area, { pointerId: 1, clientX: 600, clientY: 200 })
    fireEvent.pointerDown(area, { pointerId: 2, clientX: 640, clientY: 200 })
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 580, clientY: 200 })
    fireEvent.pointerMove(area, { pointerId: 2, clientX: 660, clientY: 200 })
    expect(shown().zoom).toBe(2)
    expect(spot({ x: 620, y: 200 })).toEqual({ x: 120, y: -50 })
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 550, clientY: 210 })
    fireEvent.pointerMove(area, { pointerId: 2, clientX: 630, clientY: 210 })
    expect(spot({ x: 590, y: 210 })).toEqual({ x: 120, y: -50 })
  })

  it('keeps the middle of the view on a key, wherever the surface was moved to', () => {
    render(<Surface />)
    layOut()
    fireEvent.keyDown(window, { key: '+' })
    fireEvent.keyDown(window, { key: '+' })
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    const middle = { x: 500, y: 250 }
    const before = spot(middle)
    expect(before).toEqual({ x: 40, y: 0 })
    fireEvent.keyDown(window, { key: '+' })
    expect(spot(middle).x).toBeCloseTo(before.x, 5)
  })

  it('zooms in where a finger taps twice, and back out on the next two taps', () => {
    render(<Surface />)
    const area = layOut()
    const at = { x: 620, y: 190 }
    stroke(area, at)
    expect(shown().zoom).toBe(1)
    stroke(area, at, at, 200)
    expect(shown().zoom).toBe(2.5)
    expect(spot(at)).toEqual({ x: 120, y: -60 })
    stroke(area, at, at, 1000)
    stroke(area, at, at, 1200)
    expect(shown()).toEqual({ x: 0, y: 0, zoom: 1 })
  })

  it('takes two slow taps, two apart, or a mouse’s two clicks for no double tap', () => {
    render(<Surface />)
    const area = layOut()
    const at = { x: 620, y: 190 }
    stroke(area, at)
    stroke(area, at, at, 400)
    stroke(area, { x: 700, y: 190 }, { x: 700, y: 190 }, 500)
    for (let click = 0; click < 2; click++) {
      fireEvent.pointerDown(area, { pointerId: 1, pointerType: 'mouse' })
      fireEvent.pointerUp(area, { pointerId: 1, pointerType: 'mouse' })
    }
    expect(shown().zoom).toBe(1)
  })

  it('tells of a sideways stroke, and of none that is steep, short, or on a zoomed surface', () => {
    const onUnzoomedSwipe = vi.fn()
    render(<Surface onUnzoomedSwipe={onUnzoomedSwipe} />)
    const area = layOut()
    stroke(area, { x: 600, y: 200 }, { x: 540, y: 210 })
    stroke(area, { x: 540, y: 200 }, { x: 600, y: 200 })
    expect(onUnzoomedSwipe.mock.calls).toEqual([['left'], ['right']])
    stroke(area, { x: 600, y: 200 }, { x: 540, y: 260 })
    stroke(area, { x: 600, y: 200 }, { x: 570, y: 200 })
    fireEvent.keyDown(window, { key: '+' })
    stroke(area, { x: 600, y: 200 }, { x: 500, y: 200 })
    expect(onUnzoomedSwipe).toHaveBeenCalledTimes(2)
  })

  it('takes the last finger of a pinch back to the fitted view for no stroke', () => {
    const onUnzoomedSwipe = vi.fn()
    render(<Surface onUnzoomedSwipe={onUnzoomedSwipe} />)
    const area = layOut()
    const finger = (pointerId: number, clientX: number) => ({
      pointerId,
      pointerType: 'touch',
      clientX,
      clientY: 200,
    })
    fireEvent.pointerDown(area, finger(1, 500))
    fireEvent.pointerDown(area, finger(2, 700))
    fireEvent.pointerMove(area, finger(1, 590))
    fireEvent.pointerMove(area, finger(2, 610))
    expect(shown().zoom).toBe(1)
    fireEvent.pointerUp(area, finger(1, 590))
    fireEvent.pointerUp(area, finger(2, 610))
    expect(onUnzoomedSwipe).not.toHaveBeenCalled()
  })

  it('takes a touch the system took away for neither a tap nor a stroke', () => {
    const onUnzoomedSwipe = vi.fn()
    render(<Surface onUnzoomedSwipe={onUnzoomedSwipe} />)
    const area = layOut()
    const at = { x: 620, y: 190 }
    const finger = { pointerId: 1, pointerType: 'touch', clientY: at.y }
    fireEvent.pointerDown(area, { ...finger, clientX: at.x })
    fireEvent.pointerCancel(area, { ...finger, clientX: at.x })
    stroke(area, at)
    expect(shown().zoom).toBe(1)
    fireEvent.pointerDown(area, { ...finger, clientX: at.x })
    fireEvent.pointerCancel(area, { ...finger, clientX: at.x - 100 })
    expect(onUnzoomedSwipe).not.toHaveBeenCalled()
  })
})
