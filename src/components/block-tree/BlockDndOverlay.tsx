/**
 * BlockDndOverlay — drag overlay marker for the active dragged block.
 *
 * Renders:
 *   - An SR-only live region announcing the projected drop depth
 *   - A GHOST of the dragged row: the block's rendered content at the
 *     projected indent on an opaque card, so what is held reads over the rows
 *     it passes. A short drop-settle animation plays when the row lands
 *     (respecting `prefers-reduced-motion`).
 *   - Off the day the drag began on, in its place, the card of the tasks that a
 *     drop there would date
 *
 * Extracted from BlockTree.tsx for file organization.
 */

import { type DropAnimation, DragOverlay, type Modifier } from '@dnd-kit/core'
import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { TaskDragCard } from '@/components/journal/TaskDragCard'
import { renderRichContent } from '@/components/RichContentRenderer'
import type { PlacedTask } from '@/hooks/task-dates'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { shouldReduceMotion } from '@/lib/preferences'
import { useResolveStore } from '@/stores/resolve'

interface BlockDndOverlayProps {
  activeBlock: { content?: string | null } | null
  projected: { depth: number } | null
  activeId: string | null
  /** Number of blocks being dragged (active block + its descendant subtree). */
  count?: number
  /** The tasks a drop on another day dates. */
  liftedTasks: readonly PlacedTask[]
  /** Whether the ghost eases into its place at the drop. */
  settles: boolean
  /** Where the row a pointer lifted stood on screen (`useBlockDnD`). */
  liftedTop?: number | null
}

/**
 * Short drop-settle animation so the ghost eases into its landing slot
 * instead of vanishing. Suppressed under reduced motion (duration 0 = no
 * animated settle), matching the rest of the DnD motion.
 */
function dropSettleAnimation(): DropAnimation {
  return {
    duration: shouldReduceMotion() ? 0 : 180,
    // `--ease-out`: dnd-kit hands this to the Web Animations API, which reads no variable.
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  }
}

export function BlockDndOverlay({
  activeBlock,
  projected,
  activeId,
  count = 1,
  liftedTasks,
  settles,
  liftedTop = null,
}: BlockDndOverlayProps): React.ReactElement {
  const { t } = useTranslation()
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, resolveTagStatus } =
    useRichContentCallbacks()
  const isSubtree = count > 1
  const depth = projected?.depth ?? 0

  // This component re-renders on every pointer move for the length of a drag,
  // so the ghost is memoized on the content: `renderRichContent`'s markdown
  // parse is LRU-cached but the React element tree it builds is not.
  // `resolveVersion` is the recompute trigger — the resolve callbacks are
  // stable identities reading a mutable cache ref, so nothing else signals
  // that a `[[ULID]]` now resolves to a title (see `BlockListItem`).
  const resolveVersion = useResolveStore((s) => s.version)
  const content = activeBlock?.content?.trim() ?? ''
  const ghost = useMemo(
    () =>
      content
        ? renderRichContent(content, {
            // The ghost is `aria-hidden` + `pointer-events-none`; inert chips
            // keep it a picture of the row rather than a second click target.
            interactive: false,
            inline: true,
            resolveBlockTitle,
            resolveBlockStatus,
            resolveTagName,
            resolveTagStatus,
          })
        : // An empty block still needs a non-collapsing ghost box.
          '\u00A0',
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is intentionally load-bearing (see above); the callbacks are listed so a future non-stable identity surfaces as a recompute rather than stale output.
    [
      content,
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus,
      resolveVersion,
    ],
  )

  // Ticked rows above the lifted one leave the list as the drag starts, and dnd-kit takes the place
  // that leaves the row for where it was lifted: the ghost goes back to the pointer.
  const modifiers = useMemo((): Modifier[] => {
    if (liftedTop === null) return []
    return [
      ({ draggingNodeRect, transform }) => ({
        ...transform,
        y: transform.y + (draggingNodeRect === null ? 0 : liftedTop - draggingNodeRect.top),
      }),
    ]
  }, [liftedTop])

  return (
    <>
      {/* SR announcement for DnD projected drop position + subtree size */}
      {activeId && projected && (
        <output aria-live="polite" aria-atomic="true" className="sr-only">
          {isSubtree
            ? t('blockTree.dnd.movingSubtree', { count, depth: projected.depth })
            : t('blockTree.dnd.moving', { depth: projected.depth })}
        </output>
      )}
      {/* Drag overlay: a card of the dragged row follows the cursor at the
          projected indent. For a subtree
          drag we add a small count badge so the user knows how much is moving
          (R8 #407). A short drop-settle animation eases the ghost into place. */}
      <DragOverlay
        dropAnimation={settles ? dropSettleAnimation() : null}
        modifiers={modifiers}
        // `pointer-events-none`: what is under the pointer names the day (`useDropDay`).
        // `block-held`: Stream keeps the day this is in (`canEvictDay`).
        className="block-held pointer-events-none"
      >
        {projected === null && liftedTasks.length > 0 ? (
          <TaskDragCard tasks={liftedTasks.map(({ task }) => task)} />
        ) : activeBlock ? (
          <div
            className="sortable-block-overlay"
            data-testid="sortable-block-overlay"
            aria-hidden="true"
            // The card's text stands where the block's will: less its border and padding.
            style={{
              paddingLeft: `calc(var(--block-hang) + var(--indent-width) * ${depth} - 0.75rem - 1px)`,
            }}
          >
            {/* As wide as its text, which truncates inside it: on the box it would cut the badge. */}
            <div className="relative w-fit max-w-md rounded-md border bg-card px-3 py-1.5 font-note text-sm shadow-(--shadow-floating)">
              <span className="block truncate">{ghost}</span>
              {isSubtree && (
                <span
                  className="absolute -top-2 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-sans text-xs font-semibold leading-none text-primary-foreground shadow"
                  data-testid="sortable-block-overlay-count"
                >
                  {count}
                </span>
              )}
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </>
  )
}
