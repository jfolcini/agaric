/**
 * An advanced query's results as the table query blocks and tags have: a
 * property a column, headings that sort, filter, move and hide, and cells that
 * edit.
 */

import { SearchX } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { QueryColumnPicker } from '@/components/query/QueryColumnPicker'
import { QueryResultTable, type QueryResultTableProps } from '@/components/query/QueryResultTable'
import { useHeldWhileEditing } from '@/components/query/use-held-while-editing'
import { useQueryTableColumns } from '@/components/query/use-query-table-columns'
import { useRowProperties } from '@/components/query/use-row-properties'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { listCardVariants } from '@/components/ui/list-item'
import type { ColumnFilter } from '@/lib/column-filter'

export interface ResultTableProps extends Pick<
  QueryResultTableProps,
  'results' | 'pageTitles' | 'sort' | 'onSort' | 'onFilter' | 'onNavigate'
> {
  /** When `results` were last read. */
  updatedAt: number
  loading: boolean
  /** What the query matches, which the columns it derives go by. */
  matches: string
  /** The property keys chosen as columns, or `null` to derive them. */
  chosen: string[] | null
  filters: readonly ColumnFilter[]
  /** Told the chosen columns, and the ones that were shown and are not any more. */
  onColumns: (keys: string[] | null, hidden: string[]) => void
}

export function ResultTable({
  results,
  updatedAt,
  loading,
  matches,
  chosen,
  filters,
  onColumns,
  ...table
}: ResultTableProps): React.ReactElement {
  const { t } = useTranslation()
  const [rows, setEditing] = useHeldWhileEditing(results)
  // The found ones too: they show as soon as a cell's editor lets go of the held.
  const { propertyRows, customProps, readAt, reading } = useRowProperties(
    [...rows, ...results],
    true,
    updatedAt,
  )
  // The columns of the query before stand until this one's rows and their properties have come.
  const [answered, setAnswered] = useState(matches)
  const isRead = !loading && (results.length === 0 || readAt === updatedAt)
  if (isRead && answered !== matches) setAnswered(matches)
  const { columns, picker } = useQueryTableColumns({
    chosen,
    filters,
    matches: answered,
    results: rows,
    customProps,
    onChange: onColumns,
  })
  if (reading)
    return <LoadingSkeleton count={3} height="h-10" ariaLabel={t('advancedQuery.searching')} />
  return (
    <div
      className={listCardVariants({ className: '@container [--table-ground:var(--card)]' })}
      data-testid="advanced-query-table"
    >
      <QueryResultTable
        roomy
        {...table}
        results={rows}
        columns={columns}
        onColumns={picker.onChange}
        customProps={customProps}
        propertyRows={propertyRows}
        onEditing={setEditing}
        headEnd={<QueryColumnPicker {...picker} />}
        lastRow={
          rows.length === 0 &&
          !loading && <EmptyState icon={SearchX} message={t('advancedQuery.noResults')} compact />
        }
      />
    </div>
  )
}
