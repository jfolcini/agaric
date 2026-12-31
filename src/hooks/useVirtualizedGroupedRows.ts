/**
 * useVirtualizedGroupedRows — shared virtualized grouped-list scaffolding
 * (extracted from DuePanel / DonePanel / AgendaResults).
 *
 * Flattens grouped items into a single `VirtualGroupedRow[]` (a `group-header`
 * row before each group's `item` rows) so `useVirtualizer` can window headers
 * and items as siblings and drop offscreen groups in their entirety instead of
 * mounting every sub-list.
 *
 * Each item row carries `flatItemIndex`, threading it back to the items-only
 * flat array used by keyboard navigation (`focusedIndex` indexes that array,
 * NOT the virtual rows — headers must not shift the count). The hook also owns
 * the reverse `flatToVirtualIndex` map and the scroll-focused-row-into-view
 * effect, so keyboard-focus-to-virtual-index fixes live in exactly one place.
 *
 * Header markup and item renderers stay in the panels: header rows carry the
 * original `group` object so each caller renders its own header from it.
 *
 * `groups: null` selects the headerless flat mode (AgendaResults with
 * `groupBy: 'none'`): `ungroupedItems` become plain item rows with
 * `flatItemIndex` = array index and no header rows.
 */

import {
  type Range,
  type Virtualizer,
  defaultRangeExtractor,
  useVirtualizer,
} from '@tanstack/react-virtual'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'

export type VirtualGroupedRow<TGroup, TItem> =
  | {
      kind: 'group-header'
      key: string
      group: TGroup
      /** The rows of the keyboard's order the header draws itself. */
      drawn?: { from: number; count: number }
    }
  | { kind: 'item'; key: string; item: TItem; flatItemIndex: number }

export interface UseVirtualizedGroupedRowsOptions<TGroup, TItem> {
  /** Display groups, in render order. `null` = headerless flat mode. */
  groups: readonly TGroup[] | null
  /** Items rendered without headers when `groups` is `null`. */
  ungroupedItems?: readonly TItem[] | undefined
  /**
   * Stable identity for a group, used as the header row key
   * (`header:<key>`). Must be unique across groups (e.g. label, page id).
   */
  getGroupKey: (group: TGroup) => string
  /** Items of a group, in render order. */
  getGroupItems: (group: TGroup) => readonly TItem[]
  /**
   * How many rows of the keyboard's order the group's header row draws itself
   * (the Due panel's projected occurrences). None by default.
   */
  rowsInHeader?: (group: TGroup) => number
  /** Estimated header-row height in px (corrected by `measureElement`). */
  headerHeight: number
  /** Estimated item-row height in px (corrected by `measureElement`). */
  itemHeight: number
  /**
   * Keyboard-nav focused index into the items-only flat array
   * (`groups.flatMap(getGroupItems)`, with the `rowsInHeader` of each group).
   * Negative = no focus. Indexes past the grouped portion (a list drawn after
   * the window) are ignored.
   */
  focusedIndex: number
  /** The keyboard-nav container, whose rows the cursor walks. */
  listRef: RefObject<HTMLElement | null>
  /** Scroll container the virtualizer windows against; `null` until it is known. */
  scroller: HTMLDivElement | null
  /**
   * Distance from the top of the scroll container's content to the list, when
   * the list does not start at that top (an ancestor scroller). Rows' `start`
   * includes it.
   */
  scrollMargin?: number | undefined
}

