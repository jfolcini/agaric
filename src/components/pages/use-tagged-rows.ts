/** The rows a tag is on directly, newest first, a page of them at a time. */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'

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
 * (`keys`), its table (the pages, and the blocks with a value in a field) and
 * the blocks that leaves.
 */
export type TaggedPart =
  | { kind: 'page' | 'content' }
  | { kind: 'table' | 'rest'; keys: readonly string[] }

type TaggedPage = AdvancedQueryResponse & { properties: Record<string, PropertyRow[]> }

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

/** The rows of `part` that carry `tagId` directly; the table's come with their properties. */
export function useTaggedRows(tagId: string, part: TaggedPart) {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const query = useInfiniteQuery(
    {
      queryKey: [...TAGGED_ITEMS_KEY, currentSpaceId, tagId, part],
      queryFn: async ({ pageParam }): Promise<TaggedPage> => {
        if (currentSpaceId == null) return { ...NOTHING, properties: {} }
        try {
          const response = unwrap(
            await commands.runAdvancedQuery({
              spaceId: currentSpaceId,
              filter: {
                type: 'And',
                children: [
                  { type: 'Leaf', primitive: { type: 'TagOrRef', tag: tagId } },
                  ...partFilter(part),
                ],
              },
              sort: NEWEST_FIRST,
              cursor: pageParam ?? null,
              limit: PAGINATION_LIMIT,
            }),
          )
          const properties =
            part.kind === 'table' && response.rows.length > 0
              ? unwrap(await commands.getBatchProperties(response.rows.map((row) => row.id)))
              : {}
          return { ...response, properties }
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
      refetchOnMount: 'always',
      // A field added or removed asks anew, over the rows that stand there.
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
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])
  return { ...query, rows, properties, total: pages?.[0]?.totalCount ?? null, loadMore }
}

/** The titles of the pages `rows` are on. */
export function useRowPageTitles(rows: readonly QueryResultRow[]): Map<string, string> {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [pageTitles, setPageTitles] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    if (currentSpaceId == null) return
    const pageIds = [...new Set(rows.flatMap((b) => (b.page_id ? [b.page_id] : [])))]
    if (pageIds.length === 0) return
    let cancelled = false
    resolveTitles(currentSpaceId, pageIds)
      .then((titles) => {
        if (!cancelled) setPageTitles((prev) => new Map([...prev, ...titles]))
      })
      .catch((err: unknown) => {
        logger.warn('TaggedItemsSection', 'failed to resolve page titles', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [rows, currentSpaceId])
  return pageTitles
}
