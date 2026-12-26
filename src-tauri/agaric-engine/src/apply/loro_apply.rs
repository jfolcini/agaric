//! Engine-routed apply handlers (`apply_*_via_loro`) plus the SQL
//! purge cascade. Each fn applies an op through the vault's Loro
//! engine then projects the result to SQL.

use super::*;
use crate::loro::doc_key::{DocKey, doc_of};
use crate::loro::engine::LoroEngine;
use crate::loro::shared::LoroState;

/// Run `write` on the engine when it holds `block_id`. `None`, counted under
/// `op`, when it does not: SQL then stands alone, and the integrity check
/// reports the gap.
pub fn on_engine_block<T>(
    state: &LoroState,
    device_id: &str,
    op: &'static str,
    block_id: &str,
    write: impl FnOnce(&mut LoroEngine) -> Result<T, AppError>,
) -> Result<Option<T>, AppError> {
    let mut guard = state
        .registry
        .for_doc_recording(&DocKey::vault(), device_id, &state.revert)?;
    let engine = guard.engine_mut();
    if engine.contains_block(block_id) {
        return write(engine).map(Some);
    }
    super::sql_only_fallback::record(op);
    Ok(None)
}

/// `block_id`'s text in the doc an edit of it is diffed against, or `None`
/// when the doc does not hold the block and the edit goes to SQL only.
///
/// The engine lock is released on return, so an import landing before the
/// edit's own apply is still overwritten; it has not been seen.
pub fn engine_block_content(
    state: &LoroState,
    device_id: &str,
    block_id: &agaric_core::ulid::BlockId,
) -> Result<Option<String>, AppError> {
    state
        .registry
        .with_engine(&DocKey::vault(), device_id, |engine| {
            engine.read_block_content(block_id.as_str())
        })?
}

/// Apply CreateBlock through the engine then project to SQL: the block's row,
/// its sibling group's dense ranks, the space of a page or tag created in one,
/// and the tags it inherits.
///
/// The SQL half runs in the caller's transaction. The engine half is taken back
/// by the caller's revert scope when that transaction aborts.
///
/// A create whose parent the engine lacks would land at the root of the tree,
/// so it goes to SQL alone ([`super::sql_only_fallback`]).
///
/// `created_at` is when the page came into its space. `chunk`: when `Some`, the
/// re-rank of the block's sibling group is left to the caller's
/// `ChunkAccumulator::flush`; `replay_dirty` leaves it to the end of boot
/// replay in the same way.
pub async fn apply_create_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &CreateBlockPayload,
    created_at: i64,
    chunk: Option<&mut super::ChunkAccumulator>,
    replay_dirty: Option<&super::ReplayDirtyParents>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    // A deferred re-rank reads the group at its flush: reading it per create
    // is what makes N creates into one group quadratic.
    let reproject_now = chunk.is_none() && replay_dirty.is_none();
    let block = p.block_id.as_str();
    let parent = p.parent_id.as_ref().map(agaric_core::ulid::BlockId::as_str);

    // The guard is `!Send`, so all engine work stays inside this block.
    let created = {
        let mut guard =
            state
                .registry
                .for_doc_recording(&DocKey::vault(), device_id, &state.revert)?;
        let engine = guard.engine_mut();
        if parent.is_some_and(|parent| !engine.contains_block(parent)) {
            None
        } else {
            engine.apply_create_payload(p, parent)?;
            if let Some(space) = &p.space_id {
                engine.place_in_space(block, space.as_str(), created_at)?;
            }
            let snapshot = engine.read_block(block)?.ok_or_else(|| {
                AppError::validation(format!("the engine lost block {block} it just created"))
            })?;
            let group = if reproject_now {
                Some(group_of_new_block(engine, parent, snapshot.position)?)
            } else {
                None
            };
            Some((snapshot, group))
        }
    };
    let Some((snapshot, group)) = created else {
        super::sql_only_fallback::record("create_block");
        return apply_create_block_sql_only(conn, p.clone()).await;
    };

    projection::project_create_block_to_sql(conn, &snapshot).await?;
    if (p.space_id.is_some() || p.block_type == "page")
        && let Some(space) = &snapshot.space
    {
        projection::project_space_to_sql(conn, block, Some(space)).await?;
    }
    if let Some(acc) = chunk {
        acc.record_reproject(DocKey::vault(), parent.map(str::to_owned));
    } else if let Some(dirty) = replay_dirty {
        dirty.record(DocKey::vault(), parent);
    } else if let Some(group) = group {
        rank_new_blocks(conn, &state.registry, device_id, &DocKey::vault(), &group).await?;
    }
    tag_inheritance::inherit_parent_tags(&mut *conn, block, parent).await
}

