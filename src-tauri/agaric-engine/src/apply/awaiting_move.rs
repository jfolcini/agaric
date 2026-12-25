//! What this device wrote on a block that waits in `sync_deferred_purges`,
//! held by no doc: its page moved to another space, and the new doc has not
//! landed or has not got the block yet. The sweep that ends a pull applies
//! the writes to the block there.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};

use agaric_core::error::AppError;
use agaric_core::ulid::{AttachmentId, BlockId};
use agaric_store::op::{
    AddAttachmentPayload, AddPageAliasPayload, AddTagPayload, CreateBlockPayload,
    DeleteAttachmentPayload, DeleteBlockPayload, DeletePropertyPayload, EditBlockPayload,
    MoveBlockPayload, OpType, RemovePageAliasPayload, RemoveTagPayload, RenameAttachmentPayload,
    SPACE_PROPERTY_KEY, SetPropertyPayload,
};
use agaric_store::op_log::OpRecord;
use agaric_store::space::SpaceId;
use loro::{TreeID, VersionVector};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use crate::loro::engine::{
    AttachmentFields, BlockWrite, DroppedCopy, LastSeed, LoroEngine, MoveSaw, NodeThen, OnKept,
    PropertyValue,
};
use crate::loro::registry::LoroEngineRegistry;

/// The [`RecordedWrite::left_at`] of a local write on a block with a list. Every
/// later one joins the list too, so no write in a doc is newer.
pub const WHILE_WAITING: i64 = i64::MAX;

/// The [`RecordedWrite::left_at`] of the place a move of this device's gave a
/// block it took along. It counts only while no doc has the block.
pub const AS_SEEDED: i64 = i64::MIN;

/// One entry of `sync_deferred_purges.writes`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordedWrite {
    /// The space whose doc the block was in, or the one its row names.
    pub space_id: String,
    /// When the block's page left that doc: a write in a doc the page reached
    /// by a later move is the later one.
    /// [`WHILE_WAITING`] for a write recorded as it was made.
    pub left_at: i64,
    pub write: BlockWrite,
}

