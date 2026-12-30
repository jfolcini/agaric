/**
 * UseTrashFilter — search-filter state for TrashView.
 *
 * Owns the filter input value, its 300ms debounced echo, the
 * Unicode-aware filteredBlocks memo, and the clearFilter helper.
 * Extracted from TrashView.tsx so the orchestrator stays
 * focused on data fetching and dialog wiring.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { retainText, useRetainedText } from '@/hooks/useRetainedText'
import type { BlockRow } from '@/lib/bindings'
import { matchesWordsFolded } from '@/lib/fold-for-search'

export interface UseTrashFilterOptions {
  blocks: BlockRow[]
}

export interface UseTrashFilterReturn {
  filterText: string
  setFilterText: (value: string) => void
  debouncedFilter: string
  filteredBlocks: BlockRow[]
  clearFilter: () => void
}

export function useTrashFilter({ blocks }: UseTrashFilterOptions): UseTrashFilterReturn {
  // The words Search sends along count for one visit: kept, they would hide what was deleted since.
  const [filterText, setFilterTextState] = useRetainedText('trash')
  useEffect(() => () => retainText('trash', ''), [])
  const [debouncedFilter, setDebouncedFilter] = useState(filterText)
  const debounced = useDebouncedCallback((value: string) => {
    setDebouncedFilter(value)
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

  const filteredBlocks = useMemo(() => {
    if (!debouncedFilter) return blocks
    // Unicode-aware fold (Turkish / German / accented).
    return blocks.filter((b) => matchesWordsFolded(b.content ?? '', debouncedFilter))
  }, [blocks, debouncedFilter])

  const clearFilter = useCallback(() => {
    setFilterTextState('')
    setDebouncedFilter('')
    debounced.cancel()
  }, [debounced, setFilterTextState])

  return {
    filterText,
    setFilterText,
    debouncedFilter,
    filteredBlocks,
    clearFilter,
  }
}
