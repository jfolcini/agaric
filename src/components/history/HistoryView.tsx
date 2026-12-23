/**
 * HistoryView --- global operation log with multi-select for batch revert.
 *
 * Top-level orchestrator: owns data loading, filter state, dialog open
 * states, and composes `HistoryFilterBar` + `HistorySelectionToolbar`
 * + `HistoryListView` + the revert / restore dialogs. Selection,
 * keyboard navigation, list rendering, and the dialog IPCs each live
 * in their own hook / sibling component.
 */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, Clock } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { HistoryRestoreDialog } from '@/components/dialogs/HistoryRestoreDialog'
import { HistoryRevertDialog } from '@/components/dialogs/HistoryRevertDialog'
import { HistoryFilterBar } from '@/components/history/HistoryFilterBar'
import { HistoryListView } from '@/components/history/HistoryListView'
import { HistorySelectionToolbar } from '@/components/history/HistorySelectionToolbar'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { CompactionCard } from '@/components/templates/CompactionCard'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { IconButton } from '@/components/ui/icon-button'
import { useHistoryDiffToggle } from '@/hooks/useHistoryDiffToggle'
import { useHistoryKeyboardNav } from '@/hooks/useHistoryKeyboardNav'
import { entryKey, useHistorySelection } from '@/hooks/useHistorySelection'
import { showListCursor } from '@/hooks/useListKeyboardNavigation'
import { useRegisterPrimaryFocus } from '@/hooks/usePrimaryFocus'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { unwrap } from '@/lib/app-error'
import type { HistoryEntry, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { categorizeHistoryError, type HistoryErrorCategory } from '@/lib/categorize-history-error'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { displayPageTitle } from '@/lib/date-utils'
import { ALL_PAGES_HISTORY_ID, deletedBlockId } from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { type HistoryPageScope, useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'

/** What each deleted block is called, by id: `null` once it is gone for good. */
type DeletedNames = Map<string, string | null>

type HistoryPage = PageResponse<HistoryEntry> & { deletedNames: DeletedNames }

/**
 * A `delete_block` op carries only the block's id. Asked afresh, not through the resolve store,
 * which still names a block purged since.
 */
async function loadDeletedNames(entries: HistoryEntry[], spaceId: string): Promise<DeletedNames> {
  const names: DeletedNames = new Map()
  for (const entry of entries) {
    const id = deletedBlockId(entry)
    if (id !== null) names.set(id, null)
  }
  if (names.size === 0) return names
  try {
    const blocks = unwrap(
      await commands.batchResolve([...names.keys()], requireActiveScope(spaceId)),
    )
    for (const { id, title, block_type } of blocks) {
      const text = title ?? ''
      names.set(id, block_type === 'page' ? displayPageTitle(text) : text)
    }
    return names
  } catch (err) {
    logger.warn('HistoryView', 'Failed to name what was deleted', { count: names.size }, err)
    return new Map()
  }
}

export function HistoryView(): React.ReactElement {
  const { t } = useTranslation()
  const [opTypeFilter, setOpTypeFilter] = useState<string | null>(null)
  const [confirmRevert, setConfirmRevert] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState<HistoryEntry | null>(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  // History is read in the active space, like every other view; the
  // former *All spaces* switch was the one cross-space read left in the app.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // The page menu hands off the page to scope to. It is kept with the
  // space it was opened in, so a space switch while mounted drops it.
  const pendingHistoryPage = useNavigationStore((s) => s.pendingHistoryPage)
  const [pageScope, setPageScope] = useState<{
    page: HistoryPageScope
    spaceId: string | null
  } | null>(() =>
    pendingHistoryPage == null ? null : { page: pendingHistoryPage, spaceId: currentSpaceId },
  )
  useEffect(() => {
    if (pendingHistoryPage != null) useNavigationStore.getState().setPendingHistoryPage(null)
  }, [pendingHistoryPage])
  const scopedPage = pageScope?.spaceId === currentSpaceId ? pageScope.page : null
  const historyPageId = scopedPage?.id ?? ALL_PAGES_HISTORY_ID
  const { expandedKeys, diffCache, loadingDiffs, handleToggleDiff } = useHistoryDiffToggle<string>(
    (entry) => entryKey(entry),
  )

  const listRef = useRef<HTMLDivElement>(null)
  // Register the list container as the primary focus target so switching to
  // History via sidebar lands focus on the entries list (not #main-content),
  // letting the user immediately arrow-navigate.
  useRegisterPrimaryFocus(listRef)

  // ── Data loading ─────────────────────────────────────────────────
  // The query key carries the fetch inputs (op-type filter + active space), so a
  // filter/scope change is a fresh query: a late load-more response for a
  // superseded filter/scope lands in that key's observer-less cache entry
  // instead of being grafted onto the new list. `listPageHistory` takes no
  // AbortSignal, so none is forwarded. `reloadAfterMutation` resets this exact
  // cache entry, so the key is built once here.
  const queryKey = useMemo(
    () => ['pageHistory', historyPageId, opTypeFilter, currentSpaceId],
    [historyPageId, opTypeFilter, currentSpaceId],
  )
  const {
    data,
    isFetching,
    isError,
    error: queryError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    refetch,
  } = useInfiniteQuery(
    {
      queryKey,
      queryFn: async ({ pageParam }): Promise<HistoryPage> => {
        // No active space: nothing to list, never dispatch.
        if (currentSpaceId == null) {
          return {
            items: [],
            next_cursor: null,
            has_more: false,
            total_count: null,
            deletedNames: new Map(),
          }
        }
        try {
          const result = unwrap(
            await commands.listPageHistory(
              historyPageId,
              opTypeFilter ?? null,
              requireActiveScope(currentSpaceId),
              pageParam ?? null,
              PAGINATION_LIMIT,
            ),
          )
          return { ...result, deletedNames: await loadDeletedNames(result.items, currentSpaceId) }
        } catch (err) {
          const category = categorizeHistoryError(err)
          if (category !== null) {
            logger.error(
              'HistoryView',
              'Failed to load history page',
              {
                category,
                pageId: historyPageId,
                opTypeFilter: opTypeFilter ?? null,
                spaceId: currentSpaceId,
                cursor: pageParam ?? null,
              },
              err,
            )
          }
          throw err
        }
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => (lastPage.has_more ? lastPage.next_cursor : undefined),
      // Page 1 is re-fetched on every mount.
      refetchOnMount: 'always',
      // The op-type filter / space scope switch in place (no remount), so
      // `refetchOnMount` alone doesn't re-hit the backend when returning to a
      // previously-viewed filter/scope, and `reloadAfterMutation` only resets the
      // CURRENT key — a cached other-filter view could show pre-mutation pages.
      // `staleTime: 0` makes re-observing a cached basis refetch in the
      // background (window/reconnect refetch stay off).
      staleTime: 0,
      // Keep the prior entries visible while an op-type/scope change refetches,
      // instead of blanking the list to a skeleton.
      placeholderData: keepPreviousData,
    },
    queryClient,
  )

  const entries = useMemo<HistoryEntry[]>(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  const deletedNames = useMemo<DeletedNames>(
    () => new Map(data?.pages.flatMap((p) => [...p.deletedNames])),
    [data],
  )
  // `loading` is true during ANY in-flight fetch (initial AND load-more),
  // driving both the skeleton and the LoadMoreButton busy state (`isLoading`
  // would be false during load-more).
  const loading = isFetching
  const hasMore = hasNextPage
  // The categorised failure drives the banner's server/unknown detail line. It
  // is DERIVED from the query error (not component state set inside the
  // queryFn) because the cached error survives a remount, so the detail line is
  // correct immediately on reopen.
  const errorCategory: HistoryErrorCategory | null =
    isError && queryError != null ? categorizeHistoryError(queryError) : null
  // A typed cancellation is expected control flow, so its null category also
  // suppresses the banner and retry affordance instead of inventing a fourth
  // display category for it.
  const error = isError && errorCategory !== null ? t('history.loadFailed') : null
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])
  // `refetch()` re-runs the query for the retry button.
  const reload = useCallback(() => {
    void refetch()
  }, [refetch])

  // ── Selection (multi-select with shift-range) ────────────────────
  const {
    selectedIds,
    toggleSelectedIndex,
    selectAll,
    clearSelection,
    handleRowClick: selectionHandleRowClick,
    getSelectedEntries,
  } = useHistorySelection(entries)

  // ── Keyboard navigation (Arrow / vim / Home / End / PageUp/Down) ─
  const { focusedIndex, setFocusedIndex } = useHistoryKeyboardNav({
    itemCount: entries.length,
    resetKey: queryKey,
    listRef,
    hasSelection: selectedIds.size > 0,
    onToggleSelection: toggleSelectedIndex,
    onSelectAll: selectAll,
    onConfirmRevert: () => setConfirmRevert(true),
    onClearSelection: clearSelection,
  })

  // Reset the selection when the filter or the active space changes
  // (entries are replaced by the paginated query), so a stale selection from
  // the previous scope doesn't leak into the new one. `resetKey` resets focus.
  useEffect(() => {
    clearSelection()
  }, [historyPageId, opTypeFilter, currentSpaceId, clearSelection])

  // Glue selection+focus row click together for HistoryListView.
  const handleRowClick = useCallback(
    (index: number, e: React.MouseEvent) => {
      selectionHandleRowClick(index, e)
      setFocusedIndex(index)
    },
    [selectionHandleRowClick, setFocusedIndex],
  )

  const handleRestoreToHere = useCallback((entry: HistoryEntry) => {
    setRestoreTarget(entry)
    setConfirmRestore(true)
  }, [])

  // Post-revert / post-restore reload. `resetQueries` restores this entry to
  // its pre-fetch state (entries → []) and refetches from `initialPageParam`
  // (page 1 only); `refetch()` alone would re-request every loaded page and
  // keep the stale list visible under `keepPreviousData`.
  const reloadAfterMutation = useCallback(() => {
    clearSelection()
    void queryClient.resetQueries({ queryKey })
    // A revert rewrites pages behind every store's back and no event names
    // which, so reload everything held, as a sync without page ids does; that also
    // drops every derived cache, attachments included.
    reloadChangedPageStores()
  }, [clearSelection, queryKey])

  const showAllPages = useCallback(() => {
    setPageScope(null)
    // The button goes away with the scope; the list is where the user was.
    listRef.current?.focus()
  }, [])

  // ── Render ───────────────────────────────────────────────────────

  return (
    <div className="history-view mx-auto w-full max-w-list space-y-4">
      {/* Op log compaction card, left out of a page's history because it
          removes old history from every page.
          Wrapped in FeatureErrorBoundary so a status-fetch / compaction crash
          here doesn't take out the rest of HistoryView (UX Tier 3). */}
      {scopedPage == null && (
        <FeatureErrorBoundary name="CompactionCard">
          <CompactionCard />
        </FeatureErrorBoundary>
      )}

      <ViewHeader>
        <div className="history-view-header mx-auto max-w-list space-y-2">
          <FeaturePageHeader title={t('sidebar.history')} className="md:mt-3" />
          {scopedPage != null && (
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-sm font-medium">
                {t('history.pageScope', { title: scopedPage.title })}
              </p>
              <Button variant="outline" size="sm" className="shrink-0" onClick={showAllPages}>
                {t('history.showAllPages')}
              </Button>
            </div>
          )}

          {/* Filter bar */}
          <HistoryFilterBar opTypeFilter={opTypeFilter} onFilterChange={setOpTypeFilter} />

          {/* Selection toolbar — only render when items are selected so that
              batch actions (revert, clear) disappear after completion. Keeps
              the "N selected" text out of the DOM when nothing is selected. */}
          {selectedIds.size > 0 && (
            <HistorySelectionToolbar
              selectedCount={selectedIds.size}
              listRef={listRef}
              reverting={false}
              onRevertClick={() => setConfirmRevert(true)}
              onClearSelection={clearSelection}
            />
          )}
        </div>
      </ViewHeader>

      {/* Loading skeletons */}
      {loading && entries.length === 0 && (
        <LoadingSkeleton count={3} height="h-16" className="history-view-loading" />
      )}

      {/* Error banner.
           sub-fix 7: keep the existing `history.loadFailed` heading
          (so screen-readers and existing tests still see it) and append a
          category-specific detail line so users get actionable context. */}
      {error && (
        <div
          className="history-error flex items-start justify-between gap-3 rounded-lg border border-alert-error-border bg-alert-error p-3"
          role="alert"
          data-error-category={errorCategory ?? 'unknown'}
        >
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-alert-error-foreground">{error}</p>
            <p className="text-xs text-muted-foreground" data-testid="history-error-detail">
              {errorCategory === 'server' ? t('history.errorServer') : t('history.errorUnknown')}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => reload()}>
            {t('history.retryButton')}
          </Button>
        </div>
      )}

      {/* Empty state. */}
      {!loading && !error && entries.length === 0 && (
        <EmptyState
          icon={Clock}
          message={scopedPage == null ? t('history.emptyCurrentSpace') : t('history.emptyPage')}
        />
      )}

      <HistoryListView
        entries={entries}
        deletedNames={deletedNames}
        selectedIds={selectedIds}
        focusedIndex={focusedIndex}
        expandedKeys={expandedKeys}
        diffCache={diffCache}
        loadingDiffs={loadingDiffs}
        listRef={listRef}
        hasMore={hasMore}
        loading={loading}
        onLoadMore={loadMore}
        onRowClick={handleRowClick}
        onToggleSelection={toggleSelectedIndex}
        onToggleDiff={(entry) => void handleToggleDiff(entry)}
        onRestoreToHere={handleRestoreToHere}
      />

      {/* touch-only ↑/↓ navigation buttons.
          Vim-mode (`j`/`k`) and arrow keys only fire on physical keyboards;
          on touch devices the user has no equivalent. These two buttons map
          to the same `setFocusedIndex` calls a keyboard nav step would make,
          and paint the cursor as one does (`showListCursor`).
          Hidden off touch (mouse / trackpad) — those users already
          have arrow keys. Hidden when there are no entries. */}
      {entries.length > 0 && (
        <div
          // `ml-auto w-fit`: the parent is a block, so it would stretch full width.
          className="hidden coarse:flex sticky bottom-2 z-10 ml-auto w-fit gap-2 rounded-md border bg-background/90 p-1 shadow-(--shadow-resting) backdrop-blur"
          role="toolbar"
          aria-label={t('history.touchNavLabel')}
          data-testid="history-touch-nav"
        >
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            ariaLabel={t('history.touchNavPrev')}
            tooltip={t('history.touchNavPrev')}
            disabled={focusedIndex <= 0}
            onClick={() => {
              setFocusedIndex((idx) => (idx > 0 ? idx - 1 : 0))
              showListCursor()
            }}
          >
            <ChevronUp />
          </IconButton>
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            ariaLabel={t('history.touchNavNext')}
            tooltip={t('history.touchNavNext')}
            disabled={focusedIndex >= entries.length - 1}
            onClick={() => {
              setFocusedIndex((idx) => (idx < entries.length - 1 ? idx + 1 : entries.length - 1))
              showListCursor()
            }}
          >
            <ChevronDown />
          </IconButton>
        </div>
      )}

      {/* Revert confirmation dialog */}
      <HistoryRevertDialog
        open={confirmRevert}
        onOpenChange={setConfirmRevert}
        selectedEntries={getSelectedEntries()}
        onSuccess={reloadAfterMutation}
      />

      {/* Restore-to-here confirmation dialog */}
      <HistoryRestoreDialog
        open={confirmRestore}
        onOpenChange={(open) => {
          setConfirmRestore(open)
          if (!open) setRestoreTarget(null)
        }}
        pageId={historyPageId}
        restoreTarget={restoreTarget}
        onSuccess={reloadAfterMutation}
      />
    </div>
  )
}
