use crate::db::{CommandTx, WriteCtx};
use agaric_core::error::ValidationCode;
use agaric_store::op::{BlockPlacement, MoveBlockPayload};
use tracing::instrument;

use super::super::*;

/// Move a block to a new parent at a specific position.
///
/// Validates the block and optional new parent exist, detects cycles via
/// ancestor-walking CTE, appends a `MoveBlock` op, updates `parent_id` and
/// `position` in the `blocks` table, and dispatches background cache tasks.
///
/// # Position contract
///
/// `position` is **NOT unique** among siblings. The canonical sibling
/// ordering is `(position ASC, id ASC)` — `id` (a monotonically increasing
/// ULID) breaks ties when two siblings share a `position`. This function
/// performs **no in-transaction shift / renumber** of the other siblings:
/// it writes only the moved block's `position` verbatim. If a caller needs
/// gap-free or collision-free positions, it must renumber the siblings
/// itself (e.g. via its own pass before/after this call). Reusing an
/// existing sibling's `position` is therefore legal and simply places the
/// moved block adjacent to that sibling, ordered by `id`.
///
/// # Errors
///
/// - [`AppError::InvalidOperation`] — block cannot be its own parent
/// - [`AppError::Validation`] — non-positive position, or cycle detected
/// - [`AppError::NotFound`] — block or new parent does not exist or is deleted
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn move_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
    new_parent_id: Option<BlockId>,
    new_index: i64,
) -> Result<MoveResponse, AppError> {
    // BlockId normalises to uppercase on construction; re-derive owned
    // String form for sqlx binds / format! / the MoveResponse below.
    let block_id = block_id.into_string();
    let new_parent_id = new_parent_id.map(BlockId::into_string);

    // Single IMMEDIATE transaction: validation + op_log + move. BEGIN IMMEDIATE
    // eagerly acquires the write lock, fixing the TOCTOU window between
    // validation and mutation. CommandTx couples commit + post-commit dispatch
    // so a failed commit never leaks the op_record to the materializer.
    //
    // The per-move body now lives in `move_block_in_tx` so the batched
    // `move_blocks_batch_inner` can run N moves inside ONE tx with identical
    // slot/cycle/depth semantics — this wrapper is the single-move arity of it.
    let mut tx = CommandTx::begin_immediate(pool, "move_block").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let response = move_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_id,
        new_parent_id,
        new_index,
    )
    .await?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(response)
}

/// The move target must be live, and must not be a tag: A tag holds
/// the blocks tagged with it, never children of its own, exactly as on the
/// create path (`create_block_in_tx`).
async fn validate_new_parent_in_tx(tx: &mut CommandTx, pid: &str) -> Result<(), AppError> {
    let parent = sqlx::query!(
        "SELECT block_type FROM blocks WHERE id = ? AND deleted_at IS NULL",
        pid
    )
    .fetch_optional(&mut ***tx)
    .await?;
    let Some(parent) = parent else {
        return Err(AppError::NotFound(format!("parent block '{pid}'")));
    };
    if parent.block_type == "tag" {
        return Err(AppError::validation(format!(
            "cannot move a block under tag '{pid}': the tag view is read-only"
        )));
    }
    Ok(())
}

/// Each space has its own synced document, so a move from one to another
/// would change this device's rows and nothing else: the engine would keep the
/// block where it was, and no other device would see the move. The same two
/// resolved spaces the undo of a move compares (`reverse_move_preflight`).
async fn refuse_a_parent_in_another_space(
    tx: &mut CommandTx,
    block_id: &str,
    pid: &str,
) -> Result<(), AppError> {
    use agaric_store::space::resolve_block_space;
    let block_space = resolve_block_space(&mut ***tx, &BlockId::from_trusted(block_id)).await?;
    let parent_space = resolve_block_space(&mut ***tx, &BlockId::from_trusted(pid)).await?;
    if let (Some(block_space), Some(parent_space)) = (block_space, parent_space)
        && block_space != parent_space
    {
        return Err(AppError::validation(format!(
            "cannot move block '{block_id}' under '{pid}': it is in another space"
        )));
    }
    Ok(())
}

