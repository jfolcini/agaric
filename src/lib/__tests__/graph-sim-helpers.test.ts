/**
 * Tests for graph-sim-helpers — focuses on observable DOM output of the
 * pure d3 helpers. Uses real d3-selection against jsdom SVG elements
 * (not mocked) so we can assert on the resulting `<g>` / `<title>` /
 * `<text>` tree directly.
 */

import { select } from 'd3-selection'
import { zoomIdentity, zoomTransform } from 'd3-zoom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readAppCss } from '@/__tests__/helpers/app-css'
import { nodeRadius } from '@/lib/graph-forces'
import { LABEL_GAP } from '@/lib/graph-labels'
import {
  createApplyPositions,
  createZoomKeyHandler,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  fitTransform,
  keepInSight,
  type NodeActions,
  packPositions,
  patchGraphSelections,
  reducedMotionDuration,
  markNodes,
  renderGraphElements,
  revealTransform,
  setupZoomBehavior,
  unpackPositions,
  ZOOM_BUTTON_DURATION_MS,
  ZOOM_FIT_DURATION_MS,
  ZOOM_STEP,
  wheelStep,
} from '@/lib/graph-sim-helpers'
import type { GraphEdge, GraphNode } from '@/lib/graph-types'
import { resetAllShortcuts } from '@/lib/keyboard-config'

const NO_ACTIONS: NodeActions = { select() {}, open() {}, openInNewTab() {}, reveal() {} }

