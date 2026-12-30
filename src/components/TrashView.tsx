/**
 * TrashView — shows soft-deleted blocks (p15-t23..t25).
 *
 * WHERE deleted_at IS NOT NULL. Paginated via cursor.
 * Supports restore (p15-t24) and permanent purge (p15-t25).
 * Multi-select with shift-click range selection and batch actions.
 * Original location breadcrumbs via batchResolve.
 *
 * Sub-pieces extracted for testability:
 *  - useTrashFilter (hook); multi-select via shared useListMultiSelect
 *  - TrashRowItem (presentational sibling)
 *  - TrashPurgeDialog / TrashBatchPurgeDialog / TrashBatchRestoreDialog
 *    / TrashEmptyDialog / TrashRestoreAllDialog (sibling dialogs)
 */

import { type InfiniteData, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { History, MoreVertical, RotateCcw, Trash2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BatchActionToolbar } from '@/components/common/BatchActionToolbar'
import { TrashBatchPurgeDialog } from '@/components/TrashView/TrashBatchPurgeDialog'
import { TrashBatchRestoreDialog } from '@/components/TrashView/TrashBatchRestoreDialog'
import { TrashEmptyDialog } from '@/components/TrashView/TrashEmptyDialog'
import { TrashListView } from '@/components/TrashView/TrashListView'
import { TrashPurgeDialog } from '@/components/TrashView/TrashPurgeDialog'
import { TrashRestoreAllDialog } from '@/components/TrashView/TrashRestoreAllDialog'
import type { TrashRow } from '@/components/TrashView/TrashRowItem'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { IconButton } from '@/components/ui/icon-button'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { SearchInput } from '@/components/ui/search-input'
import { SheetTrigger } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TRASH_QUERY_ROOT } from '@/hooks/derived-caches'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { useListMultiSelect } from '@/hooks/useListMultiSelect'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useSelectAll } from '@/hooks/useSelectAll'
import { useTrashBreadcrumbs } from '@/hooks/useTrashBreadcrumbs'
import { useTrashDescendantCounts } from '@/hooks/useTrashDescendantCounts'
import { useTrashFilter } from '@/hooks/useTrashFilter'
import { useTrashListShortcuts } from '@/hooks/useTrashListShortcuts'
import { isInvalidOperation, unwrap } from '@/lib/app-error'
import type { BlockRow, PageResponse } from '@/lib/bindings'
import { commands, TOMBSTONE_RETENTION_DAYS } from '@/lib/bindings'
import { normalizeBlockRefTitle, resolveStoreTitle, untitledOr } from '@/lib/block-title'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { displayPageTitle } from '@/lib/date-utils'
import { takenNameReason } from '@/lib/error-display'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import {
  PartialPurgeError,
  purgeAllDeletedInSpace,
  restoreAllDeletedInSpace,
} from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { spokenUtterances } from '@/lib/speech/spoken-text'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { withoutStep } from '@/stores/undo'

/** What the toast says of a restored row, and the page its Open button opens. */
function restoredTo(
  block: BlockRow,
  pageTitle: string | null,
  t: TFunction,
): { message: string; page?: { id: string; title: string } } {
  if (block.block_type !== 'content') {
    const title = untitledOr(block.content)
    const message = t('trash.restoredNamed', { name: displayPageTitle(title) })
    return block.block_type === 'page' ? { message, page: { id: block.id, title } } : { message }
  }
  if (block.page_id === null || pageTitle === null) return { message: t('trash.blockRestored') }
  return {
    message: t('trash.restoredTo', { page: displayPageTitle(pageTitle) }),
    page: { id: block.page_id, title: pageTitle },
  }
}

