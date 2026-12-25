//! What this device wrote on a block in `sync_deferred_purges`: its page moved
//! to another space, and the new doc has not landed, has not got the block
//! yet, or is one of two that hold it. The sweep that ends a pull applies the
//! writes no doc has to the block where it is then.

use std::collections::BTreeSet;

use agaric_core::error::AppError;
use agaric_core::ulid::{AttachmentId, BlockId};
use agaric_store::op::{
    AddAttachmentPayload, AddPageAliasPayload, AddTagPayload, CreateBlockPayload,
    DeleteAttachmentPayload, DeleteBlockPayload, DeletePropertyPayload, EditBlockPayload,
    MoveBlockPayload, OpType, RemovePageAliasPayload, RemoveTagPayload, RenameAttachmentPayload,
    RestoreBlockPayload, SPACE_PROPERTY_KEY, SetPropertyPayload,
};
use agaric_store::op_log::OpRecord;
use agaric_store::space::SpaceId;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::collections::{HashMap, HashSet};

use crate::loro::engine::{AttachmentFields, BlockWrite, Brought, MoveSaw, PropertyValue, Unseen};
use crate::loro::registry::{LoroEngineRegistry, latest_move};

/// [`RecordedWrite::came_at`] of the place this device's own move gave a block,
/// which its user did not: for a block no other doc has.
pub const AS_SEEDED: i64 = i64::MIN;

/// One entry of `sync_deferred_purges.writes`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordedWrite {
    /// The space whose doc the block was in, or the one its row names.
    pub space_id: String,
    /// [`Unseen::came_at`] of the node it was on; the latest there is for one
    /// recorded as it was made.
    pub came_at: i64,
    /// The doc of `space_id` has it, for another device to see and write over:
    /// nothing to apply, unless a move that had not seen it takes the block.
    #[serde(default)]
    pub in_doc: bool,
    pub write: BlockWrite,
}

/// The other entry there: how much of `space_id`'s doc this device had when the
/// block left it. The rows of a block that waits show no more than that.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftWith {
    pub space_id: String,
    pub had: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Entry {
    Write(RecordedWrite),
    Left(LeftWith),
}

/// The writes among the entries of `sync_deferred_purges.writes`.
pub fn recorded_writes(entries: &str) -> Result<Vec<RecordedWrite>, AppError> {
    let entries: Vec<Entry> = serde_json::from_str(entries)?;
    let write = |entry| match entry {
        Entry::Write(write) => Some(write),
        Entry::Left(_) => None,
    };
    Ok(entries.into_iter().filter_map(write).collect())
}

/// The doc each block of `page` that waits left last, with how much of it this
/// device had: its rows show no more.
pub(super) async fn what_waiting_blocks_left(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    page: &str,
) -> Result<HashMap<String, (String, Vec<u8>)>, AppError> {
    let mut waiting = HashMap::new();
    for (block_id, entries) in entries_of_waiting_blocks(conn, registry, page).await? {
        for entry in serde_json::from_str::<Vec<Entry>>(&entries)? {
            if let Entry::Left(left) = entry {
                waiting.insert(block_id.clone(), (left.space_id, left.had));
            }
        }
    }
    Ok(waiting)
}

/// The last write of each slot on record for the blocks of `page` that wait, by
/// block.
pub(super) async fn writes_on_waiting_blocks(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    page: &str,
) -> Result<Vec<(String, Vec<BlockWrite>)>, AppError> {
    let mut waiting = Vec::new();
    for (block_id, entries) in entries_of_waiting_blocks(conn, registry, page).await? {
        let mut writes = recorded_writes(&entries)?;
        writes.retain(|write| !write.in_doc);
        writes.sort_by_key(|write| write.came_at);
        let mut last: Vec<BlockWrite> = Vec::new();
        for RecordedWrite { write, .. } in writes {
            last.retain(|earlier| !earlier.same_slot(&write));
            last.push(write);
        }
        if !last.is_empty() {
            waiting.push((block_id, last));
        }
    }
    Ok(waiting)
}

