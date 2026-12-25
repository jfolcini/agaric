//! What this device wrote on a page that another device had moved to another
//! space follows the page there.
//!
//! The import that takes the page out of its old doc records what the move had
//! not seen in `sync_deferred_purges.writes` ([`record_unseen_writes`]); a
//! local write on a block in that table, or put under one, is added to it
//! (`agaric_engine::apply::awaiting_move`). The sweep that ends a pull applies
//! the record where the block is now ([`settle_what_moved`]), as writes made
//! there, and each only once: a later move sees them.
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
    AS_SEEDED, RecordedWrite, record_unseen, record_what_a_restore_brings,
    record_what_the_moves_lacked, recorded_writes,
};
use agaric_engine::apply::loro_apply::{
    EngineWrite, move_time_after, prune_subtree_from_space_doc, seed_block_under, stamp_move,
};
use agaric_engine::loro::engine::{BlockWrite, LoroEngine, UnseenWrites};
use agaric_engine::loro::projection::reproject_page_aliases_from_engine;
use agaric_engine::loro::registry::{Fate, LoroEngineRegistry};
use agaric_store::space::SpaceId;
use sqlx::SqliteConnection;

use super::loro_sync::{
    defer_to_the_sweep, keep_latest_moves, project_pass_a, project_pass_b, project_pass_c,
    read_projection_states_from, reproject_rows,
};

/// Record what this device wrote on each of `left`, blocks that left
/// `space_id`'s doc, that the device which took them had not seen. A block it
/// had put on the page gets its rows as the purged node has them: another
/// device's writes on it can come with the same import, and only this device
/// takes the block to the new doc. Returns the blocks whose rows it wrote.
pub(super) async fn record_unseen_writes(
    tx: &mut SqliteConnection,
    engine: (&LoroEngineRegistry, &str, &SpaceId),
    left: impl Iterator<Item = &BlockId>,
    had: &loro::VersionVector,
) -> Result<Vec<BlockId>, AppError> {
    let (registry, device_id, space_id) = engine;
    let left: HashSet<&str> = left.map(BlockId::as_str).collect();
    if left.is_empty() {
        return Ok(Vec::new());
    }
    let at = (space_id, device_id);
    record_what_the_moves_lacked(tx, registry, at, &left, had).await?;
    let mut unseen = registry.with_engine(space_id, device_id, |engine| {
        engine.unseen_writes(space_id.as_str(), &left, had)
    })??;
    drop_what_was_written_since(registry, device_id, &mut unseen)?;
    // A purge wins over a move onto the purged page. Whether an unmarked one
    // is that, the sweep can tell (`fates_of`).
    let placed: HashSet<&str> = unseen
        .iter()
        .filter(|block| block.left)
        .filter(|block| placed_by(block.writes.iter()).is_some())
        .map(|block| block.block_id.as_str())
        .filter(|id| registry.spaces_containing(id).is_empty())
        .collect();
    let rewritten = project_purged_subtrees(tx, engine, &placed).await?;
    let mut by_block: BTreeMap<&str, (bool, Vec<RecordedWrite>)> = BTreeMap::new();
    for block in &unseen {
        let edited = placed.contains(block.block_id.as_str())
            || (!block.created && block.writes.iter().any(BlockWrite::adds));
        let came_at = if block.as_seeded {
            AS_SEEDED
        } else {
            block.came_at
        };
        let writes = recorded(space_id, came_at, &block.writes);
        let entry = by_block.entry(&block.block_id).or_default();
        entry.0 |= edited;
        entry.1.extend(writes);
    }
    for (block_id, (edited, writes)) in by_block {
        record_unseen(tx, block_id, edited, writes).await?;
    }
    Ok(rewritten)
}

