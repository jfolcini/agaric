use std::collections::HashMap;

use sqlx::SqlitePool;

use super::{BlockRow, Cursor, PageRequest, PageResponse, build_page_response};
use agaric_core::error::AppError;
use agaric_core::text_utils::fold_for_search;

/// List soft-deleted blocks (trash view), paginated.
///
/// Returns only the **roots** of each deletion batch — a block is a root if
/// either its `parent_id` is NULL or its parent does not share the same
/// `deleted_at` timestamp (i.e., the parent is alive, or was deleted in a
/// different batch and is itself a root). This mirrors the predicate used by
/// `purge_all_deleted_inner` / `restore_all_deleted_inner` and matches the
/// op-log model where `DeleteBlock` / `RestoreBlock` / `PurgeBlock` only
/// record the root id (descendants cascade transparently).
///
/// Ordered by `(deleted_at DESC, id ASC)` — most recently deleted first.
///
/// A block with no text, children, files, properties, tags, task state,
/// priority or dates is left out unless `include_empty`: restoring it gives
/// nothing back, and only Empty Trash, which removes what is not listed too,
/// asks for it. `count_trash_inner` repeats the condition.
///
/// When `space_id` is `Some`, only trash roots in that space (`b.space_id`)
/// are returned; a soft-deleted block keeps its `space_id`.
pub async fn list_trash(
    pool: &SqlitePool,
    page: &PageRequest,
    space_id: Option<&str>,
    include_empty: bool,
) -> Result<PageResponse<BlockRow>, AppError> {
    let fetch_limit = page.limit + 1;

    // `blocks.deleted_at` is INTEGER epoch-ms but the opaque
    // `Cursor.deleted_at` slot carries a String; parse it back to i64.
    let (cursor_flag, cursor_del, cursor_id): (Option<i64>, i64, &str) = match page.after.as_ref() {
        Some(c) => {
            let del_str = c.deleted_at.as_deref().ok_or_else(|| {
                AppError::validation("cursor missing deleted_at for trash query".into())
            })?;
            let del = del_str.parse::<i64>().map_err(|e| {
                AppError::validation(format!("cursor deleted_at not an integer: {e}"))
            })?;
            (Some(1), del, &c.id)
        }
        None => (None, 0, ""),
    };

    // The space filter (?5) is inlined in every list query: `sqlx::query_as!`
    // needs a string literal, so it cannot be composed with `concat!()`.
    let rows = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content,
                parent_id as "parent_id: agaric_core::ulid::BlockId", position,
                deleted_at,
                 todo_state, priority, due_date, scheduled_date,
                page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks b
         WHERE b.deleted_at IS NOT NULL
           AND (
                b.parent_id IS NULL
                OR NOT EXISTS (
                    SELECT 1 FROM blocks p
                    WHERE p.id = b.parent_id AND p.deleted_at = b.deleted_at
                )
           )
           AND (?1 IS NULL OR (
                b.deleted_at < ?2 OR (b.deleted_at = ?2 AND b.id > ?3)))
           AND (?5 IS NULL OR b.space_id = ?5)
           AND (?6
                OR TRIM(COALESCE(b.content, ''), char(9, 10, 13, 32)) <> ''
                OR COALESCE(b.todo_state, b.priority, b.due_date, b.scheduled_date) IS NOT NULL
                OR EXISTS (SELECT 1 FROM blocks c WHERE c.parent_id = b.id)
                OR EXISTS (SELECT 1 FROM attachments a WHERE a.block_id = b.id)
                OR EXISTS (SELECT 1 FROM block_properties bp WHERE bp.block_id = b.id)
                OR EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id))
         ORDER BY b.deleted_at DESC, b.id ASC
         LIMIT ?4"#,
        cursor_flag,   // ?1
        cursor_del,    // ?2
        cursor_id,     // ?3
        fetch_limit,   // ?4
        space_id,      // ?5
        include_empty, // ?6
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, |last| {
        Cursor::for_id_and_deleted_at(
            last.id.clone().into_string(),
            last.deleted_at.map(|v| v.to_string()),
        )
    })
}

