/**
 * A cold animated layout, on the worker and on the main-thread fallback, runs
 * its first ticks before its first frame, so that frame can be fitted to the
 * view. Runs the real d3-force, whose layout is the same on every run, and
 * compares positions with a simulation ticked by hand.
 */

import { forceSimulation, type SimulationNodeDatum } from 'd3-force'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyGraphForces, WARM_UP_TICKS, warmUp } from '@/lib/graph-forces'
import {
  type NodeActions,
  renderGraphElements,
  runMainThreadSimulation,
  type SimulationHandle,
} from '@/lib/graph-sim-helpers'
import type { GraphNode } from '@/lib/graph-types'
import type { WorkerOutboundMessage } from '@/workers/graph-worker-types'

const NO_ACTIONS: NodeActions = { select() {}, open() {}, openInNewTab() {}, reveal() {} }

const NODES: GraphNode[] = ['hub', 'a', 'b', 'loose'].map((id) => ({
  id,
  label: id,
  todo_state: null,
  priority: null,
  due_date: null,
  scheduled_date: null,
  is_template: false,
  is_journal: false,
  backlink_count: 0,
}))
const EDGES = ['a', 'b'].map((id) => ({ source: 'hub', target: id, ref_count: 1 }))

function rendered(nodes: GraphNode[]) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
  return renderGraphElements(svg, nodes, EDGES, NO_ACTIONS)
}

const positions = (nodes: readonly SimulationNodeDatum[]): number[] =>
  nodes.flatMap((n) => [n.x ?? Number.NaN, n.y ?? Number.NaN])

/** Where the nodes are `ticks` into a cold layout. */
function layoutAfter(ticks: number): number[] {
  const { simNodes, simEdges, width, height } = rendered(NODES)
  const sim = applyGraphForces(forceSimulation(simNodes), { edges: simEdges, width, height })
  sim.stop().tick(ticks)
  return positions(simNodes)
}

let handle: SimulationHandle | null = null

function runOnMainThread(nodes: GraphNode[]) {
  const graph = rendered(nodes)
  const applyPositions = vi.fn()
  const onFrame = vi.fn()
  handle = runMainThreadSimulation({
    ...graph,
    applyPositions,
    prefersReducedMotion: false,
    keptSettled: false,
    onFrame,
    onSettled() {},
  })
  return { simNodes: graph.simNodes, applyPositions, onFrame }
}

afterEach(() => {
  handle?.cleanup()
  handle = null
  vi.restoreAllMocks()
})

it.each([
  { nodes: 500, ticks: WARM_UP_TICKS },
  { nodes: 501, ticks: 60 },
  { nodes: 1000, ticks: 30 },
  { nodes: 7000, ticks: 5 },
])('a warm-up of $nodes nodes runs $ticks ticks', ({ nodes, ticks }) => {
  const tick = vi.fn()
  warmUp({ alpha: () => 1, nodes: () => Array.from({ length: nodes }), tick })
  expect(tick.mock.calls).toEqual([[ticks]])
})

describe('the main-thread fallback', () => {
  it('warms a cold layout up before it draws its first frame', async () => {
    const { simNodes, applyPositions, onFrame } = runOnMainThread(NODES)

    expect(positions(simNodes)).toEqual(layoutAfter(WARM_UP_TICKS))
    expect(applyPositions).not.toHaveBeenCalled()
    expect(onFrame).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(onFrame).toHaveBeenCalledWith(simNodes))
    expect(applyPositions).toHaveBeenCalled()
  })

  it('leaves a layout that comes back with positions where it was', () => {
    const kept = NODES.map((n, i) => ({ ...n, x: 100 * i, y: 50 * i }))

    expect(positions(runOnMainThread(kept).simNodes)).toEqual(positions(kept))
  })
})

describe('the worker', () => {
  let posted: WorkerOutboundMessage[] = []

  beforeAll(async () => {
    await import('@/workers/graph-worker')
  })

  beforeEach(() => {
    posted = []
    vi.spyOn(self, 'postMessage').mockImplementation(((msg: WorkerOutboundMessage) => {
      posted.push(msg)
    }) as typeof self.postMessage)
  })

  afterEach(() => {
    self.dispatchEvent(new MessageEvent('message', { data: { type: 'stop' } }))
  })

  it('warms a cold layout up before the first positions it posts', async () => {
    const { simNodes, width, height } = rendered(NODES)
    self.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'start',
          nodes: simNodes.map(({ id, label, degree }) => ({ id, label, degree })),
          edges: EDGES,
          width,
          height,
          keptSettled: false,
          reducedMotion: false,
        },
      }),
    )

    await vi.waitFor(() => expect(posted).not.toHaveLength(0))
    expect(posted[0]).toMatchObject({
      type: 'tick',
      positions: new Float32Array(layoutAfter(WARM_UP_TICKS + 1)),
    })
  })
})
