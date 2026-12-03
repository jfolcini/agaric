/**
 * EdgesLayer — a canvas's connectors (#7214): one SVG in the world, under the cards, with a path
 * for each connector between two cards of the scene and one for its arrowheads.
 *
 * React renders which connectors there are and how each looks; where each runs is written to the
 * DOM whenever the scene changes, and only for the connectors whose cards moved or grew, so a
 * drag frame renders nothing in React. Not culled: the SVG moves with the world, so a pan costs
 * it nothing, and it draws at every tier.
 */

import type React from 'react'
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

import { connectorPaths } from '@/components/canvas/engine/geometry'
import { drawnEdges, type SceneEdge } from '@/components/canvas/engine/scene'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { drawnCard } from '@/components/canvas/engine/useConnectSession'
import type { CanvasEdge, CanvasRect } from '@/lib/canvas-props'
import { cn } from '@/lib/utils'

const DASHES: Readonly<Record<NonNullable<CanvasEdge['line']>, string>> = {
  dashed: '8 6',
  dotted: '2 5',
}

/**
 * The connectors to draw, as one array until a card's connectors or the set of cards change: a
 * card that only moves keeps it, and the layer does not render.
 */
function useDrawnEdges(store: CanvasStore): readonly SceneEdge[] {
  const subscribe = useCallback((notify: () => void) => store.subscribe('scene', notify), [store])
  const [read] = useState(() => {
    let order: readonly string[] | null = null
    let held: ReadonlyArray<ReadonlyMap<string, string> | undefined> = []
    let edges: readonly SceneEdge[] = []
    return (): readonly SceneEdge[] => {
      const now = store.order.map((id) => store.cards.get(id)?.edges)
      if (order === store.order && now.every((e, i) => e === held[i])) return edges
      order = store.order
      held = now
      edges = drawnEdges(store.cards, store.order)
      return edges
    }
  })
  return useSyncExternalStore(subscribe, read)
}

const boxKey = (r: CanvasRect): string => `${r.x},${r.y},${r.w},${r.h}`

export interface EdgesLayerProps {
  store: CanvasStore
}

export function EdgesLayer({ store }: EdgesLayerProps): React.ReactElement {
  const edges = useDrawnEdges(store)
  const svgRef = useRef<SVGSVGElement>(null)

  useLayoutEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    // The boxes each connector was last drawn between.
    const drawnAt: string[] = []
    const draw = (): void => {
      edges.forEach(({ source, target, edge }, i) => {
        const [a, b, g] = [drawnCard(store, source), drawnCard(store, target), svg.children[i]]
        if (!a || !b || !g) return
        const at = `${boxKey(a)} ${boxKey(b)}`
        if (drawnAt[i] === at) return
        drawnAt[i] = at
        const { line, heads } = connectorPaths(a, b, edge.ends)
        g.querySelector('[data-part="line"]')?.setAttribute('d', line)
        g.querySelector('[data-part="heads"]')?.setAttribute('d', heads)
      })
    }
    draw()
    return store.subscribe('scene', draw)
  }, [store, edges])

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width="1"
      height="1"
    >
      {edges.map(({ source, target, edge }) => (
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
        >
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
      ))}
    </svg>
  )
}
