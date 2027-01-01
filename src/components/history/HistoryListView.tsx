/**
 * HistoryListView — presentational list of history entries with the
 * load-more button and a polite announcement region for newly-loaded
 * pages. Receives all selection / focus / diff state as props from the
 * orchestrating `HistoryView`.
 *
 * Extracted from `HistoryView`.
 */

import { useVirtualizer } from '@tanstack/react-virtual'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { HistoryListItem } from '@/components/HistoryListItem'
import type { EditGroup } from '@/components/HistoryListItem/HistoryItemCore'
import { listCardVariants } from '@/components/ui/list-item'
import { ViewListScrollArea } from '@/components/ui/scroll-area'
import { entryKey, isRevertible } from '@/hooks/useHistorySelection'
import { isListCursorShown } from '@/hooks/useListKeyboardNavigation'
import type { DiffSpan, HistoryEntry, ResolvedBlock } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { changedBlockId } from '@/lib/history-utils'

export interface HistoryListViewProps {
  entries: HistoryEntry[]
  /** The blocks the changes were made on and their pages, by id: `null` once one is gone for good. */
  blocks: ReadonlyMap<string, ResolvedBlock | null>
  /** Whether a row names its page: not in the list of one page's changes. */
  showPages: boolean
  /** The edits a row stands for, by the key of the newest, which `entries` holds. */
  groups: ReadonlyMap<string, EditGroup>
  onToggleGroup: (entry: HistoryEntry) => void
  selectedIds: Set<string>
  focusedIndex: number
  expandedKeys: Set<string>
  diffCache: Map<string, DiffSpan[]>
  loadingDiffs: Set<string>
  listRef: React.RefObject<HTMLDivElement | null>
  /** The filter and scope `entries` were read for: within one, rows that come in leave the others in place. */
  list: string | undefined
  /** Whether a row is ticked or its diff is open. */
  rowHeld: boolean
  /** The cursor's row is now at `index`. */
  onCursorRowMoved: (index: number) => void
  hasMore: boolean
  loading: boolean
  onLoadMore: () => void
  onRowClick: (index: number, e: React.MouseEvent) => void
  onToggleSelection: (index: number) => void
  onToggleDiff: (entry: HistoryEntry) => void
  onRestoreToHere: (entry: HistoryEntry) => void
}

/** What a deleted block is called: `null` once it is gone for good, `undefined` where that is not known. */
function nameOf(block: ResolvedBlock | null | undefined): string | null | undefined {
  if (!block) return block
  const text = block.title ?? ''
  return block.block_type === 'page' ? displayPageTitle(text) : text
}

/** The page `entry` changed `block` on, but for a change whose own text is that page's title. */
function pageOf(
  entry: HistoryEntry,
  block: ResolvedBlock,
  blocks: HistoryListViewProps['blocks'],
): ResolvedBlock | null {
  const showsTitle = ['create_block', 'edit_block', 'delete_block'].includes(entry.op_type)
  if (block.page_id == null || (showsTitle && block.page_id === block.id)) return null
  return blocks.get(block.page_id) ?? null
}

