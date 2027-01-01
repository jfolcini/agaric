//! Enter inside a block's text and a merge into the block above, each as one
//! transaction of the ops the single commands append.

use agaric_engine::block_ops::{create_block_in_tx, fetch_live_block_in_tx};
use agaric_engine::edit_rebase::rebase_edit;
use serde::{Deserialize, Serialize};
use specta::Type;
use tracing::instrument;

use super::super::*;
use super::crud::{delete_block_in_tx, edit_block_in_tx, remove_deleted_fts};
use super::move_ops::{live_placement, move_blocks_batch_in_tx, ordered_live_children};
use crate::commands::tag_defaults::commit_with_tag_defaults;
use crate::db::{CommandTx, WriteCtx};

/// What [`split_block`] cuts where.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SplitBlockRequest {
    /// The block split, which keeps `before`.
    pub block_id: BlockId,
    pub before: String,
    /// The text of the block created as the next sibling.
    pub after: String,
    /// The created block's id, minted by the caller, which has already shown it.
    pub new_block_id: BlockId,
    /// The text the editor started from, as for `edit_block`.
    pub base_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct SplitResponse {
    /// The split block as written: its text is not `before` when it was rebased.
    pub block: BlockRow,
    pub created: BlockRow,
}

/// What [`merge_blocks`] joins into what.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MergeBlocksRequest {
    /// The block merged away.
    pub block_id: BlockId,
    /// The block that takes its text and its children.
    pub into_id: BlockId,
    /// The target's new text, joined by the caller: the join is Markdown-aware.
    pub merged_text: String,
    /// The target's text as the caller knew it, as for `edit_block`.
    pub base_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct MergeResponse {
    /// The block merged into, as written.
    pub block: BlockRow,
    /// The merged-away block's children, now under `block`.
    pub moves: Vec<MoveResponse>,
}

/// `after` with the edit that turned `base` into `now` while the editor was
/// open, unless the split already holds that edit or the split block, which
/// takes `before`, gets it.
fn after_unseen_edit(base: &str, before: &str, after: String, now: &str) -> String {
    if format!("{before}{after}") == now || rebase_edit(base, before, now).is_some() {
        return after;
    }
    rebase_edit(base, &after, now).unwrap_or(after)
}

/// Split `block_id` at the caret: it keeps `before`, and `after` becomes its
/// next sibling, in one transaction.
///
/// The create comes first: a `[[link]]` into another space that sits after the
/// caret is accepted only while a live block of the page still holds it.
///
/// # Errors
///
/// - [`AppError::NotFound`] — the block does not exist or is deleted
/// - [`AppError::Conflict`] / [`AppError::Ulid`] — `new_block_id` is taken or malformed
/// - [`AppError::Validation`] — either text is over the length cap or links into another space
#[instrument(skip_all, fields(block_id = ?request.block_id), err(level = "info"))]
pub async fn split_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    request: SplitBlockRequest,
) -> Result<SplitResponse, AppError> {
    let block_id = request.block_id.into_string();
    let state = materializer.loro_state();
    let mut tx = CommandTx::begin_immediate(pool, "split_block").await?;
    tx.arm_engine_rollback(state);

    let placement = live_placement(&mut tx, &block_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("block '{block_id}' (not found or deleted)")))?;
    let source = fetch_live_block_in_tx(&mut tx, &block_id).await?;
    tx.note_text_moved(request.new_block_id.as_str(), source.content.as_deref());
    let after = match request.base_text.as_deref() {
        Some(base) => {
            let now = source.content.as_deref().unwrap_or_default();
            after_unseen_edit(base, &request.before, request.after, now)
        }
        None => request.after,
    };
    let (created, create_op) = create_block_in_tx(
        &mut tx,
        state,
        device_id,
        "content".into(),
        after,
        placement.parent_id.map(BlockId::into_string),
        Some(placement.index + 1),
        Some(request.new_block_id),
    )
    .await?;
    tx.enqueue_background(create_op);
    let block = edit_block_in_tx(
        &mut tx,
        state,
        device_id,
        block_id,
        request.before,
        request.base_text.as_deref(),
    )
    .await?;

    commit_with_tag_defaults(tx, materializer, device_id).await?;
    Ok(SplitResponse { block, created })
}

