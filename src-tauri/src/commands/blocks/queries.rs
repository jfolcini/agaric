use std::collections::HashMap;

use tracing::instrument;

use super::super::*;
use agaric_store::pagination::{ActiveBlockRow, NULL_POSITION_SENTINEL};
use agaric_store::space::SpaceScope;

/// Every filter-shape rejection [`list_blocks_inner`] makes before it takes a
/// connection. Split out of the dispatcher, which had grown past
/// `clippy::too_many_lines`; being pure, it also tests without a pool.
///
/// `filters_present` is the exclusive chain in dispatch order — `parent_id`,
/// `block_type`, `tag_id`, `agenda_date`, an agenda RANGE. `parent_id` is the
/// default branch, so it only counts as a filter when set alongside another.
///
/// # Errors
///
/// - [`AppError::Validation`] — more than one exclusive filter, half an agenda
///   range, `exclude_todo_states` off the `agenda_date` branch, or a `limit`
///   outside `[1, 100]`.
fn validate_list_blocks_filters(
    filters_present: [bool; 5],
    agenda_range_halves: (bool, bool),
    excludes_todo_states_off_agenda_date: bool,
    limit: Option<i64>,
) -> Result<(), AppError> {
    if filters_present.iter().filter(|&&b| b).count() > 1 {
        return Err(AppError::validation(
            "conflicting filters: only one of parent_id, block_type, tag_id, agenda_date, agenda_date_start+end may be set".to_string(),
        ));
    }

    // Half a range is a caller bug, not "no range": the dispatch treats the
    // range as present only when both ends are.
    if agenda_range_halves.0 != agenda_range_halves.1 {
        return Err(AppError::validation(
            "agenda_date_start and agenda_date_end must both be provided together".to_string(),
        ));
    }

    // Only `pagination::list_agenda` carries the todo-state push-down.
    // Dropping the filter on the other branches would answer a filtered
    // question with an unfiltered set, so reject instead.
    if excludes_todo_states_off_agenda_date {
        return Err(AppError::validation(
            "exclude_todo_states applies to the `date` agenda filter only".to_string(),
        ));
    }

    // Reject limits outside `[1, 100]` rather than clamping: a silent clamp
    // truncates the result with no signal to the caller.
    if let Some(l) = limit
        && !(1..=100).contains(&l)
    {
        return Err(AppError::validation(format!(
            "list_blocks limit must be in [1, 100]; got {l}. \
                 For larger result sets, use cursor pagination."
        )));
    }
    Ok(())
}

