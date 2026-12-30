use sqlx::SqlitePool;

use super::{Cursor, HistoryEntry, PageRequest, PageResponse, build_page_response};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

/// The keyset both history listings share, bound as
/// `(cursor_flag, created_at, seq, device_id)`. `id` carries `device_id`
/// because the `op_log` PK is `(device_id, seq)`; `deleted_at` carries
/// `created_at` as a String (see `Cursor` docs) and is parsed back here
/// against the INTEGER epoch-ms column. The `seq = 0` sentinel in the
/// no-cursor branch is safe because `op_log.seq` starts at 1.
fn history_cursor_binds(page: &PageRequest) -> Result<(Option<i64>, i64, i64, &str), AppError> {
    Ok(match history_cursor_key(page)? {
        Some((created_at, seq, device_id)) => (Some(1), created_at, seq, device_id),
        None => (None, 0, 0, ""),
    })
}

/// The `(created_at, seq, device_id)` of the last row the caller saw, or
/// `None` on the first page.
fn history_cursor_key(page: &PageRequest) -> Result<Option<(i64, i64, &str)>, AppError> {
    let Some(c) = page.after.as_ref() else {
        return Ok(None);
    };
    let created_at_str = c.deleted_at.as_deref().ok_or_else(|| {
        AppError::validation("cursor missing created_at for history query".into())
    })?;
    let created_at = created_at_str
        .parse::<i64>()
        .map_err(|e| AppError::validation(format!("cursor created_at not an integer: {e}")))?;
    Ok(Some((created_at, c.seq.unwrap_or(0), &c.id)))
}

fn history_cursor(last: &HistoryEntry) -> Cursor {
    Cursor::for_history_full(
        last.device_id.clone(),
        last.created_at.to_string(),
        last.seq,
    )
}