/// A row of the Trash that [`search_trash`] found.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct TrashMatch {
    #[serde(flatten)]
    pub block: BlockRow,
    /// The line that matched, where it is not the row's own text but that of a
    /// block deleted along with it.
    pub inside: Option<String>,
}

/// The rows of the Trash in `deleted`, a space's deleted blocks, that hold
/// every word of `query`: the line it was found in, `None` for one of the row's own.
fn rows_with_text<'a>(deleted: &'a [BlockRow], query: &str) -> HashMap<&'a str, Option<String>> {
    let query = fold_for_search(query);
    let words: Vec<&str> = query.split_whitespace().collect();
    let line_with_query = |block: &BlockRow| -> Option<String> {
        let lines: Vec<(&str, String)> = block
            .content
            .as_deref()?
            .lines()
            .map(|line| (line, fold_for_search(line)))
            .collect();
        let on_a_line = |word: &&str| lines.iter().any(|(_, folded)| folded.contains(word));
        if !words.iter().all(on_a_line) {
            return None;
        }
        // The words can stand on different lines; the first to hold one is shown then.
        let line = lines
            .iter()
            .find(|(_, folded)| words.iter().all(|word| folded.contains(word)))
            .or_else(|| {
                lines
                    .iter()
                    .find(|(_, folded)| words.iter().any(|word| folded.contains(word)))
            });
        line.map(|(line, _)| (*line).to_owned())
    };
    let by_id: HashMap<&str, &BlockRow> = deleted.iter().map(|b| (b.id.as_str(), b)).collect();
    // The parent, if it went to the Trash in the same delete; none for a row of the Trash.
    let deleted_with = |block: &BlockRow| -> Option<&BlockRow> {
        let parent = by_id.get(block.parent_id.as_ref()?.as_str()).copied()?;
        (parent.deleted_at == block.deleted_at).then_some(parent)
    };

    let mut matches: HashMap<&str, Option<String>> = HashMap::new();
    for block in deleted {
        let Some(line) = line_with_query(block) else {
            continue;
        };
        let Some(mut row) = deleted_with(block) else {
            matches.insert(block.id.as_str(), None);
            continue;
        };
        for _ in 0..100 {
            let Some(parent) = deleted_with(row) else {
                break;
            };
            row = parent;
        }
        matches.entry(row.id.as_str()).or_insert(Some(line));
    }
    matches
}

/// The rows of [`list_trash`] whose text holds `query`, or that of a block
/// deleted along with them, in the same order, paginated the same way.
/// `total_count` is how many there are.
///
/// The match folds case and accents, which `LIKE` does not, so it runs here
/// over the space's deleted blocks and not in SQL.
pub async fn search_trash(
    pool: &SqlitePool,
    page: &PageRequest,
    space_id: &str,
    query: &str,
) -> Result<PageResponse<TrashMatch>, AppError> {
    let deleted = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content,
                parent_id as "parent_id: agaric_core::ulid::BlockId", position,
                deleted_at,
                todo_state, priority, due_date, scheduled_date,
                page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks
         WHERE deleted_at IS NOT NULL AND space_id = ?1
         ORDER BY deleted_at DESC, id ASC"#,
        space_id,
    )
    .fetch_all(pool)
    .await?;

    let matches = rows_with_text(&deleted, query);
    let total = i64::try_from(matches.len()).unwrap_or(i64::MAX);
    let after = match page.after.as_ref() {
        None => None,
        Some(c) => {
            let deleted_at = c.deleted_at.as_deref().and_then(|v| v.parse::<i64>().ok());
            let deleted_at = deleted_at.ok_or_else(|| {
                AppError::validation("cursor deleted_at missing or not an integer".into())
            })?;
            Some((std::cmp::Reverse(Some(deleted_at)), c.id.as_str()))
        }
    };
    let rows: Vec<TrashMatch> = deleted
        .iter()
        .filter(|b| {
            let key = (std::cmp::Reverse(b.deleted_at), b.id.as_str());
            after.is_none_or(|after| key > after)
        })
        .filter_map(|b| {
            let inside = matches.get(b.id.as_str())?.clone();
            Some(TrashMatch {
                block: b.clone(),
                inside,
            })
        })
        .take(usize::try_from(page.limit + 1).unwrap_or(usize::MAX))
        .collect();
    let mut response = build_page_response(rows, page.limit, |last| {
        Cursor::for_id_and_deleted_at(
            last.block.id.clone().into_string(),
            last.block.deleted_at.map(|v| v.to_string()),
        )
    })?;
    response.total_count = Some(total);
    Ok(response)
}

