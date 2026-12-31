import { useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { useRowsInPlace } from '@/hooks/pressed-rows'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useToday } from '@/hooks/useToday'
import { isValidation, unwrap } from '@/lib/app-error'
import type {
  BlockRow,
  FilterExpr,
  PropertyFilter as WirePropertyFilter,
  SortKey,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { withColumnFilters } from '@/lib/column-filter'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t, type UiCopy } from '@/lib/i18n'
import { resolveLegacyQueryToFilterExpr } from '@/lib/inline-query-resolve'
import { decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { logger } from '@/lib/logger'
import { parseDate } from '@/lib/parse-date'
import { queryClient } from '@/lib/query-client'
import { queryMatches, readQueryFilters, readQuerySort } from '@/lib/query-result-columns'
import { compileQueryText, isLegacyQueryText } from '@/lib/query-text'
import { type PropertyFilter, parseQueryExpression } from '@/lib/query-utils'
import { withRelativeRead } from '@/lib/relative-filter'
import { paginationLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

/** Number of items per paginated request. */
const PAGE_SIZE = 50

interface UseQueryExecutionOptions {
  expression: string
  /** The page the query is on, `this-page` in its text. */
  pageId?: string | null
}

interface UseQueryExecutionResult {
  results: BlockRow[]
  loading: boolean
  error: string | null
  /** Whether `error` is about what the query says, which another try leaves as it is. */
  errorInText: boolean
  hasMore: boolean
  /** How many blocks match in all; undefined where the query engine did not count them. */
  total: number | undefined
  loadingMore: boolean
  pageTitles: Map<string, string>
  /** Whether a heading can sort the results: not those of older query text the engine cannot run. */
  sortable: boolean
  /** When the results last arrived; moves on every fetch, even one returning the same rows. */
  resultsUpdatedAt: number
  handleLoadMore: () => void
  fetchResults: () => void
}

/** Normalised result shape returned by each per-query-type fetch helper. */
export interface QueryFetchResult {
  items: BlockRow[]
  nextCursor: string | null
  hasMore: boolean
  /** Whether the query engine ran it, which is what sorts. */
  sortable?: boolean
  /** How many blocks match in all, which the engine counts with the first page. */
  total?: number | null
}

/** #5415 — with no active space nothing is dispatched; every helper resolves to this. */
const EMPTY_FETCH_RESULT: QueryFetchResult = { items: [], nextCursor: null, hasMore: false }

/** Thrown by a fetch helper when the parsed expression is missing required
 *  parameters (e.g. `key:` for property queries). The dispatcher also throws
 *  this for unknown query types. Distinct from arbitrary backend rejection so
 *  the hook can still surface validation messages when pageCursor is set. */
export class QueryValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueryValidationError'
  }
}

/** Fetch blocks matching a tag prefix. */
export async function fetchTagQuery(
  params: Record<string, string>,
  pageCursor?: string,
  spaceId?: string | null,
): Promise<QueryFetchResult> {
  if (!spaceId) return EMPTY_FETCH_RESULT
  const tagExpr = params['expr'] ?? ''
  const resp = unwrap(
    await commands.queryByTags(
      [],
      tagExpr ? [tagExpr] : [],
      'or',
      null,
      pageCursor ?? null,
      paginationLimit(PAGE_SIZE),
      requireActiveScope(spaceId),
      null,
    ),
  )
  return { items: resp.items, nextCursor: resp.next_cursor, hasMore: resp.has_more }
}

/** Fetch blocks matching a property key (and optional value/date). */
export async function fetchPropertyQuery(
  params: Record<string, string>,
  pageCursor?: string,
  spaceId?: string | null,
): Promise<QueryFetchResult> {
  if (!params['key']) {
    throw new QueryValidationError(t('query.propertyRequiresKey'))
  }
  if (!spaceId) return EMPTY_FETCH_RESULT
  const resp = unwrap(
    await commands.queryByProperty(
      {
        key: params['key'],
        valueText: params['value'] ?? null,
        valueDate: params['date'] ?? null,
        operator: params['operator'] ?? null,
        cursor: pageCursor ?? null,
        limit: paginationLimit(PAGE_SIZE),
        excludeParentId: null,
        contentNonEmpty: null,
        blockType: null,
        valueTextIn: null,
        valueDateRange: null,
        excludeTodoStates: null,
      },
      requireActiveScope(spaceId),
    ),
  )
  return { items: resp.items, nextCursor: resp.next_cursor, hasMore: resp.has_more }
}

