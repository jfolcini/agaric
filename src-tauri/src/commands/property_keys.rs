//! Rename a property key, and merge one key into another: one
//! `RenamePropertyKey` or `RewriteProperties` op each, in the space whose
//! definitions they are, and a `SetProperty` for each tag that lists the key.

use agaric_engine::loro::doc_key::doc_of;
use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{SqliteConnection, SqlitePool};
use tauri::State;
use tracing::instrument;

use crate::db::{CommandTx, ReadPool, WriteCtx};
use crate::materializer::Materializer;
use agaric_core::error::{AppError, ValidationCode};
use agaric_core::ulid::BlockId;
use agaric_engine::import::write_property_list;
use agaric_engine::loro::engine::PropertyValue;
use agaric_engine::loro::projection::visible_holders;
use agaric_engine::loro::shared::LoroState;
use agaric_store::op::{
    OpPayload, PropertyDefState, PropertyDefWrite, PropertyList, PropertyListItem,
    PropertyValueFields, PropertyValueWrite, RenamePropertyKeyPayload, RewritePropertiesPayload,
    RewriteReason, SetPropertyPayload, TAG_DEFAULTS_KEY, TAG_TABLE_KEY, is_internal_property_key,
};
use agaric_store::space::SpaceId;

use super::properties::{
    append_and_apply, refuse_builtin_definition_write, refuse_new_definition_key,
    user_property_def, validate_property_def_shape,
};
use super::{PropertyDefinition, WithOps, capture_op_refs, sanitize_internal_error};

/// What merging one key into another does to a space's blocks, the Trash's
/// included (#5841): `moved` blocks hold the merged key and not the target, so
/// their value moves; `dropped` blocks hold both, so they keep the target and
/// lose the merged key's value, which an undo brings back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct PropertyMergeCounts {
    pub moved: i64,
    pub dropped: i64,
}

/// Refuse a rename, merge or type change of `key`, or a move of values into
/// it, when it is one the app writes for itself (`INTERNAL_PROPERTY_KEYS`):
/// moving or converting the template markers' values, say, would break
/// templates.
pub(crate) fn refuse_internal_key(key: &str) -> Result<(), AppError> {
    if is_internal_property_key(key) {
        return Err(AppError::validation(format!(
            "property '{key}' is the app's own and cannot be changed"
        )));
    }
    Ok(())
}

/// Refuse `key` as the key a rename, or its undo, moves a space's values to:
/// it must be a well-formed key of the user's, and one `space_id`
/// neither declares nor holds a value under on any block, the Trash's
/// included.
pub(crate) async fn refuse_taken_key(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
) -> Result<(), AppError> {
    validate_property_def_shape(key, "text", None)?;
    refuse_internal_key(key)?;
    if user_property_def(conn, space_id, key).await?.is_some() {
        return Err(AppError::validation(format!(
            "'{key}' is already a property of this space"
        )));
    }
    let used: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "n!: i64" FROM block_properties bp
           JOIN blocks b ON b.id = bp.block_id
           WHERE bp.key = ?1 AND (b.space_id = ?2 OR b.id = ?2)"#,
        key,
        space_id,
    )
    .fetch_one(&mut *conn)
    .await?;
    if used > 0 {
        return Err(AppError::validation(format!(
            "'{key}' is already used by {used} block(s) of this space, the Trash included"
        )));
    }
    Ok(())
}

/// `space_id`'s definition of `key`, or `NotFound`.
pub(crate) async fn declared_def(
    conn: &mut SqliteConnection,
    space_id: &str,
    key: &str,
) -> Result<PropertyDefState, AppError> {
    user_property_def(conn, space_id, key)
        .await?
        .map(PropertyDefState::from)
        .ok_or_else(|| AppError::NotFound(format!("property definition '{key}'")))
}