/// The siblings to rank after a create at `rank` under `parent`. The top level
/// holds every page and tag of the vault, so there it starts at the block
/// before the new one.
fn group_of_new_block(
    engine: &crate::loro::engine::LoroEngine,
    parent: Option<&str>,
    rank: i64,
) -> Result<NewInGroup, AppError> {
    let first_new = match parent {
        None => usize::try_from(rank.saturating_sub(1)).unwrap_or(0),
        Some(_) => 0,
    };
    let offset = first_new.saturating_sub(1);
    Ok(NewInGroup {
        parent: parent.map(str::to_owned),
        order: engine.children_ordered_block_ids_from(parent, offset)?,
        offset,
        first_new,
    })
}

/// Apply EditBlock through the engine then project to SQL.
pub async fn apply_edit_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &EditBlockPayload,
) -> Result<(), AppError> {
    let block = p.block_id.as_str();
    let snapshot = on_engine_block(state, device_id, "edit_block", block, |engine| {
        engine.apply_edit_via_diff_splice(block, &p.to_text)?;
        engine.read_block(block)
    })?;
    let Some(snapshot) = snapshot.flatten() else {
        return apply_edit_block_sql_only(conn, p.clone()).await;
    };
    crate::loro::projection::project_edit_block_to_sql(conn, &snapshot).await
}

/// Apply SetProperty through the engine then project to SQL.
///
/// The engine keeps the value's native type; the typed SQL columns are written
/// from the payload. `space` is where the page is, not a value of it, and is
/// written to SQL first: the engine half reads the rows it stamped.
/// `replayed_at` is the op's `created_at` on boot replay, `None` elsewhere.
pub async fn apply_set_property_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &SetPropertyPayload,
    replayed_at: Option<i64>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let block = p.block_id.as_str();
    if p.key == agaric_store::op::SPACE_PROPERTY_KEY {
        projection::project_set_property_to_sql(conn, p).await?;
        let space = sqlx::query_scalar!("SELECT space_id FROM blocks WHERE id = ?", block)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
        if let Some(space) = space {
            let space = agaric_store::space::SpaceId::from_trusted(&space);
            move_into_space(conn, state, device_id, p, &space, replayed_at).await?;
        }
        return Ok(());
    }
    on_engine_block(state, device_id, "set_property", block, |engine| {
        let value = crate::loro::engine::PropertyValue::from(p);
        engine.apply_set_property_typed(block, &p.key, &value)
    })?;
    projection::project_set_property_to_sql(conn, p).await
}

/// The engine half of a `space` op that resolved to `new_space`: seed the
/// blocks the doc lacks, and put the page there.
///
/// The page's blocks follow it. A page nested in it stays in the space it was
/// in, at the top level, or follows when there was none; and a page nested in
/// one of another space comes out from under it.
async fn move_into_space(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &SetPropertyPayload,
    new_space: &agaric_store::space::SpaceId,
    replayed_at: Option<i64>,
) -> Result<(), AppError> {
    let engines = (&state.registry, &state.revert);
    let block = p.block_id.as_str();
    hydrate_page_subtree_into_engine(
        conn,
        engines,
        device_id,
        &p.block_id,
        &doc_of(new_space),
        SeedRank::Stamp,
        replayed_at,
    )
    .await?;
    let Some(moved) = move_page_in_engine(engines, device_id, block, new_space, replayed_at)?
    else {
        return Ok(());
    };
    let rerooted = serde_json::to_string(&moved.rerooted)?;
    sqlx::query!(
        "UPDATE blocks SET parent_id = NULL WHERE id IN (SELECT value FROM json_each(?))",
        rerooted,
    )
    .execute(&mut *conn)
    .await?;
    for group in &moved.groups {
        crate::loro::projection::reproject_dense_positions(conn, group).await?;
    }
    for page in &moved.rerooted {
        tag_inheritance::recompute_subtree_inheritance(conn, page).await?;
    }
    crate::loro::projection::restamp_spaces_below(conn, std::slice::from_ref(&p.block_id)).await?;
    if moved.space != new_space.as_str() {
        let mut later = p.clone();
        later.value_ref = Some(agaric_core::ulid::BlockId::from_trusted(&moved.space));
        crate::loro::projection::project_set_property_to_sql(conn, &later).await?;
    }
    Ok(())
}

