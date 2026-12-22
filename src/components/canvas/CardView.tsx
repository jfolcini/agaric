/**
 * CardView — one card of a canvas: a top-level block of the page at its place, in its
 * shape and colour, drawn static, or hosting the canvas's roving editor while its text is edited.
 * It subscribes to its own record and to whether it is selected, so a card that moves or is picked
 * re-renders alone. The card is at least its rect's height and grows to show all its text, as it
 * is typed too; the text sits in the box inscribed in its shape (`INSCRIBED`). Zoomed far out it
 * shows only its first line as plain text, enlarged against the zoom so it stays legible.
 *
 * Its edge and its selection ring keep one width on screen whatever the zoom (`--canvas-zoom`,
 * from the controller). A colour tints its surface with the accent, less in a dark theme, so its
 * text stays readable, and draws its edge in the accent towards the text colour: both pinned in
 * every theme by `theme-contrast.test.ts`, which mirrors the shares. To a screen reader it is an
 * item of the canvas's tree, named by its first line and selected or not; its description says
 * its shape, colour and how many connectors it has.
 */

import type React from 'react'
import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { INSCRIBED } from '@/components/canvas/engine/geometry'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { EditableBlock } from '@/components/editor/EditableBlock'
import { StaticBlock } from '@/components/editor/StaticBlock'
import { UnsavedMark } from '@/components/editor/UnsavedMark'
import { parse } from '@/editor/markdown-serializer'
import type { BlockLevelNode, InlineNode } from '@/editor/types'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { untitledOr } from '@/lib/block-title'
import type { CanvasColor, CanvasShape } from '@/lib/canvas-props'
import { i18n } from '@/lib/i18n'
import { getPageDisplayName } from '@/lib/page-display'
import { cn } from '@/lib/utils'
import { usePageBlockStore } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'

/** How a card's link and tag chips read their targets. */
export interface CardResolvers {
  title: (id: string) => string
  tagName: (id: string) => string
  status: (id: string) => 'active' | 'deleted'
  tagStatus: (id: string) => 'active' | 'deleted'
}

export interface CardViewProps {
  store: CanvasStore
  id: string
  resolve: CardResolvers
  /** Draw the first line only. */
  far: boolean
  /** The ref of the card's text box: measures the height the text needs while it shows it all. */
  measure: React.RefCallback<HTMLElement>
  /** The canvas's roving editor while this card's text is being edited, else null. */
  editor: RovingEditorHandle | null
  /** Follow a link in the card's text to block or page `id`. */
  onNavigate: (id: string) => void
}

function inlineText(node: InlineNode, resolve: CardResolvers): string {
  switch (node.type) {
    case 'text': {
      return node.text
    }
    case 'block_link': {
      return node.attrs.label ?? getPageDisplayName(resolve.title(node.attrs.id), 'leaf').label
    }
    case 'block_ref': {
      return resolve.title(node.attrs.id)
    }
    case 'tag_ref': {
      return `#${resolve.tagName(node.attrs.id)}`
    }
    case 'footnote_ref':
    case 'hardBreak':
    case 'image':
    case 'math_inline': {
      return ''
    }
  }
}

/** The text of a line's block: a paragraph or heading, alone or first in a quote or list. */
function blockText(node: BlockLevelNode | undefined, resolve: CardResolvers): string {
  switch (node?.type) {
    case 'paragraph':
    case 'heading': {
      return (node.content ?? []).map((child) => inlineText(child, resolve)).join('')
    }
    case 'blockquote': {
      return blockText(node.content?.[0], resolve)
    }
    case 'bulletList':
    case 'orderedList': {
      return blockText(node.content?.[0]?.content?.[0], resolve)
    }
    case undefined:
    case 'codeBlock':
    case 'horizontalRule':
    case 'math_block':
    case 'table': {
      return ''
    }
  }
}

/** A card's first line as plain text, its links read as the chips read them. */
function firstLine(content: string, resolve: CardResolvers): string {
  return blockText(parse(content.split('\n', 1)[0] ?? '').content?.[0], resolve)
}

