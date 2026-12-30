/**
 * useBlockZoomEmptySeed — seed-a-child-under-an-empty-zoom-root effect.
 *
 * Companion to the auto-create-first-block effect
 * (`useBlockAutoCreateFirstBlock`), but for a DIFFERENT empty surface: a
 * zoomed-in LEAF block.
 *
 * Keyboard zoom-in has no `hasChildren` gate, so any block —
 * leaf or not — can be zoomed. A zoomed leaf shows an EMPTY view, because the
 * zoomed view (`useBlockZoom.zoomedVisible`) renders the zoom root's
 * DESCENDANTS, and a leaf has none. Without a child the user faces a blank pane
 * with nowhere to type.
 *
 * The auto-create effect cannot help here: it only fires when the WHOLE page is empty
 * (`blocksLength === 0`) and does a WHOLESALE `setState({ blocks: [...] })`
 * replace — which would clobber the rest of the page (every block outside the
 * zoom root). So this effect seeds a first child UNDER the zoom root via a
 * NON-wholesale insert: it creates the block through the `createBlock` IPC and
 * splices the returned row into the flat tree right after the zoom root, at
 * `zoomRoot.depth + 1`, leaving the rest of the page untouched.
 *
 * The seed is there to type in: once the zoom ends, by any way out, one left
 * empty is taken back, with no undo step, as its create had none
 * (`deleteBlockIfLeakedEmpty`), and then the zoom root if that is empty too: the
 * caret left it for the seed while it was the root, which the cleanup spares. A
 * caret still in either leaves it to the cleanup that runs when the caret leaves an
 * empty block.
 *
 * A per-root in-flight guard prevents duplicate creates while still allowing
 * the effect to re-arm when a previously-seeded root becomes a leaf again.
 */

import type { TFunction } from 'i18next'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

import { watchPressElsewhere } from '@/components/block-tree/watch-press-elsewhere'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import type { FlatBlock } from '@/lib/tree-utils'
import { getDragDescendants } from '@/lib/tree-utils'
import { useBlockStore } from '@/stores/blocks'
import { deleteBlockIfLeakedEmpty } from '@/stores/empty-block-cleanup'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import type { DeleteBlockOptions } from '@/stores/page-blocks-types'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

export interface UseBlockZoomEmptySeedParams {
  /** When false the effect is a no-op (e.g. weekly/monthly journal views). */
  enabled: boolean
  /** Whether the page is currently loading. The effect bails until load completes. */
  loading: boolean
  /** The currently zoomed-in block id, or null when viewing the page root. */
  zoomedBlockId: string | null
  /** Primitive projection of whether the current zoom root has descendants. */
  zoomRootHasChildren: boolean
  /** Page store API — for the seed splice and post-async root/child guards. */
  pageStore: ReturnType<typeof usePageBlockStoreApi>
  /** i18n translator — used for the failure toast key. */
  t: TFunction
}

/** Whether `zoomRootId` exists in `blocks` and has at least one descendant. */
function hasChildrenInState(blocks: FlatBlock[], zoomRootId: string): boolean {
  if (!blocks.some((b) => b.id === zoomRootId)) return false
  return getDragDescendants(blocks, zoomRootId).size > 0
}

/**
 * Runs the empty-zoom seed effect. Returns what removes a line left empty, a seed or not.
 */