/// List op-log history for a specific block, paginated.
///
/// Returns all ops whose payload contains the given `block_id`, ordered by
/// `(created_at DESC, seq DESC, device_id DESC)` (newest first) — the
/// sibling `list_page_history`'s keyset, so the two History sheets answer
/// the same question the same way. The cursor is `Cursor::for_history_full`:
/// `created_at` in the reused `deleted_at` slot, `seq`, and `device_id` in
/// `id`.
///
/// `created_at` leads the order because `seq` is allocated per device (the
/// op_log PK is `(device_id, seq)`), so it is not a time order across the
/// replicated rows of several devices.
///
/// Queries the native `block_id` column (migration 0030), served by
/// `idx_op_log_block_created`.
///
/// `op_type_filter` is applied in SQL, mirroring `list_page_history`, so a
/// filtered cursor page is never short.
///
/// Note: When `op_type_filter` is `None`, this queries ALL op types for
/// a block (create, edit, add_tag, remove_tag, move, set_property, etc.).
///
/// # Cursor seq invariant
///
/// `op_log.seq` is auto-incremented per device starting at **1** (see
/// `op_log::append_local_op_in_tx`'s `COALESCE(MAX(seq), 0) + 1`
/// computation); seq `0` never appears in real rows.
/// The keyset predicate is short-circuited via `?2 IS NULL` when no
/// cursor is supplied, so the `cursor_seq = 0` sentinel used in the
/// no-cursor branch never participates in row comparison. If a future
/// change introduces seq `0` as a per-device sentinel op, this default
/// would silently treat it as already-seen — switch `cursor_seq` to
/// `Option<i64>` and bind it directly at that point. `created_at` needs no
/// such sentinel: like the sibling, a cursor that carries no `created_at`
/// is refused rather than defaulted.
///
/// # Attachment ops
///
/// `delete_attachment` and `rename_attachment` carry no `block_id`, so a bare
/// `block_id = ?1` would miss them. The disjunct below is the one
/// `list_page_history` and `undo_page_group_inner` share, scoped to this one
/// block instead of a page subtree; `list_page_history`'s doc explains both
/// probes and the divergence this scoping creates. The inner
/// `op_type = 'delete_attachment'` gate is dropped here: the query names the
/// block, so its paired-add probe settles "is this MY attachment".
///
/// The probes also key on `ol.attachment_id` rather than the sibling's
/// `json_extract(payload, …)`: the column is indexed
/// (`idx_op_log_attachment_id`, migration 0064) and the JSON path is not.
pub async fn list_block_history(
    pool: &SqlitePool,
    block_id: &BlockId,
    op_type_filter: Option<&str>,
    page: &PageRequest,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    let fetch_limit = page.limit + 1;

    // The canonical (uppercase) ULID. `op_log.block_id` is always
    // stored canonical, so a lowercase caller id is normalised here via the
    // `BlockId` newtype rather than missing every row.
    let block_id = block_id.as_str();

    let (cursor_flag, cursor_created_at, cursor_seq, cursor_device_id) =
        history_cursor_binds(page)?;

    let rows = sqlx::query_as!(
        HistoryEntry,
        "SELECT ol.device_id, ol.seq, ol.op_type, ol.payload, ol.created_at, \
                ol.is_replicated AS \"is_replicated!: bool\", ol.is_undo AS \"is_undo!: bool\", \
                CASE WHEN ol.origin LIKE 'agent:%' THEN substr(ol.origin, 7) END AS \"agent?: String\" \
         FROM op_log ol \
         WHERE ( \
             ol.block_id = ?1 \
             OR ( \
                 ol.op_type IN ('delete_attachment', 'rename_attachment') \
                 AND ol.attachment_id IN ( \
                     SELECT a.id FROM attachments a WHERE a.block_id = ?1 \
                     UNION ALL \
                     SELECT src_add.attachment_id FROM op_log src_add \
                     WHERE src_add.op_type = 'add_attachment' \
                     AND src_add.block_id = ?1 \
                 ) \
             ) \
         ) \
           AND (?6 IS NULL OR ol.op_type = ?6) \
           AND (?2 IS NULL OR ( \
                ol.created_at < ?7 \
                OR (ol.created_at = ?7 AND ol.seq < ?3) \
                OR (ol.created_at = ?7 AND ol.seq = ?3 AND ol.device_id < ?5))) \
         ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC \
         LIMIT ?4",
        block_id,          // ?1
        cursor_flag,       // ?2
        cursor_seq,        // ?3
        fetch_limit,       // ?4
        cursor_device_id,  // ?5
        op_type_filter,    // ?6
        cursor_created_at, // ?7
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, history_cursor)
}

