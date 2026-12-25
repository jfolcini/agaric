/** The rows an advanced query finds, a page of them at a time. */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { unwrap } from '@/lib/app-error'
import type {
  AdvancedQueryResponse,
  FilterExpr,
  PropertyRow,
  QueryResultRow,
  SortKey,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

const NEWEST_FIRST: SortKey[] = [{ source: { type: 'Column', name: 'created' }, desc: true }]
const NOTHING: AdvancedQueryResponse = {
  rows: [],
  nextCursor: null,
  hasMore: false,
  totalCount: null,
}

type RowsPage = AdvancedQueryResponse & {
  properties: Record<string, PropertyRow[]>
  titles: Map<string, string>
}

export function ofType(...values: string[]): FilterExpr {
  return { type: 'Leaf', primitive: { type: 'BlockType', values, exclude: false } }
}

/**
 * The titles of the pages `rows` are on. Read with the rows: a title that comes
 * after them widens the table's Page column and moves the cell being pressed.
 */
async function rowPageTitles(
  spaceId: string,
  rows: readonly QueryResultRow[],
): Promise<Map<string, string>> {
  try {
    return await resolveTitles(
      spaceId,
      rows.flatMap((row) => row.page_id ?? []),
    )
  } catch (err) {
    logger.warn('useQueryRows', 'failed to resolve page titles', undefined, err)
    return new Map()
  }
}

/**
 * The rows of the space that match every one of `filters`, with their
 * properties when `withProperties`, by `sort`, or newest first when it is empty.
 * `queryKey` says what `filters` and `sort` ask.
 */
export function useQueryRows(
  queryKey: readonly unknown[],
  filters: FilterExpr[],
  withProperties = false,
  sort: SortKey[] = [],
) {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const query = useInfiniteQuery(
    {
      queryKey: [...queryKey, currentSpaceId],
      queryFn: async ({ pageParam }): Promise<RowsPage> => {
        if (currentSpaceId == null) return { ...NOTHING, properties: {}, titles: new Map() }
        try {
          const response = unwrap(
            await commands.runAdvancedQuery({
              spaceId: currentSpaceId,
              filter: { type: 'And', children: filters },
              sort: sort.length > 0 ? sort : NEWEST_FIRST,
              cursor: pageParam ?? null,
              limit: PAGINATION_LIMIT,
            }),
          )
          const [properties, titles] = await Promise.all([
            withProperties && response.rows.length > 0
              ? commands.getBatchProperties(response.rows.map((row) => row.id)).then(unwrap)
              : {},
            rowPageTitles(currentSpaceId, response.rows),
          ])
          return { ...response, properties, titles }
        } catch (err) {
          logger.error('useQueryRows', 'failed to load rows', { queryKey }, err)
          throw err
        }
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
      // The client never goes stale on its own; the rows change on other pages.
      staleTime: 0,
      // A field or a sort added or removed asks anew, over the rows that stand there.
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  const pages = query.data?.pages
  const rows = useMemo<QueryResultRow[]>(() => pages?.flatMap((p) => p.rows) ?? [], [pages])
  const properties = useMemo<Record<string, PropertyRow[]>>(
    () => Object.assign({}, ...(pages ?? []).map((p) => p.properties)),
    [pages],
  )
  const pageTitles = useMemo(
    () => new Map((pages ?? []).flatMap((p) => Array.from(p.titles))),
    [pages],
  )
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])
  return { ...query, rows, properties, pageTitles, total: pages?.[0]?.totalCount ?? null, loadMore }
}
