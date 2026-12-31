//! Shared subtree-cleanup helpers.
//!
//! Two SQL chains are needed by several block command handlers, and
//! hand-copied versions drift:
//!
//! * The **physical purge** chain (every `DELETE FROM <satellite>` for a
//!   subtree's block ids) serves `purge_block_inner`,
//!   `purge_all_deleted_inner` and `purge_blocks_by_ids_inner`; a new
//!   satellite table must reach all three.
//! * The **`page_id` + `space_id` rederive** CTE serves `move_ops.rs`,
//!   `crud.rs` restore, and the two reverse arms in `history.rs`; a copy
//!   that skips `space_id` leaves a moved / restored subtree reading stale
//!   space membership after an undo until the async `RebuildPageIds` chain
//!   lands.
//!
//! Every call site goes through [`rederive_page_and_space_ids`](agaric_store::block_descendants::rederive_page_and_space_ids),
//! so the complete (both-column) behaviour cannot drift, and
//! [`purge_subtree_tables`] gives the satellite-table list one home.
//!
//! Both helpers operate on a borrowed `&mut SqliteConnection` (obtained by
//! the callers via `&mut **tx` from their existing `CommandTx` /
//! `Transaction`). They open no transaction of their own — they run inside
//! the caller's IMMEDIATE tx, preserving the raw-write-tx convention.

use std::collections::HashMap;

use sqlx::SqliteConnection;

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::op::AddAttachmentPayload;