/// Add `writes` to the row of `block_id`, which it gets if it has none.
/// `edited` marks it to be kept in the Trash should its page turn out purged.
pub async fn record_writes(
    conn: &mut SqliteConnection,
    block_id: &str,
    edited: bool,
    writes: &[RecordedWrite],
) -> Result<(), AppError> {
    let writes = serde_json::to_string(writes)?;
    sqlx::query!(
        "INSERT INTO sync_deferred_purges (block_id, edited, writes) \
         SELECT id, ?2, ?3 FROM blocks WHERE id = ?1 \
         ON CONFLICT (block_id) DO UPDATE SET \
             edited = MAX(edited, excluded.edited), \
             writes = (SELECT json_group_array(json(value) ORDER BY added, key) FROM ( \
                 SELECT 0 AS added, key, value FROM json_each(sync_deferred_purges.writes) \
                 UNION ALL SELECT 1, key, value FROM json_each(excluded.writes)))",
        block_id,
        edited,
        writes,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// `stale` and `newest` both hold `block_id`: record what this device wrote on
/// it and the blocks under it, in `stale` or a doc its own moves took it out
/// of, that the move which put it in `newest` had not seen.
pub async fn record_what_the_newest_copy_lacks(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    (block_id, stale, newest): (&str, &SpaceId, &SpaceId),
) -> Result<(), AppError> {
    // A copy no move put there says nothing of this one.
    let Some((at, saw)) = what_put_it_there(registry, device_id, block_id, newest)? else {
        return Ok(());
    };
    let mut nodes = registry.with_engine(stale, device_id, |engine| {
        engine.live_nodes(engine.subtree_ids(block_id))
    })?;
    nodes.retain(|(id, _)| registry.spaces_containing(id).contains(newest));
    let copy = DroppedCopy {
        nodes,
        left_at: at,
        saw,
        until: None,
        on_kept: OnKept::Nothing,
    };
    record_what_a_drop_lost(conn, registry, device_id, (stale, &copy)).await
}

/// Another device's move put each of `ids` in the one doc that has it. Where
/// that move had not seen this device put the block in a doc before, and a purge
/// took it from there, or this device's own move took it out, record what this device wrote that the copy lacks: its
/// rows held that until the copy came.
pub async fn record_what_a_lone_copy_lacks(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    ids: &[&str],
) -> Result<(), AppError> {
    let mut by_move: BTreeMap<(SpaceId, i64), Vec<(SpaceId, LastSeed)>> = BTreeMap::new();
    for (left, seed) in registry.last_seeds_taken(&ids.iter().copied().collect()) {
        let spaces = registry.spaces_containing(&seed.block_id);
        let [space_id] = spaces.as_slice() else {
            continue;
        };
        let moved_at = registry.with_engine(space_id, device_id, |engine| {
            let theirs = !engine.created_here(&seed.block_id);
            engine.moved_at(&seed.block_id).filter(|_| theirs)
        })?;
        if let Some(at) = moved_at {
            let seeds = by_move.entry((space_id.clone(), at)).or_default();
            seeds.push((left, seed));
        }
    }
    for ((space_id, at), seeds) in by_move {
        let read = |engine: &mut LoroEngine| engine.what_the_move_saw(at);
        let Some(saw) = registry.with_engine(&space_id, device_id, read)? else {
            continue;
        };
        let mut left: BTreeMap<SpaceId, Vec<LastSeed>> = BTreeMap::new();
        for (space_id, seed) in seeds {
            left.entry(space_id).or_default().push(seed);
        }
        for (space_id, seeds) in left {
            let ids = seeds.iter().map(|seed| seed.block_id.as_str()).collect();
            let seen = saw.get(space_id.as_str()).map_or(&[][..], Vec::as_slice);
            let seen = (space_id.as_str(), seen);
            let read = |engine: &mut LoroEngine| engine.nodes_as_of(&ids, seen);
            let seen = registry.with_engine(&space_id, device_id, read)??;
            let mut copies: BTreeMap<i64, Vec<(String, TreeID)>> = BTreeMap::new();
            for LastSeed {
                block_id,
                node,
                left_at,
                taken,
                ..
            } in seeds
            {
                if taken || seen.get(&block_id).is_none_or(|then| then.node != node) {
                    copies.entry(left_at).or_default().push((block_id, node));
                }
            }
            for (left_at, nodes) in copies {
                let copy = DroppedCopy {
                    nodes,
                    left_at,
                    saw: saw.clone(),
                    until: None,
                    on_kept: OnKept::Nothing,
                };
                record_what_a_drop_lost(conn, registry, device_id, (&space_id, &copy)).await?;
            }
        }
    }
    Ok(())
}

/// When the move that put `block_id` in `space_id`'s doc happened, and what it
/// had seen. `None` for a copy no such move made.
pub fn what_put_it_there(
    registry: &LoroEngineRegistry,
    device_id: &str,
    block_id: &str,
    space_id: &SpaceId,
) -> Result<Option<(i64, MoveSaw)>, AppError> {
    registry.with_engine(space_id, device_id, |engine| {
        let at = engine.moved_at(block_id)?;
        Some((at, engine.what_the_move_saw(at)?))
    })
}

/// The nodes some blocks have been on, from doc to doc.
struct Trail<'a> {
    registry: &'a LoroEngineRegistry,
    device_id: &'a str,
    block_ids: HashSet<&'a str>,
    /// Where each block was, by doc and how much of that a move had seen.
    then: HashMap<(SpaceId, Vec<u8>), HashMap<String, NodeThen>>,
    saw: HashMap<(SpaceId, i64), Option<MoveSaw>>,
}

impl Trail<'_> {
    /// The node a move that had seen `saw` took `block_id` from, older than
    /// `at`.
    fn taken_from(
        &mut self,
        block_id: &str,
        saw: &MoveSaw,
        at: Option<i64>,
    ) -> Result<Option<(SpaceId, NodeThen)>, AppError> {
        let mut last: Option<(SpaceId, NodeThen)> = None;
        for (space_id, saw) in saw {
            let space_id = SpaceId::from_trusted(space_id);
            let key = (space_id.clone(), saw.clone());
            let then = match self.then.entry(key) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let read = |engine: &mut LoroEngine| {
                        engine.nodes_as_of(&self.block_ids, (space_id.as_str(), saw))
                    };
                    let engine = self.registry.with_engine(&space_id, self.device_id, read);
                    entry.insert(engine??)
                }
            };
            let Some(then) = then.get(block_id) else {
                continue;
            };
            let known = last.as_ref().map(|(_, last)| (last.live, last.arrived_at));
            if at.is_none_or(|at| then.arrived_at < Some(at))
                && known.is_none_or(|known| known < (then.live, then.arrived_at))
            {
                last = Some((space_id, then.clone()));
            }
        }
        Ok(last)
    }

    /// The node the move that put `block_id` on `on` took it from.
    fn before(
        &mut self,
        block_id: &str,
        (space_id, arrived_at): (&SpaceId, Option<i64>),
    ) -> Result<Option<(SpaceId, NodeThen)>, AppError> {
        let Some(at) = arrived_at else {
            return Ok(None);
        };
        let saw = match self.saw.entry((space_id.clone(), at)) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                let read = |engine: &mut LoroEngine| engine.what_the_move_saw(at);
                entry.insert(self.registry.with_engine(space_id, self.device_id, read)?)
            }
        };
        let Some(saw) = saw.clone() else {
            return Ok(None);
        };
        self.taken_from(block_id, &saw, Some(at))
    }

    /// The nodes with what the newer copy, whose move had seen `saw`, can lack
    /// of the copy of `block_id` on `node`: the later ones first, each with how
    /// much of its doc that copy reflects, if any.
    ///
    /// Each copy was made from the node its device had the block on. Followed
    /// back, the two meet at the node both come from. What is older is in both.
    fn apart(
        &mut self,
        block_id: &str,
        (in_space, node): (&SpaceId, TreeID),
        saw: &MoveSaw,
    ) -> Result<Vec<Apart>, AppError> {
        let mut apart = Vec::new();
        let of = |engine: &mut LoroEngine| (engine.moved_here_at(node), engine.peer_id());
        let (arrived_at, own) = self.registry.with_engine(in_space, self.device_id, of)?;
        let mut mine = Some((in_space.clone(), node, arrived_at));
        let mut theirs = self.taken_from(block_id, saw, None)?;
        let known = theirs.is_some();
        while let Some((space_id, node, arrived_at)) = mine {
            match &theirs {
                None if known => break,
                Some((of, then)) if (of, then.node) == (&space_id, node) => {
                    apart.push((space_id, node, Some(then.shown.clone())));
                    break;
                }
                Some((of, then)) if then.arrived_at > arrived_at => {
                    let (of, at) = (of.clone(), then.arrived_at);
                    theirs = self.before(block_id, (&of, at))?;
                    mine = Some((space_id, node, arrived_at));
                }
                _ => {
                    // What this device wrote before another one put the block
                    // here was settled when it came.
                    let before = if node.peer == own {
                        self.before(block_id, (&space_id, arrived_at))?
                    } else {
                        None
                    };
                    apart.push((space_id, node, None));
                    mine = before.map(|(space_id, then)| (space_id, then.node, then.arrived_at));
                }
            }
        }
        Ok(apart)
    }
}

