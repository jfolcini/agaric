//! Draft autosave command handlers.

use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::db::{CommandTx, ReadPool, WriteCtx, WritePool};
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::draft;

use super::*;

/// Reject a draft whose stored content exceeds `MAX_CONTENT_LENGTH`.
///
/// Split out of [`flush_draft_inner`] (#4639), and private to it: this is the
/// SINGLE-draft contract, where an oversized draft is a caller-visible
/// [`AppError::Validation`] and the tx rolls back with the row intact.
/// [`flush_all_drafts_inner`] deliberately does the opposite — it `warn!`s and
/// skips the offender so the rest of the batch still flushes (#3262) — so it
/// must not route through this guard.
fn ensure_draft_within_max_content_length(content: &str) -> Result<(), AppError> {
    if content.len() > super::MAX_CONTENT_LENGTH {
        return Err(AppError::validation(format!(
            "draft content {} exceeds maximum {}",
            content.len(),
            super::MAX_CONTENT_LENGTH,
        )));
    }
    Ok(())
}

/// Flush a draft: look up the stored draft content, validate it, compute
/// `prev_edit`, write an `edit_block` op, and delete the draft row — all
/// inside a single `BEGIN IMMEDIATE` transaction.
///
/// Behavior:
/// - **No draft for `block_id`** — no-op, returns `Ok(())`.
/// - **Target block missing or soft-deleted** — drops the orphan
///   draft (same tx), logs a `warn`, returns `Ok(())`. Avoids leaking
///   orphan `edit_block` ops into the append-only log.
/// - **Oversized content** (`stored.content.len() > MAX_CONTENT_LENGTH`)
///   — returns [`AppError::Validation`]; the draft row is **kept** (the tx
///   rolls back on early-return) so the user can edit it down. Never silently
///   truncated. Checked after the missing-or-deleted target check and
///   supersession, as in [`flush_all_drafts_inner`], so an oversized draft that is also orphaned
///   or superseded is reaped rather than erroring on every flush.
/// - **Happy path** — appends one `edit_block` op and deletes the draft row
///   atomically.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn flush_draft_inner(
    pool: &SqlitePool,
    device_id: &str,
    block_id: BlockId,
    materializer: &Materializer,
) -> Result<(), AppError> {
    let block_id_str = block_id.as_str();
    let mut tx = CommandTx::begin_immediate(pool, "flush_draft").await?;
    // #2651 — arm rollback-safe engine apply: the in-tx `apply_op_projected`
    // below mutates the per-space Loro engine in place; if this tx aborts the
    // engine is rewound so it never stays ahead of the rolled-back SQL
    // (mirrors `edit_block_inner`).
    tx.arm_engine_rollback(materializer.loro_state());

    // 1. Look up the stored draft (content + monotonic supersession anchor)
    //    inside the tx. No row → no-op.
    let stored = sqlx::query!(
        "SELECT content, draft_anchor_seq, draft_anchor_device \
         FROM block_drafts WHERE block_id = ?",
        block_id_str,
    )
    .fetch_optional(&mut **tx)
    .await?;
    let Some(draft_row) = stored else {
        // Nothing to flush. Nothing was written, but commit cleanly so the
        // BEGIN IMMEDIATE write-lock is released promptly rather than
        // dropped/rolled back. No record enqueued → no dispatch.
        tx.commit_without_dispatch().await?;
        return Ok(());
    };
    let content = draft_row.content;
    let draft_anchor_seq = draft_row.draft_anchor_seq;
    let draft_anchor_device = draft_row.draft_anchor_device;

    // 2. Verify the target block exists and is not soft-deleted.
    //    If absent, drop the orphan draft inside the same tx and bail.
    //    Also read `block_type` so the post-commit dispatch below can use
    //    the block-type-aware `enqueue_edit_background` (matching
    //    `edit_block_inner`'s narrower cache-rebuild fan-out).
    let target = sqlx::query!(
        "SELECT block_type FROM blocks WHERE id = ? AND deleted_at IS NULL",
        block_id_str,
    )
    .fetch_optional(&mut **tx)
    .await?;
    let Some(target) = target else {
        draft::delete_draft_in_tx(&mut tx, block_id_str).await?;
        // Orphan drop appends no op → nothing to dispatch.
        tx.commit_without_dispatch().await?;
        tracing::warn!(
            block_id = %block_id,
            "flush_draft: target block missing or soft-deleted; dropped orphan draft"
        );
        return Ok(());
    };
    let block_type = target.block_type;

    // 2b. #2651 — SUPERSESSION GUARD (mirrors
    //    `recovery::draft_recovery::recover_single_draft`). Unlike boot
    //    draft-recovery, the flush path previously had NO supersession check:
    //    a stale stored draft flushed AFTER a newer `edit_block`/`create_block`
    //    would land as the newest edit head and REGRESS the block's content on
    //    the next boot replay. The draft carries a MONOTONIC anchor
    //    `(draft_anchor_device, draft_anchor_seq)` — the local device's op-log
    //    high-water at save time (migration 0092). The draft is SUPERSEDED iff a
    //    block-scoped op exists with `device_id = <anchor device>` and
    //    `seq > draft_anchor_seq` (an op the draft's view had not yet seen —
    //    a pure per-device integer compare, clock-independent). A NULL anchor
    //    device (legacy/backfill) falls back to the recovering `device_id`, and
    //    the backfill anchor seq `0` means any existing op supersedes — the safe
    //    bias that defers to existing ops. When superseded we drop the stale
    //    draft row and append/apply NOTHING.
    let anchor_device = draft_anchor_device.as_deref().unwrap_or(device_id);
    let bid_upper = block_id_str.to_ascii_uppercase();
    let superseding: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE block_id = ?1 \
         AND op_type IN ('edit_block', 'create_block') \
         AND device_id = ?2 \
         AND seq > ?3",
        bid_upper,
        anchor_device,
        draft_anchor_seq
    )
    .fetch_one(&mut **tx)
    .await?;
    if superseding > 0 {
        draft::delete_draft_in_tx(&mut tx, block_id_str).await?;
        tx.commit_without_dispatch().await?;
        tracing::info!(
            block_id = %block_id,
            "flush_draft: draft superseded by a newer edit; dropped stale draft"
        );
        return Ok(());
    }

    // 3. Enforce MAX_CONTENT_LENGTH. Returning Err here drops `tx`
    //    without commit, so the row stays — the user can edit it down.
    //    Last of the three guards, matching `flush_all_drafts_inner`: an
    //    oversized draft whose block is gone or superseded is reaped above
    //    rather than erroring forever on a row nothing can flush.
    ensure_draft_within_max_content_length(&content)?;

    // 4. What the edit overwrites (same logic as edit_block_inner) inside the
    //    tx. Delegates to the shared helper in
    //    `commands::blocks::crud` so both call sites stay in lockstep.
    let overwrites = super::blocks::find_prev_edit_in_tx(&mut tx, block_id_str).await?;

    // 5. Append the edit_block op + delete the draft row, on the outer tx.
    //    `flush_draft_in_tx` returns the `OpRecord`. #2651: mirror
    //    `edit_block_inner` — route the just-appended record through the SINGLE
    //    collapsed apply-projection entry point (`apply_op_projected`) IN this
    //    same tx so `blocks.content` is written and the per-space Loro engine
    //    is updated ATOMICALLY with the op append. `advance_cursor = false`:
    //    the snapshot pass, not the command, moves the apply cursor past LOCAL
    //    ops (#5418; see `apply_op_projected`). Without this the op sat
    //    unmaterialized until the next boot replay — SQL/engine stayed stale
    //    after an unmount flush (typing appeared reverted on navigate-back;
    //    FTS/link reindex indexed the pre-flush text). The returned
    //    `ApplyEffects` is empty for Edit, so it is discarded.
    let record =
        draft::flush_draft_in_tx(&mut tx, device_id, block_id_str, &content, overwrites).await?;
    crate::materializer::apply_op_projected(&mut tx, &record, materializer.loro_state(), false)
        .await?;
    // Block-type-aware dispatch (matches `edit_block_inner`): the background
    // `ReindexBlockLinks` task is the sole writer of the `page_link_cache`
    // rollup that the in-tx `apply_op_projected` does NOT maintain.
    tx.enqueue_edit_background(record, block_type);

    tx.commit_and_dispatch(materializer).await?;
    Ok(())
}

