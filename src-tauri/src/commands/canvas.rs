//! A canvas page's writes (#7214): its marker, and its cards' place, shape,
//! colour and connectors, set or removed in one call so one gesture is one
//! transaction and one undo step.

use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::db::{CommandTx, WriteCtx};
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::block_ops::{held_property_value, set_property_value_in_tx};
use agaric_store::op::{OpRef, PropertyValueFields, is_canvas_property_key};

use super::{WithOps, capture_op_refs, delete_property_in_tx, sanitize_internal_error};

/// One write of [`set_canvas_properties`]: `value` as the key's text, or
/// `None` to remove the key.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasWrite {
    pub block_id: BlockId,
    pub key: String,
    pub value: Option<String>,
}

/// The kind of block `key` is written on: the marker on a page, a card's
/// keys and connectors on a content block.
fn block_type_for(key: &str) -> Result<&'static str, AppError> {
    match key {
        "canvas" => Ok("page"),
        _ if is_canvas_property_key(key) => Ok("content"),
        _ => Err(AppError::validation(format!(
            "'{key}' is not a canvas property key"
        ))),
    }
}

/// Apply every write in one transaction: a value is set as text, `None`
/// removes the key. A block that is gone or in the Trash is skipped, and a
/// removal of a key the block does not hold appends no op, so an all-skipped
/// batch appends nothing.
///
/// # Errors
///
/// - [`AppError::Validation`] — empty `writes`, more than
///   `MAX_BATCH_BLOCK_IDS` of them, a key that is not a canvas's, or a key on
///   the wrong kind of block (`canvas` on a page, every other on a content
///   block); nothing is written
/// - whatever `set_property` refuses a write with; nothing is written
#[instrument(skip_all, fields(count = writes.len()), err(level = "info"))]
pub async fn set_canvas_properties_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    writes: Vec<CanvasWrite>,
) -> Result<(), AppError> {
    if writes.is_empty() {
        return Err(AppError::validation("writes list cannot be empty".into()));
    }
    crate::commands::ensure_batch_within_cap("writes", writes.len())?;

    let mut tx = CommandTx::begin_immediate(pool, "set_canvas_properties").await?;
    let state = materializer.loro_state();
    tx.arm_engine_rollback(state);

    let ids_json = serde_json::to_string(&writes.iter().map(|w| &w.block_id).collect::<Vec<_>>())?;
    let live: HashMap<String, String> = sqlx::query!(
        r#"SELECT id AS "id!: String", block_type FROM blocks
           WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL"#,
        ids_json
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .map(|row| (row.id, row.block_type))
    .collect();

    for write in writes {
        let kind = block_type_for(&write.key)?;
        let Some(block_type) = live.get(write.block_id.as_str()) else {
            continue;
        };
        if block_type != kind {
            return Err(AppError::validation(format!(
                "'{}' can only be set on a {kind} block; block '{}' is a '{block_type}' block",
                write.key, write.block_id
            )));
        }
        let id = write.block_id.as_str();
        if let Some(text) = write.value {
            let value = PropertyValueFields {
                value_text: Some(text),
                ..Default::default()
            };
            // Boxed: inlined, the six-slot write trips `clippy::large_futures`.
            let (_, record) = Box::pin(set_property_value_in_tx(
                &mut tx,
                state,
                device_id,
                id.to_owned(),
                &write.key,
                value,
                None,
            ))
            .await?;
            tx.enqueue_background(Arc::new(record));
        } else if held_property_value(&mut tx, id, &write.key)
            .await?
            .is_some()
        {
            let record = delete_property_in_tx(&mut tx, state, device_id, id, &write.key).await?;
            tx.enqueue_background(record);
        }
    }
    tx.commit_and_dispatch(materializer).await?;
    Ok(())
}

/// Reply of [`set_canvas_properties`]: the [`WithOps`] wire shape with no
/// payload. `WithOps<()>` would bind as `{ op_refs } & null`, which is `never`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasWriteOps {
    /// The op-log refs appended, in append order; empty when nothing was.
    pub op_refs: Vec<OpRef>,
}

/// Tauri command: [`set_canvas_properties_inner`], with the refs of the ops it
/// appended for the undo stack.
#[tauri::command]
#[specta::specta]
pub async fn set_canvas_properties(
    ctx: State<'_, WriteCtx>,
    writes: Vec<CanvasWrite>,
) -> Result<CanvasWriteOps, AppError> {
    capture_op_refs(set_canvas_properties_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        writes,
    ))
    .await
    .map(|WithOps { op_refs, .. }| CanvasWriteOps { op_refs })
    .map_err(sanitize_internal_error)
}