/// A node, its doc, and how much of that a copy made from it reflects.
type Apart = (SpaceId, TreeID, Option<VersionVector>);

/// Some nodes of one doc with the same cut.
type Read<'a> = (SpaceId, Option<VersionVector>, Vec<(&'a str, TreeID)>);

/// Record what this device wrote on the blocks of `copy`, which a device took
/// or is about to take from `in_space`'s doc, that the newer copy lacks.
pub async fn record_what_a_drop_lost(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    (in_space, copy): (&SpaceId, &DroppedCopy),
) -> Result<(), AppError> {
    let mut trail = Trail {
        registry,
        device_id,
        block_ids: copy.nodes.iter().map(|(id, _)| id.as_str()).collect(),
        then: HashMap::new(),
        saw: HashMap::new(),
    };
    let mut trails = Vec::new();
    // One read for the nodes of a doc with the same cut.
    let mut reads: Vec<Read<'_>> = Vec::new();
    for (id, node) in &copy.nodes {
        let apart = trail.apart(id, (in_space, *node), &copy.saw)?;
        for (space_id, node, shown) in &apart {
            let known = reads
                .iter_mut()
                .find(|(s, vv, _)| s == space_id && vv == shown);
            if let Some((_, _, nodes)) = known {
                nodes.push((id, *node));
            } else {
                reads.push((space_id.clone(), shown.clone(), vec![(id, *node)]));
            }
        }
        trails.push((id, apart));
    }
    let mut written = HashMap::new();
    for (space_id, shown, nodes) in reads {
        let until = copy.until.filter(|_| space_id == *in_space);
        let read = |engine: &mut LoroEngine| engine.writes_on(&nodes, shown.as_ref(), until);
        for on in registry.with_engine(&space_id, device_id, read)?? {
            written.insert((space_id.clone(), on.node), on);
        }
    }
    for (id, apart) in trails {
        let mut lost: Vec<RecordedWrite> = Vec::new();
        let mut later: Vec<BlockWrite> = Vec::new();
        for (space_id, node, _) in apart {
            let here = space_id == *in_space;
            let Some(on) = written.remove(&(space_id.clone(), node)) else {
                continue;
            };
            let left_at = on.left_at.filter(|_| !here).unwrap_or(copy.left_at);
            // The later write of a slot is on the later node.
            let mut writes = on.writes;
            writes.retain(|write| !later.iter().any(|later| later.same_slot(write)));
            later.extend(writes.iter().cloned());
            writes.retain(|write| !here || !copy.on_kept.has(write));
            lost.extend(writes.into_iter().map(|write| RecordedWrite {
                space_id: space_id.as_str().to_owned(),
                left_at,
                write,
            }));
        }
        if !lost.is_empty() {
            record_writes(conn, id, false, &lost).await?;
        }
    }
    Ok(())
}

