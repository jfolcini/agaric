/**
 * TaggedTable — what a tag with fields is on, as a table with those fields as
 * columns: the tagged pages, and the tagged blocks that hold a value in one of
 * them. Every cell edits its value in place, as in a query's table.
 *
 * Newest first until a heading sorts; the tag keeps that, what the headings
 * filter by, and the columns' order and which are hidden. A page made in the
 * last row stands right above it until the next sort or filter, wherever the
 * rows read from the backend have it, or whether they do.
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { AddTagField } from '@/components/pages/AddTagField'
import { NewTaggedPage } from '@/components/pages/NewTaggedPage'
import { shownKeys, useTagTable, withColumns } from '@/components/pages/use-tag-table'
import { TAGGED_ITEMS_KEY, useTaggedRows } from '@/components/pages/use-tagged-rows'
import { ColumnFilterChips } from '@/components/query/ColumnFilterChips'
import { QueryColumnPicker } from '@/components/query/QueryColumnPicker'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import { namedColumn } from '@/components/query/use-query-table-columns'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { isNotFound, unwrap } from '@/lib/app-error'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { addColumnFilter, type ColumnFilter } from '@/lib/column-filter'
import { logger } from '@/lib/logger'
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
function useMadePages(tagId: string, ids: string[]) {
  const { data, isError, refetch } = useQuery(
    {
      queryKey: [...TAGGED_ITEMS_KEY, 'made', tagId, ids],
      enabled: ids.length > 0,
      queryFn: async (): Promise<Rows> => {
        try {
          const [rows, properties] = await Promise.all([
            Promise.all(ids.map(activeRow)),
            commands.getBatchProperties(ids).then(unwrap),
          ])
          return { rows: rows.flat(), properties }
        } catch (err) {
          logger.error('TaggedTable', 'failed to load the pages tagged here', { tagId }, err)
          throw err
        }
      },
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  // With none left, `keepPreviousData` still holds the one just undone.
  const made = (ids.length > 0 && data) || NO_ROWS
  return { made, failed: isError, refetch }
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
  const [table, setTable] = useTagTable(tagId)
  const { sort, filters } = table
  const query = useTaggedRows(tagId, { kind: 'table', keys, sort, filters })
  // The ones made since the last sort or filter, which stand last.
  const [madeIds, setMadeIds] = useState<string[]>([])
  const { made, failed: madeFailed, refetch: readMade } = useMadePages(tagId, madeIds)

  const { rows, properties } = useMemo(() => {
    const byId = new Map([...query.rows, ...made.rows].map((row) => [row.id, row]))
    const last = madeIds.flatMap((id) => byId.get(id) ?? [])
    return {
      rows: [...query.rows.filter((row) => !madeIds.includes(row.id)), ...last],
      properties: { ...made.properties, ...query.properties },
    }
  }, [made, madeIds, query.rows, query.properties])

  // A row can leave the table, or move in it, by the write of the cell being
  // edited, so the rows stand still until its editor is gone. The focus goes
  // with a row that leaves; the next Tab goes on from its place.
  const [editing, setEditing] = useState(false)
  const [held, setHeld] = useState(rows)
  if (!editing && held !== rows) setHeld(rows)

  const customProps = useMemo(() => buildCustomPropsMap(properties), [properties])
  const columns = useMemo(
    () => shownKeys(keys, table).map((key) => namedColumn(key, t)),
    [keys, table, t],
  )
  const setFilters = (next: ColumnFilter[]) => {
    setMadeIds([])
    setTable({ ...table, filters: next })
  }
  const setColumns = (shown: string[] | null) => setTable(withColumns(table, keys, shown))
  const untitled = t('common.untitled')
  const { pageTitles } = query
  const { handleBlockClick } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: untitled,
  })
  const onTagged = useCallback((pageId: string, tagged: boolean) => {
    setMadeIds((ids) => [...ids.filter((id) => id !== pageId), ...(tagged ? [pageId] : [])])
  }, [])

  if (query.isPending) return <LoadingSkeleton count={3} height="h-10" />
  const failed = query.isError && !query.isFetching
  const error = (failed || madeFailed) && (
    <ListErrorState
      error={t('taggedItems.loadFailed')}
      onRetry={() => {
        if (failed) void query.refetch()
        if (madeFailed) void readMade()
      }}
    />
  )
  if (error && query.data === undefined) return error
  return (
    // Hung by a cell's `px-3`, so the titles start under the page's own.
    <div className="-mx-3" data-testid="tagged-table" data-filtered-table>
      {error && <div className="mx-3 mb-2">{error}</div>}
      <ColumnFilterChips filters={filters} onChange={setFilters} className="mx-3 mb-2" />
      <QueryResultTable
        roomy
        results={editing ? held : rows}
        columns={[{ key: 'content', label: t('taggedItems.title') }, ...columns]}
        pageTitles={pageTitles}
        sort={sort}
        onSort={(next) => {
          setMadeIds([])
          setTable({ ...table, sort: next })
        }}
        onColumns={setColumns}
        onFilter={(added) => setFilters(addColumnFilter(filters, added))}
        onOpen={(row) => {
          if (row.block_type === 'page') onNavigateToPage?.(row.id, row.content || untitled)
          else handleBlockClick(row)
        }}
        customProps={customProps}
        propertyRows={properties}
        onEditing={setEditing}
        headEnd={
          <div className="flex items-center">
            <AddTagField tagId={tagId} iconOnly />
            <QueryColumnPicker
              columns={columns}
              pickable={keys.map((key) => namedColumn(key, t))}
              named={table.order.length > 0 || table.hidden.length > 0}
              automaticLabel={t('taggedItems.columnsOfTag')}
              onChange={setColumns}
            />
          </div>
        }
        lastRow={<NewTaggedPage tagId={tagId} tagName={tagName} onTagged={onTagged} />}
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