/// Write `new_key` for `old_key` in what each of `space_id`'s tags lists, gives
/// a default for (where it lists `old_key`), is chosen under and shows its
/// table by. A tag that has both keeps what it has under `new_key`. The Trash's tags follow, as its
/// blocks' values do: once one is purged, an undo of its op is refused, and the
/// rename's with it.
async fn move_tag_key(
    tx: &mut CommandTx,
    state: &LoroState,
    device_id: &str,
    space_id: &str,
    old_key: &str,
    new_key: &str,
) -> Result<(), AppError> {
    let rows = sqlx::query!(
        r#"SELECT bp.block_id, bp.key, bp.value_text, bp.value_list AS "value_list: PropertyList",
                  listed.value_list AS "listed?: PropertyList",
                  bp.key = 'tag_table' AND EXISTS (
                      -- By the tag or one it nests under, whose keys are its columns too.
                      SELECT 1 FROM block_properties op
                      JOIN blocks o ON o.id = op.block_id
                      JOIN json_each(op.value_list) j
                      WHERE op.key = 'tag_properties' AND j.value = ?2 AND o.space_id = ?1
                        AND (o.id = t.id
                             OR (o.block_type = 'tag' AND o.deleted_at IS NULL
                                 AND substr(t.content, 1, length(o.content) + 1)
                                     = (o.content || '/') COLLATE NOCASE))
                  ) AS "offers_new!: bool"
           FROM block_properties bp
           JOIN blocks t ON t.id = bp.block_id
           LEFT JOIN block_properties listed
             ON listed.block_id = bp.block_id AND listed.key = 'tag_properties'
           WHERE bp.key IN ('tag_properties', 'tag_defaults', 'tag_referenced_by', 'tag_table')
             AND t.block_type = 'tag' AND t.space_id = ?1
           ORDER BY bp.block_id, bp.key"#,
        space_id,
        new_key,
    )
    .fetch_all(&mut ***tx)
    .await?;
    for row in rows {
        let lists = |key| row.listed.as_ref().is_some_and(|list| lists_key(list, key));
        let prior = PropertyValueFields {
            value_text: row.value_text,
            value_list: row.value_list,
            ..Default::default()
        };
        let text = |value_text| PropertyValueFields {
            value_text: Some(value_text),
            ..Default::default()
        };
        let moved = match row.key.as_str() {
            TAG_DEFAULTS_KEY => prior
                .value_text
                .as_deref()
                .filter(|_| lists(old_key))
                .and_then(|given| moved_defaults(given, old_key, new_key, lists(new_key)))
                .map(text),
            TAG_TABLE_KEY => prior
                .value_text
                .as_deref()
                .and_then(|table| moved_table(table, old_key, new_key, row.offers_new))
                .map(text),
            _ => prior
                .value_list
                .as_ref()
                .and_then(|list| moved_list(list, old_key, new_key))
                .map(|list| PropertyValueFields {
                    value_list: Some(list),
                    ..Default::default()
                }),
        };
        let Some(moved) = moved else { continue };
        let payload = OpPayload::SetProperty(SetPropertyPayload {
            prior: Some(prior),
            ..SetPropertyPayload::with_value(BlockId::from_trusted(&row.block_id), row.key, moved)
        });
        append_and_apply(tx, state, device_id, payload).await?;
    }
    Ok(())
}

fn lists_key(list: &PropertyList, key: &str) -> bool {
    list.0
        .iter()
        .any(|item| matches!(item, PropertyListItem::Text(k) if k == key))
}

/// `list` with `new_key` in `old_key`'s place, or without `old_key` where it
/// lists both; `None` when it does not list `old_key`.
fn moved_list(list: &PropertyList, old_key: &str, new_key: &str) -> Option<PropertyList> {
    let at = list
        .0
        .iter()
        .position(|item| matches!(item, PropertyListItem::Text(k) if k == old_key))?;
    let mut items = list.0.clone();
    if lists_key(list, new_key) {
        items.remove(at);
    } else {
        items[at] = PropertyListItem::Text(new_key.to_owned());
    }
    Some(PropertyList(items))
}

