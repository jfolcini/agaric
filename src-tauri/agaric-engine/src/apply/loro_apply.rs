//! Engine-routed apply handlers (`apply_*_via_loro`) plus the SQL
//! purge cascade. Each fn applies an op through the per-space Loro
//! engine then projects the result to SQL.

use super::*;
use crate::loro::engine::{BlockWrite, LoroEngine};
/// The doc an op on `block_id` routes to: the block's space, or — for a
/// registered space block, which carries no `space_id` of its own — the
/// space's own doc, where the block travels to peers. A tombstoned
/// space block still resolves, so its `RestoreBlock` reaches the doc too.
/// Any other tombstoned block resolves with `in_trash` alone.
pub async fn resolve_doc_space(
    conn: &mut sqlx::SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
    block_id: &agaric_core::ulid::BlockId,
    in_trash: bool,
) -> Result<Option<agaric_store::space::SpaceId>, AppError> {
    if let Some(space) = resolve_op_space(&mut *conn, block_id, in_trash).await? {
        return Ok(Some(doc_with(registry, block_id, None, space)));
    }
    let id = block_id.as_str();
    let registered =
        sqlx::query_scalar!(r#"SELECT id AS "id!: String" FROM spaces WHERE id = ?"#, id)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(registered.map(|s| agaric_store::space::SpaceId::from_trusted(&s)))
}

/// `space`'s doc, or the one that holds `block_id` when that one does not: a
/// pull cut off after the doc of the space a page moved to files the page's
/// blocks there, and one this device had put on it is still in the old doc.
/// With `parent`, the doc is to hold both.
pub fn doc_with(
    registry: &crate::loro::registry::LoroEngineRegistry,
    block_id: &agaric_core::ulid::BlockId,
    parent: Option<&agaric_core::ulid::BlockId>,
    space: agaric_store::space::SpaceId,
) -> agaric_store::space::SpaceId {
    let mut holders = registry.spaces_containing(block_id.as_str());
    if let Some(parent) = parent {
        let with_parent = registry.spaces_containing(parent.as_str());
        holders.retain(|holder| with_parent.contains(holder));
    }
    if holders.contains(&space) {
        return space;
    }
    holders.into_iter().next().unwrap_or(space)
}

/// `block_id`'s text in the doc an edit of it is diffed against, or `None`
/// when no doc holds the block and the edit goes to SQL only.
///
/// A sync import reaches the doc before it takes the writer lock to project,
/// so in that gap this text holds a peer's edit the `blocks` row does not.
/// The engine lock is released on return, so an import landing before the
/// edit's own apply is still overwritten: the gap is narrowed, not closed,
/// and has not been seen.
pub async fn engine_block_content(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    block_id: &agaric_core::ulid::BlockId,
) -> Result<Option<String>, AppError> {
    let Some(space_id) = resolve_doc_space(&mut *conn, &state.registry, block_id, false).await?
    else {
        return Ok(None);
    };
    state.registry.with_engine(&space_id, device_id, |engine| {
        engine.read_block_content(block_id.as_str())
    })?
}

/// [`agaric_store::space::resolve_block_space`], which skips tombstones. With
/// `in_trash` a tombstoned row resolves through its own `space_id`: an undo
/// also changes a block in the Trash, and on boot replay SQL already holds the
/// ops after this one, so the tombstone may come from a later op.
async fn resolve_op_space(
    conn: &mut sqlx::SqliteConnection,
    block_id: &agaric_core::ulid::BlockId,
    in_trash: bool,
) -> Result<Option<agaric_store::space::SpaceId>, AppError> {
    let space = agaric_store::space::resolve_block_space(&mut *conn, block_id).await?;
    if space.is_some() || !in_trash {
        return Ok(space);
    }
    agaric_store::space::resolve_soft_deleted_block_space(&mut *conn, block_id).await
}

/// Apply CreateBlock through the engine then project to SQL.
///
/// 1. Resolves the block's space (parent_id-based for content blocks;
///    self-id for pages).
/// 2. Acquires the per-space [`crate::loro::engine::LoroEngine`] via
///    the registry.
/// 3. Applies `apply_create_block` to the engine.
/// 4. Reads back the engine's `BlockSnapshot` for the freshly-created
///    block.
/// 5. Drops the engine guard (the per-space guard is `!Send` so it
///    cannot cross an `.await`).
/// 6. Projects the snapshot into SQL via
///    [`crate::loro::projection::project_create_block_to_sql`].
/// 7. Calls `tag_inheritance::inherit_parent_tags`, so derived tag
///    rows stay correct.
///
/// ## Atomic semantics
///
/// The SQL projection runs in the caller's transaction, so a
/// projection failure rolls back atomically with the rest of the
/// `apply_op_tx` work (cursor advance, etc.). The engine's apply is
/// NOT rolled back automatically.
///
/// ## Space resolution
///
/// For a `CreateBlock`, the `parent_id` is the resolution anchor when
/// present (content blocks descend from a page); otherwise the
/// block's own id is used (page-create with no parent).
///
/// ## Fallback modes
///
/// The engine path falls back to a SQL-only path
/// (`apply_*_sql_only` below) when:
/// - Space cannot be resolved (orphan block, no `space` ancestor,
///   pre-spaces row, fresh page-create with no `SetProperty(space)`
///   yet) — `SqlOnlyFallbackReason::SpaceUnresolved`.
/// - The resolved space's engine tree is missing the block (or a
///   `MoveBlock`'s target parent) — `SqlOnlyFallbackReason::EngineMissingTarget`.
///
/// There is no "engine uninitialised" arm: `state: &LoroState` is a
/// required parameter on every `apply_*_via_loro` fn, built once
/// in production at the top of `crate::run` and threaded down explicitly
/// — not an optional process-global that test scaffolding could forget
/// to install. See [`super::sql_only_fallback`] for the full accounting.
///
/// In production both arms are unreachable on a well-formed, FULLY
/// RECONCILED op log: space resolution succeeds on every well-formed op,
/// and once every op has reached its engine every target block is present
/// in its space's tree. `EngineMissingTarget` is not
/// dead code, though — its real triggers are the reconciliation
/// window (SQL has the row, the engine tree has not caught up yet) and
/// cross-space moves, which a single-space engine mutation cannot
/// represent; see [`super::sql_only_fallback`]'s module docs. Both stay
/// soft: SQL is authoritative, and boot replay re-applies only
/// the ops after the last snapshot pass, so the engine keeps its old state;
/// the integrity check reports the gap.
///
/// The SQL-only fallback also exists so that
/// materializer / recovery / sync_daemon tests can thread synthetic
/// bare-block ops through `apply_op` without a registered space.
/// `chunk`: when `Some`, the re-rank of the block's sibling group is left to
/// the caller's `ChunkAccumulator::flush`, which reads the group's
/// order from the engine then. When `None` the group is re-ranked here.
pub async fn apply_create_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &CreateBlockPayload,
    chunk: Option<&mut super::ChunkAccumulator>,
    // The op is a replayed one (`ApplyMode::replay`), so SQL already holds the
    // ops after it.
    replay: bool,
    // The EXPLICIT boot-replay reprojection-deferral sink. `Some` only on
    // the boot-replay path (`ApplyMode::ReplaySuppressed`); `None` (every other
    // caller) reprojects inline. Replaces the retired ambient boot-replay
    // suppression global on `LoroState`.
    replay_dirty: Option<&super::ReplayDirtyParents>,
) -> Result<(), AppError> {
    use crate::loro::engine::BlockSnapshot;
    use crate::loro::projection;
    use agaric_core::ulid::BlockId;

    // Resolve space via parent_id (or self for a page-create that
    // has no parent).  Fall back to SQL-only on any resolve miss.
    let resolution_anchor: BlockId = match &p.parent_id {
        Some(parent) => parent.clone(),
        None => p.block_id.clone(),
    };
    let Some(space_id) = resolve_op_space(&mut *conn, &resolution_anchor, replay).await? else {
        // A new page or tag root has no row to resolve from until this create
        // projects it; the `SetProperty(space)` its command appends next
        // hydrates it, so it is not counted: else every page create would
        // read as a miss.
        if p.parent_id.is_some() || !matches!(p.block_type.as_str(), "page" | "tag") {
            super::sql_only_fallback::record(
                "create_block",
                super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
            );
        }
        return apply_create_block_sql_only(conn, p.clone()).await;
    };
    let space_id = doc_with(&state.registry, &resolution_anchor, None, space_id);

    // A deferred re-rank reads the group at its flush: reading it per create
    // is what makes N creates into one group quadratic.
    let reproject_now = chunk.is_none() && replay_dirty.is_none();

    // Acquire engine guard, apply, read-back, drop guard.  The guard
    // is `!Send` so it cannot live across an `.await` — we keep all
    // engine work inside this sync block. `None` requests the SQL-only
    // fallback (handled after the scope closes, since an `.await` cannot
    // cross the guard).
    //
    // Reconciliation: if this create has a parent but that
    // parent is absent from the resolved space's engine tree — because the
    // parent was projected SQL-only during a no-space window (e.g. a page
    // created before its `SetProperty(space)`) and so never entered the engine
    // — `apply_create_block` would silently drop the child to the engine root
    // (parent → None), diverging from SQL. Defer to the authoritative SQL
    // projection instead; the engine stays without the child, which the
    // integrity check reports. (No parent ⇒ a
    // top-level create, which needs no parent lookup.)
    let create_result: Option<(BlockSnapshot, Vec<String>)> = {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        let parent = p.parent_id.as_ref().map(agaric_core::ulid::BlockId::as_str);
        let parent_absent = match parent {
            Some(pid) => engine.read_block(pid)?.is_none(),
            None => false,
        };
        if parent_absent {
            None
        } else {
            engine.apply_create_payload(p, parent)?;
            let snap_opt = engine.read_block(p.block_id.as_str())?;
            // Authoritative sibling order for the dense-rank reprojection.
            let siblings = if reproject_now {
                engine.children_ordered_block_ids(parent)?
            } else {
                Vec::new()
            };
            drop(guard);
            let snap = snap_opt.ok_or_else(|| {
                AppError::validation(format!(
                    "apply_create_block_via_loro: engine read_block returned None \
                     immediately after apply_create_block for {}",
                    p.block_id.as_str()
                ))
            })?;
            Some((snap, siblings))
        }
    };
    let Some((snapshot, siblings)) = create_result else {
        super::sql_only_fallback::record(
            "create_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::EngineMissingTarget,
        );
        return apply_create_block_sql_only(conn, p.clone()).await;
    };

    // Project the engine's post-apply state into SQL, then reproject the whole
    // sibling group to dense 1-based positions matching the tree order.
    projection::project_create_block_to_sql(conn, &snapshot).await?;
    let parent_key = p.parent_id.as_ref().map(agaric_core::ulid::BlockId::as_str);
    if let Some(acc) = chunk {
        acc.record_reproject(space_id.as_str().to_owned(), parent_key.map(str::to_owned));
    } else if let Some(dirty) = replay_dirty {
        // Boot replay re-ranks each recorded group once, from the
        // engine's final state, when it ends.
        dirty.record(space_id.as_str(), parent_key);
    } else {
        projection::reproject_dense_positions(conn, &siblings).await?;
    }

    // Tag inheritance — derived tag rows for the new block.
    tag_inheritance::inherit_parent_tags(&mut *conn, p.block_id.as_str(), parent_key).await?;
    Ok(())
}

/// Apply EditBlock through the engine then project to SQL.
///
/// Same shape as [`apply_create_block_via_loro`]: resolve space, take
/// the engine guard inside a sync scope, apply
/// `apply_edit_via_diff_splice`, read the post-apply snapshot, drop
/// the guard, project. Edit ops carry no `parent_id`, so the
/// resolution anchor is the `block_id` itself (which already has a
/// `parent_id` row in `blocks` — the resolution walks up from there).
pub async fn apply_edit_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &EditBlockPayload,
    replay: bool,
) -> Result<(), AppError> {
    use crate::loro::engine::BlockSnapshot;
    use crate::loro::projection;

    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, replay).await?
    else {
        super::sql_only_fallback::record(
            "edit_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_edit_block_sql_only(conn, p.clone()).await;
    };

    // Reconciliation: if the block is absent from this space's
    // engine tree (projected SQL-only during a no-space window),
    // `apply_edit_via_diff_splice` would error. Fall back to the authoritative
    // SQL projection (`None` below); the integrity check reports the block
    // missing from the engine.
    let snapshot: Option<BlockSnapshot> = {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        if engine.read_block(p.block_id.as_str())?.is_none() {
            None
        } else {
            engine.apply_edit_via_diff_splice(p.block_id.as_str(), &p.to_text)?;
            let snap_opt = engine.read_block(p.block_id.as_str())?;
            drop(guard);
            Some(snap_opt.ok_or_else(|| {
                AppError::validation(format!(
                    "apply_edit_block_via_loro: engine read_block returned None for {} \
                     (the block must exist for an EditBlock op to make sense)",
                    p.block_id.as_str()
                ))
            })?)
        }
    };
    let Some(snapshot) = snapshot else {
        super::sql_only_fallback::record(
            "edit_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::EngineMissingTarget,
        );
        return apply_edit_block_sql_only(conn, p.clone()).await;
    };

    projection::project_edit_block_to_sql(conn, &snapshot).await?;
    Ok(())
}

