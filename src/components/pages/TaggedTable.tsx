/**
 * TaggedTable — what a tag with fields is on, as a table with those fields as
 * columns: the tagged pages, and the tagged blocks that hold a value in one of
 * them. Every cell edits its value in place, as in a query's table.
 *
 * Newest first until a heading sorts. A page made in the last row stands right
 * above it until then, wherever the rows read from the backend have it.
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { AddTagField } from '@/components/pages/AddTagField'
import { NewTaggedPage } from '@/components/pages/NewTaggedPage'
import {
  TAGGED_ITEMS_KEY,
  useRowPageTitles,
  useTaggedRows,
} from '@/components/pages/use-tagged-rows'
import { SortPartialNotice } from '@/components/query/QueryResult'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import { namedColumn } from '@/components/query/use-query-table-columns'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useQuerySorting } from '@/hooks/useQuerySorting'
import { isNotFound, unwrap } from '@/lib/app-error'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { queryClient } from '@/lib/query-client'
import { buildCustomPropsMap } from '@/lib/query-result-columns'

interface Rows {
  rows: BlockRow[]
  properties: Record<string, PropertyRow[]>
}

const NO_ROWS: Rows = { rows: [], properties: {} }

/** The row of the page `id`, or none when it is in the Trash. */
async function activeRow(id: string): Promise<BlockRow[]> {
  try {
    return [unwrap(await commands.getBlock(id))]
  } catch (err) {
    if (isNotFound(err)) return []
    throw err
  }
}

/** The pages tagged in the last row: one that existed can be older than any row loaded. */
function useMadePages(tagId: string, ids: string[]): Rows {
  const { data } = useQuery(
    {
      queryKey: [...TAGGED_ITEMS_KEY, 'made', tagId, ids],
      enabled: ids.length > 0,
      queryFn: async (): Promise<Rows> => {
        const [rows, properties] = await Promise.all([
          Promise.all(ids.map(activeRow)),
          commands.getBatchProperties(ids).then(unwrap),
        ])
        return { rows: rows.flat(), properties }
      },
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  return data ?? NO_ROWS
}

export interface TaggedTableProps {
  tagId: string
  tagName: string
  /** The tag's fields, in the order of the columns. */
  keys: readonly string[]
  onNavigateToPage: NavigateToPageFn | undefined
}

export function TaggedTable({
  tagId,
  tagName,
  keys,
  onNavigateToPage,
}: TaggedTableProps): React.ReactElement {
  const { t } = useTranslation()
  const query = useTaggedRows(tagId, { kind: 'table', keys })
  const [madeIds, setMadeIds] = useState<string[]>([])
  // The ones made since the last sort, which stand last.
  const [lastIds, setLastIds] = useState<string[]>([])
  const made = useMadePages(tagId, madeIds)

  const { placed, last, properties } = useMemo(() => {
    const byId = new Map(query.rows.map((row) => [row.id, row]))
    for (const row of made.rows) byId.set(row.id, row)
    const lastRows = lastIds.flatMap((id) => byId.get(id) ?? [])
    for (const id of lastIds) byId.delete(id)
    return {
      // A page among the loaded rows keeps its place there.
      placed: [...byId.values()],
      last: lastRows,
      properties: { ...made.properties, ...query.properties },
    }
  }, [made, query.rows, query.properties, lastIds])

  const { sortedResults, sortKey, sortDir, handleColumnSort } = useQuerySorting({
    results: placed,
    propertyRows: properties,
  })
  const rows = useMemo(() => [...sortedResults, ...last], [sortedResults, last])

  // A row can leave the table, or move in it, by the write of the cell being
  // edited, so the rows stand still until its editor is gone.
  const [editing, setEditing] = useState(false)
  const [held, setHeld] = useState(rows)
  if (!editing && held !== rows) setHeld(rows)

  const customProps = useMemo(() => buildCustomPropsMap(properties), [properties])
  const columns = useMemo(
    () => [
      { key: 'content', label: t('taggedItems.title') },
      ...keys.map((key) => namedColumn(key, t)),
    ],
    [keys, t],
  )
  const pageTitles = useRowPageTitles(query.rows)
  const untitled = t('common.untitled')
  const { handleBlockClick } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: untitled,
  })
  const onTagged = useCallback((pageId: string, tagged: boolean) => {
    const place = (ids: string[]): string[] => [
      ...ids.filter((id) => id !== pageId),
      ...(tagged ? [pageId] : []),
    ]
    setMadeIds(place)
    setLastIds(place)
  }, [])

  if (query.isPending) return <LoadingSkeleton count={3} height="h-10" />
  const error = query.isError && !query.isFetching && (
    <ListErrorState error={t('taggedItems.loadFailed')} onRetry={() => void query.refetch()} />
  )
  if (error && query.data === undefined) return error
  return (
    // Hung by a cell's `px-3`, so the titles start under the page's own.
    <div className="-mx-3" data-testid="tagged-table">
      {error && <div className="mx-3 mb-2">{error}</div>}
      <QueryResultTable
        roomy
        results={editing ? held : rows}
        columns={columns}
        pageTitles={pageTitles}
        sortKey={sortKey}
        sortDir={sortDir}
        onColumnSort={(key) => {
          setLastIds([])
          handleColumnSort(key)
        }}
        onOpen={(row) => {
          if (row.block_type === 'page') onNavigateToPage?.(row.id, row.content || untitled)
          else handleBlockClick(row)
        }}
        customProps={customProps}
        propertyRows={properties}
        partial={query.hasNextPage}
        onEditing={setEditing}
        headEnd={<AddTagField tagId={tagId} iconOnly />}
        lastRow={<NewTaggedPage tagId={tagId} tagName={tagName} onTagged={onTagged} />}
      />
      <SortPartialNotice
        loading={false}
        error={null}
        tableMode
        hasMore={query.hasNextPage}
        sortKey={sortKey}
        loadedCount={query.rows.length}
      />
      <LoadMoreButton
        hasMore={query.hasNextPage}
        loading={query.isFetchingNextPage}
        onLoadMore={query.loadMore}
        className="mx-3 mt-2"
      />
    </div>
  )
}
