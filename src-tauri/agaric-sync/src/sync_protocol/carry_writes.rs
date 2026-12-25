//! What this device wrote on a page that another device had moved to another
//! space follows the page there.
//!
//! The import that takes the page out of its old doc records what the move had
//! not seen in `sync_deferred_purges.writes` ([`record_unseen_writes`]); a
//! local write on a block that no doc holds until the new one lands is added
//! to it (`agaric_engine::apply::awaiting_move`). The sweep that ends a pull
//! applies the record where the block is now ([`settle_what_moved`]), as
//! writes made there, and each only once: a later move sees them.
//!
//! The rule for two devices that changed the same thing: what the device that
//! did not move the page wrote is kept, unless it has written there since. A
//! property the two spaces define differently stays behind.
//!
//! A block this device had put on the page is in no new doc. It is seeded
//! there by this device alone, so there is one copy of it; on any other device
//! its row waits for that.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::apply::awaiting_move::{
    AS_SEEDED, RecordedWrite, WHILE_WAITING, has_writes_on_record, record_what_a_drop_lost,
    record_writes,
};
use agaric_engine::apply::loro_apply::{
    EngineWrite, move_time_after, prune_subtree_from_space_doc, seed_block_under, stamp_move,
};
use agaric_engine::loro::engine::{BlockWrite, LoroEngine, MergedCopies};
use agaric_engine::loro::projection::reproject_page_aliases_from_engine;
use agaric_engine::loro::registry::{Fate, LoroEngineRegistry};
use agaric_store::space::SpaceId;
use sqlx::SqliteConnection;

use super::loro_sync::{
    defer_to_the_sweep, keep_latest_moves, project_passes_abc, read_projection_states_from,
    reproject_rows,
};

/// Record what this device wrote on each of `left`, blocks that left
/// `space_id`'s doc, that the device which took them had not seen. A block it
/// had put on the page gets its rows as the purged node has them: another
/// device's writes on it can come with the same import, and only this device
/// takes the block to the new doc. The same for the copies the import
/// `merged` into another device's. Returns the blocks whose rows it wrote.
pub(super) async fn record_unseen_writes(
    tx: &mut SqliteConnection,
    engine: (&LoroEngineRegistry, &str, &SpaceId),
    (left, had): (impl Iterator<Item = &BlockId>, &loro::VersionVector),
    merged: &MergedCopies,
) -> Result<Vec<BlockId>, AppError> {
    let (registry, device_id, space_id) = engine;
    for copy in &merged.copies {
        record_what_a_drop_lost(tx, registry, device_id, (space_id, copy)).await?;
    }
    for (id, place) in &merged.unplaced {
        let place = recorded(space_id, WHILE_WAITING, std::slice::from_ref(place));
        record_writes(tx, id, false, &place).await?;
    }
    let left: HashSet<&str> = left.map(BlockId::as_str).collect();
    if left.is_empty() {
        return Ok(Vec::new());
    }
    let (dropped, unseen) = registry.with_engine(space_id, device_id, |engine| {
        (
            engine.dropped_copies(&left, had),
            engine.unseen_writes(&left, had),
        )
    })?;
    for copy in &dropped {
        record_what_a_drop_lost(tx, registry, device_id, (space_id, copy)).await?;
    }
    // Boxed for `clippy::large_futures`: few imports take a page.
    let mut rewritten = Box::pin(project_what_was_taken(tx, engine, (&left, had))).await?;
    let unseen = unseen?;
    // A purge wins over a move onto the purged page. Whether an unmarked one
    // is that, the sweep can tell (`fates_of`).
    let placed: HashSet<&str> = unseen
        .iter()
        .filter(|block| block.left_at.is_some())
        .filter(|block| placed_by(block.writes.iter()).is_some())
        .map(|block| block.block_id.as_str())
        .filter(|id| registry.spaces_containing(id).is_empty())
        .collect();
    rewritten.extend(project_purged_subtrees(tx, engine, &placed).await?);
    for block in &unseen {
        let edited = placed.contains(block.block_id.as_str())
            || (!block.created && block.writes.iter().any(BlockWrite::adds));
        let mut writes = recorded(space_id, block.left_at.unwrap_or(0), &block.writes);
        let place = |write: &&mut RecordedWrite| matches!(write.write, BlockWrite::Place { .. });
        if let Some(place) = writes.iter_mut().find(place).filter(|_| block.as_seeded) {
            place.left_at = AS_SEEDED;
        }
        record_writes(tx, &block.block_id, edited, &writes).await?;
    }
    Ok(rewritten)
}