/// Apply SetProperty through the engine then project to SQL.
///
/// Same shape as the per-block helpers: resolve space via the block's
/// id, take the engine guard, apply, drop, project. The engine apply
/// flattens all property values to a single string; the SQL projection
/// reads the typed-shape fields straight off the payload (the engine's
/// post-apply state for the typed fields equals the payload's fields
/// by construction, so this is correct — see the projection helper's
/// docstring). An unresolvable space falls back to the SQL-only
/// path. `replayed_at` is the op's `created_at` on boot replay, `None`
/// elsewhere.
pub async fn apply_set_property_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &SetPropertyPayload,
    replayed_at: Option<i64>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let replay = replayed_at.is_some();

    // `SetProperty(space)` is the moment a page (and its whole block
    // subtree) acquires a space. Those blocks were created during the no-space
    // window and projected SQL-only, so they are absent from every engine. We
    // ALWAYS project the space assignment to SQL first — the projection is
    // idempotent and carries the registered-space guard plus the
    // page-group `blocks.space_id` fan-out (or a NULL clear) — and THEN, if the
    // block now resolves to a space, hydrate its subtree into that space's
    // engine so subsequent ops on those blocks take the live engine path
    // instead of the `EngineMissingTarget` fallback. Re-resolving from the
    // freshly-written `blocks.space_id` naturally skips hydration when the
    // projection skipped an unregistered space or when the value cleared
    // the space (→ NULL). Handling `space` here (before the resolve gate below)
    // is required: pre-projection the page's `space_id` is still NULL, so
    // `resolve_block_space` would return `None` and the op would take a
    // (legitimate but now avoidable) SpaceUnresolved fallback.
    if p.key == agaric_store::op::SPACE_PROPERTY_KEY {
        projection::project_set_property_to_sql(conn, p).await?;
        if let Some(new_space) = resolve_op_space(&mut *conn, &p.block_id, true).await? {
            // A GENUINE reassignment — the block was already a member of a
            // DIFFERENT registered space — must PRUNE its whole subtree from the
            // OLD space's per-space LoroDoc before hydrating into the new one.
            // Otherwise the subtree stays durably a member of BOTH docs (both are
            // persisted as `loro_doc_state` snapshots): a peer importing the OLD
            // doc re-stamps the old `space_id` onto the moved blocks and
            // overwrites their content/parent_id/position from the stale copy
            // (projection.rs stamps `space_id` for every changed block), so
            // membership flip-flops and pre-move state resurrects.
            // `engine.apply_purge_block` records a deterministic subtree delete
            // into the OLD doc (seed + descendants; tree nodes + property/tag map
            // entries) and commits it, so every peer that applies OR imports this
            // op converges to "these blocks live only in the new space" — the
            // same convergence contract as a normal PurgeBlock.
            //
            // Gate: only a doc other than the new one that holds the block. A
            // first-time assignment (no doc has it) or a same-space no-op
            // prunes nothing. The docs answer and not the rows: on boot replay
            // SQL already holds the later ops, and between two pulls a block
            // another device moved can be in its old doc and its new one.
            //
            // The prune calls the engine method DIRECTLY, not
            // `apply_purge_block_via_loro` (which additionally runs the SQL
            // purge cascade): the SQL rows must SURVIVE — they now belong to
            // the new space — so only the OLD doc's CRDT membership is removed.
            move_into_space_doc(conn, state, device_id, p, &new_space, replayed_at).await?;
        }
        return Ok(());
    }

    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, replay).await?
    else {
        // `is_space` is the op that registers the space, so its block cannot
        // resolve before this op projects it; `create_space` seeds the block
        // into its doc right after. Not counted, as a new page's create is not.
        if p.key != "is_space" {
            super::sql_only_fallback::record(
                "set_property",
                super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
            );
        }
        return apply_set_property_sql_only(conn, p.clone()).await;
    };

    // Reconciliation: if the block is absent from this space's
    // engine tree — projected SQL-only during a no-space window and never
    // reconciled into the engine, or a cross-space case — `apply_set_property_typed`
    // would error.
    // (The create-then-`SetProperty(space)` case is handled by the space
    // branch above, which hydrates the subtree.) Fall back to the authoritative
    // payload-keyed SQL projection; the integrity check reports the block
    // missing from the engine.
    // Mirrors the block-absent guard in `apply_edit_block_via_loro` /
    // `apply_delete_block_via_loro` (same `EngineMissingTarget` reason, same
    // `record` call, same sql_only path).
    let engine_applied = {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        if engine.read_block(p.block_id.as_str())?.is_none() {
            false
        } else {
            // Store the value with its native type so the engine is
            // type-lossless (`value_num`→`Num`, `value_bool`→`Bool`); text/date/ref
            // are all strings, disambiguated at the SQL projection by
            // `property_definitions.value_type`. No typed field set ⇒ explicit
            // clear (`Null`). The typed SQL columns are still written from the
            // payload directly by `project_set_property_to_sql` below.
            let value = crate::loro::engine::PropertyValue::from(p);
            engine.apply_set_property_typed(p.block_id.as_str(), &p.key, &value)?;
            drop(guard);
            true
        }
    };
    if !engine_applied {
        super::sql_only_fallback::record(
            "set_property",
            super::sql_only_fallback::SqlOnlyFallbackReason::EngineMissingTarget,
        );
        return apply_set_property_sql_only(conn, p.clone()).await;
    }

    projection::project_set_property_to_sql(conn, p).await?;
    Ok(())
}

/// The engine half of a `space` op that resolved to `new_space`: take the
/// block's subtree out of each other doc, seed it into the
/// new one, and stamp the time of a move there
/// ([`crate::loro::engine::LoroEngine::stamp_moved_at`]).
async fn move_into_space_doc(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &SetPropertyPayload,
    new_space: &agaric_store::space::SpaceId,
    replayed_at: Option<i64>,
) -> Result<(), AppError> {
    let engines = (&state.registry, &state.revert);
    let block = p.block_id.as_str();
    let copies = state.registry.copies_of(block);
    // No doc holds a page another device moved until the new one lands.
    let waits = copies.is_empty()
        && sqlx::query_scalar!(
            r#"SELECT EXISTS(SELECT 1 FROM sync_deferred_purges WHERE block_id = ?) AS "row!: bool""#,
            block,
        )
        .fetch_one(&mut *conn)
        .await?;
    let mut moved = None;
    if waits || copies.iter().any(|(old, _)| old != new_space) {
        // Later than the move it follows whatever this device's clock
        // reads, so the newest copy is the one that wins.
        let now = replayed_at.unwrap_or_else(agaric_store::db::now_ms);
        let at = move_time_after(&state.registry, block, now)?;
        moved = Some((at, state.registry.versions()));
    }
    if let Some((at, _)) = &moved {
        // Boxed for `clippy::large_futures`: nearly no move has one to drop.
        let page = (block, copies.as_slice());
        Box::pin(drop_stale_copies(conn, engines, device_id, page, *at)).await?;
    }
    for (old_space, _) in &copies {
        if old_space != new_space {
            let left_at = moved.as_ref().map(|(at, _)| (*at, None));
            prune_subtree_from_space_doc(conn, engines, device_id, block, old_space, left_at)
                .await?;
        }
    }
    let rerooted = leave_other_space(conn, block, new_space).await?;
    let unheld = if waits {
        unheld_of_page(conn, &state.registry, block).await?
    } else {
        Vec::new()
    };
    hydrate_page_subtree_into_engine(
        conn,
        engines,
        device_id,
        &p.block_id,
        new_space,
        SeedRank::Stamp,
        replayed_at,
    )
    .await?;
    if rerooted {
        tag_inheritance::recompute_subtree_inheritance(conn, block).await?;
    }
    let writes = super::awaiting_move::writes_on_record(conn, &unheld).await?;
    let seeded = (new_space, writes.as_slice());
    write_on_seeded(
        engines,
        device_id,
        seeded,
        LoroEngine::undo_before_the_stamp,
    )?;
    if let Some((at, docs)) = moved {
        stamp_move(engines, device_id, block, new_space, at, docs)?;
    }
    write_on_seeded(engines, device_id, seeded, LoroEngine::apply_block_write)?;
    if waits {
        forget_writes(conn, &unheld).await?;
    }
    Ok(())
}

/// A block cannot hang under a block of another space's doc: it enters the new
/// one at the root, as the nested pages it leaves behind stay in the old one.
/// Returns whether it was under one.
async fn leave_other_space(
    conn: &mut sqlx::SqliteConnection,
    block: &str,
    new_space: &agaric_store::space::SpaceId,
) -> Result<bool, AppError> {
    let space = new_space.as_str();
    let rerooted = sqlx::query!(
        "UPDATE blocks SET parent_id = NULL \
         WHERE id = ?1 AND parent_id IN (SELECT id FROM blocks WHERE space_id IS NOT ?2)",
        block,
        space,
    )
    .execute(conn)
    .await?;
    Ok(rerooted.rows_affected() == 1)
}

/// Run `write` for each of `writes` whose block `space_id`'s doc has.
fn write_on_seeded(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    (space_id, writes): (&agaric_store::space::SpaceId, &[(String, BlockWrite)]),
    write: impl Fn(&mut LoroEngine, &str, &BlockWrite) -> Result<(), AppError>,
) -> Result<(), AppError> {
    if writes.is_empty() {
        return Ok(());
    }
    let mut guard = registry.for_space_recording(space_id, device_id, revert)?;
    let engine = guard.engine_mut();
    for (id, on) in writes {
        if engine.contains_block(id) {
            write(engine, id, on)?;
        }
    }
    Ok(())
}

