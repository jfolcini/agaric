use sqlx::SqlitePool;
use std::collections::HashSet;

use agaric_core::error::AppError;
use agaric_engine::draft::DraftWrite;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// A malformed id in `block_drafts` or the op log is a validation error, never
/// a silent no-match that resurrects a stale draft.
fn check_block_id_shape(block_id: &str) -> Result<(), AppError> {
    if !block_id.is_empty()
        && block_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Ok(());
    }
    Err(AppError::validation(format!(
        "block_id must be alphanumeric (ULID format), got: '{block_id}'"
    )))
}

/// Process a single draft: returns `Ok(true)` if the draft was recovered
/// (synthetic op created), `Ok(false)` if it was already flushed, and `Err`
/// for content over [`agaric_engine::block_ops::MAX_CONTENT_LENGTH`] — the reason is
/// at that check.
///
/// When recovering, both the op_log append and the `blocks.content` update
/// are wrapped in a single IMMEDIATE transaction — mirroring the production
/// path in `commands::edit_block_inner`. This ensures `blocks.content` is
/// always consistent with the op_log after recovery.
///
/// ## Materializer note
///
/// `recover_at_boot` receives the already-created materializer, and the
/// boot-time op-log replay (step 1.5) has fully drained the foreground
/// queue before the draft loop runs. The synthetic op is therefore
/// dispatched as a foreground `ApplyOp` after the recovery tx commits, so
/// the per-space `LoroEngine` (authoritative per `loro/snapshot.rs`)
/// observes the recovered content and the apply cursor advances over the
/// synthetic seq. Without this dispatch the engine misses the recovered
/// text permanently once a later op's `MAX`-semantics cursor advance leaps
/// past the synthetic seq — risking old-text resurrection on a later CRDT
/// merge or `save_all_engines`. Background cache rebuilds (tags, pages,
/// FTS, block_links) are still handled separately by
/// `refresh_caches_for_recovered_drafts`.
pub(super) async fn recover_single_draft(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &agaric_engine::materializer::Materializer,
    draft: &agaric_engine::draft::Draft,
    existing_block_ids: &HashSet<String>,
) -> Result<bool, AppError> {
    // If the block has been soft-deleted or doesn't exist in
    // the blocks table, the draft is orphan noise — skip the synthetic op
    // and report "already flushed" so the caller deletes the draft row.
    //
    // Uses the pre-computed set from the batch query in recover_at_boot
    // instead of a per-draft SELECT COUNT(*) — avoids the N+1 problem.
    //
    // Logged at warn level (not info) because an orphan draft for a
    // missing/deleted block usually means the parent was soft-deleted
    // Before the periodic `spawn_orphan_drafts_sweeper` (
    // wired session 671) ran — worth a breadcrumb.
    if !existing_block_ids.contains(draft.block_id.as_str()) {
        tracing::warn!(block_id = %draft.block_id, "skipping draft for missing/deleted block");
        return Ok(false);
    }

    // If the block's parent has been soft-deleted, skip recovery to avoid
    // creating an orphan block.
    let parent_valid: bool = sqlx::query_scalar!(
        r#"SELECT CASE
            WHEN b.parent_id IS NULL THEN 1
            WHEN EXISTS (SELECT 1 FROM blocks p WHERE p.id = b.parent_id AND p.deleted_at IS NULL) THEN 1
            ELSE 0
        END AS "valid: bool"
        FROM blocks b WHERE b.id = ?"#,
        draft.block_id
    )
    .fetch_one(pool)
    .await?;

    if !parent_valid {
        tracing::info!(block_id = %draft.block_id, "skipping draft: parent block is deleted or missing");
        return Ok(false);
    }

    check_block_id_shape(draft.block_id.as_str())?;
    let prev_edit = find_prev_edit(pool, draft.block_id.as_str(), device_id).await?;

    // The synthetic op and the `blocks.content` update land in one IMMEDIATE
    // transaction — same pattern as commands::edit_block_inner. The direct
    // content UPDATE keeps SQL consistent with op_log even if the engine
    // dispatch below fails.
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "draft_recovery").await?;
    let written = agaric_engine::draft::write_draft_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        draft,
        (prev_edit, None),
    )
    .await?;
    let record = match written {
        DraftWrite::Superseded => {
            tx.commit().await?;
            return Ok(false);
        }
        // Never append an over-cap op. `edit_block_inner` and the flush
        // paths reject this content, so recovery must not smuggle it into the
        // op log and on to peers. This LOSES that text, deliberately. The
        // `block_drafts` row stays, but nothing reads one back. `Err`, not
        // `Ok(false)`, because the caller deletes the row on either `Ok`.
        DraftWrite::Oversized(len) => {
            return Err(AppError::validation(format!(
                "draft content {len} exceeds maximum {}",
                agaric_engine::block_ops::MAX_CONTENT_LENGTH,
            )));
        }
        DraftWrite::Written { record, to_text } => {
            agaric_engine::block_ops::set_block_content(&mut tx, draft.block_id.as_str(), &to_text)
                .await?;
            record
        }
    };
    tx.commit().await?;

    // Dispatch the synthetic record to the materializer as a
    // foreground ApplyOp so the Loro engine applies the recovered content
    // and the apply cursor advances over the synthetic seq. The apply is
    // idempotent over the direct SQL write above (the EditBlock projection
    // writes the same content).
    //
    // If the enqueue fails, the op is committed to op_log but the
    // engine never observes it — it sits with `seq > cursor`, unapplied.
    // Returning `Ok(true)` here would let the caller push this block into
    // `drafts_recovered` and report a phantom success while the engine is
    // silently stale. Instead we escalate to `error!` and return `Err`, so
    // the caller funnels it into `draft_errors` (an honest failure report).
    // The committed op_log row is NOT rolled back — the SQL recovery is
    // intact and a later boot replay can still apply it; only the
    // success-claim is withheld.
    if let Err(e) = materializer
        .enqueue_foreground(agaric_engine::materializer::MaterializeTask::ApplyOp(
            std::sync::Arc::new(record),
        ))
        .await
    {
        tracing::error!(
            block_id = %draft.block_id,
            error = %e,
            "draft recovery: failed to enqueue synthetic edit op for engine \
             apply — the Loro engine has not observed the recovered content; \
             reporting recovery as failed rather than a phantom success (#1322)"
        );
        return Err(AppError::Channel(format!(
            "draft recovery: failed to enqueue synthetic edit op for block {}: {e}",
            draft.block_id
        )));
    }

    tracing::info!(block_id = %draft.block_id, "recovered unflushed draft");
    Ok(true)
}

