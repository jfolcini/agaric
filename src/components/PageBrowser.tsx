/**
 * PageBrowser — lists all page blocks (p15-t22).
 *
 * WHERE block_type = 'page' AND deleted_at IS NULL.
 * Sorted by the server behind cursor pagination; rows keep that order.
 * Includes delete with confirmation dialog and toast error feedback.
 *
 * Top-level orchestrator: it composes a set of cohesive hooks — data +
 * delete (`usePageBrowserData`), compound/text filters
 * (`usePageBrowserFilters`), sort/grouping (`usePageBrowserSort` / `usePageBrowserGrouping`), and the
 * virtualized-list concerns (scroll-restoration, auto-load, keyboard) — then
 * renders `PageBrowserHeader` + `PageBrowserRowRenderer` inside a virtualized
 * List.
 */

import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual'
import { FileText, Plus, Search } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListErrorState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { ViewHeader } from '@/components/layout/ViewHeader'
import {
  newPageName,
  PageBrowserCreateRow,
  useTypedDayPage,
} from '@/components/PageBrowser/PageBrowserCreateRow'
import { PageBrowserHeader } from '@/components/PageBrowser/PageBrowserHeader'
import {
  pageBrowserRowId,
  PageBrowserRowRenderer,
} from '@/components/PageBrowser/PageBrowserRowRenderer'
import { PageFilters } from '@/components/PageBrowser/PageFilters'
import {
  useFilterAnnouncementSettle,
  usePageBrowserFilters,
} from '@/components/PageBrowser/usePageBrowserFilters'
import { usePageRowMenu } from '@/components/PageBrowser/usePageRowMenu'
import { PageBrowserBatchToolbar } from '@/components/pages/PageBrowserBatchToolbar'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { listCardVariants } from '@/components/ui/list-item'
import { ViewListScrollArea } from '@/components/ui/scroll-area'
import { isListCursorShown, useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { useListMultiSelect } from '@/hooks/useListMultiSelect'
import { usePageBrowserAutoLoad } from '@/hooks/usePageBrowserAutoLoad'
import { usePageBrowserData } from '@/hooks/usePageBrowserData'
import { usePageBrowserFolders } from '@/hooks/usePageBrowserFolders'
import { pageBrowserRowKey, usePageBrowserGrouping } from '@/hooks/usePageBrowserGrouping'
import { usePageBrowserKeyboard } from '@/hooks/usePageBrowserKeyboard'
import { usePageBrowserScrollRestoration } from '@/hooks/usePageBrowserScrollRestoration'
import { usePageBrowserSort } from '@/hooks/usePageBrowserSort'
import { rememberOpenedRow, useReturnToRow } from '@/hooks/useReturnToRow'
import { useSavedPagesViews } from '@/hooks/useSavedPagesViews'
import { useDeleteSavedView, useUpdateSavedView } from '@/hooks/useSavedViews'
import { useSelectAll } from '@/hooks/useSelectAll'
import { useStarredPages } from '@/hooks/useStarredPages'
import { leaveFieldOnDrag } from '@/hooks/useTyping'
import { useViewportObserver } from '@/hooks/useViewportObserver'
import type { BlockRow } from '@/lib/bindings'
import { isDateFormattedPage } from '@/lib/date-utils'
import { matchesWordsFolded } from '@/lib/fold-for-search'
import { openNewPageDialog } from '@/lib/overlay-events'
import { pathParts } from '@/lib/page-tree'
import { reportIpcError } from '@/lib/report-ipc-error'
import {
  dropOtherSpacesTagChips,
  type PagesViewTuple,
  type SavedPagesView,
} from '@/lib/saved-pages-views'
import { cn } from '@/lib/utils'
import {
  isExcludeJournalPagesFilter,
  usePageBrowserFiltersStore,
} from '@/stores/pageBrowserFilters'
import { useSpaceStore } from '@/stores/space'

const createUnder = (path: string): void => openNewPageDialog(`${path}/`)

/** The keys of the search box that move the list's cursor. */
const SEARCH_CURSOR_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'])

const HEADER_ROW_HEIGHT = 36
const PAGE_ROW_HEIGHT = 44

/** The row the search box names as active: none while it is empty and the cursor has not moved. */
const searchActiveRow = (typed: boolean, index: number, rowId: string | undefined) =>
  typed || index > 0 ? rowId : undefined

/**
 * Grid-role ARIA attrs for the list viewport. In the no-match state the only
 * child is a status `<section>` (not a valid grid child), so the grid role and
 * its grid-only attrs are dropped, leaving a plain region. Extracted as a pure
 * helper so the branch + nested `aria-activedescendant` spread don't add
 * decision points to `PageBrowser`'s cyclomatic complexity.
 */
function viewportGridAttrs(args: {
  showNoMatch: boolean
  hasStarred: boolean
  activeDescendantId: string | undefined
  t: (key: string) => string
}): Record<string, string | number> {
  const { showNoMatch, hasStarred, activeDescendantId, t } = args
  if (showNoMatch) return {}
  return {
    role: 'grid',
    'aria-label': hasStarred ? t('pageBrowser.pageListGrouped') : t('pageBrowser.pageList'),
    ...(activeDescendantId ? { 'aria-activedescendant': activeDescendantId } : {}),
  }
}

interface PageBrowserProps {
  /** Called when a page is selected. */
  onPageSelect?: (pageId: string, title?: string) => void
}

/**
 * What to paint once the page list has SETTLED with nothing in it, or failed.
 *
 * "settled with nothing in it" can mean an empty vault or a failed
 * `list_pages_with_metadata`: both give `loading === false`,
 * `pages === []`. Rendering "No pages yet" plus a "Create your first page" CTA
 * for the failure would tell a user with 5,000 pages that their vault is
 * empty, so the failure branch is checked FIRST and offers the retry
 * `docs/UX.md` requires of every error state.
 *
 * P0-B — the empty-space state is only correct when the view is genuinely
 * unfiltered. When a chip (or text) narrows the server result to zero,
 * `isFiltering` is true and we yield to the `noMatches` branch inside the
 * ScrollArea instead, so a user with a full graph isn't told it's empty and
 * offered an irrelevant create-first action.
 *
 * Extracted from `PageBrowser`'s body so the added branch does not push the
 * component past its cognitive-complexity budget.
 */
function PageBrowserSettledEmptyState({
  isError,
  isFiltering,
  journalPagesHidden,
  onRetry,
}: {
  isError: boolean
  isFiltering: boolean
  /** The default journal chip is on, so the space may hold journal pages (#5370). */
  journalPagesHidden: boolean
  onRetry: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (isError) {
    return (
      <ListErrorState
        error={t('pageBrowser.loadFailed')}
        onRetry={onRetry}
        testId="page-browser-error-state"
      />
    )
  }
  if (isFiltering) return null
  return (
    <EmptyState
      icon={FileText}
      picture="pages"
      message={
        journalPagesHidden ? t('pageBrowser.noPagesOutsideJournal') : t('pageBrowser.noPages')
      }
      action={
        <Button variant="ghost" size="sm" onClick={() => openNewPageDialog()}>
          <Plus />
          {t('pageBrowser.createFirst')}
        </Button>
      }
    />
  )
}

export function PageBrowser({ onPageSelect }: PageBrowserProps): React.ReactElement {
  const { t } = useTranslation()

  // Honour the current space. When the `SpaceStore`
  // has not yet hydrated (`isReady === false`) we render a
  // `LoadingSkeleton` instead of firing the page query so the first
  // render never leaks cross-space pages. Once ready, `currentSpaceId`
  // is threaded to `listPagesWithMetadata` so the backend filters
  // results.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaceIsReady = useSpaceStore((s) => s.isReady)

  const { sortOption, setSortOption } = usePageBrowserSort()

  // Compound/text filter state + the wire-shaped primitives the data
  // query depends on.
  const {
    filters,
    handleAddFilter,
    handleRemoveFilter,
    handleClearAllFilters,
    filterLabel,
    wireFilters,
    wireFiltersKey,
    filterText,
    setFilterText,
    aliasMatchId,
    filterAnnouncement,
    setFilterAnnouncement,
    filterAnnouncePrefixRef,
    filterAnnouncePendingRef,
  } = usePageBrowserFilters(currentSpaceId)

  // Data-fetch orchestration + delete flow. The grouping pipeline
  // reads only the `BlockRow` fields of each row.
  const {
    pages,
    loading,
    isError,
    hasMore,
    allLoaded,
    loadMore,
    reload,
    displayTotalCount,
    setDeleteTarget,
    deleteConfirmDialogProps,
  } = usePageBrowserData({
    currentSpaceId,
    spaceIsReady,
    sortOption,
    wireFilters,
    wireFiltersKey,
  })

  const { starredIds, isStarred, toggle: toggleStar } = useStarredPages()

  // Saved Pages views — a named snapshot of the
  // sort/filters tuple. `currentViewTuple` is memoized so
  // `useSavedPagesViews`'s active-view match only recomputes when the tuple
  // actually changes (`wireFilters` is itself reference-stable while its
  // contents are unchanged, see `usePageBrowserFilters`).
  const currentViewTuple = useMemo<PagesViewTuple>(
    () => ({ sort: sortOption, filters: wireFilters }),
    [sortOption, wireFilters],
  )
  const {
    views: savedViews,
    activeView: activeSavedView,
    changedView: changedSavedView,
    keepLoadedView,
    saveView,
  } = useSavedPagesViews(currentViewTuple)

  const handleApplySavedView = useCallback(
    (view: SavedPagesView) => {
      void dropOtherSpacesTagChips(view.filters, currentSpaceId).then((viewFilters) => {
        setSortOption(view.sort)
        usePageBrowserFiltersStore.getState().leaveFolder()
        handleClearAllFilters()
        for (const filter of viewFilters) handleAddFilter(filter)
        keepLoadedView(view.id)
      })
    },
    [currentSpaceId, setSortOption, handleClearAllFilters, handleAddFilter, keepLoadedView],
  )

  const handleSaveCurrentView = useCallback(
    async (name: string) => {
      try {
        if (await saveView(name, currentViewTuple)) return null
      } catch (err) {
        reportIpcError('PageBrowser', 'pageBrowser.savedViews.saveFailed', err, t, { name })
        return null
      }
      return t(
        isDateFormattedPage(name)
          ? 'pageBrowser.savedViews.nameIsDate'
          : 'pageBrowser.savedViews.nameTaken',
        { name },
      )
    },
    [saveView, currentViewTuple, t],
  )

  const updateSavedView = useUpdateSavedView()
  const handleDeleteSavedView = useDeleteSavedView()

  const [loadMoreAnnouncement, setLoadMoreAnnouncement] = useState('')
  // Stable id base for section header `aria-labelledby` wiring. Two
  // headers (`starred` and `other`) share the same prefix.
  const sectionLabelId = useId()
  const listId = useId()
  const listRef = useRef<HTMLDivElement>(null)

  // Track load-more announcements for screen readers
  const prevLengthRef = useRef(0)
  useEffect(() => {
    if (pages.length > prevLengthRef.current && prevLengthRef.current > 0) {
      setLoadMoreAnnouncement(
        t('pageBrowser.loadedMorePages', { count: pages.length - prevLengthRef.current }),
      )
    } else if (pages.length < prevLengthRef.current) {
      setLoadMoreAnnouncement('')
    }
    prevLengthRef.current = pages.length
  }, [pages.length, t])

  /**
   * Pages narrowed by the search input + alias resolver, still in the
   * server's sort order. Grouping is applied below — both `Starred` and
   * `Pages` sections consume the same filtered pool.
   */
  const textFilteredPages = useMemo(() => {
    const trimmed = filterText.trim()
    if (!trimmed) return pages
    // Unicode-aware case- / diacritic-insensitive match so
    // Turkish (`İstanbul` ↔ `istanbul`), German (`Straße` ↔
    // `strasse`), and accented (`café` ↔ `cafe`) titles fold together
    // the way users expect from interactive filters.
    return pages.filter(
      (p) => matchesWordsFolded(p.content ?? '', trimmed) || p.id === aliasMatchId,
    )
  }, [pages, filterText, aliasMatchId])

  // Whether ANY page in the unfiltered set is namespaced. Used only
  // to decide whether to take the single-page-vault shortcut. Pulled
  // out so the grouping memo below doesn't read `pages` directly
  // (keeps its dependency surface tight and lets oxlint's
  // react-hooks/exhaustive-deps trace stay clean).
  const hasAnyNamespacedPage = useMemo(
    () => pages.some((p) => pathParts(p.content ?? '').length > 1),
    [pages],
  )
  const isSinglePageVault = pages.length <= 1 && !hasAnyNamespacedPage

  // P0-B — a chip-only narrowing (empty text box, ≥1 active filter) that
  // returns zero rows must render the "no matches" state, not the
  // "No pages yet / Create your first page" empty-space state. Derive
  // `isFiltering` from the compound `filters` as well as the text input.
  // The count chip needs to tell the two narrowing axes
  // apart (free-text narrows the loaded set; chips narrow server-side), so
  // expose both booleans separately rather than the combined `isFiltering`.
  const hasTextQuery = filterText.trim().length > 0
  // The default journal chip alone does not count: the space reads as unfiltered, an empty
  // one still gets the create-first state, and namespace folders still collapse.
  const hasChipFilters = !filters.every(isExcludeJournalPagesFilter)
  const isFiltering = hasTextQuery || hasChipFilters

  const { folders, toggleFolder, folderCounts } = usePageBrowserFolders({
    spaceId: currentSpaceId,
    hasFolders: hasAnyNamespacedPage,
    expandAll: isFiltering,
  })

  // The grouping pipeline reads only the `id` / `content` fields the
  // query's `PageWithMetadataRow` shares with `BlockRow`. The metadata
  // extras (`lastModifiedAt`, `inboundLinkCount`, etc.) are preserved on the
  // row object and re-read at the leaf via a typed cast in
  // `PageBrowserRowRenderer`.
  // Cast to `BlockRow[]` at the grouping boundary so the
  // `usePageBrowserGrouping` signature stays `BlockRow`-typed.
  const textFilteredPagesAsBlockRows = textFilteredPages as unknown as BlockRow[]
  const {
    filteredPages,
    groupedRows,
    pageIndexToRowIndex,
    hasStarred,
    hasPages,
    matchedPageCount,
  } = usePageBrowserGrouping({
    filteredPages: textFilteredPagesAsBlockRows,
    starredIds,
    isSinglePageVault,
    folders,
  })

  // #81 / batch multi-select over the visible (flat) page set.
  // Keyed by page id and driven by the same `useListMultiSelect` primitive
  // TrashView / HistoryView use. Selection is additive: it does NOT touch
  // the single-row trash button / `usePageDelete` flow above. The items
  // are the rows shown (post sort/group/filter), so select-all and
  // shift-range operate over exactly what the user can see. A range goes by
  // row: a bookmarked page in a folder has one under each heading.
  const {
    selected: multiSelected,
    handleRowClick: handleMultiSelectRowClick,
    toggleSelection,
    selectAll: selectLoadedPages,
    clearSelection: clearMultiSelection,
  } = useListMultiSelect({
    items: groupedRows.filter((row) => row.kind === 'page'),
    getItemId: (row) => row.page.id,
    getRowKey: pageBrowserRowId,
  })
  const { selectAll: selectAllPages, selectingAll } = useSelectAll({
    basis: `${currentSpaceId ?? ''}|${filterText}|${sortOption}|${wireFiltersKey}`,
    hasMore,
    loading,
    isError,
    loadMore,
    selected: multiSelected,
    selectAll: selectLoadedPages,
  })

  const toggleMultiSelect = useCallback(
    (id: string, rowId: string, e?: React.MouseEvent) =>
      e ? handleMultiSelectRowClick(id, e, rowId) : toggleSelection(id, rowId),
    [handleMultiSelectRowClick, toggleSelection],
  )

  const {
    menuItems,
    folderMenuItems,
    dialogs: rowMenuDialogs,
  } = usePageRowMenu({
    onToggleStar: toggleStar,
    onCreateUnder: createUnder,
    onDeleteRequest: setDeleteTarget,
  })

  const virtualItemCount = groupedRows.length

  const openRow = (index: number) => {
    const row = groupedRows[pageIndexToRowIndex[index] ?? -1]
    if (row?.kind === 'page') {
      rememberOpenedRow('pages', pageBrowserRowKey(row))
      onPageSelect?.(row.page.id, row.page.content ?? undefined)
    } else if (row?.kind === 'folder' && !isFiltering) toggleFolder(row.folder.path)
  }

  const {
    focusedIndex,
    setFocusedIndex,
    handleKeyDown: navHandleKeyDown,
  } = useListKeyboardNavigation({
    itemCount: filteredPages.length,
    // A new space, filter or sort resets the cursor; loading more only clamps it.
    resetKey: `${currentSpaceId ?? ''}|${filterText}|${sortOption}|${wireFiltersKey}`,
    homeEnd: true,
    pageUpDown: true,
    listRef,
    onSelect: openRow,
  })

  // Append the settled result count to the pending filter
  // announcement once the refetch finishes.
  useFilterAnnouncementSettle({
    loading,
    matchedPageCount,
    filterAnnouncePrefixRef,
    filterAnnouncePendingRef,
    setFilterAnnouncement,
  })

  // Wrap `estimateSize` in `useCallback` so its identity is
  // stable across re-renders that don't change `groupedRows`.
  // TanStack Virtual treats option-identity changes as a re-measure
  // trigger.
  const estimateSize = useCallback(
    (index: number) => {
      const row = groupedRows[index]
      if (row?.kind === 'header') return HEADER_ROW_HEIGHT
      return PAGE_ROW_HEIGHT
    },
    [groupedRows],
  )

  const getItemKey = useCallback(
    (index: number) => {
      const row = groupedRows[index]
      return row == null ? index : pageBrowserRowKey(row)
    },
    [groupedRows],
  )

  // The row holding DOM focus stays mounted wherever a re-sort moves it: a
  // bookmark toggle moves its page into or out of Bookmarks, often out of the
  // window, and unmounting the row dropped focus to <body>. Held by key, since
  // the move changes its index.
  const focusedRowKeyRef = useRef<string | number | null>(null)
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      const key = focusedRowKeyRef.current
      if (key == null) return indexes
      const held = groupedRows.findIndex((row) => pageBrowserRowKey(row) === key)
      if (held < 0 || indexes.includes(held)) return indexes
      return [...indexes, held].toSorted((a, b) => a - b)
    },
    [groupedRows],
  )

  // oxlint-disable-next-line react/incompatible-library -- the Compiler skips this component, and `virtualRow` and the once-bound `measureElement` reach only `PageBrowserRowRenderer`, which is not `memo`, so nothing can hold a stale window
  const virtualizer = useVirtualizer({
    count: virtualItemCount,
    getScrollElement: () => listRef.current,
    estimateSize,
    getItemKey,
    rangeExtractor,
    overscan: 5,
  })

  // Mobile/no-hover prefetch fallback. The virtualizer's own
  // overscan (5) already limits mounted rows to near-viewport, but touch
  // devices never fire hover, so this IntersectionObserver (200px
  // rootMargin, same instance/pattern `BlockTree` uses) lets each
  // `PageRow` prefetch its own page as it scrolls within reach, rather
  // than only warming on the (desktop-only) hover/focus intent.
  const viewport = useViewportObserver()

  // PageBrowser pagination UX (2026-05-14) — sessionStorage-backed
  // scroll restoration.
  usePageBrowserScrollRestoration({
    listRef,
    currentSpaceId,
    pagesLength: pages.length,
    virtualizer,
    filterText,
    sortOption,
    wireFiltersKey,
  })

  // Auto-load near the bottom.
  const virtualItems = virtualizer.getVirtualItems()
  const lastVisibleIndex = virtualItems.at(-1)?.index
  usePageBrowserAutoLoad({
    hasMore,
    isError,
    loading,
    loadMore,
    lastVisibleIndex,
    virtualItemCount,
  })

  // Document-level keyboard handling (list nav + batch selection).
  usePageBrowserKeyboard({
    navHandleKeyDown,
    listRef,
    toggleCursorPage: () => {
      const row = groupedRows[pageIndexToRowIndex[focusedIndex] ?? -1]
      if (row?.kind !== 'page') return false
      toggleSelection(row.page.id, pageBrowserRowId(row))
      return true
    },
    selectAllPages,
    clearMultiSelection,
    multiSelectedSize: multiSelected.size,
  })

  // Scroll focused item into view. `focusedIndex` indexes into the
  // page-only `filteredPages` array; sentinel headers shift the row
  // index in the virtualizer, so map through `pageIndexToRowIndex`.
  //
  // This must fire ONLY when the user moves focus (arrow keys), never when
  // `pageIndexToRowIndex`'s identity changes as more pages stream in — else
  // every load-more re-runs `scrollToIndex(focusedIndex)` and yanks the
  // viewport back to the focused row (index 0 by default), defeating infinite
  // scroll. The mapping is read from a ref so data growth doesn't re-trigger.
  // Mounting is not a move either: a list still cached renders whole on the
  // first frame, and scrolling to row 0 then undoes the scroll restoration.
  const pageIndexToRowIndexRef = useRef(pageIndexToRowIndex)
  pageIndexToRowIndexRef.current = pageIndexToRowIndex
  const scrolledIndexRef = useRef(focusedIndex)
  useEffect(() => {
    if (focusedIndex === scrolledIndexRef.current) return
    scrolledIndexRef.current = focusedIndex
    if (focusedIndex < 0) return
    const rowIndex = pageIndexToRowIndexRef.current[focusedIndex] ?? focusedIndex
    virtualizer.scrollToIndex(rowIndex, { align: 'auto' })
  }, [focusedIndex, virtualizer])

  const cursorRowKeys = useMemo(
    () =>
      pageIndexToRowIndex.map((rowIndex) => {
        const row = groupedRows[rowIndex]
        return row ? pageBrowserRowKey(row) : ''
      }),
    [pageIndexToRowIndex, groupedRows],
  )
  useReturnToRow('pages', cursorRowKeys, (index) => {
    setFocusedIndex(index)
    listRef.current?.focus({ preventScroll: true })
    return true
  })

  // Wire `aria-activedescendant` so screen readers can track
  // arrow-key focus moves.
  //
  // (a11y) — `aria-activedescendant` MUST reference an
  // element that is actually in the DOM. The list is virtualized, so a
  // focused row whose virtual index falls outside the current render
  // window has no rendered element, and pointing the attribute at its id
  // would dangle (ARIA violation; screen readers announce nothing or
  // error). Guard by confirming the focused row's virtual index is within
  // the rendered window (`virtualItems`) before emitting the id;
  // otherwise skip it. The `scrollToIndex` effect above keeps the focused
  // row in view on arrow-key moves, so under normal navigation the id is
  // present — this guard only suppresses the brief window before the
  // virtualizer re-renders around a programmatic jump.
  const renderedRowIndices = useMemo(
    () => new Set(virtualItems.map((vi) => vi.index)),
    [virtualItems],
  )
  const activeDescendantId = useMemo<string | undefined>(() => {
    if (focusedIndex < 0) return undefined
    const rowIdx = pageIndexToRowIndex[focusedIndex]
    if (rowIdx == null) return undefined
    // Skip when the focused row isn't in the current virtual window —
    // its element isn't rendered, so the id would dangle.
    if (!renderedRowIndices.has(rowIdx)) return undefined
    const row = groupedRows[rowIdx]
    return row && pageBrowserRowId(row)
  }, [focusedIndex, pageIndexToRowIndex, groupedRows, renderedRowIndices])

  // The list viewport shows the "No matching pages" status (instead of
  // the virtualized rows) once every page is loaded and the active filter
  // matches none. Drives both the body branch and the grid-role suppression.
  const showNoMatch = isFiltering && allLoaded && filteredPages.length === 0

  const createName = newPageName(filterText, pages, aliasMatchId)
  const dayPage = useTypedDayPage(filterText, currentSpaceId)
  const openDayPage = (pageId: string, title: string) => onPageSelect?.(pageId, title)
  // After what was found, as in the tag picker and the palette.
  const createRow = (
    <PageBrowserCreateRow name={createName} dayPage={dayPage} onOpen={openDayPage} />
  )
  const [createFirst, createLast] =
    filteredPages.length === 0 ? [createRow, null] : [null, createRow]

  // The search box's keys: they move the list's cursor and open its row while
  // the focus stays in the box. Home, End and Space are the text's own.
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    if (SEARCH_CURSOR_KEYS.has(e.key)) {
      if (navHandleKeyDown(e)) e.preventDefault()
      return
    }
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (showNoMatch) {
      if (dayPage !== null) openDayPage(dayPage.id, dayPage.content ?? '')
      else if (createName !== null) openNewPageDialog(createName)
      return
    }
    if (!hasTextQuery && !isListCursorShown()) return
    // A folder row found by a page in it opens the first of those pages.
    const target = isFiltering
      ? filteredPages.findIndex((page, index) => index >= focusedIndex && page !== null)
      : focusedIndex
    openRow(target)
  }

  // Keep the free-text count chip basis-consistent. The text box
  // narrows only the LOADED set client-side, so its numerator
  // (`matchedPageCount`) is loaded-basis. Pairing it with the server
  // filtered total (`displayTotalCount`) would skew "X of Y matching"
  // (a loaded numerator over a server denominator). When a text query is
  // active, drive the denominator from the loaded distinct page count so
  // both ends share the loaded basis — "23 of 50 matching" reads as "23
  // of the 50 loaded pages match". With no text query the chip keeps the
  // server total (forms (a) unfiltered and (c) chips-only in the header).
  // Guard on the server total still being a number so the chip stays
  // hidden when the backend never reported a total (unchanged behaviour).
  const headerTotalCount =
    hasTextQuery && typeof displayTotalCount === 'number' ? pages.length : displayTotalCount

  const filterProps = {
    hasPages: pages.length > 0,
    loading,
    filters,
    onAddFilter: handleAddFilter,
    onRemoveFilter: handleRemoveFilter,
    onClearAll: handleClearAllFilters,
    filterLabel,
  }

  // Rendered only when ≥1 page is selected (mirrors Trash/History). After a
  // successful bulk op it clears the selection and `reload()`s so the existing
  // query refetch path updates the view.
  const batchToolbar = multiSelected.size > 0 && (
    <PageBrowserBatchToolbar
      selectedIds={Array.from(multiSelected)}
      currentSpaceId={currentSpaceId}
      onSelectAll={selectAllPages}
      selectingAll={selectingAll}
      onClearSelection={clearMultiSelection}
      listRef={listRef}
      onMutated={reload}
    />
  )

  return (
    <div className="page-browser mx-auto flex w-full max-w-list flex-1 flex-col space-y-4">
      <ViewHeader>
        <div className="mx-auto max-w-list">
          <PageBrowserHeader
            showSortAndViews={pages.length > 0}
            filterText={filterText}
            onFilterTextChange={setFilterText}
            onSearchKeyDown={handleSearchKeyDown}
            searchListId={listId}
            activeRowId={searchActiveRow(hasTextQuery, focusedIndex, activeDescendantId)}
            filters={<PageFilters place="header" {...filterProps} />}
            sortOption={sortOption}
            onSortChange={setSortOption}
            // Basis-consistent denominator: server total normally,
            // loaded distinct count when a text query is active (the text
            // box only narrows loaded pages, so a server total there skews).
            totalCount={headerTotalCount}
            // The count-chip numerator is the DISTINCT matched-page
            // count, not the grouped-row count (`filteredPages` under-counts
            // namespaced subtrees and double-counts starred+namespaced pages).
            filteredCount={matchedPageCount}
            hasTextQuery={hasTextQuery}
            hasChipFilters={hasChipFilters}
            savedViews={savedViews}
            activeSavedView={activeSavedView}
            changedSavedView={changedSavedView}
            onSaveViewChanges={(view) =>
              updateSavedView(view, { kind: 'pages', ...currentViewTuple })
            }
            onApplySavedView={handleApplySavedView}
            onDeleteSavedView={handleDeleteSavedView}
            onSaveCurrentView={handleSaveCurrentView}
          />
        </div>
      </ViewHeader>

      <PageFilters place="body" {...filterProps} />

      {createFirst}

      {batchToolbar}

      {(!spaceIsReady || (loading && pages.length === 0)) && (
        <LoadingSkeleton
          count={3}
          variant="list-row"
          className="page-browser-loading"
          data-testid="page-browser-loading"
        />
      )}

      {/* A failure shows its card above any rows still cached: it is the one report (#7040). */}
      {spaceIsReady && !loading && (isError || pages.length === 0) && (
        <PageBrowserSettledEmptyState
          isError={isError}
          isFiltering={isFiltering}
          journalPagesHidden={filters.length > 0}
          onRetry={reload}
        />
      )}

      <ViewListScrollArea
        hasRows={pages.length > 0}
        after={createLast}
        viewportRef={listRef}
        className={cn('page-browser-list', !showNoMatch && pages.length > 0 && listCardVariants())}
        viewportProps={{
          onTouchMove: leaveFieldOnDrag,
          // ARIA grid pattern for the page list. The
          // viewport mixes page rows, section headers and
          // folder rows under one container; `role="grid"`
          // permits this heterogeneous mix where `role="listbox"`
          // would have required every child to be `role="option"`.
          //
          // P0-B / a11y — in the no-match state the only child is the
          // `EmptyState` status `<section>`, which is not a valid grid
          // child (`aria-required-children`). Drop the grid role (and its
          // grid-only ARIA attrs) in that state so the container is a
          // plain region holding the "No matching pages" message.
          // Bind `aria-activedescendant` to the focused row's stable id so
          // screen readers track arrow-key focus moves without the inner
          // buttons receiving DOM focus. The grid role/attrs are dropped in the
          // no-match state (see `viewportGridAttrs`).
          ...viewportGridAttrs({ showNoMatch, hasStarred, activeDescendantId, t }),
          id: listId,
          tabIndex: 0,
          // The Menu key, pressed with the focus on the list: the menu is the cursor's row's.
          onContextMenu: (e) => {
            const row = document.getElementById(activeDescendantId ?? '')
            const byKey = !document.documentElement.hasAttribute('data-pointer')
            if (e.target !== e.currentTarget || !byKey || !isListCursorShown() || !row) return
            e.preventDefault()
            const { left, bottom } = row.getBoundingClientRect()
            row.dispatchEvent(
              new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: left + 16,
                clientY: bottom,
              }),
            )
          },
          onFocus: (e) => {
            const row = (e.target as HTMLElement).closest('[data-index]')
            focusedRowKeyRef.current =
              row == null ? null : getItemKey(Number(row.getAttribute('data-index')))
          },
          // Section presence flags exposed for tests / styling hooks.
          // The unified model means either or both can be
          // present independently; consumers that want section-aware
          // chrome key off these data attributes.
          'data-has-starred': hasStarred ? 'true' : 'false',
          'data-has-pages': hasPages ? 'true' : 'false',
        }}
      >
        {showNoMatch ? (
          <EmptyState icon={Search} message={t('pageBrowser.noMatches')} />
        ) : (
          <>
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualItems.map((virtualRow) => {
                const row = groupedRows[virtualRow.index]
                if (!row) return null
                return (
                  <PageBrowserRowRenderer
                    key={virtualRow.key}
                    virtualRow={virtualRow}
                    row={row}
                    measureElement={virtualizer.measureElement}
                    focusedIndex={focusedIndex}
                    sectionLabelId={sectionLabelId}
                    filterText={filterText}
                    isFiltering={isFiltering}
                    sortedByCreation={sortOption === 'created'}
                    aliasMatchId={aliasMatchId}
                    folderCounts={folderCounts}
                    onToggleFolder={toggleFolder}
                    isStarred={isStarred}
                    toggleStar={toggleStar}
                    onPageSelect={onPageSelect}
                    onCreateUnder={createUnder}
                    menuItems={menuItems}
                    folderMenuItems={folderMenuItems}
                    selectedIds={multiSelected}
                    onToggleMultiSelect={toggleMultiSelect}
                    viewport={viewport}
                  />
                )
              })}
            </div>
            {/* Inside the ScrollArea so the button sits at the bottom of
                the scrollable list (sibling of the virtual rows, not
                positioned past the inner viewport's lower edge).

                 (a11y) — the button is a direct child of the
                `role="grid"` viewport, which `aria-required-children`
                forbids (a grid's children must be rows). Wrap it in a
                `role="row"` > `role="gridcell"` footer so it's a valid
                grid descendant. Rendered only when `hasMore` so the grid
                never carries an empty trailing row once everything is
                loaded (`LoadMoreButton` itself also returns null then). */}
            {hasMore && (
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row focus is delegated to the inner load-more button; CSS-grid row would break as a <tr> without a <table>
              <div role="row" className="page-browser-load-more-row">
                {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to the inner load-more button; CSS-grid cell would break as a <td> without a <table> */}
                <div role="gridcell">
                  <LoadMoreButton
                    hasMore={hasMore}
                    loading={loading}
                    onLoadMore={loadMore}
                    className="page-browser-load-more mt-2"
                    label={t('pageBrowser.loadMore')}
                    loadedCount={pages.length}
                    totalCount={displayTotalCount}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </ViewListScrollArea>

      <output className="sr-only" aria-live="polite">
        {loadMoreAnnouncement}
      </output>

      {/* Polite announcement of compound-filter add/remove plus the
          settled result count, so screen-reader users hear the central
          chip interaction (which silently refetches the list). */}
      <output className="sr-only" aria-live="polite" data-testid="filter-announcement">
        {filterAnnouncement}
      </output>

      <ConfirmDialog {...deleteConfirmDialogProps} />
      {rowMenuDialogs}
    </div>
  )
}
