// Shared test helpers for command tests
pub use crate::db::ReadPool;
use crate::db::init_pool;
use crate::materializer::Materializer;
use agaric_core::ulid::BlockId;
// kept (#2897): test-prelude re-export, now consumed through
// `tests/commands/prelude.rs` by the moved command suites (#4499 phase 0d).
pub use agaric_store::space::{SpaceId, SpaceScope};
use sqlx::SqlitePool;
use std::path::PathBuf;
use tempfile::TempDir;

// -- Deterministic test fixtures --

pub const DEV: &str = "test-device-001";
pub const FIXED_TS: i64 = 1_735_689_600_000; // 2025-01-01T00:00:00Z

/// Synthetic space ULID for tests that need to satisfy the Phase 7
/// space-scoped query path (e.g. `batch_resolve_inner`, `get_page_inner`)
/// without going through the full `bootstrap_spaces` flow. Tests that care
/// about real Personal/Work semantics should use the constants in
/// `crate::spaces` instead.
pub const TEST_SPACE_ID: &str = "01TESTSPACE000000000000001";

/// Second synthetic space ULID for cross-space tests that need
/// two distinct spaces in the same fixture (e.g. asserting a query
/// scoped to space A excludes blocks in space B).
pub const TEST_SPACE_B_ID: &str = "01TESTSPACE000000000000002";

// -- Helpers --

/// A Markdown list of `items` bullets, a hundred to a parent. Creating a block
/// costs more the more siblings it has, so a flat list of thousands takes
/// minutes where this takes seconds.
pub fn nested_bullets(items: usize) -> String {
    (0..items)
        .map(|i| format!("{}- line {i}\n", if i % 100 == 0 { "" } else { "  " }))
        .collect()
}

/// Wait for background materializer tasks to finish, those a full queue shed
/// included, so assertions see fully-consistent state.
pub async fn settle(mat: &Materializer) {
    mat.settle_background().await.unwrap();
    mat.assert_saved_engines_match_live().await;
}

/// Creates a temporary SQLite database with all migrations applied.
pub async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path: PathBuf = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

/// Insert a block directly into the blocks table (bypasses command layer).
///
/// SQL-review §5.3 — stamps `page_id` per the post-migration-0066
/// invariant: pages → self, non-pages → parent or self. Matches the
/// production `create_block_in_tx` cascade.
pub async fn insert_block(
    pool: &SqlitePool,
    id: &str,
    block_type: &str,
    content: &str,
    parent_id: Option<&str>,
    position: Option<i64>,
) {
    let page_id: Option<String> = if block_type == "page" {
        Some(id.to_string())
    } else {
        Some(parent_id.unwrap_or(id).to_string())
    };
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(block_type)
    .bind(content)
    .bind(parent_id)
    .bind(position)
    .bind(page_id)
    .execute(pool)
    .await
    .unwrap();
}