function makeSvg(): SVGSVGElement {
  return document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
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

describe('renderGraphElements — dedicated paint layers (#758 item 4)', () => {
  it('renders edges into g.edges-layer and nodes into g.nodes-layer, edges first', () => {
    const svg = makeSvg()
    const nodes: GraphNode[] = [makeNode('a', 'A'), makeNode('b', 'B')]
    const edges: GraphEdge[] = [{ source: 'a', target: 'b', ref_count: 1 }]

    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    const edgeLayer = svg.querySelector('g.edges-layer')
    const nodeLayer = svg.querySelector('g.nodes-layer')
    expect(edgeLayer).not.toBeNull()
    expect(nodeLayer).not.toBeNull()

    // All lines live in the edge layer, all node groups in the node layer.
    expect(edgeLayer?.querySelectorAll('line')).toHaveLength(1)
    expect(nodeLayer?.querySelectorAll('g.node')).toHaveLength(2)

    // Edge layer precedes the node layer in document order — SVG painter's
    // order keeps every edge under every node.
    expect(
      (edgeLayer as Element).compareDocumentPosition(nodeLayer as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('renderGraphElements — edges recede (#5428)', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeNode(id, id.toUpperCase()))
  const edges: GraphEdge[] = [
    { source: 'a', target: 'b', ref_count: 1 },
    { source: 'a', target: 'c', ref_count: 2 },
    { source: 'a', target: 'd', ref_count: 5 },
    { source: 'a', target: 'e', ref_count: 6 },
    { source: 'a', target: 'f', ref_count: 40 },
  ]

  it('draws every edge as a 1 px hairline that zooming does not thicken', () => {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    const lines = Array.from(svg.querySelectorAll('line'))
    expect(lines).toHaveLength(5)
    for (const line of lines) {
      expect(line.getAttribute('stroke')).toBe('var(--graph-node)')
      expect(line.getAttribute('stroke-width')).toBe('1')
      expect(line.getAttribute('vector-effect')).toBe('non-scaling-stroke')
    }
  })

  it('draws one reference at 0.6 and lets ref_count darken an edge a little, capped at 0.75', () => {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    const opacities = Array.from(svg.querySelectorAll('line')).map((line) =>
      Number(line.getAttribute('stroke-opacity')),
    )
    const expected = [0.6, 0.65, 0.75, 0.75, 0.75]
    expect(opacities).toHaveLength(expected.length)
    expected.forEach((opacity, i) => expect(opacities[i]).toBeCloseTo(opacity))
  })
})

describe('nodeRadius — node size from link count (#5429)', () => {
  it('an unlinked page is the smallest node, and the scale caps at 12', () => {
    expect(nodeRadius(0)).toBe(3)
    expect(nodeRadius(36)).toBe(12)
    expect(nodeRadius(10_000)).toBe(12)
  })

  it('grows with every link up to the cap, so area tracks the link count', () => {
    for (let degree = 0; degree < 36; degree++) {
      expect(nodeRadius(degree + 1)).toBeGreaterThan(nodeRadius(degree))
    }
    // Four times the links, twice the growth: the radius grows with √degree.
    expect(nodeRadius(16) - 3).toBeCloseTo(2 * (nodeRadius(4) - 3))
  })
})

describe('fitTransform — fit the graph to the view (#5432)', () => {
  /** Where a graph point lands on screen under transform `t`. */
  function onScreen(t: ReturnType<typeof fitTransform>, x: number, y: number): [number, number] {
    return t.apply([x, y])
  }

  it('centres the bounding box and fills the tighter side up to the padding', () => {
    const t = fitTransform(
      [
        { x: -100, y: -50 },
        { x: 300, y: 150 },
        { x: 0, y: 0 },
      ],
      800,
      600,
    )

    // Width is the tighter side: (800 - 2·64) / 400.
    expect(t.k).toBeCloseTo(1.68)
    expect(onScreen(t, 100, 50)).toEqual([400, 300])
    const [left, top] = onScreen(t, -100, -50)
    const [right, bottom] = onScreen(t, 300, 150)
    expect(left).toBeCloseTo(64)
    expect(right).toBeCloseTo(736)
    expect(top).toBeCloseTo(132)
    expect(bottom).toBeCloseTo(468)
  })

  it('keeps an eighth of the shorter side clear on a phone-sized canvas, not 64 px (#7040)', () => {
    const t = fitTransform(
      [
        { x: 0, y: 0 },
        { x: 400, y: 100 },
      ],
      380,
      700,
    )

    // Width is the tighter side: (380 - 2·47.5) / 400.
    expect(t.k).toBeCloseTo(0.7125)
    const [left] = onScreen(t, 0, 0)
    const [right] = onScreen(t, 400, 100)
    expect(left).toBeCloseTo(47.5)
    expect(right).toBeCloseTo(332.5)
  })

  it('caps the scale at 2, so a small graph is not blown up', () => {
    const t = fitTransform(
      [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
      ],
      800,
      600,
    )
    expect(t.k).toBe(2)
    expect(onScreen(t, 5, 10)).toEqual([400, 300])
  })

  it('centres a single node at the cap', () => {
    const t = fitTransform([{ x: 70, y: -30 }], 800, 600)
    expect(t.k).toBe(2)
    expect(onScreen(t, 70, -30)).toEqual([400, 300])
  })

  it('ignores nodes without a position, and is the identity with none placed', () => {
    expect(fitTransform([{ x: 70, y: -30 }, {}], 800, 600)).toEqual(
      fitTransform([{ x: 70, y: -30 }], 800, 600),
    )
    expect(fitTransform([{}], 800, 600)).toEqual(zoomIdentity)
    expect(fitTransform([], 800, 600)).toEqual(zoomIdentity)
  })
})

describe('keepInSight — the graph cannot be dragged out of sight', () => {
  // A box 200 wide and 160 high from (100, 100), on an 800 × 600 canvas.
  const nodes = [
    { x: 100, y: 100 },
    { x: 300, y: 260 },
  ]
  const kept = (x: number, y: number, k = 1, of = nodes): number[] => {
    const t = keepInSight(zoomIdentity.translate(x, y).scale(k), of, 800, 600)
    return [t.x, t.y, t.k]
  }

  it('leaves a view that shows half the graph as it is', () => {
    const view = zoomIdentity.translate(-200, 300)
    expect(keepInSight(view, nodes, 800, 600)).toBe(view)
    expect(keepInSight(view, [], 800, 600)).toBe(view)
  })

  it('stops a pan with half the graph in view, on every side', () => {
    expect(kept(-5000, 0)).toEqual([100 - 300, 0, 1])
    expect(kept(5000, 0)).toEqual([800 - 100 - 100, 0, 1])
    expect(kept(0, -5000)).toEqual([0, 80 - 260, 1])
    expect(kept(0, 5000)).toEqual([0, 600 - 80 - 100, 1])
  })

  it('lets a graph larger than the canvas go as far as the middle of the canvas', () => {
    expect(kept(-5000, 5000, 10)).toEqual([400 - 3000, 300 - 1000, 10])
  })

  it('holds a pan of the drawn graph, which glides on after a flick', () => {
    const svg = makeSvg()
    const { g, simNodes } = renderGraphElements(svg, [makeNode('a', 'A')], [], NO_ACTIONS)
    Object.assign(simNodes[0] as GraphNode, { x: 100, y: 100 })
    const behavior = setupZoomBehavior(svg, g, () => {})

    behavior.translateBy(select(svg), 5000, 0)

    expect([zoomTransform(svg).x, zoomTransform(svg).y]).toEqual([800 - 64 - 100, 0])
    expect(behavior.on('end.glide')).toBeDefined()
  })

  it('keeps a lone node clear of the edge', () => {
    expect(kept(-5000, 0, 1, [{ x: 100, y: 100 }])).toEqual([64 - 100, 0, 1])
  })
})

describe('renderGraphElements — a node shows once it is placed', () => {
  it('stays hidden until its first position is drawn, not in the corner', () => {
    const svg = makeSvg()
    const { link, node, simNodes } = renderGraphElements(svg, [makeNode('a', 'A')], [], NO_ACTIONS)
    const group = svg.querySelector('g.node')
    expect(group).toHaveAttribute('visibility', 'hidden')

    Object.assign(simNodes[0] as GraphNode, { x: 40, y: 30 })
    createApplyPositions(link, node)()

    expect(group).not.toHaveAttribute('visibility')
    expect(group).toHaveAttribute('transform', 'translate(40,30)')
  })
})

describe('renderGraphElements — node size and the current-page accent (#5429)', () => {
  // Hub links out to A and B and in from C: three links, in and out.
  const nodes = [
    makeNode('hub', 'Hub'),
    makeNode('a', 'A'),
    makeNode('b', 'B'),
    makeNode('c', 'C'),
    makeNode('orphan', 'Orphan'),
  ]
  const edges: GraphEdge[] = [
    { source: 'hub', target: 'a', ref_count: 1 },
    { source: 'hub', target: 'b', ref_count: 1 },
    { source: 'c', target: 'hub', ref_count: 1 },
  ]

  function dot(svg: SVGSVGElement, label: string): Element {
    const circle = svg.querySelector(`g.node[aria-label="${label}"] > circle:nth-child(2)`)
    if (!circle) throw new Error(`no node labelled ${label}`)
    return circle
  }

  const radius = (svg: SVGSVGElement, label: string): number =>
    Number(dot(svg, label).getAttribute('r'))

  function paint(svg: SVGSVGElement): Array<[string | null, string | null, string | null]> {
    return Array.from(svg.querySelectorAll('g.node')).map((g) => [
      g.getAttribute('aria-label'),
      g.querySelector('circle:nth-child(2)')?.getAttribute('fill') ?? null,
      g.getAttribute('aria-current'),
    ])
  }

  it('sizes each node by the links it has on screen, in and out', () => {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    expect(radius(svg, 'Hub')).toBe(nodeRadius(3))
    expect(radius(svg, 'A')).toBe(nodeRadius(1))
    expect(radius(svg, 'C')).toBe(nodeRadius(1))
    expect(radius(svg, 'Orphan')).toBe(nodeRadius(0))
  })

  it('a patch that drops links shrinks the nodes that lost them', () => {
    const svg = makeSvg()
    const rendered = renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    patchGraphSelections(rendered.g, nodes, [], NO_ACTIONS)

    expect(radius(svg, 'Hub')).toBe(nodeRadius(0))
  })

  it('gives the current page the accent and every other node the neutral tone', () => {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS, { currentPageId: 'a', selectedId: null })

    expect(paint(svg)).toEqual([
      ['Hub', 'var(--graph-node)', null],
      ['A', 'var(--graph-accent)', 'page'],
      ['B', 'var(--graph-node)', null],
      ['C', 'var(--graph-node)', null],
      ['Orphan', 'var(--graph-node)', null],
    ])
  })

  it('gives a journal page the journal tone, unless it is the current page (#7040)', () => {
    const svg = makeSvg()
    const withJournals = nodes.map((n) =>
      n.id === 'b' || n.id === 'c' ? { ...n, is_journal: true } : n,
    )
    renderGraphElements(svg, withJournals, edges, NO_ACTIONS, {
      currentPageId: 'c',
      selectedId: null,
    })

    expect(paint(svg)).toEqual([
      ['Hub', 'var(--graph-node)', null],
      ['A', 'var(--graph-node)', null],
      ['B', 'var(--graph-journal)', null],
      ['C', 'var(--graph-accent)', 'page'],
      ['Orphan', 'var(--graph-node)', null],
    ])
  })

  it('accents no node when the active tab has no page open', () => {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    expect(paint(svg).map(([, fill, current]) => [fill, current])).toEqual(
      nodes.map(() => ['var(--graph-node)', null]),
    )
  })

  it("starts a hub's label clear of its node, hovered or not", () => {
    const leaves = Array.from({ length: 36 }, (_, i) => makeNode(`leaf${i}`, `Leaf ${i}`))
    const spokes: GraphEdge[] = leaves.map((leaf) => ({
      source: 'hub',
      target: leaf.id,
      ref_count: 1,
    }))
    const svg = makeSvg()
    const hub = makeNode('hub', 'Hub')
    renderGraphElements(svg, [hub, ...leaves], spokes, NO_ACTIONS).highlight.placeLabels()

    const label = svg.querySelector('g.node[aria-label="Hub"] > text')
    expect(radius(svg, 'Hub')).toBe(12)
    expect(Number(label?.getAttribute('x'))).toBeGreaterThan(12 + 2)
  })

  it('hover and press resize a node from its own radius, so hover never shrinks a hub', () => {
    const leaves = Array.from({ length: 16 }, (_, i) => makeNode(`leaf${i}`, `Leaf ${i}`))
    const spokes: GraphEdge[] = leaves.map((leaf) => ({
      source: 'hub',
      target: leaf.id,
      ref_count: 1,
    }))
    const svg = makeSvg()
    renderGraphElements(svg, [makeNode('hub', 'Hub'), ...leaves], spokes, NO_ACTIONS)
    const hub = svg.querySelector('g.node[aria-label="Hub"]') as Element
    const at = nodeRadius(16)
    expect(at).toBeGreaterThan(8)

    const radii = ['mouseenter', 'pointerdown', 'pointerup', 'mouseleave'].map((type) => {
      hub.dispatchEvent(new Event(type))
      return radius(svg, 'Hub')
    })

    expect(radii).toEqual([at + 2, at - 1, at + 2, at])
  })
})

describe('renderGraphElements — neighbourhood highlight on hover and focus (#5431)', () => {
  // Hub's neighbours are A, B and C; Far hangs off A, so it is two hops from Hub.
  const nodes = [
    makeNode('hub', 'Hub'),
    makeNode('a', 'A'),
    makeNode('b', 'B'),
    makeNode('c', 'C'),
    makeNode('far', 'Far'),
  ]
  const edges: GraphEdge[] = [
    { source: 'hub', target: 'a', ref_count: 1 },
    { source: 'hub', target: 'b', ref_count: 1 },
    { source: 'c', target: 'hub', ref_count: 1 },
    { source: 'a', target: 'far', ref_count: 1 },
  ]
  const edgeNames = ['hub-a', 'hub-b', 'c-hub', 'a-far']

  function render(): SVGSVGElement {
    const svg = makeSvg()
    renderGraphElements(svg, nodes, edges, NO_ACTIONS)
    return svg
  }

  const group = (svg: SVGSVGElement, label: string): Element =>
    svg.querySelector(`g.node[aria-label="${label}"]`) as Element

  /** Inline opacity per node and per edge; '' is undimmed. */
  function opacities(svg: SVGSVGElement): Record<string, string> {
    const out: Record<string, string> = {}
    for (const g of svg.querySelectorAll<SVGGElement>('g.node')) {
      out[g.getAttribute('aria-label') as string] = g.style.opacity
    }
    svg.querySelectorAll<SVGLineElement>('line').forEach((line, i) => {
      out[edgeNames[i] as string] = line.style.opacity
    })
    return out
  }

  const strokeOpacities = (svg: SVGSVGElement): string[] =>
    Array.from(svg.querySelectorAll<SVGLineElement>('line')).map((l) => l.style.strokeOpacity)

  const RESTING = {
    Hub: '',
    A: '',
    B: '',
    C: '',
    Far: '',
    'hub-a': '',
    'hub-b': '',
    'c-hub': '',
    'a-far': '',
  }

  it('hovering a node leaves exactly it, its neighbours and their edges undimmed; leaving restores all', () => {
    const svg = render()

    group(svg, 'Hub').dispatchEvent(new Event('mouseenter'))
    expect(opacities(svg)).toEqual({ ...RESTING, Far: '0.15', 'a-far': '0.15' })
    expect(strokeOpacities(svg)).toEqual(['1', '1', '1', ''])

    group(svg, 'Hub').dispatchEvent(new Event('mouseleave'))
    expect(opacities(svg)).toEqual(RESTING)
    expect(strokeOpacities(svg)).toEqual(['', '', '', ''])
  })

  it('focusing a node highlights its neighbourhood the same way; blur restores all', () => {
    const svg = render()

    group(svg, 'Far').dispatchEvent(new Event('focus'))
    expect(opacities(svg)).toEqual({
      ...RESTING,
      Hub: '0.15',
      B: '0.15',
      C: '0.15',
      'hub-a': '0.15',
      'hub-b': '0.15',
      'c-hub': '0.15',
    })
    expect(strokeOpacities(svg)).toEqual(['', '', '', '1'])

    group(svg, 'Far').dispatchEvent(new Event('blur'))
    expect(opacities(svg)).toEqual(RESTING)
    expect(strokeOpacities(svg)).toEqual(['', '', '', ''])
  })

  it('leaving a hovered node falls back to the focused node instead of clearing', () => {
    const svg = render()
    group(svg, 'Far').dispatchEvent(new Event('focus'))
    const focusedOnly = opacities(svg)
    expect(focusedOnly['Hub']).toBe('0.15')

    group(svg, 'Hub').dispatchEvent(new Event('mouseenter'))
    expect(opacities(svg)['B']).toBe('')
    group(svg, 'Hub').dispatchEvent(new Event('mouseleave'))

    expect(opacities(svg)).toEqual(focusedOnly)
  })

  it('hovering a node outside the focused neighbourhood never dims the focused node', () => {
    const svg = render()
    group(svg, 'Far').dispatchEvent(new Event('focus'))
    group(svg, 'B').dispatchEvent(new Event('mouseenter'))

    expect(opacities(svg)).toMatchObject({ Far: '', A: '0.15', C: '0.15' })
  })

  it('a selection keeps its neighbourhood lit; hovering elsewhere and leaving falls back to it', () => {
    const svg = makeSvg()
    const rendered = renderGraphElements(svg, nodes, edges, NO_ACTIONS, {
      currentPageId: null,
      selectedId: 'far',
    })
    const selectedOnly = {
      ...RESTING,
      Hub: '0.15',
      B: '0.15',
      C: '0.15',
      'hub-a': '0.15',
      'hub-b': '0.15',
      'c-hub': '0.15',
    }
    expect(opacities(svg)).toEqual(selectedOnly)

    group(svg, 'B').dispatchEvent(new Event('mouseenter'))
    expect(opacities(svg)).toMatchObject({ B: '', Hub: '', Far: '', A: '0.15' })
    group(svg, 'B').dispatchEvent(new Event('mouseleave'))
    expect(opacities(svg)).toEqual(selectedOnly)

    rendered.highlight.mark({ currentPageId: null, selectedId: null })
    expect(opacities(svg)).toEqual(RESTING)
  })

  it('hover and focus leave the label size and weight alone', () => {
    const svg = render()
    const label = group(svg, 'Hub').querySelector('text') as SVGTextElement
    const typography = (): Array<string | null> => [
      label.getAttribute('font-size'),
      label.getAttribute('font-weight'),
      label.style.fontSize,
      label.style.fontWeight,
    ]
    const resting = typography()

    group(svg, 'Hub').dispatchEvent(new Event('focus'))
    expect(typography()).toEqual(resting)
    group(svg, 'Hub').dispatchEvent(new Event('mouseenter'))
    expect(typography()).toEqual(resting)
  })

  // happy-dom evaluates neither `@media (prefers-reduced-motion)` nor `var()`,
  // so this pins the stylesheet instead: the transition rule matches the
  // rendered nodes and edges, and its duration is a token that reduced motion
  // scales to zero.
  it('eases opacity with a token duration that reduced motion zeroes', () => {
    const css = readAppCss()
    const rule = /([^{}]+)\{([^}]*transition-property:\s*opacity[^}]*)\}/.exec(css)
    if (!rule) throw new Error('no opacity transition rule in index.css')
    const [, rawSelector, body] = rule as unknown as [string, string, string]
    const selector = rawSelector.replace(/\/\*[\s\S]*?\*\//g, '').trim()
    const svg = render()

    expect(group(svg, 'Hub').matches(selector)).toBe(true)
    expect(svg.querySelector('line')?.matches(selector)).toBe(true)
    const token = /transition-duration:\s*var\((--duration-[a-z]+)\)/.exec(body)?.[1]
    expect(token).toBeDefined()
    expect(css).toMatch(new RegExp(`${token}:\\s*calc\\([^;]*var\\(--motion-scale`))
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{\s*--motion-scale:\s*0;/,
    )
  })
})

describe('labels — one size on screen, haloed, chosen by importance (#5430)', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it('scales the label size and halo as 1/k on every zoom, and reports each zoom end', () => {
    const svg = makeSvg()
    document.body.append(svg)
    const { g } = renderGraphElements(svg, [makeNode('a', 'Alpha')], [], NO_ACTIONS)
    const onZoomEnd = vi.fn()
    const zoomBehavior = setupZoomBehavior(svg, g, onZoomEnd)
    const layer = svg.querySelector('g.nodes-layer') as SVGGElement
    const text = svg.querySelector('g.node > text') as SVGTextElement

    const sizes = [0.1, 1, 4].map((k) => {
      zoomBehavior.transform(select(svg), zoomIdentity.scale(k))
      return [Number(layer.getAttribute('font-size')), Number(layer.getAttribute('stroke-width'))]
    })

    expect(sizes[0]?.[0]).toBeCloseTo(120)
    expect(sizes[0]?.[1]).toBeCloseTo(30)
    expect(sizes[1]).toEqual([12, 3])
    expect(sizes[2]).toEqual([3, 0.75])
    // The label inherits both from the layer.
    expect([text.getAttribute('font-size'), text.getAttribute('stroke-width')]).toEqual([
      null,
      null,
    ])
    expect(onZoomEnd).toHaveBeenCalledTimes(3)
  })

  it('zooms about the middle of the canvas, and a hidden canvas still zooms', () => {
    const svg = makeSvg()
    // As Chromium does for the `100%` width of an element that is not laid out.
    Object.defineProperty(svg, 'width', {
      value: {
        baseVal: {
          get value() {
            throw new DOMException('Could not resolve relative length.', 'NotSupportedError')
          },
        },
      },
    })
    const { g } = renderGraphElements(svg, [makeNode('a', 'Alpha')], [], NO_ACTIONS)
    const zoomBehavior = setupZoomBehavior(svg, g, () => {})
    const zoomedOnceAt = (width: number, height: number) => {
      Object.defineProperty(svg, 'clientWidth', { value: width, configurable: true })
      Object.defineProperty(svg, 'clientHeight', { value: height, configurable: true })
      zoomBehavior.transform(select(svg), zoomIdentity)
      zoomBehavior.scaleBy(select(svg), 2)
      const { k, x, y } = zoomTransform(svg)
      return [k, x, y]
    }

    expect(zoomedOnceAt(400, 200)).toEqual([2, -200, -100])
    expect(zoomedOnceAt(0, 0)).toEqual([2, -DEFAULT_WIDTH / 2, -DEFAULT_HEIGHT / 2])
  })

  it('haloes every label in the canvas colour, hovered or not', () => {
    const svg = makeSvg()
    renderGraphElements(svg, [makeNode('a', 'Alpha'), makeNode('b', 'Beta')], [], NO_ACTIONS)

    const halos = Array.from(svg.querySelectorAll<SVGTextElement>('g.node > text')).map((t) => [
      t.getAttribute('stroke'),
      t.style.paintOrder,
    ])
    expect(halos).toEqual([
      ['var(--background)', 'stroke'],
      ['var(--background)', 'stroke'],
    ])
  })

  // Every node sits on one point and is too small to be labelled by zoom, so a
  // label shows only because it is pinned.
  const nodes = ['hub', 'a', 'b', 'far', 'current', 'selected', 'lone'].map((id) =>
    Object.assign(makeNode(id, id), { x: 0, y: 0 }),
  )
  const edges: GraphEdge[] = [
    { source: 'hub', target: 'a', ref_count: 1 },
    { source: 'b', target: 'hub', ref_count: 1 },
    { source: 'a', target: 'far', ref_count: 1 },
  ]

  function labelled(svg: SVGSVGElement): string[] {
    return Array.from(svg.querySelectorAll('g.node'))
      .filter((g) => g.querySelector('text')?.getAttribute('display') !== 'none')
      .map((g) => g.getAttribute('aria-label') as string)
  }

  it('labels the hovered or focused node and its neighbours, the current page and the selection, whatever they cover', () => {
    const svg = makeSvg()
    const rendered = renderGraphElements(svg, nodes, edges, NO_ACTIONS, {
      currentPageId: 'current',
      selectedId: 'selected',
    })
    const group = (id: string): Element =>
      svg.querySelector(`g.node[aria-label="${id}"]`) as Element

    rendered.highlight.placeLabels()
    expect(labelled(svg)).toEqual(['current', 'selected'])

    group('hub').dispatchEvent(new Event('mouseenter'))
    expect(labelled(svg)).toEqual(['hub', 'a', 'b', 'current', 'selected'])
    group('hub').dispatchEvent(new Event('mouseleave'))
    expect(labelled(svg)).toEqual(['current', 'selected'])

    group('far').dispatchEvent(new Event('focus'))
    expect(labelled(svg)).toEqual(['a', 'far', 'current', 'selected'])
    group('far').dispatchEvent(new Event('blur'))

    rendered.highlight.mark({ currentPageId: null, selectedId: 'hub' })
    expect(labelled(svg)).toEqual(['hub', 'a', 'b'])
  })

  it('gives the first place to the hovered node, then the focused, the selected and the current page', () => {
    const svg = makeSvg()
    // Lower by a pixel, the last two have room for one name below the first two's.
    const middle = nodes.map((n) =>
      Object.assign({}, n, {
        x: DEFAULT_WIDTH / 2,
        y: DEFAULT_HEIGHT / 2 + (n.id === 'selected' || n.id === 'current' ? 1 : 0),
      }),
    )
    const { highlight } = renderGraphElements(svg, middle, [], NO_ACTIONS, {
      currentPageId: 'current',
      selectedId: 'selected',
    })
    highlight.hover('far')
    highlight.focus('lone')

    const place = (id: string): (string | null)[] => {
      const label = svg.querySelector(`g.node[aria-label="${id}"] > text`)
      return ['text-anchor', 'x', 'y'].map((name) => label?.getAttribute(name) ?? null)
    }
    // Right of the dot, left of it, below, and right again where no side is free.
    const away = String(nodeRadius(0) + LABEL_GAP)
    expect(['far', 'lone', 'selected', 'current'].map(place)).toEqual([
      ['start', away, '0'],
      ['end', `-${away}`, '0'],
      ['middle', '0', away],
      ['start', away, '0'],
    ])
  })
})

describe('renderGraphElements —  native SVG <title> tooltip', () => {
  it('appends a <title> child carrying the full label inside each node <g>', () => {
    const svg = makeSvg()
    const longLabel = 'A very long page title that exceeds twenty characters'
    const nodes: GraphNode[] = [makeNode('a', 'Short'), makeNode('b', longLabel)]
    const edges: GraphEdge[] = []

    renderGraphElements(svg, nodes, edges, NO_ACTIONS)

    const groups = svg.querySelectorAll('g.node')
    expect(groups).toHaveLength(2)

    const titleTexts = Array.from(svg.querySelectorAll('g.node > title')).map((t) => t.textContent)
    expect(titleTexts).toHaveLength(2)
    expect(titleTexts).toContain('Short')
    expect(titleTexts).toContain(longLabel)
  })

  it('puts a page’s icon in its tooltip only, and follows a change', () => {
    const svg = makeSvg()
    const marks = { currentPageId: null, selectedId: null }
    const { node } = renderGraphElements(
      svg,
      [makeNode('a', 'Garden'), makeNode('b', 'Plain')],
      [],
      NO_ACTIONS,
      { ...marks, icons: new Map([['a', '🌱']]) },
    )
    const tooltips = () => [...svg.querySelectorAll('g.node > title')].map((el) => el.textContent)
    expect(tooltips()).toEqual(['🌱 Garden', 'Plain'])
    expect(svg.querySelector('g.node')).toHaveAttribute('aria-label', 'Garden')
    expect([...svg.querySelectorAll('g.node > text')].map((el) => el.textContent)).not.toContain(
      '🌱 Garden',
    )

    markNodes(node, { ...marks, icons: new Map([['b', '🌳']]) })
    expect(tooltips()).toEqual(['Garden', '🌳 Plain'])
  })

  it('renders the truncated label in <text> while <title> keeps the full label', () => {
    const svg = makeSvg()
    const longLabel = 'This particular page has a very long title beyond twenty chars'
    const nodes: GraphNode[] = [makeNode('a', longLabel)]

    renderGraphElements(svg, nodes, [], NO_ACTIONS)

    const text = svg.querySelector('g.node > text')
    const title = svg.querySelector('g.node > title')
    expect(text?.textContent).toBe(`${longLabel.slice(0, 20)}\u2026`)
    expect(title?.textContent).toBe(longLabel)
  })

  it('labels a page in a namespace by its own name, and in full once selected or in the tooltip (#8028)', () => {
    const svg = makeSvg()
    const path = 'Private & Shared/Projects/Kitchen renovation'
    const long = 'Areas/A very long page title that exceeds twenty characters'
    const { node } = renderGraphElements(
      svg,
      [makeNode('a', path), makeNode('b', long)],
      [],
      NO_ACTIONS,
    )
    const labels = () => [...svg.querySelectorAll('g.node > text')].map((el) => el.textContent)
    expect(labels()).toEqual(['Kitchen renovation', 'A very long page tit…'])
    expect(svg.querySelector('g.node')).toHaveAttribute('aria-label', path)
    expect(svg.querySelector('g.node > title')).toHaveTextContent(path)

    markNodes(node, { currentPageId: null, selectedId: 'a' })
    expect(labels()[0]).toBe(path)
  })
})

describe('renderGraphElements \u2014 #1725 accessible name + roving tabindex', () => {
  it('sets an explicit aria-label per node (not only the child <title>)', () => {
    const svg = makeSvg()
    const nodes: GraphNode[] = [makeNode('a', 'Alpha'), makeNode('b', 'Beta')]

    renderGraphElements(svg, nodes, [], NO_ACTIONS)

    const labels = Array.from(svg.querySelectorAll('g.node')).map((g) =>
      g.getAttribute('aria-label'),
    )
    expect(labels).toEqual(['Alpha', 'Beta'])
  })

  it('makes exactly one node tabbable (roving tabindex), the rest -1', () => {
    const svg = makeSvg()
    const nodes: GraphNode[] = [makeNode('a', 'A'), makeNode('b', 'B'), makeNode('c', 'C')]

    renderGraphElements(svg, nodes, [], NO_ACTIONS)

    const tabindexes = Array.from(svg.querySelectorAll('g.node')).map((g) =>
      g.getAttribute('tabindex'),
    )
    expect(tabindexes.filter((t) => t === '0')).toHaveLength(1)
    expect(tabindexes).toEqual(['0', '-1', '-1'])
  })

  it('arrow keys move to the nearest node in that direction on screen, not in array order', () => {
    const svg = makeSvg()
    document.body.append(svg)
    const at = (id: string, x: number, y: number): GraphNode => ({ ...makeNode(id, id), x, y })
    // Array order is unrelated to the picture. Side sits nearer to Origin than
    // Right does, but far off the horizontal, so ArrowRight skips it. Nothing
    // is above Origin, so ArrowUp stays put.
    const nodes = [
      at('Origin', 0, 0),
      at('Below', 10, 100),
      at('FarRight', 300, 5),
      at('Left', -100, 5),
      at('Side', 40, 60),
      at('Right', 100, 0),
    ]
    renderGraphElements(svg, nodes, [], NO_ACTIONS)
    const group = (label: string): SVGGElement =>
      svg.querySelector(`g.node[aria-label="${label}"]`) as SVGGElement

    const landing = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].map((key) => {
      group('Origin').focus()
      group('Origin').dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
      return document.activeElement?.getAttribute('aria-label')
    })

    expect(landing).toEqual(['Right', 'Left', 'Below', 'Origin'])
    expect(svg.querySelectorAll('g.node[tabindex="0"]')).toHaveLength(1)

    svg.remove()
  })
})

describe('renderGraphElements — select, then open on purpose (#5435)', () => {
  const nodes = [makeNode('a', 'Alpha'), makeNode('b', 'A page title longer than twenty')]

  function setup(selectedId: string | null = null) {
    const svg = makeSvg()
    document.body.append(svg)
    const actions = { select: vi.fn(), open: vi.fn(), openInNewTab: vi.fn(), reveal: vi.fn() }
    renderGraphElements(svg, nodes, [], actions, { currentPageId: 'a', selectedId })
    const group = (id: string): SVGGElement =>
      svg.querySelectorAll<SVGGElement>('g.node')[id === 'a' ? 0 : 1] as SVGGElement
    return { svg, actions, group }
  }

  afterEach(() => {
    document.body.replaceChildren()
  })

  it('a click selects a node without opening it; a click on the selected node opens it', () => {
    const { actions, group } = setup('a')

    group('b').dispatchEvent(new MouseEvent('click'))
    expect(actions.select.mock.calls).toEqual([['b', 'A page title longer than twenty']])
    expect(actions.open).not.toHaveBeenCalled()

    group('a').dispatchEvent(new MouseEvent('click'))
    expect(actions.open.mock.calls).toEqual([['a', 'Alpha']])
    expect(actions.select).toHaveBeenCalledTimes(1)
  })

  it('Ctrl-, Cmd- and middle-click open a new tab; a right-button auxclick does nothing', () => {
    const { actions, group } = setup()
    const middle = new MouseEvent('auxclick', { button: 1, cancelable: true })

    group('a').dispatchEvent(new MouseEvent('click', { ctrlKey: true }))
    group('a').dispatchEvent(new MouseEvent('click', { metaKey: true }))
    group('b').dispatchEvent(middle)
    group('b').dispatchEvent(new MouseEvent('auxclick', { button: 2 }))

    expect(actions.openInNewTab.mock.calls).toEqual([
      ['a', 'Alpha'],
      ['a', 'Alpha'],
      ['b', 'A page title longer than twenty'],
    ])
    expect(middle.defaultPrevented).toBe(true)
    expect(actions.select).not.toHaveBeenCalled()
    expect(actions.open).not.toHaveBeenCalled()
  })

  it('Space selects and Enter opens, each without the default action', () => {
    const { actions, group } = setup()
    const space = new KeyboardEvent('keydown', { key: ' ', cancelable: true })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })

    group('b').dispatchEvent(space)
    group('b').dispatchEvent(enter)

    expect(actions.select.mock.calls).toEqual([['b', 'A page title longer than twenty']])
    expect(actions.open.mock.calls).toEqual([['b', 'A page title longer than twenty']])
    expect([space.defaultPrevented, enter.defaultPrevented]).toEqual([true, true])
  })

  it('the selected node is the one option selected, takes the accent and shows its full title', () => {
    const { svg } = setup('b')

    const marks = Array.from(svg.querySelectorAll('g.node')).map((g) => [
      g.getAttribute('role'),
      g.getAttribute('aria-selected'),
      g.getAttribute('aria-current'),
      g.querySelector('circle:nth-child(2)')?.getAttribute('fill'),
      g.querySelector('text')?.textContent,
    ])
    expect(marks).toEqual([
      ['option', 'false', 'page', 'var(--graph-node)', 'Alpha'],
      ['option', 'true', null, 'var(--graph-accent)', 'A page title longer than twenty'],
    ])
  })

  it('reveals the node an arrow key moves to, not one focused by a click', () => {
    const { actions, group } = setup()

    group('a').focus()
    group('a').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', cancelable: true }))

    expect(document.activeElement).toBe(group('b'))
    expect(actions.reveal.mock.calls.map(([d]) => (d as GraphNode).id)).toEqual(['b'])
  })

  it('a double-click on a node never reaches the zoom behind it', () => {
    const { svg, group } = setup()
    const zoomedOnDoubleClick = vi.fn()
    svg.addEventListener('dblclick', zoomedOnDoubleClick)

    group('a').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))

    expect(zoomedOnDoubleClick).not.toHaveBeenCalled()
  })
})

