//! Cursor-paginated query for undated tasks.

use super::{BlockRow, Cursor, PageRequest, PageResponse, build_page_response};
use agaric_core::error::AppError;
use sqlx::SqlitePool;

/// List blocks that have a `todo_state` but no `due_date` and no `scheduled_date`.
///
/// When `space_id` is `Some`, only blocks in that space (`b.space_id`) are
/// returned; `None` is unfiltered.
pub async fn list_undated_tasks(
    pool: &SqlitePool,
    page: &PageRequest,
    space_id: Option<&str>,
) -> Result<PageResponse<BlockRow>, AppError> {
    let fetch_limit = page.limit + 1;
    let (cursor_flag, cursor_id): (Option<i64>, &str) = match page.after.as_ref() {
        Some(c) => (Some(1), &c.id),
        None => (None, ""),
    };

    // The space filter (?4) is inlined: `sqlx::query_as!` needs a string
    // literal, so it cannot be composed with `concat!()`.
    let rows = sqlx::query_as!(
        BlockRow,
        r#"SELECT b.id as "id!: agaric_core::ulid::BlockId", b.block_type, b.content,
                b.parent_id as "parent_id: agaric_core::ulid::BlockId", b.position,
                b.deleted_at,
                b.todo_state, b.priority, b.due_date, b.scheduled_date,
                b.page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks b
         WHERE b.todo_state IS NOT NULL
           AND b.due_date IS NULL
           AND b.scheduled_date IS NULL
           AND b.deleted_at IS NULL
           AND (?1 IS NULL OR b.id > ?2)
           AND (?4 IS NULL OR b.space_id = ?4)
         ORDER BY b.id ASC
         LIMIT ?3"#,
        cursor_flag, // ?1
        cursor_id,   // ?2
        fetch_limit, // ?3
        space_id,    // ?4
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, |last| {
        Cursor::for_id(last.id.clone().into_string())
    })
}