/// List active blocks with pagination, applying at most one exclusive filter.
///
/// Dispatches to the appropriate pagination query based on which filter
/// parameter is set: `agenda_date`, `tag_id`, `block_type`, or `parent_id`
/// (children, the default). Page size is clamped to `[1, 100]`. Trash
/// (soft-deleted) blocks are served by [`list_trash_inner`] / the
/// [`list_trash`] Tauri command — never through this entry point.
///
/// `space_id` is required (not optional). The filter is
/// threaded through every dispatch path (agenda, tag, by-type, children)
/// so the result set always reflects the active space.
///
/// `exclude_todo_states` belongs to the `agenda_date` branch alone.
/// The other four helpers carry no todo-state predicate, so passing it with
/// any other filter is rejected rather than silently ignored: a filter the
/// caller believes is applied but is not answers with the wrong SET.
///
/// # Errors
///
/// - [`AppError::Validation`] — multiple conflicting filters, an invalid date
///   format, or `exclude_todo_states` outside the `agenda_date` branch
#[allow(clippy::too_many_arguments)]
// #2110 M1a — PII-safe query span (info level, so it passes the default
// `agaric=info` OTel filter). Records ONLY opaque ids / enum tags / counts /
// booleans: the space ULID, the optional block_type enum tag, the limit
// (a count), and `has_tag_filter` / `has_parent` booleans. `tag_id`,
// `cursor`, and the agenda date strings are skipped to keep the span minimal —
// NO query text / tag name / content is ever recorded.
#[instrument(
    level = "info",
    name = "list_blocks",
    skip_all,
    fields(
        space_id = %space_id,
        block_type = ?block_type,
        limit = ?limit,
        has_parent = parent_id.is_some(),
        has_tag_filter = tag_id.is_some(),
    ),
    err(level = "info")
)]
pub async fn list_blocks_inner(
    pool: &SqlitePool,
    parent_id: Option<BlockId>,
    block_type: Option<String>,
    tag_id: Option<String>,
    agenda_date: Option<String>,
    agenda_date_start: Option<String>,
    agenda_date_end: Option<String>,
    agenda_source: Option<String>,
    exclude_todo_states: Option<Vec<String>>,
    cursor: Option<String>,
    limit: Option<i64>,
    space_id: String,
) -> Result<PageResponse<ActiveBlockRow>, AppError> {
    // BlockId normalises to uppercase on construction; re-derive owned
    // String form so `as_deref()` / sqlx binds below stay unchanged.
    let parent_id = parent_id.map(BlockId::into_string);
    // Treat agenda_date_start/end as an agenda filter for conflict detection
    let has_agenda_range = agenda_date_start.is_some() && agenda_date_end.is_some();

    let exclude_todo_states = exclude_todo_states.unwrap_or_default();
    // The exclusive-filter chain, in dispatch order. Bound rather than passed
    // inline because `conformance-coverage.test.ts` parses this array literal
    // to cross-check the mock's branch manifest against it.
    let exclusive_filters = [
        parent_id.is_some(),
        block_type.is_some(),
        tag_id.is_some(),
        agenda_date.is_some(),
        has_agenda_range,
    ];
    validate_list_blocks_filters(
        exclusive_filters,
        (agenda_date_start.is_some(), agenda_date_end.is_some()),
        !exclude_todo_states.is_empty() && agenda_date.is_none(),
        limit,
    )?;
    let page = pagination::PageRequest::new(cursor, limit)?;

    // `space_id` is required, so every dispatch path
    // forwards `Some(&space_id)` to its pagination helper.
    let space_id_opt: Option<&str> = Some(space_id.as_str());
    if has_agenda_range {
        // `has_agenda_range` is computed from both being `Some`, so this is an
        // invariant; surface an AppError rather than panicking if the guard and
        // these reads ever drift apart.
        let (Some(start), Some(end)) = (agenda_date_start.as_ref(), agenda_date_end.as_ref())
        else {
            return Err(AppError::InvalidOperation(
                "agenda range guard set but agenda_date_start/end missing".to_string(),
            ));
        };
        validate_date_format(start)?;
        validate_date_format(end)?;
        if start > end {
            return Err(AppError::validation(
                "agenda_date_start must be <= agenda_date_end".to_string(),
            ));
        }
        pagination::list_agenda_range(
            pool,
            start,
            end,
            agenda_source.as_deref(),
            &page,
            space_id_opt,
        )
        .await
    } else if let Some(ref d) = agenda_date {
        validate_date_format(d)?;
        pagination::list_agenda(
            pool,
            d,
            agenda_source.as_deref(),
            &page,
            space_id_opt,
            &exclude_todo_states,
        )
        .await
    } else if let Some(ref t) = tag_id {
        pagination::list_by_tag(pool, t, &page, space_id_opt).await
    } else if let Some(ref bt) = block_type {
        // PageBrowser pagination UX (2026-05-14) — when the caller is
        // filtering by `block_type` (the PageBrowser path with
        // `block_type = 'page'`), compute `total_count` alongside the
        // limited fetch so the FE can drive an "X of Y" progress
        // chip. The COUNT query reuses the same predicate set as
        // `pagination::list_by_type` (block_type = ? AND deleted_at IS
        // NULL + space filter) and is covered by
        // `idx_blocks_type(block_type, deleted_at)`.
        let mut resp = pagination::list_by_type(pool, bt, &page, space_id_opt).await?;
        let total = count_blocks_by_type(pool, bt, space_id_opt).await?;
        resp.total_count = Some(total);
        Ok(resp)
    } else {
        pagination::list_children(pool, parent_id.as_deref(), &page, space_id_opt).await
    }
}

/// Count active blocks matching `block_type`, scoped to a single space.
///
/// Mirrors the predicate set used by [`pagination::list_by_type`]
/// (`block_type = ?` + `deleted_at IS NULL` + the canonical
/// space filter, less saved views). Used by `list_blocks_inner` to drive the
/// PageBrowser "X of Y" progress indicator without paginating
/// through the entire result set.
///
/// Indexes (M7a): the `block_type`/`deleted_at` scan uses
/// `idx_blocks_type(block_type, deleted_at)` — the same index the
/// LIMIT/OFFSET row fetch uses. The optional `space_id` subquery is a
/// *separate* fully-indexed lookup against `block_properties(key,
/// value_ref)`; it is not covered by `idx_blocks_type`. Both are
/// indexed, but no single index covers the whole statement.
///
/// # Errors
///
/// - [`AppError::Database`] — propagated from sqlx.
async fn count_blocks_by_type(
    pool: &SqlitePool,
    block_type: &str,
    space_id: Option<&str>,
) -> Result<i64, AppError> {
    let count: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM blocks b
           WHERE block_type = ?1 AND deleted_at IS NULL
             AND (?2 IS NULL OR b.space_id = ?2)
             AND b.id NOT IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')"#,
        block_type,
        space_id,
    )
    .fetch_one(pool)
    .await?;
    Ok(count)
}

/// Fetch a single block by ID, **including soft-deleted blocks**.
///
/// This function is intentionally permissive: callers that need to
/// inspect a row regardless of `deleted_at` (trash UI, restore /
/// purge / undo flows, snapshot recovery, drift tests) rely on this
/// shape. Public read surfaces — anything that would expose the
/// result to the user, an MCP agent, or an export — must NOT use
/// this function: use [`get_active_block_inner`] instead, which
/// adds `AND deleted_at IS NULL` and surfaces soft-deleted rows as
/// [`AppError::NotFound`]. audited and established this split.
///
/// # Errors
///
/// - [`AppError::NotFound`] — no block with the given ID exists
#[instrument(skip(pool), err(level = "info"))]
pub async fn get_block_inner(pool: &SqlitePool, block_id: BlockId) -> Result<BlockRow, AppError> {
    let row: Option<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority, due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId" FROM blocks WHERE id = ?"#,
        block_id
    )
    .fetch_optional(pool)
    .await?;

    row.ok_or_else(|| AppError::NotFound(format!("block '{block_id}'")))
}