export function TrashView(): React.ReactElement {
  const { t } = useTranslation()
  const setView = useNavigationStore((st) => st.setView)
  const callbacks = useRichContentCallbacks()
  const onTagClick = useTagClickHandler()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)

  const { filterText, setFilterText, debouncedFilter, clearFilter } = useTrashFilter()

  // The query key carries the active space, so a space switch is a fresh
  // query: a late load-more response for a superseded space lands in that
  // key's observer-less cache entry instead of being grafted onto the new
  // space's list. The client is passed EXPLICITLY as the 2nd arg so no
  // `QueryClientProvider` ancestor is required. `listTrash` takes no
  // AbortSignal, so none is forwarded.
  const queryKey = useMemo(
    () => [TRASH_QUERY_ROOT, currentSpaceId, debouncedFilter],
    [currentSpaceId, debouncedFilter],
  )
  const { data, isFetching, isError, hasNextPage, fetchNextPage, isFetchingNextPage, refetch } =
    useInfiniteQuery(
      {
        queryKey,
        queryFn: async ({ pageParam }): Promise<PageResponse<TrashRow>> => {
          // Trash is scoped to the active space (each space owns its own deletion
          // set). With no active space there is nothing to list, so resolve to an
          // empty page locally; the backend rejects a malformed `Active('')` scope.
          if (currentSpaceId == null) {
            return { items: [], next_cursor: null, has_more: false, total_count: null }
          }
          const scope = requireActiveScope(currentSpaceId)
          if (debouncedFilter !== '') {
            return unwrap(
              await commands.searchTrash(
                debouncedFilter,
                pageParam ?? null,
                PAGINATION_LIMIT,
                scope,
              ),
            )
          }
          return unwrap(await commands.listTrash(pageParam ?? null, PAGINATION_LIMIT, scope, false))
        },
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (lastPage) => (lastPage.has_more ? lastPage.next_cursor : undefined),
        // Page 1 is re-fetched on every mount.
        refetchOnMount: 'always',
        // Space switching is an in-place `setCurrentSpace` (no route remount),
        // so `refetchOnMount` alone would serve space A's cached, possibly-stale
        // trash on an A→B→A switch. `staleTime: 0` makes re-observing a cached
        // space refetch in the background; window/reconnect refetch stay off.
        staleTime: 0,
        // Keep the prior key's pages visible until the new fetch resolves, so a
        // space switch does not blank the list to a skeleton.
        placeholderData: keepPreviousData,
      },
      queryClient,
    )

  const blocks = useMemo<TrashRow[]>(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  // The first read shows the skeleton and a Load more its busy button; a
  // refetch over the list on screen, empty or not, shows neither. Not
  // `isLoading`, which a Retry after a failed first read leaves false.
  const loading = (isFetching && data === undefined) || isFetchingNextPage
  const hasMore = hasNextPage
  const matchCount = data?.pages[0]?.total_count ?? 0
  // A search that finds nothing does not make the bin an empty one.
  const searching = debouncedFilter !== ''
  const hasItems = searching || blocks.length > 0
  // *Empty Trash* and *Restore all* take the whole bin, not what a search shows of it.
  const offersAll = hasItems && !searching
  const loadMore = useLoadMore({ data, fetchNextPage })
  // The batch-action callers below reload to reflect a just-applied write.
  const reload = useCallback(() => {
    void refetch()
  }, [refetch])

  // Optimistic removal after single-item restore/purge: the `updater` is
  // applied per cached page via `setQueryData`, dropping the block from
  // whichever page holds it (filter-of-concat === concat-of-filtered). Fresh
  // page objects, no mutation. The removal shows at once; the refetch behind it (`reload`, then the change
  // feed's `structure` invalidation) brings what it cannot know, such as a
  // restored ancestor or purged descendants.
  const setBlocks = useCallback(
    (updater: (prev: TrashRow[]) => TrashRow[]) => {
      // The whole list too while a search is on, for when it is cleared.
      queryClient.setQueriesData<InfiniteData<PageResponse<TrashRow>>>(
        { queryKey: [TRASH_QUERY_ROOT, currentSpaceId] },
        (old) => {
          if (!old) return old
          const pages = old.pages.map((page) => ({ ...page, items: updater(page.items) }))
          return { ...old, pages }
        },
      )
    },
    [currentSpaceId],
  )

  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null)
  const askedAbout = blocks.find((block) => block.id === confirmPurgeId)
  const purgeName =
    askedAbout === undefined
      ? ''
      : askedAbout.block_type === 'content'
        ? normalizeBlockRefTitle(
            // Its text alone, not the task state a reader would hear before it.
            spokenUtterances([{ ...askedAbout, todo_state: null }], callbacks, t)[0]?.text ?? null,
          )
        : displayPageTitle(untitledOr(askedAbout.content))

  const listRef = useRef<HTMLDivElement>(null)

  // ── Multi-select (extracted hook) ────────────────────────────────
  const {
    selected,
    toggleSelection,
    selectAll: selectLoaded,
    clearSelection,
    handleRowClick,
  } = useListMultiSelect({ items: blocks, getItemId: (b: BlockRow) => b.id })
  const { selectAll, selectingAll } = useSelectAll({
    basis: `${currentSpaceId ?? ''}|${debouncedFilter}`,
    hasMore,
    loading,
    isError,
    loadMore,
    selected,
    selectAll: selectLoaded,
  })
  const [confirmBatchPurge, setConfirmBatchPurge] = useState(false)
  const [confirmBatchRestore, setConfirmBatchRestore] = useState(false)
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false)
  const [confirmRestoreAll, setConfirmRestoreAll] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const isMobile = useIsMobile()

  // Sub-fix 8: prompt before restoring large batches (>5) so the user
  // doesn't unwind a long cascade with a misclick. Mirrors the existing
  // batch-purge confirmation flow.
  const BATCH_RESTORE_CONFIRM_THRESHOLD = 5

  // ── List keyboard navigation ─────────────────────────────────────
  const {
    focusedIndex,
    setFocusedIndex,
    handleKeyDown: navHandleKeyDown,
  } = useListKeyboardNavigation({
    itemCount: blocks.length,
    // A new space or filter resets the cursor; Load more only clamps it.
    resetKey: `${currentSpaceId ?? ''}|${debouncedFilter}`,
    homeEnd: true,
    pageUpDown: true,
    listRef,
  })

  // ── Original-location breadcrumbs + descendant counts (extracted) ──
  const { getPageLabel, getPageTitle } = useTrashBreadcrumbs(blocks)
  const descendantCounts = useTrashDescendantCounts(blocks)

  // ── Single-item actions ──────────────────────────────────────────

  const handleRestore = useCallback(
    async (block: BlockRow) => {
      if (!block.deleted_at) return
      try {
        await withoutStep(commands.restoreBlock(block.id, block.deleted_at).then(unwrap))
        recordGraphStructureChange()
        setBlocks((prev) => prev.filter((b) => b.id !== block.id))
        // The restore also brings back a trashed ancestor, which lists
        // as its own row.
        reload()
        if (block.block_type === 'page' || block.block_type === 'tag') {
          // The shared gate rather than a local `?? t('common.untitled')`.
          // Two catalogue entries spell the same placeholder (`common.untitled`
          // and the `block.untitled` the seeders use) and this one tested
          // `=== null`, so a whitespace-titled page restored here disagreed
          // with what `preload` writes back on the next sync.
          useResolveStore
            .getState()
            .set(block.id, resolveStoreTitle(block.block_type, block.content), false)
        }
        // Chips into the restored subtree go live.
        void useResolveStore.getState().refreshDeleted(currentSpaceId)
        const { message, page } = restoredTo(block, getPageTitle(block), t)
        notify.success(
          message,
          page && {
            action: {
              label: t('trash.openRestored'),
              onClick: () =>
                useTabsStore
                  .getState()
                  .navigateToPage(page.id, page.title, page.id === block.id ? undefined : block.id),
            },
          },
        )
      } catch (err) {
        logger.error('TrashView', 'Failed to restore block', { blockId: block.id }, err)
        notify.error(takenNameReason(err) ?? t('trash.restoreFailed'))
      }
    },
    [currentSpaceId, getPageTitle, reload, setBlocks, t],
  )

  const handlePurge = useCallback(
    async (blockId: string) => {
      try {
        await withoutStep(commands.purgeBlock(blockId).then(unwrap))
        setBlocks((prev) => prev.filter((b) => b.id !== blockId))
        // The purge erased the whole subtree, including descendants trashed
        // earlier that list as their own rows.
        reload()
        setConfirmPurgeId(null)
        notify.success(t('trash.blockPurged'))
      } catch (err) {
        logger.error('TrashView', 'Failed to purge block', { blockId }, err)
        notify.error(t('trash.purgeFailed'))
      }
    },
    [reload, setBlocks, t],
  )

  // ── Batch actions ────────────────────────────────────────────────

  // Single IPC for the entire batch. The previous
  // implementation looped `restoreBlock` per row (50 IMMEDIATE txs +
  // 50 op_log scopes for a 50-row selection); the backend now handles
  // the whole list in one tx. Resolve-store updates and per-row
  // failure tolerance are folded into the post-IPC pass: the backend
  // skips ids that are MISSING but REFUSES a LIVE one, like
  // `restoreBlock`, so a row restored in
  // another window since this listing loaded fails the whole batch; we
  // apply the resolve-store hint for every selected page/tag regardless
  // (the store is content-addressable and tolerates over-broad sets).
  const handleBatchRestore = useCallback(async () => {
    const selectedBlocks = blocks.filter((b) => selected.has(b.id) && b.deleted_at)
    if (selectedBlocks.length === 0) return
    setConfirmBatchRestore(false)
    let restored = 0
    try {
      restored = (
        await withoutStep(commands.restoreBlocksByIds(selectedBlocks.map((b) => b.id)).then(unwrap))
      ).affected_count
      recordGraphStructureChange()
      for (const block of selectedBlocks) {
        if (block.block_type === 'page' || block.block_type === 'tag') {
          // Same gate as the single-row restore above.
          useResolveStore
            .getState()
            .set(block.id, resolveStoreTitle(block.block_type, block.content), false)
        }
      }
      void useResolveStore.getState().refreshDeleted(currentSpaceId) // #5246
    } catch (err) {
      // Surface the failure (matching the single-item path) and KEEP the
      // selection so the user can retry — clearing it here would silently
      // discard the user's selection on an error they couldn't see.
      logger.error('TrashView', 'Batch restore failed', { count: selectedBlocks.length }, err)
      notify.error(takenNameReason(err) ?? t('trash.batchRestoreFailed'))
      // The most likely cause is now a STALE LISTING: the backend
      // refuses a live id, and an id goes live when another window restores
      // it. Retrying the same selection against the same stale rows fails
      // identically every time, so reload before the user can retry. The
      // selection survives the reload deliberately (see above); only the
      // rows behind it are refreshed.
      reload()
      return
    }
    reload()
    clearSelection()
    if (restored > 0) {
      notify.success(t('trash.batchRestored', { count: selectedBlocks.length }))
    } else {
      // A confirmed bulk action that changed nothing while rows were listed.
      // The backend matches ids byte for byte after canonicalising them, so a
      // stored id that is not canonical uppercase is listed but never matched,
      // and the call resolves with a count of 0 instead of failing. `sample`
      // shows a listed id's shape; never its content.
      logger.warn('TrashView', 'batch restore changed nothing', {
        listed: selectedBlocks.length,
        sample: selectedBlocks[0]?.id,
      })
      notify.error(t('trash.batchRestoreFailed'))
    }
  }, [blocks, selected, currentSpaceId, reload, clearSelection, t])

  // Sub-fix 8: gated entry point for the batch restore action.
  // Restores immediately for small selections; surfaces a confirmation
  // dialog when the batch exceeds {@link BATCH_RESTORE_CONFIRM_THRESHOLD}.
  const requestBatchRestore = useCallback(() => {
    if (selected.size > BATCH_RESTORE_CONFIRM_THRESHOLD) {
      setConfirmBatchRestore(true)
    } else {
      // `handleBatchRestore` toasts + logs its own failure; never rejects.
      void handleBatchRestore()
    }
  }, [selected.size, handleBatchRestore])

  // ── Keyboard shortcuts (extracted hook) ──────────────────────────
  // Hook is invoked *after* requestBatchRestore is declared — its dep
  // array references it and a forward reference would hit the TDZ.
  const requestBatchPurge = useCallback(() => setConfirmBatchPurge(true), [])
  useTrashListShortcuts({
    listRef,
    blocks,
    focusedIndex,
    selectedSize: selected.size,
    navHandleKeyDown,
    toggleSelection,
    selectAll,
    clearSelection,
    requestBatchRestore,
    restoreRow: (block) => void handleRestore(block),
    requestBatchPurge,
  })

  // Single IPC for the entire batch. Replaces a
  // per-id loop where each iteration ran the full ~13-table cleanup
  // chain in its own IMMEDIATE tx; the backend now sweeps the whole
  // list in one tx, running each cleanup-chain query once. Cascade-
  // deleted ids that would have surfaced as `not_found` in the old
  // loop (and were counted as success) are now silently skipped server-
  // side — the returned count reflects rows actually removed.
  const handleBatchPurge = useCallback(async () => {
    const selectedIds = Array.from(selected)
    if (selectedIds.length === 0) return
    setConfirmBatchPurge(false)
    let purged = 0
    try {
      purged = (await withoutStep(commands.purgeBlocksByIds(selectedIds).then(unwrap)))
        .affected_count
    } catch (err) {
      logger.error('TrashView', 'Batch purge failed', { count: selectedIds.length }, err)
      // `purge_blocks_by_ids` rejects the WHOLE batch with
      // `invalid_operation` when it contains a live (already-restored) id:
      // the listing this selection came from is stale (e.g. a restore on
      // another device/window landed after it rendered). Retrying the same
      // ids fails identically, so — unlike the generic branch below — clear
      // the stale selection and refresh the listing instead of keeping it
      // for a doomed retry.
      if (isInvalidOperation(err)) {
        reload()
        clearSelection()
        notify.error(t('trash.batchPurgeStale'))
        return
      }
      // Surface the failure (matching the single-item path) and KEEP the
      // selection so the user can retry — clearing it here would silently
      // discard the user's selection on an error they couldn't see.
      notify.error(t('trash.batchPurgeFailed'))
      return
    }
    reload()
    clearSelection()
    if (purged > 0) {
      notify.success(t('trash.batchPurged', { count: selectedIds.length }))
    } else {
      logger.warn('TrashView', 'batch purge changed nothing', {
        listed: selectedIds.length,
        sample: selectedIds[0],
      })
      notify.error(t('trash.batchPurgeFailed'))
    }
  }, [selected, reload, clearSelection, t])

  // "Empty trash" must only touch the active space's tombstones:
  // the view, its badge, and this very dialog's item count are all
  // space-scoped, so the destructive action behind them must be too.
  // `currentSpaceId == null` mirrors `queryFn`'s guard above — with no
  // active space there is nothing loaded (and the header button that
  // triggers this is hidden), but guard defensively anyway.
  const handleEmptyTrash = useCallback(async () => {
    if (currentSpaceId == null) return
    try {
      const result = await withoutStep(purgeAllDeletedInSpace(currentSpaceId))
      reload()
      clearSelection()
      setConfirmEmptyTrash(false)
      if (result.affected_count > 0) {
        notify.success(t('trash.allPurged'))
      } else if (blocks.length > 0) {
        logger.warn('TrashView', 'empty trash changed nothing', {
          listed: blocks.length,
          sample: blocks[0]?.id,
        })
        notify.error(t('trash.emptyTrashFailed'))
      }
    } catch (err) {
      logger.error('TrashView', 'Failed to empty trash', undefined, err)
      // `purgeAllDeletedInSpace` chunks the purge; each chunk is its
      // own committed transaction, so a `PartialPurgeError` with a positive
      // `affectedCount` means SOME of the trash was actually removed before
      // the failing chunk, even though the call rejected. Say so (and
      // refresh the now-stale listing) instead of the plain failure toast,
      // which would tell the user nothing changed when it did.
      if (err instanceof PartialPurgeError && err.affectedCount > 0) {
        reload()
        clearSelection()
        setConfirmEmptyTrash(false)
        notify.error(t('trash.emptyTrashPartial', { count: err.affectedCount }))
        return
      }
      notify.error(t('trash.emptyTrashFailed'))
    }
  }, [blocks, currentSpaceId, reload, clearSelection, t])

  // Same space-scoping as handleEmptyTrash: "Restore all" must not
  // resurrect trashed blocks in spaces other than the one this view shows.
  const handleRestoreAll = useCallback(async () => {
    if (currentSpaceId == null) return
    try {
      const result = await withoutStep(restoreAllDeletedInSpace(currentSpaceId))
      reload()
      clearSelection()
      setConfirmRestoreAll(false)
      if (result.affected_count > 0) {
        recordGraphStructureChange()
        void useResolveStore.getState().refreshDeleted(currentSpaceId) // #5246
        notify.success(t('trash.allRestored', { count: result.affected_count }))
      } else if (blocks.length > 0) {
        logger.warn('TrashView', 'restore all changed nothing', {
          listed: blocks.length,
          sample: blocks[0]?.id,
        })
        notify.error(t('trash.restoreAllFailed'))
      }
    } catch (err) {
      logger.error('TrashView', 'Failed to restore all blocks', undefined, err)
      // Each chunk commits on its own, so a rejection can still have put rows
      // back; the chips and the prefetched subtrees must hear about those even on failure.
      if (err instanceof PartialPurgeError && err.affectedCount > 0) {
        recordGraphStructureChange()
        void useResolveStore.getState().refreshDeleted(currentSpaceId)
        reload()
        clearSelection()
        setConfirmRestoreAll(false)
        notify.error(t('trash.restoreAllPartial', { count: err.affectedCount }))
        return
      }
      // The drain wraps the failing chunk's error, so the refusal is its cause.
      notify.error(
        takenNameReason(err instanceof PartialPurgeError ? err.cause : err) ??
          t('trash.restoreAllFailed'),
      )
    }
  }, [blocks, currentSpaceId, reload, clearSelection, t])

  // ── Scroll focused item into view ────────────────────────────────
  // The list is virtualized inside `TrashListView`, which now owns
  // keeping the keyboard-focused row in view via the virtualizer's
  // `scrollToIndex` (a DOM-index `querySelectorAll('[data-trash-item]')`
  // here would index the *windowed* slice, not the absolute list, and
  // miss any row outside the current window after a Home/End/PageDown jump).

  // ── Row click with focus tracking ────────────────────────────────
  const handleRowClickWithFocus = useCallback(
    (blockId: string, e: React.MouseEvent) => {
      handleRowClick(blockId, e)
      const index = blocks.findIndex((b) => b.id === blockId)
      if (index >= 0) setFocusedIndex(index)
    },
    [handleRowClick, blocks, setFocusedIndex],
  )

  return (
    <section
      className="trash-view mx-auto flex w-full max-w-list flex-1 flex-col space-y-4"
      aria-label={t('trash.regionLabel')}
    >
      {/* `FeaturePageHeader` carries the `<h1>` landmark and, on desktop,
          Restore all and Empty trash on its right. A phone hides the title,
          so the two move into a ⋮ menu at the end of the filter row. An empty
          bin and a search show neither. */}
      <FeaturePageHeader
        title={t('sidebar.trash')}
        className="trash-view-header"
        {...(offersAll &&
          !isMobile && {
            actions: (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmRestoreAll(true)}
                  data-testid="trash-restore-all-btn"
                >
                  <RotateCcw />
                  {t('trash.restoreAllHeaderButton')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmEmptyTrash(true)}
                  data-testid="trash-empty-trash-btn"
                >
                  <Trash2 />
                  {t('trash.emptyTrashButton')}
                </Button>
              </>
            ),
          })}
      />

      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {t('trash.editHistoryHint')}
        <Button variant="outline" size="sm" onClick={() => setView('history')}>
          <History />
          {t('trash.editHistoryButton')}
        </Button>
      </p>

      {/* An empty bin says it in its empty state. */}
      {hasItems && (
        <p className="text-sm text-muted-foreground">
          {t('trash.retention', { days: TOMBSTONE_RETENTION_DAYS })}
        </p>
      )}

      {/* Filter input — SearchInput already provides an inline ✕ clear button
 with proper touch-target + focus-ring + a11y per AGENTS.md. */}
      {hasItems && (
        <div className="flex items-center gap-2">
          <SearchInput
            searchIcon
            wrapperClassName="min-w-0 flex-1"
            placeholder={t('trash.filterPlaceholder')}
            aria-label={t('trash.filterPlaceholder')}
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            data-testid="trash-filter-input"
            clearAriaLabelKey="trash.searchClear"
          />
          {isMobile && offersAll && (
            <MenuSheet
              open={moreMenuOpen}
              onOpenChange={setMoreMenuOpen}
              title={t('trash.moreMenu')}
              trigger={
                <SheetTrigger asChild>
                  <IconButton
                    variant="ghost"
                    className="coarse:size-(--touch-target)"
                    tooltip={t('trash.moreMenu')}
                    ariaLabel={t('trash.moreMenu')}
                    data-testid="trash-more"
                  >
                    <MoreVertical />
                  </IconButton>
                </SheetTrigger>
              }
              data-testid="trash-more-menu"
            >
              <PopoverMenuItem
                onClick={() => {
                  setMoreMenuOpen(false)
                  setConfirmRestoreAll(true)
                }}
              >
                <RotateCcw aria-hidden="true" />
                {t('trash.restoreAllHeaderButton')}
              </PopoverMenuItem>
              <PopoverMenuItem
                tone="destructive"
                onClick={() => {
                  setMoreMenuOpen(false)
                  setConfirmEmptyTrash(true)
                }}
              >
                <Trash2 aria-hidden="true" />
                {t('trash.emptyTrashButton')}
              </PopoverMenuItem>
            </MenuSheet>
          )}
        </div>
      )}

      {/* Filtered count */}
      {searching && blocks.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="trash-filter-count">
          {t('trash.matchCount', { count: matchCount })}
        </p>
      )}

      {/* Selection toolbar */}
      {selected.size > 0 && (
        <BatchActionToolbar
          selectedCount={selected.size}
          listRef={listRef}
          onClear={clearSelection}
          className="trash-selection-toolbar"
          suppressRangeSelectHint
        >
          <Button variant="outline" size="sm" onClick={selectAll} loading={selectingAll}>
            {t('trash.selectAllButton')}
          </Button>
          {/* surface the BATCH_RESTORE_CONFIRM_THRESHOLD boundary so
              users know a confirmation kicks in for selections > 5. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                onClick={requestBatchRestore}
                data-testid="trash-batch-restore-btn"
                aria-keyshortcuts="Shift+R"
              >
                <RotateCcw />
                {t('trash.restoreSelectedButton')}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>
                {t('trash.restoreThresholdTooltip', {
                  threshold: BATCH_RESTORE_CONFIRM_THRESHOLD,
                })}
              </p>
            </TooltipContent>
          </Tooltip>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setConfirmBatchPurge(true)}
            data-testid="trash-batch-purge-btn"
            aria-keyshortcuts="Shift+Delete"
          >
            <Trash2 />
            {t('trash.purgeSelectedButton')}
          </Button>
          {/*  sub-fix 6: surface Shift+Click range-select hint inside the toolbar. */}
          <span
            className="hidden text-xs text-muted-foreground sm:not-coarse:inline"
            data-testid="trash-batch-hint"
          >
            {t('trash.batchHint')}
          </span>
        </BatchActionToolbar>
      )}

      <TrashListView
        ref={listRef}
        blocks={blocks}
        loading={loading}
        // Gated on `!isFetching` so a stale cached failure doesn't
        // paint the error card while the `refetchOnMount:'always'`
        // re-validation is still in flight.
        loadError={isError && !isFetching && t('trash.loadFailed')}
        onRetryLoad={reload}
        debouncedFilter={debouncedFilter}
        hasMore={hasMore}
        onLoadMore={loadMore}
        focusedIndex={focusedIndex}
        selectedIds={selected}
        descendantCounts={descendantCounts}
        callbacks={callbacks}
        onTagClick={onTagClick}
        onClearFilter={clearFilter}
        onRowClick={handleRowClickWithFocus}
        onToggleSelection={toggleSelection}
        onRestore={(block) => void handleRestore(block)}
        onRequestPurge={setConfirmPurgeId}
        getPageLabel={getPageLabel}
      />

      <TrashPurgeDialog
        blockId={confirmPurgeId}
        name={purgeName}
        onOpenChange={(open) => {
          if (!open) setConfirmPurgeId(null)
        }}
        onConfirm={(blockId) => void handlePurge(blockId)}
      />

      <TrashBatchPurgeDialog
        open={confirmBatchPurge}
        selectedCount={selected.size}
        onOpenChange={setConfirmBatchPurge}
        onConfirm={handleBatchPurge}
      />

      <TrashBatchRestoreDialog
        open={confirmBatchRestore}
        selectedCount={selected.size}
        onOpenChange={setConfirmBatchRestore}
        onConfirm={handleBatchRestore}
      />

      <TrashEmptyDialog
        open={confirmEmptyTrash}
        itemCount={blocks.length}
        hasMore={hasMore}
        onOpenChange={setConfirmEmptyTrash}
        onConfirm={handleEmptyTrash}
      />

      <TrashRestoreAllDialog
        open={confirmRestoreAll}
        onOpenChange={setConfirmRestoreAll}
        onConfirm={handleRestoreAll}
      />
    </section>
  )
}