/// Drop the writes on record for `seeded`: the rows the seed read have them.
/// A block that was dragged there out of a doc still has its old place in that
/// one, so it is none of them.
async fn forget_writes(
    conn: &mut sqlx::SqliteConnection,
    seeded: &[String],
) -> Result<(), AppError> {
    let seeded = serde_json::to_string(seeded)?;
    sqlx::query!(
        "UPDATE sync_deferred_purges SET writes = '[]' \
         WHERE block_id IN (SELECT value FROM json_each(?))",
        seeded,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// `page` and those of its blocks that no doc holds.
async fn unheld_of_page(
    conn: &mut sqlx::SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
    page: &str,
) -> Result<Vec<String>, AppError> {
    let group = sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM blocks WHERE id = ?1 OR page_id = ?1"#,
        page,
    )
    .fetch_all(conn)
    .await?;
    let unheld = |id: &String| registry.spaces_containing(id).is_empty();
    Ok(group.into_iter().filter(unheld).collect())
}

/// Record what this device wrote on the copies of each of `doubled` that are not
/// the newest. Before any of them goes: it takes the blocks under it along, also
/// those whose newest copy is in another doc than its own.
async fn record_what_stale_copies_have(
    conn: &mut sqlx::SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
    device_id: &str,
    doubled: &[&str],
) -> Result<(), AppError> {
    let mut newest = std::collections::HashMap::new();
    for block in doubled {
        let copies = registry.copies_of(block);
        let last = crate::loro::registry::latest_move(&copies).cloned();
        newest.extend(last.map(|last| (*block, last)));
    }
    for block in doubled {
        let Some(last) = newest.get(block) else {
            continue;
        };
        for stale in registry.spaces_containing(block) {
            if stale == *last {
                continue;
            }
            let parent = registry.with_engine(&stale, device_id, |e| e.read_parent(block))??;
            // The block above it answers for the ones that went with it.
            if parent.and_then(|parent| newest.get(parent.as_str())) != Some(last) {
                let copy = (*block, &stale, last);
                super::awaiting_move::record_what_the_newest_copy_lacks(
                    conn, registry, device_id, copy,
                )
                .await?;
            }
        }
    }
    Ok(())
}

/// Leave one copy of `page` and of each block under it, in whichever of
/// `copies` it is there: the one moved last. The user moves the page between
/// the two halves of a pull that was cut off; what this device wrote on the
/// other copies is recorded for the end of the next one.
async fn drop_stale_copies(
    conn: &mut sqlx::SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    (page, copies): (&str, &[(agaric_store::space::SpaceId, Option<i64>)]),
    at: i64,
) -> Result<(), AppError> {
    let (registry, _) = engines;
    let newest_page = crate::loro::registry::latest_move(copies);
    let mut going = Vec::new();
    let mut blocks = Vec::new();
    for (space_id, _) in copies {
        let under = registry.with_engine(space_id, device_id, |engine| engine.subtree_ids(page))?;
        if Some(space_id) == newest_page {
            going.clone_from(&under);
        }
        blocks.extend(under);
    }
    let blocks: Vec<&str> = blocks.iter().map(String::as_str).collect();
    let doubled = registry.held_by_several(&blocks);
    record_what_stale_copies_have(conn, registry, device_id, &doubled).await?;
    // Parents first, and each takes along what is under it.
    for block in doubled {
        let copies = registry.copies_of(block);
        let Some(newest) = crate::loro::registry::latest_move(&copies) else {
            continue;
        };
        let goes_along = Some(newest) == newest_page && going.iter().any(|id| id == block);
        // One dragged off the page elsewhere does not leave with it.
        let moved_at = copies.iter().find(|(space_id, _)| space_id == newest);
        let left_at = if goes_along {
            Some(at)
        } else {
            moved_at.and_then(|(_, at)| *at)
        };
        for (stale, _) in copies.iter().filter(|(space_id, _)| space_id != newest) {
            let saw = super::awaiting_move::what_put_it_there(registry, device_id, block, newest)?
                .map(|(_, saw)| saw);
            let left = left_at.map(|at| (at, saw));
            let mut under = Vec::new();
            for id in registry.with_engine(stale, device_id, |engine| engine.subtree_ids(block))? {
                let parent = registry.with_engine(stale, device_id, |e| e.read_parent(&id))??;
                under.extend(parent.filter(|_| id != block).map(|parent| (id, parent)));
            }
            prune_subtree_from_space_doc(conn, engines, device_id, block, stale, left).await?;
            // What only this copy had goes with the kept one.
            for (id, parent) in under {
                if registry.spaces_containing(&id).is_empty() {
                    let id = agaric_core::ulid::BlockId::from_trusted(&id);
                    seed_block_under(conn, engines, device_id, &id, &parent).await?;
                }
            }
        }
    }
    Ok(())
}

/// Record on `block_id`, just seeded into `space_id`'s doc, the move that
/// brought it there: when, and what this device had of each doc.
pub fn stamp_move(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    block_id: &str,
    space_id: &agaric_store::space::SpaceId,
    at: i64,
    docs: Vec<(agaric_store::space::SpaceId, Vec<u8>)>,
) -> Result<(), AppError> {
    let docs = docs
        .into_iter()
        .map(|(space_id, vv)| (space_id.as_str().to_owned(), vv))
        .collect();
    let mut guard = registry.for_space_recording(space_id, device_id, revert)?;
    let engine = guard.engine_mut();
    engine.stamp_moved_at(block_id, at)?;
    engine.note_what_the_move_saw(block_id, docs)
}

/// `now`, or the first time after the last move of `block_id` when that is
/// later.
pub fn move_time_after(
    registry: &crate::loro::registry::LoroEngineRegistry,
    block_id: &str,
    now: i64,
) -> Result<i64, AppError> {
    let under = registry.latest_moved_at_under(block_id);
    let Some(last) = under.max(registry.last_moved_at(block_id)) else {
        return Ok(now);
    };
    let after = last
        .checked_add(1)
        .ok_or_else(|| AppError::validation("a page's move time is out of range".to_owned()))?;
    Ok(now.max(after))
}

/// Seed `block_id`, which no doc holds, with the blocks under it, under
/// `parent` in the doc that holds `parent`. Returns whether one does: a
/// parent no doc holds was purged for good, and the block with it. The block
/// takes the time of the move that brought `parent` there, as if that move
/// had taken it along.
pub async fn seed_block_under(
    conn: &mut sqlx::SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    block_id: &agaric_core::ulid::BlockId,
    parent: &str,
) -> Result<bool, AppError> {
    let block = block_id.as_str();
    let Some(to) = engines.0.spaces_containing(parent).into_iter().next() else {
        return Ok(false);
    };
    sqlx::query!(
        "UPDATE blocks SET parent_id = ? WHERE id = ?",
        parent,
        block
    )
    .execute(&mut *conn)
    .await?;
    // The rows of the group are as the last import left them, and the seed
    // ranks from its slot on.
    let group = engines.0.with_engine(&to, device_id, |engine| {
        engine.children_ordered_block_ids(Some(parent))
    })??;
    crate::loro::projection::reproject_dense_positions(conn, &group).await?;
    hydrate_page_subtree_into_engine(
        conn,
        engines,
        device_id,
        block_id,
        &to,
        SeedRank::Stamp,
        None,
    )
    .await?;
    {
        let mut guard = engines.0.for_space_recording(&to, device_id, engines.1)?;
        let engine = guard.engine_mut();
        if let Some(at) = engine.moved_at(parent) {
            engine.stamp_moved_at(block, at)?;
        }
    }
    agaric_store::block_descendants::rederive_page_and_space_ids(conn, block).await?;
    tag_inheritance::recompute_subtree_inheritance(conn, block).await?;
    Ok(true)
}

/// Drop `block_id`'s subtree from `old_space`'s doc before it is seeded
/// into its new one, so no block is a member of two docs. A nested
/// page keeps its own space, so it and its subtree stay in this doc —
/// re-rooted, since their parent is leaving it — and SQL follows as it does
/// for any reparent: `parent_id` NULL, because a page cannot hang under a
/// block of another space's doc, and its subtree's inherited tags recomputed,
/// because they came down that parent chain. The prune moves blocks
/// between sibling groups, so every group it changed is reprojected to its
/// dense rank in the same tx, exactly as the destination group is by the
/// hydration that follows. A block absent from the old engine (projected
/// SQL-only) has no group there to reproject. `left_at` is what
/// `LoroEngine::mark_left_at` takes of the move it leaves for.
pub async fn prune_subtree_from_space_doc(
    conn: &mut sqlx::SqliteConnection,
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    block_id: &str,
    old_space: &agaric_store::space::SpaceId,
    left_at: Option<(i64, Option<crate::loro::engine::MoveSaw>)>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let (detached, groups) = {
        let mut guard = registry.for_space_recording(old_space, device_id, revert)?;
        let engine = guard.engine_mut();
        let old_parent = engine.read_block(block_id)?.map(|s| s.parent_id);
        let detached = engine.detach_nested_pages(block_id)?;
        if let Some((at, saw)) = left_at.filter(|_| old_parent.is_some()) {
            engine.mark_left_at(block_id, at, saw)?;
        }
        engine.apply_purge_block(block_id)?;
        let mut groups: Vec<Vec<String>> = Vec::new();
        if let Some(parent) = &old_parent {
            groups.push(engine.children_ordered_block_ids(parent.as_deref())?);
        }
        // The root forest, unless the departed block was itself a root and
        // the group above already is it.
        if !detached.is_empty() && !matches!(&old_parent, Some(None)) {
            groups.push(engine.children_ordered_block_ids(None)?);
        }
        (detached, groups)
    };
    if !detached.is_empty() {
        let detached_json = serde_json::to_string(&detached)?;
        sqlx::query!(
            "UPDATE blocks SET parent_id = NULL \
             WHERE id IN (SELECT value FROM json_each(?))",
            detached_json,
        )
        .execute(&mut *conn)
        .await?;
        for page in &detached {
            tag_inheritance::recompute_subtree_inheritance(&mut *conn, page).await?;
        }
    }
    for group in &groups {
        projection::reproject_dense_positions(conn, group).await?;
    }
    Ok(())
}

/// A page [`renest_pages_detached_by_space_move`] puts back, with the parent
/// and 0-based slot its latest placement op recorded.
struct RecordedPlacement {
    page_id: String,
    parent_id: String,
    slot: usize,
}

/// The nested pages `prune_subtree_from_space_doc` re-rooted owe that
/// to no op, so the reverse of the space move has nothing to replay for them
/// and the hydration back stops at them: they stayed roots. Re-nest
/// every live root page of `space_id` whose latest placement op —
/// `create_block` or `move_block`, local or a peer's audit row — put it under
/// `page_id` or a live block of `page_id`'s group, at the slot that op
/// recorded. `page_id` itself, which its own move re-rooted, goes back under
/// the live block of `space_id` its latest placement op names. A page placed elsewhere since (an explicit move to the root
/// included) keeps that placement. Only the reverse path calls this: moving
/// the page back by hand does not re-nest.
pub async fn renest_pages_detached_by_space_move(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    page_id: &agaric_core::ulid::BlockId,
    space_id: &agaric_store::space::SpaceId,
) -> Result<(), AppError> {
    for placement in recorded_placements_under(conn, page_id, space_id).await? {
        if agaric_store::block_descendants::move_would_cycle(
            &mut *conn,
            &placement.page_id,
            &placement.parent_id,
        )
        .await?
        {
            tracing::warn!(
                page_id = %placement.page_id,
                parent_id = %placement.parent_id,
                "re-nest after a space-move undo: the recorded parent is now a descendant; \
                 left at the root",
            );
            continue;
        }
        renest_page(conn, state, device_id, space_id, &placement).await?;
    }
    Ok(())
}

/// The live root pages of `space_id` whose latest placement op put them
/// inside `page_id`'s group, lowest slot first per parent so each re-enters
/// among the siblings already back — the order `revert_ops_in_tx` applies to
/// batched reverse moves.
async fn recorded_placements_under(
    conn: &mut sqlx::SqliteConnection,
    page_id: &agaric_core::ulid::BlockId,
    space_id: &agaric_store::space::SpaceId,
) -> Result<Vec<RecordedPlacement>, AppError> {
    let page = page_id.as_str();
    let space = space_id.as_str();
    let rows = sqlx::query!(
        r#"WITH placements AS (
               SELECT ol.block_id, ol.op_type, ol.payload,
                      ROW_NUMBER() OVER (
                          PARTITION BY ol.block_id
                          ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC
                      ) AS rn
                 FROM op_log ol
                 JOIN blocks b ON b.id = ol.block_id
                WHERE b.space_id = ?1 AND b.block_type = 'page'
                  AND b.parent_id IS NULL AND b.deleted_at IS NULL
                  AND ol.op_type IN ('create_block', 'move_block')
           )
           SELECT block_id AS "block_id!: String",
                  op_type AS "op_type!: String",
                  payload AS "payload!: String"
             FROM placements
            WHERE rn = 1
              AND COALESCE(json_extract(payload, '$.parent_id'),
                           json_extract(payload, '$.new_parent_id'))
                  IN (SELECT id FROM blocks
                       WHERE deleted_at IS NULL
                         AND CASE WHEN block_id = ?2 THEN space_id = ?1
                                  ELSE id = ?2 OR page_id = ?2 END)"#,
        space,
        page,
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut placements = Vec::with_capacity(rows.len());
    for row in rows {
        let (parent_id, slot) = recorded_slot(&row.op_type, &row.payload)?;
        placements.push(RecordedPlacement {
            page_id: row.block_id,
            parent_id,
            slot,
        });
    }
    placements.sort_by(|a, b| (&a.parent_id, a.slot).cmp(&(&b.parent_id, b.slot)));
    Ok(placements)
}

/// The parent and 0-based slot a placement op recorded. A position-scheme op
/// carries a 1-based `position` instead; a create with neither appended, so
/// it re-enters at the end (the engine clamps the slot).
fn recorded_slot(op_type: &str, payload: &str) -> Result<(String, usize), AppError> {
    let (parent_id, index, position) = if op_type == OpType::CreateBlock.as_str() {
        let p: CreateBlockPayload = serde_json::from_str(payload)?;
        (p.parent_id, p.index, p.position)
    } else {
        let p: MoveBlockPayload = serde_json::from_str(payload)?;
        (p.new_parent_id, p.new_index, Some(p.new_position))
    };
    let parent_id = parent_id.ok_or_else(|| {
        AppError::validation(format!("{op_type} selected as a placement names no parent"))
    })?;
    let slot = index
        .or_else(|| position.map(|p| p.saturating_sub(1)))
        .unwrap_or(i64::MAX);
    Ok((
        parent_id.into_string(),
        usize::try_from(slot).unwrap_or(usize::MAX),
    ))
}

/// Put one detached page back under its recorded parent the way the prune
/// took it out: the engine places it, both sibling groups that changed are
/// reprojected to their dense rank, and its subtree's inherited tags come
/// back down the parent chain.
async fn renest_page(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
    placement: &RecordedPlacement,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let RecordedPlacement {
        page_id,
        parent_id,
        slot,
    } = placement;
    let groups = {
        let mut guard = state
            .registry
            .for_space_recording(space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        if !engine.contains_block(page_id) || !engine.contains_block(parent_id) {
            tracing::warn!(
                page_id,
                parent_id,
                "re-nest after a space-move undo: page or parent missing from the engine; \
                 left at the root",
            );
            return Ok(());
        }
        engine.apply_move_block_to(page_id, Some(parent_id), *slot)?;
        [
            engine.children_ordered_block_ids(Some(parent_id))?,
            engine.children_ordered_block_ids(None)?,
        ]
    };
    sqlx::query!(
        "UPDATE blocks SET parent_id = ? WHERE id = ?",
        parent_id,
        page_id,
    )
    .execute(&mut *conn)
    .await?;
    for group in &groups {
        projection::reproject_dense_positions(conn, group).await?;
    }
    tag_inheritance::recompute_subtree_inheritance(conn, page_id).await
}

/// Seed a space's own block — with its `is_space` / `accent_color`
/// rows — into the space's own per-space engine, so the block travels to
/// peers inside the doc it registers. Its `blocks.space_id` stays NULL: a
/// space is not a page OF itself, and every space-scoped listing relies on
/// that. Idempotent (a block already in the engine is skipped), so it doubles
/// as the boot backfill for spaces created before the block had a doc.
pub async fn hydrate_space_block_into_own_engine(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
) -> Result<(), AppError> {
    let block_id = agaric_core::ulid::BlockId::from_trusted(space_id.as_str());
    hydrate_page_subtree_into_engine(
        tx,
        (&state.registry, &state.revert),
        device_id,
        &block_id,
        space_id,
        SeedRank::Stamp,
        None,
    )
    .await
}

/// One row of the owning-page subtree read by
/// [`hydrate_page_subtree_into_engine`].
#[derive(sqlx::FromRow)]
struct SubtreeRow {
    id: String,
    block_type: String,
    content: String,
    parent_id: Option<String>,
    // Nullable: the both-`None` create sentinel writes SQL NULL.
    position: Option<i64>,
    todo_state: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    scheduled_date: Option<String>,
    /// The `deleted_at` the seed tombstones the node at; NULL seeds it live.
    tombstone: Option<i64>,
}

/// A [`SubtreeRow`] with its properties, tags and page aliases read, ready for
/// the engine seed in [`hydrate_page_subtree_into_engine`].
struct SeedNode {
    id: String,
    block_type: String,
    content: String,
    parent_id: Option<String>,
    position: i64,
    tombstone: Option<i64>,
    properties: Vec<(String, crate::loro::engine::PropertyValue)>,
    tags: Vec<String>,
    aliases: Vec<String>,
    /// `(attachment_id, fields)` of the block's `attachments` rows.
    attachments: Vec<(String, crate::loro::engine::AttachmentFields)>,
}

/// The nodes to seed for `rows` in `space_id`'s doc, parents first. A row whose
/// block another doc holds is left out with those under it: it was dragged
/// under one that waits for its doc, and the drag, on record, takes it across.
async fn read_nodes_to_seed(
    conn: &mut sqlx::SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
    space_id: &agaric_store::space::SpaceId,
    rows: Vec<SubtreeRow>,
) -> Result<Vec<SeedNode>, AppError> {
    let mut nodes: Vec<SeedNode> = Vec::with_capacity(rows.len());
    let mut elsewhere: std::collections::HashSet<String> = std::collections::HashSet::new();
    for row in rows {
        let docs = registry.spaces_containing(&row.id);
        if docs.iter().any(|doc| doc != space_id)
            || row
                .parent_id
                .as_ref()
                .is_some_and(|parent| elsewhere.contains(parent))
        {
            elsewhere.insert(row.id);
            continue;
        }
        nodes.push(read_seed_node(conn, row).await?);
    }
    Ok(nodes)
}

/// [`hydrate_page_subtree_into_engine`]'s per-row read: the node's
/// `block_properties`, `block_tags` and `attachments` rows plus the four
/// reserved keys from its `blocks` columns, and a page's `page_aliases` rows.
async fn read_seed_node(
    conn: &mut sqlx::SqliteConnection,
    row: SubtreeRow,
) -> Result<SeedNode, AppError> {
    use crate::loro::engine::PropertyValue;

    let SubtreeRow {
        id,
        block_type,
        content,
        parent_id,
        position,
        todo_state,
        priority,
        due_date,
        scheduled_date,
        tombstone,
    } = row;
    // A NULL `position` (the both-`None` create sentinel) maps to the
    // engine's append sentinel `i64::MAX`, exactly as the sql_only create
    // path feeds `apply_create_block`.
    let position = position.unwrap_or(i64::MAX);
    // The reserved keys are `blocks` columns, stored as `Str` in
    // the engine (see `reproject_block_properties_from_engine`).
    let mut properties: Vec<(String, PropertyValue)> = [
        ("todo_state", todo_state),
        ("priority", priority),
        ("due_date", due_date),
        ("scheduled_date", scheduled_date),
    ]
    .into_iter()
    .filter_map(|(key, value)| value.map(|v| (key.to_owned(), PropertyValue::Str(v))))
    .collect();
    properties.extend(read_seed_property_rows(conn, &id).await?);
    let tag_rows = sqlx::query!("SELECT tag_id FROM block_tags WHERE block_id = ?", id)
        .fetch_all(&mut *conn)
        .await?;
    let tags = tag_rows.into_iter().map(|r| r.tag_id).collect();
    let aliases = if block_type == "page" {
        sqlx::query_scalar!("SELECT alias FROM page_aliases WHERE page_id = ?", id)
            .fetch_all(&mut *conn)
            .await?
    } else {
        Vec::new()
    };
    let attachments = read_seed_attachments(conn, &id).await?;
    Ok(SeedNode {
        id,
        block_type,
        content,
        parent_id,
        position,
        tombstone,
        properties,
        tags,
        aliases,
        attachments,
    })
}

/// `block_id`'s `block_properties` rows as the engine's native values,
/// recovered by the same precedence as `PropertyValue::from(&SetPropertyPayload)`
/// (text→num→date→ref→bool→list); the `exactly_one_value` CHECK guarantees
/// exactly one column is set.
async fn read_seed_property_rows(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<Vec<(String, crate::loro::engine::PropertyValue)>, AppError> {
    use crate::loro::engine::PropertyValue;

    let prop_rows = sqlx::query!(
        r#"SELECT key, value_text, value_num, value_date, value_ref, value_bool,
                  value_list AS "value_list: agaric_store::op::PropertyList"
                 FROM block_properties WHERE block_id = ?"#,
        block_id,
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(prop_rows
        .into_iter()
        .map(|r| {
            let pv = if let Some(t) = r.value_text {
                PropertyValue::Str(t)
            } else if let Some(n) = r.value_num {
                PropertyValue::Num(n)
            } else if let Some(d) = r.value_date {
                PropertyValue::Str(d)
            } else if let Some(rf) = r.value_ref {
                PropertyValue::Str(rf)
            } else if let Some(b) = r.value_bool {
                PropertyValue::Bool(b != 0)
            } else if let Some(list) = r.value_list {
                PropertyValue::List(list)
            } else {
                PropertyValue::Null
            };
            (r.key, pv)
        })
        .collect())
}

/// `(attachment_id, fields)` of `block_id`'s `attachments` rows.
async fn read_seed_attachments(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<Vec<(String, crate::loro::engine::AttachmentFields)>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT id AS "id!: String", filename, mime_type, fs_path, size_bytes, created_at,
                  content_hash
           FROM attachments WHERE block_id = ? ORDER BY id"#,
        block_id
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let fields = crate::loro::engine::AttachmentFields {
                filename: r.filename,
                mime_type: r.mime_type,
                fs_path: r.fs_path,
                size_bytes: r.size_bytes,
                created_at: r.created_at,
                content_hash: r.content_hash,
            };
            (r.id, fields)
        })
        .collect())
}

/// The registry [`hydrate_page_subtree_into_engine`] seeds into, and the log
/// its engine writes are recorded in for the caller's rollback.
pub type EngineWrite<'a> = (
    &'a crate::loro::registry::LoroEngineRegistry,
    &'a crate::loro::revert::RevertLog,
);

