//! Block draft writer — autosave buffer for in-progress edits.
//!
//! Every ~2 seconds during active typing the frontend calls
//! [`autosave_draft`](crate::draft::autosave_draft) to
//! persist the current editor content into the `block_drafts` table. On
//! blur / window-focus-loss the frontend calls
//! [`flush_draft`](crate::draft::flush_draft) which writes a
//! proper `edit_block` op and removes the draft row.
//!
//! A draft is never synced. One kept for a block the engine lacks is merged into
//! the block by the import that brings it
//! ([`merge_arrived_drafts`](crate::draft::merge_arrived_drafts)).
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::db::{begin_immediate_logged, now_ms};
use agaric_store::op::{EditBlockPayload, OpPayload};
use agaric_store::op_log::{OpRecord, append_local_op_in_tx};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// A single draft row from `block_drafts`.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow, specta::Type)]
pub struct Draft {
    pub block_id: agaric_core::ulid::BlockId,
    pub content: String,
    /// Epoch-ms (block_drafts.updated_at is INTEGER since migration 0082).
    pub updated_at: i64,
    /// #1256: MONOTONIC supersession anchor. The local device's op-log
    /// high-water (`MAX(seq)`) at the moment this draft was saved — "every op
    /// up to this seq is already reflected in the draft's view." Recovery
    /// treats the draft as superseded iff a block-scoped op this device wrote,
    /// not one a peer sent back (`is_replicated = 1`), exists with
    /// `seq > draft_anchor_seq` on the same device (migration 0092).
    /// `0` (the backfill default) means "no local op preceded this draft", so
    /// any existing op supersedes it.
    pub draft_anchor_seq: i64,
    /// #1256: which device's per-device `seq` space `draft_anchor_seq` lives
    /// in. `None` (legacy/backfill) is treated by the recovery query as
    /// "matches the recovering device".
    pub draft_anchor_device: Option<String>,
    /// The text the editor started from, which the write-back replays the
    /// draft's change from ([`write_draft_in_tx`]). `None` for a row saved
    /// before migration 0141, which is written back whole. For a block the
    /// engine lacks, the text of its row before the first edit the engine did
    /// not take ([`keep_until_block_arrives`]).
    pub base_text: Option<String>,
}

/// What [`write_draft_in_tx`] did with a draft row.
#[derive(Debug)]
pub enum DraftWrite {
    /// The draft's device edited or created the block after the draft was
    /// saved: the row is deleted and nothing is written.
    Superseded,
    /// The text to write is this many bytes, over
    /// [`MAX_CONTENT_LENGTH`](crate::block_ops::MAX_CONTENT_LENGTH): nothing
    /// is written and the row is kept.
    Oversized(usize),
    /// The text is appended as the `edit_block` op `record`, which the caller
    /// projects. The row is deleted, or kept when the op reaches the block's
    /// row alone ([`write_draft_in_tx`]).
    Written { record: OpRecord },
    /// The block's row holds the text and the engine does not hold the block:
    /// nothing is written and the row is kept ([`write_draft_in_tx`]).
    Waits,
}