/// Fetch a single **active** (non-soft-deleted) block by ID.
///
/// The active-only counterpart to [`get_block_inner`]. The
/// SQL is the same single-row lookup with one additional predicate
/// (`deleted_at IS NULL`), so a soft-deleted row surfaces as
/// [`AppError::NotFound`] rather than leaking through to the
/// caller. Use this from every public read surface (Tauri IPC, MCP
/// tools, export, page-fetch composition) — anything that would
/// otherwise expose a tombstoned row to the user. The SQL is
/// duplicated rather than factored into a shared helper because
/// the only difference is the `deleted_at` predicate and inlining
/// keeps the `query_as!` compile-time check trivially auditable
/// at each site.
///
/// # Errors
///
/// - [`AppError::NotFound`] — no active block with the given ID exists
///   (either the row does not exist at all, or it is soft-deleted)
#[instrument(skip(pool), err(level = "info"))]
pub async fn get_active_block_inner(
    pool: &SqlitePool,
    block_id: BlockId,
) -> Result<BlockRow, AppError> {
    let row: Option<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority, due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId" FROM blocks WHERE id = ? AND deleted_at IS NULL"#,
        block_id
    )
    .fetch_optional(pool)
    .await?;

    row.ok_or_else(|| AppError::NotFound(format!("block '{block_id}'")))
}

/// Batch-resolve block metadata for a list of IDs in a single query.
///
/// Returns one [`ResolvedBlock`] per matched ID. IDs that don't exist in the
/// database **or whose owning page lives in a different space** are silently
/// omitted (no error). Soft-deleted blocks are included with `deleted = true`.
///
/// Uses `json_each()` so the full ID list is passed as a single JSON-encoded
/// bind parameter — no dynamic SQL construction.
///
/// `space_id` is required (not optional). Targets whose
/// `b.page_id` does not carry `space = ?space_id` are
/// dropped from the result. This is the policy enforcement point for
/// "no live links between spaces, ever": foreign-space chips fall into
/// the "unknown id" branch in the frontend and render as broken-link
/// Chips via the existing UX.
///
/// Empty `ids` returns an empty `Vec` (not an error), matching the
/// bulk-read convention across the `*_by_ids` family (bulk reads return
/// empty; only bulk writes reject empty).
///
/// # Errors
///
/// - [`AppError::Validation`] — `ids.len()` >
///   [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`]
///
/// `scope` restricts the result set to the named space (the broken-chip
/// rendering for foreign-space `[[ULID]]` targets).
#[instrument(skip(pool, ids), err(level = "info"))]
pub async fn batch_resolve_inner(
    pool: &SqlitePool,
    ids: Vec<BlockId>,
    scope: &SpaceScope,
) -> Result<Vec<ResolvedBlock>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    crate::commands::ensure_batch_within_cap("ids", ids.len())?;

    // Re-derive owned String form for the JSON membership probe below.
    let ids: Vec<String> = ids.into_iter().map(BlockId::into_string).collect();
    let ids_json = serde_json::to_string(&ids)?;
    let space_filter = scope.space_id().as_str();

    // Scope to the current space with the canonical `b.space_id = ?` filter
    // (as in `pagination/{hierarchy,trash}.rs`), so a foreign-space target
    // drops out.
    //
    // Soft-deleted rows are excluded via the `deleted_at IS NOT NULL`
    // surfacing in the result row; the resolver itself does not need
    // an extra filter because page-id resolution already filters by
    // active rows and the chip caller treats `deleted: true` as a
    // sentinel.
    let rows = sqlx::query_as!(
        ResolvedBlockRow,
        r#"SELECT
             b.id,
             b.content AS title,
             b.block_type,
             (CASE WHEN b.deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS "deleted: bool",
             b.page_id
           FROM blocks b
           WHERE b.id IN (SELECT value FROM json_each(?1))
             AND (?2 IS NULL OR b.space_id = ?2)"#,
        ids_json,
        space_filter,
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| ResolvedBlock {
            id: r.id.into_string(),
            title: r.title,
            block_type: r.block_type,
            deleted: r.deleted.unwrap_or(false),
            page_id: r.page_id,
        })
        .collect())
}

