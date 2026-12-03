/**
 * CardView — one card of a canvas (#7214): a top-level block of the page, drawn static at its
 * place. It subscribes to its own record, so a card that moves re-renders alone. The card is at
 * least its rect's height and grows to show all its text. Zoomed far out it shows only its first
 * line as plain text, enlarged against the zoom so it stays legible.
 */

import type React from 'react'
import { memo, useCallback, useSyncExternalStore } from 'react'

import type { CanvasStore } from '@/components/canvas/engine/store'
import { StaticBlock } from '@/components/editor/StaticBlock'
import { parse } from '@/editor/markdown-serializer'
import { usePageBlockStore } from '@/stores/page-blocks'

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
}

/** Any node of a parsed line: the inline ones name their text or their target. */
interface LineNode {
  readonly type: string
  readonly text?: string
  readonly attrs?: Readonly<Record<string, unknown>>
  readonly content?: readonly LineNode[] | undefined
}

function lineText(node: LineNode, resolve: CardResolvers): string {
  const id = String(node.attrs?.['id'])
  const label = node.attrs?.['label']
  switch (node.type) {
    case 'text': {
      return node.text ?? ''
    }
    case 'block_link': {
      return typeof label === 'string' ? label : resolve.title(id)
    }
    case 'block_ref': {
      return resolve.title(id)
    }
    case 'tag_ref': {
      return `#${resolve.tagName(id)}`
    }
    default: {
      return (node.content ?? []).map((child) => lineText(child, resolve)).join('')
    }
  }
}

/** A card's first line as plain text, its links read as their targets' names. */
function firstLine(content: string, resolve: CardResolvers): string {
  return lineText(parse(content.split('\n', 1)[0] ?? ''), resolve)
}

// A card is read-only until it can host the editor.
const noFocus = (): void => {}

function CardViewInner({ store, id, resolve, far }: CardViewProps): React.ReactElement | null {
  const subscribe = useCallback((notify: () => void) => store.subscribe(id, notify), [store, id])
  const card = useSyncExternalStore(subscribe, () => store.cards.get(id))
  const content = usePageBlockStore((s) => s.blocksById.get(id)?.content ?? '')
  if (!card) return null
  return (
    <div
      className="absolute top-0 left-0 overflow-hidden rounded-lg border border-border bg-card p-2 text-card-foreground shadow-(--shadow-resting) [&_.block-static]:cursor-default [&_.block-static:hover]:bg-transparent"
      style={{
        transform: `translate(${card.x}px, ${card.y}px)`,
        width: card.w,
        minHeight: card.h,
      }}
      data-testid="canvas-card"
      data-card-id={id}
    >
      {far ? (
        // 14 px on screen whatever the zoom (`--canvas-zoom`, from the controller), up to 36 px
        // in the world, where a short title still fits a default card.
        <p
          className="line-clamp-3 text-[length:min(calc(0.875rem/var(--canvas-zoom,1)),2.25rem)] leading-tight font-medium break-words"
          data-testid="canvas-card-title"
        >
          {firstLine(content, resolve)}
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
  )
}

export const CardView = memo(CardViewInner)
CardView.displayName = 'CardView'