/// Merge `block_id` into `into_id`: `into_id` takes `merged_text`, the live
/// children of `block_id` move under it, and `block_id` is deleted, in one
/// transaction. The children follow `into_id`'s own, or take `block_id`'s place
/// when it is one of those, so the page keeps its reading order.
///
/// The edit precedes the delete for the reason [`split_block_inner`]
/// gives; the moves precede it so the delete's cascade takes the block alone.
///
/// # Errors
///
/// - [`AppError::InvalidOperation`] — the two ids are one block, `block_id` is
///   already deleted, or `into_id` is its child
/// - [`AppError::NotFound`] — either block does not exist, or `into_id` is deleted
/// - [`AppError::Validation`] — the text is over the length cap or links into
///   another space, `into_id` sits deeper under `block_id`, or a child would
///   pass the depth cap
#[instrument(skip_all, fields(block_id = ?request.block_id), err(level = "info"))]
pub async fn merge_blocks_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    request: MergeBlocksRequest,
) -> Result<MergeResponse, AppError> {
    // Without this the block would be edited, then deleted.
    if request.block_id == request.into_id {
        return Err(AppError::InvalidOperation(format!(
            "block '{}' cannot be merged into itself",
            request.block_id.as_str()
        )));
    }
    let block_id = request.block_id.into_string();
    let state = materializer.loro_state();
    let mut tx = CommandTx::begin_immediate(pool, "merge_blocks").await?;
    tx.arm_engine_rollback(state);

    let source = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", block_id)
        .fetch_optional(&mut **tx)
        .await?
        .flatten();
    tx.note_text_moved(request.into_id.as_str(), source.as_deref());
    let block = edit_block_in_tx(
        &mut tx,
        state,
        device_id,
        request.into_id.as_str().to_owned(),
        request.merged_text,
        request.base_text.as_deref(),
    )
    .await?;
    let children = ordered_live_children(&mut tx, Some(&block_id)).await?;
    let moves = if children.is_empty() {
        Vec::new()
    } else {
        let slot = ordered_live_children(&mut tx, Some(request.into_id.as_str()))
            .await?
            .iter()
            .position(|id| *id == block_id);
        Box::pin(move_blocks_batch_in_tx(
            &mut tx,
            state,
            device_id,
            children
                .iter()
                .map(|id| BlockId::from_trusted(id))
                .collect(),
            Some(request.into_id),
            // A slot past the last child is an append.
            slot.and_then(|slot| i64::try_from(slot).ok())
                .unwrap_or(i64::MAX),
        ))
        .await?
    };
    let deleted = delete_block_in_tx(&mut tx, state, device_id, block_id).await?;

    commit_with_tag_defaults(tx, materializer, device_id).await?;
    remove_deleted_fts(pool, std::slice::from_ref(&deleted)).await;
    Ok(MergeResponse { block, moves })
}

/// Tauri command: Enter inside a block's text. Delegates to [`split_block_inner`];
/// the response carries the refs of the create and the edit, in that order.
#[tauri::command]
pub async fn split_block(
    ctx: State<'_, WriteCtx>,
    request: SplitBlockRequest,
) -> Result<WithOps<SplitResponse>, AppError> {
    capture_op_refs(split_block_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        request,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: merge a block into the one above. Delegates to
/// [`merge_blocks_inner`]; the response carries the refs of the edit, each
/// move and the delete, in that order.
#[tauri::command]
pub async fn merge_blocks(
    ctx: State<'_, WriteCtx>,
    request: MergeBlocksRequest,
) -> Result<WithOps<MergeResponse>, AppError> {
    capture_op_refs(merge_blocks_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        request,
    ))
    .await
    .map_err(sanitize_internal_error)
}