fn recorded(space_id: &SpaceId, left_at: i64, writes: &[BlockWrite]) -> Vec<RecordedWrite> {
    let one = |write: &BlockWrite| RecordedWrite {
        space_id: space_id.as_str().to_owned(),
        left_at,
        write: write.clone(),
    };
    writes.iter().map(one).collect()
}

/// Where the last of `writes` that places the block puts it.
fn placed_by<'a>(
    writes: impl DoubleEndedIterator<Item = &'a BlockWrite>,
) -> Option<(&'a str, &'a [String])> {
    writes.rev().find_map(|write| match write {
        BlockWrite::Place { parent, after } => Some((parent.as_str(), after.as_slice())),
        _ => None,
    })
}

/// Write the rows of the blocks an import took from `space_id`'s doc, now in
/// none, as they were when another device moved them. This device can move
/// them on before the doc they went to lands, and takes them as its rows have
/// them.
async fn project_what_was_taken(
    tx: &mut SqliteConnection,
    engine: (&LoroEngineRegistry, &str, &SpaceId),
    (left, had): (&HashSet<&str>, &loro::VersionVector),
) -> Result<Vec<BlockId>, AppError> {
    let (registry, device_id, space_id) = engine;
    let taken = registry.with_engine(space_id, device_id, |engine| {
        engine.before_the_purges(left, had)
    })??;
    let mut written = Vec::new();
    for (mut before, taken) in taken {
        let mut ids = Vec::new();
        for id in taken {
            if registry.spaces_containing(&id).is_empty() && !has_writes_on_record(tx, &id).await? {
                ids.push(BlockId::from_trusted(&id));
            }
        }
        let (states, _, _) = read_projection_states_from(&mut before, &ids, &HashSet::new())?;
        project_passes_abc(tx, engine, &ids, &states).await?;
        let ids_only: Vec<&str> = ids.iter().map(BlockId::as_str).collect();
        defer_to_the_sweep(tx, &ids_only).await?;
        rederive_under(tx, &ids).await?;
        written.extend(ids);
    }
    Ok(written)
}

/// Write the rows of the blocks under each of `placed`, in no doc, from the
/// nodes the import purged.
async fn project_purged_subtrees(
    tx: &mut SqliteConnection,
    engine: (&LoroEngineRegistry, &str, &SpaceId),
    placed: &HashSet<&str>,
) -> Result<Vec<BlockId>, AppError> {
    if placed.is_empty() {
        return Ok(Vec::new());
    }
    let (registry, device_id, space_id) = engine;
    let mut nodes =
        registry.with_engine(space_id, device_id, |engine| engine.purged_subtrees(placed))??;
    nodes.retain(|(id, _)| registry.spaces_containing(id).is_empty());
    let ids: Vec<BlockId> = nodes
        .iter()
        .map(|(id, _)| BlockId::from_trusted(id))
        .collect();
    let (states, _, _) = registry.with_engine(space_id, device_id, |engine| {
        engine.reading_purged(&nodes, |engine| {
            read_projection_states_from(engine, &ids, &HashSet::new())
        })
    })??;
    project_passes_abc(tx, engine, &ids, &states).await?;
    let ids_only: Vec<&str> = ids.iter().map(BlockId::as_str).collect();
    defer_to_the_sweep(tx, &ids_only).await?;
    for id in &ids {
        agaric_store::block_descendants::rederive_page_and_space_ids(tx, id.as_str()).await?;
    }
    Ok(ids)
}

/// What [`settle_what_moved`] leaves of the deferred blocks.
pub(super) struct Settled {
    /// The blocks whose rows it wrote.
    pub changed: Vec<BlockId>,
    /// In no doc until a later pull: their rows stay.
    pub waiting: HashSet<String>,
    /// In no doc for good.
    pub purged: Vec<String>,
    /// As `purged`, but holding something this device wrote.
    pub edited: Vec<String>,
}

