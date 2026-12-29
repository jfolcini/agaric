/** *Select all* on a list that is read page by page: it reads what is left of the list, then selects. */

import { useCallback, useEffect, useState } from 'react'

interface UseSelectAllParams {
  /** Names the list on screen, its space, sort and filters: another one drops a *Select all* under way. */
  basis: string
  hasMore: boolean
  loading: boolean
  isError: boolean
  loadMore: () => void
  /** The rows ticked: another set, as one is unticked or all are cleared, drops it too. */
  selected: ReadonlySet<string>
  /** Selects the rows read so far. */
  selectAll: () => void
}

interface UseSelectAllReturn {
  selectAll: () => void
  /** Whether the rest of the list is being read. */
  selectingAll: boolean
}

export function useSelectAll({
  basis,
  hasMore,
  loading,
  isError,
  loadMore,
  selected,
  selectAll,
}: UseSelectAllParams): UseSelectAllReturn {
  const [wanted, setWanted] = useState<{ basis: string; selected: ReadonlySet<string> } | null>(
    null,
  )

  useEffect(() => {
    if (wanted === null) return
    // A page that could not be read ends it, with the selection as it was: the list says so.
    const goesOn = wanted.basis === basis && wanted.selected === selected && !isError
    if (goesOn && loading) return
    if (goesOn && hasMore) {
      loadMore()
      return
    }
    if (goesOn) selectAll()
    // oxlint-disable-next-line react/set-state-in-effect -- the request ends once the query has read the last page
    setWanted(null)
  }, [wanted, basis, selected, isError, loading, hasMore, loadMore, selectAll])

  return {
    selectAll: useCallback(() => setWanted({ basis, selected }), [basis, selected]),
    selectingAll: wanted !== null,
  }
}