export function HistoryListView({
  entries,
  blocks,
  showPages,
  groups,
  onToggleGroup,
  selectedIds,
  focusedIndex,
  expandedKeys,
  diffCache,
  loadingDiffs,
  listRef,
  list,
  rowHeld,
  onCursorRowMoved,
  hasMore,
  loading,
  onLoadMore,
  onRowClick,
  onToggleSelection,
  onToggleDiff,
  onRestoreToHere,
}: HistoryListViewProps): React.ReactElement {
  const { t } = useTranslation()
  const [loadMoreAnnouncement, setLoadMoreAnnouncement] = useState('')
  const prevLoadedRef = useRef(0)
  // With those behind a closed row: opening it loads nothing.
  const loadedCount = entries.reduce((count, entry) => {
    const group = groups.get(entryKey(entry))
    return count + (group && !group.open ? group.parts.length : 1)
  }, 0)

  useEffect(() => {
    if (loadedCount > prevLoadedRef.current && prevLoadedRef.current > 0) {
      setLoadMoreAnnouncement(
        t('history.loadedMoreEntries', { count: loadedCount - prevLoadedRef.current }),
      )
    } else if (loadedCount < prevLoadedRef.current) {
      setLoadMoreAnnouncement('')
    }
    prevLoadedRef.current = loadedCount
  }, [loadedCount, t])

  // ── Virtualization ─────────────
  // The outer `listRef` (provided by the parent) doubles as the
  // virtualizer's scroll element.
  // HistoryListItem renders an op-summary row plus an optional inline
  // diff section that swells the row height when expanded. Estimated
  // collapsed height (~64px = a `listRowVariants` row with 2 lines) is a starting point;
  // `measureElement` corrects to actual height after first paint, so
  // expanded rows do not push subsequent rows out of view.
  const estimateSize = useCallback(() => 64, [])
  // oxlint-disable-next-line react/incompatible-library -- the Compiler skips this component; the memoized `HistoryListItem` gets only the once-bound `measureElement` and a `style` literal rebuilt every render, so its compare never keeps a stale offset
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => listRef.current,
    estimateSize,
    overscan: 5,
    getItemKey: (index) => {
      const entry = entries[index]
      return entry ? entryKey(entry) : index
    },
  })

  const virtualItems = virtualizer.getVirtualItems()

  // Changes that come in above the rows leave them where they are: the scroll moves by as much as
  // the first row in view did, and the cursor goes with its row. At the top with no row in use, the
  // new ones show.
  const followedIndexRef = useRef<number | null>(null)
  const seenRef = useRef({ entries, list, rows: virtualItems })
  useLayoutEffect(() => {
    const seen = seenRef.current
    seenRef.current = { entries, list, rows: virtualItems }
    const newest = seen.entries[0]
    if (seen.entries === entries || seen.list !== list || !newest || !entries[0]) return
    if (entryKey(entries[0]) === entryKey(newest)) return
    // They are not ones *Load more* brought.
    prevLoadedRef.current = loadedCount
    const rowOf = new Map(
      entries.flatMap((entry, index) => {
        const group = groups.get(entryKey(entry))
        const parts = group && !group.open ? group.parts : [entry]
        return parts.map((part) => [entryKey(part), index] as const)
      }),
    )
    const indexNow = (index: number): number | undefined => {
      const entry = seen.entries[index]
      return entry && rowOf.get(entryKey(entry))
    }
    const viewport = listRef.current
    const focused =
      document.activeElement !== viewport && viewport?.contains(document.activeElement)
    const cursorInUse = focusedIndex > 0 || (focusedIndex === 0 && isListCursorShown())
    if (viewport && (viewport.scrollTop > 0 || rowHeld || focused || cursorInUse)) {
      const inView = seen.rows.find(
        (row) => row.end > viewport.scrollTop && indexNow(row.index) !== undefined,
      )
      const now = inView && virtualizer.measurementsCache[indexNow(inView.index) ?? 0]
      if (now) viewport.scrollTop += now.start - inView.start
    }
    const cursor = cursorInUse ? indexNow(focusedIndex) : undefined
    if (cursor === undefined || cursor === focusedIndex) return
    followedIndexRef.current = cursor
    onCursorRowMoved(cursor)
  })

  // Keep the keyboard-focused row in view (mirrors TrashListView). A jump
  // (End / PageDown) can land outside the mounted window, where a DOM lookup
  // finds nothing; `scrollToIndex` walks to the absolute index and mounts it.
  // Only a move scrolls: Load more grows `entries` under a still cursor, and
  // the list stays where the wheel left it.
  const scrolledIndexRef = useRef(focusedIndex)
  const revealPendingRef = useRef(false)
  useEffect(() => {
    const from = scrolledIndexRef.current
    if (focusedIndex === from) return
    scrolledIndexRef.current = focusedIndex
    // The cursor stayed on its row, which others came in above.
    const followed = followedIndexRef.current === focusedIndex
    followedIndexRef.current = null
    if (followed) return
    // Nor does a list that got shorter than the cursor's row was far down.
    if (from >= entries.length && focusedIndex === entries.length - 1) return
    if (focusedIndex < 0 || focusedIndex >= entries.length) return
    virtualizer.scrollToIndex(focusedIndex, { align: 'auto' })
    revealPendingRef.current = true
  }, [focusedIndex, entries.length, virtualizer])

  // `scrollToIndex` scrolls only the list, whose bottom can sit below the page
  // fold (mirrors VirtualizedResultListbox). Once the row is mounted, scroll the
  // page to it too; only after a move, so a row the wheel remounts stays put.
  const cursorMounted = virtualItems.some((row) => row.index === focusedIndex)
  useEffect(() => {
    if (!cursorMounted || !revealPendingRef.current) return
    revealPendingRef.current = false
    listRef.current
      ?.querySelector(`[data-index="${focusedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [cursorMounted, focusedIndex, listRef])
  const totalSize = virtualizer.getTotalSize()

  const loadMoreButton = (
    <LoadMoreButton
      hasMore={hasMore}
      loading={loading}
      onLoadMore={onLoadMore}
      className="history-load-more"
    />
  )

  return (
    <>
      {entries.length === 0 ? (
        loadMoreButton
      ) : (
        <ViewListScrollArea
          className={listCardVariants()}
          viewportRef={listRef}
          viewportClassName="history-list p-0 m-0 focus:outline-none"
          after={loadMoreButton}
          // ARIA grid pattern for history list — no semantic HTML
          // equivalent for a non-tabular interactive grid. Lives on the
          // scroll viewport (the focusable element keyboard nav drives).
          viewportProps={{
            tabIndex: -1,
            role: 'grid',
            'aria-label': t('history.entriesLabel'),
            'aria-multiselectable': 'true',
          }}
        >
          {/* Total-size spacer so the scrollbar reflects the full list
              even though only the windowed slice is mounted. */}
          <div style={{ height: `${totalSize}px`, width: '100%', position: 'relative' }}>
            {virtualItems.map((virtualRow) => {
              const entry = entries[virtualRow.index]
              if (!entry) return null
              const key = entryKey(entry)
              const group = groups.get(key)
              const blockId = changedBlockId(entry)
              const block = blockId === null ? undefined : blocks.get(blockId)
              return (
                <HistoryListItem
                  key={virtualRow.key}
                  rowRef={virtualizer.measureElement}
                  dataIndex={virtualRow.index}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  entry={entry}
                  deletedName={entry.op_type === 'delete_block' ? nameOf(block) : undefined}
                  page={showPages && block ? pageOf(entry, block, blocks) : null}
                  group={group}
                  onToggleGroup={onToggleGroup}
                  index={virtualRow.index}
                  isSelected={selectedIds.has(key)}
                  isFocused={focusedIndex === virtualRow.index}
                  isNonReversible={!isRevertible(entry)}
                  isExpanded={expandedKeys.has(key) && group?.open !== false}
                  isLoadingDiff={loadingDiffs.has(key)}
                  diffSpans={diffCache.get(key)}
                  onRowClick={onRowClick}
                  onToggleSelection={onToggleSelection}
                  onToggleDiff={onToggleDiff}
                  onRestoreToHere={onRestoreToHere}
                />
              )
            })}
          </div>
        </ViewListScrollArea>
      )}

      <output className="sr-only" aria-live="polite">
        {loadMoreAnnouncement}
      </output>
    </>
  )
}