describe('renderGraphElements — type a name to move to a node (#5435)', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  function setup(nodes: GraphNode[]) {
    vi.useFakeTimers()
    const svg = makeSvg()
    document.body.append(svg)
    const actions = { select: vi.fn(), open: vi.fn(), openInNewTab: vi.fn(), reveal: vi.fn() }
    renderGraphElements(svg, nodes, [], actions)
    const group = (label: string): SVGGElement =>
      svg.querySelector(`g.node[aria-label="${label}"]`) as SVGGElement
    const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
      document.activeElement?.dispatchEvent(event)
      return event
    }
    const focused = (): string | null | undefined =>
      document.activeElement?.getAttribute('aria-label')
    const revealed = (): string[] => actions.reveal.mock.calls.map(([d]) => (d as GraphNode).label)
    return { actions, group, press, focused, revealed }
  }

  it('typing a prefix focuses the first node after the focused one that starts with it, and reveals it', () => {
    const { group, press, focused, revealed } = setup(
      ['Alpha', 'Bravo', 'Beta', 'Charlie'].map((l) => makeNode(l, l)),
    )
    group('Alpha').focus()

    press('b')
    press('E')
    expect([focused(), revealed()]).toEqual(['Beta', ['Bravo', 'Beta']])
    expect(group('Beta').getAttribute('tabindex')).toBe('0')

    // A pause starts a new search instead of looking for "bec".
    vi.advanceTimersByTime(600)
    press('c')
    expect(focused()).toBe('Charlie')
  })

  it('typing finds a page in a namespace by the name on its label, or by its full path (#8028)', () => {
    const { group, press, focused } = setup(
      ['Alpha', 'Work/Kitchen', 'Wood'].map((l) => makeNode(l, l)),
    )
    group('Alpha').focus()

    press('k')
    expect(focused()).toBe('Work/Kitchen')

    group('Alpha').focus()
    vi.advanceTimersByTime(600)
    for (const key of 'work') press(key)
    expect(focused()).toBe('Work/Kitchen')
  })

  it('typing the same letter again cycles through the nodes starting with it', () => {
    const { group, press, focused } = setup(
      ['Bravo', 'Alpha', 'Beta', 'Bob'].map((l) => makeNode(l, l)),
    )
    group('Alpha').focus()

    const landing = ['b', 'b', 'b', 'b'].map((key) => {
      press(key)
      return focused()
    })

    expect(landing).toEqual(['Beta', 'Bob', 'Bravo', 'Beta'])
  })

  it('reaches a node that no arrow key leads to', () => {
    const at = (label: string, x: number, y: number): GraphNode => ({
      ...makeNode(label, label),
      x,
      y,
    })
    const nodes = [
      at('Ash', 20, 50),
      at('Birch', 70, 50),
      at('Cedar', 10, 90),
      at('Hidden', 40, 70),
      at('Elm', 60, 90),
    ]
    const { group, press, focused } = setup(nodes)

    const byArrows = new Set<string | null | undefined>()
    for (const { label } of nodes) {
      for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
        group(label).focus()
        press(key)
        byArrows.add(focused())
      }
    }
    expect(byArrows.has('Hidden')).toBe(false)

    group('Ash').focus()
    press('h')
    expect(focused()).toBe('Hidden')
  })

  it('leaves keys with Ctrl, Cmd or Alt, Space, and the zoom shortcuts alone', () => {
    resetAllShortcuts()
    const { actions, group, press, focused } = setup(
      ['Alpha', 'Bravo', '0 Inbox'].map((l) => makeNode(l, l)),
    )
    group('Alpha').focus()

    const ignored = [
      press('b', { ctrlKey: true }),
      press('b', { metaKey: true }),
      press('b', { altKey: true }),
      press('0'),
    ]
    expect(ignored.map((e) => e.defaultPrevented)).toEqual([false, false, false, false])
    expect(focused()).toBe('Alpha')
    expect(actions.reveal).not.toHaveBeenCalled()

    press(' ')
    expect(focused()).toBe('Alpha')
    expect(actions.select.mock.calls).toEqual([['Alpha', 'Alpha']])

    press('b')
    expect(focused()).toBe('Bravo')
  })
})

