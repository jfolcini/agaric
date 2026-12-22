//! Loro-to-SQL projection helpers.
//!
//! The materializer applies each op to the per-space
//! [`crate::loro::engine::LoroEngine`] FIRST, reads the post-apply
//! state, and PROJECTS that state into SQL — so the SQL `blocks` /
//! `block_properties` / `block_tags` rows are derived from the CRDT.
//!
//! Each function in this module is a per-op-type projection helper:
//! given a typed payload (or a read-back snapshot from the engine)
//! and a borrowed `&mut SqliteConnection` from the caller's
//! transaction, it writes the SQL rows that mirror the engine's
//! post-apply state.
//!
//! ## Atomic semantics
//!
//! Each helper uses the SAME `&mut SqliteConnection` the caller is
//! using. If the projection fails, the caller's transaction rolls
//! back (no partial SQL state escapes); but the engine state is NOT
//! rolled back (Loro 1.x does not expose a transaction primitive we
//! can wrap). This trade-off is acceptable because the op_log is the
//! source of truth: a snapshot+replay rebuilds engine state from the
//! same op_log the materializer reads.
//!
//! ## Coverage
//!
//! Every block/tag/property op type has a projection helper; the
//! attachment ops bypass the projection (file blobs live outside CRDT
//! state).
//!
//! ## What this module does NOT do
//!
//! - Run the engine apply. The caller is responsible for invoking
//!   `engine.apply_*` and reading back the post-apply state before
//!   calling these projection helpers. This split keeps the engine
//!   guard's lifetime bounded (the projection runs after the guard is
//!   dropped) and makes the helpers unit-testable from synthetic
//!   payloads.
//! - Project attachment ops. `AddAttachment` / `DeleteAttachment`
//!   carry file blobs that live outside the CRDT state.
//! - Rebuild derived caches (`block_links`, `block_tag_inherited`).
//!   The caller continues to invoke `cache::reindex_*` /
//!   `tag_inheritance::*` AFTER projection.

use sqlx::SqliteConnection;

use crate::loro::engine::{BlockSnapshot, page_alias_key};
use agaric_core::error::AppError;
use agaric_store::db::reserved_key_blocks_column;
use agaric_store::op::{
    SPACE_PROPERTY_KEY, SetPropertyPayload, is_column_backed_property_key, is_reserved_property_key,
};

/// Project a `CreateBlock` engine state into SQL.
///
/// `snapshot` is the engine's read-back state for the freshly-created
/// block (after `engine.apply_create_block(...)` ran). `payload.position`
/// is `Option<i64>` on the payload but the engine flattens to `i64`,
/// so the snapshot's `position` is the source of truth here.
///
/// **Note on `tag_inheritance::inherit_parent_tags`.** The projection
/// helper does NOT call it — the caller (the per-op branch in
/// `apply_op_tx`) is responsible for invoking it after the
/// projection. Keeps the helper pure (just the row INSERT) so it's
/// directly unit-testable.
pub async fn project_create_block_to_sql(
    conn: &mut SqliteConnection,
    snapshot: &BlockSnapshot,
) -> Result<(), AppError> {
    let parent_id = snapshot.parent_id.as_deref();
    // A page block's `page_id` is `id`. The command path
    // (`block_ops.rs`) stamps it inline, and the deferred `SetBlockPageId`
    // materialize task is deliberately skipped for pages (see
    // `materializer/dispatch.rs`) — so if the projection path leaves it NULL,
    // a synced / replayed page create stays NULL-owned and drops out of every
    // `page_id`-scoped read until a full cache rebuild. (The
    // `page_id_self_for_pages` CHECK, migration 0073, does NOT catch this:
    // `NULL = id` is unknown, not false, so SQLite accepts the row.) Stamp it
    // here for parity. Non-page blocks keep NULL; the deferred task fills them.
    let page_id = (snapshot.block_type == "page").then_some(snapshot.block_id.as_str());
    sqlx::query!(
        "INSERT OR IGNORE INTO blocks \
             (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, ?, ?, ?, ?, ?)",
        snapshot.block_id,
        snapshot.block_type,
        snapshot.content,
        parent_id,
        snapshot.position,
        page_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Test-only counters for [`reproject_dense_positions`] and
/// [`reproject_dense_tail`]: how many times a reprojection ran, and
/// how many sibling ids it sent. Lets the import-scaling tests assert the
/// deferred flush reprojects each touched parent ONCE per chunk instead of
/// once per imported block, and the append tests that an append sends one id.
///
/// Exposed via the `test-util` feature (not just `#[cfg(test)]`) because the
/// app crate's `materializer_app_tests` are a downstream crate whose test
/// build sees `agaric-engine` as a normal (non-`cfg(test)`) dependency, so a
/// `#[cfg(test)]` gate would hide it.
#[cfg(any(test, feature = "test-util"))]
pub mod reproject_call_spy {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    static IDS: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(ids: usize) {
        CALLS.fetch_add(1, Ordering::Relaxed);
        IDS.fetch_add(ids, Ordering::Relaxed);
    }
    // `reset`/`count`/`ids` are consumed only by the downstream app crate's
    // tests, so they read as dead code from within this crate.
    #[allow(dead_code)]
    pub fn reset() {
        CALLS.store(0, Ordering::Relaxed);
        IDS.store(0, Ordering::Relaxed);
    }
    #[allow(dead_code)]
    pub fn count() -> usize {
        CALLS.load(Ordering::Relaxed)
    }
    /// Sibling ids sent since the last [`reset`].
    #[allow(dead_code)]
    pub fn ids() -> usize {
        IDS.load(Ordering::Relaxed)
    }
}

/// Reproject a parent's children to **dense 1-based `position`** in the engine's
/// fractional-index order. `ordered_block_ids` is the authoritative
/// sibling order from `LoroEngine::children_ordered_block_ids` (including
/// soft-deleted blocks, which keep their slot). This is a projection-only write
/// — it mutates no Loro state and appends no op — so the op-log / sync surface
/// is unchanged while `ORDER BY position` stays consistent with the tree.
///
/// Called for each parent a create or move affects. A move that changes
/// parent must reproject **both** the source and the target parent (a
/// same-parent move reprojects the single group once — see the caller).
///
/// ## Cost
///
/// A **single** batched `UPDATE` for the whole sibling group (one
/// writer-lock round-trip), driven by a `json_each` value list of
/// `(id, rank)` pairs, with a `position IS NOT rank` guard so only rows whose
/// dense rank actually changed are written. The previous implementation issued
/// one indexed single-row `UPDATE` per sibling in a Rust loop — N writer-locked
/// round-trips inside the op tx, every rank rewritten unconditionally even when
/// unchanged. N is the full sibling group **including soft-deleted tombstones**
/// (they keep their slot in the engine tree), so a long-lived parent that has
/// churned blocks over its lifetime accumulates dead siblings; collapsing the N
/// statements into one bounds the cost of a hot insert/move at one round-trip
/// regardless of that tombstone tail. The skip-unchanged guard also makes the
/// common case (rank already correct) a no-op write.
///
/// One op reprojects its group as it applies. Boot replay and a transaction of
/// many creates reproject each group they touch once, at their end
/// (`ReplayDirtyParents`, `ChunkAccumulator`).
pub async fn reproject_dense_positions(
    conn: &mut SqliteConnection,
    ordered_block_ids: &[String],
) -> Result<(), AppError> {
    if ordered_block_ids.is_empty() {
        return Ok(());
    }
    #[cfg(any(test, feature = "test-util"))]
    reproject_call_spy::bump(ordered_block_ids.len());
    write_dense_ranks(conn, ordered_block_ids, 0).await?;
    Ok(())
}

/// [`reproject_dense_positions`] for a group whose only change is blocks
/// inserted at index `first_new` or later: the siblings before it keep
/// their ranks, so only the tail is sent. A page appended to a space sends one
/// pair where every page and tag of the space went before. `window` is the
/// group's order from index `offset` on, starting no later than the sibling
/// before `first_new`.
///
/// Returns `false`, having written nothing, when the sibling right before the
/// tail is off its rank: the caller then writes the whole group. A vault whose
/// purges ran before [`rank_purged_groups`] still holds their gaps, which lift
/// every later sibling above its rank. The check reads one row, so it does not
/// prove the siblings ahead are dense: a trashed block left on a stale rank
/// can cancel a gap. The tail then leaves those ranks as it found them, where
/// the whole-group write would have reset them; every rank it does write is
/// the engine's.
pub async fn reproject_dense_tail(
    conn: &mut SqliteConnection,
    window: &[String],
    offset: usize,
    first_new: usize,
) -> Result<bool, AppError> {
    let Some(tail_at) = first_new.checked_sub(offset) else {
        return Ok(false);
    };
    if let Some(before) = tail_at.checked_sub(1).and_then(|i| window.get(i)) {
        let position = sqlx::query_scalar!("SELECT position FROM blocks WHERE id = ?", before)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
        if position != i64::try_from(first_new).ok() {
            return Ok(false);
        }
    } else if first_new > 0 {
        return Ok(false);
    }
    let Some(tail) = window.get(tail_at..).filter(|tail| !tail.is_empty()) else {
        return Ok(true);
    };
    #[cfg(any(test, feature = "test-util"))]
    reproject_call_spy::bump(tail.len());
    write_dense_ranks(conn, tail, first_new).await?;
    Ok(true)
}

/// The oracle for [`reproject_dense_tail`]: the whole-group write it replaces
/// must find every rank already in place.
#[cfg(any(test, feature = "test-util"))]
pub(crate) async fn assert_dense_positions(
    conn: &mut SqliteConnection,
    ordered_block_ids: &[String],
) -> Result<(), AppError> {
    let rewritten = write_dense_ranks(conn, ordered_block_ids, 0).await?;
    assert_eq!(
        rewritten, 0,
        "reprojecting the tail left {rewritten} sibling(s) off the rank the whole-group \
         reprojection gives"
    );
    Ok(())
}

/// Write rank `first_index + i + 1` to `block_ids[i]`, in one statement.
/// Returns how many rows' `position` changed.
async fn write_dense_ranks(
    conn: &mut SqliteConnection,
    block_ids: &[String],
    first_index: usize,
) -> Result<u64, AppError> {
    // Build the `[{"id","rank"}, …]` value list once. rank is 1-based,
    // like the SQL `position` column; `saturating_add` guards the overflow.
    let pairs: Vec<serde_json::Value> = block_ids
        .iter()
        .enumerate()
        .map(|(i, block_id)| {
            let rank = i64::try_from(first_index.saturating_add(i))
                .unwrap_or(i64::MAX)
                .saturating_add(1);
            serde_json::json!({ "id": block_id, "rank": rank })
        })
        .collect();
    let payload = serde_json::Value::Array(pairs).to_string();

    // One statement for the whole list. `UPDATE … FROM (json_each …)` joins
    // each block to its target rank; `position IS NOT v.rank` skips rows that
    // already match (and, via `IS NOT`, still updates a row whose `position`
    // is NULL). Each matched row is an indexed PK update, but they now share a
    // single prepared statement / round-trip under the writer lock.
    let done = sqlx::query(
        "UPDATE blocks \
            SET position = v.rank \
         FROM ( \
             SELECT json_extract(value, '$.id')   AS id, \
                    json_extract(value, '$.rank') AS rank \
             FROM json_each(?1) \
         ) AS v \
         WHERE blocks.id = v.id \
           AND blocks.position IS NOT v.rank",
    )
    .bind(&payload)
    .execute(&mut *conn)
    .await?;
    Ok(done.rows_affected())
}

/// Project an `EditBlock` engine state into SQL via
/// `UPDATE blocks SET content = ? WHERE id = ?`. The `content` value
/// comes from the engine's post-apply read-back, not the payload's
/// `to_text` field directly. In a single-author scenario the two are
/// identical; in a concurrent-edit scenario the engine's character-level
/// merge produces different content from either peer's `to_text` (the
/// CRDT convergence win).
///
/// The UPDATE intentionally does NOT filter `deleted_at IS NULL`.
/// The engine ([`apply_edit_block_via_loro`](crate::apply::loro_apply::apply_edit_block_via_loro)) applies the diff-splice
/// whenever the block exists in its tree — deleted or not — so the
/// engine's LoroText (the sync-exported source of truth) is authoritative
/// for content. Filtering `deleted_at` here would silently no-op the
/// UPDATE on a tombstoned row, leaving `blocks.content` permanently
/// divergent from the CRDT with no restore path to reconcile it. Writing
/// content to a soft-deleted row is harmless because every read path
/// already filters `deleted_at`, and it does NOT resurrect the block (the
/// UPDATE never touches `deleted_at`).
pub async fn project_edit_block_to_sql(
    conn: &mut SqliteConnection,
    snapshot: &BlockSnapshot,
) -> Result<(), AppError> {
    sqlx::query!(
        "UPDATE blocks SET content = ? WHERE id = ?",
        snapshot.content,
        snapshot.block_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`project_set_property_to_sql`]'s reserved-key arm: the hot-path `blocks`
/// column update.
async fn project_reserved_property_to_column(
    conn: &mut SqliteConnection,
    payload: &SetPropertyPayload,
) -> Result<(), AppError> {
    let block_id = payload.block_id.as_str();
    // Route the reserved-key→`blocks`-column mapping through the
    // single drift-tested helper (`reserved_key_blocks_column`)
    // instead of a hand-rolled `match`, so a missing key
    // is a centralized concern rather than a per-site runtime
    // `Validation`. The four `RESERVED_PROPERTY_KEYS` reaching this branch
    // always resolve to a `Some(col)`; the `else` only fires if a key is
    // added to the reserved set without a mapping arm (drift), preserving
    // the prior catch-all's loud-error semantics.
    if let Some(col) = reserved_key_blocks_column(&payload.key) {
        // `col` is a fixed internal literal from the helper's allowlist,
        // never user input — safe to interpolate. The date-typed keys
        // carry their value in `value_date`; the others in `value_text`.
        // (`space` has its own branch in `project_set_property_to_sql` and never
        // reaches here.)
        let col_value: Option<&str> = match payload.key.as_str() {
            "due_date" | "scheduled_date" => payload.value_date.as_deref(),
            _ => payload.value_text.as_deref(),
        };
        // dynamic-sql: column name `col` comes only from the
        // reserved_key_blocks_column allowlist (a fixed internal literal,
        // never user input); the value is bound.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE blocks SET {col} = ? WHERE id = ?"
        )))
        .bind(col_value)
        .bind(block_id)
        .execute(&mut *conn)
        .await?;
    } else {
        return Err(AppError::validation(format!(
            "project_set_property_to_sql: unrecognised reserved key '{}'",
            payload.key,
        )));
    }
    Ok(())
}

