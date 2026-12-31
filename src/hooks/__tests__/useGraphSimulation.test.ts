/**
 * Tests for useGraphSimulation (+).
 *
 * The hook owns the d3-force simulation lifecycle, worker/main-thread
 * fallback, drag handlers, zoom behavior, and error recovery. Because the
 * hook drives a side-effect pipeline (SVG setup → worker creation → drag)
 * tests focus on observable effects: which code path runs, what gets
 * logged on failure, and whether zoom callbacks invoke the d3 zoom API.
 */

import { act, render } from '@testing-library/react'
import { forceSimulation } from 'd3-force'
import { select } from 'd3-selection'
import { zoom, zoomIdentity, type ZoomTransform, zoomTransform } from 'd3-zoom'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GraphEdge, GraphNode } from '@/components/graph/GraphView.helpers'
import {
  type GraphLayoutStore,
  type GraphPageActions,
  useGraphSimulation,
} from '@/hooks/useGraphSimulation'
import { fitTransform } from '@/lib/graph-sim-helpers'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('d3-force', () => ({
  forceSimulation: vi.fn(() => ({
    force: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    stop: vi.fn(),
    alpha: vi.fn().mockReturnThis(),
    tick: vi.fn(),
    restart: vi.fn(),
    nodes: vi.fn(() => []),
  })),
  forceLink: vi.fn(() => ({ id: vi.fn().mockReturnThis(), distance: vi.fn().mockReturnThis() })),
  forceManyBody: vi.fn(() => ({
    strength: vi.fn().mockReturnThis(),
    distanceMax: vi.fn().mockReturnThis(),
  })),
  forceCenter: vi.fn(),
  forceCollide: vi.fn(),
  forceX: vi.fn(() => ({ strength: vi.fn().mockReturnThis() })),
  forceY: vi.fn(() => ({ strength: vi.fn().mockReturnThis() })),
}))