/// Validate ONE move against the CURRENT in-tx state WITHOUT mutating
/// anything: self-parent, block liveness, target-parent liveness, cycle, and
/// depth-cap checks — the read-only validation phase extracted verbatim from
/// [`move_block_in_tx`]'s former inline body.
///
/// Extracted so [`move_blocks_batch_inner`] can run a PRE-VALIDATION pass over
/// EVERY move before the first `apply_op_projected` call touches the shared
/// in-memory per-space Loro engine. The engine mutation is NOT transactional:
/// a mid-batch rejection used to roll back SQL + op_log while the engine kept
/// moves `0..k` applied — a silent divergence that later dense-rank
/// reprojections (`reproject_dense_positions` has no `parent_id` filter)
/// wrote back into SQL as phantom sibling order.
///
/// The caller's `BEGIN IMMEDIATE` eagerly acquired the write lock, preventing
/// SQLITE_BUSY_SNAPSHOT and fixing the TOCTOU window between validation and
/// the actual mutation.
async fn validate_move_in_tx(
    tx: &mut CommandTx,
    block_id: &str,
    new_parent_id: Option<&str>,
) -> Result<(), AppError> {
    // Validate block cannot become its own parent (pure-logic check, no DB)
    if let Some(pid) = new_parent_id
        && pid == block_id
    {
        return Err(AppError::InvalidOperation(format!(
            "block '{block_id}' cannot be its own parent"
        )));
    }

    // Validate block exists and is not deleted (TOCTOU-safe)
    let existing = sqlx::query!(
        "SELECT parent_id FROM blocks WHERE id = ? AND deleted_at IS NULL",
        block_id
    )
    .fetch_optional(&mut ***tx)
    .await?;
    let Some(existing) = existing else {
        return Err(AppError::NotFound(format!(
            "block '{block_id}' (not found or deleted)"
        )));
    };

    // Validate new parent is live and can hold children (TOCTOU-safe)
    if let Some(pid) = new_parent_id {
        validate_new_parent_in_tx(tx, pid).await?;
        // A reorder under the parent it already has changes no space.
        if existing.parent_id.as_deref() != Some(pid) {
            refuse_a_parent_in_another_space(tx, block_id, pid).await?;
        }

        // Cycle detection: the SHARED
        // `block_descendants::move_would_cycle` probe — the SAME helper the
        // SQL-only fallback (`apply_move_block_sql_only`) uses, so the two
        // SQL-side paths cannot drift. It walks the new parent's ancestors via
        // `ancestors_cte_standard!()` (depth-100 bound, AGENTS.md invariant #9)
        // and reports whether reparenting `block_id` under `pid` would form a
        // cycle (e.g. moving A under its own grandchild C in a chain A→B→C).
        // The helper returns the boolean only; the rejection is the command
        // path's own (a user-driven move must surface the error, whereas the
        // sync-replay fallback no-op-warns — see the helper docstring).
        if agaric_store::block_descendants::move_would_cycle(&mut ***tx, block_id, pid).await? {
            return Err(AppError::validation_coded(
                ValidationCode::MoveUnderItself,
                "cycle detected",
            ));
        }

        // Depth check: count ancestors of the target parent (its depth from
        // root) and the max descendant depth of the block being moved. The
        // deepest descendant will end up at parent_depth + 1 + subtree_depth.
        //
        // Recursive members bound the walk with `depth < 100`
        // (invariant #9).
        //
        // NOTE: the `path` CTE below is semantically identical to
        // `ancestors_cte_standard!()`.  It cannot be replaced by the macro
        // here because this query also needs a second CTE (`descendants`) that
        // walks in the opposite direction — a combined single-statement round
        // trip.  Splitting into two queries (one per CTE) would require two
        // separate SQL round trips and is not worth the overhead.  The inline
        // form is intentional: this is acceptable per the LOW finding.
        // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants (both the path
        // and descendants recursive arms carry the cap)
        let depths = sqlx::query!(
            r#"WITH RECURSIVE
               path(id, depth) AS (
                 SELECT ?, 0
                 UNION ALL
                 SELECT b.parent_id, p.depth + 1
                 FROM path p JOIN blocks b ON b.id = p.id
                 WHERE b.parent_id IS NOT NULL AND p.depth < 100
               ),
               descendants(id, depth) AS (
                 SELECT ?, 0
                 UNION ALL
                 SELECT b.id, d.depth + 1
                 FROM descendants d JOIN blocks b ON b.parent_id = d.id
                 WHERE b.deleted_at IS NULL AND d.depth < 100
               )
             SELECT
               (SELECT MAX(depth) FROM path) as "parent_depth: i64",
               (SELECT MAX(depth) FROM descendants) as "subtree_depth: i64""#,
            pid,
            block_id
        )
        .fetch_one(&mut ***tx)
        .await?;

        let parent_depth = depths.parent_depth;
        let subtree_depth = depths.subtree_depth;

        if parent_depth + 1 + subtree_depth > MAX_BLOCK_DEPTH {
            return Err(AppError::validation_coded(
                ValidationCode::MoveTooDeep,
                format!("maximum nesting depth of {MAX_BLOCK_DEPTH} exceeded"),
            ));
        }
    }

    Ok(())
}