/// Tauri command: list blocks with filtering and pagination. Delegates to [`list_blocks_inner`].
///
/// Takes a single [`ListBlocksRequest`] — the intentional per-command IPC
/// request DTO (#2277 item 7). All `list_blocks` query params (including
/// the agenda knobs `date` / `date_range` / `source`) live together as
/// fields of the request; the grouping reflects the request, not the
/// `tauri-specta` argument limit, and a new filter is added as a
/// field there. The TS call site keeps its own flat shape and builds the
/// request only at the IPC boundary.
///
/// The orthogonal [`SpaceScope`] stays a separate argument rather than a
/// request field.
#[tauri::command]
pub async fn list_blocks(
    pool: State<'_, ReadPool>,
    request: ListBlocksRequest,
    scope: SpaceScope,
) -> Result<PageResponse<BlockRow>, AppError> {
    let space_id = scope.space_id().as_str().to_owned();
    let ListBlocksRequest {
        parent_id,
        block_type,
        tag_id,
        date,
        date_range,
        source,
        exclude_todo_states,
        cursor,
        limit,
    } = request;
    let agenda_date = date;
    let agenda_date_start = date_range.as_ref().map(|r| r.start.clone());
    let agenda_date_end = date_range.as_ref().map(|r| r.end.clone());
    let agenda_source = source;
    let resp = list_blocks_inner(
        &pool.0,
        parent_id,
        block_type,
        tag_id,
        agenda_date,
        agenda_date_start,
        agenda_date_end,
        agenda_source,
        exclude_todo_states,
        cursor,
        limit,
        space_id,
    )
    .await
    .map_err(sanitize_internal_error)?;
    // Downcast `ActiveBlockRow` → `BlockRow` at the IPC boundary to keep
    // the generated frontend bindings stable. The wire format is
    // identical (`ActiveBlockId` is serde-transparent over `String`) but
    // the TS type name would change, forcing every consumer to migrate.
    Ok(PageResponse {
        items: resp.items.into_iter().map(BlockRow::from).collect(),
        next_cursor: resp.next_cursor,
        has_more: resp.has_more,
        total_count: resp.total_count,
    })
}

/// Paginate soft-deleted blocks (trash view), space-scoped.
///
/// Delegates to [`pagination::list_trash`], which returns deletion-batch
/// roots ordered by `deleted_at DESC, id ASC`. Active-block fan-out lives
/// in [`list_blocks_inner`] and never surfaces deleted rows.
///
/// # Errors
///
/// - [`AppError::Validation`] — invalid `limit` (must be in `[1, 100]`)
/// - [`AppError::Database`] — propagated from sqlx
#[instrument(skip(pool), err(level = "info"))]
pub async fn list_trash_inner(
    pool: &SqlitePool,
    cursor: Option<String>,
    limit: Option<i64>,
    space_id: String,
    include_empty: bool,
) -> Result<PageResponse<BlockRow>, AppError> {
    if let Some(l) = limit
        && !(1..=100).contains(&l)
    {
        return Err(AppError::validation(format!(
            "list_trash limit must be in [1, 100]; got {l}. \
                 For larger result sets, use cursor pagination."
        )));
    }
    let page = pagination::PageRequest::new(cursor, limit)?;
    pagination::list_trash(pool, &page, Some(space_id.as_str()), include_empty).await
}

/// Tauri command: paginate soft-deleted blocks. Delegates to [`list_trash_inner`].
#[tauri::command]
pub async fn list_trash(
    pool: State<'_, ReadPool>,
    cursor: Option<String>,
    limit: Option<i64>,
    scope: SpaceScope,
    include_empty: bool,
) -> Result<PageResponse<BlockRow>, AppError> {
    let space_id = scope.space_id().as_str().to_owned();
    list_trash_inner(&pool.0, cursor, limit, space_id, include_empty)
        .await
        .map_err(sanitize_internal_error)
}

/// Search the Trash, space-scoped: the rows of [`list_trash_inner`] whose text
/// holds `query`, or that of a block deleted along with them.
///
/// # Errors
///
/// - [`AppError::Validation`] — invalid `limit` (must be in `[1, 100]`)
/// - [`AppError::Database`] — propagated from sqlx
#[instrument(skip(pool, query), err(level = "info"))]
pub async fn search_trash_inner(
    pool: &SqlitePool,
    query: String,
    cursor: Option<String>,
    limit: Option<i64>,
    space_id: String,
) -> Result<PageResponse<pagination::TrashMatch>, AppError> {
    if let Some(l) = limit
        && !(1..=100).contains(&l)
    {
        return Err(AppError::validation(format!(
            "search_trash limit must be in [1, 100]; got {l}. \
                 For larger result sets, use cursor pagination."
        )));
    }
    let page = pagination::PageRequest::new(cursor, limit)?;
    pagination::search_trash(pool, &page, &space_id, &query).await
}

