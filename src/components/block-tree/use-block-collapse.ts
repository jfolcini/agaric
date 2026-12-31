/**
 * useBlockCollapse — manages collapsed block state and visible-block filtering.
 *
 * Extracted from BlockTree to encapsulate:
 * - Collapsed block IDs state (persisted in localStorage)
 * - Toggle callback with optional pre-collapse hook (e.g. focus rescue)
 * - Visible block computation (filters out what collapsed blocks fold: their
 *   descendants, and a heading's section, `section-fold.ts`)
 * - hasChildren and foldable lookup sets
 *
 * Persistence: one localStorage entry PER PAGE (`collapsed_ids:<pageKey>`),
 * pruned on every write to ids that still exist on the page. The legacy single
 * global `collapsed_ids` key is still READ as a one-way migration fallback when
 * a page has no scoped entry yet, but is never written again.
 *
 * Two layers of collapse state: the PERSISTED set is the user's saved
 * layout — only their own toggles write it — and a TRANSIENT `revealedIds`
 * overlay temporarily un-collapses the ancestors hiding a navigation target
 * (`expandAncestors`). Consumers see the effective set (persisted minus
 * revealed); localStorage only ever sees the persisted one, so following a
 * backlink into a collapsed subtree never rewrites the saved layout.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { isHeldBlock } from '@/editor/held-caret'
import { useIsPrinting } from '@/hooks/useIsPrinting'
import { FOLD_HEADINGS_EVENT, type FoldHeadingsRequest } from '@/lib/overlay-events'
import { hasPreference, PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import {
  canFold,
  carriedEnd,
  foldableHeadings,
  foldEnd,
  foldedSiblingsAt,
  foldsOver,
  hiddenRows,
  outlineOf,
  stepOver,
  unfoldedBy,
} from '@/lib/section-fold'
import type { FlatBlock } from '@/lib/tree-utils'
import { useBlockStore } from '@/stores/blocks'

/**
 * Load persisted collapsed ids for a page. Scoped key first; falls back to
 * the legacy global key (data from before per-page keys) so existing users keep their
 * collapse state until the page's first scoped write. `hasPreference` (not
 * merely "the scoped list is non-empty") is the presence check — a page that
 * scoped-wrote an empty list (everything expanded) must NOT fall through to
 * the legacy list. Page mode reads the same layout.
 */
export function loadCollapsedIds(pageKey: string | null | undefined): Set<string> {
  if (pageKey && hasPreference(PREFERENCES.blockCollapse, pageKey)) {
    return new Set(readPreference(PREFERENCES.blockCollapse, pageKey))
  }
  return new Set(readPreference(PREFERENCES.blockCollapseLegacy))
}

/**
 * Save page `pageKey`'s collapsed ids, pruned to the ids it still holds
 * (`known`) so deleted blocks (and ids inherited from the legacy global key)
 * can't accumulate forever. Page mode writes the same layout.
 * Storage-unavailable failures are logged and swallowed by writePreference.
 */
export function saveCollapsedIds(
  pageKey: string,
  ids: Iterable<string>,
  known: ReadonlySet<string>,
): void {
  writePreference(
    PREFERENCES.blockCollapse,
    [...ids].filter((id) => known.has(id)),
    pageKey,
  )
}

/** Shared empty transient overlay, so "nothing revealed" stays reference-stable. */
const NO_REVEAL: ReadonlySet<string> = new Set<string>()

/** Paper cannot be unfolded: a print has every block. */
const UNFOLDED_FOR_PRINT = new Set<string>()

export function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

export interface UseBlockCollapseOptions {
  /** Called before a block is collapsed (not expanded). Use to rescue focus, etc. */
  onBeforeCollapse?: (blockId: string) => void
  /**
   * Persistence scope — the page root id. Each page persists its own
   * `collapsed_ids:<pageKey>` localStorage entry, pruned to the page's
   * current block ids on write. When null/undefined (page not loaded yet, or
   * a caller that doesn't want persistence), state is in-memory only —
   * though the legacy global key is still read once as a migration fallback.
   */
  pageKey?: string | null
}

