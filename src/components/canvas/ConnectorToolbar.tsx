/**
 * ConnectorToolbar — the selected connector's line, arrowheads and colour, and its Delete (#7214),
 * the controls the canvas's floating toolbar (`SelectionToolbar`) holds while a connector is
 * selected. A pick is one write to the connector's key on its source card and one undo step
 * (`commit.ts`), keeping every member of the stored value it does not change (`formatEdge`).
 *
 * The toolbar stands beside the connector's middle, off the line on the side it does not run, so
 * the middle stays in view.
 */

import type { TFunction } from 'i18next'
import { Minus, MoveHorizontal, MoveRight, Trash2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { beginGesture, commitGesture } from '@/components/canvas/commit'
import { DASHES } from '@/components/canvas/EdgesLayer'
import { connectorMidpoint } from '@/components/canvas/engine/geometry'
import { edgeRestyled } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { IconButton } from '@/components/ui/icon-button'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { type EdgeChanges, parseColor, parseEdge } from '@/lib/canvas-props'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

/** The accents a card or a connector takes, as `ColorSwatchPicker` swatches. */
export const accentSwatches = (t: TFunction) =>
  TAG_COLOR_PRESETS.map(({ name }) => ({
    value: name,
    label: t(`tagList.color.${name}`),
    color: `var(--accent-${name})`,
  }))

/** The toolbar's size and the camera, in the viewport's pixels. */
export interface ToolbarView {
  t: { x: number; y: number; k: number }
  w: number
  h: number
  vw: number
}

/** How far the toolbar stands off the connector's middle, in screen pixels. */
const CLEARANCE = 24

/**
 * Where the toolbar's top left goes for the selected connector: above its middle where it runs
 * across, beside it where it runs up or down, each on the other side with no room.
 */
export function besideConnector(
  store: CanvasStore,
  { t, w, h, vw }: ToolbarView,
): { x: number; y: number } | null {
  const edge = store.selectedEdge
  const [a, b] = edge ? [store.drawnRect(edge.source), store.drawnRect(edge.target)] : []
  if (!a || !b) return null
  const { at, along } = connectorMidpoint(a, b)
  const [mx, my] = [t.x + t.k * at.x, t.y + t.k * at.y]
  if (Math.abs(along.x) >= Math.abs(along.y)) {
    const above = my - h - CLEARANCE
    return { x: mx - w / 2, y: above >= 0 ? above : my + CLEARANCE }
  }
  const right = mx + CLEARANCE
  return { x: right + w <= vw ? right : mx - CLEARANCE - w, y: my - h / 2 }
}

const LINES = ['solid', 'dashed', 'dotted'] as const
const ENDS = [
  ['none', Minus],
  ['end', MoveRight],
  ['both', MoveHorizontal],
] as const

/** A line in a style, as its toggle shows it. */
function LineIcon({ line }: { line: (typeof LINES)[number] }): React.ReactElement {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-4">
      <path
        d="M2 12 H22"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray={line === 'solid' ? undefined : DASHES[line]}
      />
    </svg>
  )
}

/** The stored value of the selected connector, or `''` with none. */
function useSelectedValue(store: CanvasStore): string {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const off = [store.subscribe('selection', onChange), store.subscribe('scene', onChange)]
      return () => off.forEach((unsubscribe) => unsubscribe())
    },
    [store],
  )
  return useSyncExternalStore(subscribe, () => {
    const edge = store.selectedEdge
    return (edge && store.cards.get(edge.source)?.edges?.get(edge.target)) ?? ''
  })
}

function useRestyleEdge(store: CanvasStore, pageId: string): (changes: EdgeChanges) => void {
  return useCallback(
    (changes) => {
      const edge = store.selectedEdge
      const source = edge ? store.cards.get(edge.source) : undefined
      const gesture = source ? beginGesture(store, [source.id]) : null
      if (!edge || !source || gesture === null) return
      store.place([edgeRestyled(source, edge.target, changes)])
      void commitGesture(store, pageId, gesture, 'canvas.connectorStyleFailed')
    },
    [store, pageId],
  )
}

/** One choice of a toggle group, named in a tooltip as well as to a screen reader. */
function Choice({
  value,
  label,
  children,
}: {
  value: string
  label: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The `sm` height by hand, as the card toolbar's shapes take it. */}
        <ToggleGroupItem value={value} aria-label={label} className="px-2 py-0.5">
          {children}
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export interface ConnectorToolsProps {
  store: CanvasStore
  pageId: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  /** Delete the selected connector. */
  removeSelected: () => void
}

export function ConnectorTools({
  store,
  pageId,
  viewportRef,
  removeSelected,
}: ConnectorToolsProps): React.ReactElement {
  const { t } = useTranslation()
  const edge = parseEdge(useSelectedValue(store)) ?? {}
  const restyle = useRestyleEdge(store, pageId)
  return (
    <>
      <ToggleGroup
        type="single"
        aria-label={t('canvas.lineLabel')}
        value={edge.line ?? 'solid'}
        onValueChange={(next) => {
          const line = LINES.find((l) => l === next)
          if (line) restyle({ line: line === 'solid' ? null : line })
        }}
      >
        {LINES.map((line) => (
          <Choice key={line} value={line} label={t(`canvas.line.${line}`)}>
            <LineIcon line={line} />
          </Choice>
        ))}
      </ToggleGroup>
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <ToggleGroup
        type="single"
        aria-label={t('canvas.endsLabel')}
        value={edge.ends ?? 'end'}
        onValueChange={(next) => {
          const ends = ENDS.find(([e]) => e === next)?.[0]
          if (ends) restyle({ ends: ends === 'end' ? null : ends })
        }}
      >
        {ENDS.map(([ends, Icon]) => (
          <Choice key={ends} value={ends} label={t(`canvas.ends.${ends}`)}>
            <Icon aria-hidden className="size-4" />
          </Choice>
        ))}
      </ToggleGroup>
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <ColorSwatchPicker
        aria-label={t('canvas.connectorColorLabel')}
        swatches={accentSwatches(t)}
        value={edge.color}
        onValueChange={(next) => restyle({ color: parseColor(next) })}
        onClear={() => restyle({ color: null })}
        clearLabel={t('canvas.clearColor')}
        tooltips
      />
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <IconButton
        variant="ghost"
        size="icon-sm"
        ariaLabel={t('canvas.deleteConnector')}
        tooltip={t('canvas.deleteConnector')}
        shortcut={getShortcutKeys('canvasDelete')}
        onClick={() => {
          removeSelected()
          // The toolbar goes with the connector: the canvas keeps the keys.
          viewportRef.current?.focus()
        }}
      >
        <Trash2 aria-hidden />
      </IconButton>
    </>
  )
}