/// A local op on a waiting block, to be recorded once it has applied.
pub struct WaitingWrite {
    block_id: String,
    space_id: String,
    edited: bool,
    write: Write,
}

enum Write {
    This(BlockWrite),
    /// Created or moved to this slot among the live siblings, `None` for the
    /// last.
    Slot(Option<i64>),
    /// Moved to where its row has it.
    AsRanked,
}

/// `write_on_a_waiting_block` for undo and redo, which write the rows
/// without the kernel and leave the block ranked.
pub async fn undo_on_a_waiting_block(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    record: &OpRecord,
) -> Result<Option<WaitingWrite>, AppError> {
    let mut waiting = write_on_a_waiting_block(conn, registry, record, &type_of(record)?).await?;
    if let Some(waiting) = &mut waiting
        && matches!(waiting.write, Write::Slot(_))
    {
        waiting.write = Write::AsRanked;
    }
    Ok(waiting)
}

/// Record the restore that has just brought `restored` back, if one of them
/// waits or has writes on record. All are named: what else went to the Trash
/// with one of them stays there.
pub async fn record_restored(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    restored: &[String],
) -> Result<(), AppError> {
    if !anything_waits(conn).await? {
        return Ok(());
    }
    let mut concerned = false;
    for id in restored {
        concerned =
            concerned || waits(conn, registry, id).await? || has_writes_on_record(conn, id).await?;
    }
    if concerned {
        for id in restored {
            // The space of a delete is not read.
            record_as_last(conn, id, "", false, BlockWrite::Deleted(None)).await?;
        }
    }
    Ok(())
}

/// Record `record`, one root of a delete of several blocks, whose rows are
/// written without the kernel.
pub async fn record_one_of_several(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    record: &OpRecord,
) -> Result<(), AppError> {
    match write_on_a_waiting_block(conn, registry, record, &type_of(record)?).await? {
        Some(waiting) => waiting.record(conn).await,
        None => Ok(()),
    }
}

fn type_of(record: &OpRecord) -> Result<OpType, AppError> {
    let unknown = |e| AppError::validation(format!("unknown op_type '{}': {e}", record.op_type));
    record.op_type.parse().map_err(unknown)
}

/// What `record` is about to write on a block that waits, put under one no doc
/// has beside it, or write on a block with writes on record: the copy that one
/// shows between two docs of a pull can be older than the one those were made
/// on. `None` for any other op: nearly always, as nothing waits.
pub(super) async fn write_on_a_waiting_block(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    record: &OpRecord,
    op_type: &OpType,
) -> Result<Option<WaitingWrite>, AppError> {
    if !anything_waits(conn).await? {
        return Ok(None);
    }
    let Some(OpWrite {
        block_id,
        under,
        mut write,
        edited,
    }) = what_it_writes(conn, record, op_type).await?
    else {
        return Ok(None);
    };
    let out_of_reach = match &under {
        Some(under) => {
            waits(conn, registry, under.as_str()).await?
                || in_two_docs(registry, block_id.as_str(), under.as_str())
        }
        None => false,
    };
    if !out_of_reach && !waits(conn, registry, block_id.as_str()).await? {
        if !has_writes_on_record(conn, block_id.as_str()).await? {
            return Ok(None);
        }
        if matches!(write, Write::Slot(_)) {
            write = Write::AsRanked;
        }
    }
    let named = under.as_ref().unwrap_or(&block_id).as_str();
    let space_id: Option<String> = sqlx::query_scalar!(
        "SELECT COALESCE(b.space_id, p.space_id) FROM blocks b \
         LEFT JOIN blocks p ON p.id = b.page_id WHERE b.id = ?",
        named,
    )
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    Ok(Some(WaitingWrite {
        block_id: block_id.into_string(),
        space_id: space_id.unwrap_or_default(),
        edited,
        write,
    }))
}

/// What an op writes on a block.
struct OpWrite {
    block_id: BlockId,
    /// The parent it is put under.
    under: Option<BlockId>,
    write: Write,
    /// Something to keep in the Trash.
    edited: bool,
}

impl OpWrite {
    fn on(block_id: BlockId, write: BlockWrite, edited: bool) -> Self {
        Self {
            block_id,
            under: None,
            write: Write::This(write),
            edited,
        }
    }
}

