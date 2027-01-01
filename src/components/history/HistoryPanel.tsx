/**
 * HistoryPanel — shows the edit history of a block from the op log.
 *
 * Per-block panel: receives a blockId prop and displays paginated history entries.
 *
 *   - In-panel restore is dialog-free; the toast's Undo (a snapshot of the
 *     block taken before the restore) is the safety net.
 *   - Keyboard browse: ↓/↑ move between rows, focused row auto-expands
 *     and the previously-focused row collapses, Enter triggers the
 *     focused row's restore. Escape is left to the host sheet, which closes.
 *   - Non-preview entry points (BlockContextMenu, gutter shortcut) keep their
 *     own dialogs; they don't route through this component.
 */

import { type InfiniteData, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { Clock } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { HistoryFilterBar } from '@/components/history/HistoryFilterBar'
import { BlockHistoryItem } from '@/components/HistoryListItem'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { BLOCK_HISTORY_QUERY_ROOT } from '@/hooks/derived-caches'
import { useRowsInPlace } from '@/hooks/pressed-rows'
import { offerUndo } from '@/hooks/undo-message'
import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { useHistoryDiffToggle } from '@/hooks/useHistoryDiffToggle'
import { entryKey } from '@/hooks/useHistorySelection'
import { useLoadMore } from '@/hooks/useLoadMore'
import { unwrap } from '@/lib/app-error'
import type { HistoryEntry, OpRef, PageResponse } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { editBlock } from '@/lib/edit-block'
import { getRestorableText, readFirstPage } from '@/lib/history-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { dispatchPropertyChange } from '@/lib/property-change-dispatch'
import { queryClient } from '@/lib/query-client'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'
import { renamePage } from '@/stores/page-rename'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

interface HistoryPanelProps {
  /** The block to show history for. */
  blockId: string | null
}

/**
 * Restore goes through the raw `editBlock` IPC, which bypasses the page
 * store. Patch the mounted page store that owns the block so the restored
 * content is visible immediately — otherwise the on-screen block keeps its
 * stale content and the next roving-editor mount/flush would silently
 * overwrite the restore on disk (mirrors `applyContentEdit` in
 * useBlockSlashCommands/helpers.ts). Also clear the page's redo via
 * `onNewAction`: restore is a new user mutation, so a stale `redoStack` must
 * not survive it — the contract every
 * other content-edit mutation honors (see `notifyUndoNewAction` in
 * page-blocks-reducers.ts). `opRefs` threads the restore edit's `op_refs` so
 * the restore itself lands as a ref-addressed entry on the page's undo stack
 * (Ctrl+Z after a restore reverts exactly the restore edit). No-op when no mounted store owns the block; an unmounted page has
 * no visible block to patch and its undo state was already cleared on
 * unmount.
 */
function applyRestoredContentToStore(
  blockId: string,
  content: string,
  record: (pageId: string) => void,
): void {
  forEachPageStore((pageId, store) => {
    if (!storeOwnsBlock(store, blockId)) return
    store.setState((state) => ({
      blocks: state.blocks.map((b) => (b.id === blockId ? { ...b, content } : b)),
    }))
    record(pageId)
  })
}

export function HistoryPanel({ blockId }: HistoryPanelProps): React.ReactElement {
  const { t } = useTranslation()
  const [opTypeFilter, setOpTypeFilter] = useState<string | null>(null)
  // Only one row is expanded at a time (`null` ⇒ collapsed/idle). Tracked by
  // `entryKey` instead of index so cursor pagination doesn't shuffle expansion
  // to the wrong row when new entries are loaded; `seq` alone repeats across
  // devices.
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const { diffCache, loadingDiffs, handleToggleDiff } = useHistoryDiffToggle<string>(entryKey)
  // Counts what this panel wrote to the block, after which every comparison with its text is stale.
  const [writes, setWrites] = useState(0)
  // And what was written anywhere else, this block perhaps among it.
  const { structureKey } = useGraphStructureEvents()
  const reloadHistory = useCallback(() => {
    setWrites((n) => n + 1)
    void queryClient.invalidateQueries({ queryKey: [BLOCK_HISTORY_QUERY_ROOT, blockId] })
  }, [blockId])
  const listRef = useRef<HTMLUListElement | null>(null)
  // Ref attached to the currently-expanded row's primary `Restore` button;
  // only the row whose key is `expandedKey` receives it.
  const restoreButtonRef = useRef<HTMLButtonElement | null>(null)
  // Latched true by `handlePanelKeyDown` whenever an arrow key changes
  // `expandedKey`; consumed by the focus-on-expand effect below. A ref so
  // toggling it doesn't re-render. It covers the unmount-blur race where
  // collapsing the previously-expanded row drops `document.activeElement`
  // back to `<body>` before the new row's button mounts; without it the
  // effect's "is focus still in the list?" guard would leave focus stranded
  // and the NEXT arrow keypress would go nowhere.
  const pendingKeyboardFocusRef = useRef(false)

  // The query key is built from the fetch inputs (blockId + opTypeFilter), so a
  // block/filter change is a fresh query: a late response for a superseded
  // block/filter lands in that key's observer-less cache entry and cannot
  // repopulate the visible list. `opTypeFilter` is applied in SQL by the
  // backend, so entries arrive pre-filtered. The client is passed EXPLICITLY as
  // the 2nd arg so no `QueryClientProvider` ancestor is required.
  // `getBlockHistory` takes no AbortSignal, so none is forwarded.
  const queryKey = useMemo(
    () => [BLOCK_HISTORY_QUERY_ROOT, blockId, opTypeFilter],
    [blockId, opTypeFilter],
  )
  const {
    data: read,
    isLoading,
    isPlaceholderData,
    isFetching,
    isError,
    errorUpdatedAt,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery(
    {
      queryKey,
      queryFn: async ({ pageParam }): Promise<PageResponse<HistoryEntry>> => {
        // `enabled` gates the fetch on a non-null blockId, so this guard is
        // only a type-narrowing safety net — the query never runs when
        // disabled. Returning an empty page keeps the signature total.
        if (!blockId) return { items: [], next_cursor: null, has_more: false, total_count: null }
        const readPage = async (cursor: string | null) =>
          unwrap(
            await commands.getBlockHistory(blockId, opTypeFilter ?? null, cursor, PAGINATION_LIMIT),
          )
        if (pageParam !== undefined) return readPage(pageParam)
        const before = queryClient.getQueryData<InfiniteData<PageResponse<HistoryEntry>>>(queryKey)
        return readFirstPage(readPage, before?.pages[0])
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => (lastPage.has_more ? lastPage.next_cursor : undefined),
      enabled: blockId != null,
      // Page 1 is re-fetched on every mount.
      refetchOnMount: 'always',
      // Keep the prior entries visible while an `opTypeFilter` change refetches,
      // instead of blanking the list to a skeleton.
      placeholderData: keepPreviousData,
    },
    queryClient,
  )

  // Flatten the page list into the single entries array the panel renders.
  const data = useRowsInPlace(read, queryKey.join('|'))
  const entries = useMemo<HistoryEntry[]>(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  // The first read and a Load more: rows read again for a change stay as they are.
  const loading = isLoading || isPlaceholderData || isFetchingNextPage
  const hasMore = hasNextPage
  const loadMore = useLoadMore({ data: read, fetchNextPage }, queryKey)

  // An entry that comes in on top leaves the open row, and a list scrolled down, where they are.
  const placedRef = useRef<{ entries: HistoryEntry[]; row: HTMLElement; top: number } | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    const placed = placedRef.current
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]')
    if (viewport && placed?.row.isConnected && placed.entries !== entries) {
      if (viewport.scrollTop > 0 || placed.row.dataset['entryKey'] === expandedKey) {
        viewport.scrollTop += placed.row.offsetTop - placed.top
      }
    }
    const row =
      list?.querySelector<HTMLElement>(`[data-entry-key="${expandedKey}"]`) ??
      list?.querySelector<HTMLElement>('[data-entry-key]')
    placedRef.current = row ? { entries, row, top: row.offsetTop } : null
  })

  // Toast on EACH failed load (initial and every load-more). TanStack keeps
  // `isError` latched `true` across consecutive same-key failures, so keying
  // only on `isError` would toast just once; `errorUpdatedAt` advances on every
  // error occurrence.
  //
  // Guard against a STALE toast on remount: an errored blockHistory entry is
  // cached and presents its old `errorUpdatedAt` on reopen. The `!isFetching`
  // gate makes this safe: `refetchOnMount: 'always'` puts the query straight
  // into `isFetching` while it re-validates, so only a genuinely settled error
  // toasts. The first-render ref de-dupes the same settled error across
  // unrelated re-renders.
  const lastToastedErrorAtRef = useRef(errorUpdatedAt)
  useEffect(() => {
    if (isError && !isFetching && errorUpdatedAt !== lastToastedErrorAtRef.current) {
      lastToastedErrorAtRef.current = errorUpdatedAt
      notify.error(t('history.loadFailed'))
    }
  }, [isError, isFetching, errorUpdatedAt, t])

  // Collapse any expanded row when the fetch identity changes (new block /
  // filter), but not on a cursor-page load-more.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- collapses the expanded row when the fetch identity (`blockId`/filter) changes; the row is expanded by user clicks, so nothing derives it; see #4407
    setExpandedKey(null)
  }, [blockId, opTypeFilter])

  // The backend applies `op_type_filter` in SQL, so entries arrive pre-filtered.
  const filteredEntries = entries

  // Restore is reversible: the current block content is captured BEFORE the
  // historical version is applied, so the success toast can offer a one-click
  // `t('action.undo')` that re-applies the snapshot.
  //
  // `isPage` is threaded in from `handleRestore`'s own snapshot read so the undo
  // path branches on the SAME block-type determination as the restore it
  // undoes, with no second `getBlock` IPC. When the block is a page,
  // `editBlock` only writes the raw block row; the title fan-out (tabs,
  // recents, resolve cache, the `[[`/`#` picker's name-change bus) is a
  // separate step every other rename surface performs via `renamePage`
  // (`@/stores/page-rename`), which does no IPC of its own.
  //
  // `restoredContent` is what the restore wrote, so what was written to the
  // block after it stays.
  //
  // `spaceId` is the space `handleRestore` captured when it restored
  // `targetBlockId`, not a read at the Undo click: it must describe the space
  // the block lives in even if the user switched spaces in between.
  const handleUndoRestore = useCallback(
    async (
      targetBlockId: string,
      opRefs: OpRef[],
      previousContent: string,
      restoredContent: string,
      isPage: boolean,
      spaceId: string | null,
    ) => {
      try {
        const resp = unwrap(
          await editBlock(targetBlockId, previousContent, { base: restoredContent }),
        )
        const written = resp.content ?? previousContent
        // Past its text, a write's ops are the defaults of the tags it gave.
        const defaults = [...opRefs.slice(1), ...resp.op_refs.slice(1)]
        if (defaults.length > 0) {
          unwrap(await commands.undoOps(defaults.toReversed()))
          dispatchPropertyChange({ block_id: targetBlockId, changed_keys: [] })
        }
        const { onNewAction, reanchorAfterRemoteOps } = useUndoStore.getState()
        applyRestoredContentToStore(targetBlockId, written, (pageId) =>
          // The page's stack holds the defaults that are gone, so it starts over.
          defaults.length > 0 ? reanchorAfterRemoteOps(pageId) : onNewAction(pageId, resp.op_refs),
        )
        if (isPage) renamePage(targetBlockId, written, spaceId)
        reloadHistory()
        notify.success(t('history.restoreUndone'))
      } catch (err) {
        logger.error('HistoryPanel', 'Failed to undo restore', { blockId: targetBlockId }, err)
        notify.error(t('history.restoreUndoFailed'))
      }
    },
    [reloadHistory, t],
  )

  const handleRestore = useCallback(
    async (entry: HistoryEntry) => {
      if (!blockId) return
      // Guard with the SAME predicate that derives `restorableEntries`, and
      // surface feedback instead of silently no-op'ing on a non-restorable
      // entry (or one whose payload lacks `to_text`).
      const toText = getRestorableText(entry)
      if (toText == null) {
        logger.warn('HistoryPanel', 'Restore invoked on a non-restorable entry — ignoring', {
          blockId,
          opId: entry.seq,
          opType: entry.op_type,
        })
        notify.error(t('history.notRestorable'))
        return
      }
      // Capture the active space in the restore click's own tick, ahead of the
      // `getBlock` snapshot and the `editBlock` write below. See
      // `@/stores/page-rename`.
      const spaceId = useSpaceStore.getState().currentSpaceId
      try {
        // Snapshot the current block content for the toast's Undo action, and
        // its `block_type` alongside it: the same `getBlock` read tells us
        // whether this restore is a PAGE title revert. A missing snapshot
        // (fresh block, transient IPC glitch) is tolerated: the restore still
        // proceeds, without an Undo offer or the fan-out determination.
        let previousContent: string | null = null
        let isPage = false
        try {
          const current = unwrap(await commands.getBlock(blockId))
          previousContent = current.content ?? ''
          isPage = current.block_type === 'page'
        } catch (snapshotErr) {
          logger.warn(
            'HistoryPanel',
            'Could not snapshot block before restore — Undo will be unavailable',
            { blockId, opId: entry.seq },
            snapshotErr,
          )
        }

        const resp = unwrap(await editBlock(blockId, toText, { replaceAll: true }))
        applyRestoredContentToStore(blockId, toText, (pageId) =>
          useUndoStore.getState().onNewAction(pageId, resp.op_refs),
        )
        // A restored PAGE block's `content` IS its title, and `editBlock` only
        // writes the raw block row, so the picker's name caches, open tabs and
        // recents would keep the pre-revert title. `renamePage`
        // (`@/stores/page-rename`) is the fan-out entry point every rename
        // surface routes through; it does no IPC of its own. Ordinary blocks
        // must NOT take this branch, hence gating on the block's `block_type`.
        if (isPage) renamePage(blockId, toText, spaceId)
        reloadHistory()

        if (previousContent != null) {
          const captured = previousContent
          offerUndo(
            t('history.revertedSuccessfully'),
            resp.op_refs,
            () => void handleUndoRestore(blockId, resp.op_refs, captured, toText, isPage, spaceId),
            { kind: 'success' },
          )
        } else {
          notify.success(t('history.revertedSuccessfully'))
        }
      } catch (err) {
        logger.error(
          'HistoryPanel',
          'Failed to restore from history',
          { blockId, opId: entry.seq },
          err,
        )
        notify.error(t('history.revertPanelFailed'))
      }
    },
    [blockId, t, handleUndoRestore, reloadHistory],
  )

  // Keyboard browse: ↓/↑ navigate restorable rows (focused row auto-expands),
  // Enter restores the focused row. Skips non-restorable rows so the cursor
  // never gets "stuck" on a non-actionable entry.
  const restorableEntries = useMemo(
    () => filteredEntries.filter((entry) => getRestorableText(entry) !== null),
    [filteredEntries],
  )

  const handlePanelKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLUListElement>) => {
      if (restorableEntries.length === 0) return
      const currentIdx = restorableEntries.findIndex((entry) => entryKey(entry) === expandedKey)

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const next = currentIdx < 0 ? 0 : Math.min(restorableEntries.length - 1, currentIdx + 1)
        const target = restorableEntries[next]
        if (target) {
          // Latch keyboard-nav intent BEFORE the state update so the
          // post-render focus effect knows this came from arrow keys.
          pendingKeyboardFocusRef.current = true
          setExpandedKey(entryKey(target))
        }
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        const prev = currentIdx <= 0 ? 0 : currentIdx - 1
        const target = restorableEntries[prev]
        if (target) {
          pendingKeyboardFocusRef.current = true
          setExpandedKey(entryKey(target))
        }
        return
      }
      if (e.key === 'Enter' && currentIdx >= 0) {
        e.preventDefault()
        const target = restorableEntries[currentIdx]
        // `handleRestore` toasts + logs its own failure; never rejects.
        if (target) void handleRestore(target)
      }
    },
    [restorableEntries, expandedKey, handleRestore],
  )

  // Scroll the expanded row into view when it changes via keyboard.
  useEffect(() => {
    if (!listRef.current) return
    if (!listRef.current.contains(document.activeElement)) return
    const el = listRef.current.querySelector(
      `[data-block-history-item][data-entry-key="${expandedKey}"]`,
    ) as HTMLElement | null
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [expandedKey])

  // Keep DOM focus in sync with `expandedKey`. Without this, `↓`/`↑` move
  // expansion state but focus stays on the originally-focused row, so a
  // subsequent `Enter` double-fires: the focused row's `handleRowKeyDown`
  // toggles ITS expansion AND `handlePanelKeyDown` restores the (different)
  // expanded row. Focus moves when `pendingKeyboardFocusRef` was latched
  // (covering the unmount-blur race) or focus is already inside the list;
  // never when the expansion came from a click outside the list. A collapse
  // leaves no Restore button to focus.
  useEffect(() => {
    if (!listRef.current) return
    const fromKeyboard = pendingKeyboardFocusRef.current
    pendingKeyboardFocusRef.current = false
    const focusInList = listRef.current.contains(document.activeElement)
    if (!fromKeyboard && !focusInList) return
    const btn = restoreButtonRef.current
    if (btn) btn.focus()
  }, [expandedKey])

  const handleExpandToggle = useCallback(
    (entry: HistoryEntry, opening: boolean) => {
      // Single-expansion model: opening row N collapses any other, and
      // clicking the active row again collapses it. Expanding also lazily
      // hydrates the `t('history.diffMode.justThisChange')` diff so the bottom
      // toggle has data ready when the user switches modes.
      if (opening) {
        setExpandedKey(entryKey(entry))
        if (entry.op_type === 'edit_block') void handleToggleDiff(entry)
      } else {
        setExpandedKey(null)
      }
    },
    [handleToggleDiff],
  )

  if (!blockId) {
    return <EmptyState message={t('history.selectBlockEmpty')} compact />
  }

  return (
    <div className="history-panel space-y-4">
      <HistoryFilterBar opTypeFilter={opTypeFilter} onFilterChange={setOpTypeFilter} />

      <ListViewState
        loading={loading}
        items={filteredEntries}
        skeleton={<LoadingSkeleton count={2} height="h-14" className="history-panel-loading" />}
        empty={<EmptyState icon={Clock} message={t('history.noHistoryEmpty')} />}
      >
        {(items) => (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- intentional keyboard-event delegation: arrow/enter keys bubble up from the focused row buttons to drive list navigation. The interactive controls are the row <button>s; the <ul> only routes keys, so it must not claim an interactive role.
          <ul
            ref={listRef}
            className="history-list space-y-0 list-none p-0 m-0 focus:outline-none [overflow-anchor:none]"
            // List-level keydown handler; tabIndex=-1 keeps the list outside
            // the tab order while still accepting keys delegated from rows.
            tabIndex={-1}
            onKeyDown={handlePanelKeyDown}
            data-testid="history-panel-list"
          >
            {items.map((entry, i) => {
              const key = entryKey(entry)
              const isExpanded = expandedKey === key
              return (
                <BlockHistoryItem
                  key={key}
                  blockId={blockId}
                  entry={entry}
                  index={i}
                  isExpanded={isExpanded}
                  writes={writes + structureKey}
                  isLoadingDiff={loadingDiffs.has(key)}
                  diffSpans={diffCache.get(key)}
                  onExpandToggle={handleExpandToggle}
                  onRestore={(restored) => void handleRestore(restored)}
                  // Only the expanded row gets the ref so the focus effect
                  // targets a single, current button. The conditional spread
                  // keeps the optional prop omitted on collapsed rows
                  // (`exactOptionalPropertyTypes`).
                  {...(isExpanded ? { restoreButtonRef } : {})}
                />
              )
            })}
          </ul>
        )}
      </ListViewState>

      <LoadMoreButton
        hasMore={hasMore}
        loading={loading}
        onLoadMore={loadMore}
        className="history-load-more"
      />
    </div>
  )
}