/// Apply ONE move inside an already-open [`CommandTx`], WITHOUT committing.
///
/// Extracted from [`move_block_inner`] so both the single-move command
/// and the batched [`move_blocks_batch_inner`] share one implementation of the
/// validation + op_log-append + engine-apply + reprojection + cache-recompute
/// pipeline. The caller owns the transaction lifecycle (BEGIN / COMMIT); this
/// helper only appends the op via `enqueue_background` so the caller's single
/// `commit_and_dispatch` drains every enqueued op in FIFO order.
///
/// Called back-to-back within one tx, each invocation reads the state the
/// PREVIOUS move committed in-tx (`apply_op_projected` writes the engine + SQL
/// AND runs the inline count/page-id maintenance synchronously — `chunk = None`).
/// The batch caller (`move_blocks_batch_inner`) relies on this in-tx visibility:
/// each member's destination slot is computed so the N sequential moves settle
/// into ONE contiguous run (Refs #914 / Closes #2305). Any `?` propagation rolls
/// the WHOLE transaction back (nothing moved) because the caller never reaches
/// commit.
///
/// See [`move_block_inner`]'s original inline body for the full rationale on
/// each step; the comments are preserved verbatim below.
#[instrument(skip(tx, state, device_id), err(level = "info"))]
pub(crate) async fn move_block_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: String,
    new_parent_id: Option<String>,
    new_index: i64,
) -> Result<MoveResponse, AppError> {
    // 1. Full read-only validation (self-parent, liveness, cycle, depth) —
    //    extracted to `validate_move_in_tx` so the batch path can PRE-validate
    //    every move before the first engine apply. Runs against the current
    //    in-tx state, so back-to-back calls within one tx validate against the
    //    previous move's committed-in-tx state (#774 semantics preserved).
    validate_move_in_tx(tx, &block_id, new_parent_id.as_deref()).await?;

    // 1b. `new_index` is a 0-based sibling slot. "Move to the top" / "nest
    // as first child" are slot 0; clamp a stray negative.
    let new_index = new_index.max(0);
    // Provisional 1-based dense rank for the optimistic SQL write + response;
    // the materializer reprojects the authoritative ranks from the engine's
    // fractional order shortly after (eventual consistency, as for engine state).
    // Overflow-safe 0-based slot → 1-based provisional rank, capped
    // below the reserved keyset tail marker; reprojection sets the dense rank.
    let provisional_position = agaric_store::pagination::index_to_provisional_position(new_index);

    // 2. Build OpPayload (#400: carries the 0-based `new_index`; `new_position`
    // is a 1-based breadcrumb mirroring it for legacy readers).
    // (#383's NULL_POSITION_SENTINEL rejection is obsolete here: callers supply
    // a 0-based `new_index` slot, not a verbatim position. `provisional_position`
    // is a transient optimistic rank the materializer reprojects, so a caller
    // cannot push a block into the synthetic sentinel tail bucket.)
    let new_parent_block_id = new_parent_id.as_ref().map(|s| BlockId::from_trusted(s));
    // #1257 keep the typed `MoveBlockPayload` so the command path can append it
    // to the op_log; `apply_op_projected` then re-derives the payload from the
    // appended `op_record` to drive the in-tx move. The op-log carries an owned
    // `OpPayload::MoveBlock(move_payload.clone())`.
    let move_payload = MoveBlockPayload {
        block_id: BlockId::from_trusted(&block_id),
        new_parent_id: new_parent_block_id.clone(),
        new_position: provisional_position,
        new_index: Some(new_index),
        prior: live_placement(tx, &block_id).await?,
    };

    // 4. Append to op_log within transaction
    let op_record = op_log::append_local_op_in_tx(
        &mut *tx,
        device_id,
        OpPayload::MoveBlock(move_payload.clone()),
        crate::db::now_ms(),
    )
    .await?;

    // 5. #2344/#2325 route the just-appended `op_record` through the SINGLE
    //    collapsed apply-projection entry point (`apply_op_projected`), IN this
    //    CommandTx, INSTEAD of the direct `apply_move_block_via_loro` call plus
    //    the hand-rolled LOCAL maintenance that used to follow it — the MoveBlock
    //    arm of the apply-path collapse, the FINAL single-op slice. This is
    //    the SAME engine-apply + SQL projection the boot-replay / sync `ApplyOp`
    //    path uses (via `apply_op_tx`'s MoveBlock arm), so the LOCAL and REMOTE
    //    move paths now share one entry point. `apply_op_projected` re-derives the
    //    `MoveBlockPayload` from `op_record.payload` and runs the SAME
    //    `apply_move_block_via_loro` (resolve space → per-space Loro engine apply →
    //    `project_move_block_to_sql` parent_id/position write →
    //    `reproject_dense_positions` of both sibling groups →
    //    `recompute_subtree_inheritance` for the moved subtree), PLUS — via
    //    `PreOpState::Move` in `maintain_pages_cache_counts_after_op` —
    //    ALL of the LOCAL maintenance:
    //      * the shared `rederive_page_and_space_ids` (page_id AND space_id for
    //        the moved subtree),
    //      * the IDENTICAL affected-pages CTE (old owning page ∪ the moved
    //        subtree's page ids ∪ its outbound-target pages) fed to
    //        `recompute_pages_cache_counts_for_pages`, and
    //      * the same-parent reorder early-out (skip ALL count maintenance
    //        when `old_parent_id == new_parent_id`).
    //    The maintain step captures `old_parent_id` / `src_page` PRE-projection
    //    itself, so the former LOCAL captures + `same_parent_reorder` gate are now
    //    redundant and removed. Because `apply_op_projected` passes `chunk = None`
    //    (a "chunk of one"), that maintenance runs INLINE per-op — synchronously,
    //    before this call returns — which preserves the in-tx slot semantics
    //    the batch path (`move_blocks_batch_inner`) relies on. We pass
    //    `advance_cursor = false`: the snapshot pass, not the command, moves the
    //    apply cursor past LOCAL ops (see `apply_op_projected`). The
    //    op-log append above is unchanged, and the
    //    cycle/TOCTOU/depth checks above still gate this user-driven move (the
    //    helper's own cycle probe no-op-warns; the command already surfaced the
    //    error). If the block's space can't be resolved (#2250: `SpaceUnresolved`,
    //    the only remaining sql_only trigger), the helper internally FALLS BACK to
    //    `apply_move_block_sql_only` (provisional rank + `parent_id`), so the row
    //    is never skipped and we never crash — preserving #1323 convergence.
    //    `apply_op_projected` borrows `&op_record` here, BEFORE the
    //    `enqueue_background(op_record)` move below. The returned `ApplyEffects`
    //    is empty for Move (LOCAL move has no cohort to fan out), so it
    //    is discarded. #4390 added `unswept_cohort` to that struct and it stays
    //    empty HERE by construction: it is populated only when the move's
    //    subject arrives already TOMBSTONED by a concurrent cascade, and
    //    `validate_move_in_tx` above refuses a trashed subject outright — that
    //    shape reaches the materializer only as a replayed remote op.
    // Capture the moved block's `page_id` BEFORE the in-tx rederive so
    // we can tell whether this move changes page attribution. The
    // `apply_op_projected` call below re-derives `page_id`/`space_id` for the
    // moved subtree SYNCHRONOUSLY, in-tx (chunk = None), so re-reading `page_id`
    // AFTER it returns yields the post-move value. Read via the non-macro
    // `query_scalar` so no compile-time `.sqlx` entry is needed. `page_id` is a
    // nullable column (`NULL` for a tag / top-level block with no page
    // ancestor); #3886: a `NULL == NULL` pair does NOT count as "same page" for
    // the hint — see `move_same_page_hint`.
    let old_page_id: Option<String> =
        // dynamic-sql: static single-column page_id read; runtime query_scalar so no `.sqlx` entry.
        sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
            .bind(&block_id)
            .fetch_optional(&mut ***tx)
            .await?
            .flatten();

    crate::materializer::apply_op_projected(&mut *tx, &op_record, state, false).await?;

    // Re-read the moved block's `page_id` AFTER the rederive. A
    // move only reparents the root, so every descendant keeps its position
    // relative to its nearest page ancestor: a content block under the moved
    // root resolves to the root's page, and a content block under a NESTED page
    // keeps that nested page's `page_id` (the in-tx
    // `rederive_page_and_space_ids` now stops its cascade at nested-page
    // boundaries — #2906). An unchanged root `page_id` therefore proves the
    // WHOLE moved subtree's `page_id`s are unchanged, so a root-only check is
    // sufficient to treat the move as same-page and the materializer skips the
    // three `page_id`-derived rebuilds (`RebuildPagesCache`,
    // `RebuildPageLinkCache`, `RebuildProjectedAgendaCache`) — see
    // `invalidations_for_op`'s MoveBlock arm. A
    // genuine cross-page reparent (page_id changed, including → NULL) keeps the
    // full conservative set — as does a move within a PAGE-LESS subtree, where
    // `page_id` is NULL at both ends but the `COALESCE(page_id, parent_id, id)`
    // roll-up key still moves.
    //
    // Before #2906 the rederive FLATTENED a nested page's content descendants
    // onto the moved root's page, so a root-only check was NOT sufficient when
    // the subtree dragged a nested page along and this branch additionally
    // required `!subtree_has_nested_page`. Now that the cascade honours page
    // boundaries the flattening is gone, so that carve-out has been removed.
    //
    // `deleted_at` comes back in the SAME round-trip. A `MoveBlock`
    // apply has exactly one way to stamp it — #4112's
    // `sweep_move_under_tombstoned_ancestor`, which sweeps a block that landed
    // LIVE under a TOMBSTONED ancestor into that ancestor's trash cohort,
    // taking the block's whole subtree with it. `validate_move_in_tx` above
    // already proved the subject was `deleted_at IS NULL` going in, so a
    // non-NULL stamp coming out can only be the sweep. A swept move tombstoned
    // live tag holders, so it must not claim the narrowing hint (see
    // `move_same_page_hint`): both `tags_cache.usage_count` and the
    // `page_link_cache` roll-up count only `deleted_at IS NULL` rows.
    let (new_page_id, swept_into_tombstone): (Option<String>, bool) = {
        // dynamic-sql: static two-column page_id/deleted_at read; runtime query_as so no `.sqlx` entry.
        let row: Option<(Option<String>, Option<i64>)> =
            sqlx::query_as::<_, (Option<String>, Option<i64>)>(
                "SELECT page_id, deleted_at FROM blocks WHERE id = ?",
            )
            .bind(&block_id)
            .fetch_optional(&mut ***tx)
            .await?;
        match row {
            Some((page_id, deleted_at)) => (page_id, deleted_at.is_some()),
            None => (None, false),
        }
    };

    // The hint is computed by the dispatch-side
    // `move_same_page_hint`, not inline here — `Some(true)` unlocks the
    // `RebuildPageLinkCache` skip, whose roll-up key is
    // `COALESCE(page_id, parent_id, id)`, so an UNCHANGED-but-NULL `page_id`
    // (a reparent inside a page-less subtree) still moves the key and must NOT
    // take the fast path. Keeping the rule next to the arm that consumes it
    // also means the reconciliation oracle's driver audits the SAME
    // function production calls, rather than a mirror of it.
    let same_page = crate::materializer::move_same_page_hint(
        old_page_id.as_deref(),
        new_page_id.as_deref(),
        swept_into_tombstone,
    );

    // 6. Enqueue the op for background dispatch. The CALLER's single
    //    `commit_and_dispatch` drains every enqueued op in FIFO order (one op
    //    for the single-move path, N for the batch path). #2700: carry the
    //    proven `same_page` hint so the background fan-out can drop the three
    //    `page_id`-derived rebuilds on a same-page move.
    tx.enqueue_move_background(op_record, same_page);

    // 7. Return response. `new_position` is the provisional 1-based dense rank;
    // the frontend uses optimistic local splices and re-reads on navigation.
    Ok(MoveResponse {
        block_id,
        new_parent_id,
        new_position: provisional_position,
    })
}

