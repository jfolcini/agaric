/**
 * Coming back to the graph restores it: unmounting keeps where each
 * node settled and the zoom transform; the next mount seeds them. Real d3
 * against the DOM, as in `useGraphSimulation.currentPage.test.tsx`. The worker
 * is a recorder whose `start` payload is what the simulation starts from.
 */

import { act, render, waitFor } from '@testing-library/react'
import { zoomIdentity, zoomTransform } from 'd3-zoom'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type GraphLayoutStore, useGraphSimulation } from '@/hooks/useGraphSimulation'
import { fitTransform, type GraphLayout } from '@/lib/graph-sim-helpers'
import type { GraphEdge, GraphNode } from '@/lib/graph-types'
import type { WorkerStartMessage, WorkerUpdateMessage } from '@/workers/graph-worker-types'

class RecordingWorker {
  static last: RecordingWorker | null = null
  posted: Array<{ type: string }> = []
  private onMessage: ((event: { data: unknown }) => void) | null = null
  constructor() {
    RecordingWorker.last = this
  }
  postMessage(message: { type: string }): void {
    this.posted.push(message)
  }
  addEventListener(type: string, handler: (event: { data: unknown }) => void): void {
    if (type === 'message') this.onMessage = handler
  }
  removeEventListener(): void {}
  terminate(): void {}
  /** The worker reports the layout it settled on, packed in node order. */
  settle(points: Array<[number, number]>): void {
    this.onMessage?.({
      data: {
        type: 'done',
        request: this.posted.filter((m) => 'request' in m).length,
        positions: new Float32Array(points.flat()),
        count: points.length,
      },
    })
  }
  /** The worker reports a crash, so the graph falls back to the main thread. */
  fail(): void {
    this.onMessage?.({ data: { type: 'error', message: 'worker crashed' } })
  }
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

const A = makeNode('a', 'Alpha')
const B = makeNode('b', 'Beta')
const C = makeNode('c', 'Gamma')
const D = makeNode('d', 'Delta')
const EDGES: GraphEdge[] = [{ source: 'a', target: 'b', ref_count: 1 }]
const NO_ACTIONS = { select() {}, open() {}, openInNewTab() {} }

function memoryLayout(initial: GraphLayout | null = null): GraphLayoutStore & {
  kept: GraphLayout | null
} {
  const store = {
    kept: initial,
    read: () => store.kept,
    keep: (layout: GraphLayout) => {
      store.kept = layout
    },
  }
  return store
}

function Graph({
  nodes,
  layout,
}: {
  nodes: GraphNode[]
  layout: GraphLayoutStore
}): React.ReactElement {
  const svgRef = useRef<SVGSVGElement>(null)
  useGraphSimulation({
    svgRef,
    nodes,
    edges: EDGES,
    actions: NO_ACTIONS,
    currentPageId: null,
    selectedPageId: null,
    layout,
  })
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- GraphView's canvas: the d3-drawn nodes are its options
  return <svg ref={svgRef} role="listbox" aria-label="Graph" />
}

function startMessage(): WorkerStartMessage {
  const start = RecordingWorker.last?.posted.find((m) => m.type === 'start')
  if (!start) throw new Error('no start posted')
  return start as WorkerStartMessage
}

function updateMessage(): WorkerUpdateMessage {
  const update = RecordingWorker.last?.posted.findLast((m) => m.type === 'update')
  if (!update) throw new Error('no update posted')
  return update as WorkerUpdateMessage
}

function paintedAt(container: HTMLElement): Record<string, string | null> {
  return Object.fromEntries(
    Array.from(container.querySelectorAll('g.node')).map((g) => [
      g.getAttribute('aria-label'),
      g.getAttribute('transform'),
    ]),
  )
}

const KEPT: GraphLayout = {
  positions: new Map([
    ['a', { x: 120, y: 80 }],
    ['b', { x: 300, y: 210 }],
  ]),
  transform: zoomIdentity.translate(40, -25).scale(1.69),
  fitted: false,
  width: 800,
  height: 600,
  settled: false,
}

beforeEach(() => {
  RecordingWorker.last = null
  vi.stubGlobal('Worker', RecordingWorker)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useGraphSimulation — coming back to the graph (#5434)', () => {
  it('lays a graph with nothing kept out from scratch', () => {
    const { container } = render(<Graph nodes={[A, B]} layout={memoryLayout()} />)

    expect(startMessage().nodes).toEqual([
      { id: 'a', label: 'Alpha', degree: 1 },
      { id: 'b', label: 'Beta', degree: 1 },
    ])
    expect(container.querySelector('svg > g')?.getAttribute('transform')).toBeNull()
  })

  it('fits the first settled layout to the view, and keeps it and that zoom when it unmounts (#5432)', async () => {
    const layout = memoryLayout()
    const { container, unmount } = render(<Graph nodes={[A, B]} layout={layout} />)
    act(() =>
      RecordingWorker.last?.settle([
        [10, 20],
        [30, 40],
      ]),
    )

    const fitted = fitTransform(
      [
        { x: 10, y: 20 },
        { x: 30, y: 40 },
      ],
      800,
      600,
    )
    await waitFor(() =>
      expect(container.querySelector('svg > g')?.getAttribute('transform')).toBe(fitted.toString()),
    )
    unmount()

    expect(layout.kept?.positions).toEqual(
      new Map([
        ['a', { x: 10, y: 20 }],
        ['b', { x: 30, y: 40 }],
      ]),
    )
    expect(layout.kept?.transform).toEqual(fitted)
    expect(layout.kept?.settled).toBe(true)
    expect(layout.kept?.fitted).toBe(true)
  })

  it('tells the simulation whether the kept layout had settled', () => {
    render(<Graph nodes={[A, B]} layout={memoryLayout({ ...KEPT, settled: true })} />)
    expect(startMessage().keptSettled).toBe(true)
  })

  it('comes back where it was left: positions, first paint and transform', () => {
    const layout = memoryLayout(KEPT)
    const { container, unmount } = render(<Graph nodes={[A, B]} layout={layout} />)

    expect(startMessage().nodes).toEqual([
      { id: 'a', label: 'Alpha', degree: 1, x: 120, y: 80 },
      { id: 'b', label: 'Beta', degree: 1, x: 300, y: 210 },
    ])
    expect(startMessage().keptSettled).toBe(false)
    expect(paintedAt(container)).toEqual({
      Alpha: 'translate(120,80)',
      Beta: 'translate(300,210)',
    })
    const edge = container.querySelector('line')
    expect([1, 2].map((i) => edge?.getAttribute(`x${i}`))).toEqual(['120', '300'])
    expect(container.querySelector('svg > g')?.getAttribute('transform')).toBe(
      KEPT.transform.toString(),
    )

    unmount()
    expect(layout.kept).toEqual(KEPT)
  })

  // The test canvas is 800 × 600: this layout was kept in a window twice as wide.
  it('comes back with its middle in the middle of a canvas of another size (#8028)', () => {
    const wide = { ...KEPT, width: 1600, settled: true }
    const { container } = render(<Graph nodes={[A, B]} layout={memoryLayout(wide)} />)

    expect(paintedAt(container)).toEqual({
      Alpha: 'translate(-280,80)',
      Beta: 'translate(-100,210)',
    })
    // 800 was the middle of it, at 40 + 1.69 × 800 on screen; 400 is now.
    const view = zoomTransform(container.querySelector('svg') as SVGSVGElement)
    expect(view.k).toBe(1.69)
    expect(view.applyX(400)).toBeCloseTo(40 + 1.69 * 800 - 400)
    expect(view.applyY(300)).toBeCloseTo(-25 + 1.69 * 300)
  })

  it('is fitted again on a canvas of another size only when it was left as fitted (#8028)', async () => {
    const points: [number, number][] = [
      [-280, 80],
      [-100, 210],
    ]
    const refit = fitTransform(
      points.map(([x, y]) => ({ x, y })),
      800,
      600,
    )
    for (const fitted of [true, false]) {
      const wide = { ...KEPT, fitted, width: 1600, settled: true }
      const layout = memoryLayout(wide)
      const { container, unmount } = render(<Graph nodes={[A, B]} layout={layout} />)
      const svg = container.querySelector('svg') as SVGSVGElement
      const before = zoomTransform(svg)
      act(() => RecordingWorker.last?.settle(points))
      if (fitted) await waitFor(() => expect(zoomTransform(svg)).toEqual(refit))
      else expect(zoomTransform(svg)).toBe(before)
      unmount()
      expect(layout.kept?.fitted).toBe(fitted)
      expect(layout.kept?.width).toBe(800)
    }
  })

  it('a node added in between starts and is painted at the centre, not the corner, so the layout starts warm', () => {
    const { container } = render(
      <Graph nodes={[A, B, C]} layout={memoryLayout({ ...KEPT, settled: true })} />,
    )

    expect(startMessage().nodes).toEqual([
      { id: 'a', label: 'Alpha', degree: 1, x: 120, y: 80 },
      { id: 'b', label: 'Beta', degree: 1, x: 300, y: 210 },
      { id: 'c', label: 'Gamma', degree: 0, x: 400, y: 300 },
    ])
    expect(startMessage().keptSettled).toBe(false)
    expect(paintedAt(container)).toEqual({
      Alpha: 'translate(120,80)',
      Beta: 'translate(300,210)',
      Gamma: 'translate(400,300)',
    })
  })

  it('a kept layout that placed none of the nodes on screen lays them out from scratch', () => {
    render(<Graph nodes={[A, B]} layout={memoryLayout({ ...KEPT, positions: new Map() })} />)

    expect(startMessage().nodes).toEqual([
      { id: 'a', label: 'Alpha', degree: 1 },
      { id: 'b', label: 'Beta', degree: 1 },
    ])
  })

  it('a filter that brings back nodes never placed starts them around the centre, not the corner', () => {
    const { rerender } = render(<Graph nodes={[A, B]} layout={memoryLayout(KEPT)} />)
    rerender(<Graph nodes={[A, B, C, D]} layout={memoryLayout(KEPT)} />)

    const [a, b, c, d] = updateMessage().nodes
    expect([a, b, c]).toEqual([
      { id: 'a', label: 'Alpha', degree: 1, x: 120, y: 80 },
      { id: 'b', label: 'Beta', degree: 1, x: 300, y: 210 },
      { id: 'c', label: 'Gamma', degree: 0, x: 400, y: 300 },
    ])
    // Not on Gamma: d3 kicks coincident nodes apart harder the more there are.
    expect(Math.hypot((d?.x ?? 0) - 400, (d?.y ?? 0) - 300)).toBeCloseTo(10)
  })

  it('a filter before anything is placed leaves every node for d3 to lay out', () => {
    const { rerender } = render(<Graph nodes={[A, B]} layout={memoryLayout()} />)
    rerender(<Graph nodes={[A, B, C]} layout={memoryLayout()} />)

    expect(updateMessage().nodes).toEqual([
      { id: 'a', label: 'Alpha', degree: 1 },
      { id: 'b', label: 'Beta', degree: 1 },
      { id: 'c', label: 'Gamma', degree: 0 },
    ])
  })

  it('the main-thread fallback starts from the kept positions too', () => {
    vi.stubGlobal('Worker', undefined)
    const { container } = render(<Graph nodes={[A, B]} layout={memoryLayout(KEPT)} />)

    expect(RecordingWorker.last).toBeNull()
    expect(paintedAt(container)).toEqual({
      Alpha: 'translate(120,80)',
      Beta: 'translate(300,210)',
    })
    expect(container.querySelector('svg > g')?.getAttribute('transform')).toBe(
      KEPT.transform.toString(),
    )
  })

  it('a worker that fails before its first settle still gets the fallback layout fitted (#5432)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query }))
    const { container } = render(<Graph nodes={[A, B]} layout={memoryLayout()} />)

    act(() => RecordingWorker.last?.fail())

    const placed = Object.values(paintedAt(container)).map((t) => {
      const [x, y] =
        /translate\(([-\d.e]+),([-\d.e]+)\)/
          .exec(t ?? '')
          ?.slice(1)
          .map(Number) ?? []
      return { x, y }
    })
    expect(placed).toHaveLength(2)
    await waitFor(() =>
      expect(container.querySelector('svg > g')?.getAttribute('transform')).toBe(
        fitTransform(placed, 800, 600).toString(),
      ),
    )
  })
})
