/**
 * useSearchResults — the SearchPanel results pipeline.
 *
 * Extracted from the SearchPanel
 * god-component. Owns the AST→IPC projection, the paginated `searchBlocks`
 * query, the inline regex-error derive, breadcrumb (page-title)
 * resolution, page grouping + collapse state, the roving keyboard-nav
 * model, and result/recent-page navigation. Behaviour-preserving lift:
 * every memo/effect dependency array and the comments that justify them
 * are unchanged from the inline version.
 */
import { type InfiniteData, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import type React from 'react'
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'

import {
  groupResultsByPage,
  type SearchResultGroup,
  showsRows,
} from '@/components/search/SearchResultGroups'
import type { SearchToggleState } from '@/components/search/SearchToggleRow'
import { parseSnippet } from '@/components/search/SnippetHighlight'
import { astFilterParams, treeFilterParams } from '@/components/SearchPanel/searchFilterParams'
import { usePageRefs } from '@/components/SearchPanel/usePageRefs'
import { findTextOf } from '@/components/SearchPanel/useSearchReplace'
import { useTagResolution } from '@/components/SearchPanel/useTagResolution'
import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { showListCursor, useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { useLoadMore } from '@/hooks/useLoadMore'
import { rememberOpenedRow, useReturnToRow } from '@/hooks/useReturnToRow'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useToday } from '@/hooks/useToday'
import {
  isAppError,
  isCancellation,
  type TypedAppError,
  unwrap,
  validationCode,
} from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { BlockRow, PageResponse, SearchBlockRow } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { findFoldedMatch } from '@/lib/fold-for-search'
import { searchBlocks } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { INTERACTIONS, traceInteraction } from '@/lib/observability'
import { queryClient } from '@/lib/query-client'
import { reportIpcError } from '@/lib/report-ipc-error'
import { astToFilterProjection, type SearchQueryAST } from '@/lib/search-query'
import { pageTitleOf, searchTree } from '@/lib/search-query/compile-filter'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { markOnLanding } from '@/stores/mark-on-landing'
import {
  type RecentPage,
  selectRecentPagesForSpace,
  toRecentPage,
  useRecentPagesStore,
} from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useTabsStore } from '@/stores/tabs'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

/** The accumulated-results ceiling. See the capped derive below. */
const MAX_ITEMS = 5000

/** How long the text stands still before the results are read again. */
export const TEXT_QUIET_MS = 2000

export interface UseSearchResultsOptions {
  /** The debounced query parsed to an AST (free text + structural filters). */
  debouncedAst: SearchQueryAST
  /** The debounced query string — drives the collapse / focus reset keys. */
  debouncedQuery: string
  currentSpaceId: string | null
  spaceIsReady: boolean
  toggles: SearchToggleState
  /** Show only these rows (#6608, the replace preview); pagination still counts every row. */
  keepRow?: ((row: SearchBlockRow) => boolean) | undefined
  /** What Enter, Space or a click does to a row, in place of opening it. */
  onSelectRow?: ((row: SearchBlockRow) => void) | undefined
}

export interface UseSearchResultsValue {
  results: SearchBlockRow[]
  /** Every loaded row, before `keepRow`. */
  candidates: SearchBlockRow[]
  searchLoading: boolean
  hasMore: boolean
  loadMore: () => void
  /** Re-fire the current query from page 1 (error-recovery affordance, #2059). */
  reload: () => void
  error: string | null
  capped: boolean
  setItems: Dispatch<SetStateAction<SearchBlockRow[]>>
  regexError: string | null
  groups: SearchResultGroup[]
  visibleRows: SearchBlockRow[]
  focusedIndex: number
  handleListKeyDown: (e: React.KeyboardEvent | KeyboardEvent) => boolean
  /** Put the focus on the list, its cursor at `index`; false when no list shows. */
  focusResult: (index: number) => boolean
  expandedGroups: Record<string, boolean>
  handleToggleGroup: (pageId: string) => void
  handleResultClick: (block: BlockRow | SearchBlockRow) => Promise<void>
  loadingResultId: string | null
  recentPages: RecentPage[]
  handleRecentClick: (page: RecentPage) => void
}

/**
 * Mark the words that found `block` where it opens, and let find open with them: the typed ones
 * where they stand together in it, else the first it was found by.
 */
