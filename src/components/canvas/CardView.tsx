/**
 * CardView — one card of a canvas (#7214): a top-level block of the page, drawn static at its
 * place. It subscribes to its own record, so a card that moves re-renders alone. The card is at
 * least its rect's height and grows to show all its text.
 */

import type React from 'react'
import { memo, useCallback, useSyncExternalStore } from 'react'

import type { CanvasStore } from '@/components/canvas/engine/store'
import { StaticBlock } from '@/components/editor/StaticBlock'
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
}

// A card is read-only until it can host the editor.
const noFocus = (): void => {}

function CardViewInner({ store, id, resolve }: CardViewProps): React.ReactElement | null {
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
      <StaticBlock
        blockId={id}
        content={content}
        onFocus={noFocus}
        resolveBlockTitle={resolve.title}
        resolveTagName={resolve.tagName}
        resolveBlockStatus={resolve.status}
        resolveTagStatus={resolve.tagStatus}
      />
    </div>
  )
}

export const CardView = memo(CardViewInner)
CardView.displayName = 'CardView'