/// How [`hydrate_page_subtree_into_engine`] places a seeded block among the
/// siblings its engine already holds.
#[derive(Clone, Copy)]
pub enum SeedRank<'a> {
    /// By their legacy `position` stamps, as a create op does: the seed at
    /// space assignment. Not by SQL there: a page's seed renumbers its group
    /// without the nested pages it stops at, so a nested page seeded
    /// later would tie the sibling renumbered into its rank. A top-level
    /// block is not ranked at all: it goes after the last root.
    Stamp,
    /// By their SQL `position`: a repair seeds among siblings whose
    /// stamps a later move left stale. It seeds the blocks in `only`, and
    /// each only under a parent the engine holds.
    Sql {
        only: &'a std::collections::HashSet<String>,
    },
}

/// A parent group [`seed_nodes_into_engine`] seeded into.
struct SeededGroup {
    parent: Option<String>,
    /// The group's order after the seed, from index `offset` on.
    order: Vec<String>,
    offset: usize,
    /// The index, in the whole group, of the first block seeded into it.
    first_seeded: usize,
}

/// [`hydrate_page_subtree_into_engine`]'s synchronous engine seed, ranking
/// siblings by `sql_ranks` (keyed by id) when given, else by their stamps,
/// and a top-level block after every root (`LoroEngine::apply_append_root_block`).
/// With `only`, see [`SeedRank::Sql`].
/// Returns the post-seed sibling order of every parent group actually touched.
/// The root group's starts at the block before the first one seeded, the one
/// `reproject_dense_tail` checks: a space's root holds every page and tag it
/// has, and a seed there changes no rank before its own.
fn seed_nodes_into_engine(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
    nodes: &[SeedNode],
    sql_ranks: Option<&std::collections::HashMap<String, i64>>,
    only: Option<&std::collections::HashSet<String>>,
) -> Result<Vec<SeededGroup>, AppError> {
    let mut guard = registry.for_space_recording(space_id, device_id, revert)?;
    let engine = guard.engine_mut();
    let mut touched_parents: Vec<Option<String>> = Vec::new();
    let mut seeded: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut roots_before = None;
    for n in nodes {
        if engine.contains_block(&n.id) {
            continue;
        }
        let parent_id = n.parent_id.as_deref();
        if only.is_some_and(|only| {
            !only.contains(&n.id) || parent_id.is_some_and(|p| !engine.contains_block(p))
        }) {
            continue;
        }
        // What another device wrote on a copy that had left this doc is still
        // in the maps kept by block, and that device carries it itself.
        engine.apply_purge_block(&n.id)?;
        match (sql_ranks, parent_id) {
            (Some(ranks), _) => engine.apply_seed_block(
                &n.id,
                &n.block_type,
                &n.content,
                parent_id,
                n.position,
                ranks,
            )?,
            (None, None) => {
                roots_before.get_or_insert_with(|| engine.root_count());
                engine.apply_append_root_block(&n.id, &n.block_type, &n.content, n.position)?;
            }
            (None, Some(_)) => engine.apply_create_block(
                &n.id,
                &n.block_type,
                &n.content,
                parent_id,
                n.position,
            )?,
        }
        for (key, value) in &n.properties {
            engine.apply_set_property_typed(&n.id, key, value)?;
        }
        for tag_id in &n.tags {
            engine.apply_add_tag(&n.id, tag_id)?;
        }
        for alias in &n.aliases {
            engine.apply_add_page_alias(&n.id, alias)?;
        }
        seed_attachments(engine, n)?;
        if let Some(deleted_at) = n.tombstone {
            engine.apply_delete_block(&n.id, &deleted_at.to_string())?;
        }
        seeded.insert(&n.id);
        if !touched_parents.contains(&n.parent_id) {
            touched_parents.push(n.parent_id.clone());
        }
    }
    let groups = seeded_groups(engine, touched_parents, &seeded, roots_before)?;
    drop(guard);
    Ok(groups)
}

/// The post-seed order of each of `parents`' groups. `roots_before` is how
/// many roots the engine held before the seed appended to them.
fn seeded_groups(
    engine: &crate::loro::engine::LoroEngine,
    parents: Vec<Option<String>>,
    seeded: &std::collections::HashSet<&str>,
    roots_before: Option<usize>,
) -> Result<Vec<SeededGroup>, AppError> {
    let mut groups = Vec::with_capacity(parents.len());
    for parent in parents {
        if let (None, Some(first_seeded)) = (&parent, roots_before) {
            let offset = first_seeded.saturating_sub(1);
            groups.push(SeededGroup {
                order: engine.children_ordered_block_ids_from(None, offset)?,
                parent,
                offset,
                first_seeded,
            });
            continue;
        }
        let order = engine.children_ordered_block_ids(parent.as_deref())?;
        let first_seeded = order
            .iter()
            .position(|id| seeded.contains(id.as_str()))
            .unwrap_or(0);
        groups.push(SeededGroup {
            parent,
            order,
            offset: 0,
            first_seeded,
        });
    }
    Ok(groups)
}

/// The whole sibling order of `group`, read again from the engine when the
/// seed kept only its tail.
fn whole_group_order<'a>(
    registry: &crate::loro::registry::LoroEngineRegistry,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
    group: &'a SeededGroup,
) -> Result<std::borrow::Cow<'a, [String]>, AppError> {
    if group.offset == 0 {
        return Ok(std::borrow::Cow::Borrowed(&group.order));
    }
    let mut guard = registry.for_space(space_id, device_id)?;
    Ok(std::borrow::Cow::Owned(
        guard
            .engine_mut()
            .children_ordered_block_ids(group.parent.as_deref())?,
    ))
}

/// Seed `n`'s attachment rows into its block's map. A map the block
/// held when it last left this doc comes back with its old entries; any of
/// them live with no row now was deleted while the block was away, so it is
/// tombstoned rather than brought back.
fn seed_attachments(
    engine: &mut crate::loro::engine::LoroEngine,
    n: &SeedNode,
) -> Result<(), AppError> {
    for (attachment_id, fields) in &n.attachments {
        engine.apply_add_attachment(&n.id, attachment_id, fields)?;
    }
    let stale: Vec<String> = engine
        .read_attachments(&n.id)?
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.deleted_at.is_none())
        .map(|e| e.attachment_id)
        .filter(|id| !n.attachments.iter().any(|(held, _)| held == id))
        .collect();
    let now = agaric_store::db::now_ms();
    for attachment_id in stale {
        engine.apply_delete_attachment(&n.id, &attachment_id, now)?;
    }
    Ok(())
}