async fn what_it_writes(
    conn: &mut SqliteConnection,
    record: &OpRecord,
    op_type: &OpType,
) -> Result<Option<OpWrite>, AppError> {
    let payload = record.payload.as_str();
    let write = match op_type {
        OpType::CreateBlock => {
            let p: CreateBlockPayload = serde_json::from_str(payload)?;
            OpWrite {
                block_id: p.block_id,
                under: p.parent_id,
                write: Write::Slot(p.index),
                edited: true,
            }
        }
        OpType::MoveBlock => {
            let p: MoveBlockPayload = serde_json::from_str(payload)?;
            OpWrite {
                block_id: p.block_id,
                under: p.new_parent_id,
                write: Write::Slot(p.new_index),
                edited: false,
            }
        }
        OpType::EditBlock => {
            let p: EditBlockPayload = serde_json::from_str(payload)?;
            OpWrite::on(p.block_id, BlockWrite::Text(p.to_text), true)
        }
        OpType::DeleteBlock => {
            let p: DeleteBlockPayload = serde_json::from_str(payload)?;
            let write = BlockWrite::Deleted(Some(record.created_at));
            OpWrite::on(p.block_id, write, false)
        }
        OpType::AddTag
        | OpType::RemoveTag
        | OpType::SetProperty
        | OpType::DeleteProperty
        | OpType::AddPageAlias
        | OpType::RemovePageAlias => return written_in_a_map(payload, op_type),
        OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {
            return written_on_a_file(conn, record, op_type).await;
        }
        // [`record_restored`] has the restores. A purge takes the row with the
        // block.
        OpType::RestoreBlock
        | OpType::PurgeBlock
        | OpType::SetPropertyDef
        | OpType::RenamePropertyKey
        | OpType::RewriteProperties
        | OpType::RenamePropertyOption => return Ok(None),
    };
    Ok(Some(write))
}

/// [`what_it_writes`] for the tags, properties and aliases.
fn written_in_a_map(payload: &str, op_type: &OpType) -> Result<Option<OpWrite>, AppError> {
    let write = match op_type {
        OpType::AddTag => {
            let p: AddTagPayload = serde_json::from_str(payload)?;
            let id = p.tag_id.into_string();
            OpWrite::on(p.block_id, BlockWrite::Tag { id, on: true }, true)
        }
        OpType::RemoveTag => {
            let p: RemoveTagPayload = serde_json::from_str(payload)?;
            let id = p.tag_id.into_string();
            OpWrite::on(p.block_id, BlockWrite::Tag { id, on: false }, false)
        }
        OpType::SetProperty => {
            let p: SetPropertyPayload = serde_json::from_str(payload)?;
            // The user moves the block themselves, rows and all.
            if p.key == SPACE_PROPERTY_KEY {
                return Ok(None);
            }
            let value = Some(PropertyValue::from(&p));
            OpWrite::on(p.block_id, BlockWrite::Property { key: p.key, value }, true)
        }
        OpType::DeleteProperty => {
            let p: DeletePropertyPayload = serde_json::from_str(payload)?;
            let write = BlockWrite::Property {
                key: p.key,
                value: None,
            };
            OpWrite::on(p.block_id, write, false)
        }
        OpType::AddPageAlias => {
            let p: AddPageAliasPayload = serde_json::from_str(payload)?;
            let write = BlockWrite::Alias {
                alias: p.alias,
                on: true,
            };
            OpWrite::on(p.page_id, write, false)
        }
        _ => {
            let p: RemovePageAliasPayload = serde_json::from_str(payload)?;
            let write = BlockWrite::Alias {
                alias: p.alias,
                on: false,
            };
            OpWrite::on(p.page_id, write, false)
        }
    };
    Ok(Some(write))
}

/// [`what_it_writes`] for the attachments.
async fn written_on_a_file(
    conn: &mut SqliteConnection,
    record: &OpRecord,
    op_type: &OpType,
) -> Result<Option<OpWrite>, AppError> {
    let payload = record.payload.as_str();
    let file = |id: &AttachmentId, fields, deleted_at| BlockWrite::File {
        id: id.as_str().to_owned(),
        fields,
        deleted_at,
    };
    let write = match op_type {
        OpType::AddAttachment => {
            let p: AddAttachmentPayload = serde_json::from_str(payload)?;
            let fields = AttachmentFields::from_payload(&p, record.created_at);
            OpWrite::on(p.block_id, file(&p.attachment_id, fields, None), true)
        }
        OpType::DeleteAttachment => {
            let p: DeleteAttachmentPayload = serde_json::from_str(payload)?;
            let Some((block_id, fields)) = attachment_row(conn, p.attachment_id.as_str()).await?
            else {
                return Ok(None);
            };
            let write = file(&p.attachment_id, fields, Some(record.created_at));
            OpWrite::on(block_id, write, false)
        }
        _ => {
            let p: RenameAttachmentPayload = serde_json::from_str(payload)?;
            let Some((block_id, mut fields)) =
                attachment_row(conn, p.attachment_id.as_str()).await?
            else {
                return Ok(None);
            };
            fields.filename = p.new_filename;
            OpWrite::on(block_id, file(&p.attachment_id, fields, None), true)
        }
    };
    Ok(Some(write))
}