/// Find the most recent edit head for a given block using DAG-based resolution.
///
/// ## DAG-based resolution, not `ORDER BY created_at DESC`
///
/// Uses [`agaric_engine::dag::get_block_edit_heads`] to discover all `edit_block`
/// heads across devices, then resolves to a single `(device_id, seq)`:
///
/// - **No edit heads**: falls back to the `create_block` op for the block
///   (the root of the edit chain). Returns `None` if no ops exist at all.
/// - **Single head**: returns it directly — the common single-device case.
/// - **Multiple heads** (concurrent edits from different devices): prefers
///   the local device's head (since this runs during crash recovery of a
///   local draft). Falls back to the highest-seq head if no local head
///   exists (defensive — shouldn't occur during local crash recovery).
///   Emits a `tracing::warn` for observability.
///
/// `ORDER BY created_at DESC` could select a causally-earlier op from a
/// device with a faster clock
/// over a causally-later op from a device with a slower clock.
///
/// The create_block fallback path uses the indexed op_log.block_id
/// column (migration 0030) for O(log N) lookups instead of json_extract
/// across the full table.
pub async fn find_prev_edit(
    pool: &SqlitePool,
    block_id: &str,
    device_id: &str,
) -> Result<Option<(String, i64)>, AppError> {
    check_block_id_shape(block_id)?;
    // Normalize to uppercase — BlockId serializes uppercase in JSON payloads.
    let bid_upper = block_id.to_ascii_uppercase();

    // Use DAG-based head resolution instead of created_at ordering.
    let heads = agaric_engine::dag::get_block_edit_heads(pool, &bid_upper).await?;

    match heads.len() {
        0 => {
            // No edit_block heads — fall back to the create_block op (root
            // of the edit chain). If no create_block exists either, there
            // are no ops for this block and prev_edit is None.
            // Deterministic LIMIT 1 — without an ORDER BY, SQLite is
            // free to return any matching row, so the create_block "chain
            // root" picked here could vary between runs. Order by
            // (created_at, device_id, seq) ascending so the earliest create
            // op (the true chain root) is always selected.
            let maybe_create = sqlx::query!(
                "SELECT device_id, seq FROM op_log \
                 WHERE block_id = ? \
                 AND op_type = 'create_block' \
                 ORDER BY created_at ASC, device_id ASC, seq ASC \
                 LIMIT 1",
                bid_upper
            )
            .fetch_optional(pool)
            .await?;
            Ok(maybe_create.map(|r| (r.device_id, r.seq)))
        }
        1 => {
            // Single head — use it directly. Common single-device case.
            Ok(Some(heads.into_iter().next().unwrap()))
        }
        _ => {
            // Multiple heads: concurrent edits from different devices.
            // For crash recovery, prefer the local device's head since we
            // are recovering a local draft. The sync orchestrator (when
            // built later) will handle merging divergent heads.
            tracing::warn!(
                block_id = %bid_upper,
                head_count = heads.len(),
                "multiple edit heads detected during crash recovery; \
                 preferring local device head"
            );

            if let Some(local_head) = heads.iter().find(|(dev, _)| dev == device_id) {
                Ok(Some(local_head.clone()))
            } else {
                // No local head among the edit heads — pick one
                // deterministically.
                //
                // This is a DAG-frontier tie-break, NOT a
                // causal ordering. The heads are a concurrent frontier
                // across devices, so per-device `seq`s are not comparable
                // (device A's seq 5 and device B's seq 5 are causally
                // unrelated); a `max_by_key(seq)` would pick an arbitrary,
                // device-naming-dependent head. We instead
                // sort on the full `(device_id, seq)` key so the choice is
                // explicit and reproducible across runs. This branch does
                // NOT occur during normal local crash recovery (the local
                // device owns at least one edit head whenever it has a
                // draft to recover, so the `find` above wins); it is a
                // defensive heuristic for a multi-device divergent frontier
                // that real sync-merge logic will eventually own.
                Ok(heads
                    .into_iter()
                    .max_by(|a, b| (a.0.as_str(), a.1).cmp(&(b.0.as_str(), b.1))))
            }
        }
    }
}