/// What [`move_page_in_engine`] did.
struct PageMove {
    /// The space the page is in now.
    space: String,
    /// The pages that came out from under another block, itself included.
    rerooted: Vec<String>,
    /// The sibling groups they changed, in order.
    groups: Vec<Vec<String>>,
}

/// Put `block` in `space`, after every move of it the doc holds. `None` when it
/// is there already. Boot replay runs a move the doc may hold a later one than;
/// that one stands.
fn move_page_in_engine(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    block: &str,
    space: &agaric_store::space::SpaceId,
    replayed_at: Option<i64>,
) -> Result<Option<PageMove>, AppError> {
    let mut guard = registry.for_doc_recording(&doc_of(space), device_id, revert)?;
    let engine = guard.engine_mut();
    let before = engine.space_of(block);
    if before.as_deref() == Some(space.as_str()) {
        return Ok(None);
    }
    if let (Some(at), Some(last)) = (replayed_at, engine.placed(block))
        && last.at >= at
    {
        return Ok(Some(PageMove {
            space: last.space,
            rerooted: Vec::new(),
            groups: Vec::new(),
        }));
    }
    let mut rerooted = match before {
        Some(_) => engine.detach_nested_pages(block)?,
        None => Vec::new(),
    };
    let old_parent = engine.read_parent(block)?;
    if old_parent.is_some() {
        engine.apply_move_block_to(block, None, usize::MAX)?;
        rerooted.push(block.to_owned());
    }
    let mut groups = Vec::new();
    if let Some(parent) = &old_parent {
        groups.push(engine.children_ordered_block_ids(Some(parent))?);
    }
    if !rerooted.is_empty() {
        groups.push(engine.children_ordered_block_ids(None)?);
    }
    let at = replayed_at.unwrap_or_else(agaric_store::db::now_ms);
    let after = engine.placed(block).map(|last| last.at.checked_add(1));
    let after = after.unwrap_or(Some(at)).ok_or_else(|| {
        AppError::validation(format!(
            "the time of page {block}'s last move is out of range"
        ))
    })?;
    engine.place_in_space(block, space.as_str(), at.max(after))?;
    Ok(Some(PageMove {
        space: space.as_str().to_owned(),
        rerooted,
        groups,
    }))
}

/// Name `space` on `page`'s node, as put there at `at`. A page that names it
/// already keeps its time, and one the engine lacks stays out.
pub fn place_page(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    page: &agaric_core::ulid::BlockId,
    space: &agaric_store::space::SpaceId,
    at: i64,
) -> Result<(), AppError> {
    let mut guard = registry.for_doc_recording(&doc_of(space), device_id, revert)?;
    let engine = guard.engine_mut();
    let there = engine.placed(page.as_str());
    if there.is_some_and(|there| there.space == space.as_str())
        || !engine.contains_block(page.as_str())
    {
        return Ok(());
    }
    engine.place_in_space(page.as_str(), space.as_str(), at)
}

/// Record on `block_id`, just seeded into `doc_key`'s doc, the move that
/// brought it there: when, and what this device had of each of `docs`.
pub fn stamp_move(
    (registry, revert): EngineWrite<'_>,
    device_id: &str,
    block_id: &str,
    doc_key: &DocKey,
    at: i64,
    docs: Vec<(DocKey, Vec<u8>)>,
) -> Result<(), AppError> {
    let docs = docs
        .into_iter()
        .map(|(doc_key, vv)| (doc_key.as_str().to_owned(), vv))
        .collect();
    let mut guard = registry.for_doc_recording(doc_key, device_id, revert)?;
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
    let Some(to) = engines.0.docs_containing(parent).into_iter().next() else {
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
        let mut guard = engines.0.for_doc_recording(&to, device_id, engines.1)?;
        let engine = guard.engine_mut();
        if let Some(at) = engine.moved_at(parent) {
            engine.stamp_moved_at(block, at)?;
        }
    }
    agaric_store::block_descendants::rederive_page_and_space_ids(conn, block).await?;
    tag_inheritance::recompute_subtree_inheritance(conn, block).await?;
    Ok(true)
}