/// Tauri command: search the Trash. Delegates to [`search_trash_inner`].
#[tauri::command]
pub async fn search_trash(
    pool: State<'_, ReadPool>,
    query: String,
    cursor: Option<String>,
    limit: Option<i64>,
    scope: SpaceScope,
) -> Result<PageResponse<pagination::TrashMatch>, AppError> {
    let space_id = scope.space_id().as_str().to_owned();
    search_trash_inner(&pool.0, query, cursor, limit, space_id)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: fetch a single block by ID. Delegates to
/// [`get_active_block_inner`].
///
/// The public IPC must never surface soft-deleted rows; the
/// frontend exposes them only via [`list_trash`] (the trash view).
/// Switched from `get_block_inner` to [`get_active_block_inner`] so a
/// soft-deleted block returns `NotFound` to the IPC caller instead of an
/// apparently-live row with `deleted_at` set.
#[tauri::command]
pub async fn get_block(pool: State<'_, ReadPool>, block_id: BlockId) -> Result<BlockRow, AppError> {
    get_active_block_inner(&pool.0, block_id)
        .await
        .map_err(sanitize_internal_error)
}

/// Tauri command: batch-resolve block metadata. Delegates to [`batch_resolve_inner`].
///
/// Phase 7 — `space_id` is required so the resolve store cannot
/// surface foreign-space titles. The frontend always knows the current
/// space and threads it through `useResolveStore.preload(spaceId)`.
#[tauri::command]
pub async fn batch_resolve(
    pool: State<'_, ReadPool>,
    ids: Vec<BlockId>,
    scope: SpaceScope,
) -> Result<Vec<ResolvedBlock>, AppError> {
    batch_resolve_inner(&pool.0, ids, &scope)
        .await
        .map_err(sanitize_internal_error)
}

/// Batch-count cascade-deleted descendants per trash root.
///
/// Given a list of trash-root ids (as returned by [`list_trash`]),
/// return a map of `root_id -> descendant_count`. Descendants are blocks
/// sharing the root's `deleted_at` timestamp, excluding the root itself.
/// Roots with zero descendants are omitted — callers should default to
/// `0` for missing entries.
///
/// # Errors
///
/// - [`AppError::Validation`] — `root_ids.len()` >
///   [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`].
/// - [`AppError::Json`] — failed to serialize `root_ids`.
/// - [`AppError::Database`] — propagated from sqlx.
#[instrument(skip(pool, root_ids), err(level = "info"))]
pub async fn trash_descendant_counts_inner(
    pool: &SqlitePool,
    root_ids: Vec<String>,
) -> Result<HashMap<String, u64>, AppError> {
    pagination::trash_descendant_counts(pool, &root_ids).await
}

/// Tauri command: batch-count cascade-deleted descendants per trash root.
/// Delegates to [`trash_descendant_counts_inner`].
#[tauri::command]
pub async fn trash_descendant_counts(
    pool: State<'_, ReadPool>,
    root_ids: Vec<String>,
) -> Result<HashMap<String, u64>, AppError> {
    trash_descendant_counts_inner(&pool.0, root_ids)
        .await
        .map_err(sanitize_internal_error)
}

/// Batch-fetch the first child of each parent block in a single query.
///
/// Returns a `HashMap<parent_id, BlockRow>` where the value is the first
/// child of `parent_id` ordered by
/// `(COALESCE(position, NULL_POSITION_SENTINEL) ASC, id ASC)` — the canonical
/// sibling order used by [`agaric_store::pagination::list_children`]. A
/// nullable position from a restored legacy snapshot therefore sorts after
/// every positioned sibling. Parents with no active children are omitted;
/// callers should treat missing keys as "no preview".
///
/// Lets the templates view surface a one-line preview per template
/// without one `list_blocks({ parent_id, limit: 1 })` IPC each: a single
/// query using SQLite's `ROW_NUMBER()` window
/// function partitioned by `parent_id`.
///
/// Soft-deleted rows (`deleted_at IS NOT NULL`) are excluded inside the CTE,
/// so the `rn = 1` row is always the first **active** sibling — matching the
/// active-row contract of the corresponding list query.
///
/// Empty `block_ids` returns an empty map (not an error). Above
/// [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`] entries rejects with
/// [`AppError::Validation`] (mirrors every other batch boundary in this
/// surface).
///
/// # Errors
///
/// - [`AppError::Validation`] — `block_ids.len()` >
///   [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`].
/// - [`AppError::Json`] — failed to serialize `block_ids`.
/// - [`AppError::Database`] — propagated from sqlx.
#[instrument(skip(pool, block_ids), err(level = "info"))]
pub async fn first_child_for_blocks_inner(
    pool: &SqlitePool,
    block_ids: Vec<BlockId>,
) -> Result<HashMap<String, BlockRow>, AppError> {
    if block_ids.is_empty() {
        return Ok(HashMap::new());
    }
    crate::commands::ensure_batch_within_cap("block_ids", block_ids.len())?;
    // Re-derive owned String form for the JSON membership probe below.
    let block_ids: Vec<String> = block_ids.into_iter().map(BlockId::into_string).collect();
    let ids_json = serde_json::to_string(&block_ids)?;

    // ROW_NUMBER() surfaces exactly one row per parent_id (the first child).
    // Its COALESCE sentinel is the same null-tolerant sibling ordering used by
    // `pagination::list_children`; this matters defensively for pre-position-
    // normalization snapshots that can restore a genuine NULL. The CTE
    // pre-filters `deleted_at IS NULL`, so rn = 1 is the first ACTIVE sibling.
    let sql = format!(
        "WITH ranked AS ( \
             SELECT {cols}, \
                    ROW_NUMBER() OVER ( \
                        PARTITION BY parent_id \
                        ORDER BY COALESCE(position, ?2) ASC, id ASC \
                    ) AS rn \
             FROM blocks \
             WHERE parent_id IN (SELECT value FROM json_each(?1)) \
               AND deleted_at IS NULL \
         ) \
         SELECT {cols} FROM ranked WHERE rn = 1",
        cols = agaric_store::pagination::block_row_columns::BLOCK_ROW_RUNTIME_SELECT,
    );
    let rows = sqlx::query_as::<_, BlockRow>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(ids_json)
        .bind(NULL_POSITION_SENTINEL)
        .fetch_all(pool)
        .await?;

    let mut map: HashMap<String, BlockRow> = HashMap::with_capacity(rows.len());
    for row in rows {
        if let Some(parent) = row.parent_id.clone() {
            map.insert(parent.into_string(), row);
        }
    }
    Ok(map)
}

/// Tauri command: batch-fetch the first child per parent block. Delegates
/// to [`first_child_for_blocks_inner`].
#[tauri::command]
pub async fn first_child_for_blocks(
    pool: State<'_, ReadPool>,
    block_ids: Vec<BlockId>,
) -> Result<HashMap<String, BlockRow>, AppError> {
    first_child_for_blocks_inner(&pool.0, block_ids)
        .await
        .map_err(sanitize_internal_error)
}

/// Count the rows the Trash of a space lists.
///
/// Used by the sidebar trash badge via `useTrashCount`. Pushing the count
/// into SQL keeps the badge accurate regardless of trash size (the
/// paginated `listTrash` endpoint would silently clamp at the page
/// limit).
///
/// The space-filter shape mirrors `pagination::list_trash` (and the
/// fragment inlined across `pagination/{hierarchy,trash}.rs`):
/// `b.space_id = ?1` (migration 0086 — `space_id` is now a
/// first-class column). A soft-deleted block retains its `space_id`
/// column value so the filter applies identically to live and deleted
/// blocks.
///
/// Leaves out the blocks `pagination::list_trash` leaves out: no text,
/// children, files, properties, tags, task state, priority or dates.
///
/// Counts roots, as `pagination::list_trash` lists them: a page deleted with
/// its blocks is one.
///
/// # Errors
///
/// - [`AppError::Database`] — propagated from sqlx.
#[instrument(skip(pool), err(level = "info"))]
pub async fn count_trash_inner(pool: &SqlitePool, space_id: &str) -> Result<i64, AppError> {
    let count: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM blocks b
           WHERE b.deleted_at IS NOT NULL
             AND (b.parent_id IS NULL
                  OR NOT EXISTS (SELECT 1 FROM blocks p
                                 WHERE p.id = b.parent_id AND p.deleted_at = b.deleted_at))
             AND b.space_id = ?1
             AND (TRIM(COALESCE(b.content, ''), char(9, 10, 13, 32)) <> ''
                  OR COALESCE(b.todo_state, b.priority, b.due_date, b.scheduled_date) IS NOT NULL
                  OR EXISTS (SELECT 1 FROM blocks c WHERE c.parent_id = b.id)
                  OR EXISTS (SELECT 1 FROM attachments a WHERE a.block_id = b.id)
                  OR EXISTS (SELECT 1 FROM block_properties bp WHERE bp.block_id = b.id)
                  OR EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id))"#,
        space_id,
    )
    .fetch_one(pool)
    .await?;
    Ok(count)
}