export interface UseVirtualizedGroupedRowsResult<TGroup, TItem> {
  virtualRows: VirtualGroupedRow<TGroup, TItem>[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  /** flat item index → virtual row index. */
  flatToVirtualIndex: number[]
}

const EMPTY_ITEMS: readonly never[] = []

export function useVirtualizedGroupedRows<TGroup, TItem extends { id: string }>({
  groups,
  ungroupedItems = EMPTY_ITEMS,
  getGroupKey,
  getGroupItems,
  rowsInHeader,
  headerHeight,
  itemHeight,
  focusedIndex,
  listRef,
  scroller,
  scrollMargin = 0,
}: UseVirtualizedGroupedRowsOptions<TGroup, TItem>): UseVirtualizedGroupedRowsResult<
  TGroup,
  TItem
> {
  // Accessor identities are latched in refs (same pattern as DuePanel's
  // ProjectedEntryContent) so inline-arrow callers don't bust the
  // `virtualRows` memo: arrow-key roving focus re-renders the panel on every
  // keypress, and a fresh `virtualRows` array each render would recreate
  // `estimateSize` / thrash the virtualizer for nothing. Accessors must
  // therefore be PURE structural projections (e.g. `(g) => g.items`) — an
  // accessor whose OUTPUT changes without a `groups` identity change would
  // not recompute the rows.
  const getGroupKeyRef = useRef(getGroupKey)
  getGroupKeyRef.current = getGroupKey
  const getGroupItemsRef = useRef(getGroupItems)
  getGroupItemsRef.current = getGroupItems
  const rowsInHeaderRef = useRef(rowsInHeader)
  rowsInHeaderRef.current = rowsInHeader

  const virtualRows = useMemo<VirtualGroupedRow<TGroup, TItem>[]>(() => {
    if (!groups) {
      return ungroupedItems.map((item, idx) => ({
        kind: 'item' as const,
        key: item.id,
        item,
        flatItemIndex: idx,
      }))
    }
    const rows: VirtualGroupedRow<TGroup, TItem>[] = []
    let flatIdx = 0
    for (const group of groups) {
      const count = rowsInHeaderRef.current?.(group) ?? 0
      rows.push({
        kind: 'group-header',
        key: `header:${getGroupKeyRef.current(group)}`,
        group,
        ...(count > 0 && { drawn: { from: flatIdx, count } }),
      })
      flatIdx += count
      for (const item of getGroupItemsRef.current(group)) {
        rows.push({
          kind: 'item',
          key: item.id,
          item,
          flatItemIndex: flatIdx++,
        })
      }
    }
    return rows
  }, [groups, ungroupedItems])

  // `measureElement` corrects to the actual row height after first paint;
  // the two constants only seed the initial layout estimate.
  const estimateSize = useCallback(
    (index: number) => {
      const row = virtualRows[index]
      if (row?.kind === 'group-header') return headerHeight
      return itemHeight
    },
    [virtualRows, headerHeight, itemHeight],
  )

  // Unmounting the row that holds DOM focus drops focus to <body>, where keys no longer
  // reach the list. A Home/End/PageUp/PageDown jump scrolls that row out of the window
  // before the cursor's row scrolls in, so it stays mounted until `useRovingRowFocus`
  // has handed focus to the cursor row. The virtualizer caches indexes per range, so
  // that row stays mounted until the next scroll: one extra row, not a leak.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      const focusedRow = document.activeElement?.closest('[data-index]')
      if (!focusedRow || !listRef.current?.contains(focusedRow)) return indexes
      const focusedRowIndex = Number(focusedRow.getAttribute('data-index'))
      if (focusedRowIndex >= range.count || indexes.includes(focusedRowIndex)) return indexes
      return [...indexes, focusedRowIndex].toSorted((a, b) => a - b)
    },
    [listRef],
  )

  // oxlint-disable-next-line react/incompatible-library -- a `.ts` file the Compiler never sees, so its compiled consumers get no bail-out; they are safe because only the once-bound `measureElement` crosses a memo boundary, and e2e/agenda-virtualization.spec.ts pins row recycling on the compiled build
  const virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count: virtualRows.length,
    getScrollElement: () => scroller,
    // On attaching, the virtualizer scrolls its element to this offset, 0 by default: a list
    // that comes in late threw the page back to its top.
    initialOffset: () => scroller?.scrollTop ?? 0,
    estimateSize,
    overscan: 5,
    scrollMargin,
    rangeExtractor,
    getItemKey: (index) => virtualRows[index]?.key ?? index,
  })

  // It keeps the offset of the scroller it leaves and scrolls the next one to it. Forgotten
  // first, as a cleanup runs before the virtualizer attaches, it starts from `initialOffset`.
  useLayoutEffect(
    () => () => {
      virtualizer.scrollOffset = null
    },
    [scroller, virtualizer],
  )

  // Scroll the keyboard-focused item into view via the virtualizer.
  // `focusedIndex` indexes the items-only flat array; map it to the
  // virtual-row index so headers don't shift the count.
  const flatToVirtualIndex = useMemo(() => {
    const map: number[] = []
    virtualRows.forEach((row, idx) => {
      if (row.kind === 'item') map[row.flatItemIndex] = idx
      else if (row.drawn) {
        for (let i = 0; i < row.drawn.count; i++) map[row.drawn.from + i] = idx
      }
    })
    return map
  }, [virtualRows])

  const cursorRef = useRef({ rows: virtualRows, key: '' })
  useEffect(() => {
    const idx = flatToVirtualIndex[focusedIndex]
    if (idx == null) return
    const row = virtualRows[idx]
    // Of a row its header draws, which one of the header's it is.
    const key = `${row?.key}:${focusedIndex - flatToVirtualIndex.indexOf(idx)}`
    const last = cursorRef.current
    cursorRef.current = { rows: virtualRows, key }
    // The cursor's row went elsewhere in the list, as a task given another day does, and the
    // cursor with it: the reader stays where they are.
    if (last.rows !== virtualRows && last.key === key) return
    // The cursor starts on the first row, and the scroller can be the page's: only the
    // keyboard on a row moves it.
    const active = document.activeElement
    if (!active?.matches('[data-block-list-item]') || !listRef.current?.contains(active)) return
    const isFirst = row?.kind === 'item' || row?.drawn?.from === focusedIndex
    // The headings of a group's first row come with it, or Home would leave them above the view.
    let top = idx
    while (isFirst && virtualRows[top - 1]?.kind === 'group-header') top--
    const isAbove =
      isFirst && (virtualizer.measurementsCache[top]?.start ?? 0) < (virtualizer.scrollOffset ?? 0)
    // Of a row its header draws, the focus has it in view already; the header can be taller than it.
    if (
      !isAbove &&
      row?.kind === 'group-header' &&
      listRef.current.querySelector(`[data-index="${idx}"]`)
    )
      return
    virtualizer.scrollToIndex(isAbove ? top : idx, { align: 'auto' })
  }, [focusedIndex, virtualizer, virtualRows, flatToVirtualIndex, listRef])

  return { virtualRows, virtualizer, flatToVirtualIndex }
}
