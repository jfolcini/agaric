/** *Select all* on a list that is read page by page: it reads what is left of the list, then selects. */

import { useCallback, useEffect, useState } from 'react'

interface UseSelectAllParams {
  /** Names the list on screen, its space, sort and filters: another one drops a *Select all* under way. */
  basis: string
  hasMore: boolean
  loading: boolean
  isError: boolean
  loadMore: () => void
  /** Selects the rows read so far. */
  selectAll: () => void
  clearSelection: () => void
}

interface UseSelectAllReturn {
  selectAll: () => void
  /** Clears the selection, and drops a *Select all* that is still reading. */
  clearSelection: () => void
  /** Whether the rest of the list is being read. */
  selectingAll: boolean
}

export function useSelectAll({
  basis,
  hasMore,
  loading,
  isError,
  loadMore,
  selectAll,
  clearSelection,
}: UseSelectAllParams): UseSelectAllReturn {
  const [wanted, setWanted] = useState<string | null>(null)

  useEffect(() => {
    if (wanted === null || (wanted === basis && !isError && loading)) return
    if (wanted === basis && !isError && hasMore) {
      loadMore()
      return
    }
    // A page that could not be read ends it, with the selection as it was: the list says so.
    if (wanted === basis && !isError) selectAll()
    // oxlint-disable-next-line react/set-state-in-effect -- the request ends once the query has read the last page
    setWanted(null)
  }, [wanted, basis, isError, loading, hasMore, loadMore, selectAll])

  return {
    selectAll: useCallback(() => setWanted(basis), [basis]),
    clearSelection: useCallback(() => {
      setWanted(null)
      clearSelection()
    }, [clearSelection]),
    selectingAll: wanted !== null,
  }
}