/// Drop `block_id`'s subtree from `old_doc` before it is seeded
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
    old_doc: &DocKey,
    left_at: Option<(i64, Option<crate::loro::engine::MoveSaw>)>,
) -> Result<(), AppError> {
    use crate::loro::projection;

    let (detached, groups) = {
        let mut guard = registry.for_doc_recording(old_doc, device_id, revert)?;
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
    state: &LoroState,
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
        renest_page(conn, state, device_id, &doc_of(space_id), &placement).await?;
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
    state: &LoroState,
    device_id: &str,
    doc_key: &DocKey,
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
            .for_doc_recording(doc_key, device_id, &state.revert)?;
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
    state: &LoroState,
    device_id: &str,
    space_id: &agaric_store::space::SpaceId,
) -> Result<(), AppError> {
    let block_id = agaric_core::ulid::BlockId::from_trusted(space_id.as_str());
    hydrate_page_subtree_into_engine(
        tx,
        (&state.registry, &state.revert),
        device_id,
        &block_id,
        &doc_of(space_id),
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

/// A sibling group new blocks went into.
struct NewInGroup {
    parent: Option<String>,
    /// The group's order with them, from index `offset` on.
    order: Vec<String>,
    offset: usize,
    /// The index, in the whole group, of the first new block.
    first_new: usize,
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
    doc_key: &DocKey,
    nodes: &[SeedNode],
    sql_ranks: Option<&std::collections::HashMap<String, i64>>,
    only: Option<&std::collections::HashSet<String>>,
) -> Result<Vec<NewInGroup>, AppError> {
    let mut guard = registry.for_doc_recording(doc_key, device_id, revert)?;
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
) -> Result<Vec<NewInGroup>, AppError> {
    let mut groups = Vec::with_capacity(parents.len());
    for parent in parents {
        if let (None, Some(first_new)) = (&parent, roots_before) {
            let offset = first_new.saturating_sub(1);
            groups.push(NewInGroup {
                order: engine.children_ordered_block_ids_from(None, offset)?,
                parent,
                offset,
                first_new,
            });
            continue;
        }
        let order = engine.children_ordered_block_ids(parent.as_deref())?;
        let first_new = order
            .iter()
            .position(|id| seeded.contains(id.as_str()))
            .unwrap_or(0);
        groups.push(NewInGroup {
            parent,
            order,
            offset: 0,
            first_new,
        });
    }
    Ok(groups)
}

/// Rank `group` from its first new block on, or whole when the sibling before
/// that is off its rank.
async fn rank_new_blocks(
    conn: &mut sqlx::SqliteConnection,
    registry: &crate::loro::registry::LoroEngineRegistry,
    device_id: &str,
    doc_key: &DocKey,
    group: &NewInGroup,
) -> Result<(), AppError> {
    use crate::loro::projection;

    if !projection::reproject_dense_tail(conn, &group.order, group.offset, group.first_new).await? {
        let order = whole_group_order(registry, device_id, doc_key, group)?;
        return projection::reproject_dense_positions(conn, &order).await;
    }
    // The whole-group write the tail replaces, as its oracle. Debug builds
    // only, so a bench (built with `test-util`, without debug assertions)
    // times the tail alone.
    #[cfg(any(test, feature = "test-util"))]
    if cfg!(debug_assertions) {
        let order = crate::loro::engine::sibling_read_spy::uncounted(|| {
            whole_group_order(registry, device_id, doc_key, group)
        })?;
        projection::assert_dense_positions(conn, &order).await?;
    }
    Ok(())
}

/// The whole sibling order of `group`, read again from the engine when it
/// holds only the tail.
fn whole_group_order<'a>(
    registry: &crate::loro::registry::LoroEngineRegistry,
    device_id: &str,
    doc_key: &DocKey,
    group: &'a NewInGroup,
) -> Result<std::borrow::Cow<'a, [String]>, AppError> {
    if group.offset == 0 {
        return Ok(std::borrow::Cow::Borrowed(&group.order));
    }
    let mut guard = registry.for_doc(doc_key, device_id)?;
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

/// Seed into the engine the blocks of a page that SQL alone holds, with
/// everything they carry.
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
/// The seeded nodes carry each block's `block_properties` and `block_tags`
/// rows, or a peer importing the export would not receive them, plus the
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
/// The seed goes through `for_doc_recording`, so a caller that armed
/// `CommandTx::arm_engine_rollback` has it rewound if its tx aborts. An
/// unarmed caller keeps the seeded nodes, which are idempotent and self-correct
/// on retry.
pub async fn hydrate_page_subtree_into_engine(
    conn: &mut sqlx::SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    page_id: &agaric_core::ulid::BlockId,
    doc_key: &DocKey,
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
    let mut nodes: Vec<SeedNode> = Vec::with_capacity(rows.len());
    for row in rows {
        nodes.push(read_seed_node(conn, row).await?);
    }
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
        doc_key,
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
        if seeded_in_step {
            rank_new_blocks(conn, engines.0, device_id, doc_key, group).await?;
        } else {
            let order = whole_group_order(engines.0, device_id, doc_key, group)?;
            projection::reproject_dense_positions(conn, &order).await?;
        }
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
/// The engine marks the seed here with the time SQL stamps; the kernel's
/// `dispatch_delete_descendants` marks the rest of the cohort next.
pub async fn apply_delete_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &DeleteBlockPayload,
    now: i64,
) -> Result<(), AppError> {
    let block = p.block_id.as_str();
    on_engine_block(state, device_id, "delete_block", block, |engine| {
        engine.apply_delete_block(block, &now.to_string())
    })?;
    crate::loro::projection::project_delete_block_to_sql(conn, block, now).await?;
    // Sweep inherited tag rows for the deleted subtree.
    tag_inheritance::remove_subtree_inherited(&mut *conn, block).await?;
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
    state: &LoroState,
    device_id: &str,
    p: &MoveBlockPayload,
) -> Result<Option<MoveEngineResult>, AppError> {
    let mut guard = state
        .registry
        .for_doc_recording(&DocKey::vault(), device_id, &state.revert)?;
    let engine = guard.engine_mut();
    let new_parent = p
        .new_parent_id
        .as_ref()
        .map(agaric_core::ulid::BlockId::as_str);
    // A block moved under a parent the engine lacks would land at the root.
    let block_in_engine = engine.contains_block(p.block_id.as_str());
    let parent_in_engine = new_parent.is_none_or(|pid| engine.contains_block(pid));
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

/// [`apply_move_block_via_loro`]'s tombstoned-ancestor arm: mark the swept
/// cohort in the engine in this op's own revert scope. Left out, the engine
/// would keep the subtree alive while SQL says deleted, and the next import
/// would bring the rows back.
fn mirror_swept_cohort_into_engine(
    state: &LoroState,
    device_id: &str,
    cohort_ts: i64,
    cohort: &[String],
) -> Result<(), AppError> {
    let mut guard = state
        .registry
        .for_doc_recording(&DocKey::vault(), device_id, &state.revert)?;
    let engine = guard.engine_mut();
    let marker = cohort_ts.to_string();
    for id in cohort {
        if engine.contains_block(id) {
            engine.apply_delete_block(id, &marker)?;
        }
    }
    Ok(())
}

/// Apply MoveBlock through the engine then project to SQL, and re-rank the
/// sibling groups it changed.
///
/// A live block moved under a tombstoned one joins that one's cohort
/// (`super::sql_only::sweep_move_under_tombstoned_ancestor`), and one that was
/// in the Trash only because its old parent was comes back
/// (`super::sql_only::unsweep_inherited_cohort_after_move`, #4204). Neither
/// runs on boot replay: SQL already holds the ops after this one, so the
/// tombstone may be a later op's.
///
/// Returns the ids the un-sweep cleared, for the caller to mirror into the
/// engine. `replay_dirty` leaves the re-rank to the end of boot replay.
pub async fn apply_move_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &MoveBlockPayload,
    replay: bool,
    replay_dirty: Option<&super::ReplayDirtyParents>,
) -> Result<Vec<String>, AppError> {
    use crate::loro::projection;

    let block = p.block_id.as_str();
    let Some((snapshot, old_parent, old_siblings, new_siblings)) =
        move_block_in_engine(state, device_id, p)?
    else {
        super::sql_only_fallback::record("move_block");
        return apply_move_block_sql_only(conn, p.clone()).await;
    };

    let inherited = if replay {
        None
    } else {
        inherited_cohort_before_move(&mut *conn, block).await?
    };
    projection::project_move_block_to_sql(conn, &snapshot).await?;
    // The source group always; the target group only when the parent changed.
    if let Some(dirty) = replay_dirty {
        dirty.record(DocKey::vault(), old_parent.as_deref());
        if !new_siblings.is_empty() {
            dirty.record(DocKey::vault(), snapshot.parent_id.as_deref());
        }
    } else {
        projection::reproject_dense_positions(conn, &old_siblings).await?;
        if !new_siblings.is_empty() {
            projection::reproject_dense_positions(conn, &new_siblings).await?;
        }
    }
    let unswept = match inherited {
        Some(at) => unsweep_inherited_cohort_after_move(&mut *conn, block, at).await?,
        None => Vec::new(),
    };
    let swept = if replay {
        None
    } else {
        sweep_move_under_tombstoned_ancestor(&mut *conn, block).await?
    };
    match swept {
        None => tag_inheritance::recompute_subtree_inheritance(&mut *conn, block).await?,
        Some((cohort_ts, cohort)) => {
            mirror_swept_cohort_into_engine(state, device_id, cohort_ts, &cohort)?;
        }
    }
    agaric_store::cache::insert_missing_pages_cache_rows(&mut *conn, &unswept).await?;
    Ok(unswept)
}

/// Apply RestoreBlock through the engine then project to SQL.
///
/// The engine restores the seed here; the kernel's `dispatch_restored` restores
/// the rest of the cohort next. Returns the contiguous tombstoned ancestors
/// above the block that the projection brought back too, for the same fan-out.
pub async fn apply_restore_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &RestoreBlockPayload,
) -> Result<Vec<String>, AppError> {
    let block = p.block_id.as_str();
    on_engine_block(state, device_id, "restore_block", block, |engine| {
        engine.apply_restore_block(block)
    })?;
    let restored_ancestors =
        crate::loro::projection::project_restore_block_to_sql(conn, block, p.deleted_at_ref)
            .await?;
    // From the topmost now-live ancestor, so the whole reconnected subtree is
    // refreshed.
    let inheritance_root = topmost_live_ancestor(&mut *conn, block).await?;
    tag_inheritance::recompute_subtree_inheritance(&mut *conn, &inheritance_root).await?;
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
/// The SQL-only fallback arm is taken only when no engine holds the block.
pub async fn apply_purge_block_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &PurgeBlockPayload,
) -> Result<Vec<String>, AppError> {
    let block = p.block_id.as_str();
    on_engine_block(state, device_id, "purge_block", block, |engine| {
        engine.apply_purge_block(block)
    })?;
    purge_block_sql_cascade(conn, p).await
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
/// `block_tag_refs`, `page_link_cache`, and a purged space's
/// `property_definitions`.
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
async fn delete_purge_link_refs_and_defs(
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
    delete_purge_link_refs_and_defs(conn).await?;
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
pub async fn apply_add_tag_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &AddTagPayload,
) -> Result<(), AppError> {
    let (block, tag) = (p.block_id.as_str(), p.tag_id.as_str());
    on_engine_block(state, device_id, "add_tag", block, |engine| {
        engine.apply_add_tag(block, tag)
    })?;
    crate::loro::projection::project_add_tag_to_sql(conn, block, tag).await?;
    tag_inheritance::propagate_tag_to_descendants(&mut *conn, block, tag).await?;
    Ok(())
}

/// Apply RemoveTag through the engine then project to SQL.
pub async fn apply_remove_tag_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &RemoveTagPayload,
) -> Result<(), AppError> {
    let (block, tag) = (p.block_id.as_str(), p.tag_id.as_str());
    on_engine_block(state, device_id, "remove_tag", block, |engine| {
        engine.apply_remove_tag(block, tag)
    })?;
    crate::loro::projection::project_remove_tag_to_sql(conn, block, tag).await?;
    tag_inheritance::remove_inherited_tag(&mut *conn, block, tag).await?;
    Ok(())
}

/// Apply AddPageAlias through the engine, then project it to SQL.
pub async fn apply_add_page_alias_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &AddPageAliasPayload,
) -> Result<(), AppError> {
    let page = p.page_id.as_str();
    on_engine_block(state, device_id, "add_page_alias", page, |engine| {
        engine.apply_add_page_alias(page, &p.alias)
    })?;
    crate::loro::projection::project_add_page_alias_to_sql(conn, page, &p.alias).await
}

