/**
 * Tests for useGraphZoom (split from useGraphSimulation).
 *
 * The hook owns the d3 zoom behavior + keyboard zoom listener and exposes
 * the imperative zoom callbacks plus `attach(svg, g, fitShortcut, onZoomEnd)` for the
 * orchestrator. Tests focus on observable effects: which d3-zoom APIs the
 * callbacks invoke, that `attach` registers + cleans up the keyboard
 * listener, and that callbacks are no-ops before `attach` runs.
 */

import { renderHook } from '@testing-library/react'
import { select } from 'd3-selection'
import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useGraphZoom } from '@/hooks/useGraphZoom'
import { fitTransform } from '@/lib/graph-sim-helpers'

vi.mock('d3-selection', () => ({
  select: vi.fn(() => ({
    selectAll: vi.fn().mockReturnThis(),
    transition: vi.fn().mockReturnThis(),
    duration: vi.fn().mockReturnThis(),
    call: vi.fn().mockReturnThis(),
    append: vi.fn().mockReturnThis(),
    attr: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
  })),
}))

vi.mock('d3-zoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('d3-zoom')>()),
  zoom: vi.fn(() => ({
    extent: vi.fn().mockReturnThis(),
    scaleExtent: vi.fn().mockReturnThis(),
    constrain: vi.fn().mockReturnThis(),
    interpolate: vi.fn().mockReturnThis(),
    wheelDelta: vi.fn().mockReturnThis(),
    filter: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    scaleBy: vi.fn(),
    transform: vi.fn(),
  })),
}))

vi.mock('@/lib/keyboard-config', () => ({
  matchesShortcutBinding: vi.fn(() => false),
}))

interface FakeSvg {
  setAttribute: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
  /** Where d3-zoom keeps an element's transform. */
  __zoom: ZoomTransform
}