export function useBlockZoomEmptySeed({
  enabled,
  loading,
  zoomedBlockId,
  zoomRootHasChildren,
  pageStore,
  t,
}: UseBlockZoomEmptySeedParams): PageBlockState['remove'] {
  const inFlightRootsRef = useRef(new Set<string>())
  /** Each zoom root's seed, as what deletes it if it was left empty. */
  const seedsRef = useRef(new Map<string, () => void>())
  /** What takes each seed back, by its id. */
  const takeBacksRef = useRef(
    new Map<string, (options?: DeleteBlockOptions) => ReturnType<PageBlockState['remove']>>(),
  )
  const removeLeftEmpty: PageBlockState['remove'] = useCallback(
    (id, options) =>
      takeBacksRef.current.get(id)?.(options) ?? pageStore.getState().remove(id, options),
    [pageStore],
  )
  const currentContextRef = useRef<{
    zoomedBlockId: string | null
    pageStore: ReturnType<typeof usePageBlockStoreApi>
  } | null>(null)
  const pressedElsewhereRef = useRef(false)

  // Promise continuations must not focus a child in a tree the user has
  // already left (or after this hook unmounts). Publish only committed hook
  // context, and clear it conditionally so an older cleanup cannot erase a
  // newer page/zoom context.
  useLayoutEffect(() => {
    const context = { zoomedBlockId, pageStore }
    currentContextRef.current = context
    return () => {
      if (currentContextRef.current === context) currentContextRef.current = null
    }
  }, [zoomedBlockId, pageStore])

  // A press in a view with lines does not count: it zoomed in, or deleted the last child. One while
  // the page loads does, though the zoom is `null` until its block is there.
  const hasLines = !loading && (zoomedBlockId === null || zoomRootHasChildren)
  useLayoutEffect(
    () => (hasLines ? undefined : watchPressElsewhere(pressedElsewhereRef)),
    [hasLines, pageStore],
  )

  useEffect(() => {
    if (zoomedBlockId === null) return undefined
    const seeds = seedsRef.current
    return () => {
      seeds.get(zoomedBlockId)?.()
      seeds.delete(zoomedBlockId)
    }
  }, [zoomedBlockId, pageStore])

  // The seed is created in the active space; subscribing re-runs the
  // effect once the space hydrates (the page load does not).
  const spaceId = useSpaceStore((s) => s.currentSpaceId)

  useEffect(() => {
    if (!enabled) return
    if (loading || zoomedBlockId == null) return
    if (zoomRootHasChildren) return
    if (inFlightRootsRef.current.has(zoomedBlockId)) return

    const state = pageStore.getState()
    const zoomRoot = state.blocksById.get(zoomedBlockId)
    // The zoom root must exist and actually be a leaf. A non-leaf zoom already
    // has a usable view, so leave it alone.
    if (!zoomRoot) return
    if (hasChildrenInState(state.blocks, zoomedBlockId)) return
    if (spaceId == null) return

    inFlightRootsRef.current.add(zoomedBlockId)

    commands
      .createBlock('content', '', zoomedBlockId, null, requireActiveScope(spaceId), null)
      .finally(pageStore.getState().holdLoads())
      .then(unwrap)
      .then((result) => {
        const current = pageStore.getState()
        // Reconcile into the originating store even if the user zoomed
        // elsewhere, but bail if that store no longer contains the root.
        const root = current.blocksById.get(zoomedBlockId)
        if (!root) return
        // A child landed mid-flight (a sync reload, a racing create) — the view
        // is already usable; don't add a second empty block.
        if (hasChildrenInState(current.blocks, zoomedBlockId)) return
        // Defensive: a malformed result (missing id) must never reach the
        // store — downstream renderers key by block.id.
        if (!result?.id) {
          logger.warn('BlockTree', 'zoom-seed returned result without id; skipping store write', {
            zoomedBlockId,
          })
          return
        }

        // NON-wholesale insert: splice the new child right after the zoom root
        // in the flat array, at `zoomRoot.depth + 1`. Everything else in the
        // page is preserved (unlike the auto-create effect's wholesale `setState({ blocks })`).
        const newBlock: FlatBlock = { ...result, depth: root.depth + 1 }
        pageStore.setState((s: PageBlockState) => {
          const rootIdx = s.blocks.findIndex((b) => b.id === zoomedBlockId)
          if (rootIdx < 0) return {}
          const blocks = [...s.blocks]
          blocks.splice(rootIdx + 1, 0, newBlock)
          return { blocks }
        })
        // Taken back rather than deleted: with nothing else to undo, Ctrl+Z would bring back the
        // line a delete took. Not once something was written since, which can be in it.
        const page = current.rootParentId ?? ''
        const lastChange = () => useUndoStore.getState().pages.get(page)?.undoStack[0]
        const before = lastChange()
        const takeBack = async (options: DeleteBlockOptions | undefined) => {
          const typing = `edit:${result.id}`
          const { discard } = useUndoStore.getState()
          if (lastChange() !== before || !(await discard(page, typing, result.op_refs)))
            return pageStore.getState().remove(result.id, options)
          pageStore.setState((s) => ({ blocks: s.blocks.filter((b) => b.id !== result.id) }))
          return []
        }
        // One at a time: the caret leaving the seed and the zoom ending can both ask for it.
        let taking: ReturnType<typeof takeBack> | undefined
        takeBacksRef.current.set(result.id, (options) => {
          taking ??= takeBack(options).finally(() => (taking = undefined))
          return taking
        })
        const dropIfEmpty = async () => {
          for (const blockId of [result.id, zoomedBlockId]) {
            await deleteBlockIfLeakedEmpty({
              blockId,
              zoomedBlockId: currentContextRef.current?.zoomedBlockId ?? null,
              spaceId,
              remove: removeLeftEmpty,
              readBlocks: () => pageStore.getState().blocks,
              isPageTruncated: () => pageStore.getState().truncatedTotal !== null,
              isStillBlurred: () => useBlockStore.getState().focusedBlockId !== blockId,
            })
          }
        }
        const currentContext = currentContextRef.current
        if (
          currentContext?.zoomedBlockId === zoomedBlockId &&
          currentContext.pageStore === pageStore
        ) {
          seedsRef.current.set(zoomedBlockId, () => void dropIfEmpty())
          if (!pressedElsewhereRef.current) useBlockStore.setState({ focusedBlockId: result.id })
        } else {
          void dropIfEmpty()
        }
      })
      .catch((err: unknown) => {
        logger.error(
          'BlockTree',
          'Failed to seed first block under zoom root',
          { zoomedBlockId },
          err,
        )
        notify.error(t('blockTree.createFirstBlockFailed'))
      })
      .finally(() => {
        // Clear only this request's per-root guard. Other roots may still have
        // creates outstanding. A ref write does not trigger a render, so a
        // failed request retries only on a later state/prop change.
        if (inFlightRootsRef.current.has(zoomedBlockId)) {
          inFlightRootsRef.current.delete(zoomedBlockId)
        }
      })
  }, [enabled, loading, zoomedBlockId, zoomRootHasChildren, spaceId, pageStore, removeLeftEmpty, t])

  return removeLeftEmpty
}
