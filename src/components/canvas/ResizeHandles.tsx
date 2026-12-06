/**
 * ResizeHandles — the eight handles of a single selected card (#7214), at its corners and side
 * midpoints; dragging one resizes the card (`useCanvasGestures`).
 *
 * They sit in the world, over every card, so a pan or a resize carries them in the same frame as
 * the card with no work of their own. Each is scaled against the zoom to keep one size on screen.
 * The zoom they read moves once a camera gesture ends, so they hide while one is under way
 * (`data-moving`, from the controller). On a touch screen each takes a finger on a 44 px area
 * around it (`touch-hit-area`); a touch phone, which only views the canvas, shows none
 * (`CanvasView`).
 */

import type React from 'react'
import { useCallback, useSyncExternalStore } from 'react'

import { type Handle, HANDLES } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { cn } from '@/lib/utils'

/** Where each handle sits on the card's drawn box, and the cursor it shows. */
const PLACES: Readonly<Record<Handle, { left: string; top: string; cursor: string }>> = {
  nw: { left: '0%', top: '0%', cursor: 'cursor-nwse-resize' },
  n: { left: '50%', top: '0%', cursor: 'cursor-ns-resize' },
  ne: { left: '100%', top: '0%', cursor: 'cursor-nesw-resize' },
  e: { left: '100%', top: '50%', cursor: 'cursor-ew-resize' },
  se: { left: '100%', top: '100%', cursor: 'cursor-nwse-resize' },
  s: { left: '50%', top: '100%', cursor: 'cursor-ns-resize' },
  sw: { left: '0%', top: '100%', cursor: 'cursor-nesw-resize' },
  w: { left: '0%', top: '50%', cursor: 'cursor-ew-resize' },
}

export interface ResizeHandlesProps {
  store: CanvasStore
  /** The camera's zoom when its last gesture ended. */
  zoom: number
}

export function ResizeHandles({ store, zoom }: ResizeHandlesProps): React.ReactElement | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      const offs = [store.subscribe('selection', notify), store.subscribe('scene', notify)]
      return () => {
        for (const off of offs) off()
      }
    },
    [store],
  )
  const id = useSyncExternalStore(subscribe, () =>
    store.selection.size === 1 ? (store.selection.values().next().value ?? null) : null,
  )
  const card = useSyncExternalStore(subscribe, () =>
    id === null ? undefined : store.cards.get(id),
  )
  const height = useSyncExternalStore(subscribe, () =>
    id === null ? 0 : (store.drawnRect(id)?.h ?? 0),
  )
  if (!card) return null
  return (
    <div
      aria-hidden="true"
      // Over the card being edited too, which is raised over the other cards (`CardView`).
      className="pointer-events-none absolute top-0 left-0 z-20 in-data-moving:hidden"
      style={{
        transform: `translate(${card.x}px, ${card.y}px)`,
        width: card.w,
        height,
      }}
      data-testid="canvas-handles"
    >
      {HANDLES.map((handle) => (
        <div
          key={handle}
          className={cn(
            'pointer-events-auto absolute size-2.5 touch-hit-area rounded-[2px] border-2 border-primary bg-background',
            PLACES[handle].cursor,
          )}
          style={{
            left: PLACES[handle].left,
            top: PLACES[handle].top,
            transform: `translate(-50%, -50%) scale(${1 / zoom})`,
          }}
          data-testid="canvas-resize-handle"
          data-handle={handle}
        />
      ))}
    </div>
  )
}