impl WaitingWrite {
    /// Record it, after the op has applied.
    pub async fn record(self, conn: &mut SqliteConnection) -> Result<(), AppError> {
        let id = self.block_id.as_str();
        let placed = match self.write {
            Write::This(write) => {
                return record_as_last(conn, id, &self.space_id, self.edited, write).await;
            }
            Write::Slot(slot) => place_in_rows(conn, id, slot).await?,
            Write::AsRanked => ranked_in_rows(conn, id).await?,
        };
        let Some((parent, order)) = placed else {
            return record_writes(conn, id, self.edited, &[]).await;
        };
        for sibling in placed_under(conn, &parent).await? {
            let write = place_in(&parent, &order, &sibling);
            record_as_last(conn, &sibling, &self.space_id, false, write).await?;
        }
        let write = place_in(&parent, &order, id);
        record_as_last(conn, id, &self.space_id, self.edited, write).await
    }
}

/// Record `write`, just made on `block_id`, as later than any write a doc
/// holds: until the sweep, each one after it is recorded too.
async fn record_as_last(
    conn: &mut SqliteConnection,
    block_id: &str,
    space_id: &str,
    edited: bool,
    write: BlockWrite,
) -> Result<(), AppError> {
    let write = RecordedWrite {
        space_id: space_id.to_owned(),
        left_at: WHILE_WAITING,
        write,
    };
    record_writes(conn, block_id, edited, &[write]).await
}

/// The waiting blocks this device put under `parent`. Their places are
/// recorded anew with each one put beside them: the sweep reads all of them as
/// one order, not as moves made one after the other.
async fn placed_under(conn: &mut SqliteConnection, parent: &str) -> Result<Vec<String>, AppError> {
    Ok(sqlx::query_scalar!(
        "SELECT d.block_id FROM sync_deferred_purges d JOIN blocks b ON b.id = d.block_id \
         WHERE b.parent_id = ?1 AND EXISTS (SELECT 1 FROM json_each(d.writes) w \
             WHERE json_extract(w.value, '$.write.place.parent') = ?1)",
        parent,
    )
    .fetch_all(conn)
    .await?)
}

/// `block_id`'s place under `parent`, whose blocks are in `order`.
fn place_in(parent: &str, order: &[String], block_id: &str) -> BlockWrite {
    let before = order.iter().take_while(|id| *id != block_id);
    let mut after: Vec<String> = before.cloned().collect();
    after.reverse();
    BlockWrite::Place {
        parent: parent.to_owned(),
        after,
    }
}

async fn anything_waits(conn: &mut SqliteConnection) -> Result<bool, AppError> {
    let any =
        sqlx::query_scalar!(r#"SELECT EXISTS(SELECT 1 FROM sync_deferred_purges) AS "any!: bool""#);
    Ok(any.fetch_one(conn).await?)
}

/// `block_id` waits in `sync_deferred_purges`, in no doc.
async fn waits(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    block_id: &str,
) -> Result<bool, AppError> {
    let deferred = sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM sync_deferred_purges WHERE block_id = ?) AS "row!: bool""#,
        block_id,
    )
    .fetch_one(conn)
    .await?;
    Ok(deferred && registry.spaces_containing(block_id).is_empty())
}

/// Docs hold both blocks, but none holds the two: one is on the copy of the
/// page that another device moved.
fn in_two_docs(registry: &LoroEngineRegistry, block_id: &str, under: &str) -> bool {
    let block = registry.spaces_containing(block_id);
    let under = registry.spaces_containing(under);
    !block.is_empty() && !under.is_empty() && !block.iter().any(|doc| under.contains(doc))
}

