/**
 * TaggedTable — what a tag with fields is on, as a table with those fields as
 * columns: the tagged pages, and the tagged blocks that hold a value in one of
 * them. Every cell edits its value in place, as in a query's table. A tag that
 * others nest under has a switch that lists what carries those too.
 *
 * Newest first until a heading sorts; the tag keeps that, what the headings
 * filter by, the switch, and the columns' order and which are hidden. A page
 * made in the last row stands right above it until the next sort or filter,
 * wherever the rows read from the backend have it, or whether they do.
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Trash2, X } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import type { TargetMenuItem } from '@/components/common/NewTabTarget'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { AddTagField } from '@/components/pages/AddTagField'
import { NewTaggedPage } from '@/components/pages/NewTaggedPage'
import { PaneWideBox } from '@/components/pages/PaneWideBox'
import { useHasNestedTags } from '@/components/pages/use-tag-fields'
import { shownKeys, useTagTable, withColumns } from '@/components/pages/use-tag-table'
import { TAGGED_ITEMS_KEY, useTaggedRows } from '@/components/pages/use-tagged-rows'
import { ColumnFilterChips } from '@/components/query/ColumnFilterChips'
import { QueryColumnPicker } from '@/components/query/QueryColumnPicker'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import { useHeldWhileEditing } from '@/components/query/use-held-while-editing'
import { namedColumn } from '@/components/query/use-query-table-columns'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { untagBlock } from '@/hooks/block-value-write'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { usePageDeleteAction } from '@/hooks/usePageDeleteAction'
import { isNotFound, unwrap } from '@/lib/app-error'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { addColumnFilter, type ColumnFilter } from '@/lib/column-filter'
import { displayPageTitle } from '@/lib/date-utils'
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
  const { filters, nested } = table
  const hasNested = useHasNestedTags(tagName)
  const switchId = useId()
  // A property taken off the tag has no heading left to say it sorts.
  const sort = useMemo(
    () =>
      table.sort.filter(({ source }) => source.type !== 'Property' || keys.includes(source.key)),
    [table.sort, keys],
  )
  const query = useTaggedRows(tagId, { kind: 'table', keys, sort, filters, nested })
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

  const [shown, setEditing] = useHeldWhileEditing(rows)
  const customProps = useMemo(() => buildCustomPropsMap(properties), [properties])
  const columns = useMemo(
    () => shownKeys(keys, table).map((key) => namedColumn(key, t)),
    [keys, table, t],
  )
  const setFilters = (next: ColumnFilter[]) => {
    setMadeIds([])
    setTable({ ...table, filters: next })
  }
  const setColumns = (chosen: string[] | null) => setTable(withColumns(table, keys, chosen))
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

  const { requestDelete, confirmDialogProps } = usePageDeleteAction()
  const reread = () => void queryClient.invalidateQueries({ queryKey: TAGGED_ITEMS_KEY })
  const removeTag = async (row: BlockRow, title: string) => {
    const done = t('taggedItems.tagRemoved', { name: tagName, title })
    if (await untagBlock(row, tagId, tagName, done)) onTagged(row.id, false)
  }
  const pageItems = (row: BlockRow): TargetMenuItem[] => {
    if (row.block_type !== 'page') return []
    const name = row.content || untitled
    const remove = {
      icon: <X />,
      label: t('taggedItems.removeTag', { name: tagName }),
      onSelect: () => void removeTag(row, displayPageTitle(name)),
    }
    const trash = {
      icon: <Trash2 />,
      destructive: true,
      label: t('action.delete'),
      onSelect: () => requestDelete(row.id, name, { onDeleted: reread, onRestored: reread }),
    }
    // Among what nested tags are on, a page may not have this one.
    return nested ? [trash] : [remove, trash]
  }

  // The switch comes with the table, not above it once it is there.
  const pending = query.isPending || hasNested === undefined
  // The tag's first field brings in the table, over the section the field was picked in.
  useEffect(() => {
    if (pending) return
    const fields = document.activeElement?.closest('[data-testid="tag-properties"]')
    fields?.scrollIntoView({ block: 'nearest' })
  }, [pending])
  if (pending) return <LoadingSkeleton count={3} height="h-10" />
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
      {hasNested && (
        <div className="mx-3 mb-2 flex items-center gap-2 coarse:min-h-(--touch-target)">
          <Switch
            id={switchId}
            checked={nested}
            onCheckedChange={(on) => setTable({ ...table, nested: on })}
          />
          <Label htmlFor={switchId}>{t('taggedItems.includeNested')}</Label>
        </div>
      )}
      <ColumnFilterChips filters={filters} onChange={setFilters} className="mx-3 mb-2" />
      <PaneWideBox>
        <QueryResultTable
          roomy
          results={shown}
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
          rowItems={pageItems}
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
          lastRow={
            <>
              {filters.length > 0 && shown.length === 0 && !query.isPlaceholderData && (
                <p className="px-3 py-2 text-sm text-muted-foreground">
                  {t('taggedItems.noneMatch')}
                </p>
              )}
              <NewTaggedPage tagId={tagId} tagName={tagName} onTagged={onTagged} />
            </>
          }
        />
      </PaneWideBox>
      <LoadMoreButton
        hasMore={query.hasNextPage}
        loading={query.isFetchingNextPage}
        onLoadMore={query.loadMore}
        className="mx-3 mt-2"
        loadedCount={query.rows.length}
        totalCount={query.total}
      />
      <ConfirmDialog {...confirmDialogProps} />
    </div>
  )
}