/** AND-intersect property + tag predicates in SQL.
 *
 *  Single IPC into `filtered_blocks_query` which composes one
 *  `b.id IN (SELECT block_id FROM block_properties …)` id set per
 *  property filter and one over `block_tags` / `block_tag_refs` per tag
 *  filter. The AND between them is the structural conjunction of those
 *  id sets — SQLite resolves them over the full universe so the
 *  result row cap (now only the page limit) applies AFTER the
 *  intersection, NOT per-sub-query.
 *
 *  Replaces the legacy fan-out shape that issued one IPC per
 *  sub-filter with `FILTERED_SUBQUERY_LIMIT = 200` and intersected the
 *  result-id sets in JS with `FILTERED_QUERY_MAX_ROWS = 50`. Any
 *  AND-set member outside the top-200 of any one sub-query was
 * Silently dropped — for the full audit.
 */
export async function fetchFilteredQuery(
  propertyFilters: PropertyFilter[],
  tagFilters: string[],
  spaceId?: string | null,
  pageCursor?: string,
): Promise<QueryFetchResult> {
  if (propertyFilters.length === 0 && tagFilters.length === 0) {
    // Pre-Tier-2.10b returned an empty result here without an IPC. The
    // backend would now reject the empty-input case with `Validation`,
    // so preserve the legacy short-circuit so consumers can still ask
    // "are there any active filters?" without paying a round-trip.
    return EMPTY_FETCH_RESULT
  }
  if (!spaceId) return EMPTY_FETCH_RESULT

  const marshalledFilters: WirePropertyFilter[] = propertyFilters.map((pf) => {
    const resolvedDate = parseDate(pf.value)
    return {
      key: pf.key,
      valueText: resolvedDate ? null : pf.value,
      valueDate: resolvedDate ?? null,
      valueDateRange: null,
      operator: pf.operator ?? 'eq',
    }
  })

  const resp = unwrap(
    await commands.filteredBlocksQuery(
      marshalledFilters,
      tagFilters.length > 0 ? { tagIds: [], prefixes: tagFilters, mode: 'or' } : null,
      null,
      requireActiveScope(spaceId),
      pageCursor ?? null,
      paginationLimit(PAGE_SIZE),
    ),
  )
  return { items: resp.items, nextCursor: resp.next_cursor, hasMore: resp.has_more }
}

type ParsedQuery = ReturnType<typeof parseQueryExpression>

/** Route a parsed query expression to the appropriate fetch helper.
 *
 *  Uses `return await` so a throw in the default arm is wrapped in a rejected
 *  promise (rather than a synchronous throw), keeping callers' error-handling
 *  symmetric with the `fetch*` helpers which all return promises.
 */
export async function dispatchQuery(
  parsed: ParsedQuery,
  pageCursor?: string,
  spaceId?: string | null,
): Promise<QueryFetchResult> {
  switch (parsed.type) {
    case 'tag': {
      return await fetchTagQuery(parsed.params, pageCursor, spaceId)
    }
    case 'property': {
      return await fetchPropertyQuery(parsed.params, pageCursor, spaceId)
    }
    case 'filtered': {
      return await fetchFilteredQuery(
        parsed.propertyFilters,
        parsed.tagFilters,
        spaceId,
        pageCursor,
      )
    }
    case 'backlinks': {
      // With a target the resolver compiles it to `LinksTo`; only a missing one lands here.
      throw new QueryValidationError(t('query.backlinksRequiresTarget'))
    }
    case 'unknown':
    // `parseQueryExpression` casts the user's `type:` text to this union.
    default: {
      throw new QueryValidationError(t('query.unknownType', { type: parsed.type }))
    }
  }
}

/**
 * Execute a structured (`v2:`) inline query through the rich `run_advanced_query`
 * engine. The engine's `QueryResultRow` is wire-compatible with `BlockRow`
 * (identical columns plus an optional `score`), so the rows render through the
 * exact same `QueryResultList`/`QueryResultTable` path as the legacy fetch
 * helpers — only the data source differs.
 */
export async function fetchRichInlineQuery(
  filter: FilterExpr,
  pageCursor?: string,
  spaceId?: string | null,
  sort: SortKey[] = [],
  fulltext = '',
): Promise<QueryFetchResult> {
  if (!spaceId) return EMPTY_FETCH_RESULT
  const response = unwrap(
    await commands.runAdvancedQuery({
      spaceId,
      filter,
      limit: PAGE_SIZE,
      ...(sort.length > 0 ? { sort } : {}),
      ...(fulltext !== '' ? { fulltext } : {}),
      ...(pageCursor != null ? { cursor: pageCursor } : {}),
    }),
  )
  return {
    items: response.rows as unknown as BlockRow[],
    nextCursor: response.nextCursor,
    hasMore: response.hasMore,
    sortable: true,
    total: response.totalCount,
  }
}