/// List op-log history for all blocks descended from a page, paginated.
///
/// Uses a recursive CTE to find all block IDs in the page subtree, then
/// queries the op_log for ops touching those blocks. Ordered by
/// `(created_at DESC, seq DESC)` (newest first). Optionally filters by
/// `op_type`.
///
/// The cursor stores `created_at` (in the `deleted_at` field, reused for
/// this timestamp purpose) and `seq` for correct keyset pagination.
///
/// When `page_id == "__all__"` and `space_id` is `Some`, the global query is
/// restricted to ops whose `payload.block_id` belongs to the requested space
/// (via `blocks.space_id`); with `space_id` `None` every op in `op_log` is
/// returned. When `page_id` is a real ULID (per-page mode), `space_id` is
/// ignored: a page is itself space-bound, so the recursive CTE already
/// scopes correctly.
///
/// # Attachment ops
///
/// `delete_attachment` and `rename_attachment` carry no `block_id`, so the
/// indexed `op_log.block_id` column is NULL on those rows. Both branches
/// therefore add the two-probe disjunct shared with `find_undo_group_inner`
/// and `undo_page_group_inner`, scoped to the block set the branch uses:
///
///   1. the live-`attachments` probe, which resolves a `rename_attachment`'s
///      owning block from the row it renamed;
///   2. the paired-`add_attachment` probe over `op_log.attachment_id`
///      (migration 0064), which resolves a `delete_attachment`'s owning
///      block without the row, which the delete hard-DELETEs in the
///      transaction that appends the op.
///
/// The `ol.op_type = 'delete_attachment'` gate stays INSIDE the outer
/// `op_type IN (...)` predicate so an orphaned rename (`add → rename →
/// delete`, row already gone) stays out; it reappears when the delete is
/// undone. The probe has no `src_add.is_replicated = 0` filter: a replicated
/// `add_attachment` carries `block_id` like a local one, and the filter would
/// hide the delete of a peer-added attachment.
///
/// `list_block_history` drops the inner gate because it names the block, so
/// its paired-add probe settles "is this MY attachment"; an `add → rename →
/// delete` sequence therefore lists the rename on the block's sheet but not
/// here. Same op, two sheets, two answers: the asymmetry is deliberate.
///
/// If `compact_op_log` reclaimed the paired `add_attachment`, the owning page
/// is not recoverable (`DeleteAttachmentPayload` has no `block_id`), both
/// probes are false and the row is omitted rather than attributed to an
/// arbitrary page.
///
/// This list has no `is_undo = 0` / `is_replicated = 0` filter, unlike the
/// undo queries: it answers "what happened to this page", they answer "what
/// may Ctrl+Z reverse". Reversing an `add_attachment` appends an `is_undo = 1`
/// `delete_attachment` row (`reverse_add_attachment`,
/// `agaric-engine/src/reverse/attachment_ops.rs`) that probe 2 admits here and
/// `undo_page_group_inner` excludes. A consumer of this list must address ops
/// by `(device_id, seq)`, both on `HistoryEntry`, never by position.
pub async fn list_page_history(
    pool: &SqlitePool,
    page_id: &str,
    op_type_filter: Option<&str>,
    space_id: Option<&str>,
    page: &PageRequest,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    if page_id == "__all__" {
        list_global_history(pool, op_type_filter, space_id, page).await
    } else {
        list_single_page_history(pool, page_id, op_type_filter, page).await
    }
}

/// The `__all__` sheet: every op in the vault, optionally narrowed to one
/// space. No page-scoping CTE, and `space_id` is the only structural filter —
/// which is why this branch and [`list_single_page_history`] share their
/// cursor shape and nothing else.
///
/// Both statements walk `idx_op_log_created` newest-first and stop
/// once `LIMIT` rows match, so a page costs the rows it passes over, not the
/// size of the op log. The keyset is a range seek only as a bare row value:
/// behind a `cursor IS NULL OR` switch, or spelled as the equivalent OR-chain,
/// every page re-walked the log from its newest row, hence one statement per
/// case. The space filter is a correlated `EXISTS` per walked row; an `IN`
/// list materialised every block id of the space on every call. The
/// `?N IS NULL` switches on the two filters stay: neither has an index to
/// lose. A definition op (a definition write, a rename or a merge) belongs to
/// the space its `block_id` names, whose block is in no space.
///
/// A purge deletes its subtree's rows, so an op whose block has no row
/// is listed unless a `purge_block` records another space for that block: as
/// its root, or among the `descendants` purged with it
/// (`PurgeBlockPayload`). That keeps a purge and its subtree's earlier ops in
/// the root's space. An op no purge records a space for is listed in every
/// space, since hiding it is worse than repeating it: one from a purge
/// written before those fields. The attachment arms still resolve through a
/// row, so a purged block's attachment deletes and renames stay out. The list
/// of blocks purged from other spaces is built once a statement, from the
/// purge ops alone (`idx_op_log_purge_ops`, migration 0138).
///
/// `idx_op_log_created` holds `created_at`
/// alone, so rows that share a millisecond still sort in a temp B-tree, one
/// tie group at a time
/// (`LAST 2 TERMS OF ORDER BY`). `pagination::tests::global_history_keyset_5424`
/// pins both plans, and keeps the plain query as the oracle for the rows.
/// The first page names the index: from SQLite 3.54 the planner otherwise
/// scans the whole log and sorts it, even with `ANALYZE` statistics.
async fn list_global_history(
    pool: &SqlitePool,
    op_type_filter: Option<&str>,
    space_id: Option<&str>,
    page: &PageRequest,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    let fetch_limit = page.limit + 1;
    let rows = match history_cursor_key(page)? {
        None => global_history_first_page(pool, op_type_filter, space_id, fetch_limit).await?,
        Some(after) => {
            global_history_after(pool, op_type_filter, space_id, fetch_limit, after).await?
        }
    };
    build_page_response(rows, page.limit, history_cursor)
}

