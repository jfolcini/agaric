mod change_feed;
mod consumer;
mod coordinator;
mod dedup;
mod dispatch;
mod handlers;
mod metrics;
pub mod retry_queue;
#[cfg(test)]
mod tests;
use agaric_store::op_log::OpRecord;
#[cfg(test)]
use consumer::process_single_foreground_task;
pub use coordinator::{BackgroundEnqueueOutcome, Materializer};
#[cfg(test)]
use dedup::dedup_tasks;
// Test-only: lets the inbound-purge parity test build a local-purge oracle DB.
#[cfg(any(test, feature = "test-util"))]
pub use handlers::purge_block_sql_cascade;
// Cohort collectors and the descendant fan-out for the LOCAL delete / restore
// command paths (see `handlers`): capture the cohort and space before the SQL
// soft-delete, drive them onto the engine before commit, and repair the
// restored cohort's link edges and FTS rows themselves because
// `invalidations_for_op` sees only the seed's id.
pub(crate) use handlers::dispatch_cohorts;
pub use handlers::{
    collect_delete_cohort, collect_restore_cohort, dispatch_delete_descendants,
    dispatch_restore_ancestors, dispatch_restore_descendants, reindex_purge_referrers_fts,
    reindex_restored_cohort_fts, reindex_restored_cohort_links, remove_deleted_cohort_fts,
    seed_restored_cohort_repairs_tx,
};
// The apply-projection entry point the LOCAL command sites call
// (`advance_cursor = false`).
pub use handlers::apply_op_projected;
// Test-only: the reconciliation oracle drives `page_link_cache` maintenance
// from production's own per-op fan-out table, so a task the dispatcher forgets
// to enqueue shows up as a divergence rather than an untested assumption.
#[cfg(any(test, feature = "test-util"))]
pub use dispatch::invalidations_for_op;
// Test-only: the app-crate snapshot-sized-import test sizes its fixture from it.
#[cfg(any(test, feature = "test-util"))]
pub use dispatch::SYNC_BLOCK_LINKS_PER_BLOCK_MAX;
// The change feed tells the frontend which caches an op staled.
pub use change_feed::{ChangeDomain, ChangeFeed, PendingChanges};
#[cfg(any(test, feature = "test-util"))]
pub use coordinator::INBOUND_REBUILD_DEBOUNCE;
pub use dispatch::CommitOp;
pub use dispatch::FULL_CACHE_REBUILD_TASKS;
pub use dispatch::{
    clear_inbound_tag_inheritance_rebuild, inbound_tag_inheritance_marker,
    seed_inbound_sync_rebuilds_tx, seed_inbound_tag_inheritance_rebuild_tx,
};
// The `move_same_page` hint producer; the local move command is its caller. It
// lives next to `invalidations_for_op`'s `MoveBlock` arm because the condition
// it encodes (`page_id` unchanged AND a real page, so the roll-up key cannot
// move) is a property of the skip, not of the move.
pub use dispatch::move_same_page_hint;
// Test-only: command-level tests drive the GC pass directly (delete defers byte
// reclamation to it).
#[cfg(any(test, feature = "test-util"))]
pub use handlers::cleanup_orphaned_attachments;
// Test-only: the retention window that pass honours.
#[cfg(any(test, feature = "test-util"))]
pub use handlers::DELETED_ATTACHMENT_RETENTION_MS;
// Getters over monotonic process-global `AtomicU64` counters, for the OTel
// metrics pipeline (`observability::metrics`).
pub use handlers::descendant_fanout_dropped_count;
pub use handlers::sql_only_fallback_count;
pub use metrics::{QueueMetrics, StatusInfo, SyncStatus};
// Test-only: the app crate's `materializer_app_tests` reach the queue handlers
// through `test-util`.
#[cfg(any(test, feature = "test-util"))]
pub use handlers::{
    GC_RACE_RENDEZVOUS, age_past_reap_window, handle_background_task,
    handle_background_task_metered, handle_foreground_task,
};
// Pinned from `agaric-sync`, which sees both halves of the pair: the transport
// receive timeout against the unreferenced-attachment reap window.
pub use handlers::UNREFERENCED_REAP_AFTER;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub enum MaterializeTask {
    /// The record is `Arc`-wrapped so cloning the task (the retry arms in
    /// `consumer.rs`) is a refcount bump rather than a deep clone of its
    /// owned `String` payloads.
    ApplyOp(Arc<OpRecord>),
    /// A boot-replay op. Identical to [`ApplyOp`](Self::ApplyOp) in
    /// every respect (dedup, retry, metrics, cursor advance) EXCEPT that it
    /// applies as a replayed op: with the replay-owned reprojection-deferral
    /// sink, in `ApplyMode::ReplaySuppressed`, so each replayed create/move
    /// records its touched sibling group into this sink instead of reprojecting
    /// inline. The replay driver drains the sink once, after the whole replay
    /// flushes, to reproject each touched parent ONCE from the engine's final
    /// state.
    ///
    /// The suppression mode is explicit per op rather than an ambient global:
    /// a concurrent live op arrives as a plain `ApplyOp` and reprojects inline,
    /// so it can never inherit replay suppression. A failed replay op that
    /// exhausts retries persists as a `ReplayApplyOp` retry row (the sink is
    /// dropped), and the sweep brings it back with no sink, in
    /// `ApplyMode::ReplayRouted`: replay routing, inline reprojection.
    ///
    /// Boot replay enqueues [`ReplayApplyOps`](Self::ReplayApplyOps) chunks;
    /// this per-op shape is what a failed chunk falls back to.
    ReplayApplyOp(
        Arc<OpRecord>,
        Option<crate::apply::kernel::ReplayDirtyParents>,
    ),
    /// A boot-replay chunk: [`BatchApplyOps`](Self::BatchApplyOps)
    /// applied in `ApplyMode::ReplaySuppressed` with the replay-owned sink, so
    /// one `BEGIN IMMEDIATE` transaction applies the whole chunk and advances
    /// the cursor once.
    /// The consumer re-applies a failed chunk as one
    /// [`ReplayApplyOp`](Self::ReplayApplyOp) per record, so a bad op keeps its
    /// per-op retry and retry-queue outcome while its siblings apply.
    ReplayApplyOps(Arc<Vec<OpRecord>>, crate::apply::kernel::ReplayDirtyParents),
    /// `Arc`-wrapped so cloning the task for the retry arms is a refcount bump
    /// rather than a deep clone of a potentially multi-thousand-op chunk.
    BatchApplyOps(Arc<Vec<OpRecord>>),
    RebuildTagsCache,
    /// Incremental, single-tag refresh of `tags_cache.usage_count` after an
    /// `add_tag` / `remove_tag` op: only the affected tag's count can change,
    /// so `cache::refresh_tag_usage_count` avoids a full `RebuildTagsCache`
    /// per tag click.
    RefreshTagUsageCount {
        tag_id: Arc<str>,
    },
    RebuildPagesCache,
    /// Full-table recompute of `pages_cache.{inbound_link_count,
    /// child_block_count}`. Enqueued ONLY on the snapshot/sync RESET path
    /// (after `RebuildPagesCache` re-inserts the page rows), where the wipe
    /// leaves both columns at 0. Per-op page mutations maintain the counts
    /// in-tx and do not enqueue it: it costs O(pages) correlated subqueries.
    RebuildPagesCacheCounts,
    RebuildAgendaCache,
    ReindexBlockLinks {
        block_id: Arc<str>,
    },
    /// The inbound-sync shape of [`Self::ReindexBlockLinks`] above the
    /// per-block threshold: every changed block of one import, run as a loop
    /// in the consumer. FTS and tag-refs collapse to a vault-wide rebuild
    /// there; `block_links` has none (`RebuildPageLinkCache` folds the table,
    /// it does not re-derive it). Not persisted by the retry queue, like
    /// `RebuildFtsIndex`: it is enqueued with one blocking send, never shed.
    ReindexBlockLinksBatch {
        block_ids: Arc<[Arc<str>]>,
    },
    /// Incremental reindex of `block_tag_refs` for a single
    /// block after a content mutation. Mirrors `ReindexBlockLinks`.
    ReindexBlockTagRefs {
        block_id: Arc<str>,
    },
    UpdateFtsBlock {
        block_id: Arc<str>,
    },
    ReindexFtsReferences {
        block_id: Arc<str>,
    },
    RemoveFtsBlock {
        block_id: Arc<str>,
    },
    RebuildFtsIndex,
    FtsOptimize,
    CleanupOrphanedAttachments,
    RebuildTagInheritanceCache,
    RebuildProjectedAgendaCache,
    /// One block's `projected_agenda_cache` rows, after a property op
    /// on that block (`cache::update_projected_agenda_block`).
    UpdateProjectedAgendaBlock {
        block_id: Arc<str>,
    },
    RebuildPageIds,
    /// Incremental `page_id` maintenance for a single newly created block.
    /// The new block has no descendants; its `page_id` is simply its parent's
    /// `page_id`. Avoids the full O(N) recursive-CTE rebuild on `create_block`.
    SetBlockPageId {
        block_id: Arc<str>,
    },
    /// Full-vault recompute of `block_tag_refs`. Fires on
    /// delete / restore / purge and from the boot-time "table is empty"
    /// fallback.
    RebuildBlockTagRefsCache,
    /// Full-vault recompute of `page_link_cache`
    /// (the page-level roll-up of `block_links`). Fires on delete /
    /// restore / purge and from the boot-time "table is empty" fallback.
    /// Per-content-edit invalidation rolls up
    /// inside the [`MaterializeTask::ReindexBlockLinks`] handler.
    RebuildPageLinkCache,
    /// The background tasks of every op one commit wrote, in one queue slot
    /// ([`Materializer::dispatch_commit`]): sent one by one, a batch command at
    /// its cap offers the channel several times its capacity before the
    /// consumer runs, and the surplus is shed. The consumer unpacks it into the
    /// drain it arrived in, so each task inside is deduped, retried and
    /// persisted on failure as it would be alone.
    CommitFanOut(Vec<MaterializeTask>),
    Barrier(Arc<tokio::sync::Notify>),
}

const FOREGROUND_CAPACITY: usize = 256;
const BACKGROUND_CAPACITY: usize = 1024;
const QUEUE_PRESSURE_NUMERATOR: usize = 3;
const QUEUE_PRESSURE_DENOMINATOR: usize = 4;

#[derive(Deserialize)]
struct CreateBlockHint {
    #[serde(default)]
    block_id: String,
    #[serde(default)]
    block_type: String,
}

/// Minimal projection of an `add_tag` / `remove_tag` payload: just the
/// `tag_id` that scopes the [`MaterializeTask::RefreshTagUsageCount`] enqueue.
#[derive(Deserialize)]
pub(super) struct TagOpHint {
    #[serde(default)]
    pub(super) tag_id: String,
}

// `dispatch::enqueue_background_tasks` reads `block_id` for the
// edit/delete/restore/purge arms straight from the cached
// `OpRecord::block_id` sidecar (populated at append-time)
// rather than re-parsing `record.payload`. `CreateBlockHint` still exists
// because the `create_block` arm also needs `block_type` (tag vs. page vs.
// content), which the sidecar doesn't carry.