/// Missing-or-deleted target check for one [`flush_all_drafts_inner`] iteration: resolve the
/// draft's target block, or drop the draft as an orphan.
///
/// Returns `Some(block_type)` when the target is live — the caller needs it for
/// the block-type-aware post-commit dispatch. Returns `None` after DELETING the
/// orphan `block_drafts` row on the caller's tx and logging it, in which case
/// the caller counts the row as consumed and moves on. The caller still owns
/// the single commit.
///
/// Split out of the loop body (#4639) and private to it: [`flush_draft_inner`]
/// commits and returns on the same condition, and logs under its own
/// `flush_draft:` prefix.
async fn resolve_or_drop_orphan_draft_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    block_id: &str,
) -> Result<Option<String>, AppError> {
    let target = sqlx::query!(
        "SELECT block_type FROM blocks WHERE id = ? AND deleted_at IS NULL",
        block_id,
    )
    .fetch_optional(&mut **tx)
    .await?;
    let Some(target) = target else {
        draft::delete_draft_in_tx(&mut *tx, block_id).await?;
        tracing::warn!(
            block_id = %block_id,
            "flush_all_drafts: target block missing or soft-deleted; dropped orphan draft"
        );
        return Ok(None);
    };
    Ok(Some(target.block_type))
}

/// #2651 supersession guard for one [`flush_all_drafts_inner`] iteration: if a
/// newer block-scoped op exists past this draft's monotonic anchor seq, delete
/// the stale `block_drafts` row on the caller's tx and report it dropped.
///
/// Returns `true` when the row was deleted — the caller counts it as consumed
/// and moves to the next draft. Writes only through the passed-in transaction;
/// the caller still owns the single commit.
///
/// Split out of the loop body (#4639) and private to it. The single-draft
/// [`flush_draft_inner`] runs the same probe against its own tx but then
/// commits and returns, and logs under its own `flush_draft:` prefix, so the
/// two stay separate rather than sharing one parameterised guard.
async fn drop_superseded_draft_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    device_id: &str,
    block_id: &str,
    draft_anchor_device: Option<&str>,
    draft_anchor_seq: i64,
) -> Result<bool, AppError> {
    let anchor_device = draft_anchor_device.unwrap_or(device_id);
    let bid_upper = block_id.to_ascii_uppercase();
    let superseding: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
             WHERE block_id = ?1 \
             AND op_type IN ('edit_block', 'create_block') \
             AND device_id = ?2 \
             AND seq > ?3",
        bid_upper,
        anchor_device,
        draft_anchor_seq
    )
    .fetch_one(&mut **tx)
    .await?;
    if superseding > 0 {
        draft::delete_draft_in_tx(&mut *tx, block_id).await?;
        tracing::info!(
            block_id = %block_id,
            "flush_all_drafts: draft superseded by a newer edit; dropped stale draft"
        );
        return Ok(true);
    }
    Ok(false)
}