/// Apply RemovePageAlias through the engine, then project it to SQL.
pub async fn apply_remove_page_alias_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &RemovePageAliasPayload,
) -> Result<(), AppError> {
    let page = p.page_id.as_str();
    on_engine_block(state, device_id, "remove_page_alias", page, |engine| {
        engine.apply_remove_page_alias(page, &p.alias)
    })?;
    crate::loro::projection::project_remove_page_alias_to_sql(conn, page, &p.alias).await
}

/// Apply AddAttachment through the engine, then project it to SQL.
pub async fn apply_add_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &AddAttachmentPayload,
    created_at: i64,
) -> Result<(), AppError> {
    let block = p.block_id.as_str();
    on_engine_block(state, device_id, "add_attachment", block, |engine| {
        let fields = crate::loro::engine::AttachmentFields::from_payload(p, created_at);
        engine.apply_add_attachment(block, p.attachment_id.as_str(), &fields)
    })?;
    apply_add_attachment_tx(conn, p.clone(), created_at).await
}

/// Apply DeleteAttachment through the engine, then project it to SQL. The
/// engine entry becomes a tombstone stamped `deleted_at`.
pub async fn apply_delete_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &DeleteAttachmentPayload,
    deleted_at: i64,
) -> Result<(), AppError> {
    let attachment = p.attachment_id.as_str();
    let block = attachment_block(conn, state, attachment).await?;
    on_engine_block(state, device_id, "delete_attachment", &block, |engine| {
        engine.apply_delete_attachment(&block, attachment, deleted_at)
    })?;
    apply_delete_attachment_tx(conn, p.clone()).await
}

