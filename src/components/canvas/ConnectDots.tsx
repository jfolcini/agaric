/**
 * ConnectDots — the four connect dots of a card, just outside the midpoints of its sides,
 * shown on the card under the pointer and on a single selected card; dragging one draws a connector
 * (`useConnectSession`).
 *
 * Like the resize handles they sit in the world and keep one size on screen, and they hide while
 * the camera moves. They stand off the card so they never cover the handles on the same
 * midpoints; the pointer keeps a card's dots while it crosses that gap. A touch screen has no
 * hover, so there they show on the selected card alone, each taking a finger on a 44 px area
 * around it (`touch-hit-area`) and standing further out, clear of the handles' areas. A touch
 * phone, which only views the canvas, shows none (`CanvasView`).
 *
 * A hovered dot's tooltip says that a click adds a connected card and a drag connects. It is for
 * the eye only, as the dots are: the keyboard has Alt and an arrow key, listed with the shortcuts.
 */

import { zoomTransform } from 'd3-zoom'
import type React from 'react'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { NORMALS, SIDES, sidePoint, TOUCH_TARGET } from '@/components/canvas/engine/geometry'
import { type CanvasStore, sameRect } from '@/components/canvas/engine/store'
import { cardAt, dotUnder, worldAt } from '@/components/canvas/engine/useConnectSession'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsTouch } from '@/hooks/useIsTouch'
import type { CanvasRect } from '@/lib/canvas-props'

/** A dot's diameter, in screen pixels. */
const DOT_SIZE = 12
/**
 * How far a dot's centre stands outside its card's edge, in screen pixels: clear of the handles
 * and, on a touch screen, of their hit areas, which reach half a touch target out as the dot's
 * own reaches half of one back.
 */
const dotOffset = (touch: boolean): number => (touch ? TOUCH_TARGET : 20)
/**
 * How far from a card its dots reach, in screen pixels: where the pointer keeps them, and on a
 * touch screen where their hit areas end.
 */
export const dotReach = (touch: boolean): number =>
  dotOffset(touch) + (touch ? TOUCH_TARGET / 2 : DOT_SIZE)

/**
 * The card whose dots the pointer is at: the card it is over, or the one it was at while it stays
 * within reach of it. A card that only comes within reach does not take them.
 */
function useHoveredCard(
  store: CanvasStore,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  touch: boolean,
): string | null {
  const [hovered, setHovered] = useState<string | null>(null)
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const onMove = (e: PointerEvent): void => {
      // A button held is a gesture's, as a finger is, which moves only while it is down.
      if (e.buttons !== 0) return
      // A dot may lie over another card: it still belongs to its own.
      const dot = dotUnder(e.target as Element)
      if (dot !== null) {
        setHovered(dot.cardId)
        return
      }
      const p = worldAt(viewport, e.clientX, e.clientY)
      const reach = dotReach(touch) / zoomTransform(viewport).k
      setHovered((held) => {
        const over = cardAt(store, p)
        if (over !== null || held === null) return over
        const box = store.drawnRect(held)
        const near =
          box !== null &&
          p.x > box.x - reach &&
          p.x < box.x + box.w + reach &&
          p.y > box.y - reach &&
          p.y < box.y + box.h + reach
        return near ? held : null
      })
    }
    const onLeave = (): void => setHovered(null)
    viewport.addEventListener('pointermove', onMove)
    viewport.addEventListener('pointerleave', onLeave)
    return () => {
      viewport.removeEventListener('pointermove', onMove)
      viewport.removeEventListener('pointerleave', onLeave)
    }
  }, [store, viewportRef, touch])
  return hovered
}

interface CardDotsProps {
  store: CanvasStore
  id: string
  zoom: number
  touch: boolean
}

/** Card `id`'s drawn box, kept as one object while it stays the same. */
function useDrawnRect(store: CanvasStore, id: string): CanvasRect | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      const offs = [store.subscribe(id, notify), store.subscribe('scene', notify)]
      return () => {
        for (const off of offs) off()
      }
    },
    [store, id],
  )
  // `drawnRect` answers a new object each call; a snapshot must not change unless the box does.
  const [read] = useState(() => {
    let held: CanvasRect | null = null
    return (): CanvasRect | null => {
      const now = store.drawnRect(id)
      if (now === null || held === null || !sameRect(now, held)) held = now
      return held
    }
  })
  return useSyncExternalStore(subscribe, read)
}

function CardDots({ store, id, zoom, touch }: CardDotsProps): React.ReactElement | null {
  const { t } = useTranslation()
  const box = useDrawnRect(store, id)
  if (!box) return null
  const offset = dotOffset(touch)
  return (
    <div
      className="absolute top-0 left-0"
      style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.w, height: box.h }}
    >
      {SIDES.map((side) => {
        const at = sidePoint({ x: 0, y: 0, w: box.w, h: box.h }, side)
        const out = NORMALS[side]
        return (
          <Tooltip key={side} disableHoverableContent>
            <TooltipTrigger asChild>
              <div
                className="pointer-events-auto absolute cursor-crosshair touch-hit-area rounded-full border-2 border-primary bg-background hover:bg-primary"
                style={{
                  left: at.x,
                  top: at.y,
                  width: DOT_SIZE,
                  height: DOT_SIZE,
                  transform: `translate(-50%, -50%) scale(${1 / zoom}) translate(${out.x * offset}px, ${out.y * offset}px)`,
                }}
                data-testid="canvas-connect-dot"
                data-dot-for={id}
                data-side={side}
              />
            </TooltipTrigger>
            {/* Hidden with its dot while the camera moves; never in the way of the pointer. */}
            <TooltipContent
              side={side}
              sideOffset={6}
              hideWhenDetached
              aria-hidden="true"
              className="pointer-events-none"
            >
              {t('canvas.dotHint')}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

export interface ConnectDotsProps {
  store: CanvasStore
  /** The camera's zoom when its last gesture ended. */
  zoom: number
  viewportRef: React.RefObject<HTMLDivElement | null>
}

export function ConnectDots({ store, zoom, viewportRef }: ConnectDotsProps): React.ReactElement {
  const touch = useIsTouch()
  const hovered = useHoveredCard(store, viewportRef, touch)
  const subscribe = useCallback(
    (notify: () => void) => store.subscribe('selection', notify),
    [store],
  )
  const selected = useSyncExternalStore(subscribe, () =>
    store.selection.size === 1 ? (store.selection.values().next().value ?? null) : null,
  )
  const ids = [...new Set([selected, hovered])].filter((id) => id !== null)
  return (
    <div
      aria-hidden="true"
      // Over a selected card, which is raised over the others (`CardView`).
      className="pointer-events-none absolute top-0 left-0 z-20 in-data-moving:hidden"
    >
      {ids.map((id) => (
        <CardDots key={id} store={store} id={id} zoom={zoom} touch={touch} />
      ))}
    </div>
  )
}