/// `sync_deferred_purges.writes` of the blocks of `page` that no doc holds.
async fn entries_of_waiting_blocks(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    page: &str,
) -> Result<Vec<(String, String)>, AppError> {
    let rows = sqlx::query!(
        "SELECT d.block_id, d.writes FROM sync_deferred_purges d \
         JOIN blocks b ON b.id = d.block_id WHERE b.id = ?1 OR b.page_id = ?1",
        page,
    )
    .fetch_all(conn)
    .await?;
    let waiting = rows.into_iter().map(|row| (row.block_id, row.writes));
    Ok(waiting
        .filter(|(id, _)| registry.spaces_containing(id).is_empty())
        .collect())
}

/// Add `writes`, which a move of `block_id` had not seen, to its row, which it
/// gets if it has none. `edited` marks it to be kept in the Trash should its
/// page turn out purged. The move took the copy they are on: a write the row
/// has as in that doc is not there any more.
pub async fn record_unseen(
    conn: &mut SqliteConnection,
    block_id: &str,
    edited: bool,
    mut writes: Vec<RecordedWrite>,
) -> Result<(), AppError> {
    ensure_row(conn, block_id).await?;
    let Some((mut recorded, left)) = recorded_on(conn, block_id).await? else {
        return Ok(());
    };
    for newest in recorded.iter_mut().filter(|write| write.in_doc) {
        let last = writes.iter().rposition(|write| {
            write.space_id == newest.space_id && write.write.same_slot(&newest.write)
        });
        if let Some(last) = last {
            newest.write = writes.remove(last).write;
            newest.in_doc = false;
        }
    }
    recorded.extend(writes);
    set_writes(conn, block_id, edited, (recorded, left)).await
}