/// The writes on record for each of `block_ids` but its places, the oldest first.
pub(super) async fn writes_on_record(
    conn: &mut SqliteConnection,
    block_ids: &[String],
) -> Result<Vec<(String, BlockWrite)>, AppError> {
    let ids = serde_json::to_string(block_ids)?;
    let rows = sqlx::query!(
        "SELECT block_id, writes FROM sync_deferred_purges \
         WHERE block_id IN (SELECT value FROM json_each(?))",
        ids,
    )
    .fetch_all(conn)
    .await?;
    let mut found = Vec::new();
    for row in rows {
        let mut writes: Vec<RecordedWrite> = serde_json::from_str(&row.writes)?;
        writes.sort_by_key(|write| write.left_at);
        let writes = writes.into_iter().map(|recorded| recorded.write);
        let writes = writes.filter(|write| !matches!(write, BlockWrite::Place { .. }));
        found.extend(writes.map(|write| (row.block_id.clone(), write)));
    }
    Ok(found)
}

/// This device wrote on `block_id`, and the sweep has not applied it yet.
pub async fn has_writes_on_record(
    conn: &mut SqliteConnection,
    block_id: &str,
) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM sync_deferred_purges
                         WHERE block_id = ? AND writes != '[]') AS "any!: bool""#,
        block_id,
    )
    .fetch_one(conn)
    .await?)
}