/// Result of [`flush_all_drafts_inner`]: how many drafts were processed
/// inside the single transaction.
///
/// Returned by the boot-recovery one-IPC flush so the
/// frontend can surface a recovery toast / log line.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct FlushAllDraftsResult {
    /// Number of drafts processed and removed from `block_drafts`.
    /// Includes drafts that were dropped as orphans (target block missing
    /// or soft-deleted) — anything that consumed a draft row counts.
    pub flushed: i64,
}

/// Flush every draft in `block_drafts` inside a single `BEGIN IMMEDIATE`
/// Transaction.
///
/// Loops the body of [`flush_draft_inner`] server-side over every draft
/// row, accumulating one `edit_block` op per live target into the same
/// transaction. The materializer fires per-block cache tasks once the
/// outer commit succeeds.
///
/// # Failure contract — skip the offender, flush the rest
///
/// A draft this loop knows it cannot flush is skipped, not propagated:
/// the batch commits the others and the skipped row stays in
/// `block_drafts` for the next flush. Only an unanticipated error (a
/// `prev_edit` lookup failure, an op-log append or `block_drafts` DELETE
/// error) escapes the loop, and the single tx then rolls the whole batch
/// back — no drafts flushed, no op_log rows appended.
/// The frontend caller (boot recovery, `useAppBootRecovery`) treats any
/// error as "log warn, continue boot", and a user-driven `flush_draft` on
/// one block still succeeds alone.
///
/// Savepoint-per-draft was considered and rejected: this command fires at
/// boot with a small N, and a savepoint loop re-introduces the per-draft
/// round-trip the consolidation exists to eliminate.
///
/// # Per-draft behaviour
///
/// Mirrors [`flush_draft_inner`] modulo the surrounding tx:
///
/// - **Target block missing or soft-deleted** — the orphan draft
///   row is deleted in the same tx with a `warn` log, and the loop
///   continues to the next draft. No op_log row is appended for the
///   orphan.
/// - **Oversized content** — logged at `warn` and skipped, with
///   the draft row left in place for the reason given at that arm in the
///   body. No other draft is affected.
/// - **Happy path** — appends one `edit_block` op (with a `prev_edit`
///   chained from the most-recent `edit_block`/`create_block` for that
///   block) and deletes the draft row.
///
/// Returns the number of draft rows consumed — flushed, dropped as an
/// orphan or dropped as stale. A skipped oversized row is not
/// consumed and does not count.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn flush_all_drafts_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> Result<FlushAllDraftsResult, AppError> {
    let mut tx = CommandTx::begin_immediate(pool, "flush_all_drafts").await?;
    // #2651 — arm rollback-safe engine apply. Each live draft's
    // `apply_op_projected` below mutates the per-space Loro engine in place; if
    // any draft errors and the whole batch rolls back, every in-place engine
    // mutation made so far is rewound (mirrors `edit_block_inner`).
    tx.arm_engine_rollback(materializer.loro_state());

    // 1. Read every draft inside the same tx. Ordering is stable
    //    (`updated_at ASC`) so the `edit_block` ops land in a
    //    deterministic sequence — useful when correlating boot-recovery
    //    logs with op_log entries after the fact.
    //
    //    Audit M3: cap the SELECT at `FLUSH_ALL_DRAFTS_CAP` rows. In
    //    pathological scenarios (e.g. ~10k unflushed drafts after a
    //    crash) the unbounded query would allocate the entire row set
    //    in one go on a boot-recovery path. We deliberately do NOT
    //    loop / chunk here: `flush_all_drafts_inner` is idempotent —
    //    the function ORDER BYs oldest-first, so any row past the cap
    //    stays in `block_drafts` and gets picked up by the next boot's
    //    invocation. Contract: flush up to the cap per boot, then
    //    return.
    // i64 to feed directly into sqlx's integer-bind slot below; the
    // `usize`-typed sibling is used for the post-fetch length check.
    // Two literal consts to avoid a `i64 as usize` / `usize as i64` cast
    // (both flagged by clippy's `cast_possible_*` lints).
    const FLUSH_ALL_DRAFTS_CAP: i64 = 1000;
    const FLUSH_ALL_DRAFTS_CAP_USIZE: usize = 1000;
    let drafts = sqlx::query!(
        "SELECT block_id, content, draft_anchor_seq, draft_anchor_device \
         FROM block_drafts ORDER BY updated_at ASC LIMIT ?",
        FLUSH_ALL_DRAFTS_CAP,
    )
    .fetch_all(&mut **tx)
    .await?;

    if drafts.len() == FLUSH_ALL_DRAFTS_CAP_USIZE {
        tracing::warn!(
            cap = FLUSH_ALL_DRAFTS_CAP,
            "flush_all_drafts: hit hard cap; remaining drafts will be flushed on the next boot",
        );
    }

    let mut flushed: i64 = 0;

    for row in drafts {
        let block_id = row.block_id;
        let content = row.content;
        let draft_anchor_seq = row.draft_anchor_seq;
        let draft_anchor_device = row.draft_anchor_device;

        // Verify the target block exists and is not soft-deleted.
        // If absent, drop the orphan draft inside the same tx and skip
        // the op append — same shape as `flush_draft_inner` modulo the
        // shared tx. Also read `block_type` for the block-type-aware
        // post-commit dispatch below.
        let Some(block_type) = resolve_or_drop_orphan_draft_in_tx(&mut tx, &block_id).await? else {
            flushed += 1;
            continue;
        };

        // #2651 — SUPERSESSION GUARD (mirrors `flush_draft_inner` step 3b /
        // `recovery::draft_recovery::recover_single_draft`). If a newer
        // block-scoped op exists past this draft's monotonic anchor seq, the
        // stored draft is stale — drop the row and append/apply nothing so it
        // can't regress content on the next boot replay.
        if drop_superseded_draft_in_tx(
            &mut tx,
            device_id,
            &block_id,
            draft_anchor_device.as_deref(),
            draft_anchor_seq,
        )
        .await?
        {
            flushed += 1;
            continue;
        }

        // Enforce MAX_CONTENT_LENGTH. Skip the offender so the rest
        // of the batch still flushes (#3262). The row is KEPT, unlike the
        // orphan drop above — not to preserve the text, which nothing reads
        // back, but so a row we failed to process is never silently dropped
        // (#2540). The next keystroke overwrites it.
        if content.len() > super::MAX_CONTENT_LENGTH {
            tracing::warn!(
                block_id = %block_id,
                content_len = content.len(),
                max = super::MAX_CONTENT_LENGTH,
                "flush_all_drafts: draft content exceeds the maximum; skipped, row kept"
            );
            continue;
        }

        // What the edit overwrites (same logic as `flush_draft_inner` step 4)
        // on the outer tx. `find_prev_edit_in_tx` takes `&mut SqliteConnection`,
        // so deref through the `CommandTx` (`*tx`) and the inner
        // `Transaction` (`**tx`).
        let overwrites = super::blocks::find_prev_edit_in_tx(&mut tx, &block_id).await?;

        // Append the edit_block op + delete the draft row, on the outer tx.
        // #2651: mirror `edit_block_inner` — materialize `blocks.content` +
        // the per-space Loro engine IN this same tx via `apply_op_projected`
        // (`advance_cursor = false` on the LOCAL path), instead of leaving the
        // op unmaterialized until boot replay. Block-type-aware dispatch so the
        // `page_link_cache` rollup (not maintained in-tx) still gets rebuilt.
        let record =
            draft::flush_draft_in_tx(&mut tx, device_id, &block_id, &content, overwrites).await?;
        crate::materializer::apply_op_projected(&mut tx, &record, materializer.loro_state(), false)
            .await?;
        tx.enqueue_edit_background(record, block_type);
        flushed += 1;
    }

    // Single commit covers every flushed draft. Materializer fans out
    // per-block cache tasks in enqueue (= updated_at) order.
    tx.commit_and_dispatch(materializer).await?;

    Ok(FlushAllDraftsResult { flushed })
}

