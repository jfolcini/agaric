/**
 * useListMultiSelect — shared multi-select logic for flat list views.
 *
 * Provides selection management (single toggle, shift-range, select-all, clear).
 * A shift-click selects from the row clicked last without Shift to its own, in
 * place of what was selected, as `rangeSelect` in `stores/blocks.ts` does: a
 * second one nearer that row shrinks the range.
 *
 * Used by Pages, Trash and History.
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
  rangeSelect: (id: string, rowKey?: string) => void
  selectAll: () => void
  clearSelection: () => void
  handleRowClick: (id: string, e: React.MouseEvent | React.KeyboardEvent, rowKey?: string) => void
  /** The key of the row last pressed without Shift, which a range starts at; its item's id with no `getRowKey`. */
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
  useEffect(() => {
    // The signatures ARE the live ids and row keys, joined on a separator none
    // can contain: splitting them back keeps `items`/`getItemId` (fresh on every
    // render) out of this effect's deps.
    const live = new Set(idSignature.split('\u0000'))
    const liveKeys = new Set(keySignature.split('\u0000'))
    // A load-more append drops nothing, so returning `prev` unchanged keeps
    // the reference — and spares every consumer a render per page loaded.
    // oxlint-disable-next-line react/set-state-in-effect -- drops what left the list; a render where nothing did keeps `prev`
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)))
      return next.size === prev.size ? prev : next
    })
    setLastClickedKey((prev) => (prev !== null && liveKeys.has(prev) ? prev : null))
  }, [idSignature, keySignature])

  // Read `items` via a ref inside toggleSelection so its identity stays
  // stable across paginated loads — memoized children (rows) won't re-render
  // just because the items array reference changed.
  const itemsRef = useRef(items)

  // Refreshed on every commit (no dep array), before any passive effect or
  // user event can read it.
  useLayoutEffect(() => {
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
    (id: string, rowKey = id) => {
      // With no row pressed yet, from the first.
      const fromIndex = Math.max(
        0,
        items.findIndex((it) => getRowKey(it) === lastClickedKey),
      )
      const toIndex = items.findIndex((it) => getRowKey(it) === rowKey)
      if (toIndex < 0) return

      const start = Math.min(fromIndex, toIndex)
      const end = Math.max(fromIndex, toIndex)

      setSelected(
        new Set(
          items
            .slice(start, end + 1)
            .filter(isSelectable)
            .map(getItemId),
        ),
      )
      // The next one starts at the same row, also where that was the first for want of another.
      const from = items[fromIndex]
      if (from) setLastClickedKey(getRowKey(from))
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
        rangeSelect(id, rowKey)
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
