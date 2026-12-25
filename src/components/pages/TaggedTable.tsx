/**
 * TaggedTable — what a tag with fields is on, as a table with those fields as
 * columns: the tagged pages, and the tagged blocks that hold a value in one of
 * them. Every cell edits its value in place, as in a query's table. A tag that
 * others nest under has a switch that lists what carries those too.
 *
 * Newest first until a heading sorts. A page made in the last row stands right
 * above it until then, wherever the rows read from the backend have it.
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useCallback, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { AddTagField } from '@/components/pages/AddTagField'
import { NewTaggedPage } from '@/components/pages/NewTaggedPage'
import { useHasNestedTags, useNestedRowsWrite } from '@/components/pages/use-tag-fields'
import { TAGGED_ITEMS_KEY, useTaggedRows } from '@/components/pages/use-tagged-rows'
import { SortPartialNotice } from '@/components/query/QueryResult'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import { namedColumn } from '@/components/query/use-query-table-columns'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useQuerySorting } from '@/hooks/useQuerySorting'
import { isNotFound, unwrap } from '@/lib/app-error'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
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
  /** Whether it lists what carries a tag nested under this one too. */
  nested: boolean
  onNavigateToPage: NavigateToPageFn | undefined
}

export function TaggedTable({
  tagId,
  tagName,
  keys,
  nested,
  onNavigateToPage,
}: TaggedTableProps): React.ReactElement {
  const { t } = useTranslation()
  const query = useTaggedRows(tagId, { kind: 'table', keys }, nested)
  const hasNested = useHasNestedTags(tagName)
  const [madeIds, setMadeIds] = useState<string[]>([])
  // The ones made since the last sort, which stand last.
  const [lastIds, setLastIds] = useState<string[]>([])
  const { made, failed: madeFailed, refetch: readMade } = useMadePages(tagId, madeIds)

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
  // edited, so the rows stand still until its editor is gone. The focus goes
  // with a row that leaves; the next Tab goes on from its place.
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
  const untitled = t('common.untitled')
  const { pageTitles } = query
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

  // The switch comes with the table, not above it once it is there.
  if (query.isPending || hasNested === undefined) return <LoadingSkeleton count={3} height="h-10" />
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
    <div className="-mx-3" data-testid="tagged-table">
      {error && <div className="mx-3 mb-2">{error}</div>}
      {hasNested && <NestedSwitch tagId={tagId} nested={nested} />}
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

/** The switch, on a tag that others nest under. */
function NestedSwitch({
  tagId,
  nested,
}: Pick<TaggedTableProps, 'tagId' | 'nested'>): React.ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const write = useNestedRowsWrite(tagId)
  // What was last asked for, until it is written: a press meanwhile turns that round.
  const [asked, setAsked] = useState<boolean | null>(null)
  const last = useRef(Promise.resolve())
  const change = (on: boolean): void => {
    setAsked(on)
    const done: Promise<void> = last.current
      .then(() => write(on))
      .then(() => {
        if (last.current === done) setAsked(null)
      })
    last.current = done
  }
  return (
    <div className="mx-3 mb-2 flex items-center gap-2">
      <Switch id={id} checked={asked ?? nested} onCheckedChange={change} />
      <Label htmlFor={id}>{t('taggedItems.includeNested')}</Label>
    </div>
  )
}