/// Tauri command: save a draft for a block. Delegates to [`draft::save_draft`].
#[tauri::command]
#[specta::specta]
pub async fn save_draft(
    ctx: State<'_, WriteCtx>,
    block_id: BlockId,
    content: String,
) -> Result<(), AppError> {
    // #1256: pass `device_id` so `save_draft` can capture the local op-log
    // high-water as the draft's monotonic supersession anchor (migration 0092).
    draft::save_draft(ctx.pool(), ctx.device_id(), block_id.as_str(), &content)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: flush a draft (write edit_block op + delete draft row).
/// Delegates to [`flush_draft_inner`].
#[tauri::command]
#[specta::specta]
pub async fn flush_draft(ctx: State<'_, WriteCtx>, block_id: BlockId) -> Result<(), AppError> {
    flush_draft_inner(ctx.pool(), ctx.device_id(), block_id, ctx.materializer())
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: flush every draft in a single `BEGIN IMMEDIATE` tx.
/// Delegates to [`flush_all_drafts_inner`]. See that function's doc
/// comment for the skip-the-offender failure contract.
#[tauri::command]
#[specta::specta]
pub async fn flush_all_drafts(ctx: State<'_, WriteCtx>) -> Result<FlushAllDraftsResult, AppError> {
    flush_all_drafts_inner(ctx.pool(), ctx.device_id(), ctx.materializer())
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: delete a draft for a block. Delegates to [`draft::delete_draft`].
#[tauri::command]
#[specta::specta]
pub async fn delete_draft(pool: State<'_, WritePool>, block_id: BlockId) -> Result<(), AppError> {
    draft::delete_draft(&pool.0, block_id.as_str())
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: list all drafts. Delegates to [`draft::get_all_drafts`].
#[tauri::command]
#[specta::specta]
pub async fn list_drafts(pool: State<'_, ReadPool>) -> Result<Vec<draft::Draft>, AppError> {
    draft::get_all_drafts(&pool.0)
        .await
        .map_err(sanitize_internal_error)
}

/// Inner implementation for `list_drafts`, usable from tests without Tauri state.
pub async fn list_drafts_inner(pool: &sqlx::SqlitePool) -> Result<Vec<draft::Draft>, AppError> {
    draft::get_all_drafts(pool).await
}

// ---------------------------------------------------------------------------
// Tests for the orphan-draft drop and the oversized-content reject.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests_h12 {
    use super::*;
    use crate::db::init_pool;
    use agaric_engine::draft;
    use std::path::PathBuf;
    use tempfile::TempDir;

    const DEVICE: &str = "test-device-h12";
    const LIVE_BLOCK: &str = "01HZ000000000000000H12LIVE";
    const DEAD_BLOCK: &str = "01HZ000000000000000H12DEAD";
    const MISSING_BLOCK: &str = "01HZ00000000000000H12MISS0";

    async fn test_pool() -> (sqlx::SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    /// Insert a (live) block row directly. Bypasses the command layer so we
    /// don't generate any `create_block` op_log entries that would interfere
    /// with the per-test op-count assertions.
    async fn insert_live_block(pool: &sqlx::SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'initial', NULL, 1)",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    /// Insert a soft-deleted block row directly.
    async fn insert_soft_deleted_block(pool: &sqlx::SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'initial', NULL, 1, 1735689600000)",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn count_edit_block_ops(pool: &sqlx::SqlitePool, block_id: &str) -> i64 {
        sqlx::query_scalar!(
            "SELECT COUNT(*) FROM op_log \
             WHERE op_type = 'edit_block' \
             AND json_extract(payload, '$.block_id') = ?",
            block_id,
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn draft_exists(pool: &sqlx::SqlitePool, block_id: &str) -> bool {
        draft::get_draft(pool, block_id).await.unwrap().is_some()
    }

    // -- Target block missing entirely ------------------------------
    //
    // The "target block has no row in `blocks` at all" case is now
    // Unreachable: migration 0038 added a FOREIGN KEY from
    // `block_drafts.block_id` to `blocks(id)` ON DELETE CASCADE, so any
    // attempt to seed an orphan draft fails with `SQLITE_CONSTRAINT_FOREIGNKEY`
    // up front. The `flush_draft_inner` missing-or-deleted target check
    // ("target block missing or soft-deleted; dropped orphan draft") is therefore now load-bearing
    // only for the soft-deleted-target branch (covered by
    // `flush_draft_drops_draft_when_target_soft_deleted` below). The
    // schema-level invariant itself is asserted by
    // `cannot_save_draft_for_nonexistent_block` further down.

    // -- Target block soft-deleted -----------------------------------

    #[tokio::test]
    async fn flush_draft_drops_draft_when_target_soft_deleted() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());
        insert_soft_deleted_block(&pool, DEAD_BLOCK).await;

        draft::save_draft(&pool, DEVICE, DEAD_BLOCK, "stale content")
            .await
            .unwrap();
        assert!(draft_exists(&pool, DEAD_BLOCK).await);

        flush_draft_inner(&pool, DEVICE, BlockId::test_id(DEAD_BLOCK), &mat)
            .await
            .expect("flush against a soft-deleted block must succeed silently");

        assert_eq!(
            count_edit_block_ops(&pool, DEAD_BLOCK).await,
            0,
            "no edit_block op must target a soft-deleted block",
        );
        assert!(
            !draft_exists(&pool, DEAD_BLOCK).await,
            "draft pointing at a soft-deleted block must be dropped",
        );
        mat.shutdown();
    }

    // -- Oversized content rejected ---------------------------------

    #[tokio::test]
    async fn flush_draft_rejects_oversized_content() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());
        insert_live_block(&pool, LIVE_BLOCK).await;

        // Bypass save_draft's normal path with a direct insert so we can
        // store content beyond the cap without going through any future
        // size-cap on save_draft.
        let oversized = "x".repeat(super::super::MAX_CONTENT_LENGTH + 1);
        sqlx::query(
            "INSERT OR REPLACE INTO block_drafts (block_id, content, updated_at) \
             VALUES (?, ?, 1735689600000)",
        )
        .bind(LIVE_BLOCK)
        .bind(&oversized)
        .execute(&pool)
        .await
        .unwrap();

        let err = flush_draft_inner(&pool, DEVICE, BlockId::test_id(LIVE_BLOCK), &mat)
            .await
            .expect_err("oversized draft must be rejected");

        match err {
            AppError::Validation { message: msg, .. } => {
                assert!(
                    msg.contains("draft content") && msg.contains("exceeds maximum"),
                    "validation message must call out draft size: got {msg:?}",
                );
            }
            other => panic!("expected AppError::Validation, got {other:?}"),
        }

        // Draft row MUST still exist (so the user can edit it down).
        assert!(
            draft_exists(&pool, LIVE_BLOCK).await,
            "draft must survive oversized rejection — never silently dropped",
        );
        // No op_log entry was appended.
        assert_eq!(
            count_edit_block_ops(&pool, LIVE_BLOCK).await,
            0,
            "no edit_block op must be appended on oversized rejection",
        );
        mat.shutdown();
    }

    /// The other arm of the reorder: the oversized-content check now runs AFTER
    /// the missing-or-deleted target check, so an oversized draft whose target is soft-deleted is reaped like any other
    /// orphan instead of erroring on every flush forever. Its sibling above
    /// pins that a LIVE oversized draft still errors and still survives.
    #[tokio::test]
    async fn flush_draft_reaps_an_oversized_draft_whose_target_is_soft_deleted() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());
        insert_soft_deleted_block(&pool, DEAD_BLOCK).await;

        let oversized = "x".repeat(super::super::MAX_CONTENT_LENGTH + 1);
        sqlx::query(
            "INSERT OR REPLACE INTO block_drafts (block_id, content, updated_at) \
             VALUES (?, ?, 1735689600000)",
        )
        .bind(DEAD_BLOCK)
        .bind(&oversized)
        .execute(&pool)
        .await
        .unwrap();

        flush_draft_inner(&pool, DEVICE, BlockId::test_id(DEAD_BLOCK), &mat)
            .await
            .expect("an orphaned oversized draft must be reaped, not error forever");

        assert!(
            !draft_exists(&pool, DEAD_BLOCK).await,
            "the orphan draft must be dropped even though it is oversized",
        );
        assert_eq!(
            count_edit_block_ops(&pool, DEAD_BLOCK).await,
            0,
            "no edit_block op must target a soft-deleted block",
        );
        mat.shutdown();
    }

    // -- schema invariant — block_drafts FK to blocks(id) ------------
    //
    // These two tests lock down the migration 0038 invariant: a draft can
    // only exist for an existing `blocks(id)`, and hard-deleting the block
    // cascades the draft away atomically. They bypass the public command
    // API on purpose — we are testing the schema, not the Rust layer.

    /// Hard-deleting a block must cascade-delete its draft via the FK
    /// (`ON DELETE CASCADE`). Before migration 0038 the draft would have
    /// outlived the block and surfaced as orphan noise during recovery.
    #[tokio::test]
    async fn hard_delete_block_cascades_to_block_drafts_m93() {
        let (pool, _dir) = test_pool().await;
        insert_live_block(&pool, LIVE_BLOCK).await;
        draft::save_draft(&pool, DEVICE, LIVE_BLOCK, "draft body")
            .await
            .unwrap();
        assert!(draft_exists(&pool, LIVE_BLOCK).await, "draft seeded");

        // Hard-delete the parent block. There is no public command that
        // bypasses the soft-delete tombstone for a single block id (purge
        // operates on the whole soft-deleted set), so we issue the DELETE
        // directly — what matters is that the FK fires, regardless of the
        // call site.
        sqlx::query("DELETE FROM blocks WHERE id = ?")
            .bind(LIVE_BLOCK)
            .execute(&pool)
            .await
            .unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_drafts WHERE block_id = ?")
            .bind(LIVE_BLOCK)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            count, 0,
            "hard-deleting a block must cascade to block_drafts (FK ON DELETE CASCADE)",
        );
    }

    /// Inserting a draft for a `block_id` that has no row in `blocks`
    /// must fail with a FOREIGN KEY constraint violation. This is the
    /// schema-level guarantee that orphan drafts can no longer be
    /// created — only existing-block drafts are valid.
    #[tokio::test]
    async fn cannot_save_draft_for_nonexistent_block() {
        let (pool, _dir) = test_pool().await;

        // No row in `blocks` for MISSING_BLOCK. Direct INSERT — bypasses
        // any application-layer check; we are exercising the FK itself.
        let err = sqlx::query(
            "INSERT INTO block_drafts (block_id, content, updated_at) \
             VALUES (?, 'orphan content', 1735689600000)",
        )
        .bind(MISSING_BLOCK)
        .execute(&pool)
        .await
        .expect_err("insert without parent block must violate FK");

        let msg = format!("{err}");
        assert!(
            msg.to_lowercase().contains("foreign key"),
            "expected FOREIGN KEY violation, got: {msg}",
        );
    }

    // -- Happy path ---------------------------------------------------------

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn flush_draft_happy_path() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());
        insert_live_block(&pool, LIVE_BLOCK).await;

        draft::save_draft(&pool, DEVICE, LIVE_BLOCK, "final content")
            .await
            .unwrap();

        flush_draft_inner(&pool, DEVICE, BlockId::test_id(LIVE_BLOCK), &mat)
            .await
            .expect("happy-path flush must succeed");

        assert_eq!(
            count_edit_block_ops(&pool, LIVE_BLOCK).await,
            1,
            "exactly one edit_block op must be appended on happy-path flush",
        );
        assert!(
            !draft_exists(&pool, LIVE_BLOCK).await,
            "draft row must be deleted after a successful flush",
        );
        mat.shutdown();
    }

    // -- Audit M3: hard cap on flush_all_drafts_inner ---------------------
    //
    // Seed `cap + 1` drafts on live blocks, run `flush_all_drafts_inner`,
    // and assert it flushed exactly `cap` rows — leaving the single
    // newest draft (highest `updated_at`) in `block_drafts` for the next
    // boot. The ordering invariant (oldest-first) is what makes the cap
    // safe: dropping the youngest is idempotent because it stays in the
    // table.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn flush_all_drafts_inner_caps_at_1000() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());

        // 1001 live blocks, each with a draft. Use an ascending
        // `updated_at` so the ORDER BY is deterministic and we know
        // exactly which row must survive (the last one).
        let total: i64 = 1001;
        for i in 0..total {
            let block_id = format!("01HZM3CAP{i:017}");
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'content', 'initial', NULL, 1)",
            )
            .bind(&block_id)
            .execute(&pool)
            .await
            .unwrap();

            // #109 Phase 2: `block_drafts.updated_at` is INTEGER epoch-ms and
            // the SELECT does `ORDER BY updated_at ASC`; make each ts strictly
            // increasing with `i` so numeric order matches insertion order.
            let ts: i64 = 1_735_689_600_000 + i;
            sqlx::query(
                "INSERT INTO block_drafts (block_id, content, updated_at) \
                 VALUES (?, ?, ?)",
            )
            .bind(&block_id)
            .bind(format!("draft-content-{i}"))
            .bind(ts)
            .execute(&pool)
            .await
            .unwrap();
        }

        let baseline: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(baseline, total, "fixture must seed exactly {total} drafts");

        let result = flush_all_drafts_inner(&pool, DEVICE, &mat)
            .await
            .expect("flush_all_drafts_inner must succeed under the cap");

        assert_eq!(
            result.flushed, 1000,
            "audit M3: flush_all_drafts_inner must cap at 1000 per boot"
        );

        let remaining: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            remaining, 1,
            "exactly one draft (the most-recent) must remain for the next boot"
        );

        // The surviving row is the one with the highest `updated_at`,
        // i.e. the last block we inserted (index = total - 1).
        let survivor_id: String = sqlx::query_scalar("SELECT block_id FROM block_drafts")
            .fetch_one(&pool)
            .await
            .unwrap();
        let expected_survivor = format!("01HZM3CAP{:017}", total - 1);
        assert_eq!(
            survivor_id, expected_survivor,
            "ORDER BY updated_at ASC + LIMIT 1000 must leave the newest draft behind"
        );

        mat.shutdown();
    }

    // -- flush_all_drafts_inner's two skip branches ------------------------
    //
    // Both branches consume the draft row and append NO op, and both had no
    // test: every other `flush_all_drafts_inner` test seeds live blocks and
    // appends nothing after `save_draft`, so neither branch was ever entered.
    // Each test below puts its skipped draft in a MULTI-draft batch, so the
    // loop's `continue` is exercised rather than an early return, and the
    // sibling draft proves the batch still flushes around it.

    /// Inside the batch: a draft whose target is soft-deleted is dropped
    /// with no `edit_block` op, and the live drafts either side of it flush.
    #[tokio::test]
    async fn flush_all_drafts_drops_an_orphan_draft_mid_batch() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());

        const FIRST: &str = "01HZ0000000000000ORPHAN001";
        const SECOND: &str = "01HZ0000000000000ORPHAN003";
        insert_live_block(&pool, FIRST).await;
        insert_soft_deleted_block(&pool, DEAD_BLOCK).await;
        insert_live_block(&pool, SECOND).await;

        // `updated_at` ordering puts the orphan in the MIDDLE of the batch, so
        // a `continue` that skipped the rest of the loop would show up as an
        // unflushed third draft.
        for (i, id) in [FIRST, DEAD_BLOCK, SECOND].iter().enumerate() {
            draft::save_draft(&pool, DEVICE, id, "typed but never flushed")
                .await
                .unwrap();
            let ts: i64 = 1_735_689_600_000 + i64::try_from(i).unwrap();
            sqlx::query("UPDATE block_drafts SET updated_at = ? WHERE block_id = ?")
                .bind(ts)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }

        let result = flush_all_drafts_inner(&pool, DEVICE, &mat)
            .await
            .expect("an orphan draft must not fail the batch");

        assert_eq!(result.flushed, 3, "the orphan counts as consumed");
        let remaining: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(remaining, 0, "every draft row is consumed");
        assert_eq!(
            count_edit_block_ops(&pool, DEAD_BLOCK).await,
            0,
            "no edit_block op may target a soft-deleted block",
        );
        for id in [FIRST, SECOND] {
            assert_eq!(
                count_edit_block_ops(&pool, id).await,
                1,
                "the live drafts around the orphan still flush",
            );
        }
        mat.shutdown();
    }

    /// #2651 inside the batch: a draft whose block has a newer op past the
    /// draft's anchor seq is dropped without regressing `blocks.content`, and
    /// the live draft beside it flushes.
    #[tokio::test]
    async fn flush_all_drafts_drops_a_superseded_draft_mid_batch() {
        let (pool, _dir) = test_pool().await;
        let mat = crate::materializer::Materializer::new(pool.clone());

        const STALE: &str = "01HZ000000000000SUPERSEDED";
        const FRESH: &str = "01HZ0000000000000000FRESH0";
        insert_live_block(&pool, STALE).await;
        insert_live_block(&pool, FRESH).await;

        // Anchors are captured at save time, so both drafts anchor at seq 0.
        for (i, id) in [STALE, FRESH].iter().enumerate() {
            draft::save_draft(&pool, DEVICE, id, "stale keystrokes")
                .await
                .unwrap();
            let ts: i64 = 1_735_689_600_000 + i64::try_from(i).unwrap();
            sqlx::query("UPDATE block_drafts SET updated_at = ? WHERE block_id = ?")
                .bind(ts)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }

        // The superseding op: same device, seq PAST the anchor, on STALE only.
        // Seeded directly so the anchor ordering is exact — an `edit_block`
        // through the command layer would also rewrite `blocks.content`, which
        // is the very thing this test reads back as proof of no regression.
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, block_id, payload, created_at, origin) \
             VALUES (?, 1, 'h-supersede', 'edit_block', ?, ?, 1735689600000, 'user')",
        )
        .bind(DEVICE)
        .bind(STALE)
        .bind(format!(r#"{{"block_id":"{STALE}","content":"newer than the draft"}}"#))
        .execute(&pool)
        .await
        .unwrap();

        let result = flush_all_drafts_inner(&pool, DEVICE, &mat)
            .await
            .expect("a superseded draft must not fail the batch");

        assert_eq!(result.flushed, 2, "the superseded draft counts as consumed");
        assert!(
            !draft_exists(&pool, STALE).await,
            "the stale draft row must be dropped, not left to replay next boot",
        );
        assert_eq!(
            count_edit_block_ops(&pool, STALE).await,
            1,
            "only the seeded superseding op — the flush appends none",
        );
        let stale_content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(STALE)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            stale_content, "initial",
            "the stale draft must not regress the block's content",
        );
        assert_eq!(
            count_edit_block_ops(&pool, FRESH).await,
            1,
            "the un-superseded draft beside it still flushes",
        );
        mat.shutdown();
    }
}