/// Hydrate a page's whole block subtree into its (now-resolved) space
/// engine at space-assignment time.
///
/// When a page is created before its `SetProperty(space)` (the create-then-
/// assign ordering), every block in its group is projected SQL-only
/// during the no-space window and never enters any engine — so their later ops
/// take the `EngineMissingTarget` fallback. This helper closes that window: as
/// soon as the space is assigned we seed the whole subtree (tree nodes + properties + tags) into the per-space
/// engine so subsequent ops route through the live engine path.
///
/// ## Order & scope
/// The subtree is read whole, trashed rows included, parent-before-child
/// (depth-ordered recursive descent from the page), so every parent is present
/// in the engine before its children are seeded. The walk stops at a nested
/// page: a page keeps its own space and enters a doc only
/// through its own `space` op. A trashed row is seeded tombstoned at its own
/// `deleted_at`, as a delete leaves every member of its cohort, so a restore
/// after a move finds the same cohort on every device; a row no doc holds is
/// purged by the next peer that imports the move. On boot replay SQL
/// already holds the ops after the space op, so a row tombstoned after
/// `admit_deleted_since` (the op's `created_at`) is seeded live instead; a
/// later delete's replay tombstones it again. A tie is seeded
/// tombstoned: `deleted_at` cannot order a delete in the move's own
/// millisecond against the move, and one that replayed before it is not
/// replayed again, while one still to come stamps the same value.
///
/// ## Full seed (nodes + properties + tags + aliases)
/// Seeding only tree nodes would zero the `EngineMissingTarget` counter but
/// leave the exported CRDT missing this subtree's properties/tags — a peer
/// importing the export would not receive them. We therefore also replay each
/// block's `block_properties` and `block_tags` rows into the engine, plus the
/// four reserved keys (`todo_state`, `priority`, `due_date`, `scheduled_date`)
/// from their `blocks` columns: the engine holds them like any other key, and
/// a peer's import replaces all four columns from the doc, NULL for a key the
/// doc lacks. `space` stays out: membership is the doc itself. A
/// page's `page_aliases` rows go in too: a reassignment prunes the old
/// doc's alias map with the page, and a doc without one tells a peer the page
/// has none. Each block's `attachments` rows go in as well, so a peer
/// of the new doc gets the rows and requests the bytes.
///
/// ## Idempotency
/// Each node is skipped (`read_block(...).is_some()`) if already present, so the
/// helper is safe under partial prior hydration, re-assignment to the same
/// space, and a later boot-replay re-applying the original `CreateBlock` ops.
/// Only *newly-seeded* nodes' parent groups are reprojected, so a re-hydration
/// is a pure no-op (no SQL writes, no fallback-count change).
///
/// ## No sync duplicate-node hazard
/// A seeded block either never entered an engine export
/// or left its doc's live tree through a purge, which a peer merges as
/// a deleted node. Either way the seed is the id's one live node, unless a
/// peer moves the purged node before it merges the purge: that revives it
/// beside the seed. A block seeded from SQL that peers hold live would be a
/// second one, so the repair seeds only blocks this device created.
///
/// ## Engine rollback
/// The seed goes through `for_space_recording`, so a caller that armed
/// `CommandTx::arm_engine_rollback` has it rewound if its tx aborts. An
/// unarmed caller keeps the seeded nodes, which are idempotent and self-correct
/// on retry.
pub async fn hydrate_page_subtree_into_engine(
    conn: &mut sqlx::SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    page_id: &agaric_core::ulid::BlockId,
    space_id: &agaric_store::space::SpaceId,
    rank: SeedRank<'_>,
    admit_deleted_since: Option<i64>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    // 1. Read the whole owning-page group, trashed rows included,
    //    parent-before-child (depth-ordered recursive descent from the page).
    //    `tombstone` is a trashed row's `deleted_at`, NULL for a row tombstoned
    //    after `admit_deleted_since`. The child ordering key is
    //    `position` so siblings seed in tree order.
    //    The walk stops BEFORE a nested page — it keeps its own space
    // and joins a doc only through its own `space` op — so the row
    //    set is exactly the one `project_set_property_to_sql` stamps
    //    (`id = ? OR page_id = ?`). depth<100: DESCENDANT_DEPTH_CAP, see
    //    `block_descendants`; the shared macros carry no page stop, so the
    //    CTE is spelled here.
    //    dynamic-sql: runtime `query_as`, as the shared-macro form it
    //    replaces was (the site count is unchanged).
    let rows: Vec<SubtreeRow> = sqlx::query_as(
        "WITH RECURSIVE descendants(id, depth) AS ( \
             SELECT id, 0 FROM blocks WHERE id = ?1 \
             UNION ALL \
             SELECT b.id, d.depth + 1 FROM blocks b \
             INNER JOIN descendants d ON b.parent_id = d.id \
             WHERE d.depth < 100 AND b.block_type != 'page' \
         ) \
         SELECT b.id, b.block_type, b.content, b.parent_id, b.position, \
                b.todo_state, b.priority, b.due_date, b.scheduled_date, \
                CASE WHEN ?2 IS NULL OR b.deleted_at <= ?2 THEN b.deleted_at END \
                    AS tombstone \
           FROM descendants d \
           JOIN blocks b ON b.id = d.id \
          ORDER BY d.depth ASC, b.position ASC",
    )
    .bind(page_id.as_str())
    .bind(admit_deleted_since)
    .fetch_all(&mut *conn)
    .await?;

    // 2. Read each node's properties + tags now (async), while we still hold no
    //    engine guard — the per-space guard is `!Send` and cannot cross an
    //    `.await`, so all SQL reads must complete before the sync seed scope.
    // Boxed for `clippy::large_futures`.
    let nodes = Box::pin(read_nodes_to_seed(conn, engines.0, space_id, rows)).await?;
    let (sql_ranks, only) = match rank {
        SeedRank::Stamp => (None, None),
        SeedRank::Sql { only } => (Some(sql_sibling_ranks(conn, &nodes).await?), Some(only)),
    };

    // 3. Seed into the (lazily-created) engine in ONE synchronous scope. The
    //    guard is `!Send`, so NO `.await` may run while it is alive. Skip nodes
    //    already present (idempotent), and record the post-seed sibling order of
    //    every parent group we actually touched for the dense reprojection.
    let touched = seed_nodes_into_engine(
        engines,
        device_id,
        space_id,
        &nodes,
        sql_ranks.as_ref(),
        only,
    )?;

    // 4. Reproject each touched parent group so the engine's sibling order and
    //    the SQL dense positions agree (mirrors the create path). Empty on a
    //    pure re-hydration (nothing newly seeded) ⇒ no writes. A seed
    //    at space assignment moved only the ranks from its first block on. A
    //    replayed one finds SQL ahead of the engine, and a repair seeds among
    //    siblings SQL may rank apart from the engine, so both write the group.
    let seeded_in_step = matches!(rank, SeedRank::Stamp) && admit_deleted_since.is_none();
    for group in &touched {
        if seeded_in_step
            && projection::reproject_dense_tail(
                conn,
                &group.order,
                group.offset,
                group.first_seeded,
            )
            .await?
        {
            // The whole-group write the tail replaces, as its oracle. Debug
            // builds only, so a bench (built with `test-util`, without debug
            // assertions) times the tail alone.
            #[cfg(any(test, feature = "test-util"))]
            if cfg!(debug_assertions) {
                let order = crate::loro::engine::sibling_read_spy::uncounted(|| {
                    whole_group_order(engines.0, device_id, space_id, group)
                })?;
                projection::assert_dense_positions(conn, &order).await?;
            }
            continue;
        }
        let order = whole_group_order(engines.0, device_id, space_id, group)?;
        projection::reproject_dense_positions(conn, &order).await?;
    }
    Ok(())
}

/// [`SeedRank::Sql`]'s ranks: the SQL `position` of every child of `nodes`'
/// parents, deleted rows and nested pages included. NULL maps to `i64::MAX`
/// as in `read_seed_node`.
async fn sql_sibling_ranks(
    conn: &mut sqlx::SqliteConnection,
    nodes: &[SeedNode],
) -> Result<std::collections::HashMap<String, i64>, AppError> {
    let mut parents: Vec<&str> = nodes
        .iter()
        .filter_map(|n| n.parent_id.as_deref())
        .collect();
    parents.sort_unstable();
    parents.dedup();
    let parents = serde_json::to_string(&parents)?;
    Ok(sqlx::query!(
        r#"SELECT id AS "id!: String", position FROM blocks
           WHERE parent_id IN (SELECT value FROM json_each(?))"#,
        parents,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|r| (r.id, r.position.unwrap_or(i64::MAX)))
    .collect())
}

