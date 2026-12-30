/**
 * EdgeLabels — the connectors' labels: each an opaque chip at its connector's midpoint, in the
 * world over the cards, a selected one too, but under the one being edited. A chip has two lines at
 * most, and shows a longer label in full on hover. A double-click on the connector or its toolbar's
 * Label opens the field that edits one. Zoomed far out the chips hide; an open field stays, never
 * smaller on screen than at 100 %. Enter or a blur writes the trimmed label into the connector's
 * value as one undo step (`restyleEdge`), a blank one removes it, and Esc closes the field writing
 * nothing. Like the connectors, each is placed in the DOM whenever the scene changes, not in React.
 */

import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { restyleEdge } from '@/components/canvas/ConnectorToolbar'
import { useDrawnEdges } from '@/components/canvas/EdgesLayer'
import { connectorMidpoint } from '@/components/canvas/engine/geometry'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import { Input } from '@/components/ui/input'
import { TruncatedText } from '@/components/ui/truncated-text'

/**
 * The longest label the edge value takes. `maxLength` counts UTF-16 units, never fewer than the
 * code points `parseEdge` counts, so a typed label always reads back.
 */
const MAX_LABEL = 200

const isEdge = (a: EdgeEnds, b: EdgeEnds | null): boolean =>
  a.source === b?.source && a.target === b.target

interface LabelFieldProps {
  initial: string
  /** Close the field, with the label typed, or null to write nothing, and refocus the canvas. */
  onDone: (label: string | null, refocus: boolean) => void
}

function LabelField({ initial, onDone }: LabelFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  // Enter refocuses the canvas, which blurs the field: one close only.
  const done = useRef(false)
  const finish = (label: string | null, refocus: boolean): void => {
    if (done.current) return
    done.current = true
    onDone(label, refocus)
  }
  useLayoutEffect(() => inputRef.current?.focus(), [])
  return (
    <div
      className="-translate-x-1/2 -translate-y-1/2 rounded-md bg-background shadow-(--shadow-resting)"
      style={{ scale: 'max(1, calc(1 / var(--canvas-zoom, 1)))' }}
      // A press in the field places its caret: no canvas gesture.
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Input
        ref={inputRef}
        aria-label={t('canvas.connectorLabelField')}
        defaultValue={initial}
        maxLength={MAX_LABEL}
        // The viewport is `select-none`, under which WebKit may keep the caret out.
        className="w-48 select-text"
        onKeyDown={(e) => {
          // Enter or Esc that confirms or cancels an IME candidate is the IME's.
          // oxlint-disable-next-line typescript/no-deprecated -- WebKit fires compositionend before the confirming Enter, whose keydown is marked only by keyCode 229
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Enter') finish(e.currentTarget.value, true)
          else if (e.key === 'Escape') finish(null, true)
          else return
          e.preventDefault()
          e.stopPropagation()
        }}
        onBlur={(e) => finish(e.currentTarget.value, false)}
      />
    </div>
  )
}

export interface EdgeLabelsProps {
  store: CanvasStore
  pageId: string
  /** Zoomed far out: the chips hide. */
  far: boolean
  /** The connector whose label field is open, or null. */
  editing: EdgeEnds | null
  onClose: () => void
  viewportRef: React.RefObject<HTMLDivElement | null>
}

export function EdgeLabels({
  store,
  pageId,
  far,
  editing,
  onClose,
  viewportRef,
}: EdgeLabelsProps): React.ReactElement {
  const edges = useDrawnEdges(store)
  const shown = useMemo(
    () => edges.filter((e) => isEdge(e, editing) || (!far && e.edge.label !== undefined)),
    [edges, editing, far],
  )
  const layerRef = useRef<HTMLDivElement>(null)

  // A connector deleted elsewhere takes its open field with it, and the focus the field held goes
  // back to the canvas; it does not come back with the connector.
  useEffect(() => {
    if (editing === null || edges.some((e) => isEdge(e, editing))) return
    viewportRef.current?.focus()
    onClose()
  }, [edges, editing, onClose, viewportRef])

  useLayoutEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    const place = (): void => {
      shown.forEach(({ source, target, edge }, i) => {
        const el = layer.children[i]
        const [a, b] = [store.drawnRect(source), store.drawnRect(target)]
        if (!(el instanceof HTMLElement) || !a || !b) return
        const { x, y } = connectorMidpoint(a, b, edge.ends)
        el.style.transform = `translate(${x}px, ${y}px)`
      })
    }
    place()
    return store.subscribe('scene', place)
  }, [store, shown])

  const write = (edge: EdgeEnds, label: string | null, refocus: boolean): void => {
    const next = label?.trim()
    if (next !== undefined) {
      restyleEdge(
        store,
        pageId,
        edge,
        { label: next === '' ? null : next },
        'canvas.connectorLabelFailed',
      )
    }
    if (refocus) viewportRef.current?.focus()
    onClose()
  }

  return (
    <div ref={layerRef} className="absolute top-0 left-0 z-10">
      {shown.map(({ source, target, edge }) => (
        <div key={`${source}>${target}`} className="absolute top-0 left-0">
          {isEdge({ source, target }, editing) ? (
            <LabelField
              initial={edge.label ?? ''}
              onDone={(label, refocus) => write({ source, target }, label, refocus)}
            />
          ) : (
            <TruncatedText
              className="line-clamp-2 w-max max-w-48 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-md text-center whitespace-normal wrap-anywhere border border-border bg-card px-1.5 py-0.5 text-sm text-card-foreground"
              data-testid="canvas-edge-label"
              data-edge-label=""
              data-edge-source={source}
              data-edge-target={target}
            >
              {edge.label ?? ''}
            </TruncatedText>
          )}
        </div>
      ))}
    </div>
  )
}