/// Insert the synthetic [`TEST_SPACE_ID`] block (idempotent). The
/// `block_properties.value_ref → blocks(id)` FK requires this row to
/// exist before any `assign_to_test_space` call lands. Tests that need
/// the full Personal/Work seed should call `bootstrap_spaces` instead.
pub async fn ensure_test_space(pool: &SqlitePool) {
    // SQL-review §5.3 — stamp `page_id = id` to match the
    // post-migration-0066 invariant.
    sqlx::query(
        "INSERT OR IGNORE INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', 'TestSpace', NULL, NULL, ?)",
    )
    .bind(TEST_SPACE_ID)
    .bind(TEST_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    // #708: register in the `spaces` table — `blocks.space_id` now
    // REFERENCES spaces(id) (migration 0089), so the assign helpers below
    // would otherwise fail FK 787. Production registers via the
    // `is_space = 'true'` property write → 0089 trigger.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(TEST_SPACE_ID)
        .execute(pool)
        .await
        .unwrap();
}

/// Stamp `is_space = 'true'` on `space_id` so the block
/// satisfies `import_markdown_inner` / `create_page_in_space_inner`'s
/// upfront space-validity check (which requires the target to carry
/// `is_space = 'true'`). Idempotent (`INSERT OR IGNORE`). Caller must
/// have seeded the underlying block via `ensure_test_space` /
/// `ensure_test_space_b` first.
pub async fn mark_block_as_space(pool: &SqlitePool, space_id: &str) {
    sqlx::query(
        "INSERT OR IGNORE INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'is_space', 'true')",
    )
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
}

/// Give [`TEST_SPACE_ID`] the default property definitions, as
/// `create_space` gives a new space (#5841). Definitions are ops, applied
/// through a materializer of the helper's own.
pub async fn ensure_test_space_with_defs(pool: &SqlitePool) {
    let saved = delta_head(pool).await;
    let mat = Materializer::new(pool.clone());
    let mut tx = crate::db::CommandTx::begin_immediate(pool, "ensure_test_space_with_defs")
        .await
        .unwrap();
    tx.arm_engine_rollback(mat.loro_state());
    crate::commands::seed_default_property_defs_in_tx(
        &mut tx,
        mat.loro_state(),
        DEV,
        TEST_SPACE_ID,
    )
    .await
    .unwrap();
    tx.commit_and_dispatch(&mat).await.unwrap();
    mat.shutdown();
    discard_deltas_after(pool, saved).await;
}

/// The newest `loro_doc_delta` id, for [`discard_deltas_after`].
async fn delta_head(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM loro_doc_delta")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Delete the deltas saved after `head`: a helper that writes through a
/// materializer of its own writes engines the caller's materializer does not
/// hold, so its deltas describe none of the caller's (#6521).
async fn discard_deltas_after(pool: &SqlitePool, head: i64) {
    sqlx::query("DELETE FROM loro_doc_delta WHERE id > ?")
        .bind(head)
        .execute(pool)
        .await
        .unwrap();
}

/// `create_property_def_inner` in [`TEST_SPACE_ID`]. Definitions are per
/// space (#5841), so they type the values of that space's blocks only
/// (`assign_all_to_test_space`). The definition is an op, applied through a
/// materializer of the helper's own.
pub async fn create_test_property_def(
    pool: &SqlitePool,
    key: String,
    value_type: String,
    options: Option<String>,
) -> Result<crate::commands::PropertyDefinition, agaric_core::error::AppError> {
    let saved = delta_head(pool).await;
    let mat = Materializer::new(pool.clone());
    let created = crate::commands::create_property_def_inner(
        pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        key,
        value_type,
        options,
    )
    .await;
    mat.shutdown();
    discard_deltas_after(pool, saved).await;
    created
}

/// Assign a block to [`TEST_SPACE_ID`] by stamping the denormalized
/// `blocks.space_id` column directly. Bypasses `set_property_in_tx`
/// intentionally — the query layer reads `blocks.space_id` regardless of
/// how it got set.
pub async fn assign_to_test_space(pool: &SqlitePool, block_id: &str) {
    ensure_test_space(pool).await;
    // #533: stamp the denormalized `blocks.space_id` column the way the
    // materializer would. Space membership covers the block itself
    // (`id = ?`, e.g. a top-level content block whose `page_id` is NULL)
    // AND every block whose owning page is `block_id` (`page_id = ?`,
    // covering a page's descendants; a page carries `page_id = id` so it
    // is included by either arm). Matches the `id = ? OR page_id = ?`
    // grouping `set_property_in_tx`/`project_set_property_to_sql` use.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(TEST_SPACE_ID)
        .bind(block_id)
        .bind(block_id)
        .execute(pool)
        .await
        .unwrap();
    sync_pages_cache_space(pool, Some(block_id)).await;
}

/// The `pages_cache` half of a raw space stamp: production's `space` op
/// moves a page's cache row with the page, in the same transaction (#5371).
/// `None` syncs every row. Two statements, because `?1 IS NULL OR page_id =
/// ?1` cannot use the key: each seeded page then scanned the whole cache.
async fn sync_pages_cache_space(pool: &SqlitePool, page_id: Option<&str>) {
    let query = match page_id {
        Some(id) => sqlx::query(
            "UPDATE pages_cache \
                SET space_id = (SELECT b.space_id FROM blocks b WHERE b.id = pages_cache.page_id) \
              WHERE page_id = ?",
        )
        .bind(id),
        None => sqlx::query(
            "UPDATE pages_cache \
                SET space_id = (SELECT b.space_id FROM blocks b WHERE b.id = pages_cache.page_id)",
        ),
    };
    query.execute(pool).await.unwrap();
}

/// Variant of [`ensure_test_space`] that seeds the
/// [`TEST_SPACE_B_ID`] block. Idempotent. Used by cross-space tests
/// that need two distinct spaces in the same fixture.
pub async fn ensure_test_space_b(pool: &SqlitePool) {
    // SQL-review §5.3 — see `ensure_test_space`.
    sqlx::query(
        "INSERT OR IGNORE INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', 'TestSpaceB', NULL, NULL, ?)",
    )
    .bind(TEST_SPACE_B_ID)
    .bind(TEST_SPACE_B_ID)
    .execute(pool)
    .await
    .unwrap();
    // #708: register in the `spaces` table — see `ensure_test_space`.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(TEST_SPACE_B_ID)
        .execute(pool)
        .await
        .unwrap();
}

/// Assign `block_id` to an arbitrary space ULID. Used by
/// cross-space tests so the same helper drives both the A and B
/// branches. Caller must seed the space block separately
/// (`ensure_test_space` / `ensure_test_space_b`) so the FK on
/// `blocks.space_id → blocks(id)` is satisfied.
pub async fn assign_to_space(pool: &SqlitePool, block_id: &str, space_id: &str) {
    // #533: stamp the denormalized `blocks.space_id` column (see
    // `assign_to_test_space`) — cover the block itself AND its page
    // descendants via the `id = ? OR page_id = ?` grouping.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(space_id)
        .bind(block_id)
        .bind(block_id)
        .execute(pool)
        .await
        .unwrap();
    sync_pages_cache_space(pool, Some(block_id)).await;
}

/// Bulk-assign every block currently in the DB (excluding the
/// space block itself and any block already in a space) to
/// [`TEST_SPACE_ID`]. Use this at the end of a test's seed phase so the
/// Hard-filter paths (`list_blocks_inner`, `search_blocks_inner`)
/// return everything the test set up.
///
/// Phase 2 (#533): space membership is the `blocks.space_id` column (the
/// sole source of truth; the `block_properties(key='space')` row was
/// retired in migration 0087). Idempotent — the `space_id IS NULL` guard
/// skips blocks already assigned to ANY space, so blocks stamped via the
/// command path (`set_property_in_tx`) OR explicitly placed in
/// `TEST_SPACE_B_ID` by cross-space tests keep their space.
pub async fn assign_all_to_test_space(pool: &SqlitePool) {
    ensure_test_space(pool).await;
    // SQL-review §5.3 — first stamp `page_id = id` on every block that
    // still has NULL page_id (e.g. top-level non-page blocks created
    // via `create_block_inner`, which leaves `page_id = NULL` for
    // `block_type != 'page'`). The post-migration `b.page_id IN (...)`
    // filter needs a non-NULL page_id; pre-§5.3 the COALESCE fallback
    // resolved to `b.id` implicitly.
    sqlx::query("UPDATE blocks SET page_id = id WHERE page_id IS NULL")
        .execute(pool)
        .await
        .unwrap();
    // #533: stamp the `blocks.space_id` column directly. Only blocks with
    // a NULL `space_id` are touched, so any block already in a space
    // (command-path creates, cross-space pre-assignments) is preserved.
    sqlx::query(
        "UPDATE blocks SET space_id = ? \
         WHERE space_id IS NULL AND id <> ?",
    )
    .bind(TEST_SPACE_ID)
    .bind(TEST_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    sync_pages_cache_space(pool, None).await;
}

/// A page in [`TEST_SPACE_ID`], made through the commands so the engine holds
/// the tree the SQL does and creates under it take the engine path.
pub async fn space_page(pool: &SqlitePool, mat: &Materializer) -> BlockId {
    ensure_test_space(pool).await;
    mark_block_as_space(pool, TEST_SPACE_ID).await;
    crate::commands::create_page_in_space_inner(
        pool,
        DEV,
        mat,
        None,
        "Appends".into(),
        TEST_SPACE_ID.into(),
    )
    .await
    .unwrap()
}

/// A content block appended under `parent`: no index, the way the editor,
/// templates, paste and the MCP `append_block` create.
pub async fn append_child(
    pool: &SqlitePool,
    mat: &Materializer,
    parent: &BlockId,
    content: &str,
) -> BlockId {
    crate::commands::create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        content.into(),
        Some(parent.clone()),
        None,
    )
    .await
    .unwrap()
    .id
}

/// The newest local forward `op_type` op on `entity_id` (a block id, or an
/// attachment id for the attachment ops whose row carries no block): the
/// explicit target a test hands to `undo_op_inner`.
pub async fn newest_op_ref(
    pool: &SqlitePool,
    op_type: &str,
    entity_id: &str,
) -> agaric_store::op::OpRef {
    let (device_id, seq): (String, i64) = sqlx::query_as(
        "SELECT device_id, seq FROM op_log \
         WHERE op_type = ?1 AND (block_id = ?2 OR attachment_id = ?2) \
           AND is_undo = 0 AND is_replicated = 0 \
         ORDER BY created_at DESC, seq DESC, device_id DESC LIMIT 1",
    )
    .bind(op_type)
    .bind(entity_id)
    .fetch_optional(pool)
    .await
    .unwrap()
    .unwrap_or_else(|| panic!("no local {op_type} op on {entity_id}"));
    agaric_store::op::OpRef { device_id, seq }
}

/// `parent`'s live children in sibling order.
pub async fn live_children(pool: &SqlitePool, parent: &BlockId) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, id",
    )
    .bind(parent.as_str())
    .fetch_all(pool)
    .await
    .unwrap()
}