/// Tauri command: count soft-deleted blocks in a space. Delegates to
/// [`count_trash_inner`].
#[tauri::command]
pub async fn count_trash(pool: State<'_, ReadPool>, scope: SpaceScope) -> Result<i64, AppError> {
    let space_id = scope.space_id();
    count_trash_inner(&pool.0, space_id.as_str())
        .await
        .map_err(sanitize_internal_error)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    use std::path::PathBuf;
    use tempfile::TempDir;

    const SPACE_A_ID: &str = "SPACE_AA";
    const SPACE_B_ID: &str = "SPACE_BB";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    /// Insert a space block (page with `is_space = 'true'`). Mirrors the
    /// helper used by `pagination::tests` so the `block_properties.value_ref
    /// → blocks(id)` FK is satisfied for later `space` assignments.
    async fn insert_space_block(pool: &SqlitePool, id: &str, name: &str) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', ?, NULL, 1, ?)",
        )
        .bind(id)
        .bind(name)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'is_space', 'true')",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    /// Assign a block to a space by stamping the denormalized
    /// `blocks.space_id` column directly. Bypasses the command layer.
    async fn assign_to_space(pool: &SqlitePool, block_id: &str, space_id: &str) {
        // `blocks.space_id` is the sole source of truth these queries
        // filter on (every block whose owning page is `block_id`).
        sqlx::query("UPDATE blocks SET space_id = ? WHERE page_id = ?")
            .bind(space_id)
            .bind(block_id)
            .execute(pool)
            .await
            .unwrap();
    }

    /// Insert a live (non-deleted) page block at the top level (no parent).
    /// `page_id = id` matches the invariant migration 0066 backfilled and
    /// every production page-create path now upholds.
    async fn insert_live_page(pool: &SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'live', NULL, 1, ?)",
        )
        .bind(id)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    /// Insert a soft-deleted page block at the top level. `page_id = id`
    /// per the backfill in migration 0066.
    async fn insert_deleted_page(pool: &SqlitePool, id: &str, deleted_at: i64) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at, page_id) \
             VALUES (?, 'page', 'trash', NULL, 1, ?, ?)",
        )
        .bind(id)
        .bind(deleted_at)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn count_trash_returns_count_of_soft_deleted_blocks_in_space() {
        let (pool, _dir) = test_pool().await;
        insert_space_block(&pool, SPACE_A_ID, "Personal").await;

        // 3 soft-deleted blocks in SPACE_A.
        for (i, id) in ["TRSH_A1", "TRSH_A2", "TRSH_A3"].iter().enumerate() {
            insert_deleted_page(
                &pool,
                id,
                1_738_368_000_000 + i64::try_from(i).unwrap() * 86_400_000,
            )
            .await;
            assign_to_space(&pool, id, SPACE_A_ID).await;
        }

        // 2 live (non-deleted) blocks in SPACE_A — must not be counted.
        for id in ["LIVE_A1", "LIVE_A2"] {
            insert_live_page(&pool, id).await;
            assign_to_space(&pool, id, SPACE_A_ID).await;
        }

        let count = count_trash_inner(&pool, SPACE_A_ID).await.unwrap();
        assert_eq!(
            count, 3,
            "count_trash must return exactly the soft-deleted blocks in the space \
             (live blocks excluded)"
        );
    }

    /// The Trash and its count leave out a block with nothing to give back;
    /// each of the four things the list names keeps an otherwise empty one.
    #[tokio::test]
    async fn trash_leaves_out_only_blocks_with_nothing_in_them() {
        let (pool, _dir) = test_pool().await;
        insert_space_block(&pool, SPACE_A_ID, "Personal").await;
        for (id, content) in [
            ("EMPTY_NULL", None),
            ("EMPTY_SPACES", Some("  ")),
            ("HAS_TEXT", Some("milk")),
            ("HAS_CHILD", None),
            ("HAS_FILE", None),
            ("HAS_PROPERTY", None),
            ("HAS_STATE", None),
        ] {
            insert_deleted_page(&pool, id, 1_738_368_000_000).await;
            sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
                .bind(content)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            assign_to_space(&pool, id, SPACE_A_ID).await;
        }
        for sql in [
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at, page_id) \
             VALUES ('CHILD', 'content', NULL, 'HAS_CHILD', 1, 1738368000000, 'HAS_CHILD')",
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES ('FILE', 'HAS_FILE', 'image/png', 'a.png', 1, 'attachments/a.png', 0)",
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES ('HAS_PROPERTY', 'effort', '2h')",
            "UPDATE blocks SET todo_state = 'TODO' WHERE id = 'HAS_STATE'",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        assign_to_space(&pool, "HAS_CHILD", SPACE_A_ID).await;

        let ids = async |include_empty| {
            list_trash_inner(&pool, None, None, SPACE_A_ID.to_owned(), include_empty)
                .await
                .unwrap()
                .items
                .into_iter()
                .map(|b| b.id.into_string())
                .collect::<Vec<_>>()
        };
        let kept = [
            "HAS_CHILD",
            "HAS_FILE",
            "HAS_PROPERTY",
            "HAS_STATE",
            "HAS_TEXT",
        ];
        assert_eq!(ids(false).await, kept);
        assert_eq!(
            ids(true).await,
            [&["EMPTY_NULL", "EMPTY_SPACES"][..], &kept[..]].concat(),
            "Empty Trash removes what the list leaves out"
        );
        assert_eq!(
            count_trash_inner(&pool, SPACE_A_ID).await.unwrap(),
            5,
            "the empty child of a listed block is not counted either"
        );
    }

    /// A page deleted with its blocks is one row of the Trash, and one in its
    /// count; a block deleted before its page is a row of its own.
    #[tokio::test]
    async fn count_trash_counts_the_rows_the_trash_lists() {
        let (pool, _dir) = test_pool().await;
        insert_space_block(&pool, SPACE_A_ID, "Personal").await;
        insert_deleted_page(&pool, "PAGE", 1_738_368_000_000).await;
        for (id, parent, deleted_at) in [
            ("WITH_PAGE", "PAGE", 1_738_368_000_000_i64),
            ("UNDER_IT", "WITH_PAGE", 1_738_368_000_000),
            ("BEFORE_PAGE", "PAGE", 1_738_360_000_000),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at, page_id) \
                 VALUES (?, 'content', 'milk', ?, 1, ?, 'PAGE')",
            )
            .bind(id)
            .bind(parent)
            .bind(deleted_at)
            .execute(&pool)
            .await
            .unwrap();
        }
        assign_to_space(&pool, "PAGE", SPACE_A_ID).await;

        let listed = list_trash_inner(&pool, None, None, SPACE_A_ID.to_owned(), false)
            .await
            .unwrap()
            .items;
        assert_eq!(
            listed.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(),
            ["PAGE", "BEFORE_PAGE"]
        );
        assert_eq!(count_trash_inner(&pool, SPACE_A_ID).await.unwrap(), 2);
    }

    /// A search of the Trash finds a row by the text of a block deleted with
    /// it and says which line that was, past what one page of the list holds,
    /// in any case and without accents. A row deleted before its page is found
    /// by its own text only as itself.
    #[tokio::test]
    async fn search_trash_finds_what_was_deleted_with_a_row() {
        let (pool, _dir) = test_pool().await;
        insert_space_block(&pool, SPACE_A_ID, "Personal").await;
        insert_space_block(&pool, SPACE_B_ID, "Work").await;
        insert_deleted_page(&pool, "PAGE", 1_738_368_000_000).await;
        for (id, parent, content, deleted_at, space) in [
            (
                "LINE",
                Some("PAGE"),
                "Trips",
                1_738_368_000_000_i64,
                SPACE_A_ID,
            ),
            (
                "UNDER_IT",
                Some("LINE"),
                "Packing\nThe Night Tráin to Rome",
                1_738_368_000_000,
                SPACE_A_ID,
            ),
            (
                "BEFORE_PAGE",
                Some("PAGE"),
                "night train tickets",
                1_738_360_000_000,
                SPACE_A_ID,
            ),
            (
                "ELSEWHERE",
                None,
                "night train",
                1_738_370_000_000,
                SPACE_B_ID,
            ),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at, space_id) \
                 VALUES (?, 'content', ?, ?, 1, ?, ?)",
            )
            .bind(id)
            .bind(content)
            .bind(parent)
            .bind(deleted_at)
            .bind(space)
            .execute(&pool)
            .await
            .unwrap();
        }
        assign_to_space(&pool, "PAGE", SPACE_A_ID).await;

        let search = |query: &str, cursor: Option<String>| {
            search_trash_inner(&pool, query.into(), cursor, Some(1), SPACE_A_ID.into())
        };
        let first = search("night train", None).await.unwrap();
        assert_eq!(first.total_count, Some(2));
        assert_eq!(first.items.len(), 1);
        assert_eq!(first.items[0].block.id.as_str(), "PAGE");
        assert_eq!(
            first.items[0].inside.as_deref(),
            Some("The Night Tráin to Rome")
        );
        let second = search("night train", first.next_cursor).await.unwrap();
        assert_eq!(second.items.len(), 1);
        assert_eq!(second.items[0].block.id.as_str(), "BEFORE_PAGE");
        assert_eq!(second.items[0].inside, None);
        assert!(!second.has_more);
        assert_eq!(search("ferry", None).await.unwrap().total_count, Some(0));

        // The words in any order, on one line or not; not one of them alone.
        for (query, line) in [
            ("train night", "The Night Tráin to Rome"),
            ("packing rome train", "The Night Tráin to Rome"),
            ("packing", "Packing"),
        ] {
            let found = search(query, None).await.unwrap();
            assert_eq!(found.items[0].inside.as_deref(), Some(line), "{query}");
        }
        assert_eq!(
            search("night ferry", None).await.unwrap().total_count,
            Some(0)
        );
    }

    #[tokio::test]
    async fn count_trash_excludes_blocks_from_other_spaces() {
        let (pool, _dir) = test_pool().await;
        insert_space_block(&pool, SPACE_A_ID, "Personal").await;
        insert_space_block(&pool, SPACE_B_ID, "Work").await;

        // 2 soft-deleted blocks in SPACE_A.
        for (i, id) in ["TRSH_A1", "TRSH_A2"].iter().enumerate() {
            insert_deleted_page(
                &pool,
                id,
                1_738_368_000_000 + i64::try_from(i).unwrap() * 86_400_000,
            )
            .await;
            assign_to_space(&pool, id, SPACE_A_ID).await;
        }

        // 3 soft-deleted blocks in SPACE_B — must not appear when counting SPACE_A.
        for (i, id) in ["TRSH_B1", "TRSH_B2", "TRSH_B3"].iter().enumerate() {
            insert_deleted_page(
                &pool,
                id,
                1_740_787_200_000 + i64::try_from(i).unwrap() * 86_400_000,
            )
            .await;
            assign_to_space(&pool, id, SPACE_B_ID).await;
        }

        let count_a = count_trash_inner(&pool, SPACE_A_ID).await.unwrap();
        let count_b = count_trash_inner(&pool, SPACE_B_ID).await.unwrap();
        assert_eq!(
            count_a, 2,
            "SPACE_A trash count must exclude SPACE_B blocks; got {count_a}"
        );
        assert_eq!(
            count_b, 3,
            "SPACE_B trash count must exclude SPACE_A blocks; got {count_b}"
        );
    }

    /// A lookup that finds nothing is the caller's answer, not an incident: the
    /// command span logs the `NotFound` at info, and nothing reaches ERROR, the
    /// level a bug report's recent errors read.
    #[tokio::test]
    async fn not_found_logs_at_info_not_error() {
        use tracing_subscriber::layer::SubscriberExt;
        #[derive(Clone, Default)]
        struct Buf(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
        impl std::io::Write for Buf {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Buf {
            type Writer = Buf;
            fn make_writer(&'a self) -> Self::Writer {
                self.clone()
            }
        }

        let (pool, _dir) = test_pool().await;
        let buf = Buf::default();
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("info"))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_writer(buf.clone())
                    .with_ansi(false),
            );
        let guard = tracing::subscriber::set_default(subscriber);
        let err =
            get_active_block_inner(&pool, BlockId::from_trusted("01HZZZZZZZZZZZZZZZZZZMISSNG"))
                .await
                .unwrap_err();
        drop(guard);

        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
        let logged = String::from_utf8_lossy(&buf.0.lock().unwrap()).into_owned();
        let lines: Vec<&str> = logged
            .lines()
            .filter(|l| l.contains("Not found: block"))
            .collect();
        assert_eq!(lines.len(), 1, "{logged}");
        assert!(lines[0].contains(" INFO "), "{logged}");
    }
}
