import { ArrowDown, ArrowUp } from 'lucide-react'
import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { PageLink } from '@/components/pages/PageLink'
import {
  QueryResultRowContent,
  useRefTitleResolver,
} from '@/components/query/QueryResultRowContent'
import { QUERY_VALUE_CLASS, QueryTableCell } from '@/components/query/QueryTableCell'
import { SCROLL_ONLY_WHEN_WIDER, ScrollArea } from '@/components/ui/scroll-area'
import { setRowTaskState } from '@/hooks/block-value-write'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { isExcludedColumnKey } from '@/lib/query-result-columns'
import { handleBlockNavigation, resolveBlockDisplay } from '@/lib/query-result-utils'
import { cn } from '@/lib/utils'

/** Column definition for table mode. */
export interface TableColumn {
  key: string
  label: string
  /** When set, this is a custom-property column whose cell value is read from
   * the `customProps` side map under this key (rather than off `BlockRow`). */
  propKey?: string
}

export type SortDirection = 'asc' | 'desc'

export interface QueryResultTableProps {
  /** The block results to render in the table (already sorted). */
  results: BlockRow[]
  /** Column definitions to display. */
  columns: TableColumn[]
  /** Map of parent page IDs to their resolved titles. */
  pageTitles: Map<string, string>
  /** Currently sorted column key (null if unsorted). */
  sortKey: string | null
  /** Current sort direction. */
  sortDir: SortDirection
  /** Callback when a column header is clicked for sorting. */
  onColumnSort: (key: string) => void
  /** Navigate to a block's parent page. */
  onNavigate?: ((pageId: string) => void) | undefined
  /** Resolve block title by ID. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** Per-block custom-property values (blockId → key → display value), used to
   * fill custom-property columns. Defaults to empty. */
  customProps?: Map<string, Map<string, string>> | undefined
  /** Per-block property rows as stored, which a custom-property cell edits. */
  propertyRows?: Record<string, PropertyRow[]> | undefined
  /**
   * `true` when more pages of the result set remain unloaded.
   * The sort is client-side over `results` (see `useQuerySorting`, which has no
   * pagination notion), so while this is set a header click does NOT sort the
   * column: it sorts the loaded prefix. Reflected in each header's accessible
   * name so a screen-reader user is not told "Sort by Priority" for an
   * operation that cannot see rows 51+.
   */
  partial?: boolean | undefined
}

const DATE_COLUMNS: ReadonlySet<string> = new Set(['due_date', 'scheduled_date'])

/** The cell's value as a property row: the block's own field, or its stored row. */
function cellProperty(
  block: BlockRow,
  col: TableColumn,
  propertyRows: Record<string, PropertyRow[]> | undefined,
): PropertyRow {
  const key = col.propKey ?? col.key
  const empty: PropertyRow = {
    key,
    value_text: null,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  }
  if (col.propKey) return propertyRows?.[block.id]?.find((row) => row.key === key) ?? empty
  const value = block[col.key as keyof BlockRow] as string | null
  return DATE_COLUMNS.has(key) ? { ...empty, value_date: value } : { ...empty, value_text: value }
}

