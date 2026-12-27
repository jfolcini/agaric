//! The keys whose values are pages with a tag
//! ([`agaric_store::op::TAG_REFERENCED_BY_KEY`]): `author` takes the pages
//! tagged `person`. The key's picker offers those pages first, and any other
//! page can still be its value. [`list_referencing_keys_inner`] reads the
//! values from the other side: the keys under which a page is a value.

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::db::ReadPool;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

use super::sanitize_internal_error;

/// A tag whose pages a page-reference key takes: `page_ids` are the live pages
/// with it or a tag nested under it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ReferenceClass {
    pub tag_id: String,
    pub name: String,
    pub page_ids: Vec<String>,
}

/// The tags of `space_id` whose pages `key` takes, by name; none for a key no
/// live tag lists.
///
/// # Errors
///
/// Returns [`AppError`] if the query fails.
#[instrument(skip(pool), err(level = "info"))]
pub async fn list_reference_classes_inner(
    pool: &SqlitePool,
    space_id: &str,
    key: &str,
) -> Result<Vec<ReferenceClass>, AppError> {
    let rows = sqlx::query!(
        r#"WITH class AS (
               SELECT t.id, t.content FROM block_properties bp
               JOIN blocks t ON t.id = bp.block_id
               WHERE bp.key = 'tag_referenced_by' AND t.space_id = ?1
                 AND t.block_type = 'tag' AND t.deleted_at IS NULL
                 AND EXISTS (SELECT 1 FROM json_each(bp.value_list) j WHERE j.value = ?2)
           ),
           tagset(class_id, tag_id) AS (
               SELECT c.id, n.id FROM class c JOIN blocks n
                 ON n.id = c.id
                 OR (n.block_type = 'tag' AND n.deleted_at IS NULL AND n.space_id = ?1
                     AND substr(n.content, 1, length(c.content) + 1)
                         = (c.content || '/') COLLATE NOCASE)
           ),
           tagged(class_id, block_id) AS (
               -- CROSS: from the tags, or SQLite scans every tagging of the vault.
               SELECT s.class_id, bt.block_id FROM tagset s
               CROSS JOIN block_tags bt ON bt.tag_id = s.tag_id
               UNION
               SELECT s.class_id, r.source_id FROM tagset s
               CROSS JOIN block_tag_refs r ON r.tag_id = s.tag_id
           )
           SELECT c.id AS "tag_id!: String", c.content AS "name!: String",
                  (SELECT json_group_array(b.id ORDER BY b.id) FROM tagged x
                   JOIN blocks b ON b.id = x.block_id
                   WHERE x.class_id = c.id AND b.block_type = 'page'
                     AND b.deleted_at IS NULL AND b.space_id = ?1
                     AND NOT EXISTS (SELECT 1 FROM block_properties p
                                     WHERE p.block_id = b.id
                                       AND (p.key = 'saved_view'
                                            OR (p.key = 'template' AND p.value_text = 'true')))
                  ) AS "page_ids!: String"
           FROM class c ORDER BY c.content COLLATE NOCASE, c.id"#,
        space_id,
        key,
    )
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(ReferenceClass {
                tag_id: row.tag_id,
                name: row.name,
                page_ids: serde_json::from_str(&row.page_ids)?,
            })
        })
        .collect()
}

/// Tauri command: the tags whose pages a page-reference key takes. Delegates
/// to [`list_reference_classes_inner`].
#[tauri::command]
pub async fn list_reference_classes(
    pool: State<'_, ReadPool>,
    space_id: BlockId,
    key: String,
) -> Result<Vec<ReferenceClass>, AppError> {
    list_reference_classes_inner(&pool.0, space_id.as_str(), &key)
        .await
        .map_err(sanitize_internal_error)
}

/// A key under which blocks hold a page, with the names of the tags that list
/// the key: `author`, listed by `book`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ReferencingKey {
    pub key: String,
    pub tags: Vec<String>,
}

/// The keys under which a page or block of `page_id`'s space holds it, alone or
/// in a list, by name. A value in the Trash, on a saved view, on a template page
/// or on a journal template's task is none: the query engine
/// (`build_query_ctx`) leaves those rows out too.
///
/// # Errors
///
/// Returns [`AppError`] if the query fails.
#[instrument(skip(pool), err(level = "info"))]
pub async fn list_referencing_keys_inner(
    pool: &SqlitePool,
    page_id: BlockId,
) -> Result<Vec<ReferencingKey>, AppError> {
    let page_id = page_id.as_str();
    // `instr` reads a list whole: its items are ids of one length.
    let rows = sqlx::query!(
        r#"WITH target AS (SELECT space_id FROM blocks WHERE id = ?1),
           held(key, block_id) AS (
               SELECT key, block_id FROM block_properties WHERE value_ref = ?1
               UNION ALL
               SELECT p.key, p.block_id FROM property_definitions d
               JOIN block_properties p ON p.key = d.key
               WHERE d.space_id = (SELECT space_id FROM target)
                 AND d.value_type = 'ref' AND d.multiple = 1
                 AND instr(p.value_list, ?1) > 0
           ),
           keys AS MATERIALIZED (
               SELECT DISTINCT h.key FROM held h JOIN blocks b ON b.id = h.block_id
               WHERE b.deleted_at IS NULL AND b.block_type IN ('page', 'content')
                 AND b.space_id = (SELECT space_id FROM target)
                 AND NOT EXISTS (SELECT 1 FROM block_properties x
                                 WHERE x.block_id = b.page_id AND x.value_text = 'true'
                                   AND (x.key = 'template'
                                        OR x.key = 'journal-template' AND b.todo_state IS NOT NULL))
                 AND b.id NOT IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')
           )
           SELECT k.key AS "key!: String",
                  (SELECT json_group_array(t.content ORDER BY t.content COLLATE NOCASE, t.id)
                   FROM block_properties tp JOIN blocks t ON t.id = tp.block_id
                   WHERE tp.key = 'tag_properties' AND t.block_type = 'tag'
                     AND t.deleted_at IS NULL AND t.space_id = (SELECT space_id FROM target)
                     AND EXISTS (SELECT 1 FROM json_each(tp.value_list) j WHERE j.value = k.key)
                  ) AS "tags!: String"
           FROM keys k ORDER BY k.key"#,
        page_id,
    )
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(ReferencingKey {
                key: row.key,
                tags: serde_json::from_str(&row.tags)?,
            })
        })
        .collect()
}

/// Tauri command: the keys under which blocks hold a page. Delegates to
/// [`list_referencing_keys_inner`].
#[tauri::command]
pub async fn list_referencing_keys(
    pool: State<'_, ReadPool>,
    page_id: BlockId,
) -> Result<Vec<ReferencingKey>, AppError> {
    list_referencing_keys_inner(&pool.0, page_id)
        .await
        .map_err(sanitize_internal_error)
}