/** What a screen reader calls a card with first line `line`: it, or "Empty card" if it is blank. */
const nameOf = (line: string): string => (line.trim() === '' ? i18n.t('canvas.emptyCard') : line)

/** What a screen reader calls a card. */
export const cardName = (content: string, resolve: CardResolvers): string =>
  nameOf(firstLine(content, resolve))

/** The element id of card `id`, which the viewport points at while the card alone is selected. */
export const cardElementId = (id: string): string => `canvas-card-${id}`

// A click selects a card; a double-click or a key opens its editor (`useCanvasGestures`).
const noFocus = (): void => {}

/** A width on screen, whatever the zoom. */
const ON_SCREEN = 'calc(var(--card-ring)/var(--canvas-zoom,1))'

/** A rectangle's or an ellipse's edge, inside its box, so a neighbour never covers it. */
const EDGE: React.CSSProperties = {
  outline: `${ON_SCREEN} solid var(--card-edge)`,
  outlineOffset: `calc(-1 * ${ON_SCREEN})`,
}

const tint = (color: CanvasColor): React.CSSProperties =>
  ({ '--card-tint': `var(--accent-${color})` }) as React.CSSProperties

const SHAPE_CLASSES: Readonly<Record<CanvasShape | 'rectangle', string>> = {
  rectangle: 'rounded-lg overflow-hidden bg-(--card-surface) shadow-(--shadow-resting)',
  ellipse:
    'items-center justify-center rounded-[50%] overflow-hidden bg-(--card-surface) shadow-(--shadow-resting)',
  // The polygon draws it; its stroke runs half outside the box at the four tips.
  diamond: 'items-center justify-center overflow-visible',
}

/** What a card's description says: its shape, colour and connector count. */
function useDescription(
  shape: CanvasShape | undefined,
  color: CanvasColor | undefined,
  count: number,
) {
  const { t } = useTranslation()
  return t('canvas.cardDescription', {
    count,
    shape: t(`canvas.shape.${shape ?? 'rectangle'}`),
    color: color === undefined ? t('canvas.colorNone') : t(`tagList.color.${color}`),
  })
}