describe('wheelStep — one notch zooms one step (#8028)', () => {
  // The test DOM's WheelEvent drops `ctrlKey`.
  const step = (init: WheelEventInit) =>
    wheelStep({ deltaMode: 0, ctrlKey: false, ...init } as WheelEvent)

  it('leaves a trackpad pinch and a plain notch as d3-zoom has them', () => {
    expect(step({ deltaY: -4, ctrlKey: true })).toBeCloseTo(0.08)
    expect(step({ deltaY: 7.5, ctrlKey: true })).toBeCloseTo(-0.15)
    expect(step({ deltaY: 100 })).toBeCloseTo(-0.2)
    expect(step({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(-0.15)
    expect(step({ deltaY: 0.1, deltaMode: 2 })).toBeCloseTo(-0.1)
  })

  it('holds a notch with Ctrl, in either direction, to a quarter of a doubling', () => {
    expect(step({ deltaY: -100, ctrlKey: true })).toBe(0.25)
    expect(step({ deltaY: 120, ctrlKey: true })).toBe(-0.25)
  })
})

describe('revealTransform — pan a focused node into view (#5435)', () => {
  const zoomed = zoomIdentity.translate(50, 20).scale(1.5)

  it('centres an off-screen node at the current scale', () => {
    const node = { x: 900, y: -300 }
    expect(zoomed.apply([node.x, node.y])[0]).toBeGreaterThan(800)

    const target = revealTransform(zoomed, node, 800, 600)

    expect(target?.k).toBe(1.5)
    expect(target?.apply([node.x, node.y])).toEqual([400, 300])
  })

  it('leaves the view alone while the node is on screen with padding to spare', () => {
    expect(revealTransform(zoomed, { x: 100, y: 100 }, 800, 600)).toBeNull()
    expect(revealTransform(zoomed, { x: 480, y: 100 }, 800, 600)).not.toBeNull()
  })
})

// \u2500\u2500 createZoomKeyHandler \u2014 keyboard zoom (graphZoomIn/Out/Reset)
// \u2500\u2500\u2500\u2500\u2500\u2500
//
// Moved the graph zoom chords out of GraphView into rebindable catalog
// entries (`graphZoomIn = '+ / =', graphZoomOut = '-', graphZoomReset = '0'`).
// `createZoomKeyHandler` is the keydown listener that routes each catalog
// binding to the matching d3-zoom transform. We drive real KeyboardEvents
// through it and assert the zoom-behaviour dispatch for every binding (the
// key\u2192action contract), including the `+ / =` alternative and the
// editable-target guard.
describe('createZoomKeyHandler \u2014 keyboard zoom dispatch (#1172)', () => {
  afterEach(() => {
    resetAllShortcuts()
  })

  /** A d3-zoom behaviour stub exposing the two methods the handler calls. */
  function makeZoomBehavior() {
    // `scaleBy` / `transform` receive the transition selection as their first
    // arg; the handler builds that from `select(svg).transition()`. We only
    // assert the second arg (the zoom factor).
    return {
      scaleBy: vi.fn(),
      transform: vi.fn(),
    }
  }

  function press(handler: (e: KeyboardEvent) => void, init: KeyboardEventInit): void {
    handler(new KeyboardEvent('keydown', init))
  }

  it('graphZoomIn (`+`) scales by the zoom step', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const handler = createZoomKeyHandler(svg, zb as any, vi.fn())

    press(handler, { key: '+' })

    expect(zb.scaleBy).toHaveBeenCalledTimes(1)
    expect(zb.scaleBy.mock.calls[0]?.[1]).toBe(ZOOM_STEP)
  })

  it('graphZoomIn also fires on the `=` alternative (`+ / =`)', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const handler = createZoomKeyHandler(svg, zb as any, vi.fn())

    press(handler, { key: '=' })

    expect(zb.scaleBy).toHaveBeenCalledTimes(1)
    expect(zb.scaleBy.mock.calls[0]?.[1]).toBe(ZOOM_STEP)
  })

  it('graphZoomOut (`-`) scales by the inverse step', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const handler = createZoomKeyHandler(svg, zb as any, vi.fn())

    press(handler, { key: '-' })

    expect(zb.scaleBy).toHaveBeenCalledTimes(1)
    expect(zb.scaleBy.mock.calls[0]?.[1]).toBeCloseTo(1 / ZOOM_STEP)
    expect(zb.transform).not.toHaveBeenCalled()
  })

  it('graphZoomReset (`0`) fits the graph to the view', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const fitToView = vi.fn()
    const handler = createZoomKeyHandler(svg, zb as any, fitToView)

    press(handler, { key: '0' })

    expect(fitToView).toHaveBeenCalledTimes(1)
    expect(zb.scaleBy).not.toHaveBeenCalled()
  })

  it('ignores the zoom keys when focus is in an editable target', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const fitToView = vi.fn()
    const handler = createZoomKeyHandler(svg, zb as any, fitToView)

    const input = document.createElement('input')
    document.body.append(input)
    try {
      // Re-target the event at the editable element.
      const e = new KeyboardEvent('keydown', { key: '0' })
      Object.defineProperty(e, 'target', { value: input })
      handler(e)
      expect(fitToView).not.toHaveBeenCalled()
      expect(zb.scaleBy).not.toHaveBeenCalled()
    } finally {
      input.remove()
    }
  })

  it('ignores unrelated keys', () => {
    const svg = makeSvg()
    const zb = makeZoomBehavior()
    const fitToView = vi.fn()
    const handler = createZoomKeyHandler(svg, zb as any, fitToView)

    press(handler, { key: 'x' })

    expect(zb.scaleBy).not.toHaveBeenCalled()
    expect(fitToView).not.toHaveBeenCalled()
  })
})