/// The defaults `text` holds with `old_key`'s under `new_key`, unless the tag
/// `lists_new` and has one there: one left from before `new_key` was taken off
/// the list is dropped. `None` when that changes nothing.
fn moved_defaults(text: &str, old_key: &str, new_key: &str, lists_new: bool) -> Option<String> {
    let mut defaults: BTreeMap<String, String> = serde_json::from_str(text).ok()?;
    let left_over = !lists_new && defaults.remove(new_key).is_some();
    let moved = defaults.remove(old_key);
    if moved.is_none() && !left_over {
        return None;
    }
    if let Some(moved) = moved {
        defaults.entry(new_key.to_owned()).or_insert(moved);
    }
    serde_json::to_string(&defaults).ok()
}

/// `text`, how a tag's page shows its table (`use-tag-table.ts`), with
/// `new_key` for `old_key`; `None` when it does not name `old_key`. Its sort and
/// columns keep what they have under a `new_key` the tag `offers_new`, and drop
/// what an earlier property of that name left; a sort by `old_key` alone is one
/// by `new_key`. Every filter stays: one works,
/// and its chip shows, whether or not the tag offers its key.
fn moved_table(text: &str, old_key: &str, new_key: &str, offers_new: bool) -> Option<String> {
    let mut table: Value = serde_json::from_str(text).ok()?;
    let mut named = false;
    for (part, key_at) in [
        ("sort", "/source/key"),
        ("order", ""),
        ("hidden", ""),
        ("filters", "/column"),
    ] {
        let Some(items) = table.get_mut(part).and_then(Value::as_array_mut) else {
            continue;
        };
        let holds = |item: &Value, key: &str| item.pointer(key_at).is_some_and(|k| k == key);
        named |= items.iter().any(|item| holds(item, old_key));
        let dropped = match part {
            "filters" => None,
            "sort" if !items.iter().any(|item| holds(item, new_key)) => None,
            _ if offers_new => Some(old_key),
            _ => Some(new_key),
        };
        let mut moved: Vec<Value> = Vec::new();
        for mut item in std::mem::take(items) {
            if dropped.is_some_and(|key| holds(&item, key)) {
                continue;
            }
            if holds(&item, old_key)
                && let Some(key) = item.pointer_mut(key_at)
            {
                *key = new_key.into();
            }
            // Two filters can become one.
            if !moved.contains(&item) {
                moved.push(item);
            }
        }
        *items = moved;
    }
    named.then(|| table.to_string())
}

/// Rename `space_id`'s property `old_key` to `new_key`: the
/// definition and every value of the space's blocks under it, the Trash's
/// included, move in one `RenamePropertyKey` op, and every tag that lists the
/// key lists the new one (`move_tag_key`). Returns the definition under
/// its new key.
///
/// # Errors
///
/// - [`AppError::Validation`] coded [`ValidationCode::BuiltinPropertyLocked`]
///   when either key is built in.
/// - [`AppError::Validation`] when the keys are equal, either is the app's
///   own, `new_key` is malformed, or the space declares or uses `new_key`.
/// - [`AppError::NotFound`] when the space does not declare `old_key`.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn rename_property_key_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    space_id: &str,
    old_key: String,
    new_key: String,
) -> Result<PropertyDefinition, AppError> {
    if old_key == new_key {
        return Err(AppError::validation(format!(
            "'{old_key}' cannot be renamed to itself"
        )));
    }
    refuse_builtin_definition_write(&old_key)?;
    refuse_internal_key(&old_key)?;
    let mut tx = CommandTx::begin_immediate(pool, "rename_property_key").await?;
    tx.arm_engine_rollback(materializer.loro_state());
    declared_def(&mut tx, space_id, &old_key).await?;
    refuse_taken_key(&mut tx, space_id, &new_key).await?;
    refuse_new_definition_key(&mut tx, space_id, &new_key).await?;
    let payload = OpPayload::RenamePropertyKey(RenamePropertyKeyPayload {
        space_id: BlockId::from_trusted(space_id),
        old_key: old_key.clone(),
        new_key: new_key.clone(),
    });
    let state = materializer.loro_state();
    append_and_apply(&mut tx, state, device_id, payload).await?;
    move_tag_key(&mut tx, state, device_id, space_id, &old_key, &new_key).await?;
    let renamed = user_property_def(&mut tx, space_id, &new_key)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("property definition '{new_key}'")))?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(renamed)
}