function showWhatFound(block: BlockRow | SearchBlockRow, freeText: string): void {
  const typed = findTextOf(freeText)
  const marked = 'snippet' in block ? parseSnippet(block.snippet).find((part) => part.marked) : null
  const content = block.content ?? ''
  // As the block spells them: search ignores accents, find does not.
  const at = typed === '' ? null : findFoldedMatch(content, typed)
  const words = at ? content.slice(at.start, at.start + at.length) : marked?.text
  if (!words) return
  useInPageFindStore.getState().setQuery(words)
  markOnLanding(block.id, words)
}

export function useSearchResults({
  debouncedAst,
  debouncedQuery,
  currentSpaceId,
  spaceIsReady,
  toggles,
  keepRow,
  onSelectRow,
}: UseSearchResultsOptions): UseSearchResultsValue {
  const { t } = useTranslation()
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const pushHistory = useSearchHistoryStore((s) => s.push)
  const openTag = useTagClickHandler()
  // Recent pages now come from the reactive zustand store (single
  // source of truth, shared with QuickAccessBar/CommandPalette). The
  // mount-time `getRecentPages()` localStorage seed is gone: the selector
  // re-renders on every `addRecentPage` so the list is always live.
  const addRecentPage = useRecentPagesStore((s) => s.addRecentPage)
  const recentPageRefs = useRecentPagesStore((s) => selectRecentPagesForSpace(s, currentSpaceId))
  const recentPages: RecentPage[] = recentPageRefs.map(toRecentPage)

  const [loadingResultId, setLoadingResultId] = useState<string | null>(null)
  const [pageTitles, setPageTitles] = useState<Map<string, string>>(new Map())

  const debouncedProjection = useMemo(() => astToFilterProjection(debouncedAst), [debouncedAst])
  // Tag name→id resolution (prefix lookup; space-scoped cache
  // invalidation lives in the hook). `pending` gates the query below
  // so the first debounced search can't fire before resolution settles and
  // flash unfiltered results; a settled-but-unresolved name makes
  // `astFilterParams` project the matches-nothing sentinel.
  const included = useTagResolution(debouncedProjection.tagNames, currentSpaceId)
  // `not-tag:` names, held the same way: an exclusion fired before its tag
  // resolves would flash the blocks it drops.
  const excluded = useTagResolution(debouncedProjection.excludedTagNames, currentSpaceId)
  const { tagIds, tagAnyOf, byName } = included
  const pageTitlesNamed = useMemo(
    () => [...new Set(debouncedAst.filters.map(pageTitleOf).filter((title) => title !== null))],
    [debouncedAst],
  )
  const pageRefs = usePageRefs(pageTitlesNamed, currentSpaceId)
  const namesPending = included.pending || excluded.pending || pageRefs.pending

  // The two search modes are symmetric. In BOTH modes the
  // structural filters are projected and applied as SQL filters server-side;
  // the only difference is the `isRegex` flag and how the backend interprets
  // the free-text remainder.
  // A query with an `OR` or `NOT` over filters, or a filter no field holds,
  // sends them as one tree instead.
  const filterParams = useMemo(() => {
    const tree = searchTree(debouncedAst)
    if (tree) {
      return treeFilterParams(tree, new Map([...byName, ...excluded.byName]), pageRefs.pages)
    }
    const excludedTagIds = [...excluded.tagIds, ...excluded.tagAnyOf.flat()]
    return astFilterParams(debouncedProjection, tagIds, tagAnyOf, excludedTagIds)
  }, [debouncedAst, debouncedProjection, tagIds, tagAnyOf, byName, excluded, pageRefs.pages])
  // The query key carries every input of the fetch (space / free text / the
  // projected `filterParams` bundle / the three toggles), so a real input change
  // is a fresh query: a late load-more response for a superseded query lands in
  // that key's observer-less cache entry instead of being grafted onto the new
  // list. `hashKey` deep-hashes the `filterParams` object deterministically.
  //
  // A change elsewhere is not in the key: it reads every loaded page again in
  // place, so nobody who loaded more loses their place. Each page is a full-text
  // scan of its own, since a page's cursor cuts only what has been ranked. A
  // ticked task is one press and is read at once; typing saves at every pause,
  // so the text waits until it has stood still (`TEXT_QUIET_MS`), and a minute
  // of typing costs one round of scans, not one per pause.
  // `due:today` is sent as the word, so the day is what makes it another query past midnight.
  const today = useToday()
  const queryKey = useMemo(
    () =>
      [
        'searchBlocks',
        currentSpaceId,
        debouncedAst.freeText,
        filterParams,
        toggles.caseSensitive,
        toggles.wholeWord,
        toggles.isRegex,
        today,
      ] as const,
    [
      currentSpaceId,
      debouncedAst.freeText,
      filterParams,
      toggles.caseSensitive,
      toggles.wholeWord,
      toggles.isRegex,
      today,
    ],
  )
  const { invalidationKey } = useBlockPropertyEvents()
  const { structureKey } = useGraphStructureEvents()
  useInvalidateOnCounter(invalidationKey, queryKey)
  useInvalidateOnCounter(structureKey, queryKey, TEXT_QUIET_MS)
  // Held in a ref too so the stable `setItems` setter can target this exact cache
  // entry without re-deriving the key. Mirrored from a layout effect with no dep
  // array — refreshed on every commit, before any passive effect or user event
  // can read it.
  const queryKeyRef = useRef(queryKey)
  // The search the rows are of, for `handleResultClick`: a row that stays the same through a new
  // search is not drawn again (`SearchResultBlockRow`), and keeps the handler it had.
  const searchedRef = useRef({ debouncedQuery, freeText: debouncedAst.freeText })
  useLayoutEffect(() => {
    queryKeyRef.current = queryKey
    searchedRef.current = { debouncedQuery, freeText: debouncedAst.freeText }
  })

  // Fire when there is a free-text pattern OR at least one structural
  // filter (filter-only search). HOLD while tag name→id resolution is in
  // flight: firing now would send the query without the tag constraint (a
  // transient unfiltered flash, replaced when resolution settles). Doubles as the
  // `hasQuery`-style guard for the disabled-clear derive below.
  const queryEnabled =
    spaceIsReady &&
    currentSpaceId != null &&
    !namesPending &&
    (debouncedAst.freeText.length > 0 || debouncedAst.filters.length > 0)

  const {
    data: read,
    isFetching,
    isPlaceholderData,
    isSuccess,
    isError,
    error: rawError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    refetch,
  } = useInfiniteQuery(
    {
      queryKey,
      // Trace the search interaction. `searchBlocks` is dispatched
      // synchronously inside the callback, so the invoke patch parents the backend
      // command span under this span. Attributes are opaque booleans — never the
      // query text. `is_paged` distinguishes first-page from loadMore.
      queryFn: async ({ pageParam, signal }): Promise<PageResponse<SearchBlockRow>> => {
        // The `enabled` guard already holds the query until a space is
        // active; this is the same decision at the dispatch point, never `''`.
        if (currentSpaceId == null) {
          return { items: [], next_cursor: null, has_more: false, total_count: null }
        }
        return traceInteraction(
          INTERACTIONS.SEARCH,
          () =>
            // FORWARD the AbortSignal: TanStack aborts
            // a superseded fetch's `signal` on a key change, so `searchBlocks` stops
            // waiting on its backend scan instead of running it to completion.
            searchBlocks(
              {
                query: debouncedAst.freeText,
                ...filterParams,
                cursor: pageParam,
                limit: PAGINATION_LIMIT,
                spaceId: currentSpaceId,
                caseSensitive: toggles.caseSensitive,
                wholeWord: toggles.wholeWord,
                isRegex: toggles.isRegex,
              },
              signal,
            ),
          {
            is_regex: toggles.isRegex,
            case_sensitive: toggles.caseSensitive,
            whole_word: toggles.wholeWord,
            is_paged: pageParam != null,
          },
        )
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) =>
        last.has_more && last.next_cursor != null ? last.next_cursor : undefined,
      enabled: queryEnabled,
      // The last query's rows stand until the new one is answered. The
      // `!queryEnabled` derive below keeps them from surviving an emptied query.
      placeholderData: keepPreviousData,
      // Page 1 is re-fetched on every mount.
      refetchOnMount: 'always',
      // A query asked again re-reads the backend instead of a cached answer.
      staleTime: 0,
    },
    queryClient,
  )

  const asked = JSON.stringify(queryKey)
  const data = useRowsInPlace(read, asked)
  // The question last answered here. Reading its rows again is not loading: they
  // stay as they are, and so does *Load more*, until the new ones are in.
  const [answered, setAnswered] = useState<string | null>(null)
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- notes that the query settled, which only the query knows
    if (queryEnabled && isSuccess && !isFetching && !isPlaceholderData) setAnswered(asked)
  }, [queryEnabled, isSuccess, isFetching, isPlaceholderData, asked])

  // Flatten the accumulated pages. `keepPreviousData` would otherwise retain the
  // last query's pages as a placeholder after the input empties, so derive `[]`
  // directly when the query is inactive.
  //
  // Keep the first occurrence of each id: the bm25-rank cursor shifts when the
  // index changes between two fetches, so a later page can repeat a row an
  // earlier page already returned. A shifted cursor can also skip a row;
  // that is accepted.
  const candidates = useMemo<SearchBlockRow[]>(() => {
    if (!queryEnabled) return []
    const seen = new Set<string>()
    return (data?.pages.flatMap((p) => p.items) ?? []).filter((row) => {
      if (seen.has(row.id)) return false
      seen.add(row.id)
      return true
    })
  }, [queryEnabled, data])
  const results = useMemo(
    () => (keepRow ? candidates.filter(keepRow) : candidates),
    [candidates, keepRow],
  )
  // `loading` is true during the fetch of an answer and of a further page, driving
  // the skeleton and the LoadMoreButton busy state alike.
  //
  // It is OR'd with `namesPending` to keep the busy state continuous
  // across the tag-resolution→search handoff. The query is HELD (disabled) until
  // tag name→id resolution settles, so `isFetching` alone is false in that window
  // and would surface a transient "No results" frame that flickers back to
  // "Searching…" the instant the query enables.
  const searchLoading = namesPending || isFetchingNextPage || (isFetching && answered !== asked)

  // CAPPED at `MAX_ITEMS`: `loadMore` / `hasMore` are GATED on
  // `candidates.length < MAX_ITEMS`, so once the set reaches the cap with more
  // pages available, no further page is fetched and `capped` latches true.
  //
  // The page that crosses the cap is already appended before the gate closes, so
  // the set can OVERSHOOT by up to one page; `PAGINATION_LIMIT` divides
  // `MAX_ITEMS` evenly, so in production it lands on the cap exactly. The
  // arithmetic is pinned by `useSearchResults.capped.test.ts`.
  const hasMore = queryEnabled && hasNextPage && candidates.length < MAX_ITEMS
  const capped = hasNextPage && candidates.length >= MAX_ITEMS

  // The raw structured IPC `AppError` behind a failure, or null; `regexError`
  // below discriminates its `InvalidRegex` validation code.
  const errorDetail: TypedAppError | null = isError && isAppError(rawError) ? rawError : null
  // Display error string. A cancelled request surfaces NO error (null); otherwise
  // the message is read off the `Error` / `AppError` shape. TanStack already
  // drops a fetch aborted by a key change, but a backend `{ kind: 'cancelled' }`
  // AppError that resolves into `error` must still be filtered here.
  const error: string | null =
    isError && !isCancellation(rawError)
      ? rawError instanceof Error
        ? rawError.message
        : (errorDetail?.message ?? 'Request failed')
      : null

  const loadNextPage = useLoadMore({ data: read, fetchNextPage }, queryKey)
  const loadMore = useCallback(() => {
    // Match the cap: never fetch once the flattened set has reached MAX_ITEMS.
    if (hasNextPage && !isFetchingNextPage && candidates.length < MAX_ITEMS) loadNextPage()
  }, [hasNextPage, isFetchingNextPage, loadNextPage, candidates.length])

  // Re-fire the current query from page 1 (the error-recovery affordance).
  const reload = useCallback(() => {
    setAnswered(null)
    void refetch()
  }, [refetch])

  // SearchPanel calls `setItems([])` to clear results when the input is emptied:
  // a `queryClient.setQueryData` wrapper on the CURRENT key (read from a ref for
  // stable identity). Its visible clear is ALSO covered by the `!queryEnabled`
  // derive above. An empty next set collapses to a single empty page with
  // pagination killed; a non-empty set carries the last page's pagination so
  // `loadMore` still resolves the next cursor.
  const setItems = useCallback<Dispatch<SetStateAction<SearchBlockRow[]>>>((action) => {
    queryClient.setQueryData<InfiniteData<PageResponse<SearchBlockRow>>>(
      queryKeyRef.current,
      (prev) => {
        const prevItems = prev?.pages.flatMap((p) => p.items) ?? []
        const nextItems =
          typeof action === 'function'
            ? (action as (p: SearchBlockRow[]) => SearchBlockRow[])(prevItems)
            : action
        const last = prev?.pages.at(-1)
        const pagination =
          nextItems.length === 0
            ? { next_cursor: null, has_more: false, total_count: null }
            : {
                next_cursor: last?.next_cursor ?? null,
                has_more: last?.has_more ?? false,
                total_count: last?.total_count ?? null,
              }
        return { pages: [{ items: nextItems, ...pagination }], pageParams: [undefined] }
      },
    )
  }, [])

  // Discriminate the structured `InvalidRegex` validation code off
  // the raw IPC error (`{ kind: 'validation', code: 'InvalidRegex' }`) and
  // surface its human reason inline. Derived synchronously (not via an
  // effect) so the status region's generic-error suppression is single-commit.
  const regexError = useMemo<string | null>(() => {
    // The inline regex alert is regex-mode-only. In
    // case-sensitive / whole-word mode the backend builds a *literal* match
    // regex internally; an oversized literal makes `build_regex` reject with
    // an `InvalidRegex`-coded error. Surfacing that as "invalid regex" to a
    // user who never enabled regex is misleading — fall through to the generic
    // error state instead by short-circuiting here.
    if (!toggles.isRegex) return null
    if (errorDetail == null) return null
    if (validationCode(errorDetail) !== ValidationCode.InvalidRegex) return null
    // The engine draws the pattern it was given, which is not the one typed, over "error: <reason>".
    return t('search.invalidRegex', { message: errorDetail.message.split('error: ').at(-1) })
  }, [errorDetail, t, toggles.isRegex])

  // Every page_id fed into `resolveTitles` since a title last changed,
  // regardless of outcome, so a permanently-unresolvable id (soft-deleted
  // parent, missing page) costs one IPC and not one per `loadMore`.
  const titlesVersion = useResolveStore((s) => s.version)
  const attemptedBreadcrumbIdsRef = useRef({ titlesVersion, ids: new Set<string>() })

  // Resolve page titles for breadcrumbs when results change.
  useEffect(() => {
    if (currentSpaceId == null) return
    if (attemptedBreadcrumbIdsRef.current.titlesVersion !== titlesVersion) {
      attemptedBreadcrumbIdsRef.current = { titlesVersion, ids: new Set() }
    }
    const attempted = attemptedBreadcrumbIdsRef.current.ids
    const parentIds = [
      ...new Set(results.map((b) => b.page_id).filter((id): id is string => id != null)),
    ].filter((id) => !attempted.has(id))
    if (parentIds.length === 0) return
    // Record the attempt up front so a rejected promise (or a resolved
    // result that omits some ids) cannot cause a re-fire on the next
    // `loadMore`.
    for (const id of parentIds) attempted.add(id)
    resolveTitles(currentSpaceId, parentIds)
      .then((titles) => {
        setPageTitles((prev) => {
          // Stabilise Map identity so the `groupResultsByPage`
          // memo doesn't invalidate on every resolve. Only allocate a new Map
          // if a title changed.
          if ([...titles].every(([id, title]) => prev.get(id) === title)) return prev
          return new Map([...prev, ...titles])
        })
      })
      .catch((err) => {
        logger.warn('SearchPanel', 'breadcrumb resolution failed', undefined, err)
      })
  }, [results, currentSpaceId, titlesVersion])

  // A monotonic "navigation generation". Each click claims the next
  // generation; only the latest may resolve the spinner / perform the
  // deferred navigation.
  const navGenerationRef = useRef(0)
  const handleResultClick = useCallback(
    async (block: BlockRow | SearchBlockRow) => {
      const gen = ++navGenerationRef.current
      setLoadingResultId(block.id)
      pushHistory(currentSpaceId, searchedRef.current.debouncedQuery)
      try {
        if (block.block_type === 'tag') {
          openTag(block.id)
          return
        }
        if (block.block_type === 'page') {
          addRecentPage(block.id, block.content ?? t('common.untitled'))
          navigateToPage(block.id, block.content ?? t('common.untitled'))
          return
        }
        // `page_id`, not `parent_id`: an indented block's parent is a block.
        if (block.page_id) {
          showWhatFound(block, searchedRef.current.freeText)
          const resolve = useResolveStore.getState()
          if (resolve.isResolved(block.page_id)) {
            const title = resolve.resolveTitle(block.page_id)
            addRecentPage(block.page_id, title)
            navigateToPage(block.page_id, title, block.id)
            return
          }
          try {
            const page = unwrap(await commands.getBlock(block.page_id))
            // A newer click superseded this one while the page loaded.
            if (navGenerationRef.current !== gen) return
            addRecentPage(block.page_id, page.content ?? t('common.untitled'))
            navigateToPage(block.page_id, page.content ?? t('common.untitled'), block.id)
          } catch (err) {
            reportIpcError('SearchPanel', 'search.loadResultsFailed', err, t, {
              blockId: block.id,
              pageId: block.page_id,
            })
          }
        } else {
          logger.warn('SearchPanel', 'block has no parent page', { blockId: block.id })
          notify.error(t('search.noParentPage'))
        }
      } finally {
        // Only the latest click owns the spinner.
        if (navGenerationRef.current === gen) setLoadingResultId(null)
      }
    },
    [addRecentPage, currentSpaceId, navigateToPage, openTag, pushHistory, t],
  )

  // Page-group results. Groups are derived from the flat
  // list each render; their expand state lives in `expandedGroups` so it
  // persists across re-renders but resets on a new query (effect below).
  const groups = useMemo(
    () => groupResultsByPage(results, pageTitles, t('sidebar.tags')),
    [results, pageTitles, t],
  )
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const handleToggleGroup = useCallback((pageId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [pageId]: !(prev[pageId] ?? true) }))
  }, [])
  useEffect(() => {
    // Reset collapse state on each new query so the UX always starts
    // fully expanded.
    // oxlint-disable-next-line react/set-state-in-effect -- resets per-group collapse state on each new debounced query; `handleToggleGroup` also writes it, so it is user state; see #4407
    setExpandedGroups({})
  }, [debouncedQuery])

  // Flatten visible (expanded) rows for the keyboard nav
  // hook. Collapsed groups contribute zero rows.
  const visibleRows = useMemo(() => {
    const out: SearchBlockRow[] = []
    for (const g of groups) {
      if (!showsRows(g, expandedGroups)) continue
      for (const block of g.blocks) out.push(block)
    }
    return out
  }, [groups, expandedGroups])

  const visibleRowIds = useMemo(() => visibleRows.map((row) => row.id), [visibleRows])

  const {
    focusedIndex,
    setFocusedIndex,
    handleKeyDown: handleListKeyDown,
  } = useListKeyboardNavigation({
    itemCount: visibleRows.length,
    // A new query resets the cursor to row 0; otherwise it stays on its row.
    resetKey: debouncedQuery,
    rowKeys: visibleRowIds,
    homeEnd: true,
    pageUpDown: true,
    onSelect: (idx) => {
      const block = visibleRows[idx]
      if (!block) return
      // `handleResultClick` reports its own failure; never rejects.
      if (onSelectRow) {
        onSelectRow(block)
        return
      }
      rememberOpenedRow('search', block.id)
      void handleResultClick(block)
    },
  })

  const focusResult = useCallback(
    (index: number, options?: FocusOptions) => {
      if (document.querySelector('.search-result-listbox') === null) return false
      // First: a list scrolls to its row only once the cursor shows.
      showListCursor()
      // The one listbox in the tab order holds the current row, this one by then.
      flushSync(() => setFocusedIndex(index))
      const list = document.querySelector<HTMLElement>('.search-result-listbox[tabindex="0"]')
      if (list === null) return false
      list.focus(options)
      return true
    },
    [setFocusedIndex],
  )
  useReturnToRow('search', visibleRowIds, (index) => focusResult(index, { preventScroll: true }))

  const handleRecentClick = useCallback(
    (page: RecentPage) => {
      addRecentPage(page.id, page.title)
      navigateToPage(page.id, page.title)
    },
    [addRecentPage, navigateToPage],
  )

  return {
    results,
    candidates,
    searchLoading,
    hasMore,
    loadMore,
    reload,
    error,
    capped,
    setItems,
    regexError,
    groups,
    visibleRows,
    focusedIndex,
    handleListKeyDown,
    focusResult,
    expandedGroups,
    handleToggleGroup,
    handleResultClick,
    loadingResultId,
    recentPages,
    handleRecentClick,
  }
}
