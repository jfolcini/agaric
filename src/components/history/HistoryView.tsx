/**
 * HistoryView --- global operation log with multi-select for batch revert.
 *
 * Top-level orchestrator: owns data loading, filter state, dialog open
 * states, and composes `HistoryFilterBar` + `HistorySelectionToolbar`
 * + `HistoryListView` + the revert / restore dialogs. Selection,
 * keyboard navigation, list rendering, and the dialog IPCs each live
 * in their own hook / sibling component.
 */

import { type InfiniteData, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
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
import { PAGE_HISTORY_QUERY_ROOT } from '@/hooks/derived-caches'
import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useHistoryDiffToggle } from '@/hooks/useHistoryDiffToggle'
import { useHistoryKeyboardNav } from '@/hooks/useHistoryKeyboardNav'
import { entryKey, isRevertible, useHistorySelection } from '@/hooks/useHistorySelection'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useRegisterPrimaryFocus } from '@/hooks/usePrimaryFocus'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { isCancellation, unwrap } from '@/lib/app-error'
import type { HistoryEntry, PageResponse, ResolvedBlock } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import {
  ALL_PAGES_HISTORY_ID,
  changedBlockId,
  groupEdits,
  readFirstPage,
} from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { type HistoryPageScope, useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'

/** The blocks the changes were made on and their pages, by id: `null` once one is gone for good. */
type HistoryBlocks = Map<string, ResolvedBlock | null>

type HistoryPage = PageResponse<HistoryEntry> & {
  blocks: HistoryBlocks
  /** The filter and scope it was read for, which the last ones' rows outlive while the next are read. */
  list: string
}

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

/** The rows of the list, and the edits of those that stand for several, by the key of the newest. */
function rowsOf(
  loaded: HistoryEntry[],
  openGroups: ReadonlySet<string>,
  seams: ReadonlySet<string>,
): { entries: HistoryEntry[]; groups: Map<string, EditGroup> } {
  const entries: HistoryEntry[] = []
  const groups = new Map<string, EditGroup>()
  for (const parts of groupEdits(loaded, (entry) => seams.has(entryKey(entry)))) {
    const [newest, oldest] = [parts[0], parts.at(-1)]
    if (!newest || !oldest) continue
    const open = parts.some((part) => openGroups.has(entryKey(part)))
    entries.push(...(open ? parts : [newest]))
    if (parts.length > 1) groups.set(entryKey(newest), { parts, open })
  }
  return { entries, groups }
}

interface ListTop {
  list: string | undefined
  newest: string | null
  /** The edits that start a row whatever comes in above them. */
  seams: ReadonlySet<string>
}

/** Whether the keyboard is on the row of `key`, or on a control in it. */
const isFocused = (key: string): boolean =>
  document.activeElement?.closest<HTMLElement>('[data-history-item]')?.dataset['entryKey'] === key

/**
 * While a row is ticked, focused or its diff is open, the next edit of its block starts a row of its
 * own: it would take the row over, and the tick, the focus and the diff with it. `top` itself when
 * nothing came in.
 */
function nextTop(
  top: ListTop,
  list: string | undefined,
  loaded: HistoryEntry[],
  isHeld: (key: string) => boolean,
): ListTop {
  const newest = loaded[0] ? entryKey(loaded[0]) : null
  if (top.list !== list) return { list, newest, seams: new Set() }
  if (top.newest === newest) return top
  const at = loaded.findIndex((entry) => entryKey(entry) === top.newest)
  const was = loaded[at]
  if (!was) return { list, newest, seams: top.seams }
  // The rows it could change are those of one block's edits in a row.
  const before = loaded.slice(at)
  const other = before.findIndex((entry) => changedBlockId(entry) !== changedBlockId(was))
  const held = before
    .slice(0, other < 0 ? undefined : other)
    .map(entryKey)
    .some((key) => isHeld(key) || isFocused(key))
  return { list, newest, seams: held ? new Set([...top.seams, entryKey(was)]) : top.seams }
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
    () => [PAGE_HISTORY_QUERY_ROOT, historyPageId, opTypeFilter, currentSpaceId],
    [historyPageId, opTypeFilter, currentSpaceId],
  )
  const {
    data: read,
    isPending,
    isPlaceholderData,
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
        const list = JSON.stringify(queryKey)
        // No active space: nothing to list, never dispatch.
        if (currentSpaceId == null) {
          return {
            items: [],
            next_cursor: null,
            has_more: false,
            total_count: null,
            blocks: new Map(),
            list,
          }
        }
        const readPage = async (cursor: string | null) =>
          unwrap(
            await commands.listPageHistory(
              historyPageId,
              opTypeFilter ?? null,
              requireActiveScope(currentSpaceId),
              cursor,
              PAGINATION_LIMIT,
            ),
          )
        const before = queryClient.getQueryData<InfiniteData<HistoryPage>>(queryKey)
        const result = await (pageParam === undefined
          ? readFirstPage(readPage, before?.pages[0])
          : readPage(pageParam))
        return { ...result, blocks: await loadBlocks(result.items, currentSpaceId), list }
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

  const data = useRowsInPlace(read, JSON.stringify(queryKey))
  const { loaded, blocks, list } = useMemo(() => {
    const pages = data?.pages ?? []
    return {
      loaded: pages.flatMap((page) => page.items),
      blocks: new Map(pages.flatMap((page) => [...page.blocks])) as HistoryBlocks,
      list: pages[0]?.list,
    }
  }, [data])

  // ── Edit groups ──────────────────────────────────────────────────
  // A closed group is one row, its newest edit; an open one lists them all. By the keys of its
  // edits at the press: newer edits, and older ones from a Load more, join it, and a revert's own
  // edit can part it in two.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  const [top, setTop] = useState<ListTop>({ list, newest: null, seams: new Set() })
  const { entries, groups } = useMemo(
    () => rowsOf(loaded, openGroups, top.seams),
    [loaded, openGroups, top.seams],
  )
  // The first read and a Load more: rows read again for a change stay as they are.
  const loading = isPending || isPlaceholderData || isFetchingNextPage
  const hasMore = hasNextPage
  // A cancelled load is expected and shows no banner.
  const error = isError && !isCancellation(queryError) ? t('history.loadFailed') : null
  const loadMore = useLoadMore({ data: read, fetchNextPage }, queryKey)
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
  const isHeld = (key: string) => selectedIds.has(key) || expandedKeys.has(key)
  const topNow = nextTop(top, list, loaded, isHeld)
  if (topNow !== top) setTop(topNow)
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

  const handleToggleGroup = useCallback(
    (entry: HistoryEntry) => {
      const key = entryKey(entry)
      const keys = groups.get(key)?.parts.map(entryKey)
      if (!keys) return
      const index = entries.indexOf(entry)
      // The tick stood for other edits than it would now.
      if (selectedIds.has(key)) toggleSelectedIndex(index)
      setFocusedIndex(index)
      setOpenGroups((open) => {
        const others = new Set([...open].filter((other) => !keys.includes(other)))
        return others.size < open.size ? others : new Set([...open, ...keys])
      })
    },
    [entries, groups, selectedIds, toggleSelectedIndex, setFocusedIndex],
  )

  const handleRestoreToHere = useCallback((entry: HistoryEntry) => {
    setRestoreTarget(entry)
    setConfirmRestore(true)
  }, [])

  // Post-revert / post-restore reload: every loaded page, so the list keeps its place.
  const reloadAfterMutation = useCallback(() => {
    clearSelection()
    // A revert rewrites pages behind every store's back and no event names
    // which, so reload everything held, as a sync without page ids does; that also
    // drops every derived cache, attachments and this list included.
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
        list={list}
        rowHeld={selectedIds.size > 0 || loaded.some((entry) => expandedKeys.has(entryKey(entry)))}
        onCursorRowMoved={setFocusedIndex}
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