async fn global_history_first_page(
    pool: &SqlitePool,
    op_type_filter: Option<&str>,
    space_id: Option<&str>,
    fetch_limit: i64,
) -> Result<Vec<HistoryEntry>, AppError> {
    Ok(sqlx::query_as!(
        HistoryEntry,
        "SELECT ol.device_id, ol.seq, ol.op_type, ol.payload, ol.created_at, \
                ol.is_replicated AS \"is_replicated!: bool\", ol.is_undo AS \"is_undo!: bool\", \
                CASE WHEN ol.origin LIKE 'agent:%' THEN substr(ol.origin, 7) END AS \"agent?: String\" \
         FROM op_log ol INDEXED BY idx_op_log_created \
         WHERE (?1 IS NULL OR ol.op_type = ?1) \
           AND (?2 IS NULL OR ( \
                EXISTS (SELECT 1 FROM blocks sb WHERE sb.id = ol.block_id AND sb.space_id = ?2) \
                OR (ol.op_type IN ('set_property_def', 'rename_property_key', 'rewrite_properties', \
                                   'rename_property_option') \
                    AND ol.block_id = ?2) \
                OR ( \
                    ol.op_type IN ('delete_attachment', 'rename_attachment') \
                    AND ( \
                        EXISTS ( \
                            SELECT 1 FROM attachments a JOIN blocks sb ON sb.id = a.block_id \
                            WHERE a.id = json_extract(ol.payload, '$.attachment_id') \
                            AND sb.space_id = ?2 \
                        ) \
                        OR ( \
                            ol.op_type = 'delete_attachment' \
                            AND EXISTS ( \
                                SELECT 1 FROM op_log src_add JOIN blocks sb ON sb.id = src_add.block_id \
                                WHERE src_add.op_type = 'add_attachment' \
                                AND src_add.attachment_id = json_extract(ol.payload, '$.attachment_id') \
                                AND sb.space_id = ?2 \
                            ) \
                        ) \
                    ) \
                ) \
                OR ( \
                    ol.block_id IS NOT NULL \
                    AND NOT EXISTS (SELECT 1 FROM blocks gone WHERE gone.id = ol.block_id) \
                    AND ol.block_id NOT IN ( \
                        SELECT purge.block_id FROM op_log purge \
                        WHERE purge.op_type = 'purge_block' \
                        AND json_extract(purge.payload, '$.space_id') <> ?2 \
                        UNION ALL \
                        SELECT descendant.value \
                        FROM op_log purge, json_each(purge.payload, '$.descendants') descendant \
                        WHERE purge.op_type = 'purge_block' \
                        AND json_extract(purge.payload, '$.space_id') <> ?2 \
                    ) \
                ) \
            )) \
         ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC \
         LIMIT ?3",
        op_type_filter, // ?1
        space_id,       // ?2
        fetch_limit,    // ?3
    )
    .fetch_all(pool)
    .await?)
}

