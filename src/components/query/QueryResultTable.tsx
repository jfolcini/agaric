import type React from 'react'
import { useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import type { TargetMenuItem } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { priorityLabel } from '@/components/editor/PriorityBadge'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { PageLink } from '@/components/pages/PageLink'
import {
  ColumnDrag,
  ColumnHeadings,
  columnKey,
  type TableColumn,
} from '@/components/query/ColumnHeadings'
import { QueryCheckboxCell } from '@/components/query/QueryCheckboxCell'
import {
  QueryResultRowContent,
  useRefTitleResolver,
} from '@/components/query/QueryResultRowContent'
import { QueryResultTarget } from '@/components/query/QueryResultTarget'
import {
  QUERY_CELL_PRESS_CLASS,
  QUERY_VALUE_CLASS,
  QueryTableCell,
} from '@/components/query/QueryTableCell'
import { SCROLL_ONLY_WHEN_WIDER, ScrollArea } from '@/components/ui/scroll-area'
import { setRowTaskState } from '@/hooks/block-value-write'
import { usePressedRows } from '@/hooks/pressed-rows'
import { useKeepListFocus } from '@/hooks/useListKeyboardNavigation'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import type { BlockRow, PropertyDefinition, PropertyRow, SortKey } from '@/lib/bindings'
import type { ColumnFilter } from '@/lib/column-filter'
import { formatCompactDatetime } from '@/lib/datetime-value'
import { isExcludedColumnKey } from '@/lib/query-result-columns'
import { handleBlockNavigation, resolveBlockDisplay } from '@/lib/query-result-utils'
import { cn } from '@/lib/utils'

export interface QueryResultTableProps {
  /** The block results to render in the table in the order of the query. */
  results: BlockRow[]
  /** Column definitions to display. */
  columns: TableColumn[]
  /** Map of parent page IDs to their resolved titles. */
  pageTitles: Map<string, string>
  /** What the results are sorted by. */
  sort: readonly SortKey[]
  /**
   * Told the sort a press on a heading asks for; with `Shift` the heading joins the others.
   * Absent, the headings do not sort.
   */
  onSort?: ((sort: SortKey[]) => void) | undefined
  /**
   * Told the property keys of the columns after the title, in order, when one is moved or hidden.
   * Absent, they stay as they are.
   */
  onColumns?: ((keys: string[]) => void) | undefined
  /** Told the filter a heading's menu made. Absent, the headings do not filter. */
  onFilter?: ((filter: ColumnFilter) => void) | undefined
  /** Navigate to a block's parent page. */
  onNavigate?: ((pageId: string) => void) | undefined
  /** Resolve block title by ID. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** Per-block custom-property values (blockId → key → display value), used to
   * fill custom-property columns. Defaults to empty. */
  customProps?: Map<string, Map<string, string>> | undefined
  /** Per-block property rows as stored, which a custom-property cell edits. */
  propertyRows?: Record<string, PropertyRow[]> | undefined
  /** A page's own table: larger text and taller rows than inside a block. */
  roomy?: boolean | undefined
  /** Open a row from its title, instead of `onNavigate` with the row's page. */
  onOpen?: ((block: BlockRow) => void) | undefined
  /** What the menu of a row's title offers beside what every result's does. */
  rowItems?: ((block: BlockRow) => TargetMenuItem[]) | undefined
  /** Told when a cell's editor opens and when it is gone. Stable. */
  onEditing?: ((editing: boolean) => void) | undefined
  /** Stands after the last heading. */
  headEnd?: React.ReactNode
  /** Stands below the last row, over the table's whole width. */
  lastRow?: React.ReactNode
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

/** A cell's value as the rest of the app writes it: "Feb 14", "Feb 14 09:30", "P1". */
function shownValue(value: string, prop: PropertyRow, def: PropertyDefinition | undefined): string {
  if (prop.value_date !== null) return formatCompactDatetime(prop.value_date)
  if (prop.value_list && (def?.value_type === 'date' || def?.value_type === 'datetime')) {
    return prop.value_list.map((item) => formatCompactDatetime(String(item))).join(', ')
  }
  return prop.key === 'priority' && value !== '' ? priorityLabel(value) : value
}

export function QueryResultTable({
  results,
  columns,
  pageTitles,
  sort,
  onSort,
  onColumns,
  onFilter,
  onNavigate,
  resolveBlockTitle,
  customProps,
  propertyRows,
  roomy = false,
  onOpen,
  rowItems,
  onEditing,
  headEnd,
  lastRow,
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
  const tableRef = useRef<HTMLTableElement>(null)
  useKeepListFocus(tableRef)
  const pressed = usePressedRows()
  const rows = results.map((block) => ({
    block: { ...block, ...pressed.get(block.id) },
    ...resolveBlockDisplay(block, pageTitles, resolveBlockTitle, resolveRefTitle),
  }))
  // A page in the results has no page above it to name.
  const pageOf = ({ block, pageTitle }: (typeof rows)[number]) =>
    pageTitle && block.parent_id && block.page_id ? { id: block.page_id, title: pageTitle } : null
  const showPage = rows.some((row) => pageOf(row) !== null)
  /** A number stands at the right of its column, where its digits line up with the others'. */
  const isNumber = (col: TableColumn): boolean => {
    const def = defs?.get(columnKey(col))
    return def?.value_type === 'number' && !def.multiple
  }
  const cellClass = cn('px-3 py-1.5 coarse:h-(--touch-target)', roomy && 'h-10')
  return (
    <ColumnDrag columns={columns.slice(1)} onColumns={onColumns}>
      <ScrollArea
        orientation="horizontal"
        className="w-full"
        // A cell the focus reaches scrolls clear of the titles.
        viewportClassName="scroll-ps-[min(44cqw,22rem)]"
        viewportProps={SCROLL_ONLY_WHEN_WIDER}
      >
        <table ref={tableRef} className={cn('w-full', roomy ? 'text-sm' : 'text-xs')}>
          <thead>
            <tr className="whitespace-nowrap border-b border-muted-foreground/20">
              <ColumnHeadings
                columns={columns}
                isNumber={isNumber}
                sort={sort}
                onSort={onSort}
                onColumns={onColumns}
                onFilter={onFilter}
              />
              {showPage && (
                <th className="px-3 py-1.5 text-left font-medium text-muted-foreground">
                  {t('query.column.page')}
                </th>
              )}
              {headEnd && <th className="w-px px-1">{headEnd}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => {
              const { block, title, displayMarkdown } = row
              const page = pageOf(row)
              return (
                <tr
                  key={block.id}
                  data-query-result
                  className="hover:bg-muted/40 transition-colors"
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={cn(
                        cellClass,
                        isNumber(col) && 'text-right [&_:is(button,input)]:text-right',
                        col.key === 'content'
                          ? 'table-title-column'
                          : 'relative transition-colors hover:has-[button:hover]:bg-muted/60',
                      )}
                    >
                      {col.key === 'content' ? (
                        // The column asks for less than half the room the table has (its
                        // `@container`'s), to leave some for the values, and for 22rem at
                        // most. A table with room left gives it more: at layout the
                        // minimum wins. The checkbox stays above the title's press area.
                        <div className="flex min-w-full max-w-[calc(min(44cqw,22rem)-1.5rem)] items-center gap-2 [&>.task-marker]:z-1">
                          {block.todo_state && (
                            <TaskMarkerButton
                              blockId={block.id}
                              textId={`${tableId}${block.id}`}
                              todoState={block.todo_state}
                              onSetTodo={(_, state) => setRowTaskState(block, state)}
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <QueryResultTarget
                              block={block}
                              pageTitle={row.pageTitle ?? title}
                              items={rowItems?.(block)}
                            >
                              <button
                                type="button"
                                id={`${tableId}${block.id}`}
                                className={cn(
                                  QUERY_CELL_PRESS_CLASS,
                                  'focus-ring-visible block max-w-full rounded-sm text-left font-note hover:underline',
                                )}
                                // See `resolveBlockDisplay` for why this string is
                                // safe as a name.
                                aria-label={title}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  if (onOpen) onOpen(block)
                                  else handleBlockNavigation(block, onNavigate)
                                }}
                              >
                                {/* Inside, for a clipped button would clip its press area too. */}
                                <span
                                  className={roomy ? 'line-clamp-2 break-words' : 'block truncate'}
                                >
                                  <PageIcon pageId={block.id} className="me-1 align-[-1px]" />
                                  {displayMarkdown !== null ? (
                                    <QueryResultRowContent content={displayMarkdown} />
                                  ) : (
                                    title
                                  )}
                                </span>
                              </button>
                            </QueryResultTarget>
                          </div>
                        </div>
                      ) : (
                        <ValueCell
                          block={block}
                          col={col}
                          value={
                            (col.propKey
                              ? customProps?.get(block.id)?.get(col.propKey)
                              : (block[col.key as keyof BlockRow] as string)) || ''
                          }
                          prop={cellProperty(block, col, propertyRows)}
                          defs={defs}
                          onEditing={onEditing}
                        />
                      )}
                    </td>
                  ))}
                  {showPage && (
                    <td className={cn(cellClass, 'text-muted-foreground truncate max-w-[120px]')}>
                      {page && <PageLink pageId={page.id} title={page.title} />}
                    </td>
                  )}
                  {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- an empty cell under `headEnd`, which completes the row's hover; not a control */}
                  {headEnd && <td />}
                </tr>
              )
            })}
            {lastRow && (
              <tr>
                <td colSpan={columns.length + (showPage ? 1 : 0) + (headEnd ? 1 : 0)}>
                  {/* As wide as the table's box, and still while the columns scroll. */}
                  <div className="sticky left-0 max-w-[100cqw]">{lastRow}</div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollArea>
    </ColumnDrag>
  )
}

/** A value cell: editable once the definitions are read, unless the app owns the key. */
function ValueCell({
  block,
  col,
  value,
  prop,
  defs,
  onEditing,
}: {
  block: BlockRow
  col: TableColumn
  value: string
  prop: PropertyRow
  defs: ReturnType<typeof useSpacePropertyDefs>
  onEditing: QueryResultTableProps['onEditing']
}): React.ReactElement {
  const def = defs?.get(prop.key)
  const display = shownValue(value, prop, def)
  // A named column can be any key; the app's own (`created_at`, `space`) are not the user's to set.
  if (defs === undefined || (col.propKey !== undefined && isExcludedColumnKey(col.propKey))) {
    return (
      <span className={cn('text-muted-foreground', QUERY_VALUE_CLASS)}>{display || '\u2014'}</span>
    )
  }
  if (def?.value_type === 'boolean' && !def.multiple) {
    return <QueryCheckboxCell block={block} label={col.label} prop={prop} />
  }
  return (
    <QueryTableCell
      block={block}
      label={col.label}
      prop={prop}
      def={def}
      display={display}
      onEditing={onEditing}
    />
  )
}