/**
 * Execute a query block written in the search syntax: compiled to the
 * engine's filter and full-text term (`compileQueryText`) and run like a `v2:`
 * payload. A token
 * the block cannot run is a validation error naming each one and its column,
 * never an empty result.
 */
export async function fetchTextInlineQuery(
  expression: string,
  pageCursor?: string,
  spaceId?: string | null,
  pageId?: string | null,
): Promise<QueryFetchResult> {
  if (!spaceId) return EMPTY_FETCH_RESULT
  const compiled = await compileQueryText(
    expression,
    {
      listTags: async () => unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId))),
      findPage: async (title) =>
        unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId))).page_id,
    },
    pageId,
  )
  if (!compiled.ok) {
    const message =
      compiled.problems.length === 0
        ? t('query.expressionEmpty')
        : compiled.problems
            .map((problem) =>
              t('query.text.problem', { token: problem.token, message: problem.message }),
            )
            .join('; ')
    throw new QueryValidationError(message)
  }
  return await fetchRichInlineQuery(
    withColumnFilters(compiled.filter, readQueryFilters(expression)),
    pageCursor,
    spaceId,
    readQuerySort(expression),
    compiled.fulltext,
  )
}

/**
 * Resolve which execution path an inline query uses and run it:
 * structured `v2:` payloads and search-syntax text run through the
 * rich `run_advanced_query` engine; the older query text is translated to it
 * where faithfully expressible, and anything the translator refuses keeps the
 * original legacy per-type dispatch. Exported for the legacy↔rich equivalence
 * tests.
 */
export async function resolveInlineQuery(
  expression: string,
  pageCursor?: string,
  spaceId?: string | null,
  pageId?: string | null,
): Promise<QueryFetchResult> {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) {
    return await fetchRichInlineQuery(
      withColumnFilters(
        withRelativeRead(structured.filter, new Date(), pageId ?? undefined),
        structured.filters ?? [],
      ),
      pageCursor,
      spaceId,
      structured.sort,
    )
  }
  if (!isLegacyQueryText(expression)) {
    return await fetchTextInlineQuery(expression, pageCursor, spaceId, pageId)
  }
  const parsed = parseQueryExpression(expression)
  const resolved = await resolveLegacyQueryToFilterExpr(parsed, {
    resolveTagPrefix: async (prefix) =>
      spaceId
        ? unwrap(await commands.listTagsByPrefix(prefix, null, requireActiveScope(spaceId))).map(
            (tag) => tag.tag_id,
          )
        : [],
  })
  if (resolved.filterExpr != null) {
    return await fetchRichInlineQuery(
      withColumnFilters(
        withRelativeRead(resolved.filterExpr, new Date(), pageId ?? undefined),
        readQueryFilters(expression),
      ),
      pageCursor,
      spaceId,
      readQuerySort(expression),
    )
  }
  return await dispatchQuery(parsed, pageCursor, spaceId)
}

/** Resolve parent-page titles for a batch of blocks into a fresh Map. */
async function resolvePageTitles(items: BlockRow[], spaceId: string): Promise<Map<string, string>> {
  const parentIds = items.map((b) => b.page_id).filter((id): id is string => id != null)
  if (parentIds.length === 0) return new Map()
  const resolved = unwrap(
    await commands.batchResolve([...new Set(parentIds)], requireActiveScope(spaceId)),
  )
  const titleMap = new Map<string, string>()
  for (const r of resolved) {
    if (r.title) titleMap.set(r.id, r.title)
  }
  return titleMap
}

/** One resolved page of query results plus its own parent-page titles.
 *  Folding titles INTO each page (rather than a separate merge step) lets
 *  TanStack own the page list — the merged `pageTitles` map is derived from
 *  `data.pages` on render. */
interface QueryPage {
  items: BlockRow[]
  nextCursor: string | null
  hasMore: boolean
  sortable: boolean
  total?: number | null | undefined
  titles: Map<string, string>
}