/// A row of `sync_deferred_purges`.
struct Deferred {
    id: String,
    edited: bool,
    writes: Vec<RecordedWrite>,
}

impl Deferred {
    /// Where this device put the block, if it did.
    fn place(&self) -> Option<(&str, &[String])> {
        placed_by(self.writes.iter().map(|recorded| &recorded.write))
    }
}

async fn deferred_blocks(tx: &mut SqliteConnection) -> Result<Vec<Deferred>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT block_id, edited AS "edited: bool", writes
           FROM sync_deferred_purges ORDER BY block_id"#
    )
    .fetch_all(tx)
    .await?;
    let mut deferred = Vec::with_capacity(rows.len());
    for row in rows {
        let mut writes: Vec<RecordedWrite> = serde_json::from_str(&row.writes)?;
        writes.sort_by_key(|write| write.left_at);
        deferred.push(Deferred {
            id: row.block_id,
            edited: row.edited,
            writes,
        });
    }
    Ok(deferred)
}

/// Settle the deferred blocks of pages that changed space: keep the copy moved
/// last, seed what this device put on a moved page, apply what it wrote, and
/// sort out which of the blocks no doc holds are purged and which wait.
pub(super) async fn settle_what_moved(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
) -> Result<Settled, AppError> {
    let (registry, _) = engines;
    let ids = sqlx::query_scalar!("SELECT block_id FROM sync_deferred_purges ORDER BY block_id")
        .fetch_all(&mut *tx)
        .await?;
    let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    let mut changed = keep_latest_moves(tx, engines, device_id, &ids).await?;
    let mut deferred = deferred_blocks(tx).await?;
    // Left to right, so each block finds the one before it in place.
    deferred.sort_by_key(|block| block.place().map(|(_, after)| after.len()));
    let unheld = deferred
        .iter()
        .map(|block| block.id.as_str())
        .filter(|id| registry.spaces_containing(id).is_empty())
        .collect();
    let fates = registry.fates_of(&unheld);
    let seeded = seed_placed_blocks(tx, engines, device_id, &deferred, &fates).await?;
    changed.extend(apply_writes(tx, engines, device_id, &deferred, &seeded).await?);
    drop_what_no_longer_is(tx, engines, device_id, &deferred).await?;
    let mut known = HashSet::new();
    changed.retain(|block| known.insert(block.clone()));
    rederive_under(tx, &changed).await?;

    deferred.retain(|block| registry.spaces_containing(&block.id).is_empty());
    let waiting = waiting_blocks(tx, registry, &deferred, &fates).await?;
    let mut settled = Settled {
        changed,
        waiting,
        purged: Vec::new(),
        edited: Vec::new(),
    };
    for block in deferred {
        if settled.waiting.contains(&block.id) {
            continue;
        }
        let bucket = if block.edited {
            &mut settled.edited
        } else {
            &mut settled.purged
        };
        bucket.push(block.id);
    }
    settled.edited.sort_unstable();
    settled.purged.sort_unstable();
    Ok(settled)
}

/// Seed each of `deferred` that this device put under a block of a page that
/// moved without it, once a doc holds that block. Returns the blocks it
/// seeded.
async fn seed_placed_blocks(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    deferred: &[Deferred],
    fates: &HashMap<String, Fate>,
) -> Result<HashSet<String>, AppError> {
    let (registry, revert) = engines;
    let mut seeded = HashSet::new();
    let mut pending: Vec<(&str, &str, &[String])> = deferred
        .iter()
        .filter(|block| registry.spaces_containing(&block.id).is_empty())
        .filter(|block| matches!(fates.get(&block.id), None | Some(Fate::LeftBehind { .. })))
        .filter_map(|block| Some((block.id.as_str(), block.place()?)))
        .map(|(id, (parent, after))| (id, parent, after))
        .collect();
    loop {
        let before = pending.len();
        let mut left = Vec::new();
        for (id, parent, after) in pending {
            // A block above it can have brought it along.
            if registry.spaces_containing(id).is_empty() {
                let block = BlockId::from_trusted(id);
                if !seed_block_under(tx, engines, device_id, &block, parent).await? {
                    left.push((id, parent, after));
                    continue;
                }
            }
            for space_id in registry.spaces_containing(id) {
                registry
                    .for_space_recording(&space_id, device_id, revert)?
                    .engine_mut()
                    .place_after(id, parent, after)?;
            }
            seeded.insert(id.to_owned());
        }
        pending = left;
        if pending.len() == before {
            return Ok(seeded);
        }
    }
}

