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

use crate::loro::engine::{AttachmentFields, BlockWrite, DroppedCopy, MoveSaw, PropertyValue};
use crate::loro::registry::{LoroEngineRegistry, latest_move};

/// One entry of `sync_deferred_purges.writes`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordedWrite {
    /// The space whose doc the block was in, or the one its row names.
    pub space_id: String,
    /// When the block's page left that doc: a write in a doc the page reached
    /// by a later move is the later one.
    pub left_at: i64,
    /// Made while the block was in the table: later than any write an import
    /// adds, and than this device's own in the doc that has the block.
    #[serde(default)]
    pub newest: bool,
    /// The doc of `space_id` has it, for another device to see and write over:
    /// nothing to apply, unless a move that had not seen it takes the block.
    #[serde(default)]
    pub in_doc: bool,
    pub write: BlockWrite,
}

/// Sort `writes` by when this device made them, as far as that is known.
pub fn in_order_made(writes: &mut [RecordedWrite]) {
    writes.sort_by_key(|write| (write.newest, write.left_at));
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
    let Some(mut recorded) = recorded_on(conn, block_id).await? else {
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
    set_writes(conn, block_id, edited, &recorded).await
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

/// The writes in the row of `block_id`, `None` without one.
async fn recorded_on(
    conn: &mut SqliteConnection,
    block_id: &str,
) -> Result<Option<Vec<RecordedWrite>>, AppError> {
    let writes = sqlx::query_scalar!(
        "SELECT writes FROM sync_deferred_purges WHERE block_id = ?",
        block_id,
    )
    .fetch_optional(conn)
    .await?;
    Ok(writes
        .map(|writes| serde_json::from_str(&writes))
        .transpose()?)
}

async fn set_writes(
    conn: &mut SqliteConnection,
    block_id: &str,
    edited: bool,
    writes: &[RecordedWrite],
) -> Result<(), AppError> {
    let writes = serde_json::to_string(writes)?;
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
    let (mut ids, moved_here) = registry.with_engine(stale, device_id, |engine| {
        (engine.subtree_ids(block_id), engine.created_here(block_id))
    })?;
    ids.retain(|id| registry.spaces_containing(id).contains(newest));
    let copy = DroppedCopy {
        blocks: ids,
        top: block_id.to_owned(),
        left_at: at,
        saw,
        moved_here,
    };
    record_what_a_drop_lost(conn, registry, device_id, (stale, &copy)).await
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

/// Record what this device wrote on the blocks of `copy`, which a device took
/// or is about to take from `space_id`'s doc, that the newer copy lacks.
pub async fn record_what_a_drop_lost(
    conn: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    (space_id, copy): (&SpaceId, &DroppedCopy),
) -> Result<(), AppError> {
    let ids: std::collections::HashSet<&str> = copy.blocks.iter().map(String::as_str).collect();
    let mut docs = vec![(space_id.clone(), copy.left_at)];
    if copy.moved_here {
        // Its seed holds what this device wrote before it moved the block.
        let earlier = registry.docs_left_by(&copy.top).into_iter();
        docs.extend(earlier.filter(|(earlier, _)| earlier != space_id));
        docs.sort_by_key(|(_, left_at)| *left_at);
    }
    for (space_id, left_at) in docs {
        let saw = copy.saw.get(space_id.as_str()).map(Vec::as_slice);
        let unseen = registry.with_engine(&space_id, device_id, |engine| {
            engine.writes_unseen_with(&ids, saw)
        })??;
        for (id, writes) in unseen {
            let recorded: Vec<RecordedWrite> = writes
                .into_iter()
                .map(|write| RecordedWrite {
                    space_id: space_id.as_str().to_owned(),
                    left_at,
                    newest: false,
                    in_doc: false,
                    write,
                })
                .collect();
            record_unseen(conn, &id, false, recorded).await?;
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
    let mut writes = recorded_on(conn, block_id).await?.unwrap_or_default();
    in_order_made(&mut writes);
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
        let mut writes = recorded_on(conn, block_id).await?.unwrap_or_default();
        in_order_made(&mut writes);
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
    let Some(mut writes) = recorded_on(conn, block_id).await? else {
        return Ok(());
    };
    writes.retain(|earlier| !earlier.write.same_slot(&write));
    writes.push(RecordedWrite {
        space_id: in_doc.as_ref().map_or(space_id, SpaceId::as_str).to_owned(),
        left_at: 0,
        newest: true,
        in_doc: in_doc.is_some(),
        write,
    });
    // What a doc has a purge can have seen, and one that had not says so.
    set_writes(conn, block_id, edited && in_doc.is_none(), &writes).await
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