export function useQueryExecution(options: UseQueryExecutionOptions): UseQueryExecutionResult {
  const { expression, pageId = null } = options
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const today = useToday()

  // A tick, an edit or a peer's write elsewhere changes what the query matches
  // while its block stays mounted. Both refresh axes invalidate this
  // prefix rather than joining the key; see `useInvalidateOnCounter`.
  const invalidationPrefix = useMemo(
    () => ['queryExecution', currentSpaceId, expression],
    [currentSpaceId, expression],
  )
  const { invalidationKey } = useBlockPropertyEvents()
  useInvalidateOnGraphStructure(invalidationPrefix)
  useInvalidateOnCounter(invalidationKey, invalidationPrefix)

  // A TanStack `useInfiniteQuery` owns loading/error/cursor state and the
  // latest-wins race-guard: because the `queryKey` embeds
  // `expression`/`currentSpaceId`, a slow older fetch settles into its OWN
  // (now inactive) cache entry and can't clobber the newer query's results. The client is passed EXPLICITLY (2nd arg) so no
  // `QueryClientProvider` ancestor is required (see `query-client.ts`).
  // The day too: `due:today` and a filter such as *this week* ask for another then.
  const queryKey = ['queryExecution', currentSpaceId, expression, pageId, today]
  const {
    data: read,
    dataUpdatedAt,
    error: queryError,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery(
    {
      queryKey,
      // Resolve the execution path:
      //   1. A structured (`v2:`) payload runs through the rich engine.
      //   2. Search-syntax text is compiled and runs there too.
      //   3. A legacy text query is translated to a `FilterExpr` and ALSO run
      //      through the rich engine when faithfully expressible.
      //   4. Anything the translator refuses (a backlinks query without a
      //      target, non-eq reserved filters, key-only, unknown) keeps the
      //      original legacy dispatch.
      // Page-title resolution is folded IN so each page carries its own titles.
      queryFn: async ({ pageParam }): Promise<QueryPage> => {
        // No active space: nothing runs.
        if (currentSpaceId == null)
          return { ...EMPTY_FETCH_RESULT, sortable: false, titles: new Map() }
        try {
          const result = await resolveInlineQuery(
            expression,
            pageParam ?? undefined,
            currentSpaceId,
            pageId,
          )
          const titles = await resolvePageTitles(result.items, currentSpaceId)
          return {
            items: result.items,
            nextCursor: result.nextCursor,
            hasMore: result.hasMore,
            sortable: result.sortable === true,
            total: result.total,
            titles,
          }
        } catch (e) {
          // Log every fetch failure, then rethrow so TanStack captures it into
          // `error`.
          logger.warn('useQueryExecution', 'query execution failed', { expression }, e)
          throw e
        }
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
      // Preserve the current behaviour: an empty expression never fetches and
      // surfaces its own `error` string (derived below).
      enabled: expression.trim() !== '',
      // Re-keys while mounted: a key it returns to is read again (`useInvalidateOnCounter`).
      staleTime: 0,
      // The rows stand until the same query answers in its new order or columns.
      placeholderData: (before, query) =>
        query?.queryKey[1] === currentSpaceId &&
        queryMatches(String(query.queryKey[2])) === queryMatches(expression)
          ? before
          : undefined,
    },
    queryClient,
  )

  const data = useRowsInPlace(read, queryKey.join('|'))
  const results = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data])

  // Merge every page's titles into ONE map, spreading later pages LAST so
  // fresh titles overwrite stale entries (see AGENTS.md). Memoised so identity
  // stays stable when `data` is unchanged.
  const pageTitles = useMemo(() => {
    const merged = new Map<string, string>()
    for (const page of data?.pages ?? []) {
      for (const [id, title] of page.titles) merged.set(id, title)
    }
    return merged
  }, [data])

  // Error asymmetry (preserved from the hand-rolled `handleFetchError`):
  //   - empty expression → dedicated message, no fetch;
  //   - validation errors → always surfaced;
  //   - backend errors → surfaced only on the INITIAL load (no pages yet);
  //     a failed `fetchNextPage` (load-more) does NOT surface as `error`.
  let error: UiCopy | null = null
  const errorInText =
    expression.trim() === '' ||
    queryError instanceof QueryValidationError ||
    isValidation(queryError)
  if (expression.trim() === '') {
    error = t('query.expressionEmpty')
  } else if (queryError != null) {
    const isInitialLoadError = (data?.pages.length ?? 0) === 0
    if (isInitialLoadError || queryError instanceof QueryValidationError) {
      error =
        queryError instanceof Error || isValidation(queryError)
          ? formatErrorForDisplay(queryError)
          : t('query.failed')
    }
  }

  const handleLoadMore = useLoadMore({ data: read, fetchNextPage })

  const fetchResults = useCallback(() => {
    void refetch()
  }, [refetch])

  return {
    results,
    loading: isLoading,
    error,
    errorInText,
    hasMore: hasNextPage,
    total: data?.pages[0]?.total ?? undefined,
    loadingMore: isFetchingNextPage,
    pageTitles,
    // Until the answer says otherwise, so its filters stay in reach while it loads, and when it fails.
    sortable: data?.pages[0]?.sortable ?? data === undefined,
    resultsUpdatedAt: dataUpdatedAt,
    handleLoadMore,
    fetchResults,
  }
}