/// The definitions of `from_key` and `into_key`, which `space_id` must both
/// declare, as user keys of one type.
async fn mergeable_defs(
    conn: &mut SqliteConnection,
    space_id: &str,
    from_key: &str,
    into_key: &str,
) -> Result<(PropertyDefState, PropertyDefState), AppError> {
    if from_key == into_key {
        return Err(AppError::validation(format!(
            "'{from_key}' cannot be merged into itself"
        )));
    }
    refuse_builtin_definition_write(from_key)?;
    refuse_builtin_definition_write(into_key)?;
    refuse_internal_key(from_key)?;
    refuse_internal_key(into_key)?;
    let from = declared_def(conn, space_id, from_key).await?;
    let into = declared_def(conn, space_id, into_key).await?;
    if from.value_type != into.value_type {
        return Err(AppError::validation(format!(
            "'{from_key}' is a {} property and '{into_key}' a {} one: change one type first",
            from.value_type, into.value_type
        )));
    }
    if from.multiple != into.multiple {
        return Err(AppError::validation(format!(
            "'{from_key}' and '{into_key}' do not both hold a list, or both one value"
        )));
    }
    Ok((from, into))
}

/// [`PropertyMergeCounts`] of merging `from_key` into `into_key` in
/// `space_id`, from the rows the user sees. Trashed blocks count: the merge
/// rewrites their values too.
async fn property_merge_counts(
    conn: &mut SqliteConnection,
    space_id: &str,
    from_key: &str,
    into_key: &str,
) -> Result<PropertyMergeCounts, AppError> {
    let row = sqlx::query!(
        r#"SELECT COUNT(*) AS "held!: i64", COUNT(i.block_id) AS "dropped!: i64"
           FROM block_properties f
           JOIN blocks b ON b.id = f.block_id
           LEFT JOIN block_properties i ON i.block_id = f.block_id AND i.key = ?3
           WHERE f.key = ?2 AND (b.space_id = ?1 OR b.id = ?1)"#,
        space_id,
        from_key,
        into_key,
    )
    .fetch_one(conn)
    .await?;
    Ok(PropertyMergeCounts {
        moved: row.held - row.dropped,
        dropped: row.dropped,
    })
}

/// What merging `from_key` into `into_key` would move and drop in `space_id`,
/// which [`merge_property_key_inner`] takes as its acknowledgement.
/// Refused as the merge is.
#[instrument(skip(pool), err(level = "info"))]
pub async fn preview_property_merge_inner(
    pool: &SqlitePool,
    space_id: &str,
    from_key: String,
    into_key: String,
) -> Result<PropertyMergeCounts, AppError> {
    let mut conn = pool.acquire().await?;
    mergeable_defs(&mut conn, space_id, &from_key, &into_key).await?;
    property_merge_counts(&mut conn, space_id, &from_key, &into_key).await
}

/// `value` in the slot the engine's own kind of it projects from: a string is
/// text, whatever the definition later types it as.
pub(crate) fn value_fields(value: &PropertyValue) -> Option<PropertyValueFields> {
    let mut fields = PropertyValueFields::default();
    match value {
        PropertyValue::Str(s) => fields.value_text = Some(s.clone()),
        PropertyValue::Num(n) => fields.value_num = Some(*n),
        PropertyValue::Bool(b) => fields.value_bool = Some(*b),
        PropertyValue::List(list) => fields.value_list = Some(list.clone()),
        PropertyValue::Null => return None,
    }
    Some(fields)
}