// ── #3308 finding 3: graph zoom transitions honour prefers-reduced-motion ──
//
// d3 transitions are rAF-driven JavaScript, so the app's global
// `@media (prefers-reduced-motion: reduce)` CSS rule cannot suppress them.
// `reducedMotionDuration` collapses the duration to 0 (the transform is
// still applied — it just jumps), and every keyboard-zoom call site routes
// its duration through it.
describe('reduced-motion graph zoom (#3308)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetAllShortcuts()
  })

  function setReducedMotion(matches: boolean): void {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) => ({ matches, media: query }) as MediaQueryList,
    )
  }

  /** The `duration()` of the transition selection handed to d3-zoom. */
  function transitionDuration(call: unknown[] | undefined): number {
    const transition = call?.[0] as { duration: () => number }
    return transition.duration()
  }

  function makeZoomBehavior() {
    return { scaleBy: vi.fn(), transform: vi.fn() }
  }

  it('#3308: reducedMotionDuration returns 0 when reduced motion is requested', () => {
    setReducedMotion(true)
    expect(reducedMotionDuration(ZOOM_BUTTON_DURATION_MS)).toBe(0)
    expect(reducedMotionDuration(ZOOM_FIT_DURATION_MS)).toBe(0)
  })

  it('#3308: reducedMotionDuration passes the duration through otherwise', () => {
    setReducedMotion(false)
    expect(reducedMotionDuration(ZOOM_BUTTON_DURATION_MS)).toBe(ZOOM_BUTTON_DURATION_MS)
    expect(reducedMotionDuration(ZOOM_FIT_DURATION_MS)).toBe(ZOOM_FIT_DURATION_MS)
  })

  it('#3308: reducedMotionDuration reads matchMedia at call time, not module load', () => {
    setReducedMotion(false)
    expect(reducedMotionDuration(ZOOM_BUTTON_DURATION_MS)).toBe(ZOOM_BUTTON_DURATION_MS)
    // The OS preference flips mid-session — the next call must honour it.
    setReducedMotion(true)
    expect(reducedMotionDuration(ZOOM_BUTTON_DURATION_MS)).toBe(0)
  })

  it('#3308: keyboard zoom in/out transitions have duration 0 under reduced motion', () => {
    setReducedMotion(true)
    const svg = makeSvg()

    const zoomIn = makeZoomBehavior()
    createZoomKeyHandler(svg, zoomIn as never, vi.fn())(new KeyboardEvent('keydown', { key: '+' }))
    expect(transitionDuration(zoomIn.scaleBy.mock.calls[0])).toBe(0)

    const zoomOut = makeZoomBehavior()
    createZoomKeyHandler(svg, zoomOut as never, vi.fn())(new KeyboardEvent('keydown', { key: '-' }))
    expect(transitionDuration(zoomOut.scaleBy.mock.calls[0])).toBe(0)
  })

  it('#3308: keyboard zoom transitions keep their animated durations otherwise', () => {
    setReducedMotion(false)
    const svg = makeSvg()

    const zoomIn = makeZoomBehavior()
    createZoomKeyHandler(svg, zoomIn as never, vi.fn())(new KeyboardEvent('keydown', { key: '+' }))
    expect(transitionDuration(zoomIn.scaleBy.mock.calls[0])).toBe(ZOOM_BUTTON_DURATION_MS)
  })
})