/// The refusal of a draft of `len` bytes ([`DraftWrite::Oversized`]).
#[must_use]
pub fn oversized_draft(len: usize) -> AppError {
    AppError::validation(format!(
        "draft content {len} exceeds maximum {}",
        crate::block_ops::MAX_CONTENT_LENGTH
    ))
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Insert or replace a draft for the given block.
///
/// Called by the frontend every ~2 s during active typing.
///
/// Alongside `content`/`updated_at`, this records the MONOTONIC
/// supersession anchor — the local device's op-log high-water (`MAX(seq)`) at
/// save time (migration 0092). `updated_at` (a `now_ms()` wall-clock) is kept
/// for display/ordering, but recovery's supersession check keys on the
/// clock-independent `(draft_anchor_device, draft_anchor_seq)` pair so a
/// backward clock step cannot resurrect a stale draft.
///
/// `base_text` is the text the editor started from, the `base_text` a save of
/// `content` would send now; `None` writes the draft back whole.
#[tracing::instrument(skip(pool, device_id, content, base_text), fields(content_len = content.len()), err)]
pub async fn save_draft(
    pool: &SqlitePool,
    device_id: &str,
    block_id: &str,
    content: &str,
    base_text: Option<&str>,
) -> Result<(), AppError> {
    let updated_at = now_ms();
    // One round-trip instead of two. The op-log high-water for THIS
    // device (`COALESCE(MAX(seq), 0)` over `op_log WHERE device_id = ?`) is
    // computed as a scalar subquery INLINE in the INSERT rather than a separate
    // SELECT followed by a bound value. It means the same thing: "every op with
    // seq <= this value is already reflected in the editor view this draft was
    // typed against, so only an op with a strictly greater seq is a genuine
    // superseding flush." `device_id` is bound twice — once for the anchor
    // subquery, once for `draft_anchor_device`.
    sqlx::query(
        "INSERT OR REPLACE INTO block_drafts \
         (block_id, content, updated_at, draft_anchor_seq, draft_anchor_device, base_text) \
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?), ?, ?)",
    )
    .bind(block_id)
    .bind(content)
    .bind(updated_at)
    .bind(device_id)
    .bind(device_id)
    .bind(base_text)
    .execute(pool)
    .await?;
    Ok(())
}

/// [`save_draft`] for the editor. The draft of a block the engine lacks, on a
/// device that has a peer, keeps its `base_text`: what was saved in the block
/// since then is in its row alone, and the sync that brings the block needs the
/// text from before that. `base_text` is then dropped, so what another writer on
/// this device puts in the row under the open editor is overwritten.
pub async fn autosave_draft(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    block_id: &BlockId,
    content: &str,
    base_text: Option<&str>,
) -> Result<(), AppError> {
    let id = block_id.as_str();
    let held = crate::apply::loro_apply::engine_block_content(state, device_id, block_id)?;
    let kept = if held.is_none() && has_peer(pool).await? {
        get_draft(pool, id).await?.and_then(|draft| draft.base_text)
    } else {
        None
    };
    save_draft(pool, device_id, id, content, kept.as_deref().or(base_text)).await
}

/// Delete a draft row for the given block (if it exists).
#[tracing::instrument(skip(pool), err)]
pub async fn delete_draft(pool: &SqlitePool, block_id: &str) -> Result<(), AppError> {
    sqlx::query!("DELETE FROM block_drafts WHERE block_id = ?", block_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Whether a sync can bring this device a block: it has a peer.
async fn has_peer<'e, E>(executor: E) -> Result<bool, AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let has_peer =
        sqlx::query_scalar!(r#"SELECT EXISTS(SELECT 1 FROM peer_refs) AS "has_peer!: bool""#)
            .fetch_one(executor)
            .await?;
    Ok(has_peer)
}

/// Keep `to_text`, an edit of a block the engine lacks, as the block's draft
/// until a sync brings the block ([`merge_arrived_drafts`]). Called before the
/// edit is written to the block's row, which would be the only place that has
/// it, and the import that brings the block overwrites the row. The draft's
/// `base_text` stays that of the first such edit. A device with no peer keeps
/// none.
pub async fn keep_until_block_arrives(
    conn: &mut sqlx::SqliteConnection,
    device_id: &str,
    block_id: &str,
    to_text: &str,
) -> Result<(), AppError> {
    if !has_peer(&mut *conn).await? {
        return Ok(());
    }
    let now = now_ms();
    sqlx::query!(
        "INSERT INTO block_drafts \
         (block_id, content, updated_at, draft_anchor_seq, draft_anchor_device, base_text) \
         SELECT id, ?2, ?3, \
                (SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?4), ?4, \
                COALESCE(content, '') \
           FROM blocks WHERE id = ?1 \
         ON CONFLICT(block_id) DO UPDATE SET \
             content = excluded.content, updated_at = excluded.updated_at, \
             draft_anchor_seq = excluded.draft_anchor_seq, \
             draft_anchor_device = excluded.draft_anchor_device, \
             base_text = COALESCE(base_text, excluded.base_text)",
        block_id,
        to_text,
        now,
        device_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// A draft and the text its block's row holds.
#[derive(Debug)]
pub struct DraftOverRow {
    block_id: BlockId,
    base: String,
    row: String,
}

/// Every draft that names its `base_text`, for [`merge_arrived_drafts`]. Read
/// before the import that may bring its block writes the row.
pub async fn drafts_over_rows(
    conn: &mut sqlx::SqliteConnection,
) -> Result<Vec<DraftOverRow>, AppError> {
    Ok(sqlx::query_as!(
        DraftOverRow,
        r#"SELECT d.block_id AS "block_id: BlockId", d.base_text AS "base!",
                  COALESCE(b.content, '') AS "row!: String"
             FROM block_drafts d JOIN blocks b ON b.id = d.block_id
            WHERE d.base_text IS NOT NULL"#
    )
    .fetch_all(conn)
    .await?)
}

/// Run `import` on the engine, and write into each block it brought what this
/// device had saved in the block while the engine lacked it: the change from
/// the draft's `base_text` to the row's text, on the text that arrived, and
/// both texts where the two changed the same words. Returns the blocks done,
/// for [`settle_arrived_drafts`]. The draft of a block the engine held is the
/// editor's, and stays its to write.
pub fn merge_arrived_drafts<T>(
    engine: &mut crate::loro::engine::LoroEngine,
    mut drafts: Vec<DraftOverRow>,
    import: impl FnOnce(&mut crate::loro::engine::LoroEngine) -> Result<T, AppError>,
) -> Result<(T, Vec<BlockId>), AppError> {
    drafts.retain(|draft| !engine.contains_block(draft.block_id.as_str()));
    let imported = import(engine)?;
    drafts.retain(|draft| engine.contains_block(draft.block_id.as_str()));
    for DraftOverRow {
        block_id,
        base,
        row,
    } in &drafts
    {
        let id = block_id.as_str();
        let arrived = engine.read_block_content(id)?.unwrap_or_default();
        let merged = crate::edit_rebase::rebase_edit(base, row, &arrived)
            .unwrap_or_else(|| crate::edit_rebase::keep_both(row, &arrived));
        if merged != arrived {
            engine.apply_edit_via_diff_splice(id, &merged)?;
        }
    }
    let merged = drafts.into_iter().map(|draft| draft.block_id).collect();
    Ok((imported, merged))
}

/// Delete the drafts of `blocks`, whose rows' text the engine has just taken.
/// One the editor has typed on since the last save stays, as a change from the
/// row's text. Called before the rows change.
pub async fn settle_arrived_drafts<B: AsRef<str>>(
    conn: &mut sqlx::SqliteConnection,
    blocks: &[B],
) -> Result<(), AppError> {
    let ids = serde_json::to_string(&blocks.iter().map(AsRef::as_ref).collect::<Vec<_>>())?;
    sqlx::query!(
        "DELETE FROM block_drafts WHERE block_id IN (SELECT value FROM json_each(?1)) \
         AND content = (SELECT content FROM blocks WHERE id = block_id)",
        ids,
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!(
        "UPDATE block_drafts SET base_text = (SELECT content FROM blocks WHERE id = block_id) \
         WHERE block_id IN (SELECT value FROM json_each(?1))",
        ids,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Delete `block_id`'s draft as the editor does when it leaves the block,
/// typed in or not. What was saved in a block the engine lacks is kept
/// ([`keep_until_block_arrives`]), without what the editor typed after it and
/// took back.
pub async fn discard_draft(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    block_id: &BlockId,
) -> Result<(), AppError> {
    let id = block_id.as_str();
    let held = crate::apply::loro_apply::engine_block_content(state, device_id, block_id)?;
    if held.is_some() || !has_peer(pool).await? {
        return delete_draft(pool, id).await;
    }
    sqlx::query!(
        "DELETE FROM block_drafts WHERE block_id = ?1 \
         AND COALESCE(base_text = (SELECT content FROM blocks WHERE id = ?1), 1)",
        id,
    )
    .execute(pool)
    .await?;
    sqlx::query!(
        "UPDATE block_drafts SET content = (SELECT content FROM blocks WHERE id = ?1) \
         WHERE block_id = ?1",
        id,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Delete a draft row within an existing transaction.
///
/// The caller is responsible for committing the transaction.
pub async fn delete_draft_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    block_id: &str,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM block_drafts WHERE block_id = ?")
        .bind(block_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Return a single draft by block ID, or `None` if no draft exists.
pub async fn get_draft<'e, E>(executor: E, block_id: &str) -> Result<Option<Draft>, AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let draft = sqlx::query_as!(
        Draft,
        r#"SELECT block_id AS "block_id: agaric_core::ulid::BlockId", content, updated_at, draft_anchor_seq, draft_anchor_device, base_text FROM block_drafts WHERE block_id = ?"#,
        block_id,
    )
    .fetch_optional(executor)
    .await?;
    Ok(draft)
}

/// Return all draft rows ordered by `updated_at` ascending.
#[tracing::instrument(skip(pool), err)]
pub async fn get_all_drafts(pool: &SqlitePool) -> Result<Vec<Draft>, AppError> {
    let drafts = sqlx::query_as!(
        Draft,
        r#"SELECT block_id AS "block_id: agaric_core::ulid::BlockId", content, updated_at, draft_anchor_seq, draft_anchor_device, base_text FROM block_drafts ORDER BY updated_at ASC"#,
    )
    .fetch_all(pool)
    .await?;
    Ok(drafts)
}

/// Return the number of drafts currently stored.
pub async fn draft_count(pool: &SqlitePool) -> Result<i64, AppError> {
    let rec = sqlx::query!(r#"SELECT COUNT(*) as "count: i64" FROM block_drafts"#)
        .fetch_one(pool)
        .await?;
    Ok(rec.count)
}

/// Delete `block_drafts` rows whose `block_id` no longer maps to a
/// live (non-soft-deleted) block. Returns the count of orphan drafts removed.
///
/// Migration 0038 added a FK from `block_drafts.block_id` to
/// `blocks(id) ON DELETE CASCADE`, so drafts whose parent block has been
/// hard-deleted are now removed by the cascade. This function remains
/// load-bearing for the **soft-deleted** branch: the FK references the
/// `blocks` row itself, not its `deleted_at` column, so a draft for a
/// soft-deleted block survives until this sweeper runs.
///
/// Wired into [`spawn_orphan_drafts_sweeper`], which is invoked from
/// `lib::run` at boot (one-shot) and then every hour for the lifetime
/// of the process.
///
/// The query uses plain `sqlx::query` (not the `query!` macro) because the
/// subquery makes type inference flaky in the macro path.
pub async fn sweep_orphan_drafts(pool: &SqlitePool) -> Result<u64, AppError> {
    let result = sqlx::query(
        "DELETE FROM block_drafts \
         WHERE block_id NOT IN (SELECT id FROM blocks WHERE deleted_at IS NULL)",
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/// Default cadence for the orphan-drafts sweeper after the
/// boot one-shot. Drafts are user-typed, so the rate of orphan creation
/// is bounded by user clicks; an hourly sweep is more than sufficient.
pub const ORPHAN_DRAFTS_SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(3600);

/// Spawn a long-lived task that runs [`sweep_orphan_drafts`]
/// once at boot and then every `interval` until `shutdown_flag` is set.
///
/// Mirrors the shape of
/// `crate::materializer::retry_queue::spawn_sweeper` (in the app crate):
/// fire-and-forget, polls the shared shutdown flag on each tick.
///
/// `spawn` injects the async executor so `agaric-engine` stays tauri-free
/// (wave E2, mirroring `loro::snapshot::spawn_periodic_snapshot`): the
/// app passes `|fut| { tauri::async_runtime::spawn(fut); }` (so the task is
/// owned by Tauri's runtime), tests pass `|fut| { tokio::spawn(fut); }`.
///
/// Logs `rows_affected` at `debug!` when the sweep is a no-op and at
/// `info!` when it removed at least one row — orphans being swept is
/// observable evidence of the schema-edge case (soft-deleted parent
/// block) the function exists to handle.
pub fn spawn_orphan_drafts_sweeper(
    pool: SqlitePool,
    interval: std::time::Duration,
    shutdown_flag: std::sync::Arc<std::sync::atomic::AtomicBool>,
    spawn: impl FnOnce(std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>),
) {
    // Fire-and-forget: the sweeper runs for the app's lifetime. The spawned
    // task is discarded by the caller-supplied `spawn` — it stops when
    // `shutdown_flag` flips.
    spawn(Box::pin(async move {
        // Boot one-shot — drains any orphan drafts left by a previous
        // session before the user can encounter "phantom drafts" in the UI.
        run_sweep_once(&pool, "boot").await;

        let mut ticker = tokio::time::interval(interval);
        // skip immediate first tick (we just ran the boot one-shot)
        ticker.tick().await;
        loop {
            ticker.tick().await;
            if shutdown_flag.load(std::sync::atomic::Ordering::Acquire) {
                break;
            }
            run_sweep_once(&pool, "periodic").await;
        }
    }));
}

/// Helper for [`spawn_orphan_drafts_sweeper`]: run one sweep and log
/// the outcome at the appropriate level. Errors are logged at `warn!`
/// and otherwise swallowed — the next tick will retry.
async fn run_sweep_once(pool: &SqlitePool, phase: &'static str) {
    match sweep_orphan_drafts(pool).await {
        Ok(0) => tracing::debug!(phase, "orphan-drafts sweep: no rows affected"),
        Ok(rows_affected) => tracing::info!(
            phase,
            rows_affected,
            "orphan-drafts sweep removed soft-deleted-parent drafts"
        ),
        Err(e) => tracing::warn!(phase, error = %e, "orphan-drafts sweep failed"),
    }
}

/// Write one draft row back as the edit its editor would have saved, inside
/// the caller's transaction: the write of `flush_draft`, `flush_all_drafts`
/// and boot recovery.
///
/// The draft is superseded when its own device has edited or created the block
/// since the draft was saved: an op of the block in that device's log past the
/// draft's anchor seq. An op of its own that a peer sent back after a
/// compaction is not one: the user did not write it since, and the anchor of an
/// empty log is 0. A peer's op never supersedes it. Its `seq` counts in
/// another log, and its text is kept by the rebase: with a `base_text`, the
/// draft's change is replayed on the text the block holds now (the engine's,
/// which a sync import reaches before the row), and written whole when the
/// two changed the same text, as a save is (`rebase_edit`).
///
/// An engine that does not hold the block takes no edit: the op reaches the
/// block's row alone, and on a device that has a peer the draft is kept for
/// the sync that brings the block ([`keep_until_block_arrives`]).
///
/// `overwrites` is the edit's `prev_edit` and `prior_text`.
pub async fn write_draft_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    draft: &Draft,
    overwrites: (Option<(String, i64)>, Option<String>),
) -> Result<DraftWrite, AppError> {
    let block_id = draft.block_id.as_str();
    // The op log holds ids uppercase; the draft row holds what it was given.
    let bid_upper = block_id.to_ascii_uppercase();
    // A row from before migration 0092 names no device: it is this one's.
    let anchor_device = draft.draft_anchor_device.as_deref().unwrap_or(device_id);
    let superseding = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE block_id = ?1 \
         AND op_type IN ('edit_block', 'create_block') \
         AND device_id = ?2 \
         AND is_replicated = 0 \
         AND seq > ?3",
        bid_upper,
        anchor_device,
        draft.draft_anchor_seq
    )
    .fetch_one(&mut **tx)
    .await?;
    if superseding > 0 {
        delete_draft_in_tx(tx, block_id).await?;
        tracing::info!(block_id, "draft superseded by a newer edit; dropped");
        return Ok(DraftWrite::Superseded);
    }

    let engine_text =
        crate::apply::loro_apply::engine_block_content(state, device_id, &draft.block_id)?;
    let waits = engine_text.is_none() && has_peer(&mut **tx).await?;
    let mut base = draft.base_text.as_deref();
    let current = match engine_text {
        Some(text) => text,
        None => sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", block_id)
            .fetch_optional(&mut **tx)
            .await?
            .flatten()
            .unwrap_or_default(),
    };
    // The editor started from the text this device last saved, and the draft's
    // `base_text` is an older one.
    let typed_on_own =
        waits && last_own_text(tx, device_id, &bid_upper).await?.as_ref() == Some(&current);
    if typed_on_own {
        base = Some(&current);
    }
    let to_text = match base {
        Some(base) => crate::edit_rebase::rebase_edit(base, &draft.content, &current)
            .unwrap_or_else(|| draft.content.clone()),
        None => draft.content.clone(),
    };
    if to_text.len() > crate::block_ops::MAX_CONTENT_LENGTH {
        return Ok(DraftWrite::Oversized(to_text.len()));
    }
    if !waits {
        let record = flush_draft_in_tx(tx, device_id, block_id, &to_text, overwrites).await?;
        return Ok(DraftWrite::Written { record });
    }
    // An earlier write-back put the text in the row.
    if to_text == current {
        return Ok(DraftWrite::Waits);
    }
    if !typed_on_own {
        // The change is now the one from the text it was merged onto.
        sqlx::query!(
            "UPDATE block_drafts SET base_text = ? WHERE block_id = ?",
            current,
            block_id,
        )
        .execute(&mut **tx)
        .await?;
    }
    let record = append_edit_in_tx(tx, device_id, block_id, &to_text, overwrites).await?;
    Ok(DraftWrite::Written { record })
}

/// The text of the last edit `device_id` made of `block_id`.
async fn last_own_text(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    device_id: &str,
    block_id: &str,
) -> Result<Option<String>, AppError> {
    let text = sqlx::query_scalar!(
        r#"SELECT json_extract(payload, '$.to_text') AS "text: String" FROM op_log
            WHERE block_id = ? AND op_type = 'edit_block'
              AND device_id = ? AND is_replicated = 0
            ORDER BY seq DESC LIMIT 1"#,
        block_id,
        device_id,
    )
    .fetch_optional(&mut **tx)
    .await?;
    Ok(text.flatten())
}

/// Append `content` as the block's `edit_block` op.
async fn append_edit_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    device_id: &str,
    block_id: &str,
    content: &str,
    overwrites: (Option<(String, i64)>, Option<String>),
) -> Result<OpRecord, AppError> {
    let (prev_edit, prior_text) = overwrites;
    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::from_trusted(block_id),
        to_text: content.to_owned(),
        prev_edit,
        prior_text,
    });
    append_local_op_in_tx(tx, device_id, op, now_ms()).await
}

/// Append `content` as the block's `edit_block` op and delete its draft row.
async fn flush_draft_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    device_id: &str,
    block_id: &str,
    content: &str,
    overwrites: (Option<(String, i64)>, Option<String>),
) -> Result<OpRecord, AppError> {
    let record = append_edit_in_tx(tx, device_id, block_id, content, overwrites).await?;
    delete_draft_in_tx(tx, block_id).await?;
    Ok(record)
}

/// Flush a draft: write an `edit_block` op and then delete the draft row.
///
/// This is the blur / window-focus-loss path.
///
/// Both the op append and the draft deletion are wrapped in a single
/// IMMEDIATE transaction. If any step fails the entire transaction is
/// rolled back, preventing orphaned drafts or duplicate ops on retry.
///
// Test-/bench-only helper: returns the `OpRecord` for assertions. No
// production caller (the command path is `commands::drafts::flush_draft_inner`,
// which drives an app-layer `CommandTx`), so it has nothing to dispatch and
// opens a plain `BEGIN IMMEDIATE` transaction via the store helper, committing
// directly (no dispatch machinery). Keeping it store-only lets `draft` live in
// `agaric-engine` without depending on the app-layer `CommandTx`.
pub async fn flush_draft(
    pool: &SqlitePool,
    device_id: &str,
    block_id: &str,
    content: &str,
    prev_edit: Option<(String, i64)>,
) -> Result<OpRecord, AppError> {
    // Test-/bench-only wrapper (see doc comment): no production caller — the
    // command path is `commands::drafts::flush_draft_inner`, an app-layer
    // CommandTx — so it opens its own BEGIN IMMEDIATE and commits directly with
    // no op_log dispatch to couple.
    // allow-raw-tx: test-/bench-only flush wrapper, no production caller
    let mut tx = begin_immediate_logged(pool, "flush_draft").await?;
    let record =
        flush_draft_in_tx(&mut tx, device_id, block_id, content, (prev_edit, None)).await?;
    tx.commit().await?;
    Ok(record)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
//
// Tests live in `draft/tests.rs` — pattern established for `dag.rs` +
// `dag/tests.rs`. Keeping the impl file focused on the ~200-line public
// API while rust-analyzer and cargo test pick up the sibling file via
// the declaration below.

#[cfg(test)]
mod tests;
