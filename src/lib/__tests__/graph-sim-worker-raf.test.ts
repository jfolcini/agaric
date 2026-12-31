/**
 * Tests for `runWorkerSimulation`'s rAF tick-coalescing and its
 * `resize` message dispatch (#747 item 1, main-thread side).
 *
 * The worker posts a full position array on EVERY tick (~300 ticks); applying
 * each immediately is the main-thread hot spot at 1-2k nodes. We coalesce to
 * one `applyPositions` per animation frame. `done` flushes synchronously so
 * the final settled layout is exact.
 *
 * We stub the global `Worker` with a controllable fake (so we can dispatch
 * `message` events to the listener `runWorkerSimulation` registers) and a
 * manual `requestAnimationFrame` queue.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type NodeActions,
  renderGraphElements,
  runWorkerSimulation,
  type SimulationCtx,
} from '@/lib/graph-sim-helpers'
import type { GraphEdge, GraphNode } from '@/lib/graph-types'
import type { WorkerNode, WorkerOutboundMessage } from '@/workers/graph-worker-types'

const NO_ACTIONS: NodeActions = { select() {}, open() {}, openInNewTab() {}, reveal() {} }

// ── Controllable Worker stub ─────────────────────────────────────────

class FakeWorker {
  listeners: Record<string, Array<(e: Event) => void>> = {}
  posted: Array<{ type: string; [k: string]: unknown }> = []
  terminated = false

  addEventListener(type: string, fn: (e: Event) => void): void {
    ;(this.listeners[type] ??= []).push(fn)
  }
  removeEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== fn)
  }
  postMessage(msg: unknown): void {
    this.posted.push(msg as { type: string })
  }
  terminate(): void {
    this.terminated = true
  }

  /** Deliver a worker → main message to the registered `message` listeners. */
  emit(data: WorkerOutboundMessage): void {
    const evt = { data } as MessageEvent<WorkerOutboundMessage>
    for (const l of this.listeners['message'] ?? []) l(evt as unknown as Event)
  }
}

// Positions ship as a packed Float32Array ([x0,y0,x1,y1,…]) in node
// order + a `count`. Helper to build a tick/done message from {id,x,y}[] in
// the SAME order the main thread expects (ctx.simNodes order → makeCtx uses
// ['a','b']).
function packed(
  type: 'tick' | 'done',
  positions: Array<{ x: number; y: number }>,
  request = 1,
): WorkerOutboundMessage {
  const buf = new Float32Array(positions.length * 2)
  positions.forEach((p, i) => {
    buf[i * 2] = p.x
    buf[i * 2 + 1] = p.y
  })
  return { type, request, positions: buf, count: positions.length } as WorkerOutboundMessage
}

type Handle = ReturnType<typeof runWorkerSimulation>

let lastWorker: FakeWorker | null = null

// ── Manual rAF queue ─────────────────────────────────────────────────

let rafQueue: Array<() => void> = []
let rafSeq = 0
const rafIds = new Map<number, () => void>()

function flushFrame(): void {
  const pending = rafQueue
  rafQueue = []
  for (const cb of pending) cb()
}

function makeCtx(): { ctx: SimulationCtx; applyPositions: ReturnType<typeof vi.fn> } {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
  const nodes: GraphNode[] = [makeNode('a', 'A'), makeNode('b', 'B')]
  const edges: GraphEdge[] = [{ source: 'a', target: 'b', ref_count: 1 }]
  const rendered = renderGraphElements(svg, nodes, edges, NO_ACTIONS)
  const applyPositions = vi.fn()
  const ctx: SimulationCtx = {
    simNodes: rendered.simNodes,
    simEdges: rendered.simEdges,
    nodeById: rendered.nodeById,
    node: rendered.node,
    applyPositions,
    width: 800,
    height: 600,
    prefersReducedMotion: false,
    keptSettled: false,
    onFrame: vi.fn(),
    onSettled: vi.fn(),
  }
  return { ctx, applyPositions }
}

function makeNode(id: string, label: string): GraphNode {
  return {
    id,
    label,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    is_template: false,
    is_journal: false,
    backlink_count: 0,
  }
}