/// A held value as the lists of a key's values show it: a list as its line
/// of text ([`write_property_list`]), so a list of one `a, b` item reads
/// apart from a list of `a` and `b`.
pub(crate) fn shown_value(value: &PropertyValue) -> String {
    match value {
        PropertyValue::List(list) => {
            let items = list
                .0
                .iter()
                .map(|item| shown_value(&PropertyValue::from(item)));
            write_property_list(&items.collect::<Vec<_>>())
        }
        single => single.as_legacy_string().unwrap_or_default(),
    }
}

/// The value writes of merging `from_key` into `into_key`, read from the
/// document (a ref whose block is gone, which SQL cannot show, moves too),
/// in block order. Every `from_key` value is removed; one whose block is not
/// in `into_shown` (the blocks whose `into_key` value SQL shows, as the
/// preview counts them) is written there as well, over any value only the doc
/// holds, which the write records so an undo puts it back.
fn merge_value_writes(
    state: &LoroState,
    device_id: &str,
    space_id: &str,
    (from_key, into_key): (&str, &str),
    into_shown: &HashSet<String>,
) -> Result<Vec<PropertyValueWrite>, AppError> {
    let (mut from, into) = {
        let mut guard = state
            .registry
            .for_doc(&doc_of(&SpaceId::from_trusted(space_id)), device_id)?;
        let engine = guard.engine_mut();
        (
            engine.read_property_holders(space_id, from_key)?,
            engine.read_property_holders(space_id, into_key)?,
        )
    };
    let mut into_hidden: HashMap<String, PropertyValueFields> = into
        .into_iter()
        .filter_map(|(block_id, value)| Some((block_id, value_fields(&value)?)))
        .collect();
    from.sort_by(|a, b| a.0.cmp(&b.0));
    let mut writes = Vec::with_capacity(from.len() * 2);
    for (block_id, value) in from {
        let moves = !into_shown.contains(&block_id);
        let prior = into_hidden.remove(&block_id);
        let block_id = BlockId::from_trusted(&block_id);
        let value = value_fields(&value);
        writes.push(PropertyValueWrite {
            block_id: block_id.clone(),
            key: from_key.to_owned(),
            value: None,
            prior: value.clone(),
        });
        if moves && value.is_some() {
            writes.push(PropertyValueWrite {
                block_id,
                key: into_key.to_owned(),
                value,
                prior,
            });
        }
    }
    Ok(writes)
}

/// `into`'s options followed by those of `from` it lacks; `into` as it is
/// stored when it lacks none.
fn union_options(into: Option<&str>, from: Option<&str>) -> Result<Option<String>, AppError> {
    let (Some(into), Some(from)) = (into, from) else {
        return Ok(into.map(str::to_owned));
    };
    let mut options: Vec<String> = serde_json::from_str(into)?;
    let held = options.len();
    for option in serde_json::from_str::<Vec<String>>(from)? {
        if !options.contains(&option) {
            options.push(option);
        }
    }
    if options.len() == held {
        return Ok(Some(into.to_owned()));
    }
    Ok(Some(serde_json::to_string(&options)?))
}

/// The definition writes of a merge, `from_key`'s then `into_key`'s: the
/// first is deleted, the second keeps its type and gains the first's options.
fn merge_def_writes(
    from_key: &str,
    from: PropertyDefState,
    into_key: &str,
    into: PropertyDefState,
) -> Result<Vec<PropertyDefWrite>, AppError> {
    let merged = PropertyDefState {
        options: union_options(into.options.as_deref(), from.options.as_deref())?,
        ..into.clone()
    };
    Ok(vec![
        PropertyDefWrite {
            key: from_key.to_owned(),
            def: None,
            prior: Some(from),
        },
        PropertyDefWrite {
            key: into_key.to_owned(),
            def: Some(merged),
            prior: Some(into),
        },
    ])
}

