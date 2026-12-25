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
import { useQueryTableColumns } from '@/components/query/use-query-table-columns'
import { useRowProperties } from '@/components/query/use-row-properties'
import { listCardVariants } from '@/components/ui/list-item'
import type { ColumnFilter } from '@/lib/column-filter'

export interface ResultTableProps extends Pick<
  QueryResultTableProps,
  'results' | 'pageTitles' | 'sort' | 'onSort' | 'onFilter' | 'onNavigate'
> {
  /** When `results` were last read. */
  updatedAt: number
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
  matches,
  chosen,
  filters,
  onColumns,
  ...table
}: ResultTableProps): React.ReactElement {
  const { t } = useTranslation()
  // A cell's write can take its row out of the results, so the rows stand
  // still until its editor is gone, as on a tag's page.
  const [editing, setEditing] = useState(false)
  const [held, setHeld] = useState(results)
  if (!editing && held !== results) setHeld(results)
  const rows = editing ? held : results
  const { propertyRows, customProps } = useRowProperties(rows, true, updatedAt)
  const { columns, picker } = useQueryTableColumns({
    chosen,
    filters,
    matches,
    results: rows,
    customProps,
    onChange: onColumns,
  })
  return (
    <div className={listCardVariants()} data-testid="advanced-query-table">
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
          rows.length === 0 && (
            <EmptyState icon={SearchX} message={t('advancedQuery.noResults')} compact />
          )
        }
      />
    </div>
  )
}