export interface UseBlockCollapseReturn {
  /**
   * Effective collapsed set = persisted layout minus the transient reveal
   * overlay. This is what the UI renders and what `visibleBlocks` is
   * filtered by; it is NOT what gets written to localStorage.
   */
  collapsedIds: Set<string>
  toggleCollapse: (blockId: string) => void
  /** Expand a block if collapsed; leaves already-expanded blocks unchanged. */
  expandBlock: (blockId: string) => void
  /**
   * Reveal `blockId` by expanding every collapsed ANCESTOR of it (not
   * the block itself), and every collapsed heading whose section holds it,
   * in one update, so a block hidden under a collapsed
   * grandparent becomes reachable in a single call instead of requiring the
   * caller to walk the chain and call `expandBlock` per level.
   *
   * The reveal is EPHEMERAL and EXCLUSIVE: it never writes the
   * persisted layout, and each call REPLACES the previous reveal. Callers pass
   * the current navigation target on every focus change, so moving focus out
   * of a revealed subtree restores the saved collapse layout by itself.
   *
   * Reference-stable (a true no-op) only when the newly computed chain equals
   * what is already revealed — in particular when nothing is revealed and the
   * target has no collapsed ancestors.
   *
   * An UNKNOWN `blockId` is not a no-op: it yields an empty chain and
   * therefore RELEASES any active reveal, exactly like a target with no
   * collapsed ancestors.
   * That is the safe direction for a "reveal whatever hides the current
   * target" primitive: a target this hook cannot place is not being kept on
   * screen by the overlay, so holding the previous chain open would strand a
   * subtree the user has already navigated away from. `BlockTree` never
   * reaches it — it guards with `blocksById.has(focusedBlockId)` first — but
   * the behaviour is defined rather than accidental, and pinned by a test.
   */
  expandAncestors: (blockId: string) => void
  /** Blocks visible after collapse filtering. */
  visibleBlocks: FlatBlock[]
  /** Set of block IDs that have children (next block has greater depth). */
  hasChildrenSet: Set<string>
  /** Blocks with something to fold: children, or a heading's section (#7040). */
  foldableSet: Set<string>
  /**
   * The siblings a collapsed heading hides, in order, which its drag carries;
   * none for any other block.
   */
  foldedSiblings: (blockId: string) => string[]
  /**
   * Ctrl+Shift+↑/↓ on `blockId` over `rows` (the store's, read at the key) where
   * a fold is in play, as a drop one shown row away makes it: it and the
   * siblings it hides go past the shown sibling next to it and the siblings that
   * one hides (`stepOver`). Null where no fold is in play and the store's
   * one-block move does the same; 'stay' where it has nowhere to go or a fold
   * hides it.
   */
  foldedMove: (
    rows: readonly FlatBlock[],
    blockId: string,
    direction: -1 | 1,
  ) => FoldedMove | 'stay' | null
  /**
   * Indent or outdent of a collapsed heading over `rows`: it and the siblings it
   * hides go together, in one batch. Null where the block
   * hides no sibling and the store's one-block move does the same; 'stay' where
   * it has nowhere to go or a fold hides it.
   */
  foldedIndent: (
    rows: readonly FlatBlock[],
    blockId: string,
    direction: 'in' | 'out',
  ) => FoldedMove | 'stay' | null
  /**
   * After a move from `before` to `after`, unfold each
   * collapsed heading it landed a shown block in, as Enter does; saved like a
   * chevron click.
   */
  unfoldLanded: (before: readonly FlatBlock[], after: readonly FlatBlock[]) => void
}

/** A move of the roots `ids` under `parentId`, from sibling slot `index`, in one batch. */
export interface FoldedMove {
  ids: string[]
  parentId: string | null
  index: number
}