/// Run the full satellite-table purge chain for a subtree of `blocks`.
///
/// `member_subquery` is the SQL that yields the set of block ids to purge
/// (it is referenced by every per-table `DELETE … IN (<member_subquery>)`),
/// and `cte_prefix` is an optional `WITH RECURSIVE …` prefix that defines
/// the relation `member_subquery` selects from. `bind` is the single value
/// bound to the `?` / `?1` placeholder in `cte_prefix` (the seed block id,
/// or the JSON id array for the multi-root variant); pass `None` for the
/// "all soft-deleted" variant, whose member set carries no placeholder.
///
/// A block that a sync moved off a member page still names it in `page_id`
/// until the rebuild after that sync, so those are taken off first.
///
/// The tables: block_tags → block_tag_inherited → two block_properties
/// sweeps → block_links → agenda_cache → tags_cache → pages_cache →
/// attachments (those a live block's text still names are reported, see
/// [`PurgeSubtreeCounts::attachment_heirs`]) → block_drafts → fts_blocks →
/// page_aliases → projected_agenda_cache → blocks → a purged space's
/// property_definitions. FK checks must already be deferred by
/// the caller (`PRAGMA defer_foreign_keys = ON`) — the chain assumes it.
///
/// Returns a [`PurgeSubtreeCounts`]: how many `attachments` rows the chain
/// deleted (a hint the caller uses to decide whether a byte-reclamation GC
/// pass is worth enqueuing), the row count of the final `blocks` DELETE, and
/// the referrers whose index text the caller re-strips after its commit.
///
/// # Byte reclamation is NOT done here
///
/// This helper used to `SELECT fs_path FROM attachments WHERE block_id IN
/// (<member>)` before the DELETE and hand those paths back for a post-commit
/// `remove_file`. Since the content-hash dedup landed, N `attachments`
/// rows legitimately SHARE one canonical file (attachment ingest reuses
/// an existing `attachment_blobs.on_disk_path`, and
/// `backfill_attachment_blobs` repoints duplicate-hash rows onto one canonical
/// path at boot), so that unfiltered capture unlinked bytes surviving rows on
/// non-purged blocks still referenced — a live data-loss bug.
///
/// Bytes are therefore reclaimed exactly the way `delete_attachment_inner` and
/// the dedup branch of `add_attachment_with_bytes_inner` already reclaim them: by
/// `cleanup_orphaned_attachments`, which unlinks a walked file only when NO
/// `attachments` row references its path — its authoritative write-pool
/// membership re-check sits immediately before the `remove_file`, so the
/// decision cannot be invalidated across a commit boundary the way a
/// capture-inside-the-tx / unlink-after-commit scheme is (there, ANY
/// concurrent same-bytes ingest deduping onto the path in between silently
/// turns the unlink into data loss) — and then prunes any
/// `attachment_blobs` row whose `on_disk_path` is likewise unreferenced. The
/// callers enqueue that GC pass post-commit when `attachment_rows > 0`, so
/// reclamation stays prompt.
///
/// All SQL here is genuinely dynamic — the same chain is emitted against
/// three different membership shapes (single-root recursive CTE, multi-root
/// `json_each` CTE, and the flat `deleted_at IS NOT NULL` set) — so the
/// runtime `sqlx::query(...)` form is required; the macro form cannot take a
/// runtime-assembled query string.
pub async fn purge_subtree_tables(
    conn: &mut SqliteConnection,
    cte_prefix: &str,
    member_subquery: &str,
    bind: Option<&str>,
) -> Result<PurgeSubtreeCounts, AppError> {
    // dynamic-sql: #664 — the purge chain's three runtime membership shapes.
    let mut members = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(format!(
        "{cte_prefix}{member_subquery}"
    )));
    if let Some(b) = bind {
        members = members.bind(b.to_string());
    }
    let members = members.fetch_all(&mut *conn).await?;
    agaric_store::cache::take_page_ids_off(conn, &members).await?;

    // The store-owned satellite / derived-cache purge (block_tags,
    // block_tag_inherited, block_properties×2, block_links, agenda_cache,
    // tags_cache, pages_cache, fts_blocks, page_aliases, projected_agenda_cache)
    // lives behind the owning crate's
    // `agaric_store::cache::purge_block_satellite_caches`, threading the SAME
    // borrowed connection so the caller's IMMEDIATE tx is preserved. FK checks
    // remain deferred by the caller; `blocks` is deleted last (below).
    // Before the satellite purge deletes the `block_links` rows into it.
    let fts_referrers =
        agaric_store::cache::unresolve_links_into_purged(conn, cte_prefix, member_subquery, bind)
            .await?;
    agaric_store::cache::purge_block_satellite_caches(conn, cte_prefix, member_subquery, bind)
        .await?;

    // attachments (keyed on block_id) — app-owned, fs-backed satellite. Only
    // the ROWS go here: the bytes they point at may be shared with rows on
    // blocks outside the member set (#1993 dedup), so unlinking them is the
    // GC's refcount-aware job (see the doc comment above). The
    // rows-affected count is returned purely as a "was any attachment
    // involved?" hint so the caller can skip the GC enqueue on the common
    // attachment-free purge.
    // dynamic-sql: #664 — the purge chain's three runtime membership shapes.
    let mut deleted = sqlx::query_as::<_, DeletedAttachment>(sqlx::AssertSqlSafe(format!(
        "{cte_prefix}DELETE FROM attachments \
         WHERE block_id IN ({member_subquery}) \
         RETURNING id, mime_type, filename, size_bytes, fs_path, content_hash"
    )));
    if let Some(b) = bind {
        deleted = deleted.bind(b.to_string());
    }
    let deleted_attachments = deleted.fetch_all(&mut *conn).await?;
    let attachment_rows = deleted_attachments.len() as u64;

    // block_drafts (keyed on block_id) — device-local, never synced/snapshotted.
    exec(
        conn,
        bind,
        &format!(
            "{cte_prefix}DELETE FROM block_drafts \
             WHERE block_id IN ({member_subquery})"
        ),
    )
    .await?;

    // blocks themselves (keyed on id; deferred FK lets the single DELETE sweep
    // the whole subtree). The engine owns the `blocks`
    // projection, so the final delete lives behind
    // `agaric_engine::block_ops::delete_blocks_in_subtree`.
    agaric_engine::loro::projection::record_purged_groups(conn, cte_prefix, member_subquery, bind)
        .await?;
    let rows =
        agaric_engine::block_ops::delete_blocks_in_subtree(conn, cte_prefix, member_subquery, bind)
            .await?;
    agaric_engine::loro::projection::rank_purged_groups(conn).await?;
    agaric_engine::apply::property_defs::drop_defs_of_no_space(conn).await?;
    let attachment_heirs = attachment_heirs(conn, deleted_attachments).await?;

    Ok(PurgeSubtreeCounts {
        attachment_rows,
        attachment_heirs,
        blocks: rows,
        fts_referrers,
    })
}