async fn ensure_row(conn: &mut SqliteConnection, block_id: &str) -> Result<(), AppError> {
    sqlx::query!(
        "INSERT OR IGNORE INTO sync_deferred_purges (block_id) SELECT id FROM blocks WHERE id = ?",
        block_id,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// The two kinds of entry in a row.
type Recorded = (Vec<RecordedWrite>, Vec<LeftWith>);

/// What is in the row of `block_id`, `None` without one.
async fn recorded_on(
    conn: &mut SqliteConnection,
    block_id: &str,
) -> Result<Option<Recorded>, AppError> {
    let entries = sqlx::query_scalar!(
        "SELECT writes FROM sync_deferred_purges WHERE block_id = ?",
        block_id,
    )
    .fetch_optional(conn)
    .await?;
    let Some(entries) = entries else {
        return Ok(None);
    };
    let (mut writes, mut left) = (Vec::new(), Vec::new());
    for entry in serde_json::from_str::<Vec<Entry>>(&entries)? {
        match entry {
            Entry::Write(write) => writes.push(write),
            Entry::Left(with) => left.push(with),
        }
    }
    Ok(Some((writes, left)))
}

async fn set_writes(
    conn: &mut SqliteConnection,
    block_id: &str,
    edited: bool,
    (writes, left): Recorded,
) -> Result<(), AppError> {
    let writes = writes.into_iter().map(Entry::Write);
    let entries: Vec<Entry> = writes.chain(left.into_iter().map(Entry::Left)).collect();
    let writes = serde_json::to_string(&entries)?;
    sqlx::query!(
        "UPDATE sync_deferred_purges SET edited = MAX(edited, ?), writes = ? WHERE block_id = ?",
        edited,
        writes,
        block_id,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Note on each of `block_ids`, which wait, what this device had of the doc
/// they `left`.
pub async fn note_what_left_with(
    conn: &mut SqliteConnection,
    block_ids: &[&str],
    left: &LeftWith,
) -> Result<(), AppError> {
    let block_ids = serde_json::to_string(block_ids)?;
    let left = serde_json::to_string(left)?;
    sqlx::query!(
        "UPDATE sync_deferred_purges SET writes = json_insert(writes, '$[#]', json(?2)) \
         WHERE block_id IN (SELECT value FROM json_each(?1))",
        block_ids,
        left,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Record what this device wrote on each of `asked`, blocks that moves put in
/// `space_id`'s doc since it `had` this much, that the move which brought it
/// had not seen in any doc. Each move is asked once, when it
/// comes: a later one has seen the writes, but not on the copy it took along.
pub async fn record_what_the_moves_lacked(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    (space_id, device_id): (&SpaceId, &str),
    asked: &HashSet<&str>,
    had: &loro::VersionVector,
) -> Result<(), AppError> {
    let moves = registry.with_engine(space_id, device_id, |engine| {
        engine.brought_by_moves(asked, had)
    })?;
    for Brought { at, saw, blocks } in moves {
        let mut ids: HashSet<&str> = HashSet::new();
        for (id, made) in &blocks {
            if !registry.outdone_unseen(id, (space_id, at), *made) {
                ids.insert(id);
            }
        }
        let mut unseen = registry.writes_unseen_with(&ids, &saw, (space_id, had))?;
        let lacked = unseen.iter().flat_map(|(_, unseen)| unseen);
        let lacked: HashSet<&str> = lacked.map(|unseen| unseen.block_id.as_str()).collect();
        // What it wrote again where the block went, or carried there, the move
        // has seen.
        let all = registry.writes_unseen_with(&lacked, &MoveSaw::new(), (space_id, had))?;
        let all: Vec<Unseen> = all.into_iter().flat_map(|(_, all)| all).collect();
        for unseen in unseen.iter_mut().flat_map(|(_, unseen)| unseen) {
            let since = |later: &&Unseen| {
                later.block_id == unseen.block_id && later.came_at > unseen.came_at
            };
            let since: Vec<&Unseen> = all.iter().filter(since).collect();
            unseen.writes.retain(|write| {
                let mut later = since.iter().flat_map(|later| &later.writes);
                !later.any(|later| later.same_slot(write))
            });
        }
        let made: HashMap<&str, loro::ID> = blocks
            .iter()
            .map(|(id, made)| (id.as_str(), *made))
            .collect();
        for (doc, unseen) in &mut unseen {
            for unseen in unseen.iter_mut().filter(|unseen| !unseen.writes.is_empty()) {
                let copy = (space_id, at, made[unseen.block_id.as_str()]);
                drop_what_a_later_move_saw(registry, copy, (doc, unseen), had)?;
            }
        }
        for (doc, unseen) in unseen {
            for Unseen {
                block_id,
                came_at,
                writes,
            } in unseen
            {
                let recorded = |write| RecordedWrite {
                    space_id: doc.as_str().to_owned(),
                    came_at,
                    in_doc: false,
                    write,
                };
                let writes: Vec<RecordedWrite> = writes.into_iter().map(recorded).collect();
                if !writes.is_empty() {
                    record_unseen(conn, &block_id, false, writes).await?;
                }
            }
        }
    }
    Ok(())
}

/// Leave out of `unseen`, writes in `doc` that the move of `at` missed, which
/// made the node `made` in `space_id`'s doc, what the last move of the block had
/// seen: that copy stays. One made from this misses the same. In one doc the two
/// can share the maps kept by block, and the older seed can have won there.
fn drop_what_a_later_move_saw(
    registry: &LoroEngineRegistry,
    (space_id, at, made): (&SpaceId, i64, loro::ID),
    (doc, unseen): (&SpaceId, &mut Unseen),
    had: &loro::VersionVector,
) -> Result<(), AppError> {
    let Some((last_in, saw)) = registry.brought_last(&unseen.block_id, at) else {
        return Ok(());
    };
    let of_this = saw.get(space_id.as_str());
    let of_this = of_this.and_then(|saw| loro::VersionVector::decode(saw).ok());
    if of_this.is_some_and(|saw| saw.includes_id(made)) {
        return Ok(());
    }
    let asked = std::iter::once(unseen.block_id.as_str()).collect();
    let missed = registry.writes_unseen_with(&asked, &saw, (space_id, had))?;
    let mut missed = missed.into_iter().filter(|(of, _)| of == doc);
    let missed = missed.next().map(|(_, missed)| missed).unwrap_or_default();
    unseen.writes.retain(|write| {
        last_in == *space_id && !write.is_on_the_node()
            || missed.iter().any(|still| {
                still.came_at == unseen.came_at && still.writes.iter().any(|w| w.same_slot(write))
            })
    });
    Ok(())
}

/// The rows of `swept`, live here, went to the Trash with a block above them in
/// a copy just imported that has none of them. Where this device's restore of
/// that block is on record, record them with it.
pub async fn record_what_a_restore_brings(
    conn: &mut SqliteConnection,
    swept: &[&str],
) -> Result<(), AppError> {
    if !anything_waits(conn).await? {
        return Ok(());
    }
    for block_id in swept {
        let above = sqlx::query_scalar!(
            r#"WITH RECURSIVE above(id, parent_id, deleted_at, depth) AS (
                   SELECT id, parent_id, deleted_at, 0 FROM blocks WHERE id = ?
                   UNION ALL
                   SELECT b.id, b.parent_id, b.deleted_at, a.depth + 1
                   FROM blocks b JOIN above a ON b.id = a.parent_id
                   WHERE b.deleted_at = a.deleted_at AND a.depth < 100
               )
               SELECT d.writes FROM above a JOIN sync_deferred_purges d ON d.block_id = a.id
               ORDER BY a.depth"#,
            block_id,
        )
        .fetch_all(&mut *conn)
        .await?;
        for entries in above {
            let mut writes = recorded_writes(&entries)?;
            writes.sort_by_key(|write| write.came_at);
            let deletes = |write: &RecordedWrite| matches!(write.write, BlockWrite::Deleted(_));
            let last = writes.into_iter().rfind(deletes);
            if let Some(restore) = last.filter(|last| last.write == BlockWrite::Deleted(None)) {
                record_unseen(conn, block_id, false, vec![restore]).await?;
                break;
            }
        }
    }
    Ok(())
}

/// A local op on a waiting block, to be recorded once it has applied.
pub struct WaitingWrite {
    device_id: String,
    block_id: String,
    space_id: String,
    edited: bool,
    write: Write,
    /// How many ops of this device each doc with the block had before the op.
    ops_before: Vec<(SpaceId, i32)>,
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

/// Record `restore`, which has just brought `restored` back, there and in the
/// docs, if one of them is deferred. All are named: what else went to the Trash
/// with one of them stays there. So is what the delete it takes back put there
/// by the record or in a doc the rows are not of: they can show a copy on which
/// it is live.
pub async fn record_restored(
    conn: &mut SqliteConnection,
    engine: (&LoroEngineRegistry, &str),
    restore: &RestoreBlockPayload,
    restored: &[String],
) -> Result<(), AppError> {
    if !anything_waits(conn).await? {
        return Ok(());
    }
    let mut named: BTreeSet<String> = restored.iter().cloned().collect();
    let filter = agaric_store::block_descendants::DescendantWalkFilter::All;
    let root = restore.block_id.as_str();
    let under =
        agaric_store::block_descendants::collect_subtree_ids_unbounded(conn, root, filter).await?;
    for id in under {
        if !named.contains(&id) && went_at(conn, engine, &id, restore.deleted_at_ref).await? {
            named.insert(id);
        }
    }
    let mut concerned = false;
    for id in &named {
        concerned = concerned || is_deferred(conn, id).await?;
    }
    if concerned {
        for id in &named {
            // The space of a delete is not read.
            let undeleted = BlockWrite::Deleted(None);
            record_newest(conn, engine, (id, ""), false, undeleted, None).await?;
        }
    }
    Ok(())
}

/// The last delete of `block_id` on record, or the one in a doc, is of `at`.
async fn went_at(
    conn: &mut SqliteConnection,
    (registry, device_id): (&LoroEngineRegistry, &str),
    block_id: &str,
    at: i64,
) -> Result<bool, AppError> {
    let (mut writes, _) = recorded_on(conn, block_id).await?.unwrap_or_default();
    writes.sort_by_key(|write| write.came_at);
    let deletes = writes.iter().map(|recorded| &recorded.write);
    let last = deletes
        .rev()
        .find(|write| matches!(write, BlockWrite::Deleted(_)));
    if last == Some(&BlockWrite::Deleted(Some(at))) {
        return Ok(true);
    }
    for doc in registry.spaces_containing(block_id) {
        let deleted =
            registry.with_engine(&doc, device_id, |engine| engine.read_deleted_at(block_id))??;
        if deleted == Some(at.to_string()) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Record `record`, one root of a delete of several blocks, whose rows are
/// written without the kernel.
pub async fn record_one_of_several(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    record: &OpRecord,
) -> Result<(), AppError> {
    match write_on_a_waiting_block(conn, registry, record, &type_of(record)?).await? {
        Some(waiting) => waiting.record(conn, registry).await,
        None => Ok(()),
    }
}

fn type_of(record: &OpRecord) -> Result<OpType, AppError> {
    let unknown = |e| AppError::validation(format!("unknown op_type '{}': {e}", record.op_type));
    record.op_type.parse().map_err(unknown)
}

/// The user deletes `block_ids` for good. One of them that this device had put
/// on a page that moved without it is in no doc to be deleted from, and the
/// other device would wait for it: its purge goes to the doc it was put in.
pub async fn purge_left_behind(
    conn: &mut SqliteConnection,
    (registry, revert): super::loro_apply::EngineWrite<'_>,
    device_id: &str,
    block_ids: &[String],
) -> Result<(), AppError> {
    for block_id in block_ids {
        let (mut writes, _) = recorded_on(conn, block_id).await?.unwrap_or_default();
        writes.sort_by_key(|write| write.came_at);
        let put = |recorded: &&RecordedWrite| matches!(recorded.write, BlockWrite::Place { .. });
        let Some(put) = writes.iter().rfind(put) else {
            continue;
        };
        if !registry.spaces_containing(block_id).is_empty() {
            continue;
        }
        let space_id = SpaceId::from_trusted(&put.space_id);
        let mut guard = registry.for_space_recording(&space_id, device_id, revert)?;
        let engine = guard.engine_mut();
        engine.apply_create_block(block_id, "content", "", None, 1)?;
        engine.apply_purge_block(block_id)?;
    }
    Ok(())
}

/// What `record` is about to write on a deferred block, or put under one no doc
/// has beside it. A doc can hold a deferred block: the copy it shows between
/// two docs of a pull is not always the one this device last wrote on, and an
/// undo of that write finds nothing to change there. `None` for any other op:
/// nearly always, as nothing waits.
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
        if !is_deferred(conn, block_id.as_str()).await? {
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
    let mut ops_before = Vec::new();
    for doc in registry.spaces_containing(block_id.as_str()) {
        let ops = registry.with_engine(&doc, &record.device_id, |engine| engine.own_ops())?;
        ops_before.push((doc, ops));
    }
    Ok(Some(WaitingWrite {
        ops_before,
        device_id: record.device_id.clone(),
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
    /// Record it, after the op has applied, to the docs too.
    pub async fn record(
        self,
        conn: &mut SqliteConnection,
        registry: &LoroEngineRegistry,
    ) -> Result<(), AppError> {
        let engine = (registry, self.device_id.as_str());
        let id = self.block_id.as_str();
        let mut in_doc = None;
        for (doc, before) in self.ops_before {
            if registry.with_engine(&doc, engine.1, |engine| engine.own_ops())? > before {
                in_doc = Some(doc);
            }
        }
        let placed = match self.write {
            Write::This(write) => {
                let to = (id, self.space_id.as_str());
                return record_newest(conn, engine, to, self.edited, write, in_doc).await;
            }
            Write::Slot(slot) => place_in_rows(conn, id, slot).await?,
            Write::AsRanked => ranked_in_rows(conn, id).await?,
        };
        let Some((parent, order)) = placed else {
            sqlx::query!(
                "INSERT INTO sync_deferred_purges (block_id, edited) \
                 SELECT id, ?2 FROM blocks WHERE id = ?1 \
                 ON CONFLICT (block_id) DO UPDATE SET edited = MAX(edited, excluded.edited)",
                id,
                self.edited,
            )
            .execute(conn)
            .await?;
            return Ok(());
        };
        for sibling in placed_under(conn, &parent).await? {
            let write = place_in(&parent, &order, &sibling);
            let to = (sibling.as_str(), self.space_id.as_str());
            record_newest(conn, engine, to, false, write, None).await?;
        }
        let write = place_in(&parent, &order, id);
        // A doc without the parent took the op and left the block where it was.
        let in_doc = in_doc.filter(|doc| registry.spaces_containing(&parent).contains(doc));
        let to = (id, self.space_id.as_str());
        record_newest(conn, engine, to, self.edited, write, in_doc).await
    }
}

/// Record `write` on `block_id`, over the earlier ones of its slot. `in_doc`
/// is the doc the op wrote it in; without one it can still stand in a doc from
/// before, and that of the newest copy answers first.
async fn record_newest(
    conn: &mut SqliteConnection,
    (registry, device_id): (&LoroEngineRegistry, &str),
    (block_id, space_id): (&str, &str),
    edited: bool,
    write: BlockWrite,
    mut in_doc: Option<SpaceId>,
) -> Result<(), AppError> {
    let mut copies = registry.copies_of(block_id);
    while in_doc.is_none()
        && let Some(newest) = latest_move(&copies).cloned()
    {
        let own =
            registry.with_engine(&newest, device_id, |engine| engine.own_writes(&[block_id]))??;
        copies.retain(|(doc, _)| *doc != newest);
        let stands = own.values().flatten().any(|own| *own == write);
        in_doc = stands.then_some(newest);
    }
    if in_doc.is_none() {
        ensure_row(conn, block_id).await?;
    }
    let Some((mut writes, left)) = recorded_on(conn, block_id).await? else {
        return Ok(());
    };
    writes.retain(|earlier| !earlier.write.same_slot(&write));
    writes.push(RecordedWrite {
        space_id: in_doc.as_ref().map_or(space_id, SpaceId::as_str).to_owned(),
        came_at: i64::MAX,
        in_doc: in_doc.is_some(),
        write,
    });
    // What a doc has a purge can have seen, and one that had not says so.
    let edited = edited && in_doc.is_none();
    set_writes(conn, block_id, edited, (writes, left)).await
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

pub(super) async fn anything_waits(conn: &mut SqliteConnection) -> Result<bool, AppError> {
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
    Ok(is_deferred(conn, block_id).await? && registry.spaces_containing(block_id).is_empty())
}

/// Docs hold both blocks, but none holds the two: one is on the copy of the
/// page that another device moved.
fn in_two_docs(registry: &LoroEngineRegistry, block_id: &str, under: &str) -> bool {
    let block = registry.spaces_containing(block_id);
    let under = registry.spaces_containing(under);
    !block.is_empty() && !under.is_empty() && !block.iter().any(|doc| under.contains(doc))
}

/// `block_id` is in `sync_deferred_purges`, for the sweep to settle.
async fn is_deferred(conn: &mut SqliteConnection, block_id: &str) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM sync_deferred_purges WHERE block_id = ?) AS "row!: bool""#,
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

/// Put `id` under `parent`, right behind the first of `after` there, in the rows
/// alone.
pub async fn place_rows(
    tx: &mut SqliteConnection,
    id: &str,
    (parent, after): (&str, &[String]),
) -> Result<(), AppError> {
    sqlx::query!("UPDATE blocks SET parent_id = ? WHERE id = ?", parent, id)
        .execute(&mut *tx)
        .await?;
    let mut order = sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM blocks WHERE parent_id = ? AND id != ?
           ORDER BY position IS NULL, position, id"#,
        parent,
        id,
    )
    .fetch_all(&mut *tx)
    .await?;
    let slot = after
        .iter()
        .find_map(|before| order.iter().position(|sibling| sibling == before))
        .map_or(0, |before| before + 1);
    order.insert(slot, id.to_owned());
    crate::loro::projection::reproject_dense_positions(tx, &order).await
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