/** A canvas whose view was moved before, unless `view` is the identity. */
function makeFakeSvg(view = zoomIdentity.translate(5, 5)): FakeSvg {
  return {
    __zoom: view,
    setAttribute: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Two placed nodes, so a fit is not the identity. */
const NODES = [
  { x: -100, y: -50 },
  { x: 300, y: 150 },
]

describe('useGraphZoom', () => {
  it('returns attach + zoomIn/zoomOut/fitToView callbacks', () => {
    const ref = React.createRef<SVGSVGElement>()
    const { result } = renderHook(() => useGraphZoom(ref))
    expect(typeof result.current.attach).toBe('function')
    expect(typeof result.current.zoomIn).toBe('function')
    expect(typeof result.current.zoomOut).toBe('function')
    expect(typeof result.current.fitToView).toBe('function')
  })

  it('zoom callbacks are no-ops before attach runs (no zoom behavior wired)', () => {
    const ref = React.createRef<SVGSVGElement>()
    // Point ref at a fake element so the callbacks pass the early-return guard.
    ;(ref as { current: SVGSVGElement | null }).current = {} as SVGSVGElement
    const { result } = renderHook(() => useGraphZoom(ref))
    // No throws even though no zoom behavior was attached yet.
    expect(() => {
      result.current.zoomIn()
      result.current.zoomOut()
      result.current.fitToView(NODES)
    }).not.toThrow()
    // d3-zoom factory was never invoked because attach wasn't called.
    expect(zoom).not.toHaveBeenCalled()
  })

  it('fits and carries nothing while there is no graph drawn', () => {
    const { result } = renderHook(() => useGraphZoom({ current: null }))
    result.current.fitToView(NODES)
    result.current.recentre(100, 0)
    expect(result.current.isFitted()).toBe(false)
  })

  it('attach registers a keydown listener and returns a cleanup that removes it', () => {
    const ref = React.createRef<SVGSVGElement>()
    const { result } = renderHook(() => useGraphZoom(ref))

    const fakeSvg = makeFakeSvg() as unknown as SVGSVGElement
    const fakeG = {} as any

    const cleanup = result.current.attach(fakeSvg, fakeG, vi.fn(), vi.fn())

    const svgMock = fakeSvg as unknown as FakeSvg
    expect(svgMock.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(svgMock.removeEventListener).not.toHaveBeenCalled()

    cleanup()
    expect(svgMock.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function))
  })

  it('zoomIn invokes scaleBy with the zoom step after attach', () => {
    const ref = React.createRef<SVGSVGElement>()
    ;(ref as { current: SVGSVGElement | null }).current = makeFakeSvg() as unknown as SVGSVGElement
    const { result } = renderHook(() => useGraphZoom(ref))

    const fakeSvg = makeFakeSvg() as unknown as SVGSVGElement
    const fakeG = {} as any
    result.current.attach(fakeSvg, fakeG, vi.fn(), vi.fn())
    result.current.zoomIn()

    const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
    expect(zoomInstance.scaleBy).toHaveBeenCalledTimes(1)
    // Second arg is the zoom step (1.3) — the in/out parity is tested below.
    expect(zoomInstance.scaleBy.mock.calls[0]?.[1]).toBeCloseTo(1.3)
  })

  it('zoomOut and fitToView invoke scaleBy / transform after attach', () => {
    const ref = React.createRef<SVGSVGElement>()
    ;(ref as { current: SVGSVGElement | null }).current = makeFakeSvg() as unknown as SVGSVGElement
    const { result } = renderHook(() => useGraphZoom(ref))

    const fakeSvg = makeFakeSvg() as unknown as SVGSVGElement
    const fakeG = {} as any
    result.current.attach(fakeSvg, fakeG, vi.fn(), vi.fn())

    result.current.zoomOut()
    result.current.fitToView(NODES)

    const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
    // zoomOut: scaleBy(transition, 1/1.3)
    expect(zoomInstance.scaleBy).toHaveBeenCalledTimes(1)
    expect(zoomInstance.scaleBy.mock.calls[0]?.[1]).toBeCloseTo(1 / 1.3)
    // fitToView: transform(transition, the nodes' fit on the default canvas)
    expect(zoomInstance.transform).toHaveBeenCalledTimes(1)
    expect(zoomInstance.transform.mock.calls[0]?.[1]).toEqual(fitTransform(NODES, 800, 600))
    // d3-selection's `select` was called for each zoom callback.
    expect(select).toHaveBeenCalled()
  })

  // D3 transitions are rAF-driven JS, so the global
  // reduced-motion CSS rule cannot suppress them; the zoom callbacks must
  // consult `matchMedia` themselves and collapse the duration to 0.
  describe('prefers-reduced-motion (#3308)', () => {
    /** Every `duration(...)` argument passed to any `select()` result. */
    function durationsPassed(): number[] {
      return vi.mocked(select).mock.results.flatMap((r) => {
        const sel = r.value as { duration: { mock: { calls: unknown[][] } } }
        return sel.duration.mock.calls.map((c) => c[0] as number)
      })
    }

    function setReducedMotion(matches: boolean): void {
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) => ({ matches, media: query }) as MediaQueryList,
      )
    }

    function attachedZoom(svg = makeFakeSvg()) {
      const ref = React.createRef<SVGSVGElement>()
      ;(ref as { current: SVGSVGElement | null }).current = svg as unknown as SVGSVGElement
      const { result } = renderHook(() => useGraphZoom(ref))
      result.current.attach(makeFakeSvg() as unknown as SVGSVGElement, {} as any, vi.fn(), vi.fn())
      return result
    }

    it('#3308: zoomIn/zoomOut/fitToView use duration 0 under reduced motion', () => {
      setReducedMotion(true)
      const result = attachedZoom()

      result.current.zoomIn()
      result.current.zoomOut()
      result.current.fitToView(NODES)

      expect(durationsPassed()).toEqual([0, 0, 0])
    })

    it('#3308: zoom callbacks keep their animated durations when reduced motion is off', () => {
      setReducedMotion(false)
      const result = attachedZoom()

      result.current.zoomIn()
      result.current.zoomOut()
      result.current.fitToView(NODES)

      // ZOOM_BUTTON_DURATION_MS ×2 then ZOOM_FIT_DURATION_MS.
      expect(durationsPassed()).toEqual([200, 200, 300])
    })

    it('fits a view never moved before at once, so the graph opens in place', () => {
      setReducedMotion(false)
      const result = attachedZoom(makeFakeSvg(zoomIdentity))

      result.current.fitToView(NODES)

      const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
      expect(zoomInstance.transform.mock.calls[0]?.[1]).toEqual(fitTransform(NODES, 800, 600))
      expect(durationsPassed()).toEqual([])
    })

    it('#3308: the media query is re-read per call, not cached at module load', () => {
      setReducedMotion(false)
      const result = attachedZoom()

      result.current.zoomIn()
      // OS preference flips mid-session.
      setReducedMotion(true)
      result.current.zoomIn()

      expect(durationsPassed()).toEqual([200, 0])
    })

    it('#5435: reveal pans a focused node into view, instantly under reduced motion', () => {
      setReducedMotion(true)
      const result = attachedZoom()
      const offScreen = { x: 2000, y: 300 }

      result.current.reveal({ x: 400, y: 300 })
      result.current.reveal(offScreen)

      const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
      expect(zoomInstance.transform).toHaveBeenCalledTimes(1)
      const target = zoomInstance.transform.mock.calls[0]?.[1] as ZoomTransform | null
      expect(target?.apply([offScreen.x, offScreen.y])).toEqual([400, 300])
      expect(durationsPassed()).toEqual([0])
    })
  })

  it('attach + zoomIn coexist: callbacks remain stable across re-renders', () => {
    const ref = React.createRef<SVGSVGElement>()
    ;(ref as { current: SVGSVGElement | null }).current = makeFakeSvg() as unknown as SVGSVGElement
    const { result, rerender } = renderHook(() => useGraphZoom(ref))

    const before = {
      attach: result.current.attach,
      zoomIn: result.current.zoomIn,
      zoomOut: result.current.zoomOut,
      fitToView: result.current.fitToView,
    }
    rerender()
    expect(result.current.attach).toBe(before.attach)
    expect(result.current.zoomIn).toBe(before.zoomIn)
    expect(result.current.zoomOut).toBe(before.zoomOut)
    expect(result.current.fitToView).toBe(before.fitToView)
  })
})