/// Rank `block_id`'s sibling group with the block at `slot`, as the engine
/// does for a block a doc holds, and return its parent and the group in order;
/// `None` at the root.
async fn place_in_rows(
    conn: &mut SqliteConnection,
    block_id: &str,
    slot: Option<i64>,
) -> Result<Option<(String, Vec<String>)>, AppError> {
    let parent = sqlx::query_scalar!("SELECT parent_id FROM blocks WHERE id = ?", block_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    let Some(parent) = parent else {
        return Ok(None);
    };
    let siblings = sqlx::query!(
        r#"SELECT id AS "id!", deleted_at IS NULL AS "live!: bool" FROM blocks
           WHERE parent_id = ?1 AND id != ?2
           ORDER BY position IS NULL, position, id"#,
        parent,
        block_id,
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut live = siblings.iter().enumerate().filter(|(_, row)| row.live);
    let at = slot
        .and_then(|slot| live.nth(usize::try_from(slot).ok()?))
        .map_or(siblings.len(), |(at, _)| at);
    let mut order: Vec<String> = siblings.into_iter().map(|row| row.id).collect();
    order.insert(at, block_id.to_owned());
    crate::loro::projection::reproject_dense_positions(conn, &order).await?;
    Ok(Some((parent, order)))
}

/// `block_id`'s parent and the ids under it in order; `None` at the root.
async fn ranked_in_rows(
    conn: &mut SqliteConnection,
    block_id: &str,
) -> Result<Option<(String, Vec<String>)>, AppError> {
    let group = sqlx::query!(
        r#"SELECT s.id AS "id!", s.parent_id AS "parent!" FROM blocks b
           JOIN blocks s ON s.parent_id = b.parent_id WHERE b.id = ?
           ORDER BY s.position IS NULL, s.position, s.id"#,
        block_id,
    )
    .fetch_all(conn)
    .await?;
    let parent = group.first().map(|row| row.parent.clone());
    Ok(parent.map(|parent| (parent, group.into_iter().map(|row| row.id).collect())))
}

async fn attachment_row(
    conn: &mut SqliteConnection,
    attachment_id: &str,
) -> Result<Option<(BlockId, AttachmentFields)>, AppError> {
    let row = sqlx::query!(
        r#"SELECT block_id AS "block_id!: String", filename, mime_type, fs_path, size_bytes,
                  created_at, content_hash
           FROM attachments WHERE id = ?"#,
        attachment_id,
    )
    .fetch_optional(conn)
    .await?;
    Ok(row.map(|row| {
        let fields = AttachmentFields {
            filename: row.filename,
            mime_type: row.mime_type,
            fs_path: row.fs_path,
            size_bytes: row.size_bytes,
            created_at: row.created_at,
            content_hash: row.content_hash,
        };
        (BlockId::from_trusted(&row.block_id), fields)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = "01AAAAAAAAAAAAAAAAAAAAAAA1";
    const SECOND: &str = "01AAAAAAAAAAAAAAAAAAAAAAA2";
    const THIRD: &str = "01AAAAAAAAAAAAAAAAAAAAAAA3";

    struct Device(&'static str, LoroEngineRegistry);

    impl Device {
        fn on<T>(&self, space: &str, run: impl FnOnce(&mut LoroEngine) -> T) -> T {
            let space = SpaceId::from_trusted(space);
            self.1.with_engine(&space, self.0, run).unwrap()
        }

        fn new(id: &'static str) -> Self {
            Self(id, LoroEngineRegistry::new())
        }

        /// A page in the first space.
        fn with_page(id: &'static str) -> Self {
            let device = Self::new(id);
            device.on(FIRST, create);
            device
        }

        fn has(&self) -> MoveSaw {
            let docs = self.1.versions().into_iter();
            docs.map(|(space, vv)| (space.as_str().to_owned(), vv))
                .collect()
        }

        fn pull(&self, from: &Device) {
            for space in [FIRST, SECOND, THIRD] {
                let had = self.on(space, |engine| engine.version_vector());
                let update = from.on(space, |engine| engine.export_update_since(&had).unwrap());
                self.on(space, |engine| {
                    engine.import_with_changed_purged_tagscope(&update).unwrap();
                });
            }
        }

        /// The page goes from space to space; returns its new node.
        fn moves(&self, from: &str, to: &str, at: i64) -> TreeID {
            let saw = self.has();
            self.on(from, |engine| {
                engine.mark_left_at("P", at, None).unwrap();
                engine.apply_purge_block("P").unwrap();
            });
            self.on(to, |engine| {
                create(engine);
                engine.stamp_moved_at("P", at).unwrap();
                engine.note_what_the_move_saw("P", saw).unwrap();
            });
            self.node(to)
        }

        fn node(&self, space: &str) -> TreeID {
            self.on(space, |engine| engine.live_nodes(vec!["P".to_owned()])[0].1)
        }

        /// What a copy whose move had seen `saw` can lack of the page on `node`,
        /// and whether it reflects some of that.
        fn apart(&self, space: &str, node: TreeID, saw: &MoveSaw) -> Vec<(String, TreeID, bool)> {
            let mut trail = Trail {
                registry: &self.1,
                device_id: self.0,
                block_ids: ["P"].into(),
                then: HashMap::new(),
                saw: HashMap::new(),
            };
            let space = SpaceId::from_trusted(space);
            let apart = trail.apart("P", (&space, node), saw).unwrap();
            let read =
                |(space, node, shown): Apart| (space.as_str().to_owned(), node, shown.is_some());
            apart.into_iter().map(read).collect()
        }
    }

    fn create(engine: &mut LoroEngine) {
        engine
            .apply_create_block_at("P", "page", "Plan", None, 0)
            .unwrap();
    }

    fn lacks(space: &str, node: TreeID) -> (String, TreeID, bool) {
        (space.to_owned(), node, false)
    }

    fn shares(space: &str, node: TreeID) -> (String, TreeID, bool) {
        (space.to_owned(), node, true)
    }

    #[test]
    fn two_copies_are_followed_back_to_the_node_both_come_from_7775() {
        let a = Device::with_page("DEV-A");
        let b = Device::new("DEV-B");
        b.pull(&a);
        let first = a.node(FIRST);
        // B's copy is made from the first node, however far A went.
        let theirs = b.has();
        assert_eq!(a.apart(FIRST, first, &theirs), [shares(FIRST, first)]);
        let second = a.moves(FIRST, SECOND, 5);
        let third = a.moves(SECOND, THIRD, 6);
        let apart = [
            lacks(THIRD, third),
            lacks(SECOND, second),
            shares(FIRST, first),
        ];
        assert_eq!(a.apart(THIRD, third, &theirs), apart);

        // Once B has the second node or the last, no more is asked about.
        b.pull(&a);
        assert_eq!(a.apart(THIRD, third, &b.has()), [shares(THIRD, third)]);
    }

    /// B took the page on twice, and A still had it where it was.
    #[test]
    fn a_copy_moved_on_twice_is_followed_back_too_7775() {
        let a = Device::with_page("DEV-A");
        let b = Device::new("DEV-B");
        b.pull(&a);
        let first = a.node(FIRST);
        b.moves(FIRST, SECOND, 5);
        let theirs = b.has();
        b.moves(SECOND, THIRD, 6);
        a.pull(&b);
        assert_eq!(a.apart(FIRST, first, &theirs), [shares(FIRST, first)]);
    }

    /// What A wrote before B put the page where A had it was settled then.
    #[test]
    fn the_way_back_ends_at_a_node_another_device_made_7775() {
        let a = Device::with_page("DEV-A");
        let (b, c) = (Device::new("DEV-B"), Device::new("DEV-C"));
        b.pull(&a);
        c.pull(&a);
        let of_b = b.moves(FIRST, SECOND, 5);
        a.pull(&b);
        let of_a = a.moves(SECOND, THIRD, 6);
        let apart = [lacks(THIRD, of_a), lacks(SECOND, of_b)];
        assert_eq!(a.apart(THIRD, of_a, &c.has()), apart);
    }
}