/// Tauri command: move a block under a new parent at a 0-based sibling slot
/// (#400). `new_index` is an insertion slot among the target parent's other
/// children; slot 0 is "first child" / "top". Delegates to [`move_block_inner`].
///
/// #2468: the response carries the produced op ref(s) (`WithOps` — a
/// flattened, strict superset of the previous `MoveResponse` shape) so the
/// frontend undo stack can address the action by exact ref (`undo_op`).
#[tauri::command]
#[specta::specta]
pub async fn move_block(
    ctx: State<'_, WriteCtx>,
    block_id: String,
    new_parent_id: Option<String>,
    new_index: i64,
) -> Result<WithOps<MoveResponse>, AppError> {
    capture_op_refs(move_block_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_id.into(),
        new_parent_id.map(Into::into),
        new_index,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Where `block_id` sits now, the placement its move records for undo;
/// `None` when it is not live. The slot is counted the way a reverse
/// move places it: among the parent's other live children, `(position, id)`.
pub(crate) async fn live_placement(
    tx: &mut CommandTx,
    block_id: &str,
) -> Result<Option<BlockPlacement>, AppError> {
    let Some(parent_id) = sqlx::query_scalar!(
        "SELECT parent_id FROM blocks WHERE id = ? AND deleted_at IS NULL",
        block_id
    )
    .fetch_optional(&mut ***tx)
    .await?
    else {
        return Ok(None);
    };
    let siblings = ordered_live_children(tx, parent_id.as_deref()).await?;
    Ok(siblings
        .iter()
        .position(|id| id == block_id)
        .map(|index| BlockPlacement {
            parent_id: parent_id.as_deref().map(BlockId::from_trusted),
            index: i64::try_from(index).expect("a Vec index fits in i64"),
        }))
}

/// Pre-batch ordering of the target parent's LIVE children (position ASC, id
/// ASC — the canonical sibling order the engine reprojects to), or of the
/// top-level blocks when `parent_id` is `None`. Read ONCE per batch; every
/// per-member slot is computed against this immutable snapshot. Runtime query
/// (no sqlx macro) so no `.sqlx` cache entry is needed.
pub(crate) async fn ordered_live_children(
    tx: &mut CommandTx,
    parent_id: Option<&str>,
) -> Result<Vec<String>, AppError> {
    // A group `CommandTx::create_block` has yet to re-rank reads out of order.
    tx.flush_creates().await?;
    Ok(match parent_id {
        Some(pid) => {
            // dynamic-sql: static sibling-ordering read; runtime query_scalar so no `.sqlx` entry.
            sqlx::query_scalar::<_, String>(
                "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
                 ORDER BY position ASC, id ASC",
            )
            .bind(pid)
            .fetch_all(&mut ***tx)
            .await?
        }
        None => {
            // dynamic-sql: static sibling-ordering read; runtime query_scalar so no `.sqlx` entry.
            sqlx::query_scalar::<_, String>(
                "SELECT id FROM blocks WHERE parent_id IS NULL AND deleted_at IS NULL \
                 ORDER BY position ASC, id ASC",
            )
            .fetch_all(&mut ***tx)
            .await?
        }
    })
}

/// Destination slot for every member of a batch move, in input order, so the
/// selection lands as ONE contiguous run among `ordered_children`'s NON-selected
/// members at base position `start_index` (Refs #914 / Closes #2305).
///
/// `apply_move_block_to(index)` treats `index` as a LIVE-sibling slot among the
/// OTHER children (moved node excluded). Because the members move one at a time,
/// a not-yet-moved selected member still occupying the group shifts a naive
/// `start_index + k` slot — the bug (interleaved selections landed
/// non-contiguous, e.g. `[A,B,C,D]` move `[A,C]` → B,A,D,C). Instead we pin an
/// ANCHOR (the non-selected child the run lands BEFORE) and send each member to
/// the live-slot immediately before it; stacking them there in selection order
/// builds the contiguous run. Each member's slot is derived up-front from the
/// pre-batch ordering (an immutable snapshot):
///
/// ```text
/// slot_k = p + k + |{ j > k : sel_j is currently a child of the target
///                            parent and positioned before the anchor }|
///
///   * p     non-selected children before the anchor (fixed — never move),
///   * k     the already-placed members sel_0..sel_{k-1} (all now before it),
///   * tail  the not-yet-moved members still in their original pre-anchor
///           slot (sel_k itself excluded).
/// ```
///
/// When the run appends past the last non-selected child (`p == non_selected`)
/// there is no anchor: every member is appended to the end in order (still a
/// contiguous run). A single-block batch reduces to `slot = p` — identical to
/// `move_block` at slot `start_index` (the degenerate case).
fn contiguous_run_slots(
    block_ids: &[BlockId],
    ordered_children: &[String],
    start_index: i64,
) -> Vec<i64> {
    let selected: std::collections::HashSet<&str> = block_ids
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    // Index of each target-group child in the pre-batch ordering. Selected members
    // NOT currently under the target parent (a cross-parent move) are simply absent
    // — they contribute nothing to the anchor arithmetic below, which is correct
    // (they enter the group fresh, after every existing child).
    let orig_index: std::collections::HashMap<&str, usize> = ordered_children
        .iter()
        .enumerate()
        .map(|(i, s)| (s.as_str(), i))
        .collect();
    let non_selected_count = ordered_children
        .iter()
        .filter(|s| !selected.contains(s.as_str()))
        .count();
    // `p` — the run's base position among the non-selected children (clamped).
    let p = usize::try_from(start_index)
        .unwrap_or(usize::MAX)
        .min(non_selected_count);
    // `anchor_pos` — the pre-batch index the run lands BEFORE. When `p` is inside
    // the non-selected children it is the index of the p-th non-selected child;
    // when the run appends past the last non-selected child (`p ==
    // non_selected_count`) there is no anchor, so the "before" boundary is the end
    // of the group. Using `len()` as the sentinel end unifies the two cases: the
    // slot formula below stays CONSECUTIVE for a non-interleaved run (so the
    // engine-less SQL-only fallback — which takes the slot as the position
    // verbatim, no reproject — still lands dense ranks), while an interleaved run
    // gets each member's slot bumped past the not-yet-moved members ahead of it so
    // the engine path settles them into one contiguous run.
    let anchor_pos = if p < non_selected_count {
        ordered_children
            .iter()
            .filter(|s| !selected.contains(s.as_str()))
            .nth(p)
            .and_then(|anchor| orig_index.get(anchor.as_str()).copied())
            .unwrap_or(ordered_children.len())
    } else {
        ordered_children.len()
    };
    (0..block_ids.len())
        .map(|k| {
            // Not-yet-moved members (j > k) still sitting before the anchor boundary.
            let later_before_anchor = ((k + 1)..block_ids.len())
                .filter(|&j| {
                    orig_index
                        .get(block_ids[j].as_str())
                        .is_some_and(|&idx| idx < anchor_pos)
                })
                .count();
            i64::try_from(p)
                .unwrap_or(i64::MAX)
                .saturating_add(i64::try_from(k).unwrap_or(i64::MAX))
                .saturating_add(i64::try_from(later_before_anchor).unwrap_or(i64::MAX))
        })
        .collect()
}

/// Atomically move an ORDERED list of block subtrees under a single new parent,
/// landing them as ONE contiguous run at base position `new_index` among the
/// target parent's non-selected children (contiguous-run semantics per
/// Refs #914 / Closes #2305).
///
/// This is the batched arity of [`move_block_inner`]: instead of the frontend
/// firing N sequential `move_block` IPCs (each its own IMMEDIATE tx + writer-lock
/// window) plus a full page reload, the multi-select drag issues ONE IPC that
/// runs all moves inside ONE BEGIN IMMEDIATE transaction and returns the
/// authoritative per-root parent/position so the frontend reconciles WITHOUT a
/// blind `load()`.
///
/// Semantics mirror `create_blocks_batch`:
///
/// - **One tx, N ops:** each move runs through the shared `move_block_in_tx`
///   helper, which appends one `MoveBlock` op to the op_log (so undo / sync
///   convergence stay per-op — no new "batch move" op type is invented) and
///   drives the same engine-apply + dense-rank reprojection path a single
///   `move_block` uses. A single `commit_and_dispatch` at the end drains every
///   enqueued op in order. Only the destination SLOT each op carries is computed
///   specially (see the loop below) — the wire format is unchanged.
/// - **Contiguous-run placement (Refs #914 / Closes #2305):** the selection lands
///   as one contiguous run, in selection order, among the target parent's
///   NON-selected children — a remove-then-splice outcome. Landing each member at
///   a naive `new_index + k` slot does NOT achieve this when the selection
///   interleaves with non-moved siblings (the bug: `[A,B,C,D]` move `[A,C]` →
///   B,A,D,C instead of the promised contiguous B,D,A,C). The loop below pins an
///   ANCHOR and derives each member's slot so the N sequential engine moves +
///   dense-rank reprojections settle into a contiguous run.
/// - **All-or-nothing:** any per-move rejection (missing block/parent, cycle —
///   target inside a moved subtree — or depth-cap violation) propagates via `?`,
///   which drops the tx before commit and rolls the WHOLE batch back. Nothing
///   moves. The cycle and depth checks are performed per move against the
///   in-tx state, so a target that is a descendant of ANY moved block is caught.
///
/// **Ordering contract:** `block_ids` MUST already be in the desired destination
/// order (the frontend sorts the selection by current document position first).
///
/// **Validation:** empty list → [`AppError::Validation`]; `block_ids.len()` over
/// [`MAX_BATCH_BLOCK_IDS`](agaric_store::pagination::MAX_BATCH_BLOCK_IDS) →
/// [`AppError::Validation`].
///
/// Returns one [`MoveResponse`] per moved root, in input order (1:1 with
/// `block_ids`), carrying its new `parent_id` + provisional `position`.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn move_blocks_batch_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_ids: Vec<BlockId>,
    new_parent_id: Option<BlockId>,
    new_index: i64,
) -> Result<Vec<MoveResponse>, AppError> {
    let mut tx = CommandTx::begin_immediate(pool, "move_blocks_batch").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let responses = move_blocks_batch_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_ids,
        new_parent_id,
        new_index,
    )
    .await?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(responses)
}

