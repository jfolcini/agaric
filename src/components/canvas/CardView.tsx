/**
 * CardView — one card of a canvas (#7214): a top-level block of the page at its place, drawn
 * static, or hosting the canvas's roving editor while its text is edited. It subscribes to its own
 * record and to whether it is selected, so a card that moves or is picked re-renders alone. The
 * card is at least its rect's height and grows to show all its text, as it is typed too. Zoomed
 * far out it shows only its first line as plain text, enlarged against the zoom so it stays
 * legible.
 */

import type React from 'react'
import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'

import type { CanvasStore } from '@/components/canvas/engine/store'
import { EditableBlock } from '@/components/editor/EditableBlock'
import { StaticBlock } from '@/components/editor/StaticBlock'
import { parse } from '@/editor/markdown-serializer'
import type { BlockLevelNode, InlineNode } from '@/editor/types'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { untitledOr } from '@/lib/block-title'
import { getPageDisplayName } from '@/lib/page-display'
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

/** A card's first line as plain text, its links read as the chips read them; Untitled if blank. */
function firstLine(content: string, resolve: CardResolvers): string {
  return untitledOr(blockText(parse(content.split('\n', 1)[0] ?? '').content?.[0], resolve))
}

// A click selects a card; a double-click or a key opens its editor (`useCanvasGestures`).
const noFocus = (): void => {}

function CardViewInner({
  store,
  id,
  resolve,
  far,
  measure,
  editor,
}: CardViewProps): React.ReactElement | null {
  const subscribe = useCallback((notify: () => void) => store.subscribe(id, notify), [store, id])
  const card = useSyncExternalStore(subscribe, () => store.cards.get(id))
  const selected = useSyncExternalStore(subscribe, () => store.selection.has(id))
  // Far, the title does not fill the card as the text did: the card keeps the height the text
  // last measured, the box its connectors are drawn to.
  const subscribeScene = useCallback(
    (notify: () => void) => (far ? store.subscribe('scene', notify) : () => {}),
    [store, far],
  )
  const textHeight = useSyncExternalStore(subscribeScene, () => (far ? store.textHeight(id) : 0))
  const content = usePageBlockStore((s) => s.blocksById.get(id)?.content ?? '')
  // The resolvers are stable and read a cache: its version is what says a name changed.
  // `StaticBlock` follows it itself, so only the title listens.
  const resolveVersion = useResolveStore((s) => (far ? s.version : 0))
  const title = useMemo(
    () => (far ? firstLine(content, resolve) : ''),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is the trigger: `resolve` reads a cache that changes under it
    [far, content, resolve, resolveVersion],
  )
  if (!card) return null
  return (
    <div
      // The card being edited clips nothing: the editor's bubble menu shows above its text, and
      // its `scrollIntoView` would scroll a hidden box under the camera.
      className="absolute top-0 left-0 overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-(--shadow-resting) data-editing:z-10 data-editing:overflow-visible data-selected:border-primary data-selected:ring-2 data-selected:ring-primary [&_.block-static]:cursor-default [&_.block-static:hover]:bg-transparent"
      style={{
        transform: `translate(${card.x}px, ${card.y}px)`,
        width: card.w,
        minHeight: Math.max(card.h, textHeight),
      }}
      data-testid="canvas-card"
      data-card-id={id}
      data-selected={selected ? '' : undefined}
      data-editing={editor ? '' : undefined}
    >
      {/* The text's own box, not the card's, which is never shorter than its rect: a resize needs
          the height the text alone takes. Measured only near: a title is shorter than the text. */}
      <div ref={far ? undefined : measure} className="p-2">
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
            {title}
          </p>
        ) : (
          <StaticBlock
            blockId={id}
            content={content}
            onFocus={noFocus}
            resolveBlockTitle={resolve.title}
            resolveTagName={resolve.tagName}
            resolveBlockStatus={resolve.status}
            resolveTagStatus={resolve.tagStatus}
          />
        )}
      </div>
    </div>
  )
}

export const CardView = memo(CardViewInner)
CardView.displayName = 'CardView'
