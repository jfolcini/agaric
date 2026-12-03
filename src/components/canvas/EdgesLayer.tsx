/**
 * EdgesLayer — a canvas's connectors (#7214): one SVG in the world, under the cards, with a path
 * for each connector between two cards of the scene and one for its arrowheads.
 *
 * React renders which connectors there are and how each looks; where each runs is written to the
 * DOM whenever the scene changes, and only for the connectors whose cards moved or grew, so a
 * drag frame renders nothing in React. Not culled: the SVG moves with the world, so a pan costs
 * it nothing, and it draws at every tier. It takes no pointer events: a click finds a connector
 * by its distance (`CanvasStore.edgeAt`). The selected connector is ringed like a selected card:
 * a gap and a ring of one width on screen whatever the zoom (`--canvas-zoom`).
 */

import type React from 'react'
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

import { connectorPaths } from '@/components/canvas/engine/geometry'
import { drawnEdges, type SceneCard, type SceneEdge } from '@/components/canvas/engine/scene'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import type { CanvasEdge } from '@/lib/canvas-props'
import { cn } from '@/lib/utils'

export const DASHES: Readonly<Record<NonNullable<CanvasEdge['line']>, string>> = {
  dashed: '8 6',
  dotted: '2 5',
}

/**
 * The connectors to draw, as one array until a card's connectors or the set of cards change: a
 * card that only moves keeps it, and the layer does not render.
 */
export function useDrawnEdges(store: CanvasStore): readonly SceneEdge[] {
  const subscribe = useCallback((notify: () => void) => store.subscribe('scene', notify), [store])
  const [read] = useState(() => {
    let order: readonly string[] | null = null
    const held = new Map<string, ReadonlyMap<string, string> | undefined>()
    let edges: readonly SceneEdge[] = []
    return (): readonly SceneEdge[] => {
      const same = (id: string): boolean => store.cards.get(id)?.edges === held.get(id)
      if (order === store.order && store.order.every(same)) return edges
      order = store.order
      held.clear()
      for (const id of order) held.set(id, store.cards.get(id)?.edges)
      edges = drawnEdges(store.cards, store.order)
      return edges
    }
  })
  return useSyncExternalStore(subscribe, read)
}

function useSelectedEdge(store: CanvasStore): EdgeEnds | null {
  const subscribe = useCallback(
    (notify: () => void) => store.subscribe('selection', notify),
    [store],
  )
  return useSyncExternalStore(subscribe, () => store.selectedEdge)
}

/** The selection ring's paths, under the line: its outer edge, then the gap inside it. */
const RING = [
  { stroke: 'var(--primary)', screenPx: 6 },
  { stroke: 'var(--background)', screenPx: 2 },
] as const

/** What a connector was last drawn between: its cards' records and their text heights. */
interface DrawnAt {
  a: SceneCard
  b: SceneCard
  ha: number
  hb: number
}

export interface EdgesLayerProps {
  store: CanvasStore
}

export function EdgesLayer({ store }: EdgesLayerProps): React.ReactElement {
  const edges = useDrawnEdges(store)
  const selected = useSelectedEdge(store)
  const svgRef = useRef<SVGSVGElement>(null)

  useLayoutEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    // A card's record is replaced whenever its rect changes, so its identity says it moved.
    const drawnAt: Array<DrawnAt | undefined> = []
    const draw = (): void => {
      edges.forEach(({ source, target, edge }, i) => {
        const a = store.cards.get(source)
        const b = store.cards.get(target)
        const g = svg.children[i]
        if (!a || !b || !g) return
        const ha = store.textHeight(source)
        const hb = store.textHeight(target)
        const at = drawnAt[i]
        if (at && at.a === a && at.b === b && at.ha === ha && at.hb === hb) return
        drawnAt[i] = { a, b, ha, hb }
        const [from, to] = [store.drawnRect(source), store.drawnRect(target)]
        if (!from || !to) return
        const { line, heads } = connectorPaths(from, to, edge.ends)
        for (const part of g.querySelectorAll('[data-part="line"], [data-part="selection"]')) {
          part.setAttribute('d', line)
        }
        g.querySelector('[data-part="heads"]')?.setAttribute('d', heads)
      })
    }
    draw()
    return store.subscribe('scene', draw)
    // A ring mounts with no path: a new selection draws every connector again.
  }, [store, edges, selected])

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width="1"
      height="1"
    >
      {edges.map(({ source, target, edge }) => {
        const isSelected = selected?.source === source && selected.target === target
        return (
          <g
            key={`${source}>${target}`}
            // The default colour is a token with 3:1 on the canvas in every theme.
            className={cn(edge.color === undefined && 'text-muted-foreground')}
            style={edge.color === undefined ? undefined : { color: `var(--accent-${edge.color})` }}
            data-testid="canvas-edge"
            data-edge-source={source}
            data-edge-target={target}
            data-ends={edge.ends ?? 'end'}
            data-line={edge.line ?? 'solid'}
            data-selected={isSelected ? '' : undefined}
          >
            {isSelected &&
              RING.map(({ stroke, screenPx }) => (
                <path
                  key={stroke}
                  data-part="selection"
                  fill="none"
                  stroke={stroke}
                  strokeLinecap="round"
                  // The line's own width, which scales, plus a width on screen that does not.
                  style={{ strokeWidth: `calc(2px + ${screenPx}px / var(--canvas-zoom, 1))` }}
                />
              ))}
            <path
              data-part="line"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeDasharray={edge.line === undefined ? undefined : DASHES[edge.line]}
            />
            <path data-part="heads" fill="currentColor" />
          </g>
        )
      })}
    </svg>
  )
}
