/** The rows a tag is on directly, newest first unless its table sorts, a page of them at a time. */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import type {
  AdvancedQueryResponse,
  FilterExpr,
  PropertyRow,
  QueryResultRow,
  SortKey,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { type ColumnFilter, withColumnFilters } from '@/lib/column-filter'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

/** Every query about what a tag is on starts with this. */
export const TAGGED_ITEMS_KEY = ['taggedItems'] as const

const NEWEST_FIRST: SortKey[] = [{ source: { type: 'Column', name: 'created' }, desc: true }]
const NOTHING: AdvancedQueryResponse = {
  rows: [],
  nextCursor: null,
  hasMore: false,
  totalCount: null,
}

/**
 * Which of a tag's rows: its pages, its blocks, or, for a tag with fields
 * (`keys`), its table (the pages, and the blocks with a value in a field), in
 * its own order when `sort` gives one and only those `filters` keep, and the
 * blocks with no value in a field.
 */
export type TaggedPart =
  | { kind: 'page' | 'content' }
  | { kind: 'rest'; keys: readonly string[] }
  | { kind: 'table'; keys: readonly string[]; sort: SortKey[]; filters: ColumnFilter[] }

type TaggedPage = AdvancedQueryResponse & {
  properties: Record<string, PropertyRow[]>
  titles: Map<string, string>
}

function ofType(...values: string[]): FilterExpr {
  return { type: 'Leaf', primitive: { type: 'BlockType', values, exclude: false } }
}

function partFilter(part: TaggedPart): FilterExpr[] {
  if (!('keys' in part)) return [ofType(part.kind)]
  const filled = part.keys.map((key): FilterExpr => ({
    type: 'Leaf',
    primitive: { type: 'HasProperty', key, predicate: { type: 'Exists' } },
  }))
  return part.kind === 'table'
    ? [ofType('page', 'content'), { type: 'Or', children: [ofType('page'), ...filled] }]
    : [ofType('content'), { type: 'Not', child: { type: 'Or', children: filled } }]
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
    logger.warn('TaggedItemsSection', 'failed to resolve page titles', undefined, err)
    return new Map()
  }
}

/** The rows of `part` that carry `tagId` directly; the table's come with their properties. */
export function useTaggedRows(tagId: string, part: TaggedPart) {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const today = useToday()
  const query = useInfiniteQuery(
    {
      // The day too: a filter such as *this week* asks for another then.
      queryKey: [...TAGGED_ITEMS_KEY, currentSpaceId, tagId, part, today],
      queryFn: async ({ pageParam }): Promise<TaggedPage> => {
        if (currentSpaceId == null) return { ...NOTHING, properties: {}, titles: new Map() }
        try {
          const response = unwrap(
            await commands.runAdvancedQuery({
              spaceId: currentSpaceId,
              filter: withColumnFilters(
                {
                  type: 'And',
                  children: [
                    { type: 'Leaf', primitive: { type: 'TagOrRef', tag: tagId } },
                    ...partFilter(part),
                  ],
                },
                'filters' in part ? part.filters : [],
              ),
              sort: 'sort' in part && part.sort.length > 0 ? part.sort : NEWEST_FIRST,
              cursor: pageParam ?? null,
              limit: PAGINATION_LIMIT,
            }),
          )
          const [properties, titles] = await Promise.all([
            part.kind === 'table' && response.rows.length > 0
              ? commands.getBatchProperties(response.rows.map((row) => row.id)).then(unwrap)
              : {},
            rowPageTitles(currentSpaceId, response.rows),
          ])
          return { ...response, properties, titles }
        } catch (err) {
          logger.error(
            'TaggedItemsSection',
            'failed to load tagged items',
            { tagId, kind: part.kind },
            err,
          )
          throw err
        }
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
      // The client never goes stale on its own; tagging happens on other pages.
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