/// For each root in `root_ids`, return the count of descendants that share
/// the root's `deleted_at` timestamp (i.e., were cascade-deleted together).
///
/// Descendants are walked via a recursive CTE rooted at each requested id,
/// following `parent_id` links and requiring the same `deleted_at` on every
/// hop — so two unrelated roots that happen to share a `deleted_at`
/// timestamp do not pollute each other's counts.
///
/// Roots with zero descendants are omitted from the map — callers should
/// default to `0` when a root id is not present. Non-existent ids and ids
/// that aren't actually soft-deleted yield no entry. Recursion
/// is bounded at depth 100 per AGENTS.md invariant #9.
///
/// Uses a single `json_each()`-driven query — no N+1 (AGENTS.md Backend
/// Pattern #3).
///
/// # Errors
///
/// - [`AppError::Validation`] — `root_ids.len()` >
///   [`super::MAX_BATCH_BLOCK_IDS`].
/// - [`AppError::Json`] — failed to serialize `root_ids`.
/// - [`AppError::Database`] — propagated from sqlx.
pub async fn trash_descendant_counts(
    pool: &SqlitePool,
    root_ids: &[String],
) -> Result<HashMap<String, u64>, AppError> {
    if root_ids.is_empty() {
        return Ok(HashMap::new());
    }
    super::ensure_batch_within_cap("root_ids", root_ids.len())?;

    let ids_json = serde_json::to_string(root_ids)?;

    // Per-root recursive CTE: each requested root seeds the walk with
    // (root_id, root_id, deleted_at, depth=0) and the recursive member
    // follows `parent_id` edges that share the root's `deleted_at`. This
    // enforces actual ancestry, so two unrelated roots that happen to share
    // a `deleted_at` (e.g. millisecond collisions in `cascade_soft_delete`,
    // or test fixtures with `FIXED_DELETED_AT`) do not contaminate each
    // other's counts.  on the recursive member and the
    // seed matches `list_trash`. Depth is bounded at 100 per AGENTS.md
    // invariant #9. `COUNT(*) - 1` subtracts the root row itself so the
    // result is the descendant count (excluding the root).
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    let rows = sqlx::query!(
        r#"WITH RECURSIVE descendants AS (
               SELECT rb.id AS root_id, rb.id AS desc_id,
                      rb.deleted_at AS batch_deleted_at, 0 AS depth
               FROM blocks rb
               WHERE rb.id IN (SELECT value FROM json_each(?1))
                 AND rb.deleted_at IS NOT NULL
               UNION ALL
               SELECT d.root_id, c.id, d.batch_deleted_at, d.depth + 1
               FROM descendants d
               JOIN blocks c
                 ON c.parent_id = d.desc_id
                AND c.deleted_at = d.batch_deleted_at
               WHERE d.depth < 100
           )
           SELECT root_id AS "root_id!: String",
                  (COUNT(*) - 1) AS "descendant_count!: i64"
           FROM descendants
           GROUP BY root_id"#,
        ids_json,
    )
    .fetch_all(pool)
    .await?;

    let mut out: HashMap<String, u64> = HashMap::new();
    for row in rows {
        // Clamp at zero: COUNT(*) is always >= 1 because the root itself
        // seeds the CTE. Subtracting 1 yields the descendant count. Never
        // negative in practice, but we guard to keep the u64 conversion
        // total.
        let count = u64::try_from(row.descendant_count.max(0)).unwrap_or(0);
        if count > 0 {
            out.insert(row.root_id, count);
        }
    }
    Ok(out)
}
