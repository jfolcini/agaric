/**
 * ConnectorToolbar — the selected connector's line, arrowheads and colour, its Label, which opens
 * its label field (`EdgeLabels`), and its Delete (#7214), in the floating box the card toolbar
 * uses (`SelectionToolbar`'s `Frame`), over the connector's two cards as over a selection of
 * them, so it covers neither card. A pick is one write to the connector's key on its source card
 * and one undo step (`commit.ts`), keeping every member of the stored value it does not change
 * (`formatEdge`).
 */

import { Minus, MoveHorizontal, MoveRight, Trash2, Type } from 'lucide-react'
import type React from 'react'
import { useCallback, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { beginGesture, commitGesture } from '@/components/canvas/commit'
import { DASHES } from '@/components/canvas/EdgesLayer'
import { edgeRestyled } from '@/components/canvas/engine/sessions'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import { accentSwatches, Choice, Frame } from '@/components/canvas/SelectionToolbar'
import { ColorSwatchPicker } from '@/components/ui/color-swatch-picker'
import { IconButton } from '@/components/ui/icon-button'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup } from '@/components/ui/toggle-group'
import { type EdgeChanges, parseColor, parseEdge } from '@/lib/canvas-props'
import { getShortcutKeys } from '@/lib/keyboard-config'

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

/** Write `changes` to connector `edge`'s value, as one undo step; a refused write toasts `failed`. */
export function restyleEdge(
  store: CanvasStore,
  pageId: string,
  edge: EdgeEnds,
  changes: EdgeChanges,
  failed: 'canvas.connectorStyleFailed' | 'canvas.connectorLabelFailed',
): void {
  const source = store.cards.get(edge.source)
  const gesture = source ? beginGesture(store, [source.id]) : null
  if (!source || gesture === null) return
  store.place([edgeRestyled(source, edge.target, changes)])
  void commitGesture(store, pageId, gesture, failed)
}

function useRestyleEdge(store: CanvasStore, pageId: string): (changes: EdgeChanges) => void {
  return useCallback(
    (changes) => {
      const edge = store.selectedEdge
      if (edge) restyleEdge(store, pageId, edge, changes, 'canvas.connectorStyleFailed')
    },
    [store, pageId],
  )
}

export interface ConnectorToolbarProps {
  store: CanvasStore
  pageId: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  /** Delete the selected connector. */
  removeSelected: () => void
  /** Open the selected connector's label field. */
  editLabel: () => void
}

/** The selected connector's two cards, or none. */
const edgeCards = (store: CanvasStore): Iterable<string> =>
  store.selectedEdge ? [store.selectedEdge.source, store.selectedEdge.target] : []

/** Shown while a connector is selected. */
export function ConnectorToolbar(props: ConnectorToolbarProps): React.ReactElement | null {
  const { store } = props
  const subscribe = useCallback(
    (onChange: () => void) => store.subscribe('selection', onChange),
    [store],
  )
  const selected = useSyncExternalStore(subscribe, () => store.selectedEdge !== null)
  return selected ? <Toolbar {...props} /> : null
}

function Toolbar({
  store,
  pageId,
  viewportRef,
  removeSelected,
  editLabel,
}: ConnectorToolbarProps): React.ReactElement {
  const { t } = useTranslation()
  const edge = parseEdge(useSelectedValue(store)) ?? {}
  const restyle = useRestyleEdge(store, pageId)
  return (
    <Frame
      store={store}
      viewportRef={viewportRef}
      label={t('canvas.connectorToolbarLabel')}
      around={edgeCards}
    >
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
        ariaLabel={t('canvas.labelConnector')}
        tooltip={t('canvas.labelConnector')}
        onClick={editLabel}
      >
        <Type aria-hidden />
      </IconButton>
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
    </Frame>
  )
}