async fn global_history_after(
    pool: &SqlitePool,
    op_type_filter: Option<&str>,
    space_id: Option<&str>,
    fetch_limit: i64,
    (created_at, seq, device_id): (i64, i64, &str),
) -> Result<Vec<HistoryEntry>, AppError> {
    Ok(sqlx::query_as!(
        HistoryEntry,
        "SELECT ol.device_id, ol.seq, ol.op_type, ol.payload, ol.created_at, \
                ol.is_replicated AS \"is_replicated!: bool\", ol.is_undo AS \"is_undo!: bool\", \
                CASE WHEN ol.origin LIKE 'agent:%' THEN substr(ol.origin, 7) END AS \"agent?: String\" \
         FROM op_log ol \
         WHERE (ol.created_at, ol.seq, ol.device_id) < (?4, ?5, ?6) \
           AND (?1 IS NULL OR ol.op_type = ?1) \
           AND (?2 IS NULL OR ( \
                EXISTS (SELECT 1 FROM blocks sb WHERE sb.id = ol.block_id AND sb.space_id = ?2) \
                OR (ol.op_type IN ('set_property_def', 'rename_property_key', 'rewrite_properties', \
                                   'rename_property_option') \
                    AND ol.block_id = ?2) \
                OR ( \
                    ol.op_type IN ('delete_attachment', 'rename_attachment') \
                    AND ( \
                        EXISTS ( \
                            SELECT 1 FROM attachments a JOIN blocks sb ON sb.id = a.block_id \
                            WHERE a.id = json_extract(ol.payload, '$.attachment_id') \
                            AND sb.space_id = ?2 \
                        ) \
                        OR ( \
                            ol.op_type = 'delete_attachment' \
                            AND EXISTS ( \
                                SELECT 1 FROM op_log src_add JOIN blocks sb ON sb.id = src_add.block_id \
                                WHERE src_add.op_type = 'add_attachment' \
                                AND src_add.attachment_id = json_extract(ol.payload, '$.attachment_id') \
                                AND sb.space_id = ?2 \
                            ) \
                        ) \
                    ) \
                ) \
                OR ( \
                    ol.block_id IS NOT NULL \
                    AND NOT EXISTS (SELECT 1 FROM blocks gone WHERE gone.id = ol.block_id) \
                    AND ol.block_id NOT IN ( \
                        SELECT purge.block_id FROM op_log purge \
                        WHERE purge.op_type = 'purge_block' \
                        AND json_extract(purge.payload, '$.space_id') <> ?2 \
                        UNION ALL \
                        SELECT descendant.value \
                        FROM op_log purge, json_each(purge.payload, '$.descendants') descendant \
                        WHERE purge.op_type = 'purge_block' \
                        AND json_extract(purge.payload, '$.space_id') <> ?2 \
                    ) \
                ) \
            )) \
         ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC \
         LIMIT ?3",
        op_type_filter, // ?1
        space_id,       // ?2
        fetch_limit,    // ?3
        created_at,     // ?4
        seq,            // ?5
        device_id,      // ?6
    )
    .fetch_all(pool)
    .await?)
}

