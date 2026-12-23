import { useCallback, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { columnSortValue } from '@/lib/query-result-columns'
import { useResolveStore } from '@/stores/resolve'

export type SortDirection = 'asc' | 'desc'

/** Compare two block values for sorting. */
export function compareValues(
  a: string | number | null,
  b: string | number | null,
  dir: SortDirection,
): number {
  if (a == null && b == null) return 0
  if (a == null) return dir === 'asc' ? 1 : -1
  if (b == null) return dir === 'asc' ? -1 : 1
  const cmp =
    typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))
  return dir === 'asc' ? cmp : -cmp
}

interface UseQuerySortingOptions {
  results: BlockRow[]
  /** The blocks' property rows, which the property columns sort by. */
  propertyRows?: Record<string, PropertyRow[]> | undefined
}

interface UseQuerySortingResult {
  sortedResults: BlockRow[]
  sortKey: string | null
  sortDir: SortDirection
  handleColumnSort: (key: string) => void
}

const NO_VALUES: (string | number | null)[] = []
const NO_PROPERTIES: Record<string, PropertyRow[]> = {}

export function useQuerySorting(options: UseQuerySortingOptions): UseQuerySortingResult {
  const { results, propertyRows = NO_PROPERTIES } = options
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<SortDirection>('asc')

  // Read through the resolve store: a page value sorts by its title, which can
  // arrive or change after the row.
  const sortValues = useResolveStore(
    useShallow((s) =>
      sortKey === null
        ? NO_VALUES
        : results.map((row) =>
            columnSortValue(row, sortKey, propertyRows, (id) =>
              s.has(id) ? s.resolveTitle(id) : id,
            ),
          ),
    ),
  )

  const sortedResults = useMemo(() => {
    if (sortKey === null) return results
    return results
      .map((row, i) => ({ row, value: sortValues[i] ?? null }))
      .toSorted((a, b) => compareValues(a.value, b.value, sortDir))
      .map((entry) => entry.row)
  }, [results, sortKey, sortDir, sortValues])

  const handleColumnSort = useCallback((key: string) => {
    setSortKey((prev) => {
      if (prev === key) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
        return key
      }
      setSortDir('asc')
      return key
    })
  }, [])

  return { sortedResults, sortKey, sortDir, handleColumnSort }
}
