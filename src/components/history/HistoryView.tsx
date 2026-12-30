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
import { Clock } from 'lucide-react'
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
import type { EditGroup } from '@/components/HistoryListItem/HistoryItemCore'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { CompactionCard } from '@/components/templates/CompactionCard'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { useHistoryDiffToggle } from '@/hooks/useHistoryDiffToggle'
import { useHistoryKeyboardNav } from '@/hooks/useHistoryKeyboardNav'
import { entryKey, isRevertible, useHistorySelection } from '@/hooks/useHistorySelection'
import { useRegisterPrimaryFocus } from '@/hooks/usePrimaryFocus'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { isCancellation, unwrap } from '@/lib/app-error'
import type { HistoryEntry, PageResponse, ResolvedBlock } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { ALL_PAGES_HISTORY_ID, changedBlockId, groupEdits } from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { type HistoryPageScope, useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'

/** The blocks the changes were made on and their pages, by id: `null` once one is gone for good. */
type HistoryBlocks = Map<string, ResolvedBlock | null>

type HistoryPage = PageResponse<HistoryEntry> & { blocks: HistoryBlocks }

/**
 * An op carries only the block's id. Asked afresh, not through the resolve store,
 * which still names a block purged since.
 */
async function loadBlocks(entries: HistoryEntry[], spaceId: string): Promise<HistoryBlocks> {
  const blocks: HistoryBlocks = new Map()
  const read = async (ids: (string | null)[]): Promise<void> => {
    const missing = [...new Set(ids)].filter((id) => id !== null && !blocks.has(id)) as string[]
    if (missing.length === 0) return
    const found = unwrap(await commands.batchResolve(missing, requireActiveScope(spaceId)))
    for (const id of missing) blocks.set(id, null)
    for (const block of found) blocks.set(block.id, block)
  }
  try {
    await read(entries.map(changedBlockId))
    await read([...blocks.values()].map((block) => block?.page_id ?? null))
  } catch (err) {
    logger.warn('HistoryView', 'Failed to name what was changed', { count: entries.length }, err)
  }
  return blocks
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
  // AbortSignal, so none is forwarded.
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
            blocks: new Map(),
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
          return { ...result, blocks: await loadBlocks(result.items, currentSpaceId) }
        } catch (err) {
          if (!isCancellation(err)) {
            logger.error(
              'HistoryView',
              'Failed to load history page',
              {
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
      // previously-viewed filter/scope, whose cached pages can be older than a change
      // made elsewhere. `staleTime: 0` makes re-observing a cached basis refetch in the
      // background (window/reconnect refetch stay off).
      staleTime: 0,
      // Keep the prior entries visible while an op-type/scope change refetches,
      // instead of blanking the list to a skeleton.
      placeholderData: keepPreviousData,
    },
    queryClient,
  )

  const loaded = useMemo<HistoryEntry[]>(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  const blocks = useMemo<HistoryBlocks>(
    () => new Map(data?.pages.flatMap((p) => [...p.blocks])),
    [data],
  )

  // ── Edit groups ──────────────────────────────────────────────────
  // A closed group is one row, its newest edit; an open one lists them all. By the key of the
  // oldest edit at the press: newer edits, and older ones from a Load more, join it.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  const { entries, groups } = useMemo(() => {
    const rows: HistoryEntry[] = []
    const byRow = new Map<string, EditGroup>()
    for (const parts of groupEdits(loaded)) {
      const [newest, oldest] = [parts[0], parts.at(-1)]
      if (!newest || !oldest) continue
      const open = parts.some((part) => openGroups.has(entryKey(part)))
      rows.push(...(open ? parts : [newest]))
      if (parts.length > 1) byRow.set(entryKey(newest), { parts, open })
    }
    return { entries: rows, groups: byRow }
  }, [loaded, openGroups])
  // `loading` is true during ANY in-flight fetch (initial AND load-more),
  // driving both the skeleton and the LoadMoreButton busy state (`isLoading`
  // would be false during load-more).
  const loading = isFetching
  const hasMore = hasNextPage
  // A cancelled load is expected and shows no banner.
  const error = isError && !isCancellation(queryError) ? t('history.loadFailed') : null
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
  // A ticked row that stands for several edits takes them all.
  const selectedEntries = getSelectedEntries().flatMap((entry) => {
    const group = groups.get(entryKey(entry))
    return group && !group.open ? group.parts : [entry]
  })
  // The log is as long as the vault is old, so *Select all* takes what is loaded, and the bar says so.
  const allSelected = entries.every((e) => !isRevertible(e) || selectedIds.has(entryKey(e)))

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

  // The newest change on screen as a revert went in; those it writes come above it.
  const newestBefore = useRef<string | null>(null)

  // Reset the selection when the filter or the active space changes
  // (entries are replaced by the paginated query), so a stale selection from
  // the previous scope doesn't leak into the new one. `resetKey` resets focus.
  useEffect(() => {
    clearSelection()
    newestBefore.current = null
  }, [historyPageId, opTypeFilter, currentSpaceId, clearSelection])

  // Glue selection+focus row click together for HistoryListView.
  const handleRowClick = useCallback(
    (index: number, e: React.MouseEvent) => {
      selectionHandleRowClick(index, e)
      setFocusedIndex(index)
    },
    [selectionHandleRowClick, setFocusedIndex],
  )

  const handleToggleGroup = useCallback(
    (entry: HistoryEntry) => {
      const key = entryKey(entry)
      const keys = groups.get(key)?.parts.map(entryKey)
      const oldest = keys?.at(-1)
      if (!keys || oldest === undefined) return
      const index = entries.indexOf(entry)
      // The tick stood for other edits than it would now.
      if (selectedIds.has(key)) toggleSelectedIndex(index)
      newestBefore.current = null
      setFocusedIndex(index)
      setOpenGroups((open) => {
        const others = new Set([...open].filter((other) => !keys.includes(other)))
        return others.size < open.size ? others : others.add(oldest)
      })
    },
    [entries, groups, selectedIds, toggleSelectedIndex, setFocusedIndex],
  )

  const handleRestoreToHere = useCallback((entry: HistoryEntry) => {
    setRestoreTarget(entry)
    setConfirmRestore(true)
  }, [])

  // A ref: *Undo* on a message calls the reload of the revert it was shown for.
  const newest = useRef<string | null>(null)
  useEffect(() => {
    newest.current = loaded[0] ? entryKey(loaded[0]) : null
  }, [loaded])
  const handleRowsAdded = useCallback(
    (added: number) => setFocusedIndex((index) => (index < 0 ? index : index + added)),
    [setFocusedIndex],
  )

  // Post-revert / post-restore reload: every loaded page, so the list keeps its place.
  const reloadAfterMutation = useCallback(() => {
    clearSelection()
    newestBefore.current = newest.current
    void queryClient.invalidateQueries({ queryKey: ['pageHistory'] })
    // A revert rewrites pages behind every store's back and no event names
    // which, so reload everything held, as a sync without page ids does; that also
    // drops every derived cache, attachments included.
    reloadChangedPageStores()
  }, [clearSelection])

  const showAllPages = useCallback(() => {
    setPageScope(null)
    // The button goes away with the scope; the list is where the user was.
    listRef.current?.focus()
  }, [])

  let emptyMessage = t(scopedPage == null ? 'history.emptyCurrentSpace' : 'history.emptyPage')
  if (opTypeFilter !== null) emptyMessage = t('history.emptyFiltered')

  // ── Render ───────────────────────────────────────────────────────

  return (
    <div className="history-view mx-auto flex w-full max-w-list flex-1 flex-col space-y-4">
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
          <FeaturePageHeader title={t('sidebar.history')} className="mb-4 md:mt-3" />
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
        </div>
      </ViewHeader>

      {selectedIds.size > 0 && (
        <HistorySelectionToolbar
          selectedCount={selectedEntries.length}
          listRef={listRef}
          reverting={false}
          onRevertClick={() => setConfirmRevert(true)}
          onClearSelection={clearSelection}
          olderNotLoaded={hasMore && allSelected}
        />
      )}

      {/* Loading skeletons */}
      {loading && entries.length === 0 && (
        <LoadingSkeleton count={3} height="h-16" className="history-view-loading" />
      )}

      {error && (
        <Alert
          tone="error"
          className="history-error"
          action={
            <Button variant="alert" size="sm" onClick={() => reload()}>
              {t('history.retryButton')}
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {/* Empty state. */}
      {!loading && !error && entries.length === 0 && (
        <EmptyState
          icon={Clock}
          message={emptyMessage}
          action={
            opTypeFilter !== null && (
              <Button variant="outline" size="sm" onClick={() => setOpTypeFilter(null)}>
                {t('history.clearFilter')}
              </Button>
            )
          }
        />
      )}

      <HistoryListView
        entries={entries}
        blocks={blocks}
        showPages={scopedPage == null}
        groups={groups}
        onToggleGroup={handleToggleGroup}
        selectedIds={selectedIds}
        focusedIndex={focusedIndex}
        expandedKeys={expandedKeys}
        diffCache={diffCache}
        loadingDiffs={loadingDiffs}
        listRef={listRef}
        newestBefore={newestBefore}
        onRowsAdded={handleRowsAdded}
        hasMore={hasMore}
        loading={loading}
        onLoadMore={loadMore}
        onRowClick={handleRowClick}
        onToggleSelection={toggleSelectedIndex}
        onToggleDiff={(entry) => void handleToggleDiff(entry)}
        onRestoreToHere={handleRestoreToHere}
      />

      {/* Revert confirmation dialog */}
      <HistoryRevertDialog
        open={confirmRevert}
        onOpenChange={setConfirmRevert}
        selectedEntries={selectedEntries}
        onSuccess={reloadAfterMutation}
      />

      {/* Restore-to-here confirmation dialog */}
      <HistoryRestoreDialog
        open={confirmRestore}
        onOpenChange={(open) => {
          setConfirmRestore(open)
          if (!open) setRestoreTarget(null)
        }}
        page={scopedPage}
        restoreTarget={restoreTarget}
        onSuccess={reloadAfterMutation}
      />
    </div>
  )
}