export function useBlockCollapse(
  blocks: FlatBlock[],
  options: UseBlockCollapseOptions = {},
): UseBlockCollapseReturn {
  const { onBeforeCollapse, pageKey = null } = options

  // ── Collapse state (persisted per page in localStorage) ──────
  // The user's SAVED layout. Only their own collapse/expand actions write it.
  const [persistedCollapsedIds, setCollapsedIdsRaw] = useState<Set<string>>(() =>
    loadCollapsedIds(pageKey),
  )

  // ── Transient reveal overlay ───────────────────────────────
  // Ancestors currently un-collapsed ONLY to keep a navigation target on
  // screen. Never persisted, replaced wholesale by each `expandAncestors`
  // call, and dropped for any id the user toggles by hand.
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(NO_REVEAL)

  // What the UI (and `visibleBlocks`) actually sees. Falls back to the
  // persisted set's own reference while nothing is revealed, so the common
  // case adds no identity churn for memoized consumers.
  const printing = useIsPrinting()
  const collapsedIds = useMemo(() => {
    if (printing) return UNFOLDED_FOR_PRINT
    if (revealedIds.size === 0) return persistedCollapsedIds
    const next = new Set(persistedCollapsedIds)
    for (const id of revealedIds) next.delete(id)
    return next
  }, [persistedCollapsedIds, revealedIds, printing])

  // Latest collapsed ids for event-time membership reads, so toggleCollapse
  // can check prior membership without depending on `collapsedIds` (which
  // would re-create the callback on every collapse/expand and churn memoized
  // consumers). Mirrors the blocksRef pattern below.
  // Effective, not persisted: a transiently revealed ancestor RENDERS as
  // expanded, so the user's next chevron click on it must mean "collapse".
  const collapsedIdsRef = useRef(collapsedIds)

  // Persisted set for event-time reads (`expandAncestors` decides what to
  // reveal against the SAVED layout, not against its own previous overlay).
  const persistedCollapsedIdsRef = useRef(persistedCollapsedIds)

  useLayoutEffect(() => {
    collapsedIdsRef.current = collapsedIds
    persistedCollapsedIdsRef.current = persistedCollapsedIds
  })

  // BlockTree is NOT remounted on page switch (`rootParentId` just changes),
  // so reload the persisted state whenever the storage scope changes. A
  // reveal belongs to the navigation that requested it, so it does not
  // survive the page switch either.
  const prevPageKeyRef = useRef(pageKey)
  useEffect(() => {
    if (prevPageKeyRef.current === pageKey) return
    prevPageKeyRef.current = pageKey
    setCollapsedIdsRaw(loadCollapsedIds(pageKey))
    setRevealedIds(NO_REVEAL)
  }, [pageKey])

  // Latest blocks for write-time pruning, synced in an effect (not during
  // render) and only read at event time (toggle).
  const blocksRef = useRef(blocks)
  useEffect(() => {
    blocksRef.current = blocks
  })

  const setCollapsedIds = useCallback(
    (updater: (prev: Set<string>) => Set<string>) => {
      setCollapsedIdsRaw((prev) => {
        const next = updater(prev)
        if (next === prev) return prev
        if (pageKey) {
          saveCollapsedIds(pageKey, next, new Set(blocksRef.current.map((b) => b.id)))
        }
        return next
      })
    },
    [pageKey],
  )

  // Drop a block from the transient overlay: any explicit user action on it
  // supersedes the reveal, and the persisted set below becomes the truth for
  // that id again.
  const releaseReveal = useCallback((blockId: string) => {
    setRevealedIds((prev) => {
      if (!prev.has(blockId)) return prev
      const next = new Set(prev)
      next.delete(blockId)
      return next.size === 0 ? NO_REVEAL : next
    })
  }, [])

  // ── Toggle collapse ────────────────────────────────────────────────
  const toggleCollapse = useCallback(
    (blockId: string) => {
      // Read prior membership from the ref (not `collapsedIds`) so this
      // callback stays referentially stable across collapse/expand.
      const wasCollapsed = collapsedIdsRef.current.has(blockId)
      if (!wasCollapsed) {
        onBeforeCollapse?.(blockId)
      }

      releaseReveal(blockId)
      // Written against the EFFECTIVE prior state: a transiently revealed
      // ancestor is already in `prev` (the persisted set), so toggling it
      // must ADD nothing and re-collapse by simply releasing the reveal —
      // and expanding it must delete it from the saved layout for real.
      setCollapsedIds((prev) => {
        if (wasCollapsed) {
          if (!prev.has(blockId)) return prev
          const next = new Set(prev)
          next.delete(blockId)
          return next
        }
        if (prev.has(blockId)) return prev
        const next = new Set(prev)
        next.add(blockId)
        return next
      })
    },
    [onBeforeCollapse, releaseReveal, setCollapsedIds],
  )

  // ── Explicit expand ────────────────────────────────────────────────
  // Unlike toggleCollapse, zoom/navigation callers need an idempotent
  // "make visible" operation: an already-expanded block must not collapse.
  // Reusing setCollapsedIds keeps the page-scoped persistence and pruning
  // path identical to manual expansion. The callback stays stable across
  // collapse changes because it only depends on the stable setter.
  // Zoom is an explicit "I want to be inside this block" action, so — unlike
  // the transient `expandAncestors` reveal — its expansion is saved.
  const expandBlock = useCallback(
    (blockId: string) => {
      releaseReveal(blockId)
      setCollapsedIds((prev) => {
        if (!prev.has(blockId)) return prev
        const next = new Set(prev)
        next.delete(blockId)
        return next
      })
    },
    [releaseReveal, setCollapsedIds],
  )

  // *Collapse all headings* and *Expand all headings*, for the page this tree shows.
  useEffect(() => {
    const onFoldHeadings = (e: Event): void => {
      const { pageId, fold } = (e as CustomEvent<FoldHeadingsRequest>).detail
      if (pageId !== pageKey) return
      const rows = blocksRef.current
      const outline = outlineOf(rows)
      const headings = foldableHeadings(outline)
      if (fold) {
        for (const id of headings) onBeforeCollapse?.(id)
        setRevealedIds(NO_REVEAL)
        // The closing palette gives the caret back to its block, which would open the fold again.
        const held = rows.findIndex(({ id }) => isHeldBlock(id))
        const over = rows.find(
          ({ id }, i) => i < held && held < foldEnd(outline, i) && headings.includes(id),
        )
        if (over) useBlockStore.getState().setFocused(over.id, 'start')
      }
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        for (const id of headings) {
          if (fold) next.add(id)
          else next.delete(id)
        }
        return next
      })
    }
    window.addEventListener(FOLD_HEADINGS_EVENT, onFoldHeadings)
    return () => window.removeEventListener(FOLD_HEADINGS_EVENT, onFoldHeadings)
  }, [pageKey, onBeforeCollapse, setCollapsedIds])

  // ── Reveal (transiently un-collapse the ancestor chain) ──────────────
  // The navigation-intent consumer (PageEditor) only knows the
  // TARGET block id; it has no way to find and expand whichever ancestors
  // are hiding it. Find, from the ref (event-time reads, same discipline as
  // `toggleCollapse` above), every collapsed block whose fold holds it: its
  // collapsed ancestors and any collapsed heading whose section it is in.
  //
  // The result becomes the transient overlay INSTEAD of a write to
  // the persisted set, and it REPLACES whatever was revealed before. Callers
  // re-assert the current target on every focus change, so navigating out of
  // the revealed subtree (to a target with no collapsed ancestors) computes
  // an empty overlay and the saved layout snaps back on its own — no separate
  // "restore" call.
  //
  // The release is driven by focus MOVING, not by focus being lost: clearing
  // `focusedBlockId` to null (editor blur, Escape, the `beforeCollapse` focus
  // rescue) makes BlockTree's effect bail before this call, so the overlay
  // outlives the blur and the revealed ancestors stay open until the next
  // focused block. That is deliberate — slamming the subtree shut under a
  // reader who merely clicked away would be worse — and it is bounded: the
  // overlay never exceeds one ancestor chain, is replaced wholesale by the
  // next reveal, and is dropped entirely on page change and unmount. Nothing
  // in it is ever persisted, so a stranded overlay cannot outlive a reload.
  const expandAncestors = useCallback((blockId: string) => {
    setRevealedIds((prev) => {
      const persisted = persistedCollapsedIdsRef.current
      // Nothing saved as collapsed and nothing revealed — skip the O(n) walk
      // entirely (this runs on every focus move).
      if (persisted.size === 0) return prev.size === 0 ? prev : NO_REVEAL
      // A collapsed heading hides its section too, not only its subtree.
      const next = new Set(foldsOver(outlineOf(blocksRef.current), blockId, persisted))
      if (sameIds(prev, next)) return prev
      return next.size === 0 ? NO_REVEAL : next
    })
  }, [])

  // ── hasChildren set ────────────────────────────────────────────────
  const hasChildrenSet = useMemo(() => {
    const set = new Set<string>()
    for (let i = 0; i < blocks.length - 1; i++) {
      const curr = blocks[i] as (typeof blocks)[number]
      const next = blocks[i + 1] as (typeof blocks)[number]
      if (next.depth > curr.depth) {
        set.add(curr.id)
      }
    }
    return set
  }, [blocks])

  // ── Foldable set (a heading folds its section too) ────────────
  const outline = useMemo(() => outlineOf(blocks), [blocks])
  const foldableSet = useMemo(() => {
    const set = new Set<string>()
    for (let i = 0; i < blocks.length; i++) {
      if (canFold(outline, i)) set.add((blocks[i] as FlatBlock).id)
    }
    return set
  }, [blocks, outline])

  // ── Visible blocks after collapse filtering ────────────────────────
  const visibleBlocks = useMemo(() => {
    if (collapsedIds.size === 0) return blocks
    const hidden = hiddenRows(outline, (i) => collapsedIds.has((blocks[i] as FlatBlock).id))
    return blocks.filter((_, i) => !hidden[i])
  }, [blocks, outline, collapsedIds])

  const foldedSiblings = useCallback(
    (blockId: string): string[] => {
      if (!collapsedIds.has(blockId)) return []
      const index = blocks.findIndex((b) => b.id === blockId)
      return index === -1 ? [] : foldedSiblingsAt(outline, index)
    },
    [blocks, outline, collapsedIds],
  )

  const foldedMove = useCallback(
    (
      rows: readonly FlatBlock[],
      blockId: string,
      direction: -1 | 1,
    ): FoldedMove | 'stay' | null => {
      const collapsed = collapsedIdsRef.current
      const rowsOutline = outlineOf(rows)
      // A block a fold hides moves with what carries it, never on its own.
      if (foldsOver(rowsOutline, blockId, collapsed).length > 0) return 'stay'
      const index = rows.findIndex((b) => b.id === blockId)
      if (index === -1) return null
      const block = rows[index] as FlatBlock
      const parentId = block.parent_id ?? null
      const carry = (i: number) =>
        carriedEnd(rowsOutline, i, collapsed.has((rows[i] as FlatBlock).id))
      const { end, to } = stepOver(rowsOutline, carry, index, direction)
      const roots = (from: number, until: number) =>
        rows
          .slice(from, until)
          .filter((b) => b.depth === block.depth)
          .map((b) => b.id)
      const ids = roots(index, end)
      if (to === null) {
        // A first or last child leaves its parent, with the siblings it hides.
        if (ids.length === 1) return null
        const parent = rows.find((b) => b.id === parentId)
        if (parent === undefined) return 'stay'
        const outer = rows.filter(
          (b) => b.parent_id === parent.parent_id && b.depth === parent.depth,
        )
        const slot = outer.indexOf(parent) + (direction > 0 ? 1 : 0)
        return { ids, parentId: parent.parent_id ?? null, index: slot }
      }
      const neighbour = direction < 0 ? roots(to, index) : roots(end, to)
      if (ids.length === 1 && neighbour.length === 1) return null
      const moving = new Set(ids)
      const slot = rows
        .slice(0, to)
        .filter(
          (b) => (b.parent_id ?? null) === parentId && b.depth === block.depth && !moving.has(b.id),
        ).length
      return { ids, parentId, index: slot }
    },
    [],
  )

  const foldedIndent = useCallback(
    (
      rows: readonly FlatBlock[],
      blockId: string,
      direction: 'in' | 'out',
    ): FoldedMove | 'stay' | null => {
      const collapsed = collapsedIdsRef.current
      const rowsOutline = outlineOf(rows)
      if (foldsOver(rowsOutline, blockId, collapsed).length > 0) return 'stay'
      const index = rows.findIndex((b) => b.id === blockId)
      if (index === -1 || !collapsed.has(blockId)) return null
      const siblings = foldedSiblingsAt(rowsOutline, index)
      if (siblings.length === 0) return null
      const block = rows[index] as FlatBlock
      const ids = [blockId, ...siblings]
      if (direction === 'in') {
        // Under the sibling before it, after its children, as the store's indent goes.
        let before = index - 1
        while (before >= 0 && (rows[before] as FlatBlock).depth > block.depth) before -= 1
        const parent = rows[before]
        if (parent === undefined || parent.depth !== block.depth) return 'stay'
        const slot = rows.filter((b) => b.parent_id === parent.id).length
        return { ids, parentId: parent.id, index: slot }
      }
      // Out to just after its parent, as the store's dedent goes.
      const parent = rows.find((b) => b.id === block.parent_id)
      if (parent === undefined) return 'stay'
      const outer = rows.filter((b) => b.parent_id === parent.parent_id && b.depth === parent.depth)
      return { ids, parentId: parent.parent_id ?? null, index: outer.indexOf(parent) + 1 }
    },
    [],
  )

  const unfoldLanded = useCallback(
    (before: readonly FlatBlock[], after: readonly FlatBlock[]) => {
      // The saved folds, not the shown ones: the unfold is saved, and a fold only revealed
      // for the caret would shut over the landed block once the caret leaves.
      const persisted = persistedCollapsedIdsRef.current
      const ids = unfoldedBy(outlineOf(before), outlineOf(after), persisted)
      if (ids.length === 0) return
      for (const id of ids) releaseReveal(id)
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
    },
    [releaseReveal, setCollapsedIds],
  )

  return {
    collapsedIds,
    toggleCollapse,
    expandBlock,
    expandAncestors,
    visibleBlocks,
    hasChildrenSet,
    foldableSet,
    foldedSiblings,
    foldedMove,
    foldedIndent,
    unfoldLanded,
  }
}