function CardViewInner({
  store,
  id,
  resolve,
  far,
  measure,
  editor,
  onNavigate,
}: CardViewProps): React.ReactElement | null {
  const subscribe = useCallback((notify: () => void) => store.subscribe(id, notify), [store, id])
  const card = useSyncExternalStore(subscribe, () => store.cards.get(id))
  const selected = useSyncExternalStore(subscribe, () => store.selection.has(id))
  // As tall as its shape must be to hold its text. Far, the title does not fill the card as the
  // text did: the card keeps the height the text last measured, the box its connectors are drawn
  // to.
  const height = useSyncExternalStore(subscribe, () => store.drawnRect(id)?.h ?? 0)
  const subscribeEdges = useCallback(
    (notify: () => void) => store.subscribe('edges', notify),
    [store],
  )
  const connections = useSyncExternalStore(subscribeEdges, () => store.connections(id))
  const description = useDescription(card?.shape, card?.color, connections)
  const content = usePageBlockStore((s) => s.blocksById.get(id)?.content ?? '')
  // The resolvers are stable and read a cache: its version is what says a name changed.
  const resolveVersion = useResolveStore((s) => s.version)
  const line = useMemo(
    () => firstLine(content, resolve),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is the trigger: `resolve` reads a cache that changes under it
    [content, resolve, resolveVersion],
  )
  if (!card) return null
  const shape = card.shape ?? 'rectangle'
  const descriptionId = `canvas-card-desc-${id}`
  return (
    <>
      <div
        className={cn(
          'absolute top-0 left-0 flex flex-col text-card-foreground [&_.block-static]:cursor-default [&_.block-static:hover]:bg-transparent',
          // The card being edited clips nothing: the editor's bubble menu shows above its text, and
          // its `scrollIntoView` would scroll a hidden box under the camera.
          'data-editing:z-10 data-editing:overflow-visible',
          // The tint's and the coloured edge's shares are mirrored in `theme-contrast.test.ts`.
          '[--card-surface:var(--card)] [--card-edge:var(--muted-foreground)] [--card-ring:1px]',
          'data-color:[--card-surface:color-mix(in_oklab,var(--card-tint)_20%,var(--card))] dark:data-color:[--card-surface:color-mix(in_oklab,var(--card-tint)_9%,var(--card))]',
          'data-color:[--card-edge:color-mix(in_oklab,var(--card-tint)_40%,var(--foreground))]',
          'data-selected:[--card-edge:var(--primary)] data-selected:[--card-ring:2px]',
          SHAPE_CLASSES[shape],
        )}
        style={{
          transform: `translate(${card.x}px, ${card.y}px)`,
          width: card.w,
          minHeight: height,
          ...(shape === 'diamond' ? {} : EDGE),
          ...(card.color === undefined ? {} : tint(card.color)),
        }}
        // An item of the canvas's tree, which the viewport points at, keeping the focus and the keys.
        role="treeitem"
        id={cardElementId(id)}
        aria-label={nameOf(line)}
        aria-selected={selected}
        // A span, not `aria-description`, which screen readers take unevenly.
        aria-describedby={descriptionId}
        data-testid="canvas-card"
        data-card-id={id}
        data-shape={shape}
        data-color={card.color}
        data-selected={selected ? '' : undefined}
        data-editing={editor ? '' : undefined}
      >
        {shape === 'diamond' && (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {/* Its stroke is not stretched with the box, and keeps its width against the zoom. */}
            <polygon
              points="50,0 100,50 50,100 0,50"
              className="fill-(--card-surface) stroke-(--card-edge)"
              style={{ strokeWidth: ON_SCREEN, vectorEffect: 'non-scaling-stroke' }}
            />
          </svg>
        )}
        {/* In the card's corner, not its text box, whose height is the text's. */}
        <UnsavedMark blockId={id} className="absolute end-1 top-1 z-10" />
        {/* The text's own box, not the card's, which is never shorter than its rect: a resize needs
          the height the text alone takes. Measured only near: a title is shorter than the text.
          Over the diamond's polygon. */}
        <div
          ref={far ? undefined : measure}
          className="relative p-2"
          style={{ width: `${INSCRIBED[shape] * 100}%` }}
          data-testid="canvas-card-text"
        >
          {editor ? (
            // At any zoom: zooming out to titles leaves the card being edited its text.
            // The viewport is `select-none`, under which WebKit lets no caret into the text.
            <div className="select-text" data-card-editor="">
              <EditableBlock
                blockId={id}
                content={content}
                isFocused
                rovingEditor={editor}
                oneBlock
                resolveBlockTitle={resolve.title}
                resolveTagName={resolve.tagName}
                resolveBlockStatus={resolve.status}
                resolveTagStatus={resolve.tagStatus}
              />
            </div>
          ) : far ? (
            // 14 px on screen whatever the zoom (`--canvas-zoom`, from the controller), up to 36 px
            // in the world, where a short title still fits a default card.
            <p
              className="line-clamp-3 text-[length:min(calc(0.875rem/var(--canvas-zoom,1)),2.25rem)] leading-tight font-medium break-words"
              data-testid="canvas-card-title"
            >
              {untitledOr(line)}
            </p>
          ) : (
            <StaticBlock
              blockId={id}
              content={content}
              onFocus={noFocus}
              onNavigate={onNavigate}
              resolveBlockTitle={resolve.title}
              resolveTagName={resolve.tagName}
              resolveBlockStatus={resolve.status}
              resolveTagStatus={resolve.tagStatus}
            />
          )}
        </div>
      </div>
      {/* Beside the card, not in it: its text is the card's text. Hidden, so the tree's browse
          mode does not read it again: a description is read from a hidden element it names. */}
      <span id={descriptionId} hidden>
        {description}
      </span>
    </>
  )
}

export const CardView = memo(CardViewInner)
CardView.displayName = 'CardView'