/// Apply the recorded writes of each of `deferred` a doc holds, and write its
/// rows again. A block this device `seeded` came from its rows: they hold what
/// it wrote in the last doc the block was in, not in one before that.
///
/// Deletes come last: the rows under a deleted block go to the Trash with it,
/// and one of them can be on its way to a page in another space.
async fn apply_writes(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    deferred: &[Deferred],
    seeded: &HashSet<String>,
) -> Result<Vec<BlockId>, AppError> {
    let (registry, _) = engines;
    let held = held_with_writes(registry, deferred);
    let mut own_writes: HashMap<String, Vec<BlockWrite>> = HashMap::new();
    for (space_id, ids) in &held {
        own_writes
            .extend(registry.with_engine(space_id, device_id, |engine| engine.own_writes(ids))??);
    }
    let mut to_write = Vec::new();
    let mut deletes = Vec::new();
    for (space_id, block) in in_order(deferred, &held) {
        let id = block.id.as_str();
        let since: &[BlockWrite] = if seeded.contains(id) {
            &[]
        } else {
            own_writes.get(id).map_or(&[][..], Vec::as_slice)
        };
        let arrived_at = registry.with_engine(space_id, device_id, |e| e.moved_at(id))?;
        let writes = writes_to_apply(tx, (block, space_id), (since, arrived_at)).await?;
        let (gone, writes): (Vec<BlockWrite>, Vec<BlockWrite>) = writes
            .into_iter()
            .partition(|write| matches!(write, BlockWrite::Deleted(Some(_))));
        if !gone.is_empty() {
            deletes.push((id, gone));
        }
        if !writes.is_empty() || seeded.contains(id) {
            to_write.push((space_id.clone(), id, writes));
        }
    }
    let (mut changed, mut groups) =
        write_in_place(tx, engines, device_id, &to_write, seeded).await?;
    let mut last = Vec::new();
    for (id, gone) in deletes {
        if let [space_id] = registry.spaces_containing(id).as_slice() {
            last.push((space_id.clone(), id, gone));
        }
    }
    let (deleted, left) = write_in_place(tx, engines, device_id, &last, seeded).await?;
    changed.extend(deleted);
    groups.extend(left);
    changed.extend(rank_rows(tx, registry, device_id, &groups).await?);
    Ok(changed)
}

/// Write the positions of the blocks under each parent of `groups` as its doc
/// has them. Returns those blocks.
async fn rank_rows(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    groups: &BTreeSet<(SpaceId, String)>,
) -> Result<Vec<BlockId>, AppError> {
    let mut ranked = Vec::new();
    for (space_id, parent) in groups {
        let order = registry.with_engine(space_id, device_id, |engine| {
            engine.children_ordered_block_ids(Some(parent))
        })??;
        agaric_engine::loro::projection::reproject_dense_positions(tx, &order).await?;
        ranked.extend(order.iter().map(|id| BlockId::from_trusted(id)));
    }
    Ok(ranked)
}

/// Take from the rows of `deferred` the files and aliases the doc a move
/// brought each block to does not hold: removed before that move, in a doc the
/// block has left. An import leaves such rows alone, as the boot backfill may
/// not have reached them, but a move seeds all a block has.
async fn drop_what_no_longer_is(
    tx: &mut SqliteConnection,
    (registry, _): EngineWrite<'_>,
    device_id: &str,
    deferred: &[Deferred],
) -> Result<(), AppError> {
    for block in deferred {
        let id = block.id.as_str();
        let [space_id] = &registry.spaces_containing(id)[..] else {
            continue;
        };
        let held = registry.with_engine(space_id, device_id, |engine| {
            let Some(_) = engine.moved_at(id) else {
                return Ok::<_, AppError>(None);
            };
            let files = engine.read_attachments(id)?.unwrap_or_default();
            let aliases = engine.read_page_aliases(id)?.unwrap_or_default();
            Ok(Some((files, aliases)))
        })??;
        let Some((files, aliases)) = held else {
            continue;
        };
        let files: Vec<&str> = files.iter().map(|f| f.attachment_id.as_str()).collect();
        let files = serde_json::to_string(&files)?;
        sqlx::query!(
            "DELETE FROM attachments WHERE block_id = ? \
             AND id NOT IN (SELECT value FROM json_each(?))",
            id,
            files,
        )
        .execute(&mut *tx)
        .await?;
        reproject_page_aliases_from_engine(&mut *tx, id, &aliases).await?;
    }
    Ok(())
}

