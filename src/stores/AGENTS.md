# Zustand stores

> Store layout is in root [AGENTS.md § Frontend Architecture](../../AGENTS.md#frontend-architecture); store tests in [`__tests__/AGENTS.md`](__tests__/AGENTS.md). This file: rules for code that writes through a store.

## Optimistic and async writers

Check every new or changed writer against each rule; tests rarely catch these races.

1. **Serialize per block.** Writers that read slot or content state before an `await` chain through `enqueueMove` (`page-blocks.ts`), or a two-press sequence computes both requests from one snapshot.
2. **Snapshot inside the queued run**, not before `enqueueMove`, or the queue serializes calls that still read stale state.
3. **Rollback is reference-guarded.** On failure, restore only if live state still equals what this call wrote; otherwise `load()`. `edit` and `rollbackProvisionalMove` (`page-blocks-move.ts`) are the reference.
4. **Never coalesce into an undo entry whose undo is in flight** (`undoInProgressEntry` in `undo.ts`); it jams Ctrl+Z.
5. **An undo entry carries the op refs of every write it covers**, clears included (the command returns `WithOps` through `capture_op_refs`): one ref-less write drops the entry to positional undo, which can take back an unrelated edit in the same window.
6. **A load must not revert a write in flight.** An optimistic writer calls `holdLoads()` from its store write until its command answers: the load generation orders loads only against each other, so a reload whose snapshot predates the write puts the old state back.
7. **A write sent on leaving a page registers with `trackPageFlush(pageId, outcome)`** (`page-blocks.ts`): the reopened page is a fresh store whose load can read before that write commits, and only a tracked flush makes it read again.
8. **A view switch or discard that must see the last save awaits `whenEditsSettle(blockId)`** first: a load that reads before the save lands opens the next view on the text from before it.

A callee that catches and logs its own error defeats the caller's abort or rollback: let it throw, or return a result the caller checks.

## Writes outside the page store

A local command that appends an op needs no cache helper call: the change feed's `blocks:changed` drops the caches of its domains once the background rebuild has run (`invalidateDomains`, `src/hooks/derived-caches.ts`). The helpers (`invalidatePropertyCaches`, `invalidateNameCaches`, `recordBlockPropertyChange`, `recordGraphStructureChange`, `recordAttachmentInvalidation`, `invalidatePageBrowserData`, `invalidateCalendarPageDates`) stay for a write that appends no op (Settings › Rebuild) and for out-of-band paths; a targeted bus event that carries data (`notifyPagesRemoved`, `renamePage`) stays too. A restore, a page removal (`notifyPagesRemoved`) and a page-store write also call `recordGraphStructureChange` at once, which expires subtrees prefetched before them (`src/lib/prefetch-page-subtree.ts`); the feed comes too late for that.

The feed reloads no page store. A backend change that does not go through the optimistic page-store path (sync, MCP, quick capture, import, restore, undo, drag reschedule) leaves mounted stores stale, and its writer reloads them (#6545). Call `reloadChangedPageStores(changedPageIds)` (`src/hooks/useSyncEvents.ts`), which reloads, re-anchors undo, preloads the resolve cache and runs `invalidateDerivedCaches`; an absent or empty set reloads every mounted store, so a write that touches no page does not call it. A space-keyed op (a select option rename) passes `{ reanchorUndo: false }`: it shifts no page's positional undo, and re-anchoring would drop a pending redo. Never hand-roll a subset of what `reloadChangedPageStores` does.

A page deleted, trashed, moved to another space or found gone leaves every tab through `useTabsStore.getState().removePages(ids)` (`src/stores/tabs.ts`), never `goBack`, which closes only the active tab and can land on another tab showing the same page.

A subscriber to `invalidateNameCaches` (`src/lib/name-change-bus.ts`) re-issues its lookup (a `reloadKey`, as in `useBlockTags`) and discards the answer in flight; dropping cached "not found" answers is not enough. A sync fires it on `sync:complete`, before the cache rebuild commits, and again on `blocks:changed`, after it. An effect's `cancelled` flag flips only when React commits the bump, so a hook that caches settled answers also bumps a ref in the subscriber and has the lookup compare it (`nameChangesRef` in `useTagResolution`); otherwise a stale answer landing before that commit settles the name as unknown for good.

The TanStack client's default `staleTime` is infinite (`src/lib/query-client.ts`). A query whose key does not change with the event that changes its answer sets `staleTime: 0` or is invalidated by that event.
