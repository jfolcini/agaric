//! SQL-only apply fallbacks (`apply_*_sql_only`): the projection
//! path used when the Loro engine is unavailable / space unresolved.

use super::*;

/// SQL-only CreateBlock fallback.
///
/// The row INSERT is routed through the shared
/// [`crate::loro::projection::project_create_block_to_sql`] projection — the
/// same fn the engine arm calls — so the INSERT *shape* (column list, `page_id`
/// stamping, `OR IGNORE`) cannot drift between the two arms. We
/// synthesize the engine's read-back [`crate::loro::engine::BlockSnapshot`]
/// from the [`CreateBlockPayload`], reproducing the engine-less position
/// formula exactly: `p.position.or_else(|| p.index.map(index_to_provisional_position))`.
///
/// **`position` is a documented divergence from the engine arm, not a value
/// this convergence equalizes**. The engine arm runs
/// `reproject_dense_positions` AFTER the projection to re-rank the whole sibling
/// group into a dense 1-based order over the engine's fractional tree; this
/// engine-less fallback has no such tree and writes only the *provisional*
/// rank (`index + 1`, capped). For an index-only insert into a populated
/// sibling set the two legitimately differ. The shared projection converges
/// the INSERT shape, not the position value — see `create_edit_convergence_tests.rs`, which pins
/// this gap rather than masking it.
///
/// **`position == None` (both `position` and `index` absent).** The engine
/// `BlockSnapshot` carries `position: i64` (the engine read-back is always a
/// concrete rank), so it cannot represent a SQL NULL in that corner. This
/// both-`None` case IS reachable in production: the
/// canonical create path `domain::block_ops::create_block_in_tx` records the
/// resolved slot for an append under a parent but leaves a top-level
/// append's `index` at `None`, so a top-level create routed to this fallback on
/// a space-unresolved / engine-uninit miss hits it. We map it to `i64::MAX`
/// (the engine arm appends through the slot path, `apply_create_block_at(…,
/// usize::MAX)`, and stamps no position at all). Writing `i64::MAX` instead of
/// SQL NULL is **behavior-preserving**:
/// the pagination layer defines `NULL_POSITION_SENTINEL == i64::MAX` and
/// substitutes NULL → i64::MAX for every keyset/order comparison, and the
/// next-provisional-position scan
/// (`WHERE position < 9223372036854775807`) excludes both NULL and i64::MAX
/// identically — so a NULL row and an i64::MAX row sort and aggregate the same.
/// No production code discriminates `position IS NULL` from the sentinel.
pub async fn apply_create_block_sql_only(
    conn: &mut sqlx::SqliteConnection,
    p: CreateBlockPayload,
) -> Result<(), AppError> {
    use crate::loro::engine::BlockSnapshot;

    let parent_id_str = p.parent_id.as_ref().map(|id| id.as_str().to_owned());
    // A new-scheme op carries a 0-based `index` and no legacy `position`;
    // fall back to a 1-based provisional position for this engine-less path.
    // See the doc comment on the reproject gap and on the both-`None`
    // corner (reachable: a top-level append).
    let position = p
        .position
        .or_else(|| {
            p.index
                .map(agaric_store::pagination::index_to_provisional_position)
        })
        .unwrap_or(i64::MAX);
    // Synthesize the engine's read-back snapshot. `project_create_block_to_sql`
    // derives `page_id` from `snapshot.block_type == "page"` and binds
    // every column from these fields (page_id stamping included).
    let snapshot = BlockSnapshot {
        block_id: p.block_id.as_str().to_owned(),
        block_type: p.block_type.clone(),
        content: p.content.clone(),
        parent_id: parent_id_str.clone(),
        position,
        space: None,
    };
    crate::loro::projection::project_create_block_to_sql(conn, &snapshot).await?;
    // Tag inheritance stays OUTSIDE the projection and is called after it,
    // exactly as before (and mirroring the engine arm).
    let parent_str = parent_id_str.as_deref();
    tag_inheritance::inherit_parent_tags(&mut *conn, p.block_id.as_str(), parent_str).await?;
    Ok(())
}

/// SQL-only EditBlock fallback.
///
/// Routes the content UPDATE through the shared
/// [`crate::loro::projection::project_edit_block_to_sql`] projection — the same
/// fn the engine arm calls — so the UPDATE *shape* (`SET content = ? WHERE id =
/// ?`, with no `deleted_at` filter) cannot drift between arms. We synthesize the
/// engine's read-back [`crate::loro::engine::BlockSnapshot`] from the
/// [`EditBlockPayload`], with `content = p.to_text`.
///
/// The projection reads `snapshot.content` and `snapshot.block_id` only — the
/// other snapshot fields are unused by an EditBlock projection, so we fill them
/// with inert placeholders. In the engine arm `snapshot.content` is the engine's
/// post-merge read-back, which equals `to_text` in the single-author case and
/// is the CRDT-merged result under concurrency; this engine-less fallback has
/// no merge, so `to_text` IS the content.
pub async fn apply_edit_block_sql_only(
    conn: &mut sqlx::SqliteConnection,
    p: EditBlockPayload,
) -> Result<(), AppError> {
    use crate::loro::engine::BlockSnapshot;

    let snapshot = BlockSnapshot {
        block_id: p.block_id.as_str().to_owned(),
        // Unused by `project_edit_block_to_sql` (it binds only `content` +
        // `block_id`); inert placeholders.
        block_type: String::new(),
        content: p.to_text.clone(),
        parent_id: None,
        position: 0,
        space: None,
    };
    crate::loro::projection::project_edit_block_to_sql(conn, &snapshot).await?;
    Ok(())
}