/// Apply RenameAttachment through the engine, then project it to SQL.
pub async fn apply_rename_attachment_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &RenameAttachmentPayload,
) -> Result<(), AppError> {
    let attachment = p.attachment_id.as_str();
    let block = attachment_block(conn, state, attachment).await?;
    on_engine_block(state, device_id, "rename_attachment", &block, |engine| {
        engine.apply_rename_attachment(&block, attachment, &p.new_filename)
    })?;
    apply_rename_attachment_tx(conn, p.clone()).await
}

/// The block of `attachment_id`, which neither a delete nor a rename names. On
/// boot replay a later op may have deleted the row already; the engine's entry
/// answers then. Empty when neither holds it.
async fn attachment_block(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    attachment_id: &str,
) -> Result<String, AppError> {
    let block_id = sqlx::query_scalar!(
        r#"SELECT block_id AS "block_id!: String" FROM attachments WHERE id = ?"#,
        attachment_id
    )
    .fetch_optional(&mut *conn)
    .await?;
    let in_engine = || state.registry.find_attachment_block(attachment_id);
    Ok(block_id
        .or_else(|| in_engine().map(|(_, block)| block))
        .unwrap_or_default())
}

/// Apply DeleteProperty through the engine then project to SQL.
pub async fn apply_delete_property_via_loro(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
    p: &DeletePropertyPayload,
) -> Result<(), AppError> {
    let block = p.block_id.as_str();
    on_engine_block(state, device_id, "delete_property", block, |engine| {
        engine.apply_delete_property(block, &p.key)
    })?;
    crate::loro::projection::project_delete_property_to_sql(conn, block, &p.key).await
}