/// Merge `space_id`'s property `from_key` into `into_key`, of the same type,
/// in one `RewriteProperties` op: every value under `from_key` moves
/// to `into_key`, except on a block already holding `into_key`, which keeps it
/// (the `from_key` value is recorded, so an undo brings it back); `from_key`'s
/// definition is deleted, and a select's options are unioned. Every tag that
/// lists `from_key` lists `into_key` (`move_tag_key`). Returns `into_key`'s
/// definition.
///
/// `acknowledged` is what [`preview_property_merge_inner`] answered; the merge
/// counts again in its transaction and refuses when the answer changed.
///
/// # Errors
///
/// - [`AppError::Validation`] coded [`ValidationCode::UnacknowledgedPropertyLoss`]
///   when the counts differ from `acknowledged`.
/// - [`AppError::Validation`] coded [`ValidationCode::BuiltinPropertyLocked`]
///   when either key is built in.
/// - [`AppError::Validation`] when the keys are equal, either is the app's own
///   or their types differ.
/// - [`AppError::NotFound`] when the space does not declare either key.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn merge_property_key_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    space_id: &str,
    from_key: String,
    into_key: String,
    acknowledged: PropertyMergeCounts,
) -> Result<PropertyDefinition, AppError> {
    let mut tx = CommandTx::begin_immediate(pool, "merge_property_key").await?;
    tx.arm_engine_rollback(materializer.loro_state());
    let (from, into) = mergeable_defs(&mut tx, space_id, &from_key, &into_key).await?;
    let counts = property_merge_counts(&mut tx, space_id, &from_key, &into_key).await?;
    if counts != acknowledged {
        return Err(AppError::validation_coded(
            ValidationCode::UnacknowledgedPropertyLoss,
            format!(
                "merging '{from_key}' into '{into_key}' now moves {} and drops {} value(s); \
                 preview it again",
                counts.moved, counts.dropped
            ),
        ));
    }
    let into_shown = visible_holders(&mut tx, space_id, &into_key).await?;
    let state = materializer.loro_state();
    let keys = (from_key.as_str(), into_key.as_str());
    let payload = OpPayload::RewriteProperties(RewritePropertiesPayload {
        space_id: BlockId::from_trusted(space_id),
        reason: RewriteReason::Merge,
        values: merge_value_writes(state, device_id, space_id, keys, &into_shown)?,
        defs: merge_def_writes(&from_key, from, &into_key, into)?,
    });
    append_and_apply(&mut tx, state, device_id, payload).await?;
    move_tag_key(&mut tx, state, device_id, space_id, &from_key, &into_key).await?;
    let merged = user_property_def(&mut tx, space_id, &into_key)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("property definition '{into_key}'")))?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(merged)
}

/// Tauri command: rename a space's property key. Delegates to
/// [`rename_property_key_inner`]; the response carries the op refs.
#[tauri::command]
pub async fn rename_property_key(
    ctx: State<'_, WriteCtx>,
    space_id: SpaceId,
    old_key: String,
    new_key: String,
) -> Result<WithOps<PropertyDefinition>, AppError> {
    space_id.validate_shape()?;
    capture_op_refs(rename_property_key_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        space_id.as_str(),
        old_key,
        new_key,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: what merging one of a space's property keys into another
/// would move and drop. Delegates to [`preview_property_merge_inner`].
#[tauri::command]
pub async fn preview_property_merge(
    read_pool: State<'_, ReadPool>,
    space_id: SpaceId,
    from_key: String,
    into_key: String,
) -> Result<PropertyMergeCounts, AppError> {
    space_id.validate_shape()?;
    preview_property_merge_inner(&read_pool.0, space_id.as_str(), from_key, into_key)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: merge one of a space's property keys into another.
/// Delegates to [`merge_property_key_inner`]; the response carries the op refs.
#[tauri::command]
pub async fn merge_property_key(
    ctx: State<'_, WriteCtx>,
    space_id: SpaceId,
    from_key: String,
    into_key: String,
    acknowledged: PropertyMergeCounts,
) -> Result<WithOps<PropertyDefinition>, AppError> {
    space_id.validate_shape()?;
    capture_op_refs(merge_property_key_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        space_id.as_str(),
        from_key,
        into_key,
        acknowledged,
    ))
    .await
    .map_err(sanitize_internal_error)
}