/// Write each block's `writes` in the doc named with it, and the rows they
/// change; a place in another doc takes the block there. Returns the blocks
/// whose rows it wrote and the parents whose blocks need their positions.
async fn write_in_place(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    writes: &[(SpaceId, &str, Vec<BlockWrite>)],
    seeded: &HashSet<String>,
) -> Result<(Vec<BlockId>, BTreeSet<(SpaceId, String)>), AppError> {
    let (registry, revert) = engines;
    let mut written: BTreeMap<SpaceId, Vec<BlockId>> = BTreeMap::new();
    let mut groups: BTreeSet<(SpaceId, String)> = BTreeSet::new();
    let mut places: Vec<(&str, (&str, &[String]))> = Vec::new();
    for (space_id, id, writes) in writes {
        let mut guard = registry.for_space_recording(space_id, device_id, revert)?;
        let engine = guard.engine_mut();
        let rewritten = written.entry(space_id.clone()).or_default();
        rewritten.push(BlockId::from_trusted(id));
        groups.extend(engine.read_parent(id)?.map(|p| (space_id.clone(), p)));
        for write in writes {
            if let BlockWrite::Place { parent, after } = write {
                places.push((*id, (parent, after)));
                continue;
            }
            if matches!(write, BlockWrite::Deleted(None)) {
                for under in stamped_with(engine, id, seeded)? {
                    engine.apply_restore_block(&under)?;
                    rewritten.push(BlockId::from_trusted(&under));
                }
            }
            engine.apply_block_write(id, write)?;
        }
    }
    let mut changed = Vec::new();
    for (id, (parent, after)) in top_down(places) {
        let Some(space_id) = registry.spaces_containing(id).into_iter().next() else {
            continue;
        };
        let here = {
            let mut guard = registry.for_space_recording(&space_id, device_id, revert)?;
            let engine = guard.engine_mut();
            groups.extend(engine.read_parent(id)?.map(|p| (space_id.clone(), p)));
            let here = engine.contains_block(parent);
            if here {
                engine.place_after(id, parent, after)?;
                groups.insert((space_id.clone(), parent.to_owned()));
            }
            here
        };
        if !here {
            // It is seeded there from its rows, in their order.
            let rows = std::mem::take(&mut written);
            changed.extend(reproject_rows(tx, engines, device_id, rows).await?);
            rank_rows(tx, registry, device_id, &groups).await?;
            let moved = move_across(tx, engines, device_id, id, (parent, after)).await?;
            if let Some((from, to)) = moved {
                groups.extend(from);
                groups.insert((to, parent.to_owned()));
            }
        }
        // The new parent can be in the Trash.
        for space_id in registry.spaces_containing(id) {
            let block = BlockId::from_trusted(id);
            written.entry(space_id).or_default().push(block);
        }
    }
    changed.extend(reproject_rows(tx, engines, device_id, written).await?);
    Ok((changed, groups))
}

/// `places`, each after the one that places its parent: until that one is done,
/// the parent can still be under the block, and the tree refuses a ring.
fn top_down<'a>(
    mut places: Vec<(&'a str, (&'a str, &'a [String]))>,
) -> Vec<(&'a str, (&'a str, &'a [String]))> {
    let parents: HashMap<&str, &str> = places.iter().map(|(id, (p, _))| (*id, *p)).collect();
    let above = |id: &&'a str| parents.get(id).copied();
    // Two records of different ages can ring: hence the bound.
    let depth = |id: &'a str| {
        let path = std::iter::successors(Some(id), above);
        path.take(places.len()).count()
    };
    let depths: HashMap<&str, usize> = parents.keys().map(|id| (*id, depth(id))).collect();
    places.sort_by_key(|(id, _)| depths.get(id).copied());
    places
}