/// [`move_blocks_batch_inner`] inside the caller's rollback-armed transaction
/// (MCP `batch`), each move enqueued for the caller's commit.
pub(crate) async fn move_blocks_batch_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_ids: Vec<BlockId>,
    new_parent_id: Option<BlockId>,
    new_index: i64,
) -> Result<Vec<MoveResponse>, AppError> {
    if block_ids.is_empty() {
        return Err(AppError::validation(
            "block_ids list cannot be empty".into(),
        ));
    }
    ensure_batch_within_cap("block_ids", block_ids.len())?;

    let new_parent_id = new_parent_id.map(BlockId::into_string);
    // `new_index` is a 0-based sibling slot; clamp a stray negative once
    // (each per-move call re-clamps its own derived slot defensively).
    let start_index = new_index.max(0);

    // PRE-VALIDATE every move against the CURRENT in-tx state BEFORE the
    // first engine apply. `move_block_in_tx` mutates the SHARED in-memory
    // per-space Loro engine synchronously inside the SQL tx window, and the
    // engine has NO rollback: a mid-batch rejection (cycle / depth / missing
    // block or parent) used to roll back SQL + op_log while the engine kept
    // moves `0..k` — a divergence later reprojections wrote back into SQL as
    // phantom sibling order. Rejecting the whole batch here, before ANY
    // engine mutation, keeps the engine in lockstep with the rolled-back tx.
    //
    // This pre-pass is equivalent to the per-iteration checks the apply loop
    // below still runs (the contiguous-run slot arithmetic changes only the
    // destination index, never the validation): every batch member moves under
    // the SAME target parent, and a
    // successful earlier move never alters the target's ancestor chain (a
    // member ON that chain fails the cycle probe here first) nor deepens
    // another member's subtree — so a batch that passes this pass cannot be
    // rejected mid-loop. The one asymmetry is deliberately conservative: a
    // batch member nested inside ANOTHER member's subtree gets no
    // depth-cap credit for that member moving out first (the frontend only
    // ever sends selection ROOTS, so members are never nested in practice).
    for id in &block_ids {
        validate_move_in_tx(tx, id.as_str(), new_parent_id.as_deref()).await?;
    }

    // #2305 (Refs #914 / Closes #2305): CONTIGUOUS-RUN placement. Land the whole
    // selection as one run, in selection order, among the target parent's
    // NON-selected children, at base position `start_index` (0-based, counted over
    // the non-selected siblings). We still append one `move_block` op per block
    // (wire format unchanged, undo/sync stay per-op) and drive the shared per-op
    // engine-apply + dense-rank reproject pipeline — ONLY the destination slot each
    // op carries changes, and `contiguous_run_slots` derives those up-front from
    // the pre-batch sibling ordering.
    let ordered_children = ordered_live_children(tx, new_parent_id.as_deref()).await?;
    let slots = contiguous_run_slots(&block_ids, &ordered_children, start_index);

    let mut responses = Vec::with_capacity(block_ids.len());
    for (id, slot) in block_ids.iter().zip(slots) {
        let response = move_block_in_tx(
            tx,
            state,
            device_id,
            id.clone().into_string(),
            new_parent_id.clone(),
            slot,
        )
        .await?;
        responses.push(response);
    }
    Ok(responses)
}

/// Tauri command: batched intra-page reorder/reparent (#2274). See
/// [`move_blocks_batch_inner`]. `block_ids` are moved, in the given order, under
/// `new_parent_id` (a real block id, or `None` for top-level) as ONE contiguous
/// run at base position `new_index` (0-based, counted over the target parent's
/// non-selected children — Refs #914 / Closes #2305).
///
/// #5140: the response carries the produced op refs (`WithOps`, one per
/// moved root in input order) — see [`move_block`].
#[tauri::command]
#[specta::specta]
pub async fn move_blocks_batch(
    ctx: State<'_, WriteCtx>,
    block_ids: Vec<String>,
    new_parent_id: Option<String>,
    new_index: i64,
) -> Result<WithOps<MovedBlocks>, AppError> {
    capture_op_refs(async {
        move_blocks_batch_inner(
            ctx.pool(),
            ctx.device_id(),
            ctx.materializer(),
            block_ids.into_iter().map(Into::into).collect(),
            new_parent_id.map(Into::into),
            new_index,
        )
        .await
        .map(|moves| MovedBlocks { moves })
    })
    .await
    .map_err(sanitize_internal_error)
}
