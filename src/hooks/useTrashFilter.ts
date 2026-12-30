/**
 * UseTrashFilter — search-field state for TrashView: the typed text, and its
 * 300 ms debounced echo, trimmed, which the search runs on.
 */

import { useCallback, useEffect, useState } from 'react'

import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { retainText, useRetainedText } from '@/hooks/useRetainedText'

export interface UseTrashFilterReturn {
  filterText: string
  setFilterText: (value: string) => void
  debouncedFilter: string
  clearFilter: () => void
}

export function useTrashFilter(): UseTrashFilterReturn {
  // The words Search sends along count for one visit: kept, they would hide what was deleted since.
  const [filterText, setFilterTextState] = useRetainedText('trash')
  useEffect(() => () => retainText('trash', ''), [])
  const [debouncedFilter, setDebouncedFilter] = useState(filterText.trim())
  const debounced = useDebouncedCallback((value: string) => {
    setDebouncedFilter(value.trim())
  }, 300)

  // Wrapping the raw value setter + debounce.schedule into a single
  // callback keeps the orchestrator's onChange handler a one-liner.
  const setFilterText = useCallback(
    (value: string) => {
      setFilterTextState(value)
      debounced.schedule(value)
    },
    [debounced, setFilterTextState],
  )

  const clearFilter = useCallback(() => {
    setFilterTextState('')
    setDebouncedFilter('')
    debounced.cancel()
  }, [debounced, setFilterTextState])

  return { filterText, setFilterText, debouncedFilter, clearFilter }
}