/// SQL-only MoveBlock fallback.
///
/// The `parent_id` / `position` write is routed through the
/// shared [`crate::loro::projection::project_move_block_to_sql`] projection —
/// the same fn the engine arm calls — so the `UPDATE blocks SET parent_id = ?,
/// position = ? WHERE id = ?` shape cannot drift between the two arms. We
/// synthesize the engine's read-back [`crate::loro::engine::BlockSnapshot`]
/// from the [`MoveBlockPayload`] (`project_move_block_to_sql` reads only
/// `block_id` / `parent_id` / `position`; the other snapshot fields are
/// placeholders it never touches).
///
/// **`position` is a documented divergence from the engine arm, not a value
/// this convergence equalizes**. The engine arm runs
/// `reproject_dense_positions` AFTER the projection on BOTH the source and the
/// target parent's sibling group, re-ranking them into a dense 1-based order
/// over the engine's fractional tree; this engine-less fallback has no such
/// tree and writes only the *provisional* rank (`new_index + 1`, capped, or
/// the legacy `new_position`). For a cross-parent move into a populated
/// sibling set the two legitimately differ. The shared projection converges the UPDATE shape,
/// not the position value — see `move_convergence_tests.rs`, which pins this
/// gap rather than masking it.
///
/// **Cycle probe.** The defensive cycle check — a malformed/replayed op
/// could install a `parent_id` cycle that saturates every recursive CTE walk
/// at the depth-100 bound — uses the SHARED
/// [`agaric_store::block_descendants::move_would_cycle`] helper, the SAME probe
/// `move_block_inner` (the command path) uses, so the two SQL-side paths
/// cannot drift. The rejection still differs by design: the command path errs,
/// this sync-replay fallback no-op-warns (aborting would wedge inbound sync;
/// dropping a self-evidently invalid move is recoverable).
pub async fn apply_move_block_sql_only(
    conn: &mut sqlx::SqliteConnection,
    p: MoveBlockPayload,
) -> Result<Vec<String>, AppError> {
    use crate::loro::engine::BlockSnapshot;

    let new_parent_str = p.new_parent_id.as_ref().map(|id| id.as_str().to_owned());
    let block_id_str = p.block_id.as_str();

    // Shared cycle probe (see helper docstring). No-op-warn (not
    // error) on this sync-replay fallback arm.
    if let Some(parent) = new_parent_str.as_deref()
        && agaric_store::block_descendants::move_would_cycle(&mut *conn, block_id_str, parent)
            .await?
    {
        tracing::warn!(
            block_id = %block_id_str,
            new_parent_id = %parent,
            "apply_move_block_sql_only: move would create a parent_id cycle \
             (new parent is the block itself or one of its descendants); \
             skipping the UPDATE (#383)"
        );
        return Ok(Vec::new());
    }

    // Prefer the new-scheme 0-based `new_index` (as a 1-based position)
    // on this engine-less (test-only) path; else the legacy `new_position`.
    let position = p.new_index.map_or(
        p.new_position,
        agaric_store::pagination::index_to_provisional_position,
    );
    // Synthesize the engine's read-back snapshot. `project_move_block_to_sql`
    // binds only `block_id` / `parent_id` / `position`; `block_type` / `content`
    // are inert placeholders it never reads.
    let snapshot = BlockSnapshot {
        block_id: block_id_str.to_owned(),
        block_type: String::new(),
        content: String::new(),
        parent_id: new_parent_str.clone(),
        position,
        space: None,
    };
    crate::loro::projection::project_move_block_to_sql(conn, &snapshot).await?;
    let trashed = sweep_move_under_tombstoned_ancestor(&mut *conn, block_id_str).await?;
    if trashed.is_empty() {
        tag_inheritance::recompute_subtree_inheritance(&mut *conn, p.block_id.as_str()).await?;
    }
    Ok(trashed)
}

/// Put a live block that was moved under a deleted one in the Trash with it.
/// Returns what went there.
async fn sweep_move_under_tombstoned_ancestor(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<Vec<String>, AppError> {
    let live = sqlx::query_scalar!(
        r#"SELECT 1 AS "one!: i64" FROM blocks WHERE id = ? AND deleted_at IS NULL"#,
        block_id
    )
    .fetch_optional(&mut *conn)
    .await?;
    if live.is_none() {
        return Ok(Vec::new());
    }
    let Some((_, ancestor_ts)) =
        agaric_store::block_descendants::nearest_tombstoned_ancestor(&mut *conn, block_id).await?
    else {
        return Ok(Vec::new());
    };
    let trashed =
        crate::loro::projection::project_delete_block_to_sql(&mut *conn, block_id, ancestor_ts)
            .await?;
    tag_inheritance::remove_subtree_inherited(&mut *conn, block_id).await?;
    Ok(trashed)
}