/// The blocks of `deferred` with writes to apply, by the one doc that holds
/// each.
fn held_with_writes<'a>(
    registry: &LoroEngineRegistry,
    deferred: &'a [Deferred],
) -> BTreeMap<SpaceId, Vec<&'a str>> {
    let mut held: BTreeMap<SpaceId, Vec<&str>> = BTreeMap::new();
    for block in deferred.iter().filter(|block| !block.writes.is_empty()) {
        if let [space_id] = registry.spaces_containing(&block.id).as_slice() {
            held.entry(space_id.clone()).or_default().push(&block.id);
        }
    }
    held
}

/// The blocks `seeded` under `id` that have its Trash time. This device had
/// them live: their rows were stamped when the doc, which has `id` in the
/// Trash, landed.
fn stamped_with(
    engine: &LoroEngine,
    id: &str,
    seeded: &HashSet<String>,
) -> Result<Vec<String>, AppError> {
    let Some(at) = engine.read_deleted_at(id)? else {
        return Ok(Vec::new());
    };
    let mut stamped = BTreeSet::new();
    let under = engine.subtree_ids(id);
    for block in under.iter().filter(|block| seeded.contains(*block)) {
        for brought in engine.subtree_ids(block) {
            if engine.read_deleted_at(&brought)?.as_ref() == Some(&at) {
                stamped.insert(brought);
            }
        }
    }
    Ok(stamped.into_iter().collect())
}

/// Write what the rows of `changed` and of the blocks under them have from
/// the blocks above.
pub(super) async fn rederive_under(
    tx: &mut SqliteConnection,
    changed: &[BlockId],
) -> Result<(), AppError> {
    let ids = serde_json::to_string(changed)?;
    let tops = sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM blocks
           WHERE id IN (SELECT value FROM json_each(?1))
             AND (parent_id IS NULL OR parent_id NOT IN (SELECT value FROM json_each(?1)))"#,
        ids,
    )
    .fetch_all(&mut *tx)
    .await?;
    for top in &tops {
        agaric_store::block_descendants::rederive_page_and_space_ids(tx, top).await?;
        agaric_store::tag_inheritance::recompute_subtree_inheritance(tx, top).await?;
    }
    Ok(())
}

/// Those of `deferred` one doc holds, with its space, in the same order.
fn in_order<'a>(
    deferred: &'a [Deferred],
    held: &'a BTreeMap<SpaceId, Vec<&str>>,
) -> impl Iterator<Item = (&'a SpaceId, &'a Deferred)> {
    let space_of: HashMap<&str, &SpaceId> = held
        .iter()
        .flat_map(|(space_id, ids)| ids.iter().map(move |id| (*id, space_id)))
        .collect();
    deferred
        .iter()
        .filter_map(move |block| Some((*space_of.get(block.id.as_str())?, block)))
}

/// The last write of each slot in `block`'s record that still counts in
/// `space_id`'s doc, where a move put the block at `arrived_at` and this device
/// has written `since`.
async fn writes_to_apply(
    tx: &mut SqliteConnection,
    (block, space_id): (&Deferred, &SpaceId),
    (since, arrived_at): (&[BlockWrite], Option<i64>),
) -> Result<Vec<BlockWrite>, AppError> {
    let mut last: Vec<&RecordedWrite> = Vec::new();
    for write in &block.writes {
        last.retain(|earlier| !earlier.write.same_slot(&write.write));
        last.push(write);
    }
    // One the list names already is no later one where the node the block has is
    // older than what came after it there.
    let named = |write: &BlockWrite| block.writes.iter().any(|w| w.write.repeats(write));
    let is_later = |later: &BlockWrite, left_at: i64| {
        arrived_at.is_some_and(|at| at >= left_at) || !named(later)
    };
    let mut writes = Vec::new();
    for RecordedWrite {
        space_id: from,
        left_at,
        write,
    } in last
    {
        // One made here while the block waited is in `since`, or what a rename
        // made of it. A place may have been one this doc did not have yet.
        let is_place = matches!(write, BlockWrite::Place { .. });
        let made_here = from.as_str() == space_id.as_str() && !is_place;
        let superseded = *left_at == AS_SEEDED
            || since.iter().any(|later| {
                later.same_slot(write)
                    && if *left_at == WHILE_WAITING {
                        made_here
                    } else {
                        is_later(later, *left_at)
                    }
            });
        let applies = match write {
            BlockWrite::Property { key, .. } => {
                !superseded && defined_alike(tx, from, space_id.as_str(), key).await?
            }
            _ => !superseded,
        };
        if applies {
            writes.push(write.clone());
        }
    }
    Ok(writes)
}