/// One page's sheet: the ops against the page's own block subtree, plus the
/// attachment ops the two probes documented on [`list_page_history`] attribute
/// back to it.
///
/// A purge deletes its subtree's rows, so the walk from the page's
/// rows cannot reach a purged block. `purged_blocks` adds the blocks a
/// `purge_block` records with this page (`PurgeBlockPayload::page_id`): its
/// root, which carries the purge op itself, and the `descendants` purged with
/// it. A purge written before that field records no page and stays out, as
/// does a purged block's attachment delete or rename, whose arms resolve
/// through a row.
async fn list_single_page_history(
    pool: &SqlitePool,
    page_id: &str,
    op_type_filter: Option<&str>,
    page: &PageRequest,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    let fetch_limit = page.limit + 1;
    let (cursor_flag, cursor_created_at, cursor_seq, cursor_device_id) =
        history_cursor_binds(page)?;

    // IX3: the plan is a `MULTI-INDEX OR`, with or without `ANALYZE`.
    // The block arm seeks `idx_op_log_block_created`; the attachment arm,
    // whose rows carry no `block_id`, seeks the partial
    // `idx_op_log_attachment_ops` (migration 0135), which this arm's
    // `op_type IN (...)` must keep implying or the plan falls back to reading
    // every op_log row. Every match is sorted before `LIMIT` applies, so the
    // cost follows the page's ops plus the vault's attachment ops.
    // `purged_blocks` reads the purge ops alone, by `idx_op_log_purge_ops`
    // (migration 0138), once a statement.
    // `enumerate_undo_group_in_tx` carries the same predicate and plan but for
    // `purged_blocks`: undo keeps to the blocks the page still has.
    // `page_history_plan_seeks_the_attachment_ops_index_4335` pins the plan;
    // `interactive_slo`'s `list_page_history (dense|sparse page)` probes time
    // it on a log spread over many pages.
    //
    // Recursive CTE with `depth < 100` to bound the walk against
    // runaway recursion on corrupted data (invariant #9).
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    let rows = sqlx::query_as!(
        HistoryEntry,
        "WITH RECURSIVE page_blocks(id, depth) AS ( \
             SELECT id, 0 FROM blocks WHERE id = ?1 \
             UNION ALL \
             SELECT b.id, pb.depth + 1 FROM blocks b JOIN page_blocks pb ON b.parent_id = pb.id \
             WHERE pb.depth < 100 \
         ), \
         purged_blocks(id) AS ( \
             SELECT purge.block_id FROM op_log purge \
             WHERE purge.op_type = 'purge_block' \
             AND json_extract(purge.payload, '$.page_id') = ?1 \
             UNION ALL \
             SELECT descendant.value \
             FROM op_log purge, json_each(purge.payload, '$.descendants') descendant \
             WHERE purge.op_type = 'purge_block' \
             AND json_extract(purge.payload, '$.page_id') = ?1 \
         ) \
         SELECT ol.device_id, ol.seq, ol.op_type, ol.payload, ol.created_at, \
                ol.is_replicated AS \"is_replicated!: bool\", ol.is_undo AS \"is_undo!: bool\", \
                CASE WHEN ol.origin LIKE 'agent:%' THEN substr(ol.origin, 7) END AS \"agent?: String\" \
         FROM op_log ol \
         WHERE ( \
             ol.block_id IN (SELECT id FROM page_blocks) \
             OR ol.block_id IN (SELECT id FROM purged_blocks) \
             OR ( \
                 ol.op_type IN ('delete_attachment', 'rename_attachment') \
                 AND ( \
                     EXISTS ( \
                         SELECT 1 FROM attachments a \
                         WHERE a.id = json_extract(ol.payload, '$.attachment_id') \
                         AND a.block_id IN (SELECT id FROM page_blocks) \
                     ) \
                     OR ( \
                         ol.op_type = 'delete_attachment' \
                         AND EXISTS ( \
                             SELECT 1 FROM op_log src_add \
                             WHERE src_add.op_type = 'add_attachment' \
                             AND src_add.attachment_id = json_extract(ol.payload, '$.attachment_id') \
                             AND src_add.block_id IN (SELECT id FROM page_blocks) \
                         ) \
                     ) \
                 ) \
             ) \
         ) \
           AND (?2 IS NULL OR ol.op_type = ?2) \
           AND (?3 IS NULL OR ( \
                ol.created_at < ?4 \
                OR (ol.created_at = ?4 AND ol.seq < ?5) \
                OR (ol.created_at = ?4 AND ol.seq = ?5 AND ol.device_id < ?7))) \
         ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC \
         LIMIT ?6",
        page_id,           // ?1
        op_type_filter,    // ?2
        cursor_flag,       // ?3
        cursor_created_at, // ?4
        cursor_seq,        // ?5
        fetch_limit,       // ?6
        cursor_device_id,  // ?7
    )
    .fetch_all(pool)
    .await?;

    build_page_response(rows, page.limit, history_cursor)
}
