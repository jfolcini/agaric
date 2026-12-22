//! Op log compaction command handlers.

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::db::{ReadPool, WriteCtx};
use crate::materializer::MaterializeTask;
use agaric_core::error::AppError;

use super::*;

/// Minimum retention period accepted by [`compact_op_log_cmd_inner`].
///
/// Hard floor at the IPC boundary so a buggy Settings tab or malformed
/// IPC payload supplying `0` cannot purge the entire op log down to the
/// snapshot frontier in one shot. AGENTS.md invariant 1 ("op log is strictly
/// append-only … except compaction") relies on the user explicitly opting
/// in to a retention window; this guard is the second line of defence.
pub const MIN_RETENTION_DAYS: u64 = 7;

/// A link between two pages (for graph visualization).
///
/// Both endpoints decode via [`agaric_core::ulid::UlidInline`] — a heap-free
/// inline ULID (#2371) that avoids the per-edge `String` allocations of
/// the hot `list_page_links_inner` bulk-decode path. Liveness is still
/// guaranteed by the SQL itself, which filters `src_deleted = 0`,
/// `tgt_deleted = 0` and `tgt_is_page = 1` on both source and target
/// Pages (invariant #9 enforced in the query rather than the type).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, sqlx::FromRow, specta::Type)]
pub struct PageLink {
    pub source_id: agaric_core::ulid::UlidInline,
    pub target_id: agaric_core::ulid::UlidInline,
    pub ref_count: i64,
}

/// Result of a point-in-time restore operation.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct RestoreToOpResult {
    /// Number of ops that were successfully reverted.
    pub ops_reverted: u64,
    /// Number of non-reversible ops (purge_block, delete_attachment) skipped.
    pub non_reversible_skipped: u64,
    /// Individual undo results for each reverted op.
    pub results: Vec<UndoResult>,
}

/// Statistics about the op log, returned by [`get_compaction_status`].
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type)]
pub struct CompactionStatus {
    pub total_ops: i64,
    pub oldest_op_date: Option<i64>,
    pub eligible_ops: i64,
    pub retention_days: u64,
}

/// Result of an op log compaction, returned by [`compact_op_log_cmd`].
///
/// #4699 dropped the `snapshot_id` field: compaction no longer writes a
/// snapshot blob, so there was no id to report and the field was always null.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type)]
pub struct CompactionResult {
    pub ops_deleted: i64,
}

/// Inner implementation for [`get_compaction_status`], testable without Tauri state.
#[instrument(skip(pool), err(level = "info"))]
pub async fn get_compaction_status_inner(pool: &SqlitePool) -> Result<CompactionStatus, AppError> {
    let total_ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await?;

    let oldest_op_date: Option<i64> = sqlx::query_scalar!("SELECT MIN(created_at) FROM op_log")
        .fetch_one(pool)
        .await?;

    // SAFETY: (j). `DEFAULT_RETENTION_DAYS = 90u64`, a
    // compile-time constant well below `i64::MAX`. `u64::cast_signed`
    // is the documented happy-path conversion to `i64` for values that
    // fit; here the bound (90) is many orders of magnitude smaller, so
    // the cast is infallible.
    let cutoff = chrono::Utc::now()
        - chrono::Duration::days(agaric_sync::snapshot::DEFAULT_RETENTION_DAYS.cast_signed());
    let cutoff_ms = cutoff.timestamp_millis();

    let eligible_ops: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE created_at < ?",
        cutoff_ms
    )
    .fetch_one(pool)
    .await?;

    Ok(CompactionStatus {
        total_ops,
        oldest_op_date,
        eligible_ops,
        retention_days: agaric_sync::snapshot::DEFAULT_RETENTION_DAYS,
    })
}

/// Tauri command: return op log compaction statistics for the UI.
#[tauri::command]
#[specta::specta]
pub async fn get_compaction_status(
    pool: State<'_, ReadPool>,
) -> Result<CompactionStatus, AppError> {
    get_compaction_status_inner(&pool.0)
        .await
        .map_err(sanitize_internal_error)
}

