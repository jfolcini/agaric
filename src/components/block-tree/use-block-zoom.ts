/**
 * useBlockZoom — manages zoom state, breadcrumb trail, and zoomed-view filtering.
 *
 * Extracted from BlockTree to encapsulate:
 * - Zoomed block ID state
 * - Zoom in/out/reset navigation callbacks
 * - Breadcrumb trail computation
 * - Visible blocks filtered and depth-adjusted for the zoomed view
 *
 * Scope of the collapse filter: the zoomed projection is derived from
 * the UNFILTERED tree and re-applies collapse WITHIN the pane, instead of
 * filtering the page-wide collapse-filtered list. A zoom root is the pane's
 * root, so the collapse state of blocks at or ABOVE it is out of scope — it
 * describes a page layout the pane is not showing. Filtering the page-wide
 * list let a collapsed ANCESTOR of the zoom root delete the pane's entire
 * contents, rendering breadcrumbs over an empty pane; see `zoomedVisible`.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { holdScroll, placeOf, type ScrollPlace } from '@/editor/page-mode/page-mode-switch'
import { BACK_PRIORITY_ZOOM, registerBackHandler } from '@/lib/back-chain'
import { hiddenRows, outlineOf } from '@/lib/section-fold'
import type { FlatBlock } from '@/lib/tree-utils'
import { getDragDescendants } from '@/lib/tree-utils'
import type { SelectAllScopeIds, ZoomedBlocks } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { canNavigateBack, recordNextAsReplace } from '@/stores/navigation-history'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

export interface BreadcrumbItem {
  id: string
  content: string
}

/**
 * The ONLY mints of the `'view'` and `'select-all'` brands (the types
 * themselves live in `@/lib/zoom-scope`, see that module's header for why).
 * Deliberately not exported: a caller able to reach these could launder the
 * page-wide list back into a command path, which is the whole defect class
 * the brand exists to close.
 */
function viewScope(list: readonly FlatBlock[]): ZoomedBlocks {
  return list as ZoomedBlocks
}

function selectAllScope(ids: readonly string[]): SelectAllScopeIds {
  return ids as SelectAllScopeIds
}

/**
 * Per-row memo for the zoomed projection's depth rebase: `id → {source
 * block object, depth offset it was rebased with, emitted object}`. A hit
 * (same source reference AND same offset) re-emits the previous object so an
 * unedited row keeps its identity across recomputes; anything else re-clones.
 */
type RebaseCache = Map<string, { src: FlatBlock; depthOffset: number; out: FlatBlock }>

/**
 * A zoom kept outside the tree: `PageEditor` keeps it on the tab's page
 * entry, so the navigation history records each zoom as a step and a restored
 * or reopened tab opens zoomed.
 */
export interface HeldZoom {
  zoomedBlockId: string | null
  setZoomedBlockId: (id: string | null) => void
}

export interface UseBlockZoomReturn {
  zoomedBlockId: string | null
  zoomIn: (blockId: string) => void
  zoomOut: () => void
  zoomToRoot: () => void
  breadcrumbs: BreadcrumbItem[]
  /**
   * Blocks visible in the zoomed view (depth-adjusted). Falls back to
   * `collapseVisible` when not zoomed — at the page root the page-wide
   * collapse filter IS the pane's filter. While zoomed the pane re-derives
   * its own collapse filtering from the full tree (see below).
   */
  zoomedVisible: ZoomedBlocks
  /**
   * Ids Ctrl/Cmd+A selects. At the page root this is the documented page-wide
   * scope (the FULL tree, including collapsed rows); while zoomed it is the
   * complete zoom projection. Deliberately separate from the rendered
   * projection: `zoomedVisible` is later mount-capped for React, but the
   * SEMANTIC contents of the active zoom are not capped, so Ctrl+A must not
   * be either.
   *
   * Derived here rather than at the call site because this is precisely the
   * branch that has to be trusted — the page-wide list is only ever branded on
   * the `zoomedBlockId === null` arm, where the page IS the active scope.
   *
   * Carries the `'select-all'` brand kind, not `'view'`: at the page root it
   * legitimately includes collapse-hidden rows, so it must not be accepted by
   * anything whose contract is the rendered projection.
   */
  selectAllIds: SelectAllScopeIds
}