describe('runWorkerSimulation — rAF tick coalescing (#747 item 2)', () => {
  beforeEach(() => {
    lastWorker = null
    rafQueue = []
    rafIds.clear()
    rafSeq = 0

    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          lastWorker = new FakeWorker()
          return lastWorker as unknown as Worker
        }
      },
    )
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = ++rafSeq
      const wrapped = (): void => {
        rafIds.delete(id)
        cb(performance.now())
      }
      rafIds.set(id, wrapped)
      rafQueue.push(wrapped)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      const cb = rafIds.get(id)
      rafIds.delete(id)
      rafQueue = rafQueue.filter((c) => c !== cb)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('a mouse drags a node, and a finger leaves it to the view behind it (#8028)', () => {
    vi.stubGlobal('navigator', { maxTouchPoints: 2 })
    const { ctx } = makeCtx()
    const svg = ctx.node.nodes()[0]?.ownerSVGElement as SVGSVGElement
    document.body.append(svg)
    // jsdom's SVG points have no `matrixTransform`; without them d3 reads the client position.
    Object.defineProperty(svg, 'createSVGPoint', { value: undefined })
    runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker
    const send = (type: string, to: EventTarget | null | undefined, x: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      const at = { identifier: 0, clientX: x, clientY: 10 }
      Object.assign(event, { ...at, button: 0, view: window })
      if (type.startsWith('touch')) Object.assign(event, { touches: [at], changedTouches: [at] })
      to?.dispatchEvent(event)
    }
    const phases = () =>
      worker.posted
        .filter((m) => m.type === 'drag')
        .map((m) => `${String(m['nodeId'])} ${String(m['phase'])}`)
    const node = ctx.node.nodes()[0]

    send('touchstart', node, 10)
    send('touchmove', node, 40)
    send('touchend', node, 40)
    expect(phases()).toEqual([])

    send('mousedown', node, 10)
    send('mousemove', window, 40)
    send('mouseup', window, 40)
    expect(phases()).toEqual(['a start', 'a drag', 'a end'])
    svg.remove()
  })

  it('coalesces multiple ticks within a frame into a single applyPositions', () => {
    const { ctx, applyPositions } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    // Three ticks arrive before the frame fires.
    worker.emit(
      packed('tick', [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ]),
    )
    worker.emit(
      packed('tick', [
        { x: 3, y: 3 },
        { x: 4, y: 4 },
      ]),
    )
    worker.emit(
      packed('tick', [
        { x: 5, y: 5 },
        { x: 6, y: 6 },
      ]),
    )

    // No DOM application yet — all batched into one pending frame.
    expect(applyPositions).not.toHaveBeenCalled()

    flushFrame()

    // Exactly one application for the three ticks, using the LATEST positions.
    expect(applyPositions).toHaveBeenCalledTimes(1)
    expect(ctx.nodeById.get('a')?.x).toBe(5)
    expect(ctx.nodeById.get('b')?.y).toBe(6)

    handle.cleanup()
  })

  it('applies once per frame across multiple frames', () => {
    const { ctx, applyPositions } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    worker.emit(packed('tick', [{ x: 1, y: 1 }]))
    worker.emit(packed('tick', [{ x: 2, y: 2 }]))
    flushFrame()
    expect(applyPositions).toHaveBeenCalledTimes(1)

    worker.emit(packed('tick', [{ x: 3, y: 3 }]))
    flushFrame()
    expect(applyPositions).toHaveBeenCalledTimes(2)

    handle.cleanup()
  })

  it('done flushes synchronously with the final settled positions (cancels pending frame)', () => {
    const { ctx, applyPositions } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    // A tick schedules a frame...
    worker.emit(
      packed('tick', [
        { x: 9, y: 9 },
        { x: 9, y: 9 },
      ]),
    )
    // ...then `done` arrives before the frame fires.
    worker.emit(
      packed('done', [
        { x: 100, y: 200 },
        { x: 300, y: 400 },
      ]),
    )

    // `done` applied synchronously with the settled positions.
    expect(applyPositions).toHaveBeenCalledTimes(1)
    expect(ctx.nodeById.get('a')?.x).toBe(100)
    expect(ctx.nodeById.get('b')?.y).toBe(400)

    // The previously-scheduled tick frame was cancelled — flushing does nothing
    // (would otherwise clobber the settled layout with stale tick positions).
    flushFrame()
    expect(applyPositions).toHaveBeenCalledTimes(1)
    expect(ctx.nodeById.get('a')?.x).toBe(100)

    handle.cleanup()
  })

  it('cleanup cancels any pending animation frame', () => {
    const { ctx, applyPositions } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    worker.emit(packed('tick', [{ x: 1, y: 1 }]))
    handle.cleanup()
    flushFrame()

    expect(applyPositions).not.toHaveBeenCalled()
    expect(worker.terminated).toBe(true)
  })

  it('onResize posts a `resize` message (not a full `start` re-seed)', () => {
    const { ctx } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    // First post is the initial `start`.
    expect(worker.posted[0]?.type).toBe('start')

    handle.onResize(1000, 400)

    const resize = worker.posted.find((m) => m.type === 'resize')
    expect(resize).toEqual({ type: 'resize', request: 2, width: 1000, height: 400 })
    // Did NOT re-post `start` on resize (no second start message).
    expect(worker.posted.filter((m) => m.type === 'start')).toHaveLength(1)

    handle.cleanup()
  })

  it('reports the settled nodes on `done`, so the view can fit them (#5432)', () => {
    const { ctx } = makeCtx()
    runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    worker.emit(packed('tick', [{ x: 9, y: 9 }]))
    expect(ctx.onSettled).not.toHaveBeenCalled()
    worker.emit(
      packed('done', [
        { x: 100, y: 200 },
        { x: 300, y: 400 },
      ]),
    )

    expect(ctx.onSettled).toHaveBeenCalledTimes(1)
    expect(ctx.onSettled).toHaveBeenCalledWith(ctx.simNodes)
    expect(ctx.simNodes.map((n) => [n.x, n.y])).toEqual([
      [100, 200],
      [300, 400],
    ])
  })

  it('tells the worker whether to lay the graph out at once', () => {
    for (const prefersReducedMotion of [true, false]) {
      const { ctx } = makeCtx()
      runWorkerSimulation({ ...ctx, prefersReducedMotion, onWorkerFailed: () => {} })
      const worker = lastWorker as unknown as FakeWorker
      expect(worker.posted.find((m) => m.type === 'start')).toMatchObject({
        reducedMotion: prefersReducedMotion,
      })
    }
  })

  it('posts each node with the degree the main-thread forces read, on start and update (#5432)', () => {
    const hub = (): GraphNode[] => ['hub', 'a', 'b', 'c', 'orphan'].map((id) => makeNode(id, id))
    const spokes: GraphEdge[] = ['a', 'b', 'c'].map((id) => ({
      source: 'hub',
      target: id,
      ref_count: 1,
    }))
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    const rendered = renderGraphElements(svg, hub(), spokes, NO_ACTIONS)
    const ctx: SimulationCtx = { ...makeCtx().ctx, ...rendered }
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker

    const degrees = (type: string): unknown => {
      const posted = worker.posted.find((m) => m.type === type)
      return (posted?.['nodes'] as WorkerNode[] | undefined)?.map((n) => [n.id, n.degree])
    }
    const expected = [
      ['hub', 3],
      ['a', 1],
      ['b', 1],
      ['c', 1],
      ['orphan', 0],
    ]
    expect(degrees('start')).toEqual(expected)
    expect(rendered.simNodes.map((n) => [n.id, n.degree])).toEqual(expected)

    // A filter drops two spokes: the hub's degree follows on the update.
    const next = renderGraphElements(svg, hub(), spokes.slice(0, 1), NO_ACTIONS)
    handle.onUpdate({ ...ctx, ...next })
    expect(degrees('update')).toEqual([
      ['hub', 1],
      ['a', 1],
      ['b', 0],
      ['c', 0],
      ['orphan', 0],
    ])
  })

  describe('settled (#5434)', () => {
    /** A worker simulation that has reported `done`, then a click-reheat tick. */
    function ended(): ReturnType<typeof runWorkerSimulation> {
      const handle = runWorkerSimulation({ ...makeCtx().ctx, onWorkerFailed: () => {} })
      const worker = lastWorker as unknown as FakeWorker
      expect(handle.settled()).toBe(false)
      worker.emit(
        packed('done', [
          { x: 1, y: 2 },
          { x: 3, y: 4 },
        ]),
      )
      worker.emit(
        packed('tick', [
          { x: 5, y: 6 },
          { x: 7, y: 8 },
        ]),
      )
      return handle
    }

    it('is settled once the worker is done, and a tick (a click reheat) keeps it so', () => {
      expect(ended().settled()).toBe(true)
    })

    it('a resize unsettles it', () => {
      const handle = ended()
      handle.onResize(1000, 400)
      expect(handle.settled()).toBe(false)
    })

    it('an update unsettles it', () => {
      const handle = ended()
      handle.onUpdate(makeCtx().ctx)
      expect(handle.settled()).toBe(false)
    })

    it('starts settled when a settled, fully kept layout starts at rest', () => {
      const { ctx } = makeCtx()
      for (const n of ctx.simNodes) Object.assign(n, { x: 120, y: 80 })
      const handle = runWorkerSimulation({ ...ctx, keptSettled: true, onWorkerFailed: () => {} })
      expect(handle.settled()).toBe(true)
    })
  })

  it.each([
    ['resize', (h: Handle) => h.onResize(1000, 400)],
    ['update', (h: Handle, ctx: SimulationCtx) => h.onUpdate(ctx)],
  ] as const)('after a %s, positions still on their way from before it are dropped', (_, ask) => {
    const onSettled = vi.fn()
    const { ctx, applyPositions } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onSettled, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker
    const positions = [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]
    ask(handle, ctx)
    applyPositions.mockClear()

    worker.emit(packed('tick', positions, 1))
    flushFrame()
    worker.emit(packed('done', positions, 1))
    expect(applyPositions).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
    expect(handle.settled()).toBe(false)

    worker.emit(packed('done', positions, 2))
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(handle.settled()).toBe(true)
  })

  it('onUpdate posts an `update` message (not terminate + respawn) and re-points the tick order (#2194)', () => {
    const { ctx } = makeCtx()
    const handle = runWorkerSimulation({ ...ctx, onWorkerFailed: () => {} })
    const worker = lastWorker as unknown as FakeWorker
    expect(worker.posted[0]?.type).toBe('start')

    // A filter toggle: drop 'b', keep 'a' (with a carried position), add 'c'.
    const svg2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    const nodeA = makeNode('a', 'A')
    nodeA.x = 111
    nodeA.y = 222
    const nextNodes: GraphNode[] = [nodeA, makeNode('c', 'C')]
    const nextEdges: GraphEdge[] = [{ source: 'a', target: 'c', ref_count: 2 }]
    const rendered2 = renderGraphElements(svg2, nextNodes, nextEdges, NO_ACTIONS)
    const applyPositions2 = vi.fn()
    const nextCtx: SimulationCtx = {
      simNodes: rendered2.simNodes,
      simEdges: rendered2.simEdges,
      nodeById: rendered2.nodeById,
      node: rendered2.node,
      applyPositions: applyPositions2,
      width: 800,
      height: 600,
      prefersReducedMotion: false,
      keptSettled: false,
      onFrame: vi.fn(),
      onSettled: vi.fn(),
    }

    handle.onUpdate(nextCtx)

    // The worker was NOT terminated (in-place update, not respawn).
    expect(worker.terminated).toBe(false)
    // Exactly one `start` still (no respawn), and one `update` posted carrying
    // the carried position for the persisting node.
    expect(worker.posted.filter((m) => m.type === 'start')).toHaveLength(1)
    const update = worker.posted.find((m) => m.type === 'update') as
      | { type: 'update'; nodes: Array<{ id: string; x?: number; y?: number }>; edges: unknown[] }
      | undefined
    expect(update?.nodes.map((n) => n.id)).toEqual(['a', 'c'])
    expect(update?.nodes[0]).toMatchObject({ id: 'a', x: 111, y: 222 })
    // Brand-new node 'c' carries no position.
    expect(update?.nodes[1]?.x).toBeUndefined()
    expect(update?.edges).toEqual([{ source: 'a', target: 'c', ref_count: 2 }])

    // A subsequent tick is unpacked against the NEW node ordering [a, c] and
    // applied via the NEW applyPositions.
    const positions = [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]
    worker.emit(packed('tick', positions, 2))
    flushFrame()
    expect(applyPositions2).toHaveBeenCalledTimes(1)
    expect(nextCtx.nodeById.get('a')?.x).toBe(10)
    expect(nextCtx.nodeById.get('c')?.y).toBe(40)

    handle.cleanup()
  })
})