/// The purge alone, which [`save_engines_then_compact`] runs after its save.
///
/// `ops_deleted` is the number of rows the purge actually removed.
#[instrument(skip(pool), fields(retention_days), err(level = "info"))]
pub async fn compact_op_log_cmd_inner(
    pool: &SqlitePool,
    retention_days: u64,
) -> Result<CompactionResult, AppError> {
    // Reject pathologically small retention windows at the IPC boundary
    // before any DB work. retention_days = 0 would otherwise set cutoff = now()
    // and purge the entire op log down to the snapshot frontier.
    if retention_days < MIN_RETENTION_DAYS {
        return Err(AppError::validation("retention_days.too_small".into()));
    }

    let real_deleted_count = agaric_sync::snapshot::compact_op_log(pool, retention_days)
        .await?
        .unwrap_or(0);

    // `CompactionResult.ops_deleted` is `i64`; the real count is at
    // most the number of rows in `op_log` and cannot exceed `i64::MAX`
    // in any realistic deployment.
    let ops_deleted: i64 = i64::try_from(real_deleted_count)
        .expect("invariant: op_log row count fits in i64 in any realistic deployment");
    Ok(CompactionResult { ops_deleted })
}

/// Save the engines, then purge: what [`compact_op_log_cmd`] and the daily
/// job (`maintenance::op_log_compact`) both run.
///
/// The purge deletes ops above the apply cursor too, the ones boot replay
/// restores an engine from, so a snapshot pass puts them in `loro_doc_state`
/// first. A pass that left a dirty engine unwritten purges nothing: those ops
/// are then all that boot can restore that engine from. So are the ops a
/// failed boot replay left out of the engines, until the next boot.
#[instrument(skip(pool, materializer), err(level = "info"))]
pub async fn save_engines_then_compact(
    pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    retention_days: u64,
) -> Result<CompactionResult, AppError> {
    if materializer.loro_state().registry.did_boot_leave_ops_out() {
        return Err(AppError::Snapshot(
            "the last launch could not apply every change, so no history was removed; \
             restart Agaric and try again"
                .into(),
        ));
    }
    let pass =
        agaric_engine::loro::snapshot::save_engines_and_advance_cursor(pool, materializer).await;
    if pass.persisted_through.is_none() {
        return Err(AppError::Snapshot(
            "an engine could not be saved, so no history was removed".into(),
        ));
    }
    compact_op_log_cmd_inner(pool, retention_days).await
}

/// Tauri command: trigger op log compaction.
///
/// The frontend is responsible for confirming with the user before calling
/// this command. `retention_days` controls how far back ops are retained.
///
/// A successful compaction that actually deleted ops enqueues
/// `CleanupOrphanedAttachments` so attachments whose owning block was
/// just purged get swept. The daily `cleanup_orphaned_attachments_tick`
/// maintenance job in `lib.rs` covers the case where the user never triggers
/// compaction.
#[tauri::command]
#[specta::specta]
pub async fn compact_op_log_cmd(
    ctx: State<'_, WriteCtx>,
    retention_days: u64,
) -> Result<CompactionResult, AppError> {
    let result = save_engines_then_compact(ctx.pool(), ctx.materializer(), retention_days)
        .await
        .map_err(sanitize_internal_error)?;

    // Only fire the GC when compaction actually purged ops. The early
    // -return path (no eligible ops) reaches here with ops_deleted = 0
    // and nothing on disk has changed, so the sweep would be pointless
    // queue churn.
    if result.ops_deleted > 0
        && let Err(e) = ctx
            .materializer()
            .try_enqueue_background(MaterializeTask::CleanupOrphanedAttachments)
    {
        tracing::warn!(
            error = %e,
            ops_deleted = result.ops_deleted,
            "failed to enqueue CleanupOrphanedAttachments after compaction",
        );
    }

    Ok(result)
}