/// Row counts produced by one [`purge_subtree_tables`] run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PurgeSubtreeCounts {
    /// `attachments` rows deleted for the member set. Non-zero means the
    /// purge may have orphaned bytes on disk, so the caller enqueues a
    /// `CleanupOrphanedAttachments` pass post-commit; zero means there is
    /// nothing for the GC to reclaim and the enqueue is skipped.
    ///
    /// Deliberately a COUNT, not the list of `fs_path`s: a path list would
    /// invite the caller to unlink it, which is exactly the data-loss
    /// bug (those paths may be shared with surviving rows).
    pub attachment_rows: u64,
    /// The deleted attachments a live block's text still names, each as the
    /// `add_attachment` that gives it to that block. The caller appends and
    /// applies them after the cascade, in its transaction.
    pub attachment_heirs: Vec<AddAttachmentPayload>,
    /// Rows affected by the final `blocks` DELETE — the purge's headline
    /// "how many blocks did this remove" count.
    pub blocks: u64,
    /// The live blocks left behind whose `((ref))` or `[[link]]` named a member
    /// ([`agaric_store::cache::unresolve_links_into_purged`]). The caller
    /// re-strips their `fts_blocks` rows once the purge commits.
    pub fts_referrers: Vec<String>,
}

/// A deleted `attachments` row: id, mime type, name, size, path, content hash.
type DeletedAttachment = (String, String, String, i64, String, Option<String>);

/// The attachments the cascade deleted that a live block's text still names
/// (`attachment:<id>`, a picture or a link), each as the `add_attachment` that
/// gives it to that block under the same id.
///
/// Read after the cascade, so the blocks left are the ones that can take a
/// file: the purge takes a live block under a deleted page too. The live block
/// with the lowest id gets it, so two devices that purge choose alike; a block
/// in the Trash does not count.
///
/// A purge that deleted no attachment reads nothing. Otherwise the live blocks
/// that name any attachment are read once, whatever the number deleted.
async fn attachment_heirs(
    conn: &mut SqliteConnection,
    deleted: Vec<DeletedAttachment>,
) -> Result<Vec<AddAttachmentPayload>, AppError> {
    if deleted.is_empty() {
        return Ok(Vec::new());
    }
    let namers = sqlx::query!(
        r#"SELECT id AS "id!", content AS "content!" FROM blocks
           WHERE deleted_at IS NULL AND instr(content, 'attachment:') > 0
           ORDER BY id"#
    )
    .fetch_all(conn)
    .await?;
    let mut heir_of: HashMap<&str, &str> = HashMap::new();
    for block in &namers {
        for named in block.content.split("attachment:").skip(1) {
            let id = named
                .split_once(|c: char| !c.is_ascii_alphanumeric())
                .map_or(named, |(id, _)| id);
            heir_of.entry(id).or_insert(&block.id);
        }
    }
    let heirs = deleted.into_iter().filter_map(
        |(id, mime_type, filename, size_bytes, fs_path, content_hash)| {
            let heir = heir_of.get(id.as_str())?;
            Some(AddAttachmentPayload {
                attachment_id: BlockId::from_trusted(&id),
                block_id: BlockId::from_trusted(heir),
                mime_type,
                filename,
                size_bytes,
                fs_path,
                content_hash,
            })
        },
    );
    Ok(heirs.collect())
}

/// Execute one dynamic `DELETE`, optionally binding a single placeholder.
async fn exec(conn: &mut SqliteConnection, bind: Option<&str>, sql: &str) -> Result<u64, AppError> {
    // dynamic-sql: #664 — one purge chain emitted against three runtime
    // membership shapes (single-root CTE / json_each CTE / flat
    // deleted-set); the macro form cannot take a runtime query string.
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
    if let Some(b) = bind {
        q = q.bind(b.to_string());
    }
    Ok(q.execute(conn).await?.rows_affected())
}

// `rederive_page_and_space_ids` is pure `blocks`-table SQL (recursive
// descendant CTEs with the depth-100 cap), so it lives in `agaric-store`
// beside the other block-descendant CTE helpers
// (`agaric_store::block_descendants`); call sites reference it there directly.