/// Leave out of `unseen` what this device has written again on the copy of the
/// block that another doc holds.
fn drop_what_was_written_since(
    registry: &LoroEngineRegistry,
    device_id: &str,
    unseen: &mut [UnseenWrites],
) -> Result<(), AppError> {
    let mut held: BTreeMap<SpaceId, Vec<&str>> = BTreeMap::new();
    for block in unseen.iter() {
        for space_id in registry.spaces_containing(&block.block_id) {
            held.entry(space_id).or_default().push(&block.block_id);
        }
    }
    let mut since: HashMap<String, Vec<BlockWrite>> = HashMap::new();
    for (space_id, ids) in held {
        since
            .extend(registry.with_engine(&space_id, device_id, |engine| engine.own_writes(&ids))??);
    }
    for block in unseen {
        if let Some(since) = since.get(&block.block_id) {
            let again = |write: &BlockWrite| since.iter().any(|later| later.same_slot(write));
            block.writes.retain(|write| !again(write));
        }
    }
    Ok(())
}

/// [`record_what_a_restore_brings`] for those of `here`, and of `elsewhere` by
/// space, that the doc whose copies took them to the Trash does not hold.
pub(super) async fn keep_what_a_restore_brings(
    tx: &mut SqliteConnection,
    (registry, device_id, space_id): (&LoroEngineRegistry, &str, &SpaceId),
    (here, elsewhere): (&[String], &[(SpaceId, Vec<String>)]),
) -> Result<(), AppError> {
    let elsewhere = elsewhere.iter().map(|(doc, swept)| (doc, swept.as_slice()));
    for (doc, swept) in std::iter::once((space_id, here)).chain(elsewhere) {
        let missing: Vec<&str> = registry.with_engine(doc, device_id, |engine| {
            let swept = swept.iter().map(String::as_str);
            swept.filter(|id| !engine.contains_block(id)).collect()
        })?;
        record_what_a_restore_brings(tx, &missing).await?;
    }
    Ok(())
}