// ── #2194: transferable Float32Array position (un)packing ──────────────

describe('packPositions / unpackPositions — transferable tick round-trip (#2194)', () => {
  it('packs {x,y}[] into a flat Float32Array [x0,y0,x1,y1,…]', () => {
    const buf = packPositions([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
      { x: 5, y: 6 },
    ])
    expect(buf).toBeInstanceOf(Float32Array)
    expect(buf).toHaveLength(6)
    expect(Array.from(buf)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('coalesces undefined x/y to 0 (a node d3 has not yet placed)', () => {
    const buf = packPositions([{}, { x: 7 }, { y: 9 }])
    expect(Array.from(buf)).toEqual([0, 0, 7, 0, 0, 9])
  })

  it('round-trips pack → unpack back to {id,x,y}[] given the fixed id order', () => {
    const nodes = [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]
    const ids = ['a', 'b']
    const buf = packPositions(nodes)
    // Whole-number floats survive Float32 exactly.
    expect(unpackPositions(buf, ids)).toEqual([
      { id: 'a', x: 10, y: 20 },
      { id: 'b', x: 30, y: 40 },
    ])
  })

  it('unpacks only as many entries as the shorter of ids / buffer length', () => {
    // A tick packed for 3 nodes but only 2 ids known (e.g. a stale tick that
    // raced an `update` shrinking the set): read the safe prefix, no overrun.
    const buf = Float32Array.from([1, 1, 2, 2, 3, 3])
    expect(unpackPositions(buf, ['a', 'b'])).toEqual([
      { id: 'a', x: 1, y: 1 },
      { id: 'b', x: 2, y: 2 },
    ])
    // Fewer buffer entries than ids: only the covered ids come back.
    expect(unpackPositions(Float32Array.from([9, 8]), ['a', 'b', 'c'])).toEqual([
      { id: 'a', x: 9, y: 8 },
    ])
  })

  it('an empty node set packs to a zero-length buffer and unpacks to []', () => {
    const buf = packPositions([])
    expect(buf).toHaveLength(0)
    expect(unpackPositions(buf, [])).toEqual([])
  })
})