/// Apply DeleteBlock through the engine then project to SQL.
///
/// Engine `apply_delete_block` now stores the real `record.created_at`
/// Timestamp on the seed — the same value the SQL
/// projection stamps — so cohort identity for restore lookups is
/// consistent between the engine and SQL, and lossless across sync.
/// The cascade (descendant fanout) is handled on the SQL side via the
/// projection's CTE-driven UPDATE; the engine only sees the seed
/// block's apply here, with the kernel's
/// `dispatch_delete_descendants` fanning out the cohort to the
/// engine next. An unresolvable space falls back to the SQL-only path.
pub async fn apply_delete_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &DeleteBlockPayload,
    now: i64,
) -> Result<(), AppError> {
    use crate::loro::projection;

    // Not `replay`: a replayed delete of a block its engine holds takes the
    // engine's cascade instead (`kernel::apply_delete_block_op`).
    let Some(space_id) = resolve_doc_space(&mut *conn, &state.registry, &p.block_id, false).await?
    else {
        super::sql_only_fallback::record(
            "delete_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_delete_block_sql_only(conn, p.clone(), now).await;
    };

    // Reconciliation: if the block was projected SQL-only during
    // a no-space window and never entered this space's engine,
    // `apply_delete_block` would error ("block not found"). Fall back to the
    // authoritative SQL cascade for the tombstone; the integrity check
    // reports the block missing from the engine.
    let engine_applied = {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        if engine.read_block(p.block_id.as_str())?.is_none() {
            false
        } else {
            // The engine seed carries `deleted_at` as a String
            // slot (bridged to i64 at the SQL boundary); stringify here.
            engine.apply_delete_block(p.block_id.as_str(), &now.to_string())?;
            drop(guard);
            true
        }
    };
    if !engine_applied {
        super::sql_only_fallback::record(
            "delete_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::EngineMissingTarget,
        );
        return apply_delete_block_sql_only(conn, p.clone(), now).await;
    }

    projection::project_delete_block_to_sql(conn, p.block_id.as_str(), now).await?;
    // Sweep inherited tag rows for the deleted subtree.
    tag_inheritance::remove_subtree_inherited(&mut *conn, p.block_id.as_str()).await?;
    Ok(())
}

/// `(snapshot, old_parent, old_parent_siblings, new_parent_siblings)` from
/// [`move_block_in_engine`]. A move can change parent, so both the source and
/// target sibling groups need a dense reprojection. The resulting parent
/// may differ from the requested one (a cyclic/unknown-parent move keeps the
/// current parent), so the authoritative new parent is the post-apply
/// snapshot's `parent_id`.
pub type MoveEngineResult = (
    crate::loro::engine::BlockSnapshot,
    Option<String>,
    Vec<String>,
    Vec<String>,
);

/// The engine scope of [`apply_move_block_via_loro`] and of the undo of a
/// move. `None` requests the SQL-only
/// fallback (handled after the guard scope closes, since an `.await` cannot
/// cross the non-`Send` `EngineGuard`).
pub fn move_block_in_engine(
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
    p: &MoveBlockPayload,
) -> Result<Option<MoveEngineResult>, AppError> {
    let mut guard = state
        .registry
        .for_space_recording(space_id, device_id, &state.revert)?;
    let engine = guard.engine_mut();
    let new_parent = p
        .new_parent_id
        .as_ref()
        .map(agaric_core::ulid::BlockId::as_str);
    // Reconciliation: this per-space engine can only apply
    // the move when BOTH the block and — for a reparent — its target
    // parent live in THIS space's tree. It cannot when (a) the block was
    // projected SQL-only during a no-space window (never entered any
    // engine) or (b) the move is cross-space (the target parent lives in
    // another space's tree). A single-engine `apply_move_block*` in either
    // case corrupts parent linkage (it drops the block to the root), so we
    // fall back to the authoritative SQL projection below; the engines keep
    // the old placement, which the integrity check reports.
    let block_in_engine = engine.read_block(p.block_id.as_str())?.is_some();
    let parent_in_engine = match new_parent {
        Some(pid) => engine.read_block(pid)?.is_some(),
        None => true,
    };
    if !block_in_engine || !parent_in_engine {
        return Ok(None);
    }
    let old_parent = engine.read_parent(p.block_id.as_str())?;
    // New ops carry a 0-based `new_index`; position-scheme ops
    // carry the legacy sparse `new_position` (mapped to a slot).
    match p.new_index {
        Some(index) => engine.apply_move_block_to(
            p.block_id.as_str(),
            new_parent,
            usize::try_from(index.max(0)).unwrap_or(usize::MAX),
        )?,
        None => engine.apply_move_block(p.block_id.as_str(), new_parent, p.new_position)?,
    }
    let snap_opt = engine.read_block(p.block_id.as_str())?;
    let snap = snap_opt.ok_or_else(|| {
        AppError::validation(format!(
            "apply_move_block_via_loro: engine read_block returned None for {} \
             (a MoveBlock op presupposes the block exists)",
            p.block_id.as_str()
        ))
    })?;
    let old_siblings = engine.children_ordered_block_ids(old_parent.as_deref())?;
    // Same-parent reorder (the common DnD / moveUp / moveDown case):
    // source and target groups are identical, so reproject once. Only
    // fetch the second group when the parent actually changed.
    let new_siblings = if old_parent.as_deref() == snap.parent_id.as_deref() {
        Vec::new()
    } else {
        engine.children_ordered_block_ids(snap.parent_id.as_deref())?
    };
    drop(guard);
    Ok(Some((snap, old_parent, old_siblings, new_siblings)))
}

/// [`apply_move_block_via_loro`]'s tombstoned-ancestor arm: mirror the swept
/// cohort's tombstone onto the per-space engine INLINE rather than through
/// `ApplyEffects` + the `dispatch_delete_descendants` fan-out. The
/// op arm has no `DeleteBlock` record to hang a cohort off, and inline keeps
/// the engine mutation inside the caller's `for_space_recording` checkpoint
/// window, so a tx rollback rewinds it with everything else this op did.
/// Without it the engine keeps the subtree ALIVE while SQL says deleted, and
/// the next `reproject_block_deleted_at_from_engine` would resurrect the rows
/// — a self-perpetuating divergence.
fn mirror_swept_cohort_into_engine(
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
    cohort_ts: i64,
    cohort: &[String],
) -> Result<(), AppError> {
    let mut guard = state
        .registry
        .for_space_recording(space_id, device_id, &state.revert)?;
    let engine = guard.engine_mut();
    // The engine seed carries `deleted_at` as a String
    // slot; stringify the cohort timestamp exactly as
    // `apply_delete_block_via_loro` does.
    let marker = cohort_ts.to_string();
    for cohort_id in cohort {
        // A block projected SQL-only during a no-space window never
        // entered this engine; skip it rather than erroring (the same
        // `read_block` probe the delete arm uses).
        if engine.read_block(cohort_id.as_str())?.is_some() {
            engine.apply_delete_block(cohort_id.as_str(), &marker)?;
        }
    }
    drop(guard);
    Ok(())
}

/// Apply MoveBlock through the engine then project to SQL.
///
/// Engine `apply_move_block` writes parent_id + position via per-key
/// LWW; we read back the engine's post-apply snapshot and project
/// both fields into SQL. No sibling-shift on either side (see
/// projection helper's docstring for the rationale).
///
/// Off boot replay (see the tail's replay note), the tail runs
/// `super::sql_only::sweep_move_under_tombstoned_ancestor` before the tag
/// maintenance: a replayed move can land a LIVE block under a
/// TOMBSTONED ancestor (concurrent delete-on-A / move-on-B), which is the one
/// shape the local command path's `deleted_at IS NULL` probes make unreachable
/// locally. See that helper for why the answer is a sweep into the ancestor's
/// cohort rather than the local path's rejection — refusing a peer's op is the
/// divergence, not the cure.
///
/// The tail's OTHER half, the un-sweep
/// (`super::sql_only::unsweep_inherited_cohort_after_move`), is deliberately
/// NOT called here, and that is a statement about this function rather than a
/// gap. The un-sweep only ever fires on a subject whose own row is TOMBSTONED
/// (its tombstone was inherited from a concurrent cascade on its old parent).
/// The first statement of this function resolves the space with
/// `resolve_op_space`, which off boot replay is
/// [`agaric_store::space::resolve_block_space`] and filters
/// `deleted_at IS NULL` (AGENTS.md invariant #9), so off boot replay a
/// tombstoned subject never reaches this arm — it is routed to
/// [`super::sql_only::apply_move_block_sql_only`], where the un-sweep lives.
/// Calling it here too would be unreachable code, and the fallback-count
/// assertions in `move_convergence_tests` pin that routing. On boot replay a
/// subject SQL already shows tombstoned does reach this arm
/// (`resolve_op_space`) and needs no un-sweep: a local move needs a live
/// subject, so that tombstone is end state stamped by this move's own live
/// sweep or by a later op, never one the subject inherited when it moved.
///
///
/// Because the tombstoned-subject move runs on the engine-LESS arm, nothing
/// there clears the subject's per-space engine `deleted_at` register, which
/// the delete's `dispatch_delete_descendants` fan-out set for the whole
/// cohort — so on its own the SQL re-derivation would not survive the next
/// snapshot import (`reproject_block_deleted_at_from_engine` would take its
/// `Some(ts)` branch).
///
/// The mirror is NOT bolted on here: this arm never sees a tombstone to
/// un-sweep, so there is no call site here for it to live at, and a cohort
/// fan-out belongs outside this function either way. The cleared ids are
/// threaded out of the `sql_only` arm instead, and THIS function forwards
/// what its two fallback arms hand back. The engine arm itself always returns an empty
/// vec: it un-sweeps nothing, by the routing argument above. The mirror lands
/// in `materializer::handlers::apply::dispatch_unswept_cohort`, resolving the
/// space with [`agaric_store::space::resolve_soft_deleted_block_space`] as
/// the purge path does.
///
/// That it is a CRDT-visible resurrection propagated to the DELETING peer is
/// intended: the maintainer's ruling adopts exactly that semantics
/// (<https://github.com/jfolcini/agaric/issues/4204#issuecomment-5420988056>).
/// The canonical statement of the mechanism is on
/// `super::sql_only::unsweep_inherited_cohort_after_move`.
pub async fn apply_move_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &MoveBlockPayload,
    // The op is a replayed one (`ApplyMode::replay`), so SQL already holds the
    // ops after it.
    replay: bool,
    // The EXPLICIT boot-replay reprojection-deferral sink. `Some` only on
    // the boot-replay path (`ApplyMode::ReplaySuppressed`); `None` (every other
    // caller) reprojects inline. Replaces the retired ambient boot-replay
    // suppression global on `LoroState`.
    replay_dirty: Option<&super::ReplayDirtyParents>,
    // Returns the ids the tail's un-sweep cleared, forwarded from the
    // `sql_only` fallback arms (this arm itself never un-sweeps). See the
    // un-sweep note above.
) -> Result<Vec<String>, AppError> {
    use crate::loro::projection;

    let Some(space_id) = resolve_op_space(&mut *conn, &p.block_id, replay).await? else {
        super::sql_only_fallback::record(
            "move_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_move_block_sql_only(conn, p.clone()).await;
    };

    let parent = p.new_parent_id.as_ref();
    let space_id = doc_with(&state.registry, &p.block_id, parent, space_id);
    let engine_result: Option<MoveEngineResult> =
        move_block_in_engine(state, device_id, &space_id, p)?;
    let Some((snapshot, old_parent, old_siblings, new_siblings)) = engine_result else {
        super::sql_only_fallback::record(
            "move_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::EngineMissingTarget,
        );
        return apply_move_block_sql_only(conn, p.clone()).await;
    };

    projection::project_move_block_to_sql(conn, &snapshot).await?;
    // During boot replay both reprojections are suppressed and
    // deferred to a single end-of-replay reproject per touched parent from the
    // engine's final state. The `replay_dirty` sink is passed EXPLICITLY by the
    // replay caller (via `ApplyMode::ReplaySuppressed`). Record the same groups
    // the inline path would have reprojected — the source (old-parent) group
    // always, and the target (new-parent) group only when reparenting
    // (`!new_siblings.is_empty()`, the exact condition guarding the second
    // inline reproject). Without a sink (`replay_dirty == None`, a retried
    // replay op included) the reproject calls below are byte-identical to
    // before.
    if let Some(dirty) = replay_dirty {
        dirty.record(space_id.as_str(), old_parent.as_deref());
        if !new_siblings.is_empty() {
            dirty.record(space_id.as_str(), snapshot.parent_id.as_deref());
        }
    } else {
        // Reproject the source group (it shrank, or — for a same-parent move —
        // it is the single affected group). `new_siblings` is empty on a
        // same-parent move.
        projection::reproject_dense_positions(conn, &old_siblings).await?;
        if !new_siblings.is_empty() {
            projection::reproject_dense_positions(conn, &new_siblings).await?;
        }
    }
    // A remote move can land a LIVE block under a TOMBSTONED ancestor —
    // the concurrent delete-on-A / move-on-B merge. Sweep it into that
    // ancestor's trash cohort (the SAME rule the snapshot-import path
    // applies); see `sweep_move_under_tombstoned_ancestor` for why a sweep
    // rather than the local path's rejection is the convergent answer. The
    // `sql_only` arm runs the byte-identical tail, so the two arms cannot
    // drift — except on boot replay, where this arm does not sweep. SQL
    // already holds the ops after this move, so a tombstone above it may be a
    // later delete's, and sweeping would stamp the subject with state it never
    // had here; that delete's own replay stamps it if it is still under it.
    let swept = if replay {
        None
    } else {
        sweep_move_under_tombstoned_ancestor(&mut *conn, p.block_id.as_str()).await?
    };
    match swept {
        None => {
            tag_inheritance::recompute_subtree_inheritance(&mut *conn, p.block_id.as_str()).await?;
        }
        Some((cohort_ts, cohort)) => {
            mirror_swept_cohort_into_engine(state, device_id, &space_id, cohort_ts, &cohort)?;
        }
    }
    // The engine arm un-sweeps nothing (see this function's un-sweep
    // note), so there is never anything for the cohort mirror to do on
    // this path.
    Ok(Vec::new())
}

/// Apply RestoreBlock through the engine then project to SQL.
///
/// Engine apply for the SEED only + SQL projection that walks the
/// cohort via the descendants CTE. The per-descendant engine fan-out
/// lives in the helper `dispatch_restored`, which the kernel
/// runs next (the engine apply is idempotent, so re-running it is safe).
///
/// **Why the engine sees only the seed.** The engine's
/// `apply_restore_block` is per-block-id; walking descendants would
/// duplicate work that `dispatch_restored` already does
/// post-commit. The split keeps the engine API simple (1 block in, 1
/// mutation out) and keeps cohort semantics on the SQL side. If a
/// crash drops the fanout before a snapshot pass persists it, boot replay
/// re-applies the restore and reads its cohort back from the engine.
///
/// **Space resolution on a soft-deleted block.** `resolve_block_space`
/// filters `deleted_at IS NULL` (AGENTS.md invariant #9 — tombstones
/// must not participate in space resolution). But a `RestoreBlock` op
/// TARGETS a tombstoned block by definition, so the canonical resolver
/// returns `None`. We work around this by reading `parent_id` directly
/// from `blocks` (no `deleted_at` filter) and resolving the parent's
/// space — correct because the parent is in the same space as the
/// soft-deleted child by the per-space-tree invariant. When the block
/// has no parent (orphan / page-level restore), the path falls back to
/// the SQL-only restore.
///
/// Returns the restored ANCESTOR chain (the contiguous soft-deleted
/// ancestors above the block that the projection un-deleted in SQL). The caller
/// (`apply_op_tx`) surfaces it in `ApplyEffects::restored_ancestors` and fans it
/// out to the engine (`dispatch_restored`), mirroring the
/// descendant cohort fan-out. Without this the SQL un-deletes the ancestors but
/// the engine never hears, so the next reproject re-deletes them in SQL.
pub async fn apply_restore_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &RestoreBlockPayload,
) -> Result<Vec<String>, AppError> {
    use crate::loro::projection;
    use agaric_core::ulid::BlockId;

    // Read parent_id directly (the canonical resolver filters out
    // soft-deleted rows, which would always be the case here).
    let block_id_str = p.block_id.as_str();
    let parent_row = sqlx::query!("SELECT parent_id FROM blocks WHERE id = ?", block_id_str)
        .fetch_optional(&mut *conn)
        .await?;
    let resolution_anchor: BlockId = match parent_row.and_then(|r| r.parent_id) {
        Some(parent) => BlockId::from_trusted(&parent),
        None => p.block_id.clone(),
    };
    // Not `replay`: a restore may target a block under a parent that was
    // already tombstoned when it first ran (the restore takes that parent too), so a
    // tombstone on the anchor does not mean a later op stamped it.
    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &resolution_anchor, false).await?
    else {
        super::sql_only_fallback::record(
            "restore_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_restore_block_sql_only(conn, p.clone()).await;
    };
    let space_id = doc_with(&state.registry, &p.block_id, None, space_id);

    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        engine.apply_restore_block(p.block_id.as_str())?;
        drop(guard);
    }

    let restored_ancestors =
        projection::project_restore_block_to_sql(conn, p.block_id.as_str(), p.deleted_at_ref)
            .await?;

    // `project_restore_block_to_sql` also restores the contiguous
    // soft-deleted ANCESTOR chain above the block (closing the live-orphan
    // gap). Recompute tag inheritance from the TOPMOST now-live ancestor so
    // the whole reconnected subtree — not just the block's own subtree — is
    // refreshed, matching the command path (`restore_block_inner`). The walk
    // climbs `parent_id` from the block to the highest live ancestor; with no
    // restored ancestors it resolves to the block itself (unchanged
    // behaviour).
    let inheritance_root = topmost_live_ancestor(&mut *conn, p.block_id.as_str()).await?;
    tag_inheritance::recompute_subtree_inheritance(&mut *conn, &inheritance_root).await?;

    // Surface the restored ancestor chain so `apply_op_tx` can fan it
    // out to the per-space engine. The engine apply above targeted
    // only the SEED; the ancestors were un-deleted in SQL only.
    Ok(restored_ancestors)
}

