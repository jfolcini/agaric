/**
 * `useEmbedTarget` — resolve what an `{{embed ((ULID))}}` token points at
 *.
 *
 * Five outcomes, all of which must RENDER something: the host block's content
 * still holds the token, so a silent disappearance leaves an empty,
 * unexplained row on the host page.
 *
 * | outcome      | when                                                  |
 * |--------------|-------------------------------------------------------|
 * | `loading`    | the two IPCs below are in flight                       |
 * | `ready`      | live target in the active space                        |
 * | `deleted`    | target soft-deleted (`deleted_at IS NOT NULL`)         |
 * | `unresolved` | purged / never existed / **in another space**          |
 * | `failed`     | the lookup itself failed; `retry` runs it again        |
 *
 * Cross-space collapses into `unresolved` deliberately. `commands.getBlock`
 * delegates to `get_active_block_inner`, whose SQL carries a soft-delete
 * predicate and nothing else — it happily returns a row that lives in another
 * space. `batch_resolve` is the space-scoped policy enforcement point,
 * so the space check runs through it exactly as `use-block-navigate-to-link`
 * does, and a foreign target simply does not come back. The locked-in policy
 * is "no live links between spaces, ever", and rendering a foreign page's
 * subtree inline would be the loudest possible violation of it. Both cases
 * render the same non-navigating broken chip.
 *
 * Fails closed when the space store has not hydrated, mirroring the resolve
 * store's fail-closed preload guard: an unverifiable target must not be trusted.
 */

import { useEffect, useState } from 'react'

import { isNotFound, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { BlockRow, ResolvedBlock } from '@/lib/bindings'
import { resolveStoreTitle } from '@/lib/block-title'
import { logger } from '@/lib/logger'
import { printWaitsFor } from '@/lib/print-fill'
import { requireActiveScope } from '@/lib/space-scope'
import { shownTitle, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

export type EmbedTargetState =
  | { status: 'loading' }
  | {
      status: 'ready'
      /** The page whose store must be mounted to render this target. */
      sourcePageId: string
      /** Display title of that page. */
      sourcePageTitle: string
      /** True when the target IS the page (a `{{embed [[page]]}}`). */
      isPageTarget: boolean
      /** Look the target up again, onto a fresh store. */
      retry: () => void
    }
  | { status: 'deleted'; title: string }
  | { status: 'unresolved' }
  | { status: 'failed'; retry: () => void }

/**
 * Resolve `targetId` to the page store an embed must mount, plus the page
 * title its breadcrumb leads with. Re-runs when the target changes or when
 * the active space changes.
 */
export function useEmbedTarget(targetId: string): EmbedTargetState {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  // The resolved value is STAMPED with the (target, space) pair it belongs to,
  // and a stamp mismatch reads as `loading` during render. That is what keeps
  // the effect below from having to `setState({ status: 'loading' })`
  // synchronously on every re-run: switching target or space would otherwise
  // show the PREVIOUS target's subtree for one commit — briefly rendering one
  // block's content under another block's token, and, across a space switch,
  // rendering the outgoing space's content in the incoming one.
  // `attempt` is part of it so a retry reads as `loading` too.
  const [attempt, setAttempt] = useState(0)
  const stamp = `${spaceId}\u0000${targetId}\u0000${attempt}`
  const [resolved, setResolved] = useState<{ stamp: string; value: EmbedTargetState }>({
    stamp: '',
    value: { status: 'loading' },
  })

  useEffect(() => {
    let cancelled = false
    const settle = (value: EmbedTargetState): void => {
      if (!cancelled) setResolved({ stamp, value })
    }
    const retry = (): void => setAttempt((n) => n + 1)
    const settleFailed = (): void => settle({ status: 'failed', retry })

    // Fail closed during pre-bootstrap rather than resolving
    // against an unknown space. Nothing to settle: the stamp mismatch already
    // reads as `loading`.
    if (spaceId == null) {
      return () => {
        cancelled = true
      }
    }

    const lookUp = async (): Promise<void> => {
      const scope = requireActiveScope(spaceId)
      // The space-scoped half. This is the authority on "does this target
      // exist, in THIS space, and is it alive" — `getBlock` is not.
      let resolvedRows: ResolvedBlock[]
      try {
        resolvedRows = unwrap(await commands.batchResolve([targetId], scope))
      } catch (err) {
        logger.warn('EmbedContainer', 'embed target resolve failed', { targetId }, err)
        settleFailed()
        return
      }
      const row = resolvedRows.find((r) => r.id === targetId)
      // Absent → purged, never existed, or in another space. Same render.
      if (!row) {
        settle({ status: 'unresolved' })
        return
      }
      const title = resolveStoreTitle(row.block_type, row.title)
      if (row.deleted) {
        settle({ status: 'deleted', title: shownTitle(title) })
        return
      }

      // Live and in-space: seed the resolve cache (the chip inside a stub and
      // the breadcrumb both read it) and find the owning page.
      useResolveStore.getState().set(targetId, title, false)

      let block: BlockRow
      try {
        block = unwrap(await commands.getBlock(targetId))
      } catch (err) {
        // Purged since the first read.
        if (isNotFound(err)) {
          settle({ status: 'unresolved' })
          return
        }
        logger.warn('EmbedContainer', 'embed target fetch failed', { targetId }, err)
        settleFailed()
        return
      }

      const isPageTarget = block.block_type === 'page'
      // A page IS a block here, so a page target is its own store root.
      // `page_id` is the materializer-maintained owning-page column; fall
      // back to `parent_id` for a top-level block on a page that predates it.
      const sourcePageId = isPageTarget ? targetId : (block.page_id ?? block.parent_id)
      if (sourcePageId == null) {
        settle({ status: 'unresolved' })
        return
      }

      // One extra resolve for the page title the breadcrumb leads with. A
      // page target already has it.
      let sourcePageTitle = title
      if (!isPageTarget) {
        sourcePageTitle = useResolveStore.getState().resolveTitle(sourcePageId)
        try {
          const pageResolved = await commands.batchResolve([sourcePageId], scope)
          if (pageResolved.status === 'ok') {
            const pageRow = pageResolved.data.find((r) => r.id === sourcePageId)
            if (pageRow) {
              sourcePageTitle = resolveStoreTitle(pageRow.block_type, pageRow.title)
              useResolveStore.getState().set(sourcePageId, sourcePageTitle, pageRow.deleted)
            }
          }
        } catch (err) {
          logger.warn('EmbedContainer', 'embed source page resolve failed', { sourcePageId }, err)
        }
      }

      settle({ status: 'ready', sourcePageId, sourcePageTitle, isPageTarget, retry })
    }
    void printWaitsFor(lookUp())

    return () => {
      cancelled = true
    }
  }, [targetId, spaceId, stamp])

  return resolved.stamp === stamp ? resolved.value : { status: 'loading' }
}
