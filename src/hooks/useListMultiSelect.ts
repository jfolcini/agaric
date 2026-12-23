/**
 * useListMultiSelect — shared multi-select logic for flat list views.
 *
 * Provides selection management (single toggle, shift-range, select-all, clear)
 * With shift-state-propagation: shift-click applies the *target* state
 * (add or remove) of the clicked item to the entire range.
 *
 * Used by TrashView and HistoryView.
 */

import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface UseListMultiSelectOptions<T> {
  items: T[]
  getItemId: (item: T) => string
  /** Tells the rows of one item apart, in a list that can show it twice. */
  getRowKey?: (item: T) => string
  /** Skip non-selectable items (e.g. non-reversible ops in HistoryView). */
  filterPredicate?: (item: T) => boolean
}

export interface UseListMultiSelectReturn {
  selected: Set<string>
  /** `rowKey` says which row was pressed, in a list with `getRowKey`. */
  toggleSelection: (id: string, rowKey?: string) => void
  rangeSelect: (id: string, targetState: boolean, rowKey?: string) => void
  selectAll: () => void
  clearSelection: () => void
  handleRowClick: (id: string, e: React.MouseEvent | React.KeyboardEvent, rowKey?: string) => void
  /** The key of the row pressed last, which a range starts at; its item's id with no `getRowKey`. */
  lastClickedKey: string | null
}

export function useListMultiSelect<T>({
  items,
  getItemId,
  getRowKey = getItemId,
  filterPredicate,
}: UseListMultiSelectOptions<T>): UseListMultiSelectReturn {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [lastClickedKey, setLastClickedKey] = useState<string | null>(null)

  // Prune to the live ids instead of clearing, so appending a page or
  // re-sorting keeps the selection the user built while a row that
  // left the list still leaves it: selection-within-items is what keeps a batch
  // purge from hard-deleting rows the user never saw selected.
  const idSignature = items.map(getItemId).join('\u0000')
  const keySignature = items.map(getRowKey).join('\u0000')
  const signature = `${idSignature}\u0001${keySignature}`
  const prevSignatureRef = useRef(signature)
  useEffect(() => {
    if (signature !== prevSignatureRef.current) {
      // The signatures ARE the live ids and row keys, joined on a separator none
      // can contain: splitting them back keeps `items`/`getItemId` (fresh on every
      // render) out of this effect's deps.
      const live = new Set(idSignature === '' ? [] : idSignature.split('\u0000'))
      const liveKeys = new Set(keySignature === '' ? [] : keySignature.split('\u0000'))
      // A load-more append drops nothing, so returning `prev` unchanged keeps
      // the reference — and spares every consumer a render per page loaded.
      setSelected((prev) => {
        const next = new Set([...prev].filter((id) => live.has(id)))
        return next.size === prev.size ? prev : next
      })
      setLastClickedKey((prev) => (prev != null && liveKeys.has(prev) ? prev : null))
    }
    prevSignatureRef.current = signature
  }, [signature, idSignature, keySignature])

  // Keep a ref to `selected` so handleRowClick can read current state without
  // adding `selected` to its dependency array (avoids re-creating on every change).
  const selectedRef = useRef(selected)

  // Read `items` via a ref inside toggleSelection so its identity stays
  // stable across paginated loads — memoized children (rows) won't re-render
  // just because the items array reference changed.
  const itemsRef = useRef(items)

  // Both mirrors are refreshed on every commit (no dep array), before any
  // passive effect or user event can read them.
  useLayoutEffect(() => {
    selectedRef.current = selected
    itemsRef.current = items
  })

  const isSelectable = useCallback(
    (item: T): boolean => (filterPredicate ? filterPredicate(item) : true),
    [filterPredicate],
  )

  const toggleSelection = useCallback(
    (id: string, rowKey = id) => {
      if (filterPredicate) {
        const item = itemsRef.current.find((it) => getItemId(it) === id)
        if (item && !filterPredicate(item)) return
      }
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      setLastClickedKey(rowKey)
    },
    [getItemId, filterPredicate],
  )

  const rangeSelect = useCallback(
    (id: string, targetState: boolean, rowKey = id) => {
      let fromIndex =
        lastClickedKey != null ? items.findIndex((it) => getRowKey(it) === lastClickedKey) : 0
      if (fromIndex < 0) fromIndex = 0
      const toIndex = items.findIndex((it) => getRowKey(it) === rowKey)
      if (toIndex < 0) return

      const start = Math.min(fromIndex, toIndex)
      const end = Math.max(fromIndex, toIndex)

      setSelected((prev) => {
        const next = new Set(prev)
        for (let i = start; i <= end; i++) {
          const item = items[i]
          if (!item) continue
          if (!isSelectable(item)) continue
          const itemId = getItemId(item)
          if (targetState) next.add(itemId)
          else next.delete(itemId)
        }
        return next
      })
      setLastClickedKey(rowKey)
    },
    [items, getItemId, getRowKey, isSelectable, lastClickedKey],
  )

  const selectAll = useCallback(() => {
    const next = new Set<string>()
    for (const item of items) {
      if (!isSelectable(item)) continue
      next.add(getItemId(item))
    }
    setSelected(next)
  }, [items, getItemId, isSelectable])

  const clearSelection = useCallback(() => {
    setSelected(new Set())
  }, [])

  const handleRowClick = useCallback(
    (id: string, e: React.MouseEvent | React.KeyboardEvent, rowKey = id) => {
      if (e.shiftKey) {
        // Propagate the clicked item's *target* state to the range.
        // If the item is currently selected the user wants to deselect → false.
        // If not selected → true.
        const isCurrentlySelected = selectedRef.current.has(id)
        rangeSelect(id, !isCurrentlySelected, rowKey)
      } else {
        toggleSelection(id, rowKey)
      }
    },
    [rangeSelect, toggleSelection],
  )

  return {
    selected,
    toggleSelection,
    rangeSelect,
    selectAll,
    clearSelection,
    handleRowClick,
    lastClickedKey,
  }
}