/// The text `block_properties.value_list` holds for `list`. Under a
/// `ref` key it keeps only the items whose target has a `blocks` row, as the
/// foreign key keeps a single `value_ref`; `None` when no item is left, which
/// is no row.
async fn list_column_text(
    conn: &mut SqliteConnection,
    list: &agaric_store::op::PropertyList,
    is_ref: bool,
) -> Result<Option<String>, AppError> {
    use agaric_store::op::{PropertyList, PropertyListItem};
    if !is_ref {
        return Ok((!list.0.is_empty()).then(|| list.to_json()));
    }
    let targets_json = serde_json::to_string(&list.texts().collect::<Vec<_>>())?;
    let present: std::collections::HashSet<String> = sqlx::query_scalar!(
        r#"SELECT b.id AS "id!: String" FROM blocks b
           WHERE b.id IN (SELECT value FROM json_each(?1))"#,
        targets_json,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let kept = PropertyList(
        list.0
            .iter()
            .filter(|item| matches!(item, PropertyListItem::Text(id) if present.contains(id)))
            .cloned()
            .collect(),
    );
    Ok((!kept.0.is_empty()).then(|| kept.to_json()))
}

/// The type `block_id`'s space declares `key` as, or a built-in gives it;
/// `None` for a key with no definition. A space's own block is typed by its
/// space, as a reprojection of that space's doc types it.
async fn declared_value_type(
    conn: &mut SqliteConnection,
    block_id: &str,
    key: &str,
) -> Result<Option<String>, AppError> {
    if let Some(def) = agaric_store::op::builtin_property_def(key) {
        return Ok(Some(def.value_type.to_owned()));
    }
    // A block created in this transaction has its page before its own
    // `space_id` (`resolve_block_space`).
    Ok(sqlx::query_scalar!(
        "SELECT d.value_type FROM blocks b \
         LEFT JOIN blocks p ON p.id = b.page_id \
         JOIN property_definitions d \
           ON d.key = ?2 AND d.space_id IN (COALESCE(b.space_id, p.space_id), b.id) \
         WHERE b.id = ?1",
        block_id,
        key,
    )
    .fetch_optional(&mut *conn)
    .await?)
}

/// [`project_set_property_to_sql`]'s non-reserved arm: the `block_properties`
/// row, replaced by the payload's value, or by no row for a cleared value and
/// for a ref whose target has none. A date under a key not declared a date,
/// and a ref under a key not declared a ref, is written as text, where a
/// reprojection puts the engine's string.
async fn project_property_row(
    conn: &mut SqliteConnection,
    payload: &SetPropertyPayload,
) -> Result<(), AppError> {
    let value_bool_int: Option<i64> = payload.value_bool.map(i64::from);
    let block_id = payload.block_id.as_str();
    let declared = if payload.value_list.is_some()
        || payload.value_date.is_some()
        || payload.value_ref.is_some()
    {
        declared_value_type(conn, block_id, &payload.key).await?
    } else {
        None
    };
    let is_ref = declared.as_deref() == Some("ref");
    let value_list = match &payload.value_list {
        Some(list) => list_column_text(conn, list, is_ref).await?,
        None => None,
    };
    let payload_ref = payload
        .value_ref
        .as_ref()
        .map(agaric_core::ulid::BlockId::as_str);
    let value_ref = payload_ref.filter(|_| is_ref);
    let ref_as_text = payload_ref.filter(|_| !is_ref);
    let is_date = matches!(declared.as_deref(), Some("date" | "datetime"));
    let (value_text, value_date) = if payload.value_date.is_some() && !is_date {
        (payload.value_date.as_deref(), None)
    } else {
        (
            payload.value_text.as_deref().or(ref_as_text),
            payload.value_date.as_deref(),
        )
    };
    // The row is replaced whole, and both ways of holding no row below leave
    // it deleted: the engine holds the new value either way.
    sqlx::query!(
        "DELETE FROM block_properties WHERE block_id = ? AND key = ?",
        block_id,
        payload.key,
    )
    .execute(&mut *conn)
    .await?;
    // The `block_properties.exactly_one_value` CHECK (migration 0062)
    // forbids an all-NULL row. An all-None payload represents a cleared
    // property, whose correct SQL representation is row-absent —
    // NOT an all-NULL INSERT, which would abort the apply/replay
    // transaction. Mirror the sibling `reproject_property_row_from_engine`
    // guard, which returns before the INSERT for the same case. `validate_set_property` (op.rs) only logs an all-None
    // SetProperty for reserved keys today (routed to `blocks` columns by
    // `project_reserved_property_to_column`), so this is defense-in-depth
    // against a corrupted / older- or future-version op-log entry replayed
    // via undo/redo or the engine-less SQL-only fallback.
    if payload.value_text.is_none()
        && payload.value_num.is_none()
        && payload.value_date.is_none()
        && payload.value_ref.is_none()
        && value_bool_int.is_none()
        && value_list.is_none()
    {
        return Ok(());
    }
    // FK safety: `value_ref` is a FK to `blocks(id)` (migration
    // 0062, ON DELETE CASCADE) under `foreign_keys = ON`. A payload can
    // legitimately carry a `value_ref` whose target block has been purged
    // (a since-deleted cross reference, or an op replayed via undo/redo
    // against a now-gone target). An unguarded INSERT would raise FK 787
    // and abort the whole command/undo transaction — every retry failing
    // identically, wedging the undo entry. Guard the row exactly like the
    // sync-path twin `reproject_block_properties_from_engine`: insert only when `value_ref` is
    // NULL (no FK to satisfy — the value lives in another column) or its
    // target block exists. A dangling `value_ref` is dropped (row-absent),
    // the only valid representation — NULL-ing it would leave an all-NULL
    // row that violates the `exactly_one_value` CHECK (migration 0062).
    sqlx::query!(
        "INSERT INTO block_properties \
             (block_id, key, value_text, value_num, value_date, value_ref, value_bool, value_list) \
         SELECT ?, ?, ?, ?, ?, ?, ?, ? \
         WHERE ? IS NULL OR EXISTS (SELECT 1 FROM blocks WHERE id = ?)",
        block_id,
        payload.key,
        value_text,
        payload.value_num,
        value_date,
        value_ref,
        value_bool_int,
        value_list,
        value_ref,
        value_ref,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project a `SetProperty` engine state into SQL.
///
/// - **Reserved keys** (`todo_state`, `priority`, `due_date`,
///   `scheduled_date`) update the dedicated `blocks` column, NOT
///   `block_properties`.
/// - **Non-reserved keys** INSERT-OR-REPLACE a row in
///   `block_properties` with the typed value columns set per the
///   payload.
///
/// The engine compresses property values to a single string; SQL
/// preserves the typed shape (`value_num`, `value_date`, `value_ref`,
/// `value_bool`) for read-side filters (`WHERE value_num > ?` etc.).
/// The projection therefore reads the typed value fields off the
/// payload directly — the engine's post-apply state for a property
/// equals the payload's value field by construction.
pub async fn project_set_property_to_sql(
    conn: &mut SqliteConnection,
    payload: &SetPropertyPayload,
) -> Result<(), AppError> {
    if is_reserved_property_key(&payload.key) {
        project_reserved_property_to_column(conn, payload).await?;
    } else if payload.key == SPACE_PROPERTY_KEY {
        // `space` is column-backed ONLY — project the logged
        // `SetProperty(space)` op to the denormalized `blocks.space_id` for
        // the whole owning-page group; no block_properties row. Keeps old
        // op-log entries replaying correctly. Parity with `set_property_in_tx`.
        //
        // `blocks.space_id` now REFERENCES `spaces(id)` (migration
        // 0089). A remote / replayed op whose target is not a registered
        // space (purged, never synced, or mis-stamped) would trip FK 787 and
        // wedge the sync apply / undo replay; skip it instead, mirroring the
        // recovery path's degrade contract. Legitimate targets are registered before they
        // are referenced (the `is_space` property INSERT fires the 0089
        // registration trigger, and create-space emits it before any
        // membership op).
        let block_id = payload.block_id.as_str();
        if let Some(target) = &payload.value_ref {
            let target_str = target.as_str();
            let registered: i64 = sqlx::query_scalar!(
                r#"SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?) AS "e!: i64""#,
                target_str
            )
            .fetch_one(&mut *conn)
            .await?;
            if registered == 0 {
                tracing::warn!(
                    block_id,
                    space_id = target_str,
                    "project_set_property(space): target is not a registered space — \
                     skipping (dangling or mis-stamped value_ref, #708)"
                );
                return Ok(());
            }
        }
        sqlx::query!(
            "UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?",
            payload.value_ref,
            block_id,
            block_id
        )
        .execute(&mut *conn)
        .await?;
        agaric_store::cache::sync_pages_cache_space_ids(&mut *conn, &[block_id]).await?;
    } else {
        project_property_row(conn, payload).await?;
    }
    Ok(())
}

/// Project a `PurgeBlock` engine state into SQL. Hard-delete: the
/// row in `blocks` plus the row in `block_properties` plus rows in
/// `block_tags` keyed on this `block_id`.
///
/// The full SQL-side cascade against the descendant CTE — sweeping
/// `block_tag_inherited`, `block_links`, `agenda_cache`, `tags_cache`,
/// `pages_cache`, `attachments`, `block_drafts`, `fts_blocks`,
/// `page_aliases`, `projected_agenda_cache`, and `blocks` — lives in
/// `apply_purge_block_tx`. This projection handles only the per-
/// block-id rows in the three tables the engine knows about
/// (`blocks`, `block_properties`, `block_tags`); the cascade caller
/// invokes the engine's `apply_purge_block` for the seed plus every
/// descendant and the SQL-side helper for the rest.
pub async fn project_purge_block_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
) -> Result<(), AppError> {
    sqlx::query!("DELETE FROM block_tags WHERE block_id = ?", block_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM block_properties WHERE block_id = ?", block_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query!("DELETE FROM blocks WHERE id = ?", block_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// [`project_purge_blocks_to_sql`]'s tag, property and link rows keyed on the
/// purged set.
async fn delete_purge_ids_relation_rows(conn: &mut SqliteConnection) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM block_tags \
         WHERE block_id IN (SELECT id FROM _purge_ids) \
            OR tag_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_tag_inherited \
         WHERE block_id IN (SELECT id FROM _purge_ids) \
            OR tag_id IN (SELECT id FROM _purge_ids) \
            OR inherited_from IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_properties \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    // block_properties: a `value_ref` pointing into the purged set — DELETE
    // the property row (not SET NULL) to satisfy migration 0062's
    // exactly_one_value CHECK. Mirrors the local cascade.
    sqlx::query(
        "DELETE FROM block_properties \
         WHERE value_ref IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    agaric_store::cache::purge_refs_from_lists(conn, "", "SELECT id FROM _purge_ids", None).await?;
    sqlx::query(
        "DELETE FROM block_links \
         WHERE source_id IN (SELECT id FROM _purge_ids) \
            OR target_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`project_purge_blocks_to_sql`]'s derived-table sweep, keyed on the purged set.
async fn delete_purge_ids_derived_rows(conn: &mut SqliteConnection) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM agenda_cache \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM tags_cache \
         WHERE tag_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM pages_cache \
         WHERE page_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM attachments \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_drafts \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM fts_blocks \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM page_aliases \
         WHERE page_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM projected_agenda_cache \
         WHERE block_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    // block_tag_refs / page_link_cache: both columns FK into blocks(id) ON
    // DELETE CASCADE, but delete explicitly anyway so this list
    // stays the canonical record of every derived table PURGE touches.
    sqlx::query(
        "DELETE FROM block_tag_refs \
         WHERE source_id IN (SELECT id FROM _purge_ids) \
            OR tag_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM page_link_cache \
         WHERE source_page_id IN (SELECT id FROM _purge_ids) \
            OR target_page_id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Record the sibling groups a purge takes blocks from, before its `DELETE
/// FROM blocks`. `cte_prefix`, `members` and `bind` name the purged ids as in
/// `delete_blocks_in_subtree`. A group is a parent, or a space for its
/// top-level pages and tags; one whose parent is purged too is left out.
pub async fn record_purged_groups(
    conn: &mut SqliteConnection,
    cte_prefix: &str,
    members: &str,
    bind: Option<&str>,
) -> Result<(), AppError> {
    // dynamic-sql: a TEMP table, which the macros cannot check.
    sqlx::query("DROP TABLE IF EXISTS _purged_groups")
        .execute(&mut *conn)
        .await?;
    // dynamic-sql: a TEMP table, which the macros cannot check.
    sqlx::query("CREATE TEMP TABLE _purged_groups (parent_id TEXT, space_id TEXT)")
        .execute(&mut *conn)
        .await?;
    // dynamic-sql: the callers' runtime membership shapes.
    let mut insert = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{cte_prefix}INSERT INTO _purged_groups (parent_id, space_id) \
         SELECT DISTINCT parent_id, space_id FROM blocks \
         WHERE id IN ({members}) \
           AND (parent_id IS NULL OR parent_id NOT IN ({members}))"
    )));
    if let Some(bind) = bind {
        insert = insert.bind(bind.to_owned());
    }
    insert.execute(&mut *conn).await?;
    Ok(())
}

/// Rank the groups [`record_purged_groups`] recorded densely again, in their
/// stored order, once the purged rows are gone. An import writes the engine's
/// dense rank to the blocks it changed alone, so over a gap that rank collides
/// with an untouched sibling's and SQL orders the two apart from the engine.
pub async fn rank_purged_groups(conn: &mut SqliteConnection) -> Result<(), AppError> {
    // dynamic-sql: a TEMP table, which the macros cannot check.
    sqlx::query(
        "UPDATE blocks SET position = r.rank \
         FROM ( \
             SELECT id, ROW_NUMBER() OVER ( \
                        PARTITION BY parent_id, \
                                     CASE WHEN parent_id IS NULL THEN space_id END \
                        ORDER BY position, id \
                    ) AS rank \
             FROM blocks \
             WHERE parent_id IN (SELECT parent_id FROM _purged_groups) \
                OR (parent_id IS NULL AND space_id IN ( \
                       SELECT space_id FROM _purged_groups WHERE parent_id IS NULL)) \
         ) AS r \
         WHERE blocks.id = r.id AND blocks.position IS NOT r.rank",
    )
    .execute(&mut *conn)
    .await?;
    // dynamic-sql: a TEMP table, which the macros cannot check.
    sqlx::query("DROP TABLE _purged_groups")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Project a remote-purge delta into SQL by hard-deleting an EXPLICIT id set.
///
/// Unlike [`project_purge_block_to_sql`] (which clears only the three engine
/// tables for one id) and unlike the local SQL cascade
/// (`materializer/handlers/loro_apply.rs::purge_block_sql_cascade`, which
/// derives the descendant set from the recursive purge CTE), this helper is
/// given the COMPLETE purged set — seed + every descendant — directly by the
/// engine (`import_with_changed_and_purged_blocks`). The engine pruned the
/// whole subtree from its index, so there is nothing left in the live tree to
/// drive a descendant walk: we delete `WHERE <key> IN (ids)` against the
/// provided set instead.
///
/// The table set mirrors `purge_block_sql_cascade` exactly (it is the
/// canonical record of every derived table PURGE touches) so a remote purge
/// projects to byte-identical SQL state as a local purge. Mechanics also
/// mirror that function: build a `_purge_ids` TEMP table once, run every
/// DELETE joined to it under `defer_foreign_keys = ON`, then drop the temp
/// table to keep the pooled connection's temp namespace clean.
///
/// Empty `block_ids` ⇒ no-op. Idempotent: re-running with the same ids
/// deletes nothing the second time (every row is already gone).
///
/// Returns the live blocks left behind whose `((ref))` or `[[link]]` named a
/// purged id, their edges now unresolved, as `purge_block_sql_cascade` does,
/// for the caller to re-strip once the purge commits.
pub async fn project_purge_blocks_to_sql(
    conn: &mut SqliteConnection,
    block_ids: &[&str],
) -> Result<Vec<String>, AppError> {
    if block_ids.is_empty() {
        return Ok(Vec::new());
    }
    // The inbound-sync caller now sets this for its WHOLE projection tx
    // (SQLite resets it at COMMIT/ROLLBACK, and setting it twice is idempotent).
    // It stays here because this is a self-contained public helper: its
    // documented contract is that the DELETE set below is safe in any FK order
    // on whatever connection it is handed, tx or autocommit, and that must not
    // become the caller's responsibility.
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *conn)
        .await?;
    // Defensive drop guards against a prior crash that leaked the table on
    // this pooled connection (mirrors `purge_block_sql_cascade`).
    sqlx::query("DROP TABLE IF EXISTS _purge_ids")
        .execute(&mut *conn)
        .await?;
    sqlx::query("CREATE TEMP TABLE _purge_ids (id TEXT PRIMARY KEY)")
        .execute(&mut *conn)
        .await?;
    for id in block_ids {
        sqlx::query("INSERT OR IGNORE INTO _purge_ids (id) VALUES (?)")
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    let fts_referrers = agaric_store::cache::unresolve_links_into_purged(
        &mut *conn,
        "",
        "SELECT id FROM _purge_ids",
        None,
    )
    .await?;
    // Same DELETE set as the local cascade, joined to `_purge_ids` instead of
    // `_purge_descendants`. Order: child/edge tables before `blocks` so the
    // final `blocks` delete has no dangling references (also covered by
    // `defer_foreign_keys = ON`).
    delete_purge_ids_relation_rows(&mut *conn).await?;
    delete_purge_ids_derived_rows(&mut *conn).await?;
    record_purged_groups(&mut *conn, "", "SELECT id FROM _purge_ids", None).await?;
    sqlx::query(
        "DELETE FROM blocks \
         WHERE id IN (SELECT id FROM _purge_ids)",
    )
    .execute(&mut *conn)
    .await?;
    rank_purged_groups(&mut *conn).await?;
    sqlx::query("DROP TABLE _purge_ids")
        .execute(&mut *conn)
        .await?;
    Ok(fts_referrers)
}

/// Project a `DeleteBlock` engine state into SQL. The engine's
/// `apply_delete_block` writes a fixed-marker `deleted_at` value (the
/// CRDT only needs to know "deleted vs not"); the SQL side stamps the
/// real timestamp from `record.created_at` so `block_lifecycle`
/// reports / restore-cohort lookups remain accurate. The caller passes
/// the timestamp string explicitly rather than reading it back from
/// the engine — see `apply_delete_block_via_loro` for the wiring.
///
/// **Cascade scope.** This projection walks the active-descendant set and
/// soft-deletes every active descendant. The engine's
/// `apply_delete_block` is per-block-id only, so the engine-side
/// fan-out for descendants is handled by `dispatch_delete_descendants`
/// (`dispatch_restore_descendants` is the symmetric helper for
/// restore); SQL state for the cohort is correct as soon as this
/// projection runs.
///
/// **Depth.** The walk is depth-UNBOUNDED: it batches the capped
/// descendant CTE (invariant #9 — `d.depth < 100` per batch) and
/// re-anchors at the cap boundary via
/// [`agaric_store::block_descendants::collect_subtree_ids_unbounded`], so a
/// merged sync tree deeper than the cap does not truncate its cascade
/// (which would leave the sub-cap descendants live under a tombstoned
/// ancestor). Crossing the cap warns loudly in the collector.
///
/// **Idempotence.** The `WHERE deleted_at IS NULL` filter on the
/// UPDATE (and on the walk's recursive arm) makes a re-apply a no-op
/// for rows already soft-deleted at any earlier timestamp.
///
/// Returns the walked cohort (seed + the active descendants stamped by
/// this call) so the sync-import caller can fan the tombstone out to
/// the per-space engine (see `import_and_project` Pass C).
pub async fn project_delete_block_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    deleted_at: i64,
) -> Result<Vec<String>, AppError> {
    let cohort = agaric_store::block_descendants::collect_subtree_ids_unbounded(
        &mut *conn,
        block_id,
        agaric_store::block_descendants::DescendantWalkFilter::Active,
    )
    .await?;
    let payload = serde_json::Value::from(cohort.clone()).to_string();
    // dynamic-sql: json_each id-list UPDATE over the walked cohort (the id
    // set is computed at runtime by the batched walk); single bound JSON
    // parameter, immune to the SQLite variable limit.
    sqlx::query(
        "UPDATE blocks SET deleted_at = ?1 \
         WHERE id IN (SELECT value FROM json_each(?2)) AND deleted_at IS NULL",
    )
    .bind(deleted_at)
    .bind(&payload)
    .execute(&mut *conn)
    .await?;
    Ok(cohort)
}

/// Project a `MoveBlock` engine state into SQL.  Mirrors the per-block
/// `UPDATE blocks SET parent_id = ?, position = ? WHERE id = ?` shape
/// of `apply_move_block_tx`.  The snapshot's `parent_id` / `position`
/// fields are the source of truth — the engine's per-key LWW resolves
/// concurrent reparents on the engine side, and we project that
/// post-LWW state here.
///
/// **Sibling-shift.** A `MoveBlock` op's `new_position` is taken at
/// face value; ordering collisions accept the LWW outcome. Loro's
/// per-key LWW means two devices moving distinct blocks to the same
/// position resolve to the same final state on both sides (same
/// `(parent_id, position)` per block), and a single SQL row per block
/// keeps the projection 1:1 with the engine state. Position
/// uniqueness is not enforced in the schema; concurrent moves to the
/// same position are an application-layer concern.
pub async fn project_move_block_to_sql(
    conn: &mut SqliteConnection,
    snapshot: &BlockSnapshot,
) -> Result<(), AppError> {
    let parent_id = snapshot.parent_id.as_deref();
    sqlx::query!(
        "UPDATE blocks SET parent_id = ?, position = ? WHERE id = ?",
        parent_id,
        snapshot.position,
        snapshot.block_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project a `RestoreBlock` engine state into SQL. Mirrors the cohort
/// UPDATE in `apply_restore_block_tx` — clears `deleted_at` for every
/// block in the seed's *cohort-contiguous* descendant CTE that was
/// soft-deleted at the same `deleted_at_ref` timestamp.
///
/// **Cohort identity is structural, not value-only.** The walk
/// uses [`descendants_cte_cohort`](agaric_store::descendants_cte_cohort), whose recursive arm only descends
/// into a child that shares the cohort timestamp. This keeps the restore
/// set a *connected* chain of same-cohort blocks rooted at the seed, so a
/// separately-deleted nested subtree sitting below a boundary block of a
/// different cohort is never reached — even when its `deleted_at` happens
/// to equal `deleted_at_ref`. The earlier flat form
/// (`id IN (subtree) AND deleted_at = ?`) keyed cohort membership purely
/// on timestamp equality and would resurrect such a descendant, leaving
/// it live under a still-tombstoned parent.
///
/// The cohort timestamp is non-monotonic wall-clock ms
/// (`agaric_store::db::now_ms`), so two independent deletes CAN collide on the
/// same value; scoping to a contiguous parent-chain from the seed makes
/// cohort identity robust against that collision for every case except a
/// fully-contiguous same-ms nested re-delete (seed and the nested
/// subtree separated only by blocks that all share the colliding ts),
/// which is structurally indistinguishable without a stored cohort id.
///
/// **Engine fan-out trade-off.** The engine's `apply_restore_block` is
/// per-block-id only, so only the SEED block is applied to the engine
/// here. The descendant cohort's engine state is reconciled by the
/// `dispatch_restore_descendants` fanout (SQL state for
/// the full cohort is correct as soon as this projection runs; engine
/// state for descendants follows).
///
/// **Idempotence.** The `WHERE deleted_at = ?` filter makes a re-apply a
/// no-op for rows that have already been restored (their `deleted_at` is
/// now NULL and won't match `= ?`, and the recursive arm likewise stops
/// descending past a restored boundary).
pub async fn project_restore_block_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    deleted_at_ref: i64,
) -> Result<Vec<String>, AppError> {
    let (_, restored_ancestors) = restore_cohort_to_sql(conn, block_id, deleted_at_ref).await?;
    Ok(restored_ancestors)
}

/// [`project_restore_block_to_sql`], returning the cohort it cleared beside
/// the ancestor chain.
async fn restore_cohort_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    deleted_at_ref: i64,
) -> Result<(Vec<String>, Vec<String>), AppError> {
    // The engine fan-out does not read the cleared ids: a `RestoreBlock`'s
    // cohort is captured PRE-UPDATE by `collect_restore_cohort` and fanned out
    // by `dispatch_restore_descendants`. The page rows below do.
    let cleared = clear_cohort_deleted_at_downward(&mut *conn, block_id, deleted_at_ref).await?;

    // Also restore UPWARD, mirroring `restore_block_inner`. The cohort
    // CTE above only clears `deleted_at` downward, but the block's PARENT may
    // itself be soft-deleted (delete child → later delete parent: the parent's
    // cascade SKIPS the already-deleted child, so the child becomes a trash
    // root). Restoring the child alone would leave it LIVE under a
    // still-tombstoned, invisible parent — absent from both tree and trash.
    // Restore the contiguous soft-deleted ancestor chain up to the nearest live
    // ancestor (or root) so the command and op-replay/sql_only paths converge on
    // identical settled state.
    //
    // RETURN the restored ancestor chain so the via-loro caller can fan
    // it out to the per-space Loro engine. The SQL UPDATE clears `deleted_at`
    // upward but the engine's `apply_restore_block` is per-block-id, so without
    // an engine fan-out the ancestors stay tombstoned in the CRDT and a later
    // `reproject_block_deleted_at` re-deletes them in SQL (self-perpetuating
    // divergence). The page/space re-derivation from the topmost id runs in the
    // via-loro arm; this projection owns the `deleted_at` clear and the page
    // rows it brings back.
    let restored_ancestors =
        agaric_store::block_descendants::restore_deleted_ancestor_chain(&mut *conn, block_id)
            .await?
            .chain;
    // The rebuild swept a trashed page's `pages_cache` row, and the
    // Pages list reads its rows from there.
    let restored: Vec<&String> = cleared.iter().chain(&restored_ancestors).collect();
    agaric_store::cache::insert_missing_pages_cache_rows(&mut *conn, &restored).await?;

    Ok((cleared, restored_ancestors))
}

/// Clear `deleted_at` over the cohort-contiguous subtree rooted at `block_id`
/// — the DOWNWARD half of [`project_restore_block_to_sql`], with none of its
/// upward `restore_deleted_ancestor_chain` half.
///
/// Extracted so the two callers cannot drift on the walk filter or the UPDATE
/// shape:
///
/// * [`project_restore_block_to_sql`] — a genuine `RestoreBlock`, which wants
///   BOTH halves (restoring a child out of a tombstoned parent must
///   un-delete the parent chain too, or the child becomes a live invisible
///   orphan).
/// * the un-sweep in the `MoveBlock` tail
///   ([`crate::apply::sql_only::unsweep_inherited_cohort_after_move`]), which
///   must NOT touch the ancestors. There the block has already been REPARENTED
///   away from the tombstoned chain, so "up" now points at the block's NEW
///   ancestors — restoring them would resurrect the *target* subtree, a
///   different (and unrequested) cohort. The moved subtree does not become an
///   invisible orphan either: the caller re-derives its tombstone from the new
///   position immediately afterwards.
///
/// # The returned ids
///
/// Exactly the rows the UPDATE cleared — `RETURNING id`, so it is the
/// statement's own answer rather than a second SELECT that could disagree with
/// it, and it costs no extra round trip.
///
/// `project_restore_block_to_sql` gives the pages among them back their cache
/// rows (its engine fan-out takes the cohort `collect_restore_cohort` captured
/// pre-UPDATE). The un-sweep caller needs them because its cohort has no other
/// witness: a `MoveBlock` has no `deleted_at_ref` to walk back from once the
/// clear has run, so without this list the engine mirror
/// (`dispatch_unswept_cohort`) would have nothing to mirror. See
/// [`crate::apply::sql_only::unsweep_inherited_cohort_after_move`].
pub(crate) async fn clear_cohort_deleted_at_downward(
    conn: &mut SqliteConnection,
    block_id: &str,
    deleted_at_ref: i64,
) -> Result<Vec<String>, AppError> {
    // The cohort walk is depth-UNBOUNDED (batched capped CTE,
    // re-anchored at the depth-100 boundary) so a merged sync tree deeper
    // than the cap restores its WHOLE contiguous cohort instead of leaving
    // the sub-cap tail tombstoned. Cohort identity stays structural:
    // each batch's recursive arm only descends through `deleted_at = ?`
    // children, and continuation batches re-anchor only at rows that
    // matched the cohort filter.
    let cohort = agaric_store::block_descendants::collect_subtree_ids_unbounded(
        &mut *conn,
        block_id,
        agaric_store::block_descendants::DescendantWalkFilter::Cohort(deleted_at_ref),
    )
    .await?;
    let payload = serde_json::Value::from(cohort).to_string();
    // dynamic-sql: json_each id-list UPDATE over the walked cohort; single
    // bound JSON parameter, immune to the SQLite variable limit.
    //
    // `RETURNING id` names exactly the rows this UPDATE touched. The
    // walked cohort is a superset in principle (the walker admits the SEED
    // unconditionally, whatever its own `deleted_at`), so reading the
    // statement's own answer is what keeps the engine mirror from restoring a
    // block SQL never restored.
    let cleared: Vec<String> = sqlx::query_scalar(
        "UPDATE blocks SET deleted_at = NULL \
         WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at = ?2 \
         RETURNING id",
    )
    .bind(&payload)
    .bind(deleted_at_ref)
    .fetch_all(&mut *conn)
    .await?;
    Ok(cleared)
}

/// Project a `DeleteProperty` engine state into SQL.  Mirrors the
/// per-key match in `apply_delete_property_tx`:
///
/// - **Reserved keys** (`todo_state`, `priority`, `due_date`,
///   `scheduled_date`) clear the dedicated `blocks` column.
/// - **Non-reserved keys** delete the `block_properties` row keyed on
///   `(block_id, key)`.
///
/// Idempotent on either branch — the UPDATE on a column already NULL
/// is a no-op, and the DELETE matching zero rows is a no-op.
pub async fn project_delete_property_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    key: &str,
) -> Result<(), AppError> {
    if is_reserved_property_key(key) {
        // Route the reserved-key→`blocks`-column mapping through the
        // single drift-tested helper (`reserved_key_blocks_column`)
        // instead of a hand-rolled `match`. The four
        // `RESERVED_PROPERTY_KEYS` reaching this branch always resolve to a
        // `Some(col)`; the `else` preserves the prior catch-all's loud-error
        // semantics for a reserved key added without a mapping arm (drift).
        if let Some(col) = reserved_key_blocks_column(key) {
            // dynamic-sql: `col` is a fixed internal literal from the helper's
            // allowlist, never user input — safe to interpolate. (`space` has
            // its own branch below and never reaches here, so no page-group
            // fan-out.)
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE blocks SET {col} = NULL WHERE id = ?"
            )))
            .bind(block_id)
            .execute(&mut *conn)
            .await?;
        } else {
            return Err(AppError::validation(format!(
                "project_delete_property_to_sql: unrecognised reserved key '{key}'",
            )));
        }
    } else if key == SPACE_PROPERTY_KEY {
        // `space` is column-backed only — project the logged
        // `DeleteProperty(space)` op to clear `blocks.space_id` for the whole
        // owning-page group; no block_properties row. Parity with the set path.
        sqlx::query!(
            "UPDATE blocks SET space_id = NULL WHERE id = ? OR page_id = ?",
            block_id,
            block_id
        )
        .execute(&mut *conn)
        .await?;
        agaric_store::cache::sync_pages_cache_space_ids(&mut *conn, &[block_id]).await?;
    } else {
        sqlx::query!(
            "DELETE FROM block_properties WHERE block_id = ? AND key = ?",
            block_id,
            key,
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Project an `AddTag` engine state into SQL via
/// `INSERT OR IGNORE INTO block_tags`.
///
/// **Note on `tag_inheritance::propagate_tag_to_descendants`.** The
/// caller (the per-op branch in `apply_op_tx`) is responsible for
/// invoking it AFTER the projection. Keeps the helper pure.
pub async fn project_add_tag_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    tag_id: &str,
) -> Result<(), AppError> {
    sqlx::query!(
        "INSERT OR IGNORE INTO block_tags (block_id, tag_id) VALUES (?, ?)",
        block_id,
        tag_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project a `RemoveTag` engine state into SQL.  Mirrors the
/// `DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?` shape of
/// `apply_remove_tag_tx`.
///
/// **Note on `tag_inheritance::remove_inherited_tag`.**  The caller
/// invokes it AFTER the projection — same shape as `AddTag` above.
pub async fn project_remove_tag_to_sql(
    conn: &mut SqliteConnection,
    block_id: &str,
    tag_id: &str,
) -> Result<(), AppError> {
    sqlx::query!(
        "DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?",
        block_id,
        tag_id,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project an `AddPageAlias` into `page_aliases`.
///
/// `page_aliases.alias` is unique across pages, so an alias another page
/// already holds stays with it. The write path refuses such an alias before it
/// appends the op, so only a replay of an older op lands here, and it must not
/// take a row from a newer one; the losing claim is logged and stays in the
/// engine. A merge settles a contest by page id instead, in
/// [`reproject_page_aliases_from_engine`]. Re-adding a spelling of an alias the
/// page holds respells its row. A page with no `blocks` row writes nothing.
pub async fn project_add_page_alias_to_sql(
    conn: &mut SqliteConnection,
    page_id: &str,
    alias: &str,
) -> Result<(), AppError> {
    let alias = alias.trim();
    let holder = sqlx::query_scalar!("SELECT page_id FROM page_aliases WHERE alias = ?", alias)
        .fetch_optional(&mut *conn)
        .await?;
    match holder {
        None => {
            sqlx::query!(
                "INSERT INTO page_aliases (page_id, alias) \
                 SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?1)",
                page_id,
                alias,
            )
            .execute(&mut *conn)
            .await?;
        }
        Some(holder) if holder == page_id => {
            sqlx::query!(
                "UPDATE page_aliases SET alias = ?1 WHERE page_id = ?2 AND alias = ?1",
                alias,
                page_id,
            )
            .execute(&mut *conn)
            .await?;
        }
        Some(holder) => {
            tracing::warn!(
                page_id,
                alias,
                holder = %holder,
                "page alias is already another page's; that page keeps it (#5387)"
            );
        }
    }
    Ok(())
}

/// Project a `RemovePageAlias` into `page_aliases`: drop the page's
/// row for any spelling of `alias`. A row another page holds is not touched.
pub async fn project_remove_page_alias_to_sql(
    conn: &mut SqliteConnection,
    page_id: &str,
    alias: &str,
) -> Result<(), AppError> {
    let alias = alias.trim();
    sqlx::query!(
        "DELETE FROM page_aliases WHERE page_id = ? AND alias = ?",
        page_id,
        alias,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Re-project a block's attachments from the engine after an import or in
/// disaster recovery. A live entry inserts its row, or renames the row
/// it has; a tombstone deletes the row. A row the engine holds no entry for is
/// left alone: the boot backfill has not reached it yet.
///
/// The entry's name and path come from a peer, so they get the sanitising
/// and coercion the op apply path runs. `fs_path` and
/// `content_hash` belong to this device once its row exists, since dedup
/// repoints `fs_path`, so an existing row keeps them.
pub async fn reproject_attachments_from_engine(
    conn: &mut SqliteConnection,
    block_id: &str,
    entries: &[crate::loro::engine::EngineAttachment],
) -> Result<(), AppError> {
    for entry in entries {
        let id = entry.attachment_id.as_str();
        if entry.deleted_at.is_some() {
            sqlx::query!("DELETE FROM attachments WHERE id = ?", id)
                .execute(&mut *conn)
                .await?;
            continue;
        }
        let f = &entry.fields;
        let filename = agaric_core::attachment_filename::sanitize_attachment_filename(&f.filename);
        let fs_path =
            agaric_core::attachment_path::AttachmentFsPath::coerce_from_peer(&f.fs_path, id);
        let fs_path = fs_path.as_str();
        if filename != f.filename || fs_path != f.fs_path {
            tracing::warn!(
                attachment_id = id,
                filename = %f.filename,
                fs_path = %f.fs_path,
                "sanitized an unsafe attachment filename or fs_path on reprojection (#5608)"
            );
        }
        sqlx::query!(
            "INSERT INTO attachments \
                 (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(id) DO UPDATE SET filename = excluded.filename \
             WHERE filename <> excluded.filename",
            id,
            block_id,
            f.mime_type,
            filename,
            f.size_bytes,
            fs_path,
            f.created_at,
            f.content_hash,
        )
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Re-project a page's aliases from the engine after an import or in disaster
/// recovery: the page's rows become `aliases`. Rows already equal to
/// `aliases` are left alone.
///
/// An alias two pages claim goes to the lower page id, whichever of the two is
/// reprojected first and on whichever device, so engines that converged project
/// the same rows. The loser keeps its engine entry and loses the row.
pub async fn reproject_page_aliases_from_engine(
    conn: &mut SqliteConnection,
    page_id: &str,
    aliases: &[String],
) -> Result<(), AppError> {
    let existing = sqlx::query_scalar!("SELECT alias FROM page_aliases WHERE page_id = ?", page_id)
        .fetch_all(&mut *conn)
        .await?;
    let desired: std::collections::HashSet<&str> = aliases.iter().map(String::as_str).collect();
    if existing.len() == desired.len() && existing.iter().all(|a| desired.contains(a.as_str())) {
        return Ok(());
    }
    sqlx::query!("DELETE FROM page_aliases WHERE page_id = ?", page_id)
        .execute(&mut *conn)
        .await?;
    for alias in aliases {
        let alias = alias.trim();
        // A page with no `blocks` row projects nothing, so it takes nothing.
        sqlx::query!(
            "DELETE FROM page_aliases \
             WHERE alias = ?1 AND page_id > ?2 \
               AND EXISTS (SELECT 1 FROM blocks WHERE id = ?2)",
            alias,
            page_id,
        )
        .execute(&mut *conn)
        .await?;
        project_add_page_alias_to_sql(conn, page_id, alias).await?;
    }
    Ok(())
}

/// Give each alias the engines claim and no `page_aliases` row holds to its
/// lowest claimant with a `blocks` row, spelled as that page's map holds it,
/// so removing or purging a contested alias's holder hands the alias
/// to the next claimant. A soft-deleted page still has a `blocks` row, so it
/// keeps its claim until it is purged.
///
/// Call it once per transaction, after the transaction's last alias op: run
/// per op, a respell's remove (the same alias, re-cased, removed and added in
/// one edit) would hand the row away before its add. The caller must hold no
/// engine guard.
pub async fn project_unheld_page_alias_claims(
    conn: &mut SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
) -> Result<(), sqlx::Error> {
    let claims = registry.page_alias_claims();
    if claims.is_empty() {
        return Ok(());
    }
    let mut held: std::collections::HashSet<String> =
        sqlx::query_scalar!("SELECT alias FROM page_aliases")
            .fetch_all(&mut *conn)
            .await?
            .iter()
            .map(|alias| page_alias_key(alias))
            .collect();
    for (page_id, alias) in claims {
        let key = page_alias_key(&alias);
        if held.contains(&key) {
            continue;
        }
        let inserted = sqlx::query!(
            "INSERT INTO page_aliases (page_id, alias) \
             SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?1)",
            page_id,
            alias,
        )
        .execute(&mut *conn)
        .await?;
        if inserted.rows_affected() > 0 {
            held.insert(key);
        }
    }
    Ok(())
}

/// Project an engine-side block snapshot to SQL after a sync-pull
/// import. Drives the `apply_remote` side of
/// `sync_protocol::loro_sync`.
///
/// Behaviour:
///
/// * `Some(snapshot)` → **UPSERT** (`INSERT … ON CONFLICT(id) DO
///   UPDATE`) the `blocks` row, writing only the engine-authoritative
///   core columns `(block_type, content, parent_id, position)`.
///
///   This must NOT be `INSERT OR REPLACE`: REPLACE deletes the
///   conflicting row first, and with `PRAGMA foreign_keys=ON` the
///   `ON DELETE CASCADE` FKs then cascade-delete every derived row
///   (`block_tags`, `block_properties`, `block_links`, `page_aliases`,
///   `*_cache`, …) and reset the un-listed columns (`deleted_at`,
///   `todo_state`, `priority`, `due_date`, `scheduled_date`, `page_id`)
///   to their defaults. The changed set [`import_with_changed_blocks`]
///   returns can span *every* block in the space (snapshot import /
///   brute-force fallback — it is bounded to the delta only for
///   recognised incremental shapes), so a single inbound sync could wipe
///   the whole space's derived/soft-delete state. The
///   conflict-update touches only the core columns and leaves the
///   derived and soft-delete columns intact.
///
///   Note `deleted_at` is deliberately preserved, not re-derived from
///   the engine: the engine's `read_deleted` only marks the delete
///   *seed* (descendant soft-deletes are an SQL-side CTE fan-out, never
///   mirrored into the engine), so projecting it per-block here would
///   resurrect soft-deleted descendants. Remote delete/restore and
///   tag/property *changes* therefore still require a per-op projection
///   Pass — out of scope for this core-shape upsert.
///
///   [`import_with_changed_blocks`]: crate::loro::engine::LoroEngine::import_with_changed_blocks
/// * `None` → engine has no record of `block_id`. An absent engine
///   record could mean (a) the block was hard-purged on the remote
///   (legitimate delete-from-SQL), or (b) a transient engine miss the
///   caller shouldn't act on, so this logs a warn + skips.  The next
///   sync-pull that carries an explicit purge op re-triggers this
///   path with proper semantics via the per-op projection helpers.
pub async fn project_block_full_to_sql(
    conn: &mut SqliteConnection,
    space_id: &agaric_store::space::SpaceId,
    block_id: &agaric_core::ulid::BlockId,
    snapshot: Option<&crate::loro::engine::BlockSnapshot>,
) -> Result<(), AppError> {
    if let Some(snap) = snapshot {
        let parent_id = snap.parent_id.as_deref();
        // Space membership is the `blocks.space_id` column (never a
        // `block_properties` row). Every block carried in space S's
        // per-space Loro doc belongs to S, so stamp `space_id` from the
        // doc's space on both insert and conflict-update — this is how a
        // synced block gets its space (the per-op `space` projection only
        // fires for the page that holds the `SetProperty(space)` op; the
        // engine-reproject path must set it for EVERY block or synced
        // blocks land NULL and vanish from space-filtered reads).
        //
        // Stamp conditionally via a subquery so it can never violate the
        // `space_id REFERENCES spaces(id)` FK (migration 0089): if
        // the space isn't registered yet, resolve to NULL rather than abort
        // the inbound tx. The space's own block travels in this doc
        // and is what registers the space (its `is_space` row fires the 0089
        // trigger), so the sync path projects it first; it is excluded from
        // the stamp itself (`id <> block`) because a space is not a page OF
        // itself and every space-scoped listing relies on its `space_id`
        // staying NULL.
        let space_id_str = space_id.as_str();
        // A page block's `page_id` is `id` (the command path stamps
        // it inline; the deferred `SetBlockPageId` materialize task is
        // skipped for pages — see `materializer/dispatch.rs`). This
        // engine-reproject path is the canonical sync-pull import, so
        // without stamping it here a synced page lands with NULL `page_id`
        // and is invisible to every `page_id`-scoped read (page listing,
        // backlinks, subtree) until a full cache rebuild. Non-page blocks
        // keep NULL on insert (the deferred task fills them); the conflict
        // branch must NOT clobber a non-page block's already-resolved
        // `page_id`, so it only overwrites for pages (`page_id = id`).
        let page_id = (snap.block_type == "page").then_some(snap.block_id.as_str());
        // `parent_id` is bound RAW — deliberately. It is a self-FK to
        // `blocks(id)`, and the `(SELECT id FROM spaces WHERE id = ?)` guard
        // used for `space_id` one line down must NOT be copied onto it: a
        // dangling parent would then resolve to NULL, silently reparenting the
        // block to the vault root, and — unlike `space_id`, which a boot
        // backfill reconciles once the space block arrives — nothing would ever
        // put it back. A clean abort is the correct outcome for a genuinely
        // unresolvable parent; the callers' job is to make sure the parent IS
        // resolvable (the inbound sync path projects any engine ancestor SQL is
        // missing before this pass, and defers FK enforcement to commit so
        // intra-transaction ordering cannot matter). All this call adds is a
        // diagnosable log line: SQLite's 787 names neither table nor row.
        let result = sqlx::query!(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, space_id, page_id) \
             VALUES (?, ?, ?, ?, ?, (SELECT id FROM spaces WHERE id = ? AND id <> ?), ?) \
             ON CONFLICT(id) DO UPDATE SET \
                 block_type = excluded.block_type, \
                 content = excluded.content, \
                 parent_id = excluded.parent_id, \
                 position = excluded.position, \
                 space_id = (SELECT id FROM spaces WHERE id = ? AND id <> ?), \
                 page_id = CASE WHEN excluded.block_type = 'page' \
                                THEN excluded.id ELSE blocks.page_id END",
            snap.block_id,
            snap.block_type,
            snap.content,
            parent_id,
            snap.position,
            space_id_str,
            snap.block_id,
            page_id,
            space_id_str,
            snap.block_id,
        )
        .execute(&mut *conn)
        .await;
        if let Err(err) = result {
            if err
                .as_database_error()
                .and_then(sqlx::error::DatabaseError::code)
                .is_some_and(|code| code == "787")
            {
                tracing::error!(
                    space_id = %space_id.as_str(),
                    block_id = %snap.block_id,
                    parent_id = ?parent_id,
                    "#4083: projecting a block's core columns hit a FOREIGN KEY \
                     violation; `parent_id` is the only reference here that can \
                     dangle, so a parent id absent from `blocks` is the likely \
                     cause — but note `page_id` is also an unguarded \
                     `REFERENCES blocks(id)` in this statement, so rule it out \
                     rather than assuming (the tx is aborted; nothing was written)"
                );
            }
            return Err(err.into());
        }
        Ok(())
    } else {
        tracing::warn!(
            space_id = %space_id.as_str(),
            block_id = %block_id.as_str(),
            "project_block_full_to_sql: engine has no record; skipping (defer to explicit purge op)"
        );
        Ok(())
    }
}

/// [`reproject_property_row_from_engine`]'s `value_type` lookup: the
/// built-in definition's, else the block's space's definition in
/// `value_types`, defaulting to `text` for a key the space does not declare:
/// an undeclared custom key is the ordinary case, not a missing definition.
fn declared_value_type_or_text<'a>(
    value_types: &'a std::collections::HashMap<String, String>,
    key: &str,
) -> &'a str {
    if let Some(def) = agaric_store::op::builtin_property_def(key) {
        return def.value_type;
    }
    value_types.get(key).map_or("text", String::as_str)
}

/// The column an engine value lands in: a native typed value in its own,
/// whatever the key's declared type, and a string where that type
/// puts it.
fn engine_value_fields(
    key: &str,
    value: &crate::loro::engine::PropertyValue,
    value_types: &std::collections::HashMap<String, String>,
) -> agaric_store::op::PropertyValueFields {
    use crate::loro::coerce::{coerce, value_fields_under};
    use crate::loro::engine::PropertyValue;
    use agaric_store::op::PropertyValueFields;
    match value {
        // Native typed values route straight to their column, whatever the
        // key's declared type.
        PropertyValue::Num(n) => PropertyValueFields {
            value_num: Some(*n),
            ..Default::default()
        },
        PropertyValue::Bool(b) => PropertyValueFields {
            value_bool: Some(*b),
            ..Default::default()
        },
        PropertyValue::Null => PropertyValueFields::default(),
        PropertyValue::List(list) => PropertyValueFields {
            value_list: Some(list.clone()),
            ..Default::default()
        },
        // A String value is text/date/ref/select (or a legacy pre-§2.1
        // Str-encoded number/bool): it lands where the key's declared type
        // puts it, as that type reads it (`coerce`), defaulting to "text" for
        // an undeclared key. One the type does not take is kept in
        // `value_text`, out of the column the type's readers read.
        PropertyValue::Str(s) => {
            let value_type = declared_value_type_or_text(value_types, key);
            coerce(value, value_type).map_or_else(
                || PropertyValueFields {
                    value_text: Some(s.clone()),
                    ..Default::default()
                },
                |fit| value_fields_under(&fit, value_type),
            )
        }
    }
}

/// [`reproject_block_properties_from_engine`]'s per-key row: route the engine
/// value to its typed `block_properties` column and INSERT it, a string its
/// key's type does not take to `value_text` and a list to `value_list`
/// ([`list_column_text`]); row-absent for a cleared or dangling value.
async fn reproject_property_row_from_engine(
    conn: &mut SqliteConnection,
    block_id: &agaric_core::ulid::BlockId,
    key: &str,
    value: &crate::loro::engine::PropertyValue,
    value_types: &std::collections::HashMap<String, String>,
) -> Result<(), AppError> {
    let block_id_str = block_id.as_str();
    let fields = engine_value_fields(key, value, value_types);
    let value_text = fields.value_text.as_deref();
    let value_num = fields.value_num;
    let value_date = fields.value_date.as_deref();
    let value_ref = fields
        .value_ref
        .as_ref()
        .map(agaric_core::ulid::BlockId::as_str);
    let value_bool = fields.value_bool.map(i64::from);
    let value_list = match &fields.value_list {
        Some(list) => {
            let is_ref = value_types.get(key).is_some_and(|ty| ty == "ref");
            list_column_text(conn, list, is_ref).await?
        }
        None => None,
    };

    // The `block_properties.exactly_one_value` CHECK (migration 0062)
    // forbids an all-NULL row. An explicit-null engine value (a cleared
    // property) routes to no column. The correct SQL representation of a
    // cleared property is row-absent — the up-front DELETE already removed
    // any prior row — so skip the INSERT rather than violate the CHECK and
    // abort the whole inbound-sync transaction.
    if value_text.is_none()
        && value_num.is_none()
        && value_date.is_none()
        && value_ref.is_none()
        && value_bool.is_none()
        && value_list.is_none()
    {
        return Ok(());
    }

    // FK safety: `value_ref` is a FK to `blocks(id)` (migration
    // 0062, ON DELETE CASCADE) under `foreign_keys = ON`. The engine can
    // legitimately hand back a ref whose target has no `blocks` row in
    // THIS space — a cross-space reference. An unguarded INSERT would
    // raise FK 787 and abort the whole inbound-sync `BEGIN IMMEDIATE`
    // transaction; every retry would fail identically, wedging sync for
    // that peer/space. Guard the row exactly like the sibling
    // `reproject_block_tags_from_engine`: insert only when
    // `value_ref` is NULL (no FK to satisfy — the value lives in another
    // column) or its target block exists. A dangling/cross-space ref is
    // dropped (row-absent), which is the only valid representation —
    // NULL-ing `value_ref` would leave an all-NULL row that violates the
    // `exactly_one_value` CHECK, and authoritative-replace already removed
    // any prior row via the up-front DELETE. `project_dropped_refs` projects a
    // dropped ref again once its target has a row.
    sqlx::query!(
        "INSERT INTO block_properties \
             (block_id, key, value_text, value_num, value_date, value_ref, value_bool, value_list) \
         SELECT ?, ?, ?, ?, ?, ?, ?, ? \
         WHERE ? IS NULL OR EXISTS (SELECT 1 FROM blocks WHERE id = ?)",
        block_id_str,
        key,
        value_text,
        value_num,
        value_date,
        value_ref,
        value_bool,
        value_list,
        value_ref,
        value_ref,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`reproject_block_properties_from_engine`]'s reserved-key pass: the hot-path
/// `blocks` column update.
async fn reproject_reserved_columns_from_engine(
    conn: &mut SqliteConnection,
    block_id_str: &str,
    props: &[(String, crate::loro::engine::PropertyValue)],
) -> Result<(), AppError> {
    // Reserved hot-path keys → dedicated `blocks` columns.
    // Authoritative-replace: collect each reserved key's engine value (None
    // when absent / cleared on the remote), then a single UPDATE sets all
    // four columns at once — present keys to their value, absent keys to
    // NULL. All four are stored as `Str` in the engine (todo_state/priority
    // are text; due_date/scheduled_date are date strings); render each to
    // its string form (`Null` → column NULL), mirroring the local
    // `project_set_property_to_sql` routing.
    let mut todo_state: Option<String> = None;
    let mut priority: Option<String> = None;
    let mut due_date: Option<String> = None;
    let mut scheduled_date: Option<String> = None;
    for (key, value) in props {
        match key.as_str() {
            "todo_state" => todo_state = value.as_legacy_string(),
            "priority" => priority = value.as_legacy_string(),
            "due_date" => due_date = value.as_legacy_string(),
            "scheduled_date" => scheduled_date = value.as_legacy_string(),
            _ => {}
        }
    }
    sqlx::query!(
        "UPDATE blocks SET \
             todo_state = ?, priority = ?, due_date = ?, scheduled_date = ? \
         WHERE id = ?",
        todo_state,
        priority,
        due_date,
        scheduled_date,
        block_id_str,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Re-project a block's full property set from the engine into the SQL
/// `block_properties` table (non-reserved keys) and the dedicated
/// `blocks` hot-path columns (reserved keys) after a sync-pull import.
///
/// This closes the property-propagation residual:
/// [`project_block_full_to_sql`] deliberately touches only the core
/// `blocks` columns, so remote `SetProperty` / `DeleteProperty` changes
/// would otherwise never reach SQL.  `apply_remote` calls this helper
/// per changed block with the engine's post-import **typed** property
/// snapshot (`props`, from
/// [`crate::loro::engine::LoroEngine::read_all_properties_typed`]).
///
/// ## Authoritative-replace semantics
///
/// The engine is the source of truth after an import, so the helper
/// first `DELETE`s all existing `block_properties` rows for the block,
/// then re-INSERTs one row per non-reserved engine property.  This makes
/// remote *deletes* propagate correctly: a property removed on the
/// remote is absent from `props`, so the stale SQL row is swept by the
/// up-front DELETE and never re-inserted.
///
/// ## Typed-column routing
///
/// The engine stores each value as a native [`PropertyValue`](crate::loro::engine::PropertyValue)
/// (`Num`/`Bool`/`Str`/`Null`), so numbers and booleans route **directly**
/// to `value_num` / `value_bool` with no string round-trip — the engine is
/// type-lossless end-to-end. A `Str` covers text/date/ref/select (all
/// `LoroValue::String` in Loro per the §8 Q5 encoding); only that case
/// consults `value_types`, the block's space's definitions
/// ([`crate::block_ops::load_value_types`], defaulting to `"text"`), to
/// pick the column, and it still tolerates a legacy pre-§2.1 `Str`-encoded
/// number/boolean. A `Str` its key's type does not take (`coerce`: a number
/// that fails to parse, a date that is not `YYYY-MM-DD`, a boolean other than
/// `true` / `false`, a ref that is not a ULID) is kept in `value_text`, where
/// the type's readers, reading its own column, do not see it. An
/// explicit `Null` (cleared) routes to no column — and since
/// `block_properties` has an `exactly_one_value` CHECK (migration 0062)
/// that forbids an all-NULL row, it is represented as row-absent (no INSERT;
/// the up-front DELETE already cleared any prior row).
///
/// ## Reserved keys → hot-path `blocks` columns
///
/// Reserved property keys (`todo_state`, `priority`, `due_date`,
/// `scheduled_date`) live on dedicated `blocks` columns, not in
/// `block_properties`, so they are skipped by the `block_properties`
/// pass above.  A second pass re-projects them to their columns,
/// mirroring the local [`project_set_property_to_sql`] routing
/// (`todo_state`/`priority` → text columns; `due_date`/`scheduled_date`
/// → date columns; the engine stores all four as a single string that
/// maps directly).  Authoritative-replace holds here too: a single
/// `UPDATE` sets each column from the engine value and NULLs any
/// reserved key *absent* from `props`, so a remote delete/clear of a
/// hot-path key propagates.
///
/// This pass touches only the four hot-path columns — never `deleted_at`
/// — so it cannot resurrect a soft-deleted cohort (re-projecting a
/// hot-path value onto an already-soft-deleted block is harmless: every
/// read path filters by `deleted_at`).  The agenda/projected-agenda
/// caches that read `due_date`/`scheduled_date`/`todo_state` are rebuilt
/// by the inbound-sync cache fan-out
/// (the app-layer `materializer::Materializer::enqueue_inbound_sync_rebuilds`).
pub async fn reproject_block_properties_from_engine(
    conn: &mut SqliteConnection,
    block_id: &agaric_core::ulid::BlockId,
    props: &[(String, crate::loro::engine::PropertyValue)],
    value_types: &std::collections::HashMap<String, String>,
) -> Result<(), AppError> {
    // Authoritative replace: clear all existing rows first so remote
    // deletes (absent from `props`) are swept and never re-inserted.
    //
    // Safe by construction: a non-reserved `block_properties` row can only
    // exist for a block whose property writes went through the engine. The
    // SQL-only fallbacks (`apply_set_property_sql_only`, orphan-tag adoption,
    // undo) either fire only when the block has no resolvable space — in
    // which case it is in no per-space engine and never reaches this sync
    // path — or also append the op to the op_log, which drives the engine via
    // the materializer. So the engine is never *behind* SQL for a synced
    // block, and this DELETE never sweeps a property the engine doesn't know.
    // (A future change that lets spaceless blocks into an engine must revisit
    // this.)
    let block_id_str = block_id.as_str();
    sqlx::query!(
        "DELETE FROM block_properties WHERE block_id = ?",
        block_id_str
    )
    .execute(&mut *conn)
    .await?;

    for (key, value) in props {
        if is_column_backed_property_key(key) {
            // Reserved keys map to dedicated `blocks` columns, never
            // `block_properties` (handled by `reproject_reserved_columns_from_engine`).
            // `space` is likewise column-backed (`blocks.space_id`,
            // stamped from the per-space doc in `project_block_full_to_sql`)
            // — it must NEVER be written back as a `block_properties` row
            // here, or inbound sync would resurrect the rows migration 0087
            // removed.
            continue;
        }
        reproject_property_row_from_engine(conn, block_id, key, value, value_types).await?;
    }
    reproject_reserved_columns_from_engine(conn, block_id_str, props).await?;
    Ok(())
}

/// The `block_properties` column a `Str` value the type takes lands in under a
/// definition of `value_type` (`None`: the key is undeclared), as
/// `reproject_property_row_from_engine` routes it; one it does not take lands
/// in `value_text`. A definition change moves the key's values when this
/// changes, or as [`retype_moves_str_values`] says.
pub fn str_column_for(value_type: Option<&str>) -> &'static str {
    match value_type {
        Some("number") => "value_num",
        Some("boolean") => "value_bool",
        Some("date" | "datetime") => "value_date",
        Some("ref") => "value_ref",
        _ => "value_text",
    }
}

/// Whether a definition change from `from` to `to` (`None`: undeclared) moves
/// the key's `Str` values, so that they are re-typed from the engine: to
/// another column ([`str_column_for`]), or between `datetime` and `date`,
/// which share `value_date` and take different strings.
pub fn retype_moves_str_values(from: Option<&str>, to: Option<&str>) -> bool {
    let datetime = |value_type| value_type == Some("datetime");
    str_column_for(from) != str_column_for(to) || datetime(from) != datetime(to)
}

/// Project `space_id`'s definition of `key`: upsert `def`, or delete
/// the row on `None`. An existing row keeps its `created_at`.
pub async fn project_property_def_to_sql(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
    def: Option<&agaric_store::op::PropertyDefState>,
) -> Result<(), AppError> {
    let Some(def) = def else {
        sqlx::query!(
            "DELETE FROM property_definitions WHERE space_id = ? AND key = ?",
            space_id,
            key,
        )
        .execute(&mut *conn)
        .await?;
        return Ok(());
    };
    let now = agaric_core::time::now_rfc3339();
    sqlx::query!(
        "INSERT INTO property_definitions \
             (space_id, key, value_type, options, created_at, multiple, description) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT (space_id, key) DO UPDATE \
         SET value_type = excluded.value_type, options = excluded.options, \
             multiple = excluded.multiple, description = excluded.description",
        space_id,
        key,
        def.value_type,
        def.options,
        now,
        def.multiple,
        def.description,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Re-type `space_id`'s values under `key` after its definition moved them to
/// another column: each of `holders`, the engine's values under the
/// key, whose block row is in the space gets its row rewritten under
/// `value_type` (`None`: the key is no longer declared). Returns the blocks it
/// rewrote. A holder with no row in the space is left to its own projection.
pub async fn reproject_key_values(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
    value_type: Option<&str>,
    holders: &[(String, crate::loro::engine::PropertyValue)],
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    if holders.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(&holders.iter().map(|(id, _)| id).collect::<Vec<_>>())?;
    let in_space: std::collections::HashSet<String> = sqlx::query_scalar!(
        r#"SELECT b.id AS "id!: String" FROM blocks b
           WHERE b.id IN (SELECT value FROM json_each(?1))
             AND (+b.space_id = ?2 OR +b.id = ?2)"#,
        ids_json,
        space_id,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    // The key's own type, so an undeclared key routes to text.
    let value_types = std::collections::HashMap::from([(
        key.to_owned(),
        value_type.unwrap_or("text").to_owned(),
    )]);
    let mut rewritten = Vec::new();
    for (id, value) in holders.iter().filter(|(id, _)| in_space.contains(id)) {
        sqlx::query!(
            "DELETE FROM block_properties WHERE block_id = ? AND key = ?",
            id,
            key,
        )
        .execute(&mut *conn)
        .await?;
        let block_id = agaric_core::ulid::BlockId::from_trusted(id);
        reproject_property_row_from_engine(conn, &block_id, key, value, &value_types).await?;
        rewritten.push(block_id);
    }
    Ok(rewritten)
}

/// Re-project the refs the FK guard dropped: each value an engine holds
/// under a key its space declares `ref`, whose holder has no row for the key
/// while the target has a `blocks` row; and each list there with an item its
/// row lacks while the item's target has one. The guard drops a ref
/// whose target has no row yet, as when the target's space is imported after
/// the holder's, and nothing else revisits the holder. `holders_of(space_id, key)` reads that
/// space's engine and holds no guard past its return. Returns the blocks it
/// re-projected.
pub async fn project_dropped_refs(
    conn: &mut SqliteConnection,
    holders_of: impl Fn(
        &str,
        &str,
    ) -> Result<Vec<(String, crate::loro::engine::PropertyValue)>, AppError>,
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    use crate::loro::coerce::coerce;
    use crate::loro::engine::PropertyValue;
    let ref_keys =
        sqlx::query!("SELECT space_id, key FROM property_definitions WHERE value_type = 'ref'")
            .fetch_all(&mut *conn)
            .await?;
    let mut healed = Vec::new();
    for def in ref_keys {
        let holders = holders_of(&def.space_id, &def.key)?;
        let lists: std::collections::HashMap<String, PropertyValue> = holders
            .iter()
            .filter(|(_, value)| matches!(value, PropertyValue::List(_)))
            .cloned()
            .collect();
        healed.extend(project_dropped_list_refs(conn, &def.space_id, &def.key, lists).await?);
        let targets: serde_json::Map<String, serde_json::Value> = holders
            .into_iter()
            .filter_map(|(holder, value)| match coerce(&value, "ref") {
                Some(PropertyValue::Str(target)) => Some((holder, target.into())),
                _ => None,
            })
            .collect();
        if targets.is_empty() {
            continue;
        }
        let targets_json = serde_json::Value::Object(targets).to_string();
        let dropped: Vec<(String, PropertyValue)> = sqlx::query!(
            r#"SELECT CAST(je.key AS TEXT) AS "block_id!: String",
                      CAST(je.value AS TEXT) AS "target!: String"
               FROM json_each(?1) je
               WHERE EXISTS (SELECT 1 FROM blocks WHERE id = je.value)
                 AND NOT EXISTS (SELECT 1 FROM block_properties bp
                                 WHERE bp.block_id = je.key AND bp.key = ?2)"#,
            targets_json,
            def.key,
        )
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|row| (row.block_id, PropertyValue::Str(row.target)))
        .collect();
        healed.extend(
            reproject_key_values(conn, &def.space_id, &def.key, Some("ref"), &dropped).await?,
        );
    }
    Ok(healed)
}

/// [`project_dropped_refs`] for the lists `space_id`'s engine holds under its
/// `ref` key `key`: a holder whose list has an item its row lacks, while the
/// item's target has a `blocks` row, is projected again.
async fn project_dropped_list_refs(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
    mut lists: std::collections::HashMap<String, crate::loro::engine::PropertyValue>,
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    use crate::loro::engine::PropertyValue;
    if lists.is_empty() {
        return Ok(Vec::new());
    }
    let items: serde_json::Map<String, serde_json::Value> = lists
        .iter()
        .filter_map(|(holder, value)| match value {
            PropertyValue::List(list) => {
                Some((holder.clone(), list.texts().collect::<Vec<_>>().into()))
            }
            _ => None,
        })
        .collect();
    let items_json = serde_json::Value::Object(items).to_string();
    let dropped: Vec<(String, PropertyValue)> = sqlx::query_scalar!(
        r#"SELECT CAST(h.key AS TEXT) AS "block_id!: String"
           FROM json_each(?1) h
           WHERE EXISTS (
               SELECT 1 FROM json_each(h.value) item
               WHERE EXISTS (SELECT 1 FROM blocks WHERE id = item.value)
                 AND NOT EXISTS (
                     SELECT 1 FROM block_properties bp, json_each(bp.value_list) held
                     WHERE bp.block_id = h.key AND bp.key = ?2
                       AND held.value = item.value))"#,
        items_json,
        key,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter_map(|holder| lists.remove_entry(&holder))
    .collect();
    reproject_key_values(conn, space_id, key, Some("ref"), &dropped).await
}

/// Project the tag edges the FK guard in [`reproject_block_tags_from_engine`]
/// dropped: each `(block, tag)` of `edges` with no `block_tags` row
/// whose block and tag both have a `blocks` row. The guard drops an edge whose
/// tag has no row yet, as when the tag's space is imported after the holder's,
/// and nothing else revisits the holder. It only adds. Returns the blocks it
/// gave a row, each once.
///
/// An edge is not checked against the space SQL places its block in. A block
/// moved to another space can stay live in its old doc for the rest of a
/// session. If its tag was removed in the new doc, and the same import brings
/// a new tag block, the old doc's edge comes back. It stays until the block's
/// tags are next re-projected. Closing that needs the holder's SQL space
/// carried with each edge, as [`reproject_key_values`] does. The sequence is
/// rare and the stray tag is transient, so the trade was not made.
pub async fn project_dropped_tags(
    conn: &mut SqliteConnection,
    edges: &[(String, String)],
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    if edges.is_empty() {
        return Ok(Vec::new());
    }
    let edges_json = serde_json::to_string(edges)?;
    // `OR IGNORE` skips an edge already held, and `RETURNING` names only the
    // rows inserted. Both guards: an edge whose block or tag has no row would
    // fail the FK.
    let tagged: std::collections::BTreeSet<String> = sqlx::query_scalar!(
        r#"INSERT OR IGNORE INTO block_tags (block_id, tag_id)
           SELECT json_extract(je.value, '$[0]'), json_extract(je.value, '$[1]')
           FROM json_each(?1) je
           WHERE EXISTS (SELECT 1 FROM blocks WHERE id = json_extract(je.value, '$[0]'))
             AND EXISTS (SELECT 1 FROM blocks WHERE id = json_extract(je.value, '$[1]'))
           RETURNING block_id AS "block_id!: String""#,
        edges_json,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    Ok(tagged
        .iter()
        .map(|id| agaric_core::ulid::BlockId::from_trusted(id))
        .collect())
}

/// The blocks of `space_id`, the Trash's included, with a row under `key`: the
/// holders SQL shows. An engine also holds a value SQL shows no row for (a ref
/// whose target is gone), which a rename and a merge write over.
pub async fn visible_holders(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
) -> Result<std::collections::HashSet<String>, AppError> {
    let ids = sqlx::query_scalar!(
        r#"SELECT bp.block_id AS "block_id!: String" FROM block_properties bp
           JOIN blocks b ON b.id = bp.block_id
           WHERE bp.key = ?1 AND (b.space_id = ?2 OR b.id = ?2)"#,
        key,
        space_id,
    )
    .fetch_all(conn)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Project a `RenamePropertyKey`: every row of `space_id` under
/// `old_key` whose block holds no `new_key` row moves to `new_key`, and the
/// space's definition moves when it declares no `new_key`, keeping its
/// `created_at`. The engine's rule, so the two agree.
pub async fn project_rename_property_key_to_sql(
    conn: &mut SqliteConnection,
    space_id: &str,
    old_key: &str,
    new_key: &str,
) -> Result<(), AppError> {
    sqlx::query!(
        "UPDATE block_properties SET key = ?3 \
         WHERE key = ?2 \
           AND EXISTS (SELECT 1 FROM blocks b WHERE b.id = block_properties.block_id \
                       AND (b.space_id = ?1 OR b.id = ?1)) \
           AND NOT EXISTS (SELECT 1 FROM block_properties t \
                           WHERE t.block_id = block_properties.block_id AND t.key = ?3)",
        space_id,
        old_key,
        new_key,
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!(
        "UPDATE property_definitions SET key = ?3 \
         WHERE space_id = ?1 AND key = ?2 \
           AND NOT EXISTS (SELECT 1 FROM property_definitions t \
                           WHERE t.space_id = ?1 AND t.key = ?3)",
        space_id,
        old_key,
        new_key,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project a `RenamePropertyOption`: every row of `space_id` under
/// `key` holding `old`, alone or as items of a list, gets `new` there. A
/// select's string value always lands in `value_text`, so this is the engine's
/// rule.
pub async fn project_rename_property_option_to_sql(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
    old: &str,
    new: &str,
) -> Result<(), AppError> {
    sqlx::query!(
        "UPDATE block_properties SET value_text = ?4 \
         WHERE key = ?2 AND value_text = ?3 \
           AND EXISTS (SELECT 1 FROM blocks b WHERE b.id = block_properties.block_id \
                       AND (b.space_id = ?1 OR b.id = ?1))",
        space_id,
        key,
        old,
        new,
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!(
        "UPDATE block_properties \
         SET value_list = (SELECT json_group_array( \
                               CASE WHEN je.value = ?3 THEN ?4 ELSE je.value END ORDER BY je.key) \
                           FROM json_each(block_properties.value_list) je) \
         WHERE key = ?2 \
           AND EXISTS (SELECT 1 FROM json_each(block_properties.value_list) je \
                       WHERE je.value = ?3) \
           AND EXISTS (SELECT 1 FROM blocks b WHERE b.id = block_properties.block_id \
                       AND (b.space_id = ?1 OR b.id = ?1))",
        space_id,
        key,
        old,
        new,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Project a `RewriteProperties`'s value writes: each write's row is
/// replaced by its value, typed by `value_types` (the space's definitions
/// after the op's own), or removed. A write to a block with no row in the
/// space is skipped, as the engine skips one it no longer holds.
pub async fn project_property_value_writes(
    conn: &mut SqliteConnection,
    space_id: &str,
    writes: &[agaric_store::op::PropertyValueWrite],
    value_types: &std::collections::HashMap<String, String>,
) -> Result<(), AppError> {
    if writes.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(
        &writes
            .iter()
            .map(|w| w.block_id.as_str())
            .collect::<Vec<_>>(),
    )?;
    let in_space: std::collections::HashSet<String> = sqlx::query_scalar!(
        r#"SELECT b.id AS "id!: String" FROM blocks b
           WHERE b.id IN (SELECT value FROM json_each(?1))
             AND (+b.space_id = ?2 OR +b.id = ?2)"#,
        ids_json,
        space_id,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let writes: Vec<_> = writes
        .iter()
        .filter(|w| in_space.contains(w.block_id.as_str()))
        .collect();
    let rows_json = serde_json::to_string(
        &writes
            .iter()
            .map(|w| (w.block_id.as_str(), w.key.as_str()))
            .collect::<Vec<_>>(),
    )?;
    sqlx::query!(
        "DELETE FROM block_properties WHERE (block_id, key) IN \
           (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))",
        rows_json,
    )
    .execute(&mut *conn)
    .await?;
    for write in writes {
        if let Some(value) = &write.value {
            let value = crate::loro::engine::PropertyValue::from(value);
            reproject_property_row_from_engine(
                conn,
                &write.block_id,
                &write.key,
                &value,
                value_types,
            )
            .await?;
        }
    }
    Ok(())
}

/// Re-project a block's full tag set from the engine into the SQL
/// `block_tags` table after a sync-pull import.
///
/// This closes the tag-propagation residual:
/// [`project_block_full_to_sql`] touches only the core `blocks` columns,
/// so remote `AddTag` / `RemoveTag` changes would otherwise never reach
/// SQL.  `apply_remote` calls this helper per changed block with the
/// engine's post-import tag-id list (`tag_ids`, from
/// [`crate::loro::engine::LoroEngine::read_tags`] — the values are tag
/// block ULIDs, matching `block_tags.tag_id`).
///
/// ## Authoritative-replace semantics
///
/// The engine is the source of truth after an import, so the helper
/// first `DELETE`s all existing `block_tags` rows for the block, then
/// re-inserts one row per engine tag.  This makes remote *removals*
/// propagate correctly: a tag removed on the remote is absent from
/// `tag_ids`, so the stale SQL edge is swept by the up-front DELETE and
/// never re-inserted.
///
/// ## Skip-unchanged guard + single batched INSERT
///
/// Two shapes bound the cost per changed block:
///
/// * **Skip-unchanged.** The block's current SQL edge set is read first
///   (one indexed SELECT); when it already equals the engine set the
///   DELETE + re-insert is skipped entirely — the common case for a block
///   that reached the changed set through a content / property / position
///   edit rather than a tag op. (The comparison uses the raw engine list,
///   so a dangling engine tag id — see FK safety below — keeps the sets
///   unequal and re-runs the replace, which then picks up a target that has
///   since arrived. A holder no later import touches gets that edge from
///   [`project_dropped_tags`].)
/// * **One `json_each` INSERT.** The re-insert is a single
///   `INSERT … SELECT FROM json_each(?)` statement over the whole tag
///   list (mirroring [`reproject_dense_positions`]) instead of one
///   round-trip per tag.
///
/// ## FK safety (dangling / cross-space tag ids)
///
/// `block_tags.tag_id` has an FK to `blocks(id)` (the tag block).
/// `apply_remote` upserts every changed block — including tag blocks —
/// in the core pass before this one, so the common case is covered. But
/// `read_tags` can still return a tag id with **no** `blocks` row: the
/// engine's `apply_purge_block` removes a purged tag block's own entries
/// without scrubbing the dangling element it left in *other* blocks' tag
/// lists, and a cross-space tag block isn't in this space's doc at all.
/// `INSERT OR IGNORE` suppresses only UNIQUE conflicts, **not** FK
/// violations — an unguarded insert of such an id would abort the whole
/// inbound-sync tx (and keep failing on retry). So the INSERT is gated on
/// the tag block existing: a dangling/foreign edge is silently dropped,
/// matching the engine's intent (the tag block is gone) without breaking
/// the sync. A foreign edge stays dropped only until the tag's space lands:
/// [`project_dropped_tags`] then gives it its row.
pub async fn reproject_block_tags_from_engine(
    conn: &mut SqliteConnection,
    block_id: &agaric_core::ulid::BlockId,
    tag_ids: &[String],
) -> Result<(), AppError> {
    let block_id_str = block_id.as_str();

    // Skip-unchanged guard: compare the current SQL edge set against
    // the engine set (both as sets — `block_tags` rows are PK-unique, and
    // the HashSet dedups any repeated engine id) and return before touching
    // the write path when they already agree.
    // dynamic-sql: pre-read of the current edge set for the set-equality skip;
    // runtime form because block_tags is compared as a set before any write.
    let existing: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM block_tags WHERE block_id = ?")
            .bind(block_id_str)
            .fetch_all(&mut *conn)
            .await?;
    let desired: std::collections::HashSet<&str> = tag_ids.iter().map(String::as_str).collect();
    if existing.len() == desired.len() && existing.iter().all(|t| desired.contains(t.as_str())) {
        return Ok(());
    }

    // Authoritative replace: clear all existing edges first so remote
    // removals (absent from `tag_ids`) are swept and never re-inserted.
    sqlx::query!("DELETE FROM block_tags WHERE block_id = ?", block_id_str)
        .execute(&mut *conn)
        .await?;

    if tag_ids.is_empty() {
        return Ok(());
    }

    // One `json_each`-driven statement for the whole tag list
    // (mirrors `reproject_dense_positions`) instead of a round-trip per
    // tag. FK-safe + idempotent per row: the `EXISTS` guard drops a
    // dangling/cross-space tag id (see the "FK safety" doc above — plain
    // `INSERT OR IGNORE` would still FK-abort the inbound-sync tx) and
    // `OR IGNORE` keeps duplicate engine ids a no-op like the local
    // `add_tag_inner` path.
    let payload = serde_json::Value::from(tag_ids).to_string();
    // dynamic-sql: batched json_each re-insert, mirrors reproject_dense_positions;
    // runtime form because the tag list arrives as a JSON payload parameter.
    sqlx::query(
        "INSERT OR IGNORE INTO block_tags (block_id, tag_id) \
         SELECT ?1, je.value FROM json_each(?2) AS je \
         WHERE EXISTS (SELECT 1 FROM blocks WHERE id = je.value)",
    )
    .bind(block_id_str)
    .bind(&payload)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// What [`reproject_block_deleted_at_from_engine`] wrote for one block.
#[derive(Debug, Default)]
pub struct DeletedAtReprojection {
    /// The `(block_id, deleted_at)` pairs newly stamped into SQL (cascade or
    /// sweep), so the caller can fan the tombstones out to the per-space
    /// engine: a block whose engine meta stays "live" while SQL says
    /// "deleted" trips the outbound freshness gate.
    pub stamped: Vec<(String, i64)>,
    /// The cohort a restore cleared, the block included. A member may carry
    /// its own delete mark in the engine: a device that restores a block
    /// under the seed brings the seed back as an ancestor and leaves the rest
    /// of the seed's cohort in its Trash. The caller re-reads each member's
    /// mark.
    pub restored: Vec<String>,
}

/// Re-project a block's soft-delete state from the engine into SQL
/// after a sync-pull import.
///
/// [`project_block_full_to_sql`] deliberately preserves `deleted_at`
/// (re-deriving it per-block would resurrect soft-deleted descendants),
/// so remote `DeleteBlock` / `RestoreBlock` changes never reach SQL
/// through it. This helper closes that gap. `apply_remote` calls it per
/// changed block with the engine's post-import seed timestamp
/// (`engine_deleted_at`, from
/// [`crate::loro::engine::LoroEngine::read_deleted_at`]).
///
/// # What the register does and does not mean
///
/// The IMPORT path writes `deleted_at` on the **delete seed** only — the
/// descendant cascade is an SQL/app derivation per the engine boundary — which
/// is why this helper re-derives the cascade in SQL rather than trusting
/// per-block engine state.
///
/// **The register is NOT seed-only in general, though.** The OP path fans
/// `ApplyEffects::deleted_cohort` — seed *plus* every cascaded descendant —
/// onto the per-space engine post-commit
/// (`materializer::handlers::apply::dispatch_delete_descendants`), and the
/// move sweep mirrors its own cohort inline. So a cascade member's register is
/// routinely set on the op path and absent on the import path, and a device
/// that reads `Some(ts)` here cannot conclude "this block is a delete seed".
/// That asymmetry is deliberate and load-bearing; it is stated here because an
/// earlier version of this doc claimed the seed-only property outright, and a
/// reader who believes it will write a bug.
///
/// The consequence that matters: **any arm that clears a cascade member's
/// `deleted_at` in SQL must mirror the clear onto the register too**, or the
/// next import re-trashes the rows through the `Some(ts)` branch below. There
/// is exactly one such arm, the un-sweep
/// (`crate::apply::sql_only::unsweep_inherited_cohort_after_move`), and
/// it does mirror — not from where it sits (off boot replay, a
/// move whose subject is tombstoned is routed to the engine-LESS
/// `apply_move_block_sql_only` by `resolve_block_space`'s
/// `deleted_at IS NULL` filter) but by threading the
/// cleared ids out to the post-commit
/// `materializer::handlers::apply::dispatch_unswept_cohort`, which resolves
/// the space with `resolve_soft_deleted_block_space`, as the purge path does.
/// The semantics it propagates — a CRDT-visible resurrection reaching the
/// DELETING peer — are the maintainer's ruling
/// (<https://github.com/jfolcini/agaric/issues/4204#issuecomment-5420988056>).
/// The canonical statement of the mechanism lives on that un-sweep;
/// `unsweep_reaches_the_engine_register_4204_4390` is the measurement, and it
/// reddens here if this branch stops agreeing with it.
///
/// * `Some(ts)` — the block is deleted on the remote. Cascade-soft-
///   delete the block + every still-active descendant at `ts` (via
///   [`project_delete_block_to_sql`]). Idempotent: rows already deleted
///   (at any timestamp) are skipped by the active-CTE `deleted_at IS
///   NULL` filter.
/// * `None` — the block is alive on the remote. Three sub-cases, decided
///   by the block's SQL soft-delete state and its (depth-unbounded)
///   nearest tombstoned ancestor:
///   - **SQL-deleted, no tombstoned ancestor** — a genuine delete seed
///     the remote restored: clear the cohort by `deleted_at` value (via
///     [`project_restore_block_to_sql`]) and return it in
///     [`DeletedAtReprojection::restored`].
///   - **SQL-deleted, tombstoned ancestor** — a descendant of a live
///     soft-delete cohort, not a restore target; clearing it would
///     resurrect a soft-deleted subtree (the exact bug
///     [`project_block_full_to_sql`] guards against — the engine's
///     seed-only marking means a descendant reads back `None` here even
///     though it must stay deleted). No-op.
///   - **SQL-live, tombstoned ancestor (sweep)** — the concurrent
///     cross-peer "delete subtree" vs "move block INTO that subtree"
///     merge: the deleter peer's cascade ran before the move arrived, so
///     the moved-in block sits LIVE under a tombstoned parent (an
///     invisible orphan the other peer has already trashed). Sweep it
///     (and its live descendants) into the nearest tombstoned ancestor's
///     cohort — mirroring the cascade the mover peer computes when it
///     imports the delete — so both peers project identical SQL from the
///     identical converged CRDT state.
///
/// ## Ordering within `apply_remote`
///
/// Must run AFTER the core-column pass ([`project_block_full_to_sql`])
/// so every changed block's `parent_id` row exists — the descendant /
/// ancestor CTE walks rely on it. Order relative to the property / tag
/// passes does not matter (they touch disjoint columns). The sweep and
/// the cascade are order-independent WITHIN Pass C: whichever of the
/// tombstoned ancestor / moved-in block is reprojected first, the other
/// branch converges on the same cohort.
///
/// Returns what it wrote, as a [`DeletedAtReprojection`].
pub async fn reproject_block_deleted_at_from_engine(
    conn: &mut SqliteConnection,
    block_id: &agaric_core::ulid::BlockId,
    engine_deleted_at: Option<&str>,
) -> Result<DeletedAtReprojection, AppError> {
    if let Some(ts) = engine_deleted_at {
        // Cascade soft-delete the seed + active descendants at the
        // engine's timestamp. Re-uses the local delete projection so
        // the inbound-sync and local paths share one cascade shape.
        // The engine seed carries `deleted_at` as a
        // serialized String slot; parse to i64 epoch-ms for the
        // INTEGER `blocks.deleted_at` column.
        //
        // Defensive fallback: production writes epoch-ms decimal
        // strings, but an older doc could still hold an RFC-3339
        // `deleted_at` slot. A strict i64-only parse hard-errors on
        // such a slot, wedging inbound-sync reprojection on every
        // retry. Self-heal instead: on i64 failure, try RFC-3339 and
        // convert to epoch-ms. Only a value that is neither (genuine
        // garbage) propagates the error.
        let ts = match ts.parse::<i64>() {
            Ok(ms) => ms,
            Err(int_err) => match chrono::DateTime::parse_from_rfc3339(ts) {
                Ok(dt) => {
                    let ms = dt.timestamp_millis();
                    tracing::warn!(
                        block_id = %block_id.as_str(),
                        raw = %ts,
                        epoch_ms = ms,
                        "reproject_block_deleted_at_from_engine: legacy RFC-3339 \
                         deleted_at slot; healed to epoch-ms (#668)",
                    );
                    ms
                }
                Err(rfc_err) => {
                    return Err(AppError::validation(format!(
                        "engine deleted_at neither epoch-ms ({int_err}) nor \
                         RFC-3339 ({rfc_err}): {ts:?}"
                    )));
                }
            },
        };
        let cohort = project_delete_block_to_sql(conn, block_id.as_str(), ts).await?;
        return Ok(stamped_at(cohort, ts));
    }
    // The remote says this block is alive. Read SQL's current
    // soft-delete state: nothing to do if the row is absent.
    let block_id_str = block_id.as_str();
    let current: Option<Option<i64>> =
        sqlx::query_scalar!("SELECT deleted_at FROM blocks WHERE id = ?", block_id_str)
            .fetch_optional(&mut *conn)
            .await?;
    let Some(sql_deleted_at) = current else {
        return Ok(DeletedAtReprojection::default());
    };

    // Nearest tombstoned STRICT ancestor (depth-unbounded): drives
    // both the resurrection guard (restore direction) and the
    // live-under-tombstone sweep (delete direction). The engine marks only
    // the delete seed, so a `None` engine slot under a tombstoned ancestor
    // means "descendant of a live cohort", never "restore me".
    let tombstoned_ancestor =
        agaric_store::block_descendants::nearest_tombstoned_ancestor(&mut *conn, block_id_str)
            .await?;

    match (sql_deleted_at, tombstoned_ancestor) {
        // Genuine seed restore: clear the cohort (seed + descendants
        // soft-deleted at the same timestamp).
        (Some(deleted_at_ref), None) => {
            let (restored, _) = restore_cohort_to_sql(conn, block_id_str, deleted_at_ref).await?;
            Ok(DeletedAtReprojection {
                restored,
                ..Default::default()
            })
        }
        // Resurrection guard: a block under a still-deleted ancestor must
        // stay deleted.
        (Some(_), Some(_)) => Ok(DeletedAtReprojection::default()),
        // Sweep: LIVE in both engine and SQL but sitting under a
        // tombstoned ancestor — the concurrent delete-vs-move-in merge.
        // Inherit the nearest tombstoned ancestor's cohort (cascading over
        // the block's own live descendants), exactly what the mover peer's
        // inbound delete cascade computed. Loud: this is a cross-peer
        // reconciliation, not a user action.
        (None, Some((ancestor_id, ancestor_ts))) => {
            tracing::warn!(
                block_id = %block_id_str,
                ancestor_id = %ancestor_id,
                cohort_ts = ancestor_ts,
                "reproject_block_deleted_at_from_engine: live block under a \
                 tombstoned ancestor after import (concurrent delete-vs-move \
                 merge); sweeping it into the ancestor's trash cohort",
            );
            let cohort = project_delete_block_to_sql(conn, block_id_str, ancestor_ts).await?;
            Ok(stamped_at(cohort, ancestor_ts))
        }
        // Healthy live block on a live chain — nothing to do.
        (None, None) => Ok(DeletedAtReprojection::default()),
    }
}

fn stamped_at(cohort: Vec<String>, deleted_at: i64) -> DeletedAtReprojection {
    DeletedAtReprojection {
        stamped: cohort.into_iter().map(|id| (id, deleted_at)).collect(),
        ..Default::default()
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loro::engine::PropertyValue;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::SetPropertyPayload;
    use sqlx::SqlitePool;

    /// Test helper: a `Str`-valued engine property.
    fn pv(s: &str) -> PropertyValue {
        PropertyValue::Str(s.to_string())
    }
    use tempfile::TempDir;

    /// The five typed `block_properties` value columns, in canonical
    /// `value_text, value_num, value_date, value_ref, value_bool` order —
    /// used as the `query_as` row type in the projection tests.
    type PropValueColumns = (
        Option<String>,
        Option<f64>,
        Option<String>,
        Option<String>,
        Option<i64>,
    );

    const BLOCK_A: &str = "01HZ00000000000000000000A1";
    const BLOCK_B: &str = "01HZ00000000000000000000B2";
    const TAG_C: &str = "01HZ00000000000000000000C3";

    async fn fresh_pool() -> (SqlitePool, TempDir) {
        agaric_store::test_support::test_pool().await
    }

    fn snapshot(
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        position: i64,
    ) -> BlockSnapshot {
        BlockSnapshot {
            block_id: block_id.to_string(),
            block_type: block_type.to_string(),
            content: content.to_string(),
            parent_id: parent_id.map(std::string::ToString::to_string),
            position,
        }
    }

    #[tokio::test]
    async fn project_create_block_writes_blocks_row() {
        let (pool, _dir) = fresh_pool().await;
        let snap = snapshot(BLOCK_A, "content", "hello world", None, 5);

        let mut conn = pool.acquire().await.expect("acquire");
        project_create_block_to_sql(&mut conn, &snap)
            .await
            .expect("project");
        drop(conn);

        let row: (String, String, String, Option<String>, i64) = sqlx::query_as(
            "SELECT id, block_type, content, parent_id, position FROM blocks WHERE id = ?",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch row");
        assert_eq!(row.0, BLOCK_A);
        assert_eq!(row.1, "content");
        assert_eq!(row.2, "hello world");
        assert_eq!(row.3, None);
        assert_eq!(row.4, 5);
    }

    #[tokio::test]
    async fn project_create_page_block_stamps_page_id_self() {
        // A page block projected through the materializer path must
        // carry `page_id = id`. An INSERT that leaves `page_id` NULL passes
        // (the CHECK accepts NULL — `NULL = id` is unknown, not false), and the
        // deferred `SetBlockPageId` task is skipped for pages, so the page
        // would stay NULL-owned and invisible to `page_id`-scoped reads.
        let (pool, _dir) = fresh_pool().await;
        let snap = snapshot(BLOCK_A, "page", "My Page", None, 1);

        let mut conn = pool.acquire().await.expect("acquire");
        project_create_block_to_sql(&mut conn, &snap)
            .await
            .expect("page projection must stamp page_id = id");
        drop(conn);

        let page_id: Option<String> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(
            page_id.as_deref(),
            Some(BLOCK_A),
            "a page block must materialize with page_id = id"
        );
    }

    #[tokio::test]
    async fn project_create_non_page_block_keeps_null_page_id() {
        // The deferred `SetBlockPageId` task fills a non-page block's
        // `page_id`; the projection itself must leave it NULL.
        let (pool, _dir) = fresh_pool().await;
        let snap = snapshot(BLOCK_A, "content", "hello", None, 0);

        let mut conn = pool.acquire().await.expect("acquire");
        project_create_block_to_sql(&mut conn, &snap)
            .await
            .expect("project");
        drop(conn);

        let page_id: Option<String> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(page_id, None, "non-page projection leaves page_id NULL");
    }

    #[tokio::test]
    async fn project_create_block_idempotent_via_insert_or_ignore() {
        // A second call with the same block_id must not error and must
        // not overwrite — mirrors `apply_create_block_tx`'s
        // `INSERT OR IGNORE` semantics.
        let (pool, _dir) = fresh_pool().await;
        let snap_first = snapshot(BLOCK_A, "content", "first", None, 0);
        let snap_second = snapshot(BLOCK_A, "content", "second-should-be-ignored", None, 99);

        let mut conn = pool.acquire().await.expect("acquire");
        project_create_block_to_sql(&mut conn, &snap_first)
            .await
            .expect("first");
        project_create_block_to_sql(&mut conn, &snap_second)
            .await
            .expect("second");
        drop(conn);

        let row: (String, i64) =
            sqlx::query_as("SELECT content, position FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch row");
        assert_eq!(row.0, "first", "INSERT OR IGNORE keeps the first row");
        assert_eq!(row.1, 0);
    }

    #[tokio::test]
    async fn project_edit_block_updates_content() {
        let (pool, _dir) = fresh_pool().await;
        // Seed.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'original', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let snap = snapshot(BLOCK_A, "content", "edited content", None, 0);
        let mut conn = pool.acquire().await.expect("acquire");
        project_edit_block_to_sql(&mut conn, &snap)
            .await
            .expect("project");
        drop(conn);

        let row: (String,) = sqlx::query_as("SELECT content FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(row.0, "edited content");
    }

    /// An EditBlock projection against a SOFT-DELETED block must
    /// UPDATE `blocks.content` (the engine applies the diff-splice whenever
    /// the block exists in its tree, so the engine snapshot is authoritative
    /// for content) and must NOT resurrect the block (the UPDATE never touches
    /// `deleted_at`). An `AND deleted_at IS NULL` filter would make
    /// the UPDATE a silent no-op, leave SQL content permanently divergent
    /// from the CRDT. The non-deleted control is `project_edit_block_updates_content`.
    #[tokio::test]
    async fn project_edit_block_updates_soft_deleted_content_without_resurrecting() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks \
                (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'original', NULL, 0, 1767225600000)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let snap = snapshot(BLOCK_A, "content", "edited-while-tombstoned", None, 0);
        let mut conn = pool.acquire().await.expect("acquire");
        project_edit_block_to_sql(&mut conn, &snap)
            .await
            .expect("project");
        drop(conn);

        // Content tracks the engine snapshot...
        let row: (String, Option<i64>) =
            sqlx::query_as("SELECT content, deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch row");
        assert_eq!(
            row.0, "edited-while-tombstoned",
            "content must align with the engine even on a tombstoned row (#2909)"
        );
        // ...but the block stays soft-deleted (the UPDATE never touches deleted_at).
        assert_eq!(
            row.1,
            Some(1767225600000),
            "editing a soft-deleted block must NOT resurrect it"
        );
    }

    #[tokio::test]
    async fn project_set_property_writes_typed_value_and_hot_path_column() {
        let (pool, _dir) = fresh_pool().await;
        // Seed the block so the UPDATE (hot-path) has something to hit.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        // Hot-path key (`todo_state`).
        let hot_path_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "todo_state".into(),
            value_text: Some("DOING".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        project_set_property_to_sql(&mut conn, &hot_path_payload)
            .await
            .expect("project hot-path");
        drop(conn);

        let row: (Option<String>,) = sqlx::query_as("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch hot-path");
        assert_eq!(
            row.0,
            Some("DOING".into()),
            "todo_state column must be updated for reserved key"
        );

        // Verify the hot-path key did NOT also write a block_properties row.
        let props_count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'todo_state'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch props count");
        assert_eq!(
            props_count.0, 0,
            "reserved key must NOT write to block_properties"
        );

        // Non-reserved key — written to block_properties
        // with the typed value field.
        let non_reserved_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "effort".into(),
            value_text: None,
            value_num: Some(2.5),
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        project_set_property_to_sql(&mut conn, &non_reserved_payload)
            .await
            .expect("project non-reserved");
        drop(conn);

        let prop_row: (Option<String>, Option<f64>, Option<String>) = sqlx::query_as(
            "SELECT value_text, value_num, value_date FROM block_properties \
             WHERE block_id = ? AND key = ?",
        )
        .bind(BLOCK_A)
        .bind("effort")
        .fetch_one(&pool)
        .await
        .expect("fetch effort row");
        assert_eq!(prop_row.0, None);
        assert_eq!(prop_row.1, Some(2.5));
        assert_eq!(prop_row.2, None);
    }

    /// A date-typed reserved key (`due_date`) must route through the
    /// `reserved_key_blocks_column` helper to its dedicated `blocks` column,
    /// picking the `value_date` payload field (not `value_text`). The sibling
    /// `..._writes_typed_value_and_hot_path_column` test only exercises a
    /// `value_text`-typed reserved key (`todo_state`), so this guards the
    /// value-field selection branch the helper-based routing introduced.
    #[tokio::test]
    async fn project_set_property_date_reserved_key_writes_date_column_via_helper() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let due_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "due_date".into(),
            value_text: None,
            value_num: None,
            value_date: Some("2026-06-21".into()),
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        project_set_property_to_sql(&mut conn, &due_payload)
            .await
            .expect("project due_date");
        drop(conn);

        let row: (Option<String>,) = sqlx::query_as("SELECT due_date FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch due_date");
        assert_eq!(
            row.0,
            Some("2026-06-21".into()),
            "due_date column must be written from value_date via the helper-mapped column"
        );

        // The date key must NOT leak into block_properties.
        let props_count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'due_date'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch props count");
        assert_eq!(
            props_count.0, 0,
            "reserved date key must NOT write to block_properties"
        );
    }

    /// A non-reserved `SetProperty` whose five typed value fields are
    /// all `None` (a cleared property) must NOT INSERT an all-NULL
    /// `block_properties` row — that violates the `exactly_one_value` CHECK
    /// (migration 0062) and aborts the apply/replay transaction. The correct
    /// representation of a cleared property is row-absent: any prior row is
    /// DELETEd and no row is inserted. Mirrors the
    /// `reproject_block_properties_from_engine` sibling guard.
    #[tokio::test]
    async fn project_set_property_all_none_non_reserved_is_row_absent_no_check_abort() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        // Seed a prior typed value for the key so we can assert the cleared
        // op removes it (not merely skips the insert when nothing existed).
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_num) VALUES (?, 'effort', 2.5)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        // All five value fields None → cleared property.
        let cleared_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "effort".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        // Unguarded, this aborts with the `exactly_one_value` CHECK; the
        // guard must make it a clean no-op (row-absent).
        project_set_property_to_sql(&mut conn, &cleared_payload)
            .await
            .expect("all-None non-reserved SetProperty must not violate the CHECK");
        drop(conn);

        let count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'effort'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch count");
        assert_eq!(
            count.0, 0,
            "cleared property must be row-absent, not an all-NULL row"
        );
    }

    /// `related` declared a ref where `BLOCK_A` is its own space: only a key
    /// declared a ref holds its value in `value_ref`.
    async fn declare_related_a_ref(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, 'related', 'ref', '2026-01-01T00:00:00.000Z')",
        )
        .bind(BLOCK_A)
        .execute(pool)
        .await
        .unwrap();
    }

    /// A non-reserved `SetProperty` whose `value_ref` points at a
    /// block with no `blocks` row (a since-purged target, or an op replayed
    /// via undo against a now-gone block) must NOT raise FK 787 (`value_ref`
    /// REFERENCES `blocks(id)`, migration 0062, under `foreign_keys = ON`) and
    /// abort the command/undo transaction. The FK guard skips the INSERT for a
    /// dangling ref (row-absent), exactly like the sync-path twin
    /// `reproject_block_properties_from_engine`.
    #[tokio::test]
    async fn project_set_property_dangling_value_ref_is_row_absent_no_fk_787() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        declare_related_a_ref(&pool).await;
        // An earlier value the dangling write replaces: the engine holds the
        // new ref, so the row must not keep showing the old text.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'related', 'old')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        // BLOCK_B is never inserted → the ref dangles.
        let dangling_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "related".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: Some(BlockId::from_trusted(BLOCK_B)),
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        // Unguarded, this aborts with FOREIGN KEY constraint failed (787);
        // the guard must make it a clean no-op (row-absent).
        project_set_property_to_sql(&mut conn, &dangling_payload)
            .await
            .expect("dangling value_ref must not raise FK 787");
        drop(conn);

        let count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'related'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch count");
        assert_eq!(
            count.0, 0,
            "a dangling value_ref is row-absent: not inserted, and the value it replaces gone"
        );
    }

    /// Happy path: when the `value_ref` target block DOES exist, the FK
    /// guard's `EXISTS` clause is satisfied and the row is stored with the ref.
    #[tokio::test]
    async fn project_set_property_existing_value_ref_is_stored() {
        let (pool, _dir) = fresh_pool().await;
        // Owning block and the ref target both exist.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'target', NULL, 1)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        declare_related_a_ref(&pool).await;

        let ref_payload = SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK_A),
            key: "related".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: Some(BlockId::from_trusted(BLOCK_B)),
            value_bool: None,
            prior: None,
            value_list: None,
        };
        let mut conn = pool.acquire().await.expect("acquire");
        project_set_property_to_sql(&mut conn, &ref_payload)
            .await
            .expect("project value_ref");
        drop(conn);

        let row: (Option<String>,) =
            sqlx::query_as("SELECT value_ref FROM block_properties WHERE block_id = ? AND key = ?")
                .bind(BLOCK_A)
                .bind("related")
                .fetch_one(&pool)
                .await
                .expect("fetch value_ref row");
        assert_eq!(
            row.0,
            Some(BLOCK_B.into()),
            "an existing value_ref target must be stored"
        );
    }

    #[tokio::test]
    async fn project_purge_block_cascades_to_properties_and_tags() {
        let (pool, _dir) = fresh_pool().await;
        // Seed the block, a property, a tag.  The purge must clean
        // all three.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'doomed', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        // Tag-block (referenced by block_tags FK).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'tag-X', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'effort', '3')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(BLOCK_A)
            .bind(BLOCK_B)
            .execute(&pool)
            .await
            .unwrap();

        // Sanity preconditions.
        let pre: (i64, i64, i64) = sqlx::query_as(
            "SELECT \
                (SELECT COUNT(*) FROM blocks WHERE id = ?), \
                (SELECT COUNT(*) FROM block_properties WHERE block_id = ?), \
                (SELECT COUNT(*) FROM block_tags WHERE block_id = ?)",
        )
        .bind(BLOCK_A)
        .bind(BLOCK_A)
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch pre");
        assert_eq!(pre, (1, 1, 1), "seed must produce one row in each table");

        let mut conn = pool.acquire().await.expect("acquire");
        project_purge_block_to_sql(&mut conn, BLOCK_A)
            .await
            .expect("project purge");
        drop(conn);

        let post: (i64, i64, i64) = sqlx::query_as(
            "SELECT \
                (SELECT COUNT(*) FROM blocks WHERE id = ?), \
                (SELECT COUNT(*) FROM block_properties WHERE block_id = ?), \
                (SELECT COUNT(*) FROM block_tags WHERE block_id = ?)",
        )
        .bind(BLOCK_A)
        .bind(BLOCK_A)
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch post");
        assert_eq!(post, (0, 0, 0), "purge must cascade to all three tables");
    }

    /// The siblings a purge leaves, and their ranks, after each purge path.
    async fn ranks_after_purge(inbound: bool) -> Vec<(String, i64)> {
        const PARENT: &str = "01HZ0000000000000000000PAR";
        let kids = [
            "01HZ000000000000000000K001",
            "01HZ000000000000000000K002",
            "01HZ000000000000000000K003",
            "01HZ000000000000000000K004",
        ];
        let (pool, _dir) = fresh_pool().await;
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'page', 'P')")
            .bind(PARENT)
            .execute(&pool)
            .await
            .expect("seed parent");
        for (rank, kid) in (1_i64..).zip(kids) {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'content', 'x', ?, ?)",
            )
            .bind(kid)
            .bind(PARENT)
            .bind(rank)
            .execute(&pool)
            .await
            .expect("seed kid");
        }
        let mut conn = pool.acquire().await.expect("acquire");
        if inbound {
            project_purge_blocks_to_sql(&mut conn, &[kids[1]])
                .await
                .expect("inbound purge");
        } else {
            crate::apply::loro_apply::purge_block_sql_cascade(
                &mut conn,
                &agaric_store::op::PurgeBlockPayload {
                    block_id: agaric_core::ulid::BlockId::from_trusted(kids[1]),
                    space_id: None,
                    descendants: Vec::new(),
                    page_id: None,
                },
            )
            .await
            .expect("local purge");
        }
        sqlx::query_as("SELECT id, position FROM blocks WHERE parent_id = ? ORDER BY position")
            .bind(PARENT)
            .fetch_all(&mut *conn)
            .await
            .expect("ranks")
    }

    /// Both purge paths rank the siblings they leave densely again, so an
    /// import ranking the group from a later index finds no gap to collide with.
    #[tokio::test]
    async fn a_purge_ranks_the_siblings_it_leaves_densely() {
        let dense = vec![
            ("01HZ000000000000000000K001".to_owned(), 1),
            ("01HZ000000000000000000K003".to_owned(), 2),
            ("01HZ000000000000000000K004".to_owned(), 3),
        ];
        assert_eq!(ranks_after_purge(false).await, dense, "local purge");
        assert_eq!(ranks_after_purge(true).await, dense, "inbound purge");
    }

    /// `project_purge_blocks_to_sql` deletes an EXPLICIT seed +
    /// descendant id set from EVERY derived table (the canonical purge table
    /// set), while leaving an unrelated block untouched.
    #[tokio::test]
    async fn project_purge_blocks_deletes_explicit_set_from_all_tables() {
        let (pool, _dir) = fresh_pool().await;
        let seed = BLOCK_A;
        let descendant = BLOCK_B;
        let survivor = TAG_C;
        let tag = "01HZ2128PROJUNITTAGBLOCKXX1";

        // blocks: seed, its descendant, a survivor, and a tag-block.
        for id in [seed, descendant, survivor, tag] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'content', 'x', NULL, 0)",
            )
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        }
        // Derived rows for the purged set (seed + descendant) across the
        // canonical table list, plus survivor rows that must be untouched.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'k', 'v')",
        )
        .bind(descendant)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(seed)
            .bind(tag)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, 'find me')")
            .bind(descendant)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES ('01HZ2128PROJUNITATTACHROW1', ?, 'text/plain', 'a.txt', 3, 'attachments/p_a.txt', 0)",
        )
        .bind(seed)
        .execute(&pool)
        .await
        .unwrap();
        // Survivor keeps a property — must remain after the purge.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'sk', 'sv')",
        )
        .bind(survivor)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_purge_blocks_to_sql(&mut conn, &[seed, descendant])
            .await
            .expect("project purge set");
        drop(conn);

        // Purged ids gone from every queried table.
        for id in [seed, descendant] {
            let counts: (i64, i64, i64, i64, i64) = sqlx::query_as(
                "SELECT \
                    (SELECT COUNT(*) FROM blocks WHERE id = ?1), \
                    (SELECT COUNT(*) FROM block_properties WHERE block_id = ?1), \
                    (SELECT COUNT(*) FROM block_tags WHERE block_id = ?1 OR tag_id = ?1), \
                    (SELECT COUNT(*) FROM fts_blocks WHERE block_id = ?1), \
                    (SELECT COUNT(*) FROM attachments WHERE block_id = ?1)",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("count purged");
            assert_eq!(
                counts,
                (0, 0, 0, 0, 0),
                "purged id {id} must be gone everywhere"
            );
        }
        // Survivor + tag-block untouched.
        let survivors: (i64, i64, i64) = sqlx::query_as(
            "SELECT \
                (SELECT COUNT(*) FROM blocks WHERE id = ?), \
                (SELECT COUNT(*) FROM block_properties WHERE block_id = ?), \
                (SELECT COUNT(*) FROM blocks WHERE id = ?)",
        )
        .bind(survivor)
        .bind(survivor)
        .bind(tag)
        .fetch_one(&pool)
        .await
        .expect("count survivors");
        assert_eq!(
            survivors,
            (1, 1, 1),
            "survivor block/prop and tag-block must remain"
        );
    }

    /// Empty id set is a no-op (early return), and a re-run over an
    /// already-purged set deletes nothing (idempotent).
    #[tokio::test]
    async fn project_purge_blocks_empty_is_noop_and_idempotent() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'x', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        // Empty set: no-op, survivor stays.
        project_purge_blocks_to_sql(&mut conn, &[])
            .await
            .expect("empty no-op");
        // First purge removes it; second is idempotent.
        project_purge_blocks_to_sql(&mut conn, &[BLOCK_A])
            .await
            .expect("first purge");
        project_purge_blocks_to_sql(&mut conn, &[BLOCK_A])
            .await
            .expect("second purge idempotent");
        drop(conn);

        let cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(cnt, 0, "block must be purged and stay purged");
    }

    #[tokio::test]
    async fn project_delete_block_writes_deleted_at() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'soon-deleted', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let deleted_at: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, BLOCK_A, deleted_at)
            .await
            .expect("project delete");
        drop(conn);

        let row: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(row.0, Some(deleted_at));
    }

    #[tokio::test]
    async fn project_delete_block_idempotent() {
        // A second call with a later timestamp must NOT clobber the
        // first soft-delete's timestamp — the `WHERE deleted_at IS
        // NULL` filter enforces this. The cohort identity in
        // RestoreBlock relies on the same timestamp persisting across
        // re-applies of the delete op.
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'doomed', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let first_ts: i64 = 1_778_414_400_000;
        let second_ts: i64 = 1_778_511_600_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, BLOCK_A, first_ts)
            .await
            .expect("first delete");
        project_delete_block_to_sql(&mut conn, BLOCK_A, second_ts)
            .await
            .expect("second delete (should no-op)");
        drop(conn);

        let row: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(
            row.0,
            Some(first_ts),
            "WHERE deleted_at IS NULL filter must keep the first timestamp"
        );
    }

    /// Build a linear `blocks` chain of `len` rows (depths 0..len-1) under
    /// the given root id and return the root id. Each node is its own
    /// `content` block with the previous node as `parent_id`.
    async fn seed_chain(pool: &SqlitePool, root: &str, len: usize) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(root)
        .execute(pool)
        .await
        .unwrap();
        for i in 1..len {
            let id = format!("{root}_{i}");
            let parent = if i == 1 {
                root.to_string()
            } else {
                format!("{root}_{}", i - 1)
            };
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'content', '', ?, 0)",
            )
            .bind(&id)
            .bind(&parent)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    /// A >100-deep chain run through the op-replay / sql_only
    /// projection delete path saturates the depth-100 cascade cap. The
    /// projection now probes `cascade_depth_saturated` and emits a
    /// `tracing::warn!` breadcrumb; assert the saturation predicate it
    /// keys on reports `true` after the projection runs (warns themselves
    /// are not directly assertable, but the helper is the warn's gate).
    #[tokio::test]
    async fn project_delete_block_saturation_detected_on_deep_tree() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000DEL_R1";
        // 130 levels (depths 0..129) — well past the depth-100 cap.
        seed_chain(&pool, root, 130).await;

        let deleted_at: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, root, deleted_at)
            .await
            .expect("project delete");
        // The standard depth-only CTE is invariant to the soft-delete
        // having run, so it still detects the saturation post-UPDATE.
        let saturated = agaric_store::block_descendants::cascade_depth_saturated(&mut *conn, root)
            .await
            .expect("saturation probe");
        drop(conn);
        assert!(
            saturated,
            "#1582: a 130-deep chain MUST trip saturation on the projection \
             delete path so the deep-tree truncation warn fires"
        );
    }

    /// A shallow tree must NOT trip the projection delete-path
    /// saturation probe, so the warn does not fire on legitimate trees.
    #[tokio::test]
    async fn project_delete_block_no_saturation_on_shallow_tree() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000DEL_R2";
        seed_chain(&pool, root, 10).await;

        let deleted_at: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, root, deleted_at)
            .await
            .expect("project delete");
        let saturated = agaric_store::block_descendants::cascade_depth_saturated(&mut *conn, root)
            .await
            .expect("saturation probe");
        drop(conn);
        assert!(
            !saturated,
            "#1582: a 10-deep chain MUST NOT trip saturation — no warn on \
             legitimate trees"
        );
    }

    /// A >100-deep cohort run through the op-replay / sql_only
    /// projection RESTORE path saturates the depth-100 cascade cap. As with
    /// the delete path, assert `cascade_depth_saturated` (the warn's gate)
    /// reports `true`.
    #[tokio::test]
    async fn project_restore_block_saturation_detected_on_deep_tree() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000RES_R1";
        seed_chain(&pool, root, 130).await;

        // First soft-delete the whole chain at one cohort timestamp so the
        // restore projection has a contiguous cohort to walk.
        let cohort_ts: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, root, cohort_ts)
            .await
            .expect("project delete (seed cohort)");
        project_restore_block_to_sql(&mut conn, root, cohort_ts)
            .await
            .expect("project restore");
        let saturated = agaric_store::block_descendants::cascade_depth_saturated(&mut *conn, root)
            .await
            .expect("saturation probe");
        drop(conn);
        assert!(
            saturated,
            "#1582: a 130-deep cohort MUST trip saturation on the projection \
             restore path so the deep-tree truncation warn fires"
        );
    }

    /// A shallow cohort must NOT trip the projection restore-path
    /// saturation probe.
    #[tokio::test]
    async fn project_restore_block_no_saturation_on_shallow_tree() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000RES_R2";
        seed_chain(&pool, root, 10).await;

        let cohort_ts: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_block_to_sql(&mut conn, root, cohort_ts)
            .await
            .expect("project delete (seed cohort)");
        project_restore_block_to_sql(&mut conn, root, cohort_ts)
            .await
            .expect("project restore");
        let saturated = agaric_store::block_descendants::cascade_depth_saturated(&mut *conn, root)
            .await
            .expect("saturation probe");
        drop(conn);
        assert!(
            !saturated,
            "#1582: a 10-deep cohort MUST NOT trip saturation"
        );
    }

    /// A merged (sync-composed) tree can legally exceed the depth-100
    /// CTE cap, and the delete cascade must still stamp EVERY active
    /// descendant — the capped walk is looped in batches, never truncated.
    /// A 130-deep chain soft-deleted at the root must end with all 130 rows
    /// in the cohort (a depth-capped walk stamps only the top 101).
    #[tokio::test]
    async fn delete_cascade_projects_full_cohort_below_depth_cap() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000DEL_R3";
        seed_chain(&pool, root, 130).await;

        let deleted_at: i64 = 1_778_414_400_000;
        let mut conn = pool.acquire().await.expect("acquire");
        let cohort = project_delete_block_to_sql(&mut conn, root, deleted_at)
            .await
            .expect("project delete");
        drop(conn);

        let stamped: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at = ?")
            .bind(deleted_at)
            .fetch_one(&pool)
            .await
            .expect("count stamped");
        assert_eq!(
            stamped, 130,
            "delete cascade must reach below the depth-100 CTE cap (batched \
             walk) — every block of the 130-deep chain belongs to the cohort"
        );
        assert_eq!(
            cohort.len(),
            130,
            "the projection must return the full walked cohort for the \
             caller's engine fan-out"
        );
    }

    /// Restore arm: a 130-deep same-cohort chain restored at the root
    /// must clear `deleted_at` on EVERY row (a depth-capped walk leaves rows below the
    /// depth-100 CTE cap tombstoned).
    #[tokio::test]
    async fn restore_cascade_projects_full_cohort_below_depth_cap() {
        let (pool, _dir) = fresh_pool().await;
        let root = "01HZ0000000000000000RES_R3";
        seed_chain(&pool, root, 130).await;

        // Stamp the whole chain into one cohort directly (the pool holds
        // only the chain rows) — the restore walk is the unit under test.
        let cohort_ts: i64 = 1_778_414_400_000;
        sqlx::query("UPDATE blocks SET deleted_at = ?")
            .bind(cohort_ts)
            .execute(&pool)
            .await
            .expect("stamp cohort");

        let mut conn = pool.acquire().await.expect("acquire");
        project_restore_block_to_sql(&mut conn, root, cohort_ts)
            .await
            .expect("project restore");
        drop(conn);

        let still_deleted: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NOT NULL")
                .fetch_one(&pool)
                .await
                .expect("count still deleted");
        assert_eq!(
            still_deleted, 0,
            "restore cascade must reach below the depth-100 CTE cap (batched \
             walk) — the whole 130-deep cohort must come back live"
        );
    }

    /// A LIVE block sitting under a tombstoned ancestor (the concurrent
    /// cross-peer "delete subtree" vs "move block INTO that subtree" merge)
    /// must be swept into the nearest tombstoned ancestor's cohort by the
    /// deleted_at reproject — mirroring the cascade the other peer already
    /// ran. Pre-fix the engine-alive/SQL-alive branch returned early and the
    /// block stayed a live invisible orphan.
    #[tokio::test]
    async fn reproject_sweeps_live_block_under_tombstoned_ancestor_into_cohort() {
        let (pool, _dir) = fresh_pool().await;
        let cohort_ts: i64 = 1_779_703_200_000;

        // P is tombstoned at T; X (and X's child Y) are LIVE under it —
        // exactly the state a concurrent remote move-into-deleted-subtree
        // leaves on the deleting peer after Pass A projected the move.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'p', NULL, 0, ?)",
        )
        .bind(BLOCK_A)
        .bind(cohort_ts)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'x', ?, 0)",
        )
        .bind(BLOCK_B)
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'y', ?, 0)",
        )
        .bind(TAG_C)
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();

        // The engine says X is alive (no delete op for X exists anywhere).
        let mut conn = pool.acquire().await.expect("acquire");
        let bid = BlockId::from_trusted(BLOCK_B);
        let swept = reproject_block_deleted_at_from_engine(&mut conn, &bid, None)
            .await
            .expect("reproject")
            .stamped;
        drop(conn);

        assert!(
            swept
                .iter()
                .any(|(id, ts)| id == BLOCK_B && *ts == cohort_ts)
                && swept.iter().any(|(id, ts)| id == TAG_C && *ts == cohort_ts),
            "the sweep must report the stamped ids + cohort ts so the caller \
             can fan the tombstones out to the engine; got {swept:?}"
        );
        for id in [BLOCK_B, TAG_C] {
            let deleted_at: Option<i64> =
                sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .expect("fetch deleted_at");
            assert_eq!(
                deleted_at,
                Some(cohort_ts),
                "block {id} must inherit the nearest tombstoned ancestor's \
                 cohort timestamp (live-under-tombstone sweep)"
            );
        }
    }

    /// Guard: a live block whose whole ancestor chain is live must NOT be
    /// touched by the sweep (the engine-alive/SQL-alive fast path stays a
    /// no-op for healthy trees).
    #[tokio::test]
    async fn reproject_leaves_live_block_with_live_ancestors_untouched() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'p', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'x', ?, 0)",
        )
        .bind(BLOCK_B)
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        let bid = BlockId::from_trusted(BLOCK_B);
        let swept = reproject_block_deleted_at_from_engine(&mut conn, &bid, None)
            .await
            .expect("reproject")
            .stamped;
        drop(conn);

        assert!(swept.is_empty(), "healthy live block must not be swept");
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_B)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(deleted_at, None, "live block must stay live");
    }

    #[tokio::test]
    async fn project_move_block_updates_parent_and_position() {
        let (pool, _dir) = fresh_pool().await;
        // Seed a parent and a child.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'page', 'old-parent', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'child', ?, 3)",
        )
        .bind(BLOCK_A)
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();

        // Move BLOCK_A to (parent=None, position=42).
        let snap = snapshot(BLOCK_A, "content", "child", None, 42);
        let mut conn = pool.acquire().await.expect("acquire");
        project_move_block_to_sql(&mut conn, &snap)
            .await
            .expect("project move");
        drop(conn);

        let row: (Option<String>, i64) =
            sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch row");
        assert_eq!(row.0, None, "parent_id must be cleared");
        assert_eq!(row.1, 42);

        // Move BLOCK_A back under BLOCK_B at position 7.
        let snap2 = snapshot(BLOCK_A, "content", "child", Some(BLOCK_B), 7);
        let mut conn = pool.acquire().await.expect("acquire");
        project_move_block_to_sql(&mut conn, &snap2)
            .await
            .expect("project move 2");
        drop(conn);

        let row: (Option<String>, i64) =
            sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch row 2");
        assert_eq!(row.0.as_deref(), Some(BLOCK_B));
        assert_eq!(row.1, 7);
    }

    // ---------------------------------------------------------------------
    // Day-13 — Restore / DeleteProperty / AddTag / RemoveTag projections.
    // ---------------------------------------------------------------------

    #[tokio::test]
    async fn project_restore_block_clears_deleted_at_for_cohort() {
        // Seed a parent + 2 children all soft-deleted at the same
        // timestamp (the "cohort" the restore is meant to undo).
        // Verify the projection clears `deleted_at` for all three.
        let (pool, _dir) = fresh_pool().await;
        const CHILD_1: &str = "01HZ00000000000000000000C1";
        const CHILD_2: &str = "01HZ00000000000000000000C2";
        let cohort_ts: i64 = 1_778_414_400_000;

        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'parent', NULL, 0, ?)",
        )
        .bind(BLOCK_A)
        .bind(cohort_ts)
        .execute(&pool)
        .await
        .unwrap();
        for child in [CHILD_1, CHILD_2] {
            sqlx::query(
                "INSERT INTO blocks \
                     (id, block_type, content, parent_id, position, deleted_at) \
                 VALUES (?, 'content', 'child', ?, 0, ?)",
            )
            .bind(child)
            .bind(BLOCK_A)
            .bind(cohort_ts)
            .execute(&pool)
            .await
            .unwrap();
        }

        let mut conn = pool.acquire().await.expect("acquire");
        project_restore_block_to_sql(&mut conn, BLOCK_A, cohort_ts)
            .await
            .expect("project restore");
        drop(conn);

        for id in [BLOCK_A, CHILD_1, CHILD_2] {
            let row: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .expect("fetch row");
            assert_eq!(row.0, None, "{id} must be restored");
        }
    }

    #[tokio::test]
    async fn project_restore_block_does_not_restore_other_cohorts() {
        // A child soft-deleted at a DIFFERENT timestamp must NOT be
        // restored — mirrors the cohort-identity invariant.
        let (pool, _dir) = fresh_pool().await;
        const CHILD_OTHER: &str = "01HZ00000000000000000000CX";
        let cohort_ts: i64 = 1_778_414_400_000;
        let other_ts: i64 = 1_735_689_600_000;

        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'parent', NULL, 0, ?)",
        )
        .bind(BLOCK_A)
        .bind(cohort_ts)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'old-deletion-child', ?, 0, ?)",
        )
        .bind(CHILD_OTHER)
        .bind(BLOCK_A)
        .bind(other_ts)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_restore_block_to_sql(&mut conn, BLOCK_A, cohort_ts)
            .await
            .expect("project restore");
        drop(conn);

        let parent_row: (Option<i64>,) =
            sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch parent");
        assert_eq!(parent_row.0, None);

        // CHILD_OTHER stays soft-deleted.
        let child_row: (Option<i64>,) =
            sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(CHILD_OTHER)
                .fetch_one(&pool)
                .await
                .expect("fetch other child");
        assert_eq!(
            child_row.0,
            Some(other_ts),
            "child from other cohort must NOT be restored"
        );
    }

    #[tokio::test]
    async fn project_restore_block_same_ms_sibling_cohort_not_restored() {
        // Two INDEPENDENT sibling subtrees soft-deleted at the
        // SAME millisecond (a `now_ms` collision). Restoring one seed
        // must restore ONLY that seed's subtree; the sibling cohort
        // sharing the identical `deleted_at` must stay deleted. Cohort
        // identity is the seed's connected subtree, NOT the timestamp.
        let (pool, _dir) = fresh_pool().await;
        const SEED_A: &str = "01HZ0000000000000000SEEDA0";
        const CHILD_A: &str = "01HZ000000000000000CHILDA0";
        const SEED_B: &str = "01HZ0000000000000000SEEDB0";
        const CHILD_B: &str = "01HZ000000000000000CHILDB0";
        // Both cohorts share this exact ms (forced collision).
        let same_ms: i64 = 1_778_414_400_000;

        for (id, parent) in [
            (SEED_A, None),
            (CHILD_A, Some(SEED_A)),
            (SEED_B, None),
            (CHILD_B, Some(SEED_B)),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
                 VALUES (?, 'content', '', ?, 0, ?)",
            )
            .bind(id)
            .bind(parent)
            .bind(same_ms)
            .execute(&pool)
            .await
            .unwrap();
        }

        let mut conn = pool.acquire().await.expect("acquire");
        project_restore_block_to_sql(&mut conn, SEED_A, same_ms)
            .await
            .expect("restore seed A");
        drop(conn);

        let get = |id: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            }
        };
        assert_eq!(get(SEED_A).await, None, "seed A restored");
        assert_eq!(get(CHILD_A).await, None, "child A restored with its seed");
        assert_eq!(
            get(SEED_B).await,
            Some(same_ms),
            "sibling cohort seed B stays deleted despite identical deleted_at"
        );
        assert_eq!(
            get(CHILD_B).await,
            Some(same_ms),
            "sibling cohort child B stays deleted despite identical deleted_at"
        );
    }

    #[tokio::test]
    async fn project_restore_block_skips_boundary_deleted_descendant() {
        // Structural cohort identity. A nested descendant N shares
        // the restored seed's `deleted_at` (collision) but sits BELOW a
        // boundary block P that belongs to a DIFFERENT cohort. The
        // cohort-contiguous walk must stop at P, so N is NOT resurrected
        // — restoring it would leave it live under a still-tombstoned
        // parent. The flat `deleted_at = ?` form over-restored N.
        let (pool, _dir) = fresh_pool().await;
        const SEED: &str = "01HZ0000000000000000SEED01";
        const BOUNDARY: &str = "01HZ0000000000000000BOUND0";
        const NESTED: &str = "01HZ0000000000000000NESTD0";
        let seed_ms: i64 = 1_778_414_400_000;
        let boundary_ms: i64 = 1_735_689_600_000; // separate cohort

        for (id, parent, d) in [
            (SEED, None, seed_ms),
            (BOUNDARY, Some(SEED), boundary_ms),
            (NESTED, Some(BOUNDARY), seed_ms), // collides with seed ms
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
                 VALUES (?, 'content', '', ?, 0, ?)",
            )
            .bind(id)
            .bind(parent)
            .bind(d)
            .execute(&pool)
            .await
            .unwrap();
        }

        let mut conn = pool.acquire().await.expect("acquire");
        project_restore_block_to_sql(&mut conn, SEED, seed_ms)
            .await
            .expect("restore seed");
        drop(conn);

        let fetch = |id: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            }
        };
        assert_eq!(fetch(SEED).await, None, "seed restored");
        assert_eq!(
            fetch(BOUNDARY).await,
            Some(boundary_ms),
            "boundary block (other cohort) stays deleted"
        );
        assert_eq!(
            fetch(NESTED).await,
            Some(seed_ms),
            "nested block below a deleted boundary must NOT be resurrected \
             despite sharing the seed's deleted_at"
        );
    }

    #[tokio::test]
    async fn project_delete_property_removes_block_property_row() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'effort', '3')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_property_to_sql(&mut conn, BLOCK_A, "effort")
            .await
            .expect("project delete property");
        drop(conn);

        let count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'effort'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch count");
        assert_eq!(count.0, 0, "effort row must be deleted");
    }

    #[tokio::test]
    async fn project_delete_property_clears_hot_path_column() {
        // Reserved-key path: clears the `blocks.todo_state` column,
        // does NOT touch `block_properties`.
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, todo_state) \
             VALUES (?, 'content', '', NULL, 0, 'DOING')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_delete_property_to_sql(&mut conn, BLOCK_A, "todo_state")
            .await
            .expect("project delete reserved");
        drop(conn);

        let row: (Option<String>,) = sqlx::query_as("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(row.0, None, "todo_state column must be cleared");
    }

    #[tokio::test]
    async fn project_delete_property_idempotent_on_missing_row() {
        // Second-call (or first-call on an already-clean state) is a
        // silent no-op.
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        let mut conn = pool.acquire().await.expect("acquire");
        // Key has never been written — must succeed without error.
        project_delete_property_to_sql(&mut conn, BLOCK_A, "absent_key")
            .await
            .expect("must no-op cleanly");
    }

    #[tokio::test]
    async fn project_add_tag_inserts_block_tags_row() {
        let (pool, _dir) = fresh_pool().await;
        // Both blocks must exist for the FK.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'tag-X', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_add_tag_to_sql(&mut conn, BLOCK_A, BLOCK_B)
            .await
            .expect("project add tag");
        drop(conn);

        let count: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
                .bind(BLOCK_A)
                .bind(BLOCK_B)
                .fetch_one(&pool)
                .await
                .expect("fetch count");
        assert_eq!(count.0, 1);
    }

    #[tokio::test]
    async fn project_add_tag_idempotent_via_insert_or_ignore() {
        // Second call with same (block_id, tag_id) is a silent no-op.
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'tag-X', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_add_tag_to_sql(&mut conn, BLOCK_A, BLOCK_B)
            .await
            .expect("first add");
        project_add_tag_to_sql(&mut conn, BLOCK_A, BLOCK_B)
            .await
            .expect("second add must no-op");
        drop(conn);

        let count: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
                .bind(BLOCK_A)
                .bind(BLOCK_B)
                .fetch_one(&pool)
                .await
                .expect("fetch count");
        assert_eq!(count.0, 1, "INSERT OR IGNORE keeps a single row");
    }

    #[tokio::test]
    async fn project_remove_tag_deletes_block_tags_row() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'tag-X', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(BLOCK_A)
            .bind(BLOCK_B)
            .execute(&pool)
            .await
            .unwrap();

        let mut conn = pool.acquire().await.expect("acquire");
        project_remove_tag_to_sql(&mut conn, BLOCK_A, BLOCK_B)
            .await
            .expect("project remove tag");
        drop(conn);

        let count: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
                .bind(BLOCK_A)
                .bind(BLOCK_B)
                .fetch_one(&pool)
                .await
                .expect("fetch count");
        assert_eq!(count.0, 0);
    }

    // ---------------------------------------------------------------------
    // Inbound-sync full-block projection must UPSERT, not
    // REPLACE (REPLACE cascade-wipes the whole space's derived state).
    // ---------------------------------------------------------------------

    #[tokio::test]
    async fn project_block_full_upsert_preserves_derived_and_soft_delete_state() {
        let (pool, _dir) = fresh_pool().await;

        // Seed a block carrying soft-delete + a reserved hot-path column
        // (todo_state), a non-reserved property, and a tag.
        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at, todo_state) \
             VALUES (?, 'content', 'original', NULL, 0, 1767225600000, 'DOING')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        // Tag-block target for the block_tags FK.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'tag-X', NULL, 0)",
        )
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'effort', '3')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(BLOCK_A)
            .bind(BLOCK_B)
            .execute(&pool)
            .await
            .unwrap();

        // Project an engine snapshot that changes the content + position
        // (mirrors a remote edit arriving via apply_remote).
        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let bid = BlockId::from_trusted(BLOCK_A);
        let snap = snapshot(BLOCK_A, "content", "edited-by-remote", None, 7);
        let mut conn = pool.acquire().await.expect("acquire");
        project_block_full_to_sql(&mut conn, &space, &bid, Some(&snap))
            .await
            .expect("project full");
        drop(conn);

        // Core columns updated from the snapshot.
        let core: (String, i64) =
            sqlx::query_as("SELECT content, position FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch core");
        assert_eq!(core.0, "edited-by-remote", "content must update");
        assert_eq!(core.1, 7, "position must update");

        // Soft-delete + hot-path column preserved (REPLACE would NULL these).
        let preserved: (Option<i64>, Option<String>) =
            sqlx::query_as("SELECT deleted_at, todo_state FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch preserved cols");
        assert_eq!(
            preserved.0,
            Some(1_767_225_600_000),
            "deleted_at must survive the upsert (no resurrection)"
        );
        assert_eq!(
            preserved.1.as_deref(),
            Some("DOING"),
            "todo_state hot-path column must survive the upsert"
        );

        // Derived rows preserved (REPLACE would cascade-delete these).
        let derived: (i64, i64) = sqlx::query_as(
            "SELECT \
                (SELECT COUNT(*) FROM block_properties WHERE block_id = ?), \
                (SELECT COUNT(*) FROM block_tags WHERE block_id = ?)",
        )
        .bind(BLOCK_A)
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch derived counts");
        assert_eq!(derived.0, 1, "block_properties row must survive the upsert");
        assert_eq!(derived.1, 1, "block_tags row must survive the upsert");
    }

    #[tokio::test]
    async fn project_block_full_reproject_does_not_resurrect_soft_deleted_cohort() {
        // A soft-deleted parent + descendant share a `deleted_at`
        // cohort timestamp (the per-op delete fans out to descendants via
        // an SQL CTE; the engine only marks the seed). An inbound sync
        // re-projects EVERY block in the space, so it calls this helper
        // for both the parent and the descendant. The upsert must leave
        // each one's `deleted_at` intact — re-deriving it from the engine
        // would resurrect the descendant (engine marks only the seed).
        let (pool, _dir) = fresh_pool().await;
        const CHILD: &str = "01HZ00000000000000000000C1";
        let cohort_ts: i64 = 1_778_414_400_000;

        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'parent', NULL, 0, ?)",
        )
        .bind(BLOCK_A)
        .bind(cohort_ts)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'child', ?, 0, ?)",
        )
        .bind(CHILD)
        .bind(BLOCK_A)
        .bind(cohort_ts)
        .execute(&pool)
        .await
        .unwrap();

        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let mut conn = pool.acquire().await.expect("acquire");
        // Inbound edit to the parent, then the bulk re-projection of the child.
        let parent_snap = snapshot(BLOCK_A, "content", "parent-edited", None, 0);
        let child_snap = snapshot(CHILD, "content", "child", Some(BLOCK_A), 0);
        project_block_full_to_sql(
            &mut conn,
            &space,
            &BlockId::from_trusted(BLOCK_A),
            Some(&parent_snap),
        )
        .await
        .expect("project parent");
        project_block_full_to_sql(
            &mut conn,
            &space,
            &BlockId::from_trusted(CHILD),
            Some(&child_snap),
        )
        .await
        .expect("project child");
        drop(conn);

        for id in [BLOCK_A, CHILD] {
            let row: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
            assert_eq!(
                row.0,
                Some(cohort_ts),
                "{id} must stay soft-deleted after re-projection"
            );
        }
    }

    #[tokio::test]
    async fn project_block_full_inserts_new_block() {
        // A block not yet present in SQL (created on a remote peer) is
        // inserted via the INSERT side of the upsert.
        let (pool, _dir) = fresh_pool().await;
        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let bid = BlockId::from_trusted(BLOCK_A);
        let snap = snapshot(BLOCK_A, "content", "remote-created", None, 4);

        let mut conn = pool.acquire().await.expect("acquire");
        project_block_full_to_sql(&mut conn, &space, &bid, Some(&snap))
            .await
            .expect("project full insert");
        drop(conn);

        let row: (String, String, Option<String>, i64) = sqlx::query_as(
            "SELECT block_type, content, parent_id, position FROM blocks WHERE id = ?",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch row");
        assert_eq!(row.0, "content");
        assert_eq!(row.1, "remote-created");
        assert_eq!(row.2, None);
        assert_eq!(row.3, 4);
    }

    #[tokio::test]
    async fn project_block_full_page_block_stamps_page_id_self() {
        // The sync-pull reproject path is the canonical import for a
        // synced page block. It must stamp `page_id = id` (the deferred
        // `SetBlockPageId` task is skipped for pages), else the page lands
        // NULL-owned and drops out of every `page_id`-scoped read.
        let (pool, _dir) = fresh_pool().await;
        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let bid = BlockId::from_trusted(BLOCK_A);
        let snap = snapshot(BLOCK_A, "page", "Synced Page", None, 0);

        let mut conn = pool.acquire().await.expect("acquire");
        project_block_full_to_sql(&mut conn, &space, &bid, Some(&snap))
            .await
            .expect("project page full");
        drop(conn);

        let page_id: Option<String> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(page_id.as_deref(), Some(BLOCK_A));
    }

    #[tokio::test]
    async fn project_block_full_reproject_preserves_non_page_page_id() {
        // The conflict-update branch must NOT clobber a non-page block's
        // already-resolved `page_id` (filled by the deferred `SetBlockPageId`
        // task). A re-projection of a child must leave its `page_id` intact.
        let (pool, _dir) = fresh_pool().await;
        // Seed the owning page (BLOCK_B) so the child's page_id FK resolves,
        // then a content block whose page_id was already resolved to BLOCK_B.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'owner', NULL, 0, ?)",
        )
        .bind(BLOCK_B)
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'content', 'child', NULL, 0, ?)",
        )
        .bind(BLOCK_A)
        .bind(BLOCK_B)
        .execute(&pool)
        .await
        .unwrap();

        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let bid = BlockId::from_trusted(BLOCK_A);
        let snap = snapshot(BLOCK_A, "content", "child-edited", None, 3);
        let mut conn = pool.acquire().await.expect("acquire");
        project_block_full_to_sql(&mut conn, &space, &bid, Some(&snap))
            .await
            .expect("reproject child");
        drop(conn);

        let page_id: Option<String> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(BLOCK_A)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(
            page_id.as_deref(),
            Some(BLOCK_B),
            "non-page page_id must survive re-projection (no clobber to NULL)"
        );
    }

    // ---------------------------------------------------------------------
    // Inbound property re-projection into block_properties.
    // ---------------------------------------------------------------------

    /// The space [`seed_block_and_property_defs`] declares its keys in.
    const DEFS_SPACE: &str = "01JDEFSSPACE00000000000000";

    /// [`DEFS_SPACE`]'s `key → value_type` map, through the production
    /// loader. Use this in tests that pass `value_types` to
    /// `reproject_block_properties_from_engine` and need the seeded types to
    /// take effect (e.g. a `Str` value for a `number`- or `ref`-typed key).
    async fn load_value_types(pool: &SqlitePool) -> std::collections::HashMap<String, String> {
        let mut conn = pool.acquire().await.expect("acquire");
        crate::block_ops::load_value_types(&mut conn, DEFS_SPACE)
            .await
            .expect("load value_types")
    }

    /// Seed the `property_definitions` rows the re-projection consults to
    /// recover SQL types, plus the owning block row (block_properties FK).
    async fn seed_block_and_property_defs(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(pool)
        .await
        .unwrap();
        for (key, value_type) in [
            ("note", "text"),
            ("effort", "number"),
            ("done", "boolean"),
            ("due", "date"),
            ("link", "ref"),
        ] {
            sqlx::query(
                "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
                 VALUES (?, ?, ?, '2026-01-01T00:00:00Z')",
            )
            .bind(DEFS_SPACE)
            .bind(key)
            .bind(value_type)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    /// A built-in key has no `property_definitions` row (0128), so
    /// its type comes from the constant: a synced `completed_at` stamp lands
    /// in `value_date`, where `DonePanel` reads it, not in `value_text`.
    #[tokio::test]
    async fn reproject_routes_a_builtin_date_without_a_definition_row_5841() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![("completed_at".to_string(), pv("2026-05-01"))];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(
            &mut conn,
            &bid,
            &props,
            &std::collections::HashMap::new(),
        )
        .await
        .expect("reproject");
        drop(conn);

        let stamp: PropValueColumns = sqlx::query_as(
            "SELECT value_text, value_num, value_date, value_ref, value_bool \
                 FROM block_properties WHERE block_id = ? AND key = 'completed_at'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch completed_at");
        assert_eq!(
            stamp,
            (None, None, Some("2026-05-01".into()), None, None),
            "a built-in date routes to value_date"
        );
    }

    #[tokio::test]
    async fn reproject_routes_values_into_typed_columns() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        // Native typed values: Num/Bool route directly to
        // value_num/value_bool with no string round-trip or value_type lookup.
        let props = vec![
            ("note".to_string(), pv("hello")),
            ("effort".to_string(), PropertyValue::Num(2.5)),
            ("done".to_string(), PropertyValue::Bool(true)),
            ("due".to_string(), pv("2026-01-01")),
        ];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject");
        drop(conn);

        // text → value_text only.
        let note: PropValueColumns = sqlx::query_as(
            "SELECT value_text, value_num, value_date, value_ref, value_bool \
                 FROM block_properties WHERE block_id = ? AND key = 'note'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch note");
        assert_eq!(note, (Some("hello".into()), None, None, None, None));

        // number → value_num only (parsed to f64).
        let effort: (Option<String>, Option<f64>) = sqlx::query_as(
            "SELECT value_text, value_num FROM block_properties \
             WHERE block_id = ? AND key = 'effort'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch effort");
        assert_eq!(effort, (None, Some(2.5)));

        // boolean → value_bool only ("true" → 1).
        let done: (Option<i64>, Option<String>) = sqlx::query_as(
            "SELECT value_bool, value_text FROM block_properties \
             WHERE block_id = ? AND key = 'done'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch done");
        assert_eq!(done, (Some(1), None));

        // date → value_date only.
        let due: (Option<String>, Option<String>) = sqlx::query_as(
            "SELECT value_date, value_text FROM block_properties \
             WHERE block_id = ? AND key = 'due'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch due");
        assert_eq!(due, (Some("2026-01-01".into()), None));
    }

    /// The inbound-sync projection routes space membership
    /// to the `blocks.space_id` COLUMN and never writes a
    /// `block_properties(key='space')` row. Otherwise
    /// `project_block_full_to_sql` leaves `space_id` NULL (synced blocks
    /// vanish from space-filtered reads) and
    /// `reproject_block_properties_from_engine` resurrects the property row
    /// that migration 0087 removed.
    #[tokio::test]
    async fn sync_projection_routes_space_to_column_not_property_533() {
        let (pool, _dir) = fresh_pool().await;
        const SPACE: &str = "01HZ00000000000000000000S1";
        // The space block must exist for the `space_id` FK to resolve.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'page', 'Space', NULL, 0)",
        )
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
        // Register in the `spaces` table — the full-block projection
        // resolves `space_id` against the registry since migration 0089.
        sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
            .bind(SPACE)
            .execute(&pool)
            .await
            .unwrap();

        let space = agaric_store::space::SpaceId::from_trusted(SPACE);
        let bid = BlockId::from_trusted(BLOCK_A);

        // A — full-block projection stamps space_id from the doc's space.
        let snap = snapshot(BLOCK_A, "content", "synced", None, 0);
        let mut conn = pool.acquire().await.expect("acquire");
        project_block_full_to_sql(&mut conn, &space, &bid, Some(&snap))
            .await
            .expect("project full");

        // B — property reproject with a `space` entry must NOT write a row.
        let props = vec![("space".to_string(), pv(SPACE))];
        let value_types = load_value_types(&pool).await;
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject");
        drop(conn);

        let space_id: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch space_id");
        assert_eq!(
            space_id.as_deref(),
            Some(SPACE),
            "synced block must get space_id from the doc's space (column)"
        );

        let space_rows: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'space'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("count space rows");
        assert_eq!(
            space_rows, 0,
            "sync must NOT resurrect a block_properties(key='space') row"
        );
    }

    #[test]
    fn reproject_undefined_key_defaults_to_text() {
        // A key with no property_definitions row must default to the
        // text column rather than erroring, and quietly: an undeclared custom
        // key is the ordinary case, so a warning would fire on every one.
        let ((), logs) = crate::loro::engine::test_log_capture::capture_logs(|| {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(reproject_undefined_key_defaults_to_text_body());
        });
        assert!(!logs.contains("WARN"), "{logs}");
    }

    async fn reproject_undefined_key_defaults_to_text_body() {
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![("mystery".to_string(), pv("raw"))];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(
            &mut conn,
            &bid,
            &props,
            &std::collections::HashMap::new(),
        )
        .await
        .expect("reproject undefined");
        drop(conn);

        let row: (Option<String>,) = sqlx::query_as(
            "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'mystery'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch mystery");
        assert_eq!(row.0, Some("raw".into()));
    }

    #[tokio::test]
    async fn reproject_keeps_an_unparseable_number_as_text_6206() {
        // A `number`-typed property whose Str payload fails to parse as
        // f64 is kept in value_text, out of value_num, the column the number
        // readers read.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        // `effort` is a `number`-typed def (see seed); "not-a-number" cannot
        // parse as f64.
        let props = vec![("effort".to_string(), pv("not-a-number"))];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject");
        drop(conn);

        let row: Option<(Option<f64>, Option<String>)> = sqlx::query_as(
            "SELECT value_num, value_text FROM block_properties \
             WHERE block_id = ? AND key = 'effort'",
        )
        .bind(BLOCK_A)
        .fetch_optional(&pool)
        .await
        .expect("fetch effort");
        assert_eq!(
            row,
            Some((None, Some("not-a-number".into()))),
            "an unparseable number is kept as text, not as a number"
        );
    }

    /// `BLOCK_A`'s row under `key` once `value` is projected under the seeded
    /// definitions, or `None` when the projection writes none.
    async fn projected_row(key: &str, value: PropertyValue) -> Option<PropValueColumns> {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        let props = vec![(key.to_owned(), value)];
        reproject_block_properties_from_engine(
            &mut conn,
            &BlockId::from_trusted(BLOCK_A),
            &props,
            &value_types,
        )
        .await
        .expect("reproject");
        sqlx::query_as(
            "SELECT value_text, value_num, value_date, value_ref, value_bool \
             FROM block_properties WHERE block_id = ? AND key = ?",
        )
        .bind(BLOCK_A)
        .bind(key)
        .fetch_optional(&mut *conn)
        .await
        .expect("fetch")
    }

    /// a string under a boolean is a boolean only when it is
    /// `true` or `false`; any other is kept as text, not read as false.
    #[tokio::test]
    async fn a_string_under_a_boolean_is_one_only_as_true_or_false_6206() {
        assert_eq!(
            projected_row("done", pv("yes")).await,
            Some((Some("yes".into()), None, None, None, None)),
            "a stray string is kept as text"
        );
        assert_eq!(
            projected_row("done", pv("false")).await,
            Some((None, None, None, None, Some(0))),
            "false is false"
        );
    }

    /// A definition change re-types a key's strings when they move to
    /// another column, and between `date` and `datetime`, which share one.
    #[test]
    fn a_retype_between_date_and_datetime_moves_the_strings_6758() {
        let moves = |from, to| {
            (
                retype_moves_str_values(from, to),
                retype_moves_str_values(to, from),
            )
        };
        assert_eq!(moves(Some("date"), Some("datetime")), (true, true));
        assert_eq!(moves(Some("text"), Some("datetime")), (true, true));
        assert_eq!(moves(None, Some("datetime")), (true, true));
        assert_eq!(moves(Some("datetime"), Some("datetime")), (false, false));
        assert_eq!(moves(Some("text"), Some("url")), (false, false));
        assert_eq!(moves(None, Some("select")), (false, false));
        assert_eq!(moves(Some("text"), Some("date")), (true, true));
        assert_eq!(str_column_for(Some("datetime")), "value_date");
    }

    /// a string under a date is in `value_date` only when it is a
    /// date; any other is kept as text.
    #[tokio::test]
    async fn a_string_under_a_date_is_one_only_as_a_date_6206() {
        assert_eq!(
            projected_row("due", pv("soon")).await,
            Some((Some("soon".into()), None, None, None, None))
        );
        assert_eq!(
            projected_row("due", pv("2026-02-30")).await,
            Some((Some("2026-02-30".into()), None, None, None, None))
        );
    }

    /// a string under a number is in `value_num` only as a finite
    /// number; any other is kept as text.
    #[tokio::test]
    async fn a_string_under_a_number_is_one_only_as_a_finite_number_6206() {
        assert_eq!(
            projected_row("effort", pv("inf")).await,
            Some((Some("inf".into()), None, None, None, None))
        );
        assert_eq!(
            projected_row("effort", pv(" 042 ")).await,
            Some((None, Some(42.0), None, None, None))
        );
    }

    /// A string under a ref is in `value_ref` only as a block id; any other is
    /// kept as text, with no `value_ref` to satisfy the foreign key.
    #[tokio::test]
    async fn a_string_under_a_ref_is_one_only_as_a_block_id_6206() {
        assert_eq!(
            projected_row("link", pv("not-a-block-id")).await,
            Some((Some("not-a-block-id".into()), None, None, None, None))
        );
    }

    /// a native number under a text key keeps its column.
    #[tokio::test]
    async fn a_native_number_under_text_keeps_value_num_5841() {
        assert_eq!(
            projected_row("note", PropertyValue::Num(3.0)).await,
            Some((None, Some(3.0), None, None, None))
        );
    }

    #[tokio::test]
    async fn reproject_clears_stale_rows_and_skips_reserved_keys() {
        // Pre-seed a stale property row; a re-projection whose `props`
        // omit it must sweep it (remote-delete propagation).  A reserved
        // key in `props` must NOT land in block_properties.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES (?, 'stale', 'gone-after-resync')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let bid = BlockId::from_trusted(BLOCK_A);
        // New engine state: only `note`, plus a reserved key that must
        // be skipped.  `stale` is absent → must be deleted.
        let props = vec![
            ("note".to_string(), pv("kept")),
            ("todo_state".to_string(), pv("DOING")),
        ];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject");
        drop(conn);

        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT key FROM block_properties WHERE block_id = ? ORDER BY key")
                .bind(BLOCK_A)
                .fetch_all(&pool)
                .await
                .expect("fetch keys");
        let keys: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        assert_eq!(
            keys,
            vec!["note".to_string()],
            "stale row swept, reserved key skipped, only `note` remains"
        );
    }

    #[tokio::test]
    async fn reproject_routes_ref_value() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        // value_ref has a FK to blocks(id); point at the seeded BLOCK_A.
        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![("link".to_string(), pv(BLOCK_A))];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject");
        drop(conn);

        let link: PropValueColumns = sqlx::query_as(
            "SELECT value_text, value_num, value_date, value_ref, value_bool \
                 FROM block_properties WHERE block_id = ? AND key = 'link'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch link");
        // ref value lands in value_ref (4th canonical column).
        assert_eq!(link, (None, None, None, Some(BLOCK_A.into()), None));
    }

    #[tokio::test]
    async fn reproject_skips_dangling_ref_without_fk_abort_377() {
        // Regression: a ref-typed property whose target has no `blocks`
        // row in this space — a cross-space reference — must NOT raise an FK
        // violation that aborts the inbound-sync transaction (which would
        // wedge sync, failing identically on every retry). The dangling ref
        // is dropped (row-absent), mirroring the FK-safe
        // `reproject_block_tags_from_engine`. The positive case (a ref to an
        // existing block IS inserted) is covered by `reproject_routes_ref_value`
        // above, so together they prove the guard is selective.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        // A valid ULID that has no corresponding `blocks` row.
        const DANGLING: &str = "01HZ000000000000000000DANG";
        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![("link".to_string(), pv(DANGLING))];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("a dangling ref must not FK-abort the inbound-sync tx");
        drop(conn);

        let count: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'link'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("count");
        assert_eq!(
            count.0, 0,
            "a dangling ref property must be dropped (row-absent), not inserted"
        );
    }

    /// The holders [`project_dropped_refs`] tests seed: blocks of
    /// [`DEFS_SPACE`], whose `link` is declared `ref`.
    const HEALED: &str = "01HZ0000000000000000000HE1";
    const MISSING: &str = "01HZ0000000000000000000M15";
    const HELD: &str = "01HZ0000000000000000000HD1";
    const TARGET: &str = "01HZ0000000000000000000TG1";

    /// [`seed_block_and_property_defs`], [`DEFS_SPACE`] registered, the
    /// holders in it and the target, and `HELD`'s row pointing at `BLOCK_A`.
    async fn seed_ref_holders(pool: &SqlitePool) {
        seed_block_and_property_defs(pool).await;
        for sql in [
            "INSERT INTO blocks (id, block_type, content) VALUES (?1, 'content', 'space')",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql)
                .bind(DEFS_SPACE)
                .execute(pool)
                .await
                .unwrap();
        }
        for (id, space) in [
            (HEALED, Some(DEFS_SPACE)),
            (MISSING, Some(DEFS_SPACE)),
            (HELD, Some(DEFS_SPACE)),
            (TARGET, None),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, space_id) \
                 VALUES (?, 'content', '', ?)",
            )
            .bind(id)
            .bind(space)
            .execute(pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_ref) VALUES (?, 'link', ?)",
        )
        .bind(HELD)
        .bind(BLOCK_A)
        .execute(pool)
        .await
        .unwrap();
    }

    /// Of a declared ref key's holders, only one with no row whose
    /// target has a `blocks` row gets its row: a dangling ref stays dropped,
    /// and a row already held stays as it is.
    #[tokio::test]
    async fn dropped_refs_project_once_their_target_has_a_row_6236() {
        const DANGLING: &str = "01HZ000000000000000000DANG";
        let (pool, _dir) = fresh_pool().await;
        seed_ref_holders(&pool).await;
        let holders = vec![
            (HEALED.to_owned(), pv(TARGET)),
            (MISSING.to_owned(), pv(DANGLING)),
            (HELD.to_owned(), pv(TARGET)),
        ];

        let mut conn = pool.acquire().await.expect("acquire");
        let healed = project_dropped_refs(&mut conn, |space, key| {
            assert_eq!((space, key), (DEFS_SPACE, "link"), "only a ref key is read");
            Ok(holders.clone())
        })
        .await
        .expect("ref pass");
        drop(conn);

        assert_eq!(
            healed,
            vec![BlockId::from_trusted(HEALED)],
            "only the holder with no row whose target has one is re-projected"
        );
        let rows: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT block_id, value_ref FROM block_properties WHERE key = 'link' ORDER BY block_id",
        )
        .fetch_all(&pool)
        .await
        .expect("link rows");
        assert_eq!(
            rows,
            vec![
                (HELD.to_owned(), Some(BLOCK_A.to_owned())),
                (HEALED.to_owned(), Some(TARGET.to_owned())),
            ],
            "the healed ref lands, the held row stays, the dangling ref has none"
        );
    }

    fn ref_list(ids: &[&str]) -> PropertyValue {
        use agaric_store::op::{PropertyList, PropertyListItem};
        PropertyValue::List(PropertyList(
            ids.iter()
                .map(|id| PropertyListItem::Text((*id).to_owned()))
                .collect(),
        ))
    }

    /// Give `holder` the `link` list row `list` (a JSON array), replacing
    /// whatever row it held.
    async fn hold_link_list(pool: &SqlitePool, holder: &str, list: &str) {
        sqlx::query(
            "INSERT OR REPLACE INTO block_properties (block_id, key, value_list) \
             VALUES (?, 'link', ?)",
        )
        .bind(holder)
        .bind(list)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn link_lists(pool: &SqlitePool) -> Vec<(String, Option<String>)> {
        sqlx::query_as(
            "SELECT block_id, value_list FROM block_properties WHERE key = 'link' ORDER BY block_id",
        )
        .fetch_all(pool)
        .await
        .expect("link rows")
    }

    /// A list under a ref key lands with only the items whose target
    /// has a `blocks` row, in the order written, and with no row when none
    /// has; under any other key it lands whole.
    #[tokio::test]
    async fn a_list_under_a_ref_key_lands_without_its_dangling_items_6741() {
        const DANGLING: &str = "01HZ000000000000000000DANG";
        let (pool, _dir) = fresh_pool().await;
        seed_ref_holders(&pool).await;
        let value_types = crate::block_ops::load_value_types(
            &mut pool.acquire().await.expect("acquire"),
            DEFS_SPACE,
        )
        .await
        .expect("value types");

        let mut conn = pool.acquire().await.expect("acquire");
        for (holder, props) in [
            (
                HEALED,
                vec![
                    ("link".to_owned(), ref_list(&[DANGLING, TARGET, BLOCK_A])),
                    ("note".to_owned(), ref_list(&[DANGLING, "plain"])),
                ],
            ),
            (MISSING, vec![("link".to_owned(), ref_list(&[DANGLING]))]),
        ] {
            reproject_block_properties_from_engine(
                &mut conn,
                &BlockId::from_trusted(holder),
                &props,
                &value_types,
            )
            .await
            .expect("reproject");
        }
        drop(conn);

        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT block_id, key, value_list FROM block_properties \
             WHERE value_list IS NOT NULL ORDER BY block_id, key",
        )
        .fetch_all(&pool)
        .await
        .expect("list rows");
        assert_eq!(
            rows,
            vec![
                (
                    HEALED.to_owned(),
                    "link".to_owned(),
                    format!(r#"["{TARGET}","{BLOCK_A}"]"#)
                ),
                (
                    HEALED.to_owned(),
                    "note".to_owned(),
                    format!(r#"["{DANGLING}","plain"]"#)
                ),
            ],
            "the ref list lost its dangling item and the all-dangling one its row"
        );
    }

    /// The ref pass projects a list again once an item its row lacks
    /// has a `blocks` row. A list whose row holds every item that has one is
    /// left alone, as is one with none.
    #[tokio::test]
    async fn a_ref_list_gains_an_item_once_its_target_has_a_row_6741() {
        const DANGLING: &str = "01HZ000000000000000000DANG";
        let (pool, _dir) = fresh_pool().await;
        seed_ref_holders(&pool).await;
        // HEALED was projected before TARGET had a row; HELD's row is whole.
        hold_link_list(&pool, HEALED, &format!(r#"["{BLOCK_A}"]"#)).await;
        hold_link_list(&pool, HELD, &format!(r#"["{BLOCK_A}"]"#)).await;
        let holders = vec![
            (HEALED.to_owned(), ref_list(&[DANGLING, TARGET, BLOCK_A])),
            (MISSING.to_owned(), ref_list(&[DANGLING])),
            (HELD.to_owned(), ref_list(&[BLOCK_A, DANGLING])),
        ];

        let mut conn = pool.acquire().await.expect("acquire");
        let healed = project_dropped_refs(&mut conn, |_, _| Ok(holders.clone()))
            .await
            .expect("ref pass");
        drop(conn);

        assert_eq!(
            healed,
            vec![BlockId::from_trusted(HEALED)],
            "only the holder whose row lacked an item that now has a target"
        );
        assert_eq!(
            link_lists(&pool).await,
            vec![
                (HELD.to_owned(), Some(format!(r#"["{BLOCK_A}"]"#))),
                (
                    HEALED.to_owned(),
                    Some(format!(r#"["{TARGET}","{BLOCK_A}"]"#))
                ),
            ],
            "the healed list holds the new item in the order written"
        );
    }

    /// The sync purge takes the purged ids out of the lists of refs
    /// holding them, and the row of a list left empty, as it deletes a
    /// `value_ref` row. No foreign key does this: the holders are not purged.
    #[tokio::test]
    async fn project_purge_blocks_takes_the_purged_ids_out_of_ref_lists_6741() {
        let (pool, _dir) = fresh_pool().await;
        seed_ref_holders(&pool).await;
        hold_link_list(&pool, HEALED, &format!(r#"["{TARGET}","{BLOCK_A}"]"#)).await;
        hold_link_list(&pool, MISSING, &format!(r#"["{TARGET}"]"#)).await;

        let mut conn = pool.acquire().await.expect("acquire");
        project_purge_blocks_to_sql(&mut conn, &[TARGET])
            .await
            .expect("project purge set");
        drop(conn);

        assert_eq!(
            link_lists(&pool).await,
            vec![
                (HELD.to_owned(), None),
                (HEALED.to_owned(), Some(format!(r#"["{BLOCK_A}"]"#))),
            ],
            "the list lost the purged id, the emptied one its row, the single ref nothing"
        );
    }

    /// A holder read that fails fails the pass.
    #[tokio::test]
    async fn a_holder_read_that_fails_fails_the_ref_pass_6236() {
        let (pool, _dir) = fresh_pool().await;
        seed_ref_holders(&pool).await;

        let mut conn = pool.acquire().await.expect("acquire");
        let result = project_dropped_refs(&mut conn, |_, _| {
            Err(AppError::validation("holders do not read".into()))
        })
        .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "the read's error is the pass's, got {result:?}"
        );
    }

    /// Of the engines' tag edges, only one with no row whose block
    /// and tag both have a `blocks` row gets its row: an edge to a tag with
    /// no row and one from a block with no row stay dropped, and a row
    /// already held stays as it is and is not reported. A block given two
    /// rows is reported once.
    #[tokio::test]
    async fn dropped_tags_project_once_both_ends_have_a_row_6236() {
        const TAGGED: &str = "01HZ0000000000000000000TB1";
        const ALREADY: &str = "01HZ0000000000000000000AL1";
        const NO_ROW: &str = "01HZ0000000000000000000NR1";
        const TAG_ONE: &str = "01HZ0000000000000000000TG1";
        const TAG_TWO: &str = "01HZ0000000000000000000TG2";
        const NO_TAG: &str = "01HZ0000000000000000000NT1";
        let (pool, _dir) = fresh_pool().await;
        for (id, block_type) in [
            (TAGGED, "content"),
            (ALREADY, "content"),
            (TAG_ONE, "tag"),
            (TAG_TWO, "tag"),
        ] {
            sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, '')")
                .bind(id)
                .bind(block_type)
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(ALREADY)
            .bind(TAG_ONE)
            .execute(&pool)
            .await
            .unwrap();
        let edges: Vec<(String, String)> = [
            (TAGGED, TAG_ONE),
            (TAGGED, TAG_TWO),
            (TAGGED, NO_TAG),
            (ALREADY, TAG_ONE),
            (NO_ROW, TAG_ONE),
        ]
        .into_iter()
        .map(|(block, tag)| (block.to_owned(), tag.to_owned()))
        .collect();

        let mut conn = pool.acquire().await.expect("acquire");
        let tagged = project_dropped_tags(&mut conn, &edges)
            .await
            .expect("tag pass");
        drop(conn);

        assert_eq!(
            tagged,
            vec![BlockId::from_trusted(TAGGED)],
            "only the block given a row is reported, once"
        );
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT block_id, tag_id FROM block_tags ORDER BY block_id, tag_id")
                .fetch_all(&pool)
                .await
                .expect("tag rows");
        assert_eq!(
            rows,
            vec![
                (ALREADY.to_owned(), TAG_ONE.to_owned()),
                (TAGGED.to_owned(), TAG_ONE.to_owned()),
                (TAGGED.to_owned(), TAG_TWO.to_owned()),
            ],
            "both healed edges land, the held row stays, the dangling edges have none"
        );
    }

    #[tokio::test]
    async fn reproject_native_num_ignores_diverged_value_type_and_avoids_fk_abort() {
        // A native `Num` routes straight to value_num,
        // ignoring `property_definitions.value_type`. This is the safety
        // win over routing through value_type: if a key is declared
        // `ref` here (e.g. a cross-peer definition divergence) but the
        // engine value is a native number, a value_type route would render "42",
        // route it to value_ref, and hit the `value_ref REFERENCES blocks(id)`
        // FK → abort the whole inbound-sync tx. The typed path writes
        // value_num and never touches the FK.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await; // seeds `link` as `ref`

        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![("link".to_string(), PropertyValue::Num(42.0))];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("native Num under a ref-declared key must not FK-abort");
        drop(conn);

        let row: (Option<f64>, Option<String>) = sqlx::query_as(
            "SELECT value_num, value_ref FROM block_properties \
             WHERE block_id = ? AND key = 'link'",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch link");
        assert_eq!(
            row,
            (Some(42.0), None),
            "native Num routes to value_num, never value_ref"
        );
    }

    #[tokio::test]
    async fn reproject_skips_null_and_keeps_unparseable_as_text_without_violating_check() {
        // Regression for the `block_properties.exactly_one_value` CHECK
        // (migration 0062): an explicit-null value routes to no column. It
        // must be skipped (row-absent), NOT inserted as an all-NULL row —
        // otherwise the INSERT fails the CHECK and aborts the whole
        // inbound-sync tx. A `number` value whose string doesn't parse is
        // kept in value_text.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;
        // Pre-seed a stale `note` row so we also confirm the up-front DELETE
        // still clears it even when every replacement value is skipped.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'note', 'stale')",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();

        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![
            ("note".to_string(), PropertyValue::Null), // explicit null (cleared)
            ("effort".to_string(), pv("not-a-number")), // number-typed Str that won't parse
        ];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        // Must NOT error (no CHECK violation, no tx abort).
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject must succeed for null / unparseable values");
        drop(conn);

        let rows: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT key, value_text FROM block_properties WHERE block_id = ? ORDER BY key",
        )
        .bind(BLOCK_A)
        .fetch_all(&pool)
        .await
        .expect("rows");
        assert_eq!(
            rows,
            vec![("effort".into(), Some("not-a-number".into()))],
            "null produces no row, the stale row is swept, the unparseable value is text"
        );
    }

    #[tokio::test]
    async fn reproject_routes_reserved_keys_to_blocks_columns() {
        // Reserved hot-path keys must land on the dedicated
        // `blocks` columns (todo_state / priority / due_date /
        // scheduled_date), NOT in block_properties.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let props = vec![
            ("todo_state".to_string(), pv("DOING")),
            ("priority".to_string(), pv("A")),
            ("due_date".to_string(), pv("2026-02-01")),
            ("scheduled_date".to_string(), pv("2026-01-15")),
        ];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props, &value_types)
            .await
            .expect("reproject reserved keys");
        drop(conn);

        let row: (
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        ) = sqlx::query_as(
            "SELECT todo_state, priority, due_date, scheduled_date FROM blocks WHERE id = ?",
        )
        .bind(BLOCK_A)
        .fetch_one(&pool)
        .await
        .expect("fetch reserved columns");
        assert_eq!(
            row,
            (
                Some("DOING".into()),
                Some("A".into()),
                Some("2026-02-01".into()),
                Some("2026-01-15".into()),
            ),
            "reserved keys routed to their dedicated blocks columns"
        );

        // None of them leaked into block_properties.
        let count: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM block_properties WHERE block_id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("count props");
        assert_eq!(count.0, 0, "reserved keys never land in block_properties");
    }

    #[tokio::test]
    async fn reproject_clears_reserved_key_absent_from_props() {
        // A reserved key set on a first sync, then absent (cleared / deleted
        // on the remote) on a re-sync, must NULL its blocks column —
        // authoritative-replace, mirroring a remote DeleteProperty.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_property_defs(&pool).await;
        let bid = BlockId::from_trusted(BLOCK_A);

        // Sync 1 — todo_state + due_date present.
        let props1 = vec![
            ("todo_state".to_string(), pv("TODO")),
            ("due_date".to_string(), pv("2026-03-03")),
        ];
        let value_types = load_value_types(&pool).await;
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props1, &value_types)
            .await
            .expect("reproject 1");
        drop(conn);

        // Sync 2 — both absent (cleared on remote).
        let props2: Vec<(String, PropertyValue)> = vec![];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_properties_from_engine(&mut conn, &bid, &props2, &value_types)
            .await
            .expect("reproject 2");
        drop(conn);

        let row: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT todo_state, due_date FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch reserved columns");
        assert_eq!(
            row,
            (None, None),
            "reserved keys absent from props on re-sync are NULLed"
        );
    }

    // ---------------------------------------------------------------------
    // Inbound tag re-projection into block_tags.
    // ---------------------------------------------------------------------

    /// Seed the owning block plus two tag blocks so the `block_tags` FK
    /// (`tag_id` → `blocks(id)`) is satisfied for the re-projection tests.
    async fn seed_block_and_tag_blocks(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(pool)
        .await
        .unwrap();
        for (id, label) in [(BLOCK_B, "tag-X"), (TAG_C, "tag-Y")] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'tag', ?, NULL, 0)",
            )
            .bind(id)
            .bind(label)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn reproject_tags_routes_multiple_tags() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_tag_blocks(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let tag_ids = vec![BLOCK_B.to_string(), TAG_C.to_string()];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(&mut conn, &bid, &tag_ids)
            .await
            .expect("reproject tags");
        drop(conn);

        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id")
                .bind(BLOCK_A)
                .fetch_all(&pool)
                .await
                .expect("fetch tag_ids");
        let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        assert_eq!(
            ids,
            vec![BLOCK_B.to_string(), TAG_C.to_string()],
            "both tag edges must be projected"
        );
    }

    #[tokio::test]
    async fn reproject_tags_sweeps_stale_tag_on_resync() {
        // A first projection routes two tags; a second projection whose
        // `tag_ids` omits one must sweep the stale edge (remote-removal
        // propagation via the authoritative-replace DELETE).
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_tag_blocks(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(
            &mut conn,
            &bid,
            &[BLOCK_B.to_string(), TAG_C.to_string()],
        )
        .await
        .expect("first reproject");
        // Resync: TAG_C removed on the remote → absent from the engine list.
        reproject_block_tags_from_engine(&mut conn, &bid, &[BLOCK_B.to_string()])
            .await
            .expect("second reproject");
        drop(conn);

        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id")
                .bind(BLOCK_A)
                .fetch_all(&pool)
                .await
                .expect("fetch tag_ids");
        let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        assert_eq!(
            ids,
            vec![BLOCK_B.to_string()],
            "stale TAG_C edge swept; only BLOCK_B remains"
        );
    }

    #[tokio::test]
    async fn reproject_tags_skips_dangling_tag_id_without_fk_abort() {
        // A tag_id with no `blocks` row — e.g. a purged tag block leaves a
        // dangling element in another block's engine tag list — must be
        // dropped, NOT FK-abort the inbound-sync tx. `INSERT OR IGNORE` does
        // not suppress FK violations, so the helper gates on existence.
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_tag_blocks(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let tag_ids = vec![
            BLOCK_B.to_string(),                      // exists → projected
            "01J0000000000000000000000Z".to_string(), // dangling → dropped
        ];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(&mut conn, &bid, &tag_ids)
            .await
            .expect("must not FK-abort on a dangling tag id");
        drop(conn);

        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id")
                .bind(BLOCK_A)
                .fetch_all(&pool)
                .await
                .expect("fetch tag_ids");
        let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        assert_eq!(
            ids,
            vec![BLOCK_B.to_string()],
            "dangling tag id dropped; the valid edge is still projected"
        );
    }

    /// Re-projecting an UNCHANGED edge set must skip the
    /// DELETE + re-insert entirely. Observable via `block_tags` rowids
    /// (implicit-rowid STRICT table): a delete + re-insert mints fresh
    /// rowids, the skip path preserves them. Set semantics — a reordered
    /// engine list is still "unchanged".
    #[tokio::test]
    async fn reproject_tags_unchanged_set_skips_delete_2266() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_tag_blocks(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(
            &mut conn,
            &bid,
            &[BLOCK_B.to_string(), TAG_C.to_string()],
        )
        .await
        .expect("first reproject");
        drop(conn);

        let rowids_before: Vec<(i64, String)> = sqlx::query_as(
            "SELECT rowid, tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
        )
        .bind(BLOCK_A)
        .fetch_all(&pool)
        .await
        .expect("fetch rowids before");
        assert_eq!(rowids_before.len(), 2, "two edges projected");

        // Same set, reversed order — must be treated as unchanged.
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(
            &mut conn,
            &bid,
            &[TAG_C.to_string(), BLOCK_B.to_string()],
        )
        .await
        .expect("second reproject (unchanged set)");
        drop(conn);

        let rowids_after: Vec<(i64, String)> = sqlx::query_as(
            "SELECT rowid, tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
        )
        .bind(BLOCK_A)
        .fetch_all(&pool)
        .await
        .expect("fetch rowids after");
        assert_eq!(
            rowids_after, rowids_before,
            "unchanged edge set must not be deleted + re-inserted \
             (rowids must be preserved by the skip guard)"
        );
    }

    /// A duplicated engine tag id collapses to one row (the batched
    /// `INSERT OR IGNORE` keeps one row per pair), and the
    /// skip-unchanged comparison dedups too — a later re-projection of the
    /// same duplicated list takes the skip path rather than looping forever
    /// on a phantom size mismatch.
    #[tokio::test]
    async fn reproject_tags_duplicate_engine_id_collapses_to_one_row_2266() {
        let (pool, _dir) = fresh_pool().await;
        seed_block_and_tag_blocks(&pool).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let dup = vec![BLOCK_B.to_string(), BLOCK_B.to_string(), TAG_C.to_string()];
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(&mut conn, &bid, &dup)
            .await
            .expect("reproject with duplicate id");
        drop(conn);

        let rowids_before: Vec<(i64, String)> = sqlx::query_as(
            "SELECT rowid, tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
        )
        .bind(BLOCK_A)
        .fetch_all(&pool)
        .await
        .expect("fetch rows");
        let ids: Vec<&str> = rowids_before.iter().map(|r| r.1.as_str()).collect();
        assert_eq!(ids, vec![BLOCK_B, TAG_C], "duplicate collapses to one row");

        // Re-projecting the identical duplicated list is a no-op skip.
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_tags_from_engine(&mut conn, &bid, &dup)
            .await
            .expect("re-reproject duplicate list");
        drop(conn);
        let rowids_after: Vec<(i64, String)> = sqlx::query_as(
            "SELECT rowid, tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
        )
        .bind(BLOCK_A)
        .fetch_all(&pool)
        .await
        .expect("fetch rows after");
        assert_eq!(
            rowids_after, rowids_before,
            "identical duplicated list must take the skip path"
        );
    }

    // ---------------------------------------------------------------------
    // reproject_block_deleted_at_from_engine tests
    // ---------------------------------------------------------------------

    /// Helper: insert a minimal `blocks` row (no parent, position 0).
    async fn insert_block(pool: &SqlitePool, id: &str, deleted_at: Option<i64>) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', '', NULL, 0, ?)",
        )
        .bind(id)
        .bind(deleted_at)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn reproject_deleted_at_cascade_sets_timestamp() {
        // A block with `deleted_at` in the engine → DB `deleted_at` is set
        // to that timestamp (cascade soft-delete via
        // `project_delete_block_to_sql`).
        let (pool, _dir) = fresh_pool().await;
        insert_block(&pool, BLOCK_A, None).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let ts_ms: i64 = 1_767_225_600_000;
        let ts_str = ts_ms.to_string();

        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_deleted_at_from_engine(&mut conn, &bid, Some(&ts_str))
            .await
            .expect("reproject deleted_at");
        drop(conn);

        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(
            deleted_at,
            Some(ts_ms),
            "deleted_at must be set to the engine timestamp"
        );
    }

    #[tokio::test]
    async fn reproject_deleted_at_rfc3339_legacy_slot_self_heals_to_ms() {
        // An older doc could carry an RFC-3339 `deleted_at` slot.
        // The strict i64 parse fails on it; the defensive fallback parses
        // RFC-3339 and converts to epoch-ms instead of hard-erroring (which
        // would wedge inbound-sync reprojection on every retry). The block
        // must be soft-deleted at the converted timestamp.
        let (pool, _dir) = fresh_pool().await;
        insert_block(&pool, BLOCK_A, None).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        // "2026-05-25T09:30:00Z" == 1_779_701_400_000 epoch-ms.
        let rfc3339 = "2026-05-25T09:30:00Z";
        let expected_ms: i64 = 1_779_701_400_000;

        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_deleted_at_from_engine(&mut conn, &bid, Some(rfc3339))
            .await
            .expect("RFC-3339 legacy slot must self-heal, not hard-error");
        drop(conn);

        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(
            deleted_at,
            Some(expected_ms),
            "RFC-3339 deleted_at must be converted to epoch-ms"
        );
    }

    #[tokio::test]
    async fn reproject_deleted_at_epoch_ms_path_still_works() {
        // The normal (production) epoch-ms decimal-string path must keep
        // working unchanged beside the RFC-3339 fallback.
        let (pool, _dir) = fresh_pool().await;
        insert_block(&pool, BLOCK_A, None).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let ts_ms: i64 = 1_779_701_400_000;
        let ts_str = ts_ms.to_string();

        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_deleted_at_from_engine(&mut conn, &bid, Some(&ts_str))
            .await
            .expect("epoch-ms path");
        drop(conn);

        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(
            deleted_at,
            Some(ts_ms),
            "epoch-ms deleted_at must round-trip unchanged"
        );
    }

    #[tokio::test]
    async fn reproject_deleted_at_none_resurrects_block() {
        // A block with `deleted_at = None` in the engine (remote restore) →
        // DB `deleted_at` is cleared (NULL). Block has no deleted ancestor so
        // the resurrection guard does not block it.
        let (pool, _dir) = fresh_pool().await;
        let ts_ms: i64 = 1_767_225_600_000;
        insert_block(&pool, BLOCK_A, Some(ts_ms)).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_deleted_at_from_engine(&mut conn, &bid, None)
            .await
            .expect("reproject none");
        drop(conn);

        let deleted_at: Option<Option<i64>> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_optional(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(
            deleted_at,
            Some(None),
            "deleted_at must be cleared (NULL) after remote restore"
        );
    }

    #[tokio::test]
    async fn reproject_deleted_at_with_deleted_ancestor_stays_deleted() {
        // A block whose ancestor is still deleted must NOT be resurrected even
        // when `engine_deleted_at` is `None`. The resurrection guard
        // (`has_deleted_ancestor`) prevents the restore.
        let (pool, _dir) = fresh_pool().await;
        const PARENT: &str = "01HZ00000000000000000000P1";
        let ts_ms: i64 = 1_767_225_600_000;

        // Parent is deleted.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'page', '', NULL, 0, ?)",
        )
        .bind(PARENT)
        .bind(ts_ms)
        .execute(&pool)
        .await
        .unwrap();
        // Child is also deleted (cascade from parent).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', '', ?, 1, ?)",
        )
        .bind(BLOCK_A)
        .bind(PARENT)
        .bind(ts_ms)
        .execute(&pool)
        .await
        .unwrap();

        // Engine says child is alive (None), but parent is still deleted.
        let bid = BlockId::from_trusted(BLOCK_A);
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_block_deleted_at_from_engine(&mut conn, &bid, None)
            .await
            .expect("reproject with deleted ancestor");
        drop(conn);

        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A)
                .fetch_one(&pool)
                .await
                .expect("fetch deleted_at");
        assert_eq!(
            deleted_at,
            Some(ts_ms),
            "block under a deleted ancestor must stay deleted"
        );
    }

    #[tokio::test]
    async fn reproject_deleted_at_non_integer_ts_returns_error() {
        // If the engine `deleted_at` value is genuine garbage — neither an
        // epoch-ms integer nor an RFC-3339 fallback — the function must
        // return an `AppError::Validation` rather than panic.
        let (pool, _dir) = fresh_pool().await;
        insert_block(&pool, BLOCK_A, None).await;

        let bid = BlockId::from_trusted(BLOCK_A);
        let mut conn = pool.acquire().await.expect("acquire");
        let result =
            reproject_block_deleted_at_from_engine(&mut conn, &bid, Some("not-a-timestamp")).await;
        drop(conn);

        assert!(
            result.is_err(),
            "non-integer deleted_at must return an error, got Ok"
        );
    }

    /// `reproject_dense_positions` assigns dense 1-based ranks for the
    /// whole ordered sibling group in a single batched UPDATE, including a
    /// soft-deleted tombstone that keeps its slot, correctly ranks a row whose
    /// `position` was NULL (the `IS NOT` path), and is idempotent.
    #[tokio::test]
    async fn reproject_dense_positions_batches_group_incl_tombstone_and_null() {
        let (pool, _dir) = fresh_pool().await;
        let mut conn = pool.acquire().await.expect("acquire");

        const PARENT: &str = "01HZ00000000000000000000P1";
        const C1: &str = "01HZ00000000000000000000D1";
        const C2: &str = "01HZ00000000000000000000D2";
        const C3: &str = "01HZ00000000000000000000D3";
        const DEAD: &str = "01HZ00000000000000000000E9";

        project_create_block_to_sql(&mut conn, &snapshot(PARENT, "page", "P", None, 1))
            .await
            .expect("parent");
        // Children seeded with arbitrary, out-of-order positions.
        project_create_block_to_sql(&mut conn, &snapshot(C1, "content", "c1", Some(PARENT), 50))
            .await
            .expect("c1");
        project_create_block_to_sql(&mut conn, &snapshot(C2, "content", "c2", Some(PARENT), 10))
            .await
            .expect("c2");
        project_create_block_to_sql(
            &mut conn,
            &snapshot(DEAD, "content", "dead", Some(PARENT), 7),
        )
        .await
        .expect("dead");
        project_create_block_to_sql(&mut conn, &snapshot(C3, "content", "c3", Some(PARENT), 99))
            .await
            .expect("c3");

        // Soft-delete DEAD: it keeps its slot in the engine tree, so it stays
        // in the reprojected order (engine.rs). NULL out C1's position to
        // exercise the `position IS NOT v.rank` NULL branch.
        sqlx::query("UPDATE blocks SET deleted_at = 1767225600000 WHERE id = ?")
            .bind(DEAD)
            .execute(&mut *conn)
            .await
            .expect("soft-delete dead");
        sqlx::query("UPDATE blocks SET position = NULL WHERE id = ?")
            .bind(C1)
            .execute(&mut *conn)
            .await
            .expect("null c1 position");

        // Engine order: tombstone keeps its slot at index 1.
        let order = vec![
            C2.to_string(),
            DEAD.to_string(),
            C1.to_string(),
            C3.to_string(),
        ];
        reproject_dense_positions(&mut conn, &order)
            .await
            .expect("reproject");
        drop(conn);

        async fn pos(pool: &SqlitePool, id: &str) -> Option<i64> {
            sqlx::query_scalar::<_, Option<i64>>("SELECT position FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(pool)
                .await
                .expect("fetch position")
        }
        assert_eq!(pos(&pool, C2).await, Some(1), "C2 ranks first");
        assert_eq!(pos(&pool, DEAD).await, Some(2), "tombstone keeps its slot");
        assert_eq!(pos(&pool, C1).await, Some(3), "NULL position now ranked");
        assert_eq!(pos(&pool, C3).await, Some(4), "C3 ranks last");

        // Idempotent: a second reprojection of the same order is a no-op
        // (every row's rank already matches → the guard skips all writes).
        let mut conn = pool.acquire().await.expect("acquire");
        reproject_dense_positions(&mut conn, &order)
            .await
            .expect("reproject again");
        drop(conn);
        assert_eq!(pos(&pool, C2).await, Some(1));
        assert_eq!(pos(&pool, DEAD).await, Some(2));
        assert_eq!(pos(&pool, C1).await, Some(3));
        assert_eq!(pos(&pool, C3).await, Some(4));
    }

    /// Five children of one page at ranks 1..=5, in id order.
    async fn five_ranked_children(conn: &mut SqliteConnection) -> Vec<String> {
        const PARENT: &str = "01HZ00000000000000000000P1";
        project_create_block_to_sql(conn, &snapshot(PARENT, "page", "P", None, 1))
            .await
            .expect("parent");
        let mut ids = Vec::new();
        for rank in 1..=5 {
            let id = format!("01HZ00000000000000000000D{rank}");
            project_create_block_to_sql(conn, &snapshot(&id, "content", "c", Some(PARENT), rank))
                .await
                .expect("child");
            ids.push(id);
        }
        ids
    }

    async fn ranks(conn: &mut SqliteConnection, ids: &[String]) -> Vec<Option<i64>> {
        let mut out = Vec::new();
        for id in ids {
            out.push(
                sqlx::query_scalar::<_, Option<i64>>("SELECT position FROM blocks WHERE id = ?")
                    .bind(id)
                    .fetch_one(&mut *conn)
                    .await
                    .expect("position"),
            );
        }
        out
    }

    /// The group reordered so its last child sits at index 2: the window
    /// starts at the sibling before it, and only the ranks from index 2 on
    /// are sent.
    #[tokio::test]
    async fn reproject_dense_tail_renumbers_from_a_mid_list_insert_6527() {
        let (pool, _dir) = fresh_pool().await;
        let mut conn = pool.acquire().await.expect("acquire");
        let ids = five_ranked_children(&mut conn).await;
        let order = [&ids[0], &ids[1], &ids[4], &ids[2], &ids[3]].map(String::clone);

        reproject_call_spy::reset();
        let written = reproject_dense_tail(&mut conn, &order[1..], 1, 2)
            .await
            .expect("tail");

        assert!(written, "the sibling before the tail is at its rank");
        assert_eq!(reproject_call_spy::ids(), 3);
        assert_eq!(
            ranks(&mut conn, &order).await,
            [Some(1), Some(2), Some(3), Some(4), Some(5)]
        );
    }

    #[tokio::test]
    async fn reproject_dense_tail_writes_nothing_when_the_sibling_before_is_off_its_rank_6527() {
        let (pool, _dir) = fresh_pool().await;
        let mut conn = pool.acquire().await.expect("acquire");
        let ids = five_ranked_children(&mut conn).await;
        // A purge of the first child: the engine ranks the rest 1..=4, SQL still 2..=5.
        let order = ids[1..].to_vec();

        reproject_call_spy::reset();
        let written = reproject_dense_tail(&mut conn, &order[2..], 2, 3)
            .await
            .expect("tail");

        assert!(!written, "the caller writes the whole group");
        assert_eq!(reproject_call_spy::ids(), 0);
        assert_eq!(
            ranks(&mut conn, &order).await,
            [Some(2), Some(3), Some(4), Some(5)]
        );
    }

    /// Under the inbound tx's `defer_foreign_keys = ON`, a block may be
    /// projected BEFORE its parent and still commit.
    ///
    /// This is the property that makes intra-transaction ordering irrelevant to
    /// the `blocks.parent_id` self-FK, so no future pass reordering (or a
    /// changed set that arrives out of depth order) can reintroduce the 787.
    /// Without the pragma the child's INSERT aborts immediately — asserted
    /// below on a second connection, so the test fails if the deferral ever
    /// stops being what carries this.
    #[tokio::test]
    async fn project_block_full_child_before_parent_commits_under_deferred_fk() {
        let (pool, _dir) = fresh_pool().await;
        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let parent = snapshot(BLOCK_A, "content", "parent", None, 1);
        let child = snapshot(BLOCK_B, "content", "child", Some(BLOCK_A), 1);

        // Control: the same child-first order WITHOUT the pragma aborts on the
        // spot with the FK violation this issue is about.
        let mut plain = pool.begin().await.expect("begin plain");
        let err = project_block_full_to_sql(
            &mut plain,
            &space,
            &BlockId::from_trusted(BLOCK_B),
            Some(&child),
        )
        .await
        .expect_err("a dangling parent_id must not be accepted without deferral");
        assert!(
            format!("{err}").contains("FOREIGN KEY constraint failed"),
            "expected the parent_id self-FK violation, got: {err}"
        );
        plain.rollback().await.expect("rollback plain");

        // Deferred: child first, parent second, one commit — no abort.
        let mut tx = pool.begin().await.expect("begin deferred");
        sqlx::query("PRAGMA defer_foreign_keys = ON")
            .execute(&mut *tx)
            .await
            .expect("defer");
        project_block_full_to_sql(
            &mut tx,
            &space,
            &BlockId::from_trusted(BLOCK_B),
            Some(&child),
        )
        .await
        .expect("child projects before its parent exists");
        project_block_full_to_sql(
            &mut tx,
            &space,
            &BlockId::from_trusted(BLOCK_A),
            Some(&parent),
        )
        .await
        .expect("parent projects second");
        tx.commit().await.expect("both rows resolve at commit");

        let parent_of_child: Option<String> =
            sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                .bind(BLOCK_B)
                .fetch_one(&pool)
                .await
                .expect("child row");
        assert_eq!(
            parent_of_child.as_deref(),
            Some(BLOCK_A),
            "the child keeps its real parent"
        );
    }

    /// Deferring FK enforcement must NOT weaken it.
    ///
    /// A parent that is missing at COMMIT (not merely written later in the tx)
    /// still aborts the whole transaction. In particular the projection must
    /// never adopt the `(SELECT id FROM spaces WHERE id = ?)` trick used for
    /// `space_id` one column over: resolving a dangling `parent_id` to NULL
    /// would silently reparent the block to the vault root, and unlike
    /// `space_id` no boot backfill reconciles it afterwards. A clean abort with
    /// nothing written is the correct outcome.
    #[tokio::test]
    async fn deferred_fk_still_aborts_a_dangling_parent_id_and_never_nulls_it() {
        let (pool, _dir) = fresh_pool().await;
        let space = agaric_store::space::SpaceId::from_trusted("01HZ00000000000000000000S1");
        let orphan = snapshot(BLOCK_B, "content", "child", Some(BLOCK_A), 1);

        let mut tx = pool.begin().await.expect("begin");
        sqlx::query("PRAGMA defer_foreign_keys = ON")
            .execute(&mut *tx)
            .await
            .expect("defer");
        project_block_full_to_sql(
            &mut tx,
            &space,
            &BlockId::from_trusted(BLOCK_B),
            Some(&orphan),
        )
        .await
        .expect("deferral lets the statement through");
        let err = tx
            .commit()
            .await
            .expect_err("a parent that never arrives must abort at COMMIT");
        assert!(
            format!("{err}").contains("FOREIGN KEY constraint failed"),
            "expected the deferred FK violation, got: {err}"
        );

        let landed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
            .bind(BLOCK_B)
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(
            landed, 0,
            "the tx rolled back whole: no row, and above all no row silently \
             reparented to the vault root with parent_id = NULL"
        );
    }

    /// Two pages, `BLOCK_A` and `BLOCK_B`, for the page-alias projections.
    async fn seed_two_pages(pool: &SqlitePool) {
        for id in [BLOCK_A, BLOCK_B] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'page', 'P', NULL, 0, ?)",
            )
            .bind(id)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    async fn page_alias_rows(pool: &SqlitePool) -> Vec<(String, String)> {
        sqlx::query_as("SELECT page_id, alias FROM page_aliases ORDER BY page_id, alias")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn page_alias_projection_keeps_the_first_claim_and_respells_its_own() {
        let (pool, _dir) = fresh_pool().await;
        seed_two_pages(&pool).await;
        let mut conn = pool.acquire().await.unwrap();
        project_add_page_alias_to_sql(&mut conn, BLOCK_A, " Plans ")
            .await
            .unwrap();
        project_add_page_alias_to_sql(&mut conn, BLOCK_B, "plans")
            .await
            .unwrap();
        drop(conn);
        assert_eq!(
            page_alias_rows(&pool).await,
            vec![(BLOCK_A.to_owned(), "Plans".to_owned())],
            "the first claim keeps the alias, trimmed"
        );

        let mut conn = pool.acquire().await.unwrap();
        project_remove_page_alias_to_sql(&mut conn, BLOCK_B, "plans")
            .await
            .unwrap();
        project_add_page_alias_to_sql(&mut conn, BLOCK_A, "PLANS")
            .await
            .unwrap();
        project_add_page_alias_to_sql(&mut conn, "01HZ00000000000000000000Z9", "ghost")
            .await
            .unwrap();
        drop(conn);
        assert_eq!(
            page_alias_rows(&pool).await,
            vec![(BLOCK_A.to_owned(), "PLANS".to_owned())],
            "a loser's remove leaves it, its own page respells it, and a page \
             with no row writes nothing"
        );

        let mut conn = pool.acquire().await.unwrap();
        project_remove_page_alias_to_sql(&mut conn, BLOCK_A, "plans")
            .await
            .unwrap();
        drop(conn);
        assert!(
            page_alias_rows(&pool).await.is_empty(),
            "removal folds case"
        );
    }

    #[tokio::test]
    async fn page_alias_reprojection_replaces_the_page_rows_with_the_engine_set() {
        let (pool, _dir) = fresh_pool().await;
        seed_two_pages(&pool).await;
        let mut conn = pool.acquire().await.unwrap();
        for alias in ["a", "b"] {
            project_add_page_alias_to_sql(&mut conn, BLOCK_A, alias)
                .await
                .unwrap();
        }
        project_add_page_alias_to_sql(&mut conn, BLOCK_B, "C")
            .await
            .unwrap();
        let engine = vec!["b".to_owned(), "c".to_owned()];
        reproject_page_aliases_from_engine(&mut conn, BLOCK_A, &engine)
            .await
            .unwrap();
        drop(conn);
        assert_eq!(
            page_alias_rows(&pool).await,
            vec![
                (BLOCK_A.to_owned(), "b".to_owned()),
                (BLOCK_A.to_owned(), "c".to_owned())
            ],
            "`a` goes, and `c`, which both pages claim, goes to the lower page id"
        );
    }

    /// Two pages claim one alias in the engine. The lowest page id holds the
    /// row whichever page is reprojected first, so devices that merged in
    /// different orders project the same rows.
    #[tokio::test]
    async fn page_alias_reprojection_gives_a_contested_alias_to_the_lowest_page_in_either_order() {
        for order in [[BLOCK_A, BLOCK_B], [BLOCK_B, BLOCK_A]] {
            let (pool, _dir) = fresh_pool().await;
            seed_two_pages(&pool).await;
            let mut conn = pool.acquire().await.unwrap();
            for page in order {
                // Two spellings of one alias: the fold decides the contest.
                let claim = if page == BLOCK_A { "plans" } else { "PLANS" };
                reproject_page_aliases_from_engine(&mut conn, page, &[claim.to_owned()])
                    .await
                    .unwrap();
            }
            drop(conn);
            assert_eq!(
                page_alias_rows(&pool).await,
                vec![(BLOCK_A.to_owned(), "plans".to_owned())],
                "reprojected in the order {order:?}"
            );
        }
    }

    /// A claim for a page with no `blocks` row projects nothing, so it must
    /// not take the alias from the page that holds it either.
    #[tokio::test]
    async fn page_alias_reprojection_for_a_page_with_no_row_takes_nothing() {
        let (pool, _dir) = fresh_pool().await;
        seed_two_pages(&pool).await;
        let mut conn = pool.acquire().await.unwrap();
        project_add_page_alias_to_sql(&mut conn, BLOCK_B, "plans")
            .await
            .unwrap();
        reproject_page_aliases_from_engine(
            &mut conn,
            "01HZ00000000000000000000A0",
            &["plans".to_owned()],
        )
        .await
        .unwrap();
        drop(conn);
        assert_eq!(
            page_alias_rows(&pool).await,
            vec![(BLOCK_B.to_owned(), "plans".to_owned())],
            "the holder keeps the alias against a page that has no row"
        );
    }

    /// Each alias no row holds goes to its lowest claimant with a
    /// `blocks` row, spelled as that page's map holds it. `plans` and `notes`
    /// are each claimed by both pages from opposite spaces, so engines read in
    /// either order would give one of them to the higher page. A held alias
    /// stays where it is, though a lower page claims it.
    #[tokio::test]
    async fn unheld_alias_claims_go_to_the_lowest_claimant_with_a_row() {
        use crate::loro::registry::LoroEngineRegistry;
        use agaric_store::space::SpaceId;
        const NO_ROW: &str = "01HZ00000000000000000000A0";
        const SPACE_1: &str = "01HZ0000000000000000000S01";
        const SPACE_2: &str = "01HZ0000000000000000000S02";
        let (pool, _dir) = fresh_pool().await;
        seed_two_pages(&pool).await;
        let registry = LoroEngineRegistry::new();
        for (space, page, alias) in [
            (SPACE_1, NO_ROW, "PLANS"),
            (SPACE_1, BLOCK_A, "Plans"),
            (SPACE_2, BLOCK_B, "plans"),
            (SPACE_2, BLOCK_A, "notes"),
            (SPACE_1, BLOCK_B, "NOTES"),
            (SPACE_1, BLOCK_A, "kept"),
        ] {
            registry
                .for_space(&SpaceId::from_trusted(space), "dev-a")
                .expect("for_space")
                .engine_mut()
                .apply_add_page_alias(page, alias)
                .expect("claim");
        }
        let mut conn = pool.acquire().await.unwrap();
        project_add_page_alias_to_sql(&mut conn, BLOCK_B, "Kept")
            .await
            .unwrap();
        project_unheld_page_alias_claims(&mut conn, &registry)
            .await
            .expect("the pass leaves a held alias alone");
        drop(conn);
        assert_eq!(
            page_alias_rows(&pool).await,
            vec![
                (BLOCK_A.to_owned(), "notes".to_owned()),
                (BLOCK_A.to_owned(), "Plans".to_owned()),
                (BLOCK_B.to_owned(), "Kept".to_owned()),
            ],
            "the lower page with a row takes each unheld alias as it spells it"
        );
    }

    const RENAME_SPACE: &str = "01HZ0000000000000000000RS1";
    const RENAME_OTHER: &str = "01HZ0000000000000000000RS2";

    /// Two spaces, each a space block declaring `project` (text). Returns the
    /// pool with no other block.
    async fn seed_rename_spaces(pool: &SqlitePool) {
        for (space, created_at) in [
            (RENAME_SPACE, "2026-01-01T00:00:00.000Z"),
            (RENAME_OTHER, "2026-02-02T00:00:00.000Z"),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            )
            .bind(space)
            .execute(pool)
            .await
            .unwrap();
            sqlx::query("INSERT INTO spaces (id) VALUES (?)")
                .bind(space)
                .execute(pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
                 VALUES (?, 'project', 'text', ?)",
            )
            .bind(space)
            .bind(created_at)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    /// A block of `space` (or a trashed one) holding each `(key, text)`.
    async fn seed_holder(
        pool: &SqlitePool,
        id: &str,
        space: &str,
        deleted_at: Option<i64>,
        values: &[(&str, &str)],
    ) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id, deleted_at) \
             VALUES (?1, 'page', 'X', ?1, ?2, ?3)",
        )
        .bind(id)
        .bind(space)
        .bind(deleted_at)
        .execute(pool)
        .await
        .unwrap();
        hold(pool, id, values).await;
    }

    async fn hold(pool: &SqlitePool, id: &str, values: &[(&str, &str)]) {
        for (key, value) in values {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)",
            )
            .bind(id)
            .bind(key)
            .bind(value)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    async fn text_rows(pool: &SqlitePool) -> Vec<(String, String, String)> {
        sqlx::query_as(
            "SELECT block_id, key, value_text FROM block_properties ORDER BY block_id, key",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    async fn definition_rows(pool: &SqlitePool) -> Vec<(String, String, String, String)> {
        sqlx::query_as(
            "SELECT space_id, key, value_type, created_at FROM property_definitions \
             ORDER BY space_id, key",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    /// The rename moves the space's rows, the Trash's and the space block's
    /// own included, and its definition with its `created_at`; a block holding
    /// the new key keeps both rows, and another space keeps everything.
    #[tokio::test]
    async fn a_key_rename_projects_the_spaces_rows_and_its_definition() {
        const LIVE: &str = "01HZ0000000000000000000RB1";
        const TRASHED: &str = "01HZ0000000000000000000RB2";
        const HOLDS_BOTH: &str = "01HZ0000000000000000000RB3";
        const ELSEWHERE: &str = "01HZ0000000000000000000RB4";
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        hold(&pool, RENAME_SPACE, &[("project", "own")]).await;
        seed_holder(&pool, LIVE, RENAME_SPACE, None, &[("project", "p1")]).await;
        seed_holder(&pool, TRASHED, RENAME_SPACE, Some(1), &[("project", "p2")]).await;
        let both = [("project", "p3"), ("area", "kept")];
        seed_holder(&pool, HOLDS_BOTH, RENAME_SPACE, None, &both).await;
        seed_holder(&pool, ELSEWHERE, RENAME_OTHER, None, &[("project", "e")]).await;

        let mut conn = pool.acquire().await.unwrap();
        let shown = visible_holders(&mut conn, RENAME_SPACE, "area")
            .await
            .unwrap();
        project_rename_property_key_to_sql(&mut conn, RENAME_SPACE, "project", "area")
            .await
            .unwrap();
        drop(conn);

        assert_eq!(
            shown,
            std::collections::HashSet::from([HOLDS_BOTH.to_owned()]),
            "only the block with a row under the new key shows as holding it"
        );
        let row = |id: &str, key: &str, value: &str| (id.to_owned(), key.to_owned(), value.into());
        assert_eq!(
            text_rows(&pool).await,
            vec![
                row(LIVE, "area", "p1"),
                row(TRASHED, "area", "p2"),
                row(HOLDS_BOTH, "area", "kept"),
                row(HOLDS_BOTH, "project", "p3"),
                row(ELSEWHERE, "project", "e"),
                row(RENAME_SPACE, "area", "own"),
            ],
            "the space's rows moved, the holder of both kept both, the other space untouched"
        );
        let def = |space: &str, key: &str, at: &str| {
            (
                space.to_owned(),
                key.to_owned(),
                "text".to_owned(),
                at.into(),
            )
        };
        assert_eq!(
            definition_rows(&pool).await,
            vec![
                def(RENAME_SPACE, "area", "2026-01-01T00:00:00.000Z"),
                def(RENAME_OTHER, "project", "2026-02-02T00:00:00.000Z"),
            ],
            "the space's definition moved with its created_at; the other space's stayed"
        );
    }

    /// A space that already declares the new key keeps both definitions.
    #[tokio::test]
    async fn a_key_rename_leaves_the_definition_where_the_new_key_is_declared() {
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, 'area', 'number', '2026-03-03T00:00:00.000Z')",
        )
        .bind(RENAME_SPACE)
        .execute(&pool)
        .await
        .unwrap();
        // The other space's `area` is no reason to keep this one's `project`.
        sqlx::query("DELETE FROM property_definitions WHERE space_id = ?")
            .bind(RENAME_OTHER)
            .execute(&pool)
            .await
            .unwrap();

        let mut conn = pool.acquire().await.unwrap();
        project_rename_property_key_to_sql(&mut conn, RENAME_SPACE, "project", "area")
            .await
            .unwrap();
        project_rename_property_key_to_sql(&mut conn, RENAME_OTHER, "project", "area")
            .await
            .unwrap();
        drop(conn);

        let keys: Vec<(String, String)> = definition_rows(&pool)
            .await
            .into_iter()
            .map(|(_, key, value_type, _)| (key, value_type))
            .collect();
        assert_eq!(
            keys,
            vec![
                ("area".to_owned(), "number".to_owned()),
                ("project".to_owned(), "text".to_owned()),
            ],
            "both definitions stay as they were"
        );
    }

    async fn attachment_rows(
        pool: &SqlitePool,
    ) -> Vec<(
        String,
        String,
        String,
        String,
        i64,
        String,
        i64,
        Option<String>,
    )> {
        sqlx::query_as(
            "SELECT id, block_id, mime_type, filename, size_bytes, fs_path, created_at, \
                    content_hash FROM attachments ORDER BY id",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    fn engine_attachment(
        id: &str,
        filename: &str,
        fs_path: &str,
        deleted_at: Option<i64>,
    ) -> crate::loro::engine::EngineAttachment {
        crate::loro::engine::EngineAttachment {
            attachment_id: id.to_owned(),
            fields: crate::loro::engine::AttachmentFields {
                filename: filename.to_owned(),
                mime_type: "text/plain".to_owned(),
                fs_path: fs_path.to_owned(),
                size_bytes: 7,
                created_at: 42,
                content_hash: Some("PEERHASH".to_owned()),
            },
            deleted_at,
        }
    }

    /// An import writes a new entry's row from the engine, renames the row an
    /// entry already has while keeping this device's path and hash, and
    /// deletes the row of a tombstone.
    #[tokio::test]
    async fn attachments_reproject_from_the_engine_and_keep_this_devices_path() {
        const NEW: &str = "01HZ0000000000000000000AT1";
        const HELD: &str = "01HZ0000000000000000000AT2";
        const DELETED: &str = "01HZ0000000000000000000AT3";
        const UNSAFE: &str = "01HZ0000000000000000000AT4";
        let (pool, _dir) = fresh_pool().await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(BLOCK_A)
        .execute(&pool)
        .await
        .unwrap();
        for id in [HELD, DELETED] {
            sqlx::query(
                "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, \
                 fs_path, created_at, content_hash) \
                 VALUES (?, ?, 'image/png', 'old.png', 3, 'attachments/LOCAL', 9, 'LOCALHASH')",
            )
            .bind(id)
            .bind(BLOCK_A)
            .execute(&pool)
            .await
            .unwrap();
        }
        let entries = [
            engine_attachment(NEW, "new.txt", "attachments/PEERNEW", None),
            engine_attachment(HELD, "renamed.txt", "attachments/PEERHELD", None),
            engine_attachment(DELETED, "old.png", "attachments/LOCAL", Some(5)),
            engine_attachment(UNSAFE, "../up.txt", "../../etc/passwd", None),
        ];

        let mut conn = pool.acquire().await.unwrap();
        reproject_attachments_from_engine(&mut conn, BLOCK_A, &entries)
            .await
            .unwrap();
        drop(conn);

        let row = |id: &str, mime: &str, name: &str, size, path: &str, at, hash: &str| {
            (
                id.to_owned(),
                BLOCK_A.to_owned(),
                mime.to_owned(),
                name.to_owned(),
                size,
                path.to_owned(),
                at,
                Some(hash.to_owned()),
            )
        };
        let unsafe_name =
            agaric_core::attachment_filename::sanitize_attachment_filename("../up.txt");
        assert_ne!(
            unsafe_name, "../up.txt",
            "the fixture name is one the sanitiser rewrites"
        );
        assert_eq!(
            attachment_rows(&pool).await,
            vec![
                row(
                    NEW,
                    "text/plain",
                    "new.txt",
                    7,
                    "attachments/PEERNEW",
                    42,
                    "PEERHASH"
                ),
                row(
                    HELD,
                    "image/png",
                    "renamed.txt",
                    3,
                    "attachments/LOCAL",
                    9,
                    "LOCALHASH"
                ),
                row(
                    UNSAFE,
                    "text/plain",
                    &unsafe_name,
                    7,
                    &format!("attachments/{UNSAFE}"),
                    42,
                    "PEERHASH"
                ),
            ],
            "a new row is the engine's, a held row keeps this device's path, hash and the \
             rest, a tombstone's row is gone, and an unsafe name and path are made safe"
        );
    }

    /// A rewrite's value writes replace each row, typed by the space's
    /// definitions, remove one, drop a ref whose target has no row, and skip a
    /// block that is not in the space.
    #[tokio::test]
    async fn value_writes_replace_remove_and_skip_by_space() {
        use agaric_store::op::{PropertyValueFields, PropertyValueWrite};
        const HOLDER: &str = "01HZ0000000000000000000RB1";
        const ELSEWHERE: &str = "01HZ0000000000000000000RB4";
        const GONE: &str = "01HZ0000000000000000000GNE";
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        let held = [
            ("when", "old"),
            ("stage", "a"),
            ("link", "old"),
            ("note", "n"),
        ];
        seed_holder(&pool, HOLDER, RENAME_SPACE, None, &held).await;
        seed_holder(&pool, ELSEWHERE, RENAME_OTHER, None, &[("when", "theirs")]).await;
        hold(&pool, RENAME_SPACE, &[("when", "own")]).await;
        let text = |s: &str| {
            Some(PropertyValueFields {
                value_text: Some(s.to_owned()),
                ..Default::default()
            })
        };
        let write = |block: &str, key: &str, value| PropertyValueWrite {
            block_id: BlockId::from_trusted(block),
            key: key.to_owned(),
            value,
            prior: None,
        };
        let writes = [
            write(HOLDER, "when", text("2026-01-05")),
            write(HOLDER, "stage", None),
            write(HOLDER, "link", text(GONE)),
            write(ELSEWHERE, "when", text("2026-02-02")),
            write(RENAME_SPACE, "when", text("2026-03-03")),
        ];
        let value_types = std::collections::HashMap::from([
            ("when".to_owned(), "date".to_owned()),
            ("link".to_owned(), "ref".to_owned()),
        ]);

        let mut conn = pool.acquire().await.unwrap();
        project_property_value_writes(&mut conn, RENAME_SPACE, &writes, &value_types)
            .await
            .unwrap();
        project_property_value_writes(&mut conn, RENAME_SPACE, &[], &value_types)
            .await
            .expect("no writes is no statement");
        drop(conn);

        let rows: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT block_id, key, value_text, value_date FROM block_properties \
             ORDER BY block_id, key",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let date = |id: &str, d: &str| (id.to_owned(), "when".to_owned(), None, Some(d.to_owned()));
        assert_eq!(
            rows,
            vec![
                (
                    HOLDER.to_owned(),
                    "note".to_owned(),
                    Some("n".to_owned()),
                    None
                ),
                date(HOLDER, "2026-01-05"),
                (
                    ELSEWHERE.to_owned(),
                    "when".to_owned(),
                    Some("theirs".to_owned()),
                    None
                ),
                date(RENAME_SPACE, "2026-03-03"),
            ],
            "the space's writes land typed, the removal and the dangling ref leave no row, \
             an unwritten key stays, and the other space's block is not written"
        );
    }

    /// A list under a key the block's space declares a `ref` keeps the
    /// targets that have a row; under any other key it is kept whole.
    #[tokio::test]
    async fn a_list_under_a_ref_key_keeps_only_the_targets_with_a_row() {
        use agaric_store::op::{PropertyList, PropertyListItem};
        const HOLDER: &str = "01HZ0000000000000000000RL1";
        const NO_ROW: &str = "01HZ0000000000000000000RL9";
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at, multiple) \
             VALUES (?, 'reviewers', 'ref', '2026-01-01T00:00:00.000Z', 1)",
        )
        .bind(RENAME_SPACE)
        .execute(&pool)
        .await
        .unwrap();
        seed_holder(&pool, HOLDER, RENAME_SPACE, None, &[]).await;

        let mut conn = pool.acquire().await.unwrap();
        for key in ["reviewers", "others"] {
            let list = [HOLDER, NO_ROW].map(|id| PropertyListItem::Text(id.to_owned()));
            let payload = SetPropertyPayload {
                value_list: Some(PropertyList(list.to_vec())),
                ..SetPropertyPayload::with_value(
                    BlockId::from_trusted(HOLDER),
                    key.into(),
                    agaric_store::op::PropertyValueFields::default(),
                )
            };
            project_set_property_to_sql(&mut conn, &payload)
                .await
                .unwrap();
        }
        drop(conn);

        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT key, value_list FROM block_properties ORDER BY key")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            rows,
            vec![
                ("others".to_owned(), format!(r#"["{HOLDER}","{NO_ROW}"]"#)),
                ("reviewers".to_owned(), format!(r#"["{HOLDER}"]"#)),
            ]
        );
    }

    /// A date lands where a reprojection puts the engine's string: in
    /// `value_date` under a key the block's space or a built-in declares a
    /// date, and in `value_text` under any other key. Only a parked op reaches
    /// a key declared something else: a write there is refused.
    #[tokio::test]
    async fn a_date_under_a_key_with_no_definition_projects_as_text() {
        const HOLDER: &str = "01HZ0000000000000000000DT1";
        const ELSEWHERE: &str = "01HZ0000000000000000000DT2";
        const CREATED: &str = "01HZ0000000000000000000DT3";
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?1, 'deadline', 'date', '2026-01-01T00:00:00.000Z'), \
                    (?1, 'was', 'text', '2026-01-01T00:00:00.000Z')",
        )
        .bind(RENAME_SPACE)
        .execute(&pool)
        .await
        .unwrap();
        seed_holder(&pool, HOLDER, RENAME_SPACE, None, &[]).await;
        seed_holder(&pool, ELSEWHERE, RENAME_OTHER, None, &[]).await;
        // As a create leaves a block until its commit: its page, no space yet.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, page_id) \
             VALUES (?1, 'content', 'new', ?2, ?2)",
        )
        .bind(CREATED)
        .bind(HOLDER)
        .execute(&pool)
        .await
        .unwrap();

        let mut conn = pool.acquire().await.unwrap();
        for (block, key) in [
            (HOLDER, "deadline"),
            (HOLDER, "when"),
            (HOLDER, "was"),
            (HOLDER, "repeat-until"),
            (ELSEWHERE, "deadline"),
            (CREATED, "deadline"),
            (CREATED, "when"),
            (RENAME_SPACE, "deadline"),
        ] {
            let payload = SetPropertyPayload {
                value_date: Some("2026-03-04".into()),
                ..SetPropertyPayload::with_value(
                    BlockId::from_trusted(block),
                    key.into(),
                    agaric_store::op::PropertyValueFields::default(),
                )
            };
            project_set_property_to_sql(&mut conn, &payload)
                .await
                .unwrap();
        }
        drop(conn);

        let rows: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT block_id, key, value_text, value_date FROM block_properties \
             ORDER BY block_id, key",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let day = || Some("2026-03-04".to_owned());
        let row = |id: &str, key: &str, text, date| (id.to_owned(), key.to_owned(), text, date);
        assert_eq!(
            rows,
            vec![
                row(HOLDER, "deadline", None, day()),
                row(HOLDER, "repeat-until", None, day()),
                row(HOLDER, "was", day(), None),
                row(HOLDER, "when", day(), None),
                row(ELSEWHERE, "deadline", day(), None),
                row(CREATED, "deadline", None, day()),
                row(CREATED, "when", day(), None),
                row(RENAME_SPACE, "deadline", None, day()),
            ],
            "a date is text under a key its block's space does not declare a date"
        );
    }

    /// A ref lands where a reprojection puts the engine's string: in
    /// `value_ref` under a key declared a ref, and as the id in `value_text`
    /// under any other key, where it needs no row for its target.
    #[tokio::test]
    async fn a_ref_under_a_key_not_declared_a_ref_projects_as_text() {
        const HOLDER: &str = "01HZ0000000000000000000RF1";
        const TARGET: &str = "01HZ0000000000000000000RF2";
        const GONE: &str = "01HZ0000000000000000000RF3";
        let (pool, _dir) = fresh_pool().await;
        seed_rename_spaces(&pool).await;
        for (key, value_type) in [("owner", "ref"), ("note", "text"), ("kind", "select")] {
            sqlx::query(
                "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
                 VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')",
            )
            .bind(RENAME_SPACE)
            .bind(key)
            .bind(value_type)
            .execute(&pool)
            .await
            .unwrap();
        }
        seed_holder(&pool, HOLDER, RENAME_SPACE, None, &[]).await;
        seed_holder(&pool, TARGET, RENAME_SPACE, None, &[]).await;

        let mut conn = pool.acquire().await.unwrap();
        for (key, target) in [
            ("owner", TARGET),
            ("link", TARGET),
            ("note", TARGET),
            ("kind", TARGET),
            ("repeat-origin", TARGET),
            ("lost", GONE),
            ("lost-owner", GONE),
        ] {
            if key == "lost-owner" {
                sqlx::query(
                    "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
                     VALUES (?, 'lost-owner', 'ref', '2026-01-01T00:00:00.000Z')",
                )
                .bind(RENAME_SPACE)
                .execute(&mut *conn)
                .await
                .unwrap();
            }
            let payload = SetPropertyPayload {
                value_ref: Some(BlockId::from_trusted(target)),
                ..SetPropertyPayload::with_value(
                    BlockId::from_trusted(HOLDER),
                    key.into(),
                    agaric_store::op::PropertyValueFields::default(),
                )
            };
            project_set_property_to_sql(&mut conn, &payload)
                .await
                .unwrap();
        }
        drop(conn);

        let rows: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT key, value_text, value_ref FROM block_properties \
             WHERE block_id = ? ORDER BY key",
        )
        .bind(HOLDER)
        .fetch_all(&pool)
        .await
        .unwrap();
        let row = |key: &str, text: Option<&str>, target: Option<&str>| {
            (
                key.to_owned(),
                text.map(str::to_owned),
                target.map(str::to_owned),
            )
        };
        assert_eq!(
            rows,
            vec![
                row("kind", Some(TARGET), None),
                row("link", Some(TARGET), None),
                row("lost", Some(GONE), None),
                row("note", Some(TARGET), None),
                row("owner", None, Some(TARGET)),
                row("repeat-origin", Some(TARGET), None),
            ],
            "a ref is the id as text under a key not declared a ref"
        );
    }
}