/// Id of the highest LIVE ancestor reachable by walking `parent_id`
/// upward from `block_id` (the block itself if its parent is deleted/absent
/// or the parent walk yields no higher live row). Used to root the
/// tag-inheritance recompute after the ancestor chain has been restored, so
/// the whole reconnected subtree is refreshed.
///
/// `depth < 100` bounds runaway recursion on corrupted `parent_id` chains
/// (AGENTS.md invariant #9).
pub async fn topmost_live_ancestor(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<String, AppError> {
    // Walk live ancestors upward; the deepest (greatest depth) is the
    // topmost. All ancestors are live by this point (the chain was restored).
    // dynamic-sql: recursive variable-depth ancestor walk; not expressible as
    // a compile-checked `query!` macro.
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    let top = sqlx::query_scalar::<_, String>(
        "WITH RECURSIVE live_anc(id, parent_id, depth) AS ( \
             SELECT b.id, b.parent_id, 0 FROM blocks b \
             WHERE b.id = ? AND b.deleted_at IS NULL \
             UNION ALL \
             SELECT p.id, p.parent_id, a.depth + 1 FROM blocks p \
             INNER JOIN live_anc a ON p.id = a.parent_id \
             WHERE p.deleted_at IS NULL AND a.depth < 100 \
         ) \
         SELECT id FROM live_anc ORDER BY depth DESC LIMIT 1",
    )
    .bind(block_id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(top.unwrap_or_else(|| block_id.to_string()))
}

/// Apply PurgeBlock through the engine then run the SQL cascade.
///
/// Engine apply is per-block-id (deletes the seed's `blocks`,
/// `block_properties`, `block_tags` entries from the LoroDoc). The
/// SQL side then runs the full cascade inline — the cascade is much
/// wider than the engine state (purges agenda_cache, tags_cache,
/// fts_blocks, etc. that the engine doesn't model) so it stays in
/// this helper rather than getting absorbed into a projection. The
/// engine descendant state is handled by `apply_purge_block` itself,
/// which collects seed + descendants and prunes the whole subtree from
/// the LoroDoc — so this single seed call keeps the engine in parity with
/// the SQL cascade. The SQL cascade is the source of truth users observe.
/// The SQL-only fallback arm is taken only when no engine can be named: a
/// NULL `space_id`, or on boot replay (`replay`) an absent row and no engine
/// holding the block.
pub async fn apply_purge_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &PurgeBlockPayload,
    replay: bool,
) -> Result<Vec<String>, AppError> {
    // Is the block being purged ITSELF a registered space? Capture this
    // BEFORE the cascade's final `DELETE FROM blocks` fires migration 0089's
    // `spaces.id -> blocks(id) ON DELETE CASCADE`, which removes the registry
    // row. A registered space owns a per-space `loro_doc_state` snapshot row
    // (keyed by `space_id` == the space block's own id, deleted by the cascade
    // below) AND a live in-memory per-space engine; both must be torn down with
    // the purge, or the dead space's LoroDoc is rehydrated at every boot and
    // re-persisted indefinitely. Runtime `sqlx::query_scalar` (not the macro):
    // no `.sqlx` regen, matching this module's SQL-cascade helpers.
    // dynamic-sql: registered-space existence probe; runtime form keeps this
    // change out of the compile-checked `.sqlx` cache like its cascade siblings.
    let purged_block_is_space =
        sqlx::query_scalar::<_, i64>("SELECT EXISTS(SELECT 1 FROM spaces WHERE id = ?)")
            .bind(p.block_id.as_str())
            .fetch_one(&mut *conn)
            .await?
            != 0;

    // A purge targets an already SOFT-DELETED block, so the
    // canonical `resolve_block_space` (which filters `deleted_at IS NULL`)
    // returns `None` here — dropping the engine fan-out and clearing only
    // SQL, which leaves the per-space Loro tombstone in place to resurrect
    // the purged block on a snapshot-syncing peer. Resolve the space via the
    // soft-delete-tolerant reader (the denormalized `blocks.space_id` column
    // survives a soft-delete), captured BEFORE `purge_block_sql_cascade`
    // physically removes the row — mirroring the LOCAL purge path's
    // `capture_purge_engine_fanout` and the REMOTE delete/restore pre-capture
    // pattern. `engine.apply_purge_block` then prunes the whole subtree from
    // the LoroDoc (it collects seed + descendants internally), so a single
    // seed call clears the engine tombstone. A genuinely unresolvable space
    // (NULL `space_id`, pre-spaces data) still falls back to SQL-only.
    //
    // On boot replay SQL may already hold this purge, so the row is
    // gone and names no space; the engines that still hold the block do.
    //
    // Note a purged SPACE block takes the fallback arm off replay: a space
    // block carries `is_space = "true"`, never `space = <self>`, so its own
    // `blocks.space_id` is NULL and this resolve yields `None`. Off replay the
    // engine guard below is therefore only ever taken for a NON-space purge,
    // on the block's OWNING space (a DIFFERENT id than `p.block_id`) — so the
    // eviction at the end never targets an engine we are mid-applying through.
    // On replay the `spaces` row is gone too, so there is no eviction.
    let spaces =
        match agaric_store::space::resolve_soft_deleted_block_space(&mut *conn, &p.block_id).await?
        {
            Some(space_id) => vec![space_id],
            None if replay => state.registry.spaces_containing(p.block_id.as_str()),
            None => Vec::new(),
        };
    if spaces.is_empty() {
        super::sql_only_fallback::record(
            "purge_block",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    for space_id in &spaces {
        let mut guard = state
            .registry
            .for_space_recording(space_id, device_id, &state.revert)?;
        guard.engine_mut().apply_purge_block(p.block_id.as_str())?;
    }
    let fts_referrers = purge_block_sql_cascade(conn, p).await?;

    // The cascade above deleted this space's `loro_doc_state` row (see
    // `purge_block_sql_cascade`) in the SAME purge transaction. Now evict the
    // live per-space engine so no snapshot pass can re-persist the dead
    // space's CRDT state back into the just-deleted row, and boot
    // rehydration never sees it again. Eviction
    // runs AFTER the cascade and after any per-space engine guard above was
    // dropped, and takes only the registry MAP lock (never nested with an
    // engine lock), so it cannot deadlock (mirrors the registry's `clear`
    // detached-engine contract). Skipped for a non-space purge.
    if purged_block_is_space {
        state.registry.evict_space(
            &agaric_store::space::SpaceId::from_trusted(p.block_id.as_str()),
            &state.revert,
        );
    }
    Ok(fts_referrers)
}

/// [`purge_block_sql_cascade`]'s descendant set: materialise it ONCE into the
/// `_purge_descendants` TEMP table, then read from the table in each cascade
/// statement. Pre-refactor each statement re-evaluated the recursive
/// `descendants_cte_purge!()` CTE end-to-end against the same subtree (15×
/// walks per cascade), needlessly extending the writer-lock window.
///
/// Cleanup pattern: SQLite TEMP tables are connection-scoped and the
/// connection comes from a pool, so the table can outlive the handler unless
/// we explicitly DROP it. The defensive `DROP TABLE IF EXISTS` at the top
/// guards against a prior crash that leaked the table on this connection; the
/// explicit `DROP TABLE` at the bottom of the caller keeps the connection's
/// temp namespace clean for the next caller.
async fn collect_purge_descendants(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<(), AppError> {
    sqlx::query("DROP TABLE IF EXISTS _purge_descendants")
        .execute(&mut *conn)
        .await?;
    // Build the descendants set from the shared
    // `descendants_cte_purge!()` macro (single source of truth for the
    // purge CTE body — outer `deleted_at`-free filter, `depth < 100` cap)
    // rather than re-inlining it here. `concat!` is required because the
    // macro expands to a string literal that must be prefixed by the
    // `CREATE TEMP TABLE … AS` header and suffixed by the projection.
    sqlx::query(concat!(
        "CREATE TEMP TABLE _purge_descendants AS ",
        agaric_store::descendants_cte_purge!(),
        "SELECT id FROM descendants",
    ))
    .bind(block_id)
    .execute(&mut *conn)
    .await?;
    // `descendants_cte_purge!()` caps at `depth < 100`, so a subtree
    // deeper than 100 levels leaves the depth-101+ descendants OUT of
    // `_purge_descendants`. Since `blocks.parent_id` is a deferred FK with no
    // ON DELETE action, deleting the collected rows (whose deepest members are
    // the depth-100 parents of those stragglers) would leave dangling
    // `parent_id` references and abort the whole COMMIT opaquely under
    // `PRAGMA defer_foreign_keys = ON`. Extend the set one generation at a time
    // until it reaches a fixpoint, so the full subtree is consumed regardless
    // of depth. In the common (shallow) case the first extension INSERT matches
    // zero rows — everything within 100 levels is already collected — so this
    // is a single cheap no-op query; it only loops when the cap was actually
    // saturated, which we surface once as a `cascade_depth_saturated` warn.
    let mut cascade_depth_saturated = false;
    loop {
        let added = sqlx::query(
            "INSERT INTO _purge_descendants (id) \
             SELECT b.id FROM blocks b \
             WHERE b.parent_id IN (SELECT id FROM _purge_descendants) \
               AND b.id NOT IN (SELECT id FROM _purge_descendants)",
        )
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if added == 0 {
            break;
        }
        cascade_depth_saturated = true;
    }
    if cascade_depth_saturated {
        tracing::warn!(
            block_id,
            "purge cascade depth cap (100) saturated; extended the descendant \
             set to the full subtree to avoid a dangling-FK COMMIT abort"
        );
    }
    Ok(())
}

/// [`purge_block_sql_cascade`]'s block-to-block / block-to-tag relation rows:
/// `block_tags`, `block_tag_inherited`, `block_properties` (owned by the
/// subtree, then `value_ref` into it), `block_links`.
///
/// Precondition: `conn` is the connection [`collect_purge_descendants`] built
/// the `_purge_descendants` TEMP table on — every statement below reads it.
async fn delete_purge_relation_rows(conn: &mut sqlx::SqliteConnection) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM block_tags \
         WHERE block_id IN (SELECT id FROM _purge_descendants) \
            OR tag_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_tag_inherited \
         WHERE block_id IN (SELECT id FROM _purge_descendants) \
            OR tag_id IN (SELECT id FROM _purge_descendants) \
            OR inherited_from IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_properties \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    // block_properties: value_ref pointing into the subtree — DELETE the
    // property row rather than NULLing the ref. Under migration 0062's
    // exactly_one_value CHECK a `value_ref`-typed property has no other
    // typed value to fall back on, so a SET-NULL produces an invariant-
    // violating all-NULL row. Mirrors the equivalent crud.rs change
    // (see crud.rs:~1249 / 1613 / 2063 and migration 0062's header).
    sqlx::query(
        "DELETE FROM block_properties \
         WHERE value_ref IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    agaric_store::cache::purge_refs_from_lists(conn, "", "SELECT id FROM _purge_descendants", None)
        .await?;
    sqlx::query(
        "DELETE FROM block_links \
         WHERE source_id IN (SELECT id FROM _purge_descendants) \
            OR target_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`purge_block_sql_cascade`]'s per-block derived rows: `agenda_cache`,
/// `tags_cache`, `pages_cache`, `attachments`, `block_drafts`, `fts_blocks`,
/// `page_aliases`, `projected_agenda_cache`.
///
/// Precondition: `conn` is the connection [`collect_purge_descendants`] built
/// the `_purge_descendants` TEMP table on — every statement below reads it.
async fn delete_purge_derived_rows(conn: &mut sqlx::SqliteConnection) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM agenda_cache \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM tags_cache \
         WHERE tag_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM pages_cache \
         WHERE page_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM attachments \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM block_drafts \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM fts_blocks \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM page_aliases \
         WHERE page_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM projected_agenda_cache \
         WHERE block_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`purge_block_sql_cascade`]'s tail before `DELETE FROM blocks`:
/// `block_tag_refs`, `page_link_cache`, and a purged space's `loro_doc_state`
/// and `property_definitions`.
///
/// block_tag_refs / page_link_cache: both columns of each table FK
/// into blocks(id) ON DELETE CASCADE, so the final `DELETE FROM blocks`
/// under `defer_foreign_keys = ON` would clean these up implicitly.
/// We delete them explicitly anyway: the explicit list
/// above is the canonical record of every derived table PURGE touches,
/// and relying on the cascade silently leaks stale rows if a future
/// migration alters the FK or adds a block-referencing cache without
/// CASCADE. Delete rows referencing the purged subtree on EITHER FK
/// column.
///
/// Precondition: `conn` is the connection [`collect_purge_descendants`] built
/// the `_purge_descendants` TEMP table on — every statement below reads it.
async fn delete_purge_link_refs_and_doc_state(
    conn: &mut sqlx::SqliteConnection,
) -> Result<(), AppError> {
    sqlx::query(
        "DELETE FROM block_tag_refs \
         WHERE source_id IN (SELECT id FROM _purge_descendants) \
            OR tag_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM page_link_cache \
         WHERE source_page_id IN (SELECT id FROM _purge_descendants) \
            OR target_page_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    // A purged block that is itself a registered space owns a per-space
    // `loro_doc_state` snapshot row keyed by `space_id` (== the space block's
    // own id). Migration 0089 CASCADE-deletes the `spaces` REGISTRY row when the
    // block row goes (below), but `loro_doc_state` has NO FK into blocks/spaces,
    // so nothing else removes it — the dead space's full CRDT snapshot would be
    // rehydrated at every boot (`rehydrate_registry`) and re-persisted by the
    // periodic saver forever. Delete it here, in the SAME purge
    // transaction as the other cascade rows so the teardown is atomic with the
    // purge. Keyed on the whole purged subtree for consistency with the sibling
    // cascade deletes above; in practice only the seed can be a registered
    // space (spaces are top-level pages, never a descendant of another block),
    // so this matches at most one row. Runtime `sqlx::query` (not the `query!`
    // macro): no `.sqlx` regen, matching every sibling cascade delete.
    // dynamic-sql: subtree-scoped cascade delete driven by the `_purge_descendants`
    // temp table; not expressible as a compile-checked `query!` macro.
    sqlx::query(
        "DELETE FROM loro_doc_state \
         WHERE space_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    // A purged space's property definitions go with it. They are keyed
    // by `space_id` with no FK (0129), so nothing else removes them.
    // dynamic-sql: subtree-scoped cascade delete driven by the `_purge_descendants`
    // temp table; not expressible as a compile-checked `query!` macro.
    sqlx::query(
        "DELETE FROM property_definitions \
         WHERE space_id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// SQL-side purge cascade.
///
/// PURGE walks many tables — much broader than the engine's three
/// (`blocks`, `block_properties`, `block_tags`) — so it stays SQL-side
/// rather than being absorbed into a projection. Every row that
/// descends from the purged block must go. `depth < 100` is the
/// runaway-recursion guard.
///
/// Returns the live blocks left behind whose `((ref))` or `[[link]]` named the
/// subtree, their edges now unresolved, for the caller to re-strip once the
/// purge commits.
// `pub(crate)`: the inbound-purge parity test in
// `sync_protocol::tests` drives this LOCAL cascade against an oracle DB to
// assert remote-purge SQL == local-purge SQL across every derived table.
pub async fn purge_block_sql_cascade(
    conn: &mut sqlx::SqliteConnection,
    p: &PurgeBlockPayload,
) -> Result<Vec<String>, AppError> {
    let block_id = p.block_id.as_str();
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *conn)
        .await?;
    collect_purge_descendants(conn, block_id).await?;
    let fts_referrers = agaric_store::cache::unresolve_links_into_purged(
        conn,
        "",
        "SELECT id FROM _purge_descendants",
        None,
    )
    .await?;
    delete_purge_relation_rows(conn).await?;
    delete_purge_derived_rows(conn).await?;
    delete_purge_link_refs_and_doc_state(conn).await?;
    // A purged space's saved deltas go with its snapshot row. Keyed on
    // the seed, the only block of the subtree that can be a space.
    sqlx::query!("DELETE FROM loro_doc_delta WHERE space_id = ?", block_id)
        .execute(&mut *conn)
        .await?;
    crate::loro::projection::record_purged_groups(
        conn,
        "",
        "SELECT id FROM _purge_descendants",
        None,
    )
    .await?;
    sqlx::query(
        "DELETE FROM blocks \
         WHERE id IN (SELECT id FROM _purge_descendants)",
    )
    .execute(&mut *conn)
    .await?;
    crate::loro::projection::rank_purged_groups(conn).await?;
    // C: explicitly drop the temp table so the pooled
    // connection's temp namespace is empty for the next caller.
    sqlx::query("DROP TABLE _purge_descendants")
        .execute(&mut *conn)
        .await?;
    Ok(fts_referrers)
}

/// Apply AddTag through the engine then project to SQL.
///
/// Engine apply pushes the tag id onto the block's `block_tags` list
/// (idempotent — engine de-dupes). SQL projection writes the
/// `block_tags` row via `INSERT OR IGNORE`. Tag inheritance fanout
/// runs AFTER the projection. An unresolvable space falls back to the
/// SQL-only path.
pub async fn apply_add_tag_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &AddTagPayload,
    replay: bool,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, replay).await?
    else {
        super::sql_only_fallback::record(
            "add_tag",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_add_tag_sql_only(conn, p.clone()).await;
    };

    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        engine.apply_add_tag(p.block_id.as_str(), p.tag_id.as_str())?;
        drop(guard);
    }

    projection::project_add_tag_to_sql(conn, p.block_id.as_str(), p.tag_id.as_str()).await?;
    tag_inheritance::propagate_tag_to_descendants(
        &mut *conn,
        p.block_id.as_str(),
        p.tag_id.as_str(),
    )
    .await?;
    Ok(())
}

/// Apply RemoveTag through the engine then project to SQL.
///
/// Engine apply removes the tag id from the block's `block_tags` list
/// (idempotent — engine no-ops on missing tag). SQL projection
/// deletes the `block_tags` row. Tag inheritance cleanup runs AFTER
/// the projection. An unresolvable space falls back to the SQL-only
/// path.
pub async fn apply_remove_tag_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &RemoveTagPayload,
    replay: bool,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, replay).await?
    else {
        super::sql_only_fallback::record(
            "remove_tag",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_remove_tag_sql_only(conn, p.clone()).await;
    };

    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        engine.apply_remove_tag(p.block_id.as_str(), p.tag_id.as_str())?;
        drop(guard);
    }

    projection::project_remove_tag_to_sql(conn, p.block_id.as_str(), p.tag_id.as_str()).await?;
    tag_inheritance::remove_inherited_tag(&mut *conn, p.block_id.as_str(), p.tag_id.as_str())
        .await?;
    Ok(())
}

/// Apply AddPageAlias through the page's engine, then project it to SQL.
/// A page whose space does not resolve is projected without the
/// engine, as the other ops' SQL-only fallback is.
pub async fn apply_add_page_alias_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &AddPageAliasPayload,
    replay: bool,
) -> Result<(), AppError> {
    let page_id = p.page_id.as_str();
    if let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.page_id, replay).await?
    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        guard.engine_mut().apply_add_page_alias(page_id, &p.alias)?;
    } else {
        super::sql_only_fallback::record(
            "add_page_alias",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    crate::loro::projection::project_add_page_alias_to_sql(conn, page_id, &p.alias).await
}

/// Apply RemovePageAlias through the page's engine, then project it to SQL.
/// Same fallback as [`apply_add_page_alias_via_loro`].
pub async fn apply_remove_page_alias_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &RemovePageAliasPayload,
    replay: bool,
) -> Result<(), AppError> {
    let page_id = p.page_id.as_str();
    if let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.page_id, replay).await?
    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        guard
            .engine_mut()
            .apply_remove_page_alias(page_id, &p.alias)?;
    } else {
        super::sql_only_fallback::record(
            "remove_page_alias",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    crate::loro::projection::project_remove_page_alias_to_sql(conn, page_id, &p.alias).await
}

/// Apply AddAttachment through the block's engine, then project it to SQL.
/// A block whose space does not resolve is projected without the
/// engine, as the other ops' SQL-only fallback is.
pub async fn apply_add_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &AddAttachmentPayload,
    created_at: i64,
) -> Result<(), AppError> {
    // The undo of a removal puts the file back on a block in the Trash too.
    if let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, true).await?
    {
        let fields = crate::loro::engine::AttachmentFields::from_payload(p, created_at);
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        guard.engine_mut().apply_add_attachment(
            p.block_id.as_str(),
            p.attachment_id.as_str(),
            &fields,
        )?;
    } else {
        super::sql_only_fallback::record(
            "add_attachment",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    apply_add_attachment_tx(conn, p.clone(), created_at).await
}

/// Apply DeleteAttachment through the engine holding the attachment, then
/// project it to SQL. The engine entry becomes a tombstone stamped
/// `deleted_at`.
pub async fn apply_delete_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &DeleteAttachmentPayload,
    deleted_at: i64,
    replay: bool,
) -> Result<(), AppError> {
    let attachment_id = p.attachment_id.as_str();
    if let Some((space_id, block_id)) =
        resolve_attachment_doc(conn, state, attachment_id, replay).await?
    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        guard
            .engine_mut()
            .apply_delete_attachment(&block_id, attachment_id, deleted_at)?;
    } else {
        super::sql_only_fallback::record(
            "delete_attachment",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    apply_delete_attachment_tx(conn, p.clone()).await
}

/// Apply RenameAttachment through the engine holding the attachment, then
/// project it to SQL.
pub async fn apply_rename_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &RenameAttachmentPayload,
    replay: bool,
) -> Result<(), AppError> {
    let attachment_id = p.attachment_id.as_str();
    if let Some((space_id, block_id)) =
        resolve_attachment_doc(conn, state, attachment_id, replay).await?
    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        guard
            .engine_mut()
            .apply_rename_attachment(&block_id, attachment_id, &p.new_filename)?;
    } else {
        super::sql_only_fallback::record(
            "rename_attachment",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
    }
    apply_rename_attachment_tx(conn, p.clone()).await
}

/// The doc and block a delete or rename of `attachment_id` routes to; neither
/// payload names its block. The `attachments` row names it on every live
/// path. On boot replay a later op in the tail may have deleted the row
/// already, and a tombstoned block resolves to no space off replay; the
/// engine that holds the entry answers then.
async fn resolve_attachment_doc(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    attachment_id: &str,
    replay: bool,
) -> Result<Option<(agaric_store::space::SpaceId, String)>, AppError> {
    let block_id = sqlx::query_scalar!(
        r#"SELECT block_id AS "block_id!: String" FROM attachments WHERE id = ?"#,
        attachment_id
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(block_id) = block_id {
        let block = agaric_core::ulid::BlockId::from_trusted(&block_id);
        if let Some(space_id) =
            resolve_doc_space(&mut *conn, &state.registry, &block, replay).await?
        {
            return Ok(Some((space_id, block_id)));
        }
    }
    Ok(state.registry.find_attachment_block(attachment_id))
}

/// Apply DeleteProperty through the engine then project to SQL.
///
/// Engine apply removes the key from the block's properties map
/// (idempotent — engine no-ops on missing key). SQL projection runs
/// the per-key match (reserved key → UPDATE column to NULL;
/// non-reserved key → DELETE block_properties row). No
/// tag-inheritance fanout — properties don't propagate. An
/// unresolvable space falls back to the SQL-only path.
pub async fn apply_delete_property_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    device_id: &str,
    p: &DeletePropertyPayload,
    replay: bool,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let Some(space_id) =
        resolve_doc_space(&mut *conn, &state.registry, &p.block_id, replay).await?
    else {
        super::sql_only_fallback::record(
            "delete_property",
            super::sql_only_fallback::SqlOnlyFallbackReason::SpaceUnresolved,
        );
        return apply_delete_property_sql_only(conn, p.clone()).await;
    };

    {
        let mut guard = state
            .registry
            .for_space_recording(&space_id, device_id, &state.revert)?;
        let engine = guard.engine_mut();
        engine.apply_delete_property(p.block_id.as_str(), &p.key)?;
        drop(guard);
    }

    projection::project_delete_property_to_sql(conn, p.block_id.as_str(), &p.key).await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// SQL-only fallback helpers.
//
// Used by the `apply_*_via_loro` helpers when:
//
// - Space resolution fails (orphan block, no `space` ancestor,
//   pre-spaces row, fresh page-create with no `SetProperty(space)`
//   yet). These rows write SQL but skip the engine apply; a page's
//   subtree enters the engine when the page gets its space
//   (`hydrate_page_subtree_into_engine`).
// - The resolved space's engine tree is missing the block (or a
//   `MoveBlock`'s target parent).
//
// There is no "engine uninitialised" arm: `state: &LoroState` is a
// required parameter, constructed once in production at the
// top of `crate::run` and threaded down explicitly — not a
// process-global `OnceLock` that test scaffolding could forget to
// install.
//
// In production both arms are unreachable. The fallback exists so
// that ~55 materializer / recovery / sync_daemon tests can thread
// synthetic ops through `apply_op` against bare-block fixtures with
// no space chain.
// ---------------------------------------------------------------------------
