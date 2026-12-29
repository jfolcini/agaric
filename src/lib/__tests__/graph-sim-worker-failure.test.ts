/**
 * Tests for `runWorkerSimulation`'s lifecycle and failure handling.
 * `useGraphSimulation` re-runs its effect when `onWorkerFailed` fires and
 * falls back to the main-thread path.
 */

import { drag } from 'd3-drag'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GraphEdge, GraphNode } from '@/components/graph/GraphView.helpers'
import { runWorkerSimulation, type SimulationCtx } from '@/lib/graph-sim-helpers'
import { logger } from '@/lib/logger'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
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
  terminated = false
  private listeners = new Map<string, Handler[]>()

  constructor(_url: any, _opts?: any) {
    MockWorker.instances.push(this)
  }

  addEventListener(type: string, handler: Handler): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Handler): void {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((h) => h !== handler),
    )
  }

  postMessage(data: any): void {
    this.postMessageCalls.push(data)
  }

  terminate(): void {
    this.terminated = true
  }

  dispatch(type: string, event: any): void {
    const list = this.listeners.get(type) ?? []
    for (const handler of list) handler(event)
  }
}

const OriginalWorker = globalThis['Worker'] as typeof Worker | undefined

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
  ]
}

function makeEdges(): GraphEdge[] {
  return [{ source: 'a', target: 'a', ref_count: 1 }]
}

function makeCtx(): SimulationCtx {
  const nodes = makeNodes()
  const edges = makeEdges()
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const node = { call: vi.fn().mockReturnThis() } as any
  return {
    simNodes: nodes,
    simEdges: edges,
    nodeById,
    node,
    applyPositions: vi.fn(),
    width: 800,
    height: 600,
    prefersReducedMotion: false,
    keptSettled: false,
    onFrame: vi.fn(),
    onSettled: vi.fn(),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  MockWorker.instances = []
  vi.stubGlobal('Worker', MockWorker)
})

afterEach(() => {
  if (OriginalWorker) {
    vi.stubGlobal('Worker', OriginalWorker)
  } else {
    delete (globalThis as Record<string, unknown>)['Worker']
  }
  vi.restoreAllMocks()
})

describe('runWorkerSimulation', () => {
  it('spawns a worker and posts a start message', () => {
    runWorkerSimulation({ ...makeCtx(), onWorkerFailed: vi.fn() })

    expect(MockWorker.instances).toHaveLength(1)
    const w = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(w.postMessageCalls[0]).toMatchObject({ type: 'start', width: 800, height: 600 })
    expect(drag).toHaveBeenCalled()
  })

  it('returns a handle whose cleanup terminates the worker', () => {
    const handle = runWorkerSimulation({ ...makeCtx(), onWorkerFailed: vi.fn() })
    const w = MockWorker.instances[0] as InstanceType<typeof MockWorker>
    expect(w.terminated).toBe(false)
    handle.cleanup()
    expect(w.terminated).toBe(true)
  })

  it('reports the failure when the worker dispatches an error event', () => {
    const onWorkerFailed = vi.fn()
    runWorkerSimulation({ ...makeCtx(), onWorkerFailed })
    const w = MockWorker.instances[0] as InstanceType<typeof MockWorker>

    w.dispatch('error', { type: 'error', error: new Error('boom'), message: 'boom' })

    expect(onWorkerFailed).toHaveBeenCalledTimes(1)
    expect(w.terminated).toBe(true)
  })

  // Regression test for the structured error envelope. The worker's
  // dispatcher try/catch (and global error/unhandledrejection handlers) post
  // an explicit `{ type: 'error', message }` outbound message; the main
  // thread's `handleMessage` routes that through `reportFailure` with the
  // event name `'worker-reported'`, mirroring the boundary `error` path.
  it('reports the failure and logs worker-reported when worker posts a structured error message', () => {
    const onWorkerFailed = vi.fn()
    runWorkerSimulation({ ...makeCtx(), onWorkerFailed })
    const w = MockWorker.instances[0] as InstanceType<typeof MockWorker>

    w.dispatch('message', { data: { type: 'error', message: 'simulation tick threw' } })

    expect(onWorkerFailed).toHaveBeenCalledTimes(1)
    expect(w.terminated).toBe(true)
    expect(logger.warn).toHaveBeenCalledWith(
      'GraphView',
      'worker failed',
      { event: 'worker-reported' },
      expect.objectContaining({ message: 'simulation tick threw' }),
    )
  })

  it('onResize posts a resize message (not a second start) with new dimensions when they change (#747)', () => {
    const handle = runWorkerSimulation({ ...makeCtx(), onWorkerFailed: vi.fn() })
    const w = MockWorker.instances[0] as InstanceType<typeof MockWorker>

    // Same dimensions: no message.
    handle.onResize(800, 600)
    let resizes = w.postMessageCalls.filter((m: { type?: string }) => m.type === 'resize')
    expect(resizes).toHaveLength(0)

    // Changed dimensions: post a `resize` (not a second `start`, which would
    // strip positions and re-scatter the sim — #747).
    handle.onResize(1024, 768)
    const starts = w.postMessageCalls.filter((m: { type?: string }) => m.type === 'start')
    expect(starts).toHaveLength(1)
    resizes = w.postMessageCalls.filter((m: { type?: string }) => m.type === 'resize')
    expect(resizes).toHaveLength(1)
    expect(resizes[0]).toMatchObject({ type: 'resize', width: 1024, height: 768 })
  })
})