/// Both spaces give `key` the same definition, or neither has one: the rule a
/// move goes by for the values the page carries.
async fn defined_alike(
    tx: &mut SqliteConnection,
    from: &str,
    to: &str,
    key: &str,
) -> Result<bool, AppError> {
    let definitions = sqlx::query!(
        "SELECT space_id, value_type, options, multiple FROM property_definitions \
         WHERE key = ?1 AND space_id IN (?2, ?3)",
        key,
        from,
        to,
    )
    .fetch_all(tx)
    .await?;
    let of = |space: &str| {
        definitions
            .iter()
            .find(|row| row.space_id == space)
            .map(|row| (&row.value_type, &row.options, row.multiple))
    };
    Ok(of(from) == of(to))
}

/// Move `id` under a block of another space's doc, as its page's own move
/// would. Returns the parent group it left, if any, and the space it went to;
/// `None` when no doc holds `parent`.
async fn move_across(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    id: &str,
    (parent, after): (&str, &[String]),
) -> Result<Option<(Option<(SpaceId, String)>, SpaceId)>, AppError> {
    let (registry, revert) = engines;
    let (Some(from), Some(to)) = (
        registry.spaces_containing(id).into_iter().next(),
        registry.spaces_containing(parent).into_iter().next(),
    ) else {
        return Ok(None);
    };
    let at = move_time_after(registry, id, agaric_store::db::now_ms())?;
    let docs = registry.versions();
    let old_parent = registry.with_engine(&from, device_id, |engine| engine.read_parent(id))??;
    prune_subtree_from_space_doc(tx, engines, device_id, id, &from, Some((at, None))).await?;
    seed_block_under(tx, engines, device_id, &BlockId::from_trusted(id), parent).await?;
    stamp_move(engines, device_id, id, &to, at, docs)?;
    registry
        .for_space_recording(&to, device_id, revert)?
        .engine_mut()
        .place_after(id, parent, after)?;
    Ok(Some((old_parent.map(|old| (from, old)), to)))
}

/// Those of `gone`, blocks no doc holds, that a later pull brings a doc for.
async fn waiting_blocks(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    gone: &[Deferred],
    fates: &HashMap<String, Fate>,
) -> Result<HashSet<String>, AppError> {
    let mut waiting: HashSet<String> = HashSet::new();
    let mut placed = Vec::new();
    for block in gone {
        match (fates.get(&block.id), block.place()) {
            (Some(Fate::OnItsWay), _) | (Some(Fate::LeftBehind { page_held: true }), None) => {
                waiting.insert(block.id.clone());
            }
            (Some(Fate::LeftBehind { .. }) | None, Some((parent, _))) => {
                placed.push((block.id.as_str(), parent));
            }
            _ => {}
        }
    }
    // A block this device placed waits as long as the one it is under.
    loop {
        let before = placed.len();
        placed.retain(|(id, parent)| {
            let waits = waiting.contains(*parent);
            if waits {
                waiting.insert((*id).to_owned());
            }
            !waits
        });
        if placed.len() == before {
            break;
        }
    }
    // A row under a purged one goes with it.
    loop {
        let staying = serde_json::to_string(&waiting)?;
        let parents = sqlx::query!(
            r#"SELECT id AS "id!", parent_id AS "parent_id!" FROM blocks
               WHERE parent_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))"#,
            staying,
        )
        .fetch_all(&mut *tx)
        .await?;
        let before = waiting.len();
        for row in parents {
            let purged = gone.iter().any(|block| block.id == row.parent_id)
                && !waiting.contains(&row.parent_id);
            if purged && registry.spaces_containing(&row.parent_id).is_empty() {
                waiting.remove(&row.id);
            }
        }
        if waiting.len() == before {
            return Ok(waiting);
        }
    }
}
