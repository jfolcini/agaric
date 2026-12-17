use sqlx::SqlitePool;

use super::{
    ActiveBlockRow, Cursor, NULL_POSITION_SENTINEL, PageRequest, PageResponse, build_page_response,
    position_keyset_binds,
};
use agaric_core::error::AppError;

// ---------------------------------------------------------------------------
// Paginated queries
// ---------------------------------------------------------------------------
//
// Each query uses the `(?N IS NULL OR <keyset-condition>)` pattern so that a
// single SQL statement handles both the first-page (no cursor) and subsequent
// (with cursor) cases.  When `cursor_flag` is NULL the keyset condition
// short-circuits; when it is 1 the condition is evaluated normally.
// This avoids duplicated if/else branches.

/// List children of `parent_id` (or top-level blocks when `None`), paginated.
///
/// Ordered by `(position ASC, id ASC)`.  A `NULL` position sorts at
/// `NULL_POSITION_SENTINEL`, after all positioned blocks.
///
/// When `space_id` is `Some`, the result set is restricted to blocks in that
/// space (`b.space_id`); `None` is unfiltered.
///
/// Uses index `idx_blocks_parent_covering(parent_id, deleted_at, position, id)`.
pub async fn list_children(
    pool: &SqlitePool,
    parent_id: Option<&str>,
    page: &PageRequest,
    space_id: Option<&str>,
) -> Result<PageResponse<ActiveBlockRow>, AppError> {
    let fetch_limit = page.limit + 1;

    // Shared `(position, id)` cursor-bind destructure, also used by
    // `get_page_inner` and the markdown export.
    let (cursor_flag, cursor_pos, cursor_id) = position_keyset_binds(page.after.as_ref());

    // ?7 is `NULL_POSITION_SENTINEL`: the keyset comparison and `ORDER BY`
    // wrap `position` in `COALESCE(position, ?7)` so a NULL position sorts at
    // the sentinel instead of mis-ordering or vanishing across a page
    // boundary, as in `get_page_inner`.
    // The space filter (?6) is inlined: `sqlx::query_as!` needs a string
    // literal, so it cannot be composed with `concat!()`.
    let rows = sqlx::query_as!(
        ActiveBlockRow,
        r#"SELECT id as "id: agaric_core::ulid::ActiveBlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position,
                deleted_at,
                 todo_state, priority, due_date, scheduled_date,
                page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks b
         WHERE parent_id IS ?1 AND deleted_at IS NULL
           AND (?2 IS NULL OR (
                COALESCE(position, ?7) > ?3
                OR (COALESCE(position, ?7) = ?3 AND id > ?4)))
           AND (?6 IS NULL OR b.space_id = ?6)
         ORDER BY COALESCE(position, ?7) ASC, id ASC
         LIMIT ?5"#,
        parent_id,              // ?1
        cursor_flag,            // ?2
        cursor_pos,             // ?3
        cursor_id,              // ?4
        fetch_limit,            // ?5
        space_id,               // ?6
        NULL_POSITION_SENTINEL, // ?7
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, |last| {
        Cursor::for_id_and_position(
            last.id.as_str().to_string(),
            last.position.unwrap_or(NULL_POSITION_SENTINEL),
        )
    })
}

/// List blocks by `block_type`, paginated.
///
/// Ordered by `id ASC` (ULID ≈ chronological).
///
/// When `space_id` is `Some`, only blocks in that space (`b.space_id`) are
/// returned; `None` is unfiltered.
///
/// Uses index `idx_blocks_type(block_type, deleted_at)`.
///
/// Saved views (#6544, pages carrying `saved_view`) are left out, as from
/// every page list; `query_by_property` on the key still lists them, and
/// `count_blocks_by_type` leaves them out too so the count matches.
pub async fn list_by_type(
    pool: &SqlitePool,
    block_type: &str,
    page: &PageRequest,
    space_id: Option<&str>,
) -> Result<PageResponse<ActiveBlockRow>, AppError> {
    let fetch_limit = page.limit + 1;

    let (cursor_flag, cursor_id): (Option<i64>, &str) = match page.after.as_ref() {
        Some(c) => (Some(1), &c.id),
        None => (None, ""),
    };

    // The space filter (?5) is inlined, as in `list_children`.
    let rows = sqlx::query_as!(
        ActiveBlockRow,
        r#"SELECT id as "id: agaric_core::ulid::ActiveBlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position,
                deleted_at,
                 todo_state, priority, due_date, scheduled_date,
                page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks b
         WHERE block_type = ?1 AND deleted_at IS NULL
           AND (?2 IS NULL OR id > ?3)
           AND (?5 IS NULL OR b.space_id = ?5)
           AND b.id NOT IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')
         ORDER BY id ASC
         LIMIT ?4"#,
        block_type,  // ?1
        cursor_flag, // ?2
        cursor_id,   // ?3
        fetch_limit, // ?4
        space_id,    // ?5
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, |last| {
        Cursor::for_id(last.id.as_str().to_string())
    })
}