/**
 * @param blocks       The full flat block list (unfiltered).
 * @param collapseVisible  Blocks after page-wide collapse filtering (before
 *   zoom). Used for the NOT-zoomed projection only.
 * @param collapsedIds The EFFECTIVE collapsed set (`useBlockCollapse`'s
 *   persisted layout minus its transient reveal overlay) — the same set
 *   `collapseVisible` was filtered by. Required, not optional: the zoomed
 *   projection re-applies collapse itself, so a caller that forgot to
 *   pass it would silently render a pane with every collapsed subtree open.
 * @param onZoomChange Reports every zoom transition (the new zoom
 *   root's id, or `null` at the page root) so a caller outside the tree can
 *   retarget on it; a journal day points its linked-references panel at the
 *   zoomed block. Held in a ref and deliberately absent from the effect's
 *   deps, for the reason `BlockTree`'s `onRevealSettled` is: an un-memoized
 *   parent callback would otherwise re-fire the report on every parent render.
 * @param held Where the zoom is kept when not in this hook's own state; see
 *   `HeldZoom`. The journal's day trees keep their own.
 */
export function useBlockZoom(
  blocks: FlatBlock[],
  collapseVisible: FlatBlock[],
  collapsedIds: ReadonlySet<string>,
  onZoomChange?: (id: string | null) => void,
  held?: HeldZoom,
): UseBlockZoomReturn {
  const [ownZoom, setOwnZoom] = useState<string | null>(null)
  const keptZoom = held === undefined ? ownZoom : held.zoomedBlockId
  // A zoom on a block the tree does not have (deleted since) counts as none.
  const zoomedBlockId = useMemo(
    () => (blocks.some((b) => b.id === keptZoom) ? keptZoom : null),
    [blocks, keptZoom],
  )
  const setZoomedBlockId = held?.setZoomedBlockId ?? setOwnZoom
  const isHeld = held !== undefined

  const onZoomChangeRef = useRef(onZoomChange)
  useEffect(() => {
    onZoomChangeRef.current = onZoomChange
  })
  useEffect(() => {
    onZoomChangeRef.current?.(zoomedBlockId)
  }, [zoomedBlockId])

  // See `RebaseCache` — carries the zoomed projection's rebased row objects
  // across `zoomedVisible` recomputes so unedited rows keep their identity.
  const rebaseCacheRef = useRef<RebaseCache>(undefined)
  rebaseCacheRef.current ??= new Map()

  // Where each block zoomed into stood.
  const placesRef = useRef(new Map<string, ScrollPlace | null>())
  const zoomIn = useCallback(
    (blockId: string) => {
      placesRef.current.set(blockId, placeOf(blockId))
      setZoomedBlockId(blockId)
    },
    [setZoomedBlockId],
  )

  const zoomOut = useCallback(() => {
    // Navigate up one level: find the zoomed block's parent and zoom to it
    if (!zoomedBlockId) return
    const zoomedBlock = blocks.find((b) => b.id === zoomedBlockId)
    if (!zoomedBlock?.parent_id) {
      setZoomedBlockId(null)
      return
    }
    // Check if parent is in our block list (i.e. not the root page)
    const parentInList = blocks.find((b) => b.id === zoomedBlock.parent_id)
    if (parentInList) {
      setZoomedBlockId(zoomedBlock.parent_id)
    } else {
      setZoomedBlockId(null)
    }
  }, [zoomedBlockId, blocks, setZoomedBlockId])

  const zoomToRoot = useCallback(() => {
    setZoomedBlockId(null)
  }, [setZoomedBlockId])

  // While zoomed, the Android system back button should zoom out
  // one level before any view/page navigation happens. Registering is a
  // no-op on desktop: the chain is only ever run by the Android-only
  // plugin listener (`useAndroidBackButton`). LIFO tie-breaking in the
  // registry means the most recently zoomed BlockTree wins when several
  // are mounted (journal week/month views). A held zoom is a history step,
  // so the press walks the history like the header's Back; only a
  // history with nothing behind it (a fresh launch on a zoomed tab) zooms
  // out here, replacing the entry as `navigationBackHandler`'s fallback does.
  useEffect(() => {
    if (zoomedBlockId === null) return
    return registerBackHandler(() => {
      if (isHeld) {
        if (canNavigateBack()) return false
        recordNextAsReplace()
      }
      zoomOut()
      return true
    }, BACK_PRIORITY_ZOOM)
  }, [zoomedBlockId, zoomOut, isHeld])

  const breadcrumbs = useMemo<BreadcrumbItem[]>(() => {
    if (!zoomedBlockId) return []
    const trail: BreadcrumbItem[] = []
    let currentId: string | null = zoomedBlockId
    while (currentId) {
      const block = blocks.find((b) => b.id === currentId)
      if (!block) break
      trail.unshift({ id: block.id, content: block.content ?? '' })
      currentId = block.parent_id
    }
    return trail
  }, [zoomedBlockId, blocks])

  // The pane is derived from `blocks` (unfiltered) and re-filtered by
  // the collapsed ids found INSIDE it, rather than by filtering the page-wide
  // `collapseVisible`. The page-wide list bakes in the collapse state of the
  // zoom root's ancestors, and those rows are not part of this pane: with
  // ancestor `A` collapsed and a zoom into its descendant `C`, `C` and
  // everything under it are absent from `collapseVisible` altogether, so the
  // pane would filter down to `[]` and render breadcrumbs over nothing. The
  // navigation reveal is transient: the reveal holding `A` open is released
  // by the next focus move (a same-page search hit or backlink, which
  // `PageEditor` applies unconditionally). Resolving the pane against the
  // unfiltered tree removes the whole class: nothing above the zoom root can
  // subtract from the pane's contents, whatever releases it and whenever.
  //
  // Collapse INSIDE the pane still filters, by the same `hiddenRows` scan as
  // `useBlockCollapse`'s page-wide `visibleBlocks` (a heading's section
  // included), over the zoom root's descendants rebased. The zoom
  // root's own collapsed flag is deliberately NOT consulted: it is the pane's
  // root, and "zoom into a block" means show its contents.
  const zoomedVisible = useMemo<ZoomedBlocks>(() => {
    if (!zoomedBlockId) return viewScope(collapseVisible)
    const zoomedBlock = blocks.find((b) => b.id === zoomedBlockId)
    if (!zoomedBlock) return viewScope(collapseVisible)
    const depthOffset = zoomedBlock.depth + 1
    const descendants = getDragDescendants(blocks, zoomedBlockId)
    // Reuse the previously-emitted rebased object whenever the SOURCE
    // block object and `depthOffset` are both unchanged. Without this every
    // recompute (any store write to `blocks`, any collapse toggle) would mint a
    // fresh object for every row, so each `SortableBlockWrapper`'s React.memo
    // would miss on its `block` prop and the whole pane re-render — throwing
    // away the byte-for-byte reference stability the store preserves upstream.
    // The cache is rebuilt per run so it never outgrows the pane.
    //
    // `react/refs` (oxlint 1.79) flags the read below and the write at
    // the end of this memo as render-phase ref access. Both are DELIBERATE and
    // safe, for a reason worth stating because it is the reason and not merely
    // "it works today":
    //
    //   1. The read is REVALIDATED. A cache entry is only consumed when its
    //      stored `src` is `===` this run's `block` AND its `depthOffset`
    //      matches, both re-derived from this run's own inputs. A hit's `out`
    //      is therefore value-identical to what the miss branch one line below
    //      would compute. A miss is a clone, never a stale read.
    //   2. The write is IDEMPOTENT. Running this factory twice back-to-back on
    //      the same inputs (StrictMode's double invoke) leaves the ref in the
    //      same state and returns the same rows: the second pass hits on every
    //      entry the first pass just wrote. A render React discards can
    //      likewise only leave behind entries that a later run will either
    //      revalidate (correct to reuse) or bypass (re-cloned).
    //
    // What it costs: this makes the pane depend on the store's copy-on-write
    // discipline. A `FlatBlock` mutated IN PLACE inside a NEW `blocks` array
    // is a cache HIT (`cached.src === block` still holds) and the pane would
    // re-emit the row built from the block's OLD fields — a stale zoomed pane
    // beside a correct unzoomed tree. `FlatBlock` is not `readonly`, so that
    // invariant is convention plus tests; the one this cache leans on hardest
    // (a depth-shifting reparent must not write `depth` through) is pinned in
    // `page-blocks.move-reparent.test.ts`. Do NOT weaken the hit
    // condition to an id comparison, and do NOT move the write into an effect:
    // this cache is built and consumed within the same run, so a commit-time
    // write would leave it empty exactly when it is read.
    const prevRebased = rebaseCacheRef.current as RebaseCache
    const nextRebased: RebaseCache = new Map()
    const pane: FlatBlock[] = []
    for (const block of blocks) {
      if (!descendants.has(block.id)) continue
      // oxlint-disable-next-line react/refs -- `rebaseCacheRef` is a `useMemo` rebase cache built and consumed within the same run (frontend.md § Latest-value mirrors' "different hazard" bucket); a commit-time write would leave it empty exactly when it is read (the per-block hit test); see the invariant note above and #4406
      const cached = prevRebased.get(block.id)
      const rebased =
        cached !== undefined && cached.src === block && cached.depthOffset === depthOffset
          ? cached.out
          : Object.assign({}, block, { depth: block.depth - depthOffset })
      nextRebased.set(block.id, { src: block, depthOffset, out: rebased })
      pane.push(rebased)
    }
    const hidden = hiddenRows(outlineOf(pane), (i) => collapsedIds.has((pane[i] as FlatBlock).id))
    const result = pane.filter((_, i) => !hidden[i])
    // oxlint-disable-next-line react/refs -- `rebaseCacheRef` is a `useMemo` rebase cache built and consumed within the same run (frontend.md § Latest-value mirrors' "different hazard" bucket); a commit-time write would leave it empty exactly when it is read (the idempotent publish of this run's cache); see the invariant note above and #4406
    rebaseCacheRef.current = nextRebased
    return viewScope(result)
  }, [zoomedBlockId, blocks, collapseVisible, collapsedIds])

  // A zoom that ends leaves its block where it stood, with the block cursor on it: the zoomed pane
  // was shorter, so the scroller is near the top by now.
  const paneRef = useRef(zoomedVisible)
  const paneBeforeRef = useRef(zoomedVisible)
  useLayoutEffect(() => {
    paneBeforeRef.current = paneRef.current
    paneRef.current = zoomedVisible
  })
  const leftRef = useRef<string | null>(null)
  useEffect(() => {
    const left = leftRef.current
    leftRef.current = zoomedBlockId
    if (left === null || left === zoomedBlockId) return undefined
    if (!paneRef.current.some((b) => b.id === left)) return undefined
    // A link went to another block.
    if (useNavigationStore.getState().selectedBlockId !== null) return undefined
    const { focusedBlockId, setSelected } = useBlockStore.getState()
    if (focusedBlockId === null) setSelected([left])
    // A caret in the zoomed pane stays where it is.
    else if (!paneBeforeRef.current.some((b) => b.id === focusedBlockId)) return undefined
    const { setRevealBlockId } = useInPageFindStore.getState()
    setRevealBlockId(left)
    // One the history zoomed into, or a key while it was out of view.
    const place = placesRef.current.get(left) ?? { blockId: left, top: window.innerHeight / 3 }
    return holdScroll(place, 0, () => setRevealBlockId(null))
  }, [zoomedBlockId])

  // See `UseBlockZoomReturn.selectAllIds` for why the page-wide arm is legal.
  const selectAllIds = useMemo<SelectAllScopeIds>(
    () => selectAllScope((zoomedBlockId === null ? blocks : zoomedVisible).map((b) => b.id)),
    [zoomedBlockId, blocks, zoomedVisible],
  )

  return {
    zoomedBlockId,
    zoomIn,
    zoomOut,
    zoomToRoot,
    breadcrumbs,
    zoomedVisible,
    selectAllIds,
  }
}