vi.mock('d3-selection', () => ({
  select: vi.fn(() => ({
    selectAll: vi.fn().mockReturnThis(),
    data: vi.fn().mockReturnThis(),
    join: vi.fn().mockReturnThis(),
    attr: vi.fn().mockReturnThis(),
    text: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    call: vi.fn().mockReturnThis(),
    // applyRovingTabindex calls `selection.nodes()`.
    nodes: vi.fn(() => []),
    append: vi.fn(() => ({
      selectAll: vi.fn().mockReturnThis(),
      data: vi.fn().mockReturnThis(),
      // Like d3, run the ENTER callback, so attributes set only on entering
      // nodes reach this mock.
      join: vi.fn(function (this: unknown, onEnter?: unknown) {
        if (typeof onEnter === 'function') onEnter(this)
        return this
      }),
      attr: vi.fn().mockReturnThis(),
      text: vi.fn().mockReturnThis(),
      on: vi.fn().mockReturnThis(),
      call: vi.fn().mockReturnThis(),
      append: vi.fn().mockReturnThis(),
      style: vi.fn().mockReturnThis(),
      transition: vi.fn().mockReturnThis(),
      duration: vi.fn().mockReturnThis(),
      filter: vi.fn().mockReturnThis(),
      datum: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      node: vi.fn().mockReturnValue(null),
      // applyRovingTabindex calls `selection.nodes()`; return a couple
      // of fake <g> stand-ins so the roving `.attr('tabindex', fn)` runs.
      nodes: vi.fn(() => [
        { getAttribute: () => null, focus: () => {} },
        { getAttribute: () => null, focus: () => {} },
      ]),
    })),
    remove: vi.fn().mockReturnThis(),
    style: vi.fn().mockReturnThis(),
    transition: vi.fn().mockReturnThis(),
    duration: vi.fn().mockReturnThis(),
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
  zoomTransform: vi.fn(() => ({ k: 1, x: 0, y: 0 })),
}))

vi.mock('d3-drag', () => ({
  drag: vi.fn(() => ({
    touchable: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
  })),
}))

// ── MockWorker ───────────────────────────────────────────────────────
type Handler = (evt: { data?: any; type?: string; error?: any; message?: any }) => void

class MockWorker {
  static instances: MockWorker[] = []
  postMessageCalls: any[] = []
  /** The latest layout asked for, which the positions a worker posts answer. */
  get request(): number {
    return this.postMessageCalls.filter((m) => 'request' in m).length
  }
  terminated = false
  private listeners = new Map<string, Handler[]>()

  constructor(_url: any, _opts?: any) {
    MockWorker.instances.push(this)
  }

  addEventListener(type: string, handler: Handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((h) => h !== handler),
    )
  }

  postMessage(data: any) {
    this.postMessageCalls.push(data)
  }

  terminate() {
    this.terminated = true
  }

  dispatch(type: string, event: any) {
    const list = this.listeners.get(type) ?? []
    for (const handler of list) handler(event)
  }
}

// ── MockResizeObserver ───────────────────────────────────────────────
// Captures instances + observed targets + trigger the callback manually
// to simulate a resize event. The global no-op stub from `test-setup.ts`
// is overridden per-test below.

type ResizeObserverCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void

class MockResizeObserver {
  static instances: MockResizeObserver[] = []
  callback: ResizeObserverCallback
  observed: Element[] = []
  disconnected = false

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    MockResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.push(target)
  }

  unobserve(target: Element): void {
    this.observed = this.observed.filter((el) => el !== target)
  }

  disconnect(): void {
    this.disconnected = true
    this.observed = []
  }

  /** Fire the callback manually — simulates a resize event. */
  fire(): void {
    this.callback([] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver)
  }
}

const OriginalWorker = globalThis['Worker'] as typeof Worker | undefined
const OriginalResizeObserver = globalThis.ResizeObserver

function makeNodes(): GraphNode[] {
  return [
    {
      id: 'a',
      label: 'A',
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      is_template: false,
      is_journal: false,
      backlink_count: 0,
    },
    {
      id: 'b',
      label: 'B',
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      is_template: false,
      is_journal: false,
      backlink_count: 0,
    },
  ]
}

function makeEdges(): GraphEdge[] {
  return [{ source: 'a', target: 'b', ref_count: 1 }]
}

interface HarnessProps {
  nodes: GraphNode[]
  edges: GraphEdge[]
  onResult: (result: any) => void
  actions?: GraphPageActions
  layout?: GraphLayoutStore
}

const NO_LAYOUT = { read: () => null, keep: () => {} }
const NO_ACTIONS: GraphPageActions = { select() {}, open() {}, openInNewTab() {} }

function Harness({ nodes, edges, onResult, actions, layout }: HarnessProps): React.ReactElement {
  const svgRef = React.useRef<SVGSVGElement>(null)
  const result = useGraphSimulation({
    svgRef,
    nodes,
    edges,
    actions: actions ?? NO_ACTIONS,
    currentPageId: null,
    selectedPageId: null,
    layout: layout ?? NO_LAYOUT,
  })
  React.useEffect(() => {
    onResult(result)
  })
  return React.createElement('svg', { ref: svgRef, role: 'img' })
}

beforeEach(() => {
  vi.clearAllMocks()
  MockWorker.instances = []
  MockResizeObserver.instances = []
  vi.stubGlobal('Worker', MockWorker)
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
})

afterEach(() => {
  if (OriginalWorker) {
    vi.stubGlobal('Worker', OriginalWorker)
  } else {
    delete (globalThis as Record<string, unknown>)['Worker']
  }
  vi.stubGlobal('ResizeObserver', OriginalResizeObserver)
})

describe('useGraphSimulation', () => {
  it('does nothing when nodes is empty', () => {
    render(
      React.createElement(Harness, {
        nodes: [],
        edges: [],
        onResult: () => {},
      }),
    )
    expect(MockWorker.instances).toHaveLength(0)
    expect(forceSimulation).not.toHaveBeenCalled()
  })

  it('spawns a worker and posts start on the worker path', () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    expect(MockWorker.instances).toHaveLength(1)
    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(worker.postMessageCalls[0]).toMatchObject({ type: 'start' })
    expect(forceSimulation).not.toHaveBeenCalled()
  })

  it('uses main-thread simulation when Worker is unavailable', () => {
    delete (globalThis as Record<string, unknown>)['Worker']
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    expect(MockWorker.instances).toHaveLength(0)
    expect(forceSimulation).toHaveBeenCalledTimes(1)
  })

  it('terminates the worker on unmount', () => {
    const { unmount } = render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(worker.terminated).toBe(false)
    unmount()
    expect(worker.terminated).toBe(true)
  })

  it('exposes zoom handlers that call d3-zoom scaleBy / transform', () => {
    let latest: any
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: (r) => {
          latest = r
        },
      }),
    )

    latest.zoomIn()
    latest.zoomOut()
    latest.fitToView()

    const zoomInstance = vi.mocked(zoom).mock.results[0]?.value as any
    expect(zoomInstance.scaleBy).toHaveBeenCalledTimes(2)
    expect(zoomInstance.transform).toHaveBeenCalledTimes(1)
  })

  it('falls back to main-thread simulation on worker error', async () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    expect(MockWorker.instances).toHaveLength(1)
    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(forceSimulation).not.toHaveBeenCalled()

    worker.dispatch('error', {
      type: 'error',
      error: new Error('boom'),
      message: 'boom',
    })

    // React 19: state updates from non-React events (worker dispatch) need
    // `act` to flush the re-render + effect rerun before assertions.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(worker.terminated).toBe(true)
    expect(forceSimulation).toHaveBeenCalledTimes(1)
  })

  it('falls back to main-thread simulation on messageerror', async () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>

    worker.dispatch('messageerror', { type: 'messageerror' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(worker.terminated).toBe(true)
    expect(forceSimulation).toHaveBeenCalled()
  })

  // The simulation now observes the SVG with a ResizeObserver so
  // centering forces re-anchor when the container resizes. Without the
  // observer the forces stayed pinned to the initial `clientWidth /
  // clientHeight` and nodes drifted off-center after any container
  // resize (window resize, sidebar toggle, orientation change).
  it('attaches a ResizeObserver to the SVG for re-anchoring on resize', () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )

    expect(MockResizeObserver.instances).toHaveLength(1)
    const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
    expect(observer.observed).toHaveLength(1)
    const observedEl = observer.observed[0]
    expect(observedEl).toBeDefined()
    expect((observedEl as Element).tagName.toLowerCase()).toBe('svg')
  })

  it('posts a resize message (not a second start) with new dimensions when resize fires (#747,)', () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )

    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    const initialStartCalls = worker.postMessageCalls.filter(
      (m: { type?: string }) => m.type === 'start',
    )
    expect(initialStartCalls).toHaveLength(1)

    const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
    const observedSvg = observer.observed[0] as SVGSVGElement
    // Override the SVG's client dimensions so the resize callback reads new values.
    Object.defineProperty(observedSvg, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(observedSvg, 'clientHeight', { configurable: true, value: 800 })

    observer.fire()

    // Resize must NOT re-post `start` (which strips positions and
    // re-scatters the sim); it posts a `resize` that swaps the centering
    // forces in place, preserving node positions.
    const finalStartCalls = worker.postMessageCalls.filter(
      (m: { type?: string }) => m.type === 'start',
    )
    expect(finalStartCalls).toHaveLength(1)
    const resizeCalls = worker.postMessageCalls.filter(
      (m: { type?: string }) => m.type === 'resize',
    )
    expect(resizeCalls).toHaveLength(1)
    expect(resizeCalls[0]).toMatchObject({ type: 'resize', width: 1200, height: 800 })
  })

  it('posts no resize for a canvas that measures zero, as on leaving the view (#5434)', () => {
    render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )
    const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
    const observedSvg = observer.observed[0] as SVGSVGElement
    Object.defineProperty(observedSvg, 'clientWidth', { configurable: true, value: 0 })
    Object.defineProperty(observedSvg, 'clientHeight', { configurable: true, value: 0 })

    observer.fire()

    const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(worker.postMessageCalls.map((m: { type?: string }) => m.type)).toEqual(['start'])
  })

  it('disconnects the ResizeObserver on unmount', () => {
    const { unmount } = render(
      React.createElement(Harness, {
        nodes: makeNodes(),
        edges: makeEdges(),
        onResult: () => {},
      }),
    )

    const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
    expect(observer.disconnected).toBe(false)
    unmount()
    expect(observer.disconnected).toBe(true)
  })

  // PERF-Tier2-8: filter toggles change the `nodes`/`edges` array identity.
  // Pre-fix the entire effect ran cleanup+setup again on every change,
  // which tore down the ResizeObserver, the worker, and the zoom layer.
  // Post-fix the setup-only side-effects (ResizeObserver construction,
  // zoom keydown listener attach) fire ONCE per mount; the patch effect
  // handles the data delta in place. The fixture below mirrors
  // production where `actions` is memoised —
  // re-creating it per render would defeat the split by
  // flipping `renderElements`'s useCallback identity.
  describe('keeps simulation infrastructure alive across filter changes (PERF-Tier2-8)', () => {
    const stableActions: GraphPageActions = { select() {}, open() {}, openInNewTab() {} }

    it('does not construct a new ResizeObserver when `nodes` identity changes', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(MockResizeObserver.instances).toHaveLength(1)

      // Simulate a filter toggle: new array identity, same payload.
      rerender(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      // Still exactly one ResizeObserver — setup didn't re-run.
      expect(MockResizeObserver.instances).toHaveLength(1)
      // ...and the original observer is still attached.
      const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
      expect(observer.disconnected).toBe(false)
    })

    it('does not re-attach the d3 zoom behavior when `nodes` identity changes', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      // Setup attached zoom exactly once.
      const zoomCallsAfterMount = vi.mocked(zoom).mock.calls.length
      expect(zoomCallsAfterMount).toBeGreaterThanOrEqual(1)

      rerender(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      // No new zoom() call — the patch effect re-uses the existing
      // zoom behavior attached to the persistent `g`.
      expect(vi.mocked(zoom).mock.calls.length).toBe(zoomCallsAfterMount)
    })

    // A filter toggle between two NON-empty sets must post an in-place
    // `update` on the SAME live worker instead of terminating it + spawning a
    // fresh one (which stripped positions → full re-scatter + re-converge).
    it('posts an `update` on the live worker (no terminate + respawn) when nodes change', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>

      // Filter toggle: new array identity (a smaller set), same worker alive.
      const nextNodes = makeNodes().slice(0, 1)
      rerender(
        React.createElement(Harness, {
          nodes: nextNodes,
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // No respawn: still exactly one worker and it was NOT terminated.
      expect(MockWorker.instances).toHaveLength(1)
      expect(worker.terminated).toBe(false)
      // An `update` message was posted (in place), and NOT a second `start`.
      const updates = worker.postMessageCalls.filter((m: { type?: string }) => m.type === 'update')
      expect(updates).toHaveLength(1)
      expect(updates[0]).toMatchObject({
        type: 'update',
        nodes: [expect.objectContaining({ id: 'a' })],
      })
      const starts = worker.postMessageCalls.filter((m: { type?: string }) => m.type === 'start')
      expect(starts).toHaveLength(1)
    })

    it('updates the live main-thread simulation in place (no new forceSimulation) when nodes change', () => {
      delete (globalThis as Record<string, unknown>)['Worker']
      const simInstance = {
        force: vi.fn().mockReturnThis(),
        on: vi.fn().mockReturnThis(),
        stop: vi.fn(),
        alpha: vi.fn().mockReturnThis(),
        tick: vi.fn(),
        restart: vi.fn(),
        nodes: vi.fn().mockReturnThis(),
      }
      vi.mocked(forceSimulation).mockReturnValue(
        simInstance as unknown as ReturnType<typeof forceSimulation>,
      )

      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(forceSimulation).toHaveBeenCalledTimes(1)

      rerender(
        React.createElement(Harness, {
          nodes: makeNodes().slice(0, 1),
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // In-place update: the same sim was re-pointed at the new node set
      // (sim.nodes(...) called) and NOT stopped/rebuilt.
      expect(forceSimulation).toHaveBeenCalledTimes(1)
      expect(simInstance.stop).not.toHaveBeenCalled()
      expect(simInstance.nodes).toHaveBeenCalled()
    })
  })

  // BUG #746: filtering to zero nodes must clear the rendered graph and
  // tear down the running simulation, instead of leaving the stale graph
  // painted with the old worker/main-thread sim still ticking. Re-populating
  // (filter widened again) must restart a fresh simulation.
  describe('filtering to zero nodes (#746)', () => {
    const stableActions: GraphPageActions = { select() {}, open() {}, openInNewTab() {} }

    it('terminates the worker when nodes filter down to zero', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(MockWorker.instances).toHaveLength(1)
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      expect(worker.terminated).toBe(false)

      // Filter to zero matches: empty nodes + edges arrays.
      rerender(
        React.createElement(Harness, {
          nodes: [],
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // The previous simulation's worker was torn down — no stale sim.
      expect(worker.terminated).toBe(true)
      // No new worker spawned for the empty set.
      expect(MockWorker.instances).toHaveLength(1)
    })

    it('clears the rendered node/edge layers via an empty exit join', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // The d3-selection mock records every `.data(...)` call. The clear
      // path patches the persistent `g` with empty arrays, so the last
      // node/edge data joins are bound to empty arrays.
      const selectResult = vi.mocked(select).mock.results[0]?.value as any
      const dataCallsBefore = selectResult.append.mock.results[0]?.value?.data?.mock?.calls?.length

      rerender(
        React.createElement(Harness, {
          nodes: [],
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // The clear path ran a fresh data-join (patchGraphSelections with
      // empty arrays) — at least one more `.data(...)` than before.
      const dataCallsAfter = selectResult.append.mock.results[0]?.value?.data?.mock?.calls?.length
      expect(dataCallsAfter).toBeGreaterThan(dataCallsBefore ?? 0)
    })

    it('does not keep the main-thread simulation running after filtering to zero', () => {
      delete (globalThis as Record<string, unknown>)['Worker']
      const simInstance = {
        force: vi.fn().mockReturnThis(),
        on: vi.fn().mockReturnThis(),
        stop: vi.fn(),
        alpha: vi.fn().mockReturnThis(),
        tick: vi.fn(),
        restart: vi.fn(),
        nodes: vi.fn(() => []),
      }
      vi.mocked(forceSimulation).mockReturnValue(
        simInstance as unknown as ReturnType<typeof forceSimulation>,
      )

      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(forceSimulation).toHaveBeenCalledTimes(1)
      expect(simInstance.stop).not.toHaveBeenCalled()

      rerender(
        React.createElement(Harness, {
          nodes: [],
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // The main-thread sim was stopped (cleanup) when nodes hit zero.
      expect(simInstance.stop).toHaveBeenCalled()
      // No new simulation spawned for the empty set.
      expect(forceSimulation).toHaveBeenCalledTimes(1)
    })

    it('restarts a fresh worker when the filter is widened back to non-empty', () => {
      const { rerender } = render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(MockWorker.instances).toHaveLength(1)

      // Filter to zero.
      rerender(
        React.createElement(Harness, {
          nodes: [],
          edges: [],
          onResult: () => {},
          actions: stableActions,
        }),
      )
      expect(MockWorker.instances).toHaveLength(1)

      // Widen the filter again — nodes return.
      rerender(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          actions: stableActions,
        }),
      )

      // A fresh worker spawned and was told to start.
      expect(MockWorker.instances).toHaveLength(2)
      const fresh = MockWorker.instances[1] as InstanceType<typeof MockWorker>
      expect(fresh.postMessageCalls.some((m: { type?: string }) => m.type === 'start')).toBe(true)
      expect(fresh.terminated).toBe(false)
    })
  })

  describe('fit to view (#5432)', () => {
    /** Where the worker settles nodes a and b. */
    const SETTLED = [
      { x: -100, y: -50 },
      { x: 300, y: 150 },
    ]

    const lastWorker = () => MockWorker.instances.at(-1) as InstanceType<typeof MockWorker>

    function settleWorker(points = SETTLED, request = lastWorker().request): void {
      const worker = lastWorker()
      act(() => {
        worker.dispatch('message', {
          data: {
            type: 'done',
            request,
            positions: new Float32Array(points.flatMap((p) => [p.x, p.y])),
            count: points.length,
          },
        })
      })
    }

    /** The transforms handed to the d3-zoom of the nth setup, in order. */
    function transformsApplied(setup = 0): unknown[] {
      const zoomInstance = vi.mocked(zoom).mock.results[setup]?.value as {
        transform: { mock: { calls: unknown[][] } }
      }
      return zoomInstance.transform.mock.calls.map((c) => c[1])
    }

    /** Every `duration(...)` argument passed to a selection's transition. */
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

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('fits the layout once, when it first settles', () => {
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )
      expect(transformsApplied()).toEqual([])

      settleWorker()
      expect(transformsApplied()).toEqual([fitTransform(SETTLED, 800, 600)])
      expect(durationsPassed()).toEqual([300])

      // A later settle (a drag, a filter) leaves the viewport to the user.
      settleWorker([
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ])
      expect(transformsApplied()).toHaveLength(1)
    })

    /** The transition of every fit so far has run out, as the mocked d3 never says. */
    function endFitEasing(): void {
      for (const { value } of vi.mocked(select).mock.results) {
        const { calls } = (value as { on: { mock: { calls: [string, () => void][] } } }).on.mock
        calls.find(([type]) => type.startsWith('end.fit'))?.[1]()
      }
    }

    /** The worker posts a frame of a layout still moving, and it is drawn. */
    function frame(points: typeof SETTLED): void {
      const worker = MockWorker.instances.at(-1) as InstanceType<typeof MockWorker>
      let draw: FrameRequestCallback | undefined
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
        draw = cb
        return 1
      })
      act(() => {
        worker.dispatch('message', {
          data: {
            type: 'tick',
            request: worker.request,
            positions: new Float32Array(points.flatMap((p) => [p.x, p.y])),
            count: points.length,
          },
        })
        draw?.(0)
      })
    }

    it.each([
      { moved: false, fitsAtSettle: 1 },
      { moved: true, fitsAtSettle: 0 },
    ])(
      'fits the first frame, and at settle $fitsAtSettle more when the user moved the view: $moved',
      ({ moved, fitsAtSettle }) => {
        const first = [
          { x: 0, y: 0 },
          { x: 400, y: 400 },
        ]
        render(
          React.createElement(Harness, {
            nodes: makeNodes(),
            edges: makeEdges(),
            onResult: () => {},
          }),
        )

        frame(first)
        frame(SETTLED)
        expect(transformsApplied()).toEqual([fitTransform(first, 800, 600)])

        endFitEasing()
        vi.mocked(zoomTransform).mockReturnValueOnce(
          moved ? zoomIdentity.scale(3) : (transformsApplied()[0] as ZoomTransform),
        )
        settleWorker()
        expect(transformsApplied().slice(1)).toEqual(
          Array.from({ length: fitsAtSettle }, () => fitTransform(SETTLED, 800, 600)),
        )
      },
    )

    it('fits the first frame of a second fresh layout too', () => {
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )
      frame(SETTLED)

      // The worker dies, and the fallback lays the graph out from nothing.
      const worker = MockWorker.instances[0] as InstanceType<typeof MockWorker>
      act(() => worker.dispatch('error', { type: 'error', error: new Error('boom') }))
      const sim = vi.mocked(forceSimulation).mock.results[0]?.value as {
        on: { mock: { calls: [string, () => void][] } }
        nodes: { mockReturnValue: (nodes: unknown[]) => void }
      }
      sim.nodes.mockReturnValue(SETTLED)
      expect(transformsApplied(1)).toEqual([])
      sim.on.mock.calls.find(([event]) => event === 'tick')?.[1]()
      expect(transformsApplied(1)).toEqual([fitTransform(SETTLED, 800, 600)])
    })

    it('does not fit over a viewport kept from the last visit (#5434)', () => {
      const kept = zoomIdentity.translate(40, -25).scale(1.69)
      const layout: GraphLayoutStore = {
        read: () => ({
          positions: new Map([
            ['a', { x: 120, y: 80 }],
            ['b', { x: 300, y: 210 }],
          ]),
          transform: kept,
          fitted: false,
          width: 800,
          height: 600,
          settled: false,
        }),
        keep: () => {},
      }
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
          layout,
        }),
      )

      settleWorker()
      expect(transformsApplied()).toEqual([kept])
    })

    it('Fit to view frames where the nodes are now', () => {
      let latest: any
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: (r) => {
            latest = r
          },
        }),
      )
      settleWorker()
      latest.zoomIn()

      latest.fitToView()

      expect(transformsApplied()).toEqual([
        fitTransform(SETTLED, 800, 600),
        fitTransform(SETTLED, 800, 600),
      ])
    })

    it('fits the layout of the new size, not one still on its way from before the resize', () => {
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )
      const observer = MockResizeObserver.instances[0] as InstanceType<typeof MockResizeObserver>
      Object.defineProperties(observer.observed[0] as SVGSVGElement, {
        clientWidth: { configurable: true, value: 400 },
        clientHeight: { configurable: true, value: 500 },
      })
      observer.fire()
      const recentred = transformsApplied().length
      const moved = SETTLED.map(({ x, y }) => ({ x: x - 200, y }))

      settleWorker(SETTLED, 1)
      settleWorker(moved)

      expect(transformsApplied().slice(recentred)).toEqual([fitTransform(moved, 400, 500)])
    })

    it('fits without animating under reduced motion', () => {
      setReducedMotion(true)
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )

      settleWorker()

      expect(transformsApplied()).toEqual([fitTransform(SETTLED, 800, 600)])
      expect(durationsPassed()).toEqual([0])
    })

    it('fits the synchronous reduced-motion layout of the main-thread fallback', () => {
      setReducedMotion(true)
      delete (globalThis as Record<string, unknown>)['Worker']
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )

      expect(transformsApplied()).toHaveLength(1)
      expect(durationsPassed()).toEqual([0])
    })
  })

  describe('keyboard navigation pattern', () => {
    function getNodeSelectionMock(): any {
      // The select(svg) chain → append('g') returns the parent group, on
      // which selectAll('g.node').data(simNodes).join(...).attr(...) etc.
      // chains return the same mock via mockReturnThis. Every .attr / .on
      // call on the node selection lands on that returned object.
      const selectResult = vi.mocked(select).mock.results[0]?.value as any
      // The inner `.append('g')` returns the chainable node-selection mock.
      return selectResult.append.mock.results[0]?.value
    }

    it('marks node groups with role=option + an explicit aria-label, and roving tabindex (#1725)', () => {
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )
      const nodeSel = getNodeSelectionMock()
      expect(nodeSel.attr).toHaveBeenCalledWith('role', 'option')
      // Explicit accessible name per node (not only the child <title>).
      expect(nodeSel.attr).toHaveBeenCalledWith('aria-label', expect.any(Function))
      // Tabindex is now set via the roving helper as a value FUNCTION
      // (one node "0", the rest "-1"), never the literal "0" on every node.
      expect(nodeSel.attr).toHaveBeenCalledWith('tabindex', expect.any(Function))
      expect(nodeSel.attr).not.toHaveBeenCalledWith('tabindex', '0')
    })

    it('registers click and keydown handlers on each node', () => {
      render(
        React.createElement(Harness, {
          nodes: makeNodes(),
          edges: makeEdges(),
          onResult: () => {},
        }),
      )
      const nodeSel = getNodeSelectionMock()
      const onCallTypes = (nodeSel.on.mock.calls as Array<[string, unknown]>).map((call) => call[0])
      expect(onCallTypes).toContain('click')
      expect(onCallTypes).toContain('keydown')
    })
  })
})