fn recorded(space_id: &SpaceId, came_at: i64, writes: &[BlockWrite]) -> Vec<RecordedWrite> {
    let one = |write: &BlockWrite| RecordedWrite {
        space_id: space_id.as_str().to_owned(),
        came_at,
        in_doc: false,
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

fn placed_at(parent: &str, after: &[String]) -> BlockWrite {
    BlockWrite::Place {
        parent: parent.to_owned(),
        after: after.to_vec(),
    }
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
    // The purge took a block's properties and tags along where the other
    // device had it on the page: its rows still have them.
    let taken = registry.with_engine(space_id, device_id, |engine| {
        let taken = |id: &BlockId| !engine.has_properties_or_tags(id.as_str());
        ids.iter().map(taken).collect::<Vec<bool>>()
    })?;
    let shown: Vec<_> = states
        .iter()
        .zip(taken)
        .map(|((block, rest), taken)| (block.clone(), rest.clone().filter(|_| !taken)))
        .collect();
    project_pass_a(tx, space_id, &ids, &shown).await?;
    project_pass_b(tx, registry, &ids, &shown).await?;
    project_pass_c(tx, engine, &ids, &states).await?;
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
        let mut writes = recorded_writes(&row.writes)?;
        writes.sort_by_key(|write| write.came_at);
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
    let mut fates = registry.fates_of(&unheld);
    keep_what_was_put_elsewhere(registry, &mut deferred, &mut fates);
    let seeded = seed_placed_blocks(tx, engines, device_id, &deferred, &fates).await?;
    changed.extend(apply_writes(tx, engines, device_id, &deferred, &seeded).await?);
    drop_what_no_longer_is(tx, engines, device_id, &deferred).await?;
    let mut known = HashSet::new();
    changed.retain(|block| known.insert(block.clone()));
    rederive_under(tx, &changed).await?;

    let (deferred, held): (Vec<Deferred>, Vec<Deferred>) = deferred
        .into_iter()
        .partition(|block| registry.spaces_containing(&block.id).is_empty());
    let mut waiting = waiting_blocks(tx, registry, &deferred, &fates).await?;
    let to_come = keep_places_to_come(tx, &held, &waiting).await?;
    changed.extend(to_come.iter().map(|id| BlockId::from_trusted(id)));
    waiting.extend(to_come);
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

/// Keep on record, alone, where this device put each of `held` that it put under
/// a block that is `waiting`, and show it there: its doc has it where it was, and
/// what else was written on it wrote its rows from that. Returns those.
async fn keep_places_to_come(
    tx: &mut SqliteConnection,
    held: &[Deferred],
    waiting: &HashSet<String>,
) -> Result<Vec<String>, AppError> {
    let mut kept = Vec::new();
    for block in held {
        let by_user = |recorded: &&RecordedWrite| recorded.came_at != AS_SEEDED;
        let mut writes = block.writes.iter().rev().filter(by_user);
        let Some(place) = writes.find(|recorded| {
            matches!(&recorded.write, BlockWrite::Place { parent, .. } if waiting.contains(parent))
        }) else {
            continue;
        };
        if let BlockWrite::Place { parent, after } = &place.write {
            agaric_engine::apply::awaiting_move::place_rows(tx, &block.id, (parent, after)).await?;
        }
        let place = serde_json::to_string(&[place])?;
        sqlx::query!(
            "UPDATE sync_deferred_purges SET writes = ? WHERE block_id = ?",
            place,
            block.id,
        )
        .execute(&mut *tx)
        .await?;
        kept.push(block.id.clone());
    }
    let blocks: Vec<BlockId> = kept.iter().map(|id| BlockId::from_trusted(id)).collect();
    rederive_under(tx, &blocks).await?;
    Ok(kept)
}

/// This device moved or purged the page a block was on after it had put the
/// block on a page that waits, which no doc shows: the block went from the doc
/// with the first, and still goes to the other, or to the Trash with it.
fn keep_what_was_put_elsewhere(
    registry: &LoroEngineRegistry,
    deferred: &mut [Deferred],
    fates: &mut HashMap<String, Fate>,
) {
    let put_here = |recorded: &RecordedWrite| {
        recorded.came_at == i64::MAX && matches!(recorded.write, BlockWrite::Place { .. })
    };
    let mut put: Vec<&mut Deferred> = deferred
        .iter_mut()
        .filter(|block| {
            fates
                .get(&block.id)
                .is_some_and(|fate| *fate != Fate::OnItsWay)
        })
        .filter(|block| block.writes.iter().any(put_here))
        .collect();
    let taken = registry.taken_here(&put.iter().map(|block| block.id.as_str()).collect());
    for block in put.iter_mut().filter(|block| taken.contains(&block.id)) {
        block.edited = true;
        fates.insert(block.id.clone(), Fate::LeftBehind { page_held: false });
    }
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
            let place = placed_at(parent, after);
            for space_id in registry.spaces_containing(id) {
                registry
                    .for_space_recording(&space_id, device_id, revert)?
                    .engine_mut()
                    .carry_block_write(id, &place)?;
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
    let mut to_write = Vec::new();
    let mut deletes = Vec::new();
    for (space_id, block) in in_order(deferred, &held) {
        let id = block.id.as_str();
        let mut writes = writes_to_apply(tx, block, space_id).await?;
        // Under a page to come: [`keep_places_to_come`].
        writes.retain(|write| {
            !matches!(write, BlockWrite::Place { parent, .. }
                if registry.spaces_containing(parent).is_empty())
        });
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
/// block has left. A file no doc has ever had stays: the boot backfill has not
/// reached it.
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
        let shown = sqlx::query_scalar!("SELECT id FROM attachments WHERE block_id = ?", id)
            .fetch_all(&mut *tx)
            .await?;
        for file in shown {
            let held = files.iter().any(|held| held.attachment_id == file);
            if !held && registry.knew_attachment(id, &file) {
                sqlx::query!("DELETE FROM attachments WHERE id = ?", file)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        reproject_page_aliases_from_engine(&mut *tx, id, &aliases).await?;
    }
    Ok(())
}

/// Write each block's `writes` in the doc named with it, and the rows they
/// change. A place in another doc takes the block there first, from its rows as
/// this device shows them: the page it was on can have gone to the Trash since.
/// Returns the blocks whose rows it wrote and the parents whose blocks need
/// their positions.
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
    // One goes where its parent has gone, which can be the next to go itself.
    let mut gone: HashSet<&str> = HashSet::new();
    loop {
        let mut across = Vec::new();
        for (_, id, writes) in writes.iter().filter(|(_, id, _)| !gone.contains(id)) {
            let Some((parent, after)) = placed_by(writes.iter()) else {
                continue;
            };
            for doc in registry.spaces_containing(id) {
                let deep = registry.with_engine(&doc, device_id, |doc| {
                    (!doc.contains_block(parent)).then(|| doc.depth_of(id))
                })?;
                across.extend(deep.map(|depth| (depth, *id, parent, after)));
            }
        }
        if across.is_empty() {
            break;
        }
        // A block takes along what is under it in its old doc: those that go
        // somewhere of their own leave first.
        across.sort_by_key(|(depth, ..)| std::cmp::Reverse(*depth));
        for (_, id, parent, after) in across {
            gone.insert(id);
            let moved = move_across(tx, engines, device_id, id, (parent, after)).await?;
            if let Some((from, to)) = moved {
                groups.extend(from);
                let group = (to, parent.to_owned());
                // The parent is seeded from its rows when it goes.
                rank_rows(tx, registry, device_id, &BTreeSet::from([group.clone()])).await?;
                groups.insert(group);
            }
        }
    }
    for (_, id, writes) in writes {
        // One can have gone on with the block it is under.
        for space_id in registry.spaces_containing(id) {
            let mut guard = registry.for_space_recording(&space_id, device_id, revert)?;
            let engine = guard.engine_mut();
            let rewritten = written.entry(space_id.clone()).or_default();
            rewritten.push(BlockId::from_trusted(id));
            groups.extend(engine.read_parent(id)?.map(|p| (space_id.clone(), p)));
            for write in writes {
                if let BlockWrite::Place { parent, .. } = write {
                    if gone.contains(id) || !engine.contains_block(parent) {
                        continue;
                    }
                    groups.insert((space_id.clone(), parent.clone()));
                }
                if matches!(write, BlockWrite::Deleted(None)) {
                    for under in stamped_with(engine, id, seeded)? {
                        engine.apply_restore_block(&under)?;
                        rewritten.push(BlockId::from_trusted(&under));
                    }
                }
                engine.carry_block_write(id, write)?;
            }
        }
    }
    let changed = reproject_rows(tx, engines, device_id, written).await?;
    Ok((changed, groups))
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
/// `space_id`'s doc.
async fn writes_to_apply(
    tx: &mut SqliteConnection,
    block: &Deferred,
    space_id: &SpaceId,
) -> Result<Vec<BlockWrite>, AppError> {
    let mut last: Vec<&RecordedWrite> = Vec::new();
    for write in &block.writes {
        last.retain(|earlier| !earlier.write.same_slot(&write.write));
        last.push(write);
    }
    let mut writes = Vec::new();
    for RecordedWrite {
        space_id: from,
        came_at,
        in_doc,
        write,
    } in last
    {
        if *in_doc || *came_at == AS_SEEDED {
            continue;
        }
        let applies = match write {
            BlockWrite::Property { key, .. } => {
                defined_alike(tx, from, space_id.as_str(), key).await?
            }
            _ => true,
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
    let under = registry.with_engine(&from, device_id, |engine| engine.subtree_ids(id))?;
    let under = under.iter().map(String::as_str).collect();
    let saws = registry.what_copies_saw(&under, &HashMap::new());
    let old_parent = registry.with_engine(&from, device_id, |engine| engine.read_parent(id))??;
    prune_subtree_from_space_doc(tx, engines, device_id, id, &from, Some(at)).await?;
    seed_block_under(tx, engines, device_id, &BlockId::from_trusted(id), parent).await?;
    stamp_move(engines, device_id, id, &to, at, saws)?;
    registry
        .for_space_recording(&to, device_id, revert)?
        .engine_mut()
        .carry_block_write(id, &placed_at(parent, after))?;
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