export function QueryResultTable({
  results,
  columns,
  pageTitles,
  sortKey,
  sortDir,
  onColumnSort,
  onNavigate,
  resolveBlockTitle,
  customProps,
  propertyRows,
  partial = false,
}: QueryResultTableProps): React.ReactElement {
  const { t } = useTranslation()
  // A cell edits through its key's definition, so none does until they are read.
  const defs = useSpacePropertyDefs()
  // See `QueryResultList`: the cell's accessible name substitutes
  // inline references through the CHIP's resolver, so a caller that renders
  // this table without the optional `resolveBlockTitle` prop still names the
  // cell after what the cell shows.
  const resolveRefTitle = useRefTitleResolver()
  const tableId = useId()
  const rows = results.map((block) => ({
    block,
    ...resolveBlockDisplay(block, pageTitles, resolveBlockTitle, resolveRefTitle),
  }))
  // A page in the results has no page above it to name.
  const pageOf = ({ block, pageTitle }: (typeof rows)[number]) =>
    pageTitle && block.parent_id && block.page_id ? { id: block.page_id, title: pageTitle } : null
  const showPage = rows.some((row) => pageOf(row) !== null)
  return (
    <ScrollArea orientation="horizontal" className="w-full" viewportProps={SCROLL_ONLY_WHEN_WIDER}>
      <table className="w-full text-xs">
        <thead>
          <tr className="whitespace-nowrap border-b border-muted-foreground/20">
            {columns.map((col) => (
              <th
                key={col.key}
                className="text-left font-medium text-muted-foreground"
                aria-sort={
                  sortKey === col.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
                }
              >
                <button
                  type="button"
                  className="touch-target flex w-full items-center gap-1 px-3 py-1.5 text-left select-none hover:bg-muted/40 transition-colors focus-ring-visible"
                  aria-label={
                    partial
                      ? t('queryResult.sortByPartial', { column: col.label })
                      : t('queryResult.sortBy', { column: col.label })
                  }
                  onClick={() => onColumnSort(col.key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onColumnSort(col.key)
                    }
                  }}
                >
                  {col.label}
                  {sortKey === col.key &&
                    (sortDir === 'asc' ? (
                      <ArrowUp className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <ArrowDown className="h-2.5 w-2.5" aria-hidden="true" />
                    ))}
                </button>
              </th>
            ))}
            {showPage && (
              <th className="px-3 py-1.5 text-left font-medium text-muted-foreground">
                {t('query.column.page')}
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => {
            const { block, title, displayMarkdown } = row
            const page = pageOf(row)
            return (
              <tr key={block.id} className="hover:bg-muted/40 transition-colors">
                {columns.map((col) => (
                  <td key={col.key} className="relative px-3 py-1.5 coarse:py-3">
                    {col.key === 'content' ? (
                      <div className="flex items-center gap-2">
                        {block.todo_state && (
                          <TaskMarkerButton
                            blockId={block.id}
                            textId={`${tableId}${block.id}`}
                            todoState={block.todo_state}
                            onSetTodo={(_, state) => setRowTaskState(block, state)}
                          />
                        )}
                        <button
                          type="button"
                          id={`${tableId}${block.id}`}
                          className="block max-w-[300px] truncate text-left font-note hover:underline"
                          // See `resolveBlockDisplay` for why this string is
                          // safe as a name.
                          aria-label={title}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleBlockNavigation(block, onNavigate)
                          }}
                        >
                          {displayMarkdown !== null ? (
                            <QueryResultRowContent content={displayMarkdown} />
                          ) : (
                            title
                          )}
                        </button>
                      </div>
                    ) : (
                      <ValueCell
                        block={block}
                        col={col}
                        display={
                          (col.propKey
                            ? customProps?.get(block.id)?.get(col.propKey)
                            : (block[col.key as keyof BlockRow] as string)) || ''
                        }
                        prop={cellProperty(block, col, propertyRows)}
                        defs={defs}
                      />
                    )}
                  </td>
                ))}
                {showPage && (
                  <td className="px-3 py-1.5 coarse:py-3 text-muted-foreground truncate max-w-[120px]">
                    {page && <PageLink pageId={page.id} title={page.title} />}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </ScrollArea>
  )
}

/** A value cell: editable once the definitions are read, unless the app owns the key. */
function ValueCell({
  block,
  col,
  display,
  prop,
  defs,
}: {
  block: BlockRow
  col: TableColumn
  display: string
  prop: PropertyRow
  defs: ReturnType<typeof useSpacePropertyDefs>
}): React.ReactElement {
  // A named column can be any key; the app's own (`created_at`, `space`) are not the user's to set.
  if (defs === undefined || (col.propKey !== undefined && isExcludedColumnKey(col.propKey))) {
    return (
      <span className={cn('text-muted-foreground', QUERY_VALUE_CLASS)}>{display || '\u2014'}</span>
    )
  }
  return (
    <QueryTableCell
      block={block}
      label={col.label}
      prop={prop}
      def={defs.get(prop.key)}
      display={display}
    />
  )
}
