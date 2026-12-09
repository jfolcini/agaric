use super::common::*;
use agaric_core::ulid::BlockId;
use agaric_lib::soft_delete;
use agaric_store::op_log;

// ======================================================================
// restore_all_deleted_inner — happy paths
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_all_deleted_restores_all_soft_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 3 blocks, soft-delete 2
    insert_block(&pool, "RA_DEL1", "content", "deleted one", None, Some(1)).await;
    insert_block(&pool, "RA_DEL2", "content", "deleted two", None, Some(2)).await;
    insert_block(&pool, "RA_ALIVE", "content", "alive", None, Some(3)).await;

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RA_DEL1")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RA_DEL2")
        .await
        .unwrap();

    let resp = restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();

    assert_eq!(resp.affected_count, 2, "two blocks should be restored");

    // Both should be alive now
    let row1 = get_block_inner(&pool, "RA_DEL1".into()).await.unwrap();
    assert!(
        row1.deleted_at.is_none(),
        "RA_DEL1 must have deleted_at cleared after restore"
    );
    let row2 = get_block_inner(&pool, "RA_DEL2".into()).await.unwrap();
    assert!(
        row2.deleted_at.is_none(),
        "RA_DEL2 must have deleted_at cleared after restore"
    );

    // Third block still alive and unaffected
    let row3 = get_block_inner(&pool, "RA_ALIVE".into()).await.unwrap();
    assert!(row3.deleted_at.is_none(), "RA_ALIVE must remain alive");

    // Op log should have 2 restore_block entries
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(ops.len(), 2, "2 restore_block ops must be logged");
    for op in &ops {
        assert_eq!(op.op_type, "restore_block", "op_type must be restore_block");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_all_deleted_empty_trash_returns_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create a block but don't delete it
    insert_block(&pool, "RA_NODEL", "content", "not deleted", None, Some(1)).await;

    let resp = restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(
        resp.affected_count, 0,
        "with no deleted blocks, affected_count must be 0"
    );

    // No ops logged
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert!(ops.is_empty(), "no ops should be logged for empty trash");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_all_deleted_handles_cascade_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create parent + child, cascade-delete parent (both get same deleted_at)
    insert_block(&pool, "RA_PAR", "page", "parent", None, Some(1)).await;
    insert_block(&pool, "RA_CHD", "content", "child", Some("RA_PAR"), Some(1)).await;

    let (ts, count) = soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RA_PAR")
        .await
        .unwrap();
    assert_eq!(count, 2, "cascade must delete parent + child");

    // Verify both have same deleted_at
    let par_row = get_block_inner(&pool, "RA_PAR".into()).await.unwrap();
    let chd_row = get_block_inner(&pool, "RA_CHD".into()).await.unwrap();
    assert_eq!(par_row.deleted_at, Some(ts));
    assert_eq!(chd_row.deleted_at, Some(ts));

    let resp = restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 2, "both blocks should be restored");

    // Only 1 root op in op_log (child has same deleted_at as parent)
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        ops.len(),
        1,
        "only 1 root op should be logged for cascade-deleted pair"
    );
    assert!(
        ops[0].payload.contains("RA_PAR"),
        "the root op should reference the parent block"
    );

    // Both blocks are alive
    let par = get_block_inner(&pool, "RA_PAR".into()).await.unwrap();
    let chd = get_block_inner(&pool, "RA_CHD".into()).await.unwrap();
    assert!(par.deleted_at.is_none(), "parent must be restored");
    assert!(chd.deleted_at.is_none(), "child must be restored");
}

/// `restore_all_deleted_inner` must refresh the
/// denormalised `page_id` column synchronously inside its own tx,
/// mirroring the page_id refresh in `restore_block_inner`
/// (`commands/blocks/crud.rs:1028-1099`). Pre-fix, the column was only
/// rewritten by the async `RebuildPageIds` materializer task, leaving
/// an observable staleness window after the bulk-restore tx
/// committed.
///
/// Scenario:
///
/// 1. Build a tree under `page_a`: `page_a → leaf`. Initial
///    `leaf.page_id = page_a`.
/// 2. Move `leaf` under `page_b` so `leaf.page_id = page_b`.
/// 3. Soft-delete `leaf` individually.
/// 4. Shut the materialiser down so the async `RebuildPageIds` task
///    cannot mask the sync-update behaviour we are testing.
/// 5. Call `restore_all_deleted_inner`. With the fix this
///    synchronously rewrites `leaf.page_id = page_b` inside the
///    restore tx. Without the fix, the sync path would not touch
///    page_id at all; with the materialiser blocked there is no
///    catch-up path.
///
/// The mirror precondition (`leaf.page_id = page_b` after the move)
/// is what makes the assertion meaningful: we are checking that
/// `restore_all_deleted_inner` recomputes page_id from the current
/// tree shape rather than leaving whatever was on disk before the
/// soft-delete.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_all_deleted_synchronously_refreshes_page_id() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Two pages.
    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "Page A".into(), None, None)
        .await
        .unwrap();
    let page_b = create_block_inner(&pool, DEV, &mat, "page".into(), "Page B".into(), None, None)
        .await
        .unwrap();

    // Leaf block under page_a. Initial page_id = page_a.
    let leaf = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "leaf".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        leaf.page_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(page_a.id.as_str()),
        "sanity: leaf starts under page_a"
    );

    // Move leaf to page_b — leaf.page_id is now page_b (sync update
    // by move_block_inner's page_id refresh).
    move_block_inner(
        &pool,
        DEV,
        &mat,
        leaf.id.clone(),
        Some(page_b.id.clone()),
        1,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let leaf_page_after_move: Option<String> =
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(&leaf.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        leaf_page_after_move.as_deref(),
        Some(page_b.id.as_str()),
        "sanity: leaf.page_id flips to page_b after move"
    );

    // Soft-delete the leaf individually.
    delete_block_inner(&pool, DEV, &mat, leaf.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // Shut the materialiser down so async RebuildPageIds cannot
    // Catch up — only the sync fix can produce the
    // expected post-state.
    mat.shutdown();

    // Bulk-restore the trash.
    let resp = restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 1, "exactly one block restored");

    let leaf_page_after_restore: Option<String> =
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(&leaf.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        leaf_page_after_restore.as_deref(),
        Some(page_b.id.as_str()),
        "restore_all_deleted_inner must synchronously \
         refresh page_id to the current ancestor (page_b), NOT the \
         pre-move page_a"
    );
}

// ======================================================================
// purge_all_deleted_inner — happy paths
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_removes_all_soft_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 3 blocks, soft-delete 2
    insert_block(&pool, "PA_DEL1", "content", "doomed one", None, Some(1)).await;
    insert_block(&pool, "PA_DEL2", "content", "doomed two", None, Some(2)).await;
    insert_block(&pool, "PA_ALIVE", "content", "alive", None, Some(3)).await;

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA_DEL1")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA_DEL2")
        .await
        .unwrap();

    let resp = purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 2, "two blocks should be purged");

    // Purged blocks are physically gone
    let exists1 = sqlx::query_scalar!("SELECT id FROM blocks WHERE id = ?", "PA_DEL1")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(exists1.is_none(), "PA_DEL1 must be physically removed");

    let exists2 = sqlx::query_scalar!("SELECT id FROM blocks WHERE id = ?", "PA_DEL2")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(exists2.is_none(), "PA_DEL2 must be physically removed");

    // Third block still exists
    let alive = get_block_inner(&pool, "PA_ALIVE".into()).await.unwrap();
    assert!(alive.deleted_at.is_none(), "PA_ALIVE must remain alive");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_empty_trash_returns_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create a block but don't delete it
    insert_block(&pool, "PA_NODEL", "content", "not deleted", None, Some(1)).await;

    let resp = purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(
        resp.affected_count, 0,
        "with no deleted blocks, affected_count must be 0"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_cleans_dependent_tables() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create block with tags, properties, links
    insert_block(&pool, "PA_REL", "content", "has relations", None, Some(1)).await;
    insert_block(&pool, "PA_TAG", "tag", "my-tag", None, None).await;
    insert_block(&pool, "PA_TGT", "content", "link target", None, Some(2)).await;

    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind("PA_REL")
        .bind("PA_TAG")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind("PA_REL")
        .bind("effort")
        .bind("high")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind("PA_REL")
        .bind("PA_TGT")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
        .bind("PA_REL")
        .bind("old-name")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO projected_agenda_cache (block_id, projected_date, source) VALUES (?, ?, ?)",
    )
    .bind("PA_REL")
    .bind("2024-12-26")
    .bind("due_date")
    .execute(&pool)
    .await
    .unwrap();

    // Soft-delete both the block with relations and the tag
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA_REL")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA_TAG")
        .await
        .unwrap();

    purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();

    // Verify all dependent rows are gone
    let tags: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = ?",
        "PA_REL"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tags, 0, "block_tags must be purged");

    let props: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ?",
        "PA_REL"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(props, 0, "block_properties must be purged");

    let links: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_links WHERE source_id = ?",
        "PA_REL"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(links, 0, "block_links must be purged");

    // Use the non-macro `query_scalar` form for these two so we don't have
    // to add new variations to the sqlx offline cache.
    let aliases: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM page_aliases WHERE page_id = ?")
        .bind("PA_REL")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(aliases, 0, "page_aliases must be purged");

    let projected: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM projected_agenda_cache WHERE block_id = ?")
            .bind("PA_REL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(projected, 0, "projected_agenda_cache must be purged");

    // PA_TGT (link target, not deleted) should still exist
    let tgt = get_block_inner(&pool, "PA_TGT".into()).await.unwrap();
    assert!(tgt.deleted_at.is_none(), "PA_TGT must remain alive");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_preserves_non_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 5 blocks, soft-delete 3, leave 2 alive
    insert_block(&pool, "PA5_DEL1", "content", "doomed 1", None, Some(1)).await;
    insert_block(&pool, "PA5_DEL2", "content", "doomed 2", None, Some(2)).await;
    insert_block(&pool, "PA5_DEL3", "content", "doomed 3", None, Some(3)).await;
    insert_block(&pool, "PA5_LIVE1", "content", "alive 1", None, Some(4)).await;
    insert_block(&pool, "PA5_LIVE2", "content", "alive 2", None, Some(5)).await;

    // Add a property on one of the alive blocks
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind("PA5_LIVE1")
        .bind("status")
        .bind("active")
        .execute(&pool)
        .await
        .unwrap();

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA5_DEL1")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA5_DEL2")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PA5_DEL3")
        .await
        .unwrap();

    let resp = purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 3, "3 deleted blocks should be purged");

    // 2 alive blocks still exist
    let live1 = get_block_inner(&pool, "PA5_LIVE1".into()).await.unwrap();
    assert!(live1.deleted_at.is_none(), "PA5_LIVE1 must remain alive");
    let live2 = get_block_inner(&pool, "PA5_LIVE2".into()).await.unwrap();
    assert!(live2.deleted_at.is_none(), "PA5_LIVE2 must remain alive");

    // Properties on alive blocks are intact
    let props: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ?",
        "PA5_LIVE1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        props, 1,
        "properties on alive blocks must be preserved after purge"
    );

    // Total block count should be exactly 2
    let total: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 2, "only the 2 alive blocks should remain");
}

// ======================================================================
// Roots-only trash listing + descendant counts round-trip
// ======================================================================

/// After cascade_soft_delete on a page with children, `list_trash_inner`
/// returns only the root. Restoring that root brings the descendants back
/// too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_trash_with_cascade_deleted_page_returns_only_root_and_restores_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    insert_block(&pool, "UX243_PG", "page", "page with kids", None, Some(1)).await;
    insert_block(
        &pool,
        "UX243_C1",
        "content",
        "c1",
        Some("UX243_PG"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "UX243_C2",
        "content",
        "c2",
        Some("UX243_PG"),
        Some(2),
    )
    .await;

    let (_ts, count) = soft_delete::cascade_soft_delete(&pool, &mat, DEV, "UX243_PG")
        .await
        .unwrap();
    assert_eq!(count, 3, "cascade must delete page + 2 children");

    // Trash view returns only the root page.
    assign_all_to_test_space(&pool).await;
    let trash = list_trash_inner(&pool, None, Some(10), TEST_SPACE_ID.into())
        .await
        .unwrap();
    assert_eq!(
        trash.items.len(),
        1,
        "only the root page must appear in trash"
    );
    assert_eq!(trash.items[0].id, "UX243_PG");

    // Descendant counts helper reports +2 for the root.
    let counts = trash_descendant_counts_inner(&pool, vec!["UX243_PG".to_string()])
        .await
        .unwrap();
    assert_eq!(
        counts.get("UX243_PG").copied(),
        Some(2),
        "root must report 2 descendants, got {counts:?}"
    );

    // Restoring via the root brings descendants back.
    let root = get_block_inner(&pool, "UX243_PG".into()).await.unwrap();
    let deleted_at_ref = root.deleted_at.expect("root has deleted_at timestamp");
    let resp = restore_block_inner(&pool, DEV, &mat, "UX243_PG".into(), deleted_at_ref)
        .await
        .unwrap();
    assert_eq!(
        resp.restored_count, 3,
        "restore via root must cascade to descendants"
    );

    let pg = get_block_inner(&pool, "UX243_PG".into()).await.unwrap();
    let c1 = get_block_inner(&pool, "UX243_C1".into()).await.unwrap();
    let c2 = get_block_inner(&pool, "UX243_C2".into()).await.unwrap();
    assert!(pg.deleted_at.is_none(), "page must be alive");
    assert!(c1.deleted_at.is_none(), "child 1 must be alive");
    assert!(c2.deleted_at.is_none(), "child 2 must be alive");

    // Trash is now empty.
    let trash2 = list_trash_inner(&pool, None, Some(10), TEST_SPACE_ID.into())
        .await
        .unwrap();
    assert!(
        trash2.items.is_empty(),
        "trash must be empty after restore, got {:?}",
        trash2.items
    );
}

/// Purging the root via `purge_block` from the roots-only trash list
/// removes both the root and its descendants from the blocks table.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_root_from_trash_removes_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    insert_block(&pool, "UX243_PP", "page", "doomed", None, Some(1)).await;
    insert_block(
        &pool,
        "UX243_D1",
        "content",
        "d1",
        Some("UX243_PP"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "UX243_D2",
        "content",
        "d2",
        Some("UX243_PP"),
        Some(2),
    )
    .await;

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "UX243_PP")
        .await
        .unwrap();

    // Roots-only list returns just the root.
    assign_all_to_test_space(&pool).await;
    let trash = list_trash_inner(&pool, None, Some(10), TEST_SPACE_ID.into())
        .await
        .unwrap();
    assert_eq!(trash.items.len(), 1);
    assert_eq!(trash.items[0].id, "UX243_PP");

    let resp = purge_block_inner(&pool, DEV, &mat, "UX243_PP".into())
        .await
        .unwrap();
    assert_eq!(
        resp.purged_count, 3,
        "purge via root must remove all 3 (root + 2 descendants)"
    );

    // Neither the root nor the descendants physically remain.
    for id in ["UX243_PP", "UX243_D1", "UX243_D2"] {
        let exists = sqlx::query_scalar!("SELECT id FROM blocks WHERE id = ?", id)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(
            exists.is_none(),
            "{id} must be physically removed after purge"
        );
    }
}

// Regression: the bulk purge path previously left orphan
// `block_tag_inherited` rows whose `tag_id` column pointed at a
// soft-deleted tag, causing an FK violation (SQLITE_CONSTRAINT_FOREIGNKEY
// / 787) when the tag was about to be physically removed. Seed a live
// page + live child + now-deleted tag with an inheritance row keyed on
// the deleted tag's id and confirm the purge succeeds cleanly.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_succeeds_when_tag_is_deleted_but_still_inherited_by_live_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Alive page P, alive tag T (child of P), alive child C (also under P).
    insert_block(&pool, "BUG46_P", "page", "parent page", None, Some(1)).await;
    insert_block(&pool, "BUG46_T", "tag", "my-tag", Some("BUG46_P"), None).await;
    insert_block(
        &pool,
        "BUG46_C",
        "content",
        "child block",
        Some("BUG46_P"),
        Some(2),
    )
    .await;

    // Materialized inheritance row: C inherits tag T from ancestor P.
    // (Schema requires non-null block_id, tag_id, inherited_from; each
    // points at a real row in `blocks`.)
    sqlx::query(
        "INSERT INTO block_tag_inherited (block_id, tag_id, inherited_from) VALUES (?, ?, ?)",
    )
    .bind("BUG46_C")
    .bind("BUG46_T")
    .bind("BUG46_P")
    .execute(&pool)
    .await
    .unwrap();

    // Soft-delete ONLY the tag — P and C stay alive.
    let (_ts, cnt) = soft_delete::cascade_soft_delete(&pool, &mat, DEV, "BUG46_T")
        .await
        .unwrap();
    assert_eq!(cnt, 1, "only the tag should be soft-deleted");

    // Purge the trash. Before the fix this failed with FK violation 787
    // because `block_tag_inherited.tag_id` still referenced BUG46_T while
    // the DELETE FROM blocks tried to remove it.
    let resp = purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(
        resp.affected_count, 1,
        "exactly one block (the tag) should be purged"
    );

    // P and C remain alive.
    let page = get_block_inner(&pool, "BUG46_P".into()).await.unwrap();
    assert!(page.deleted_at.is_none(), "BUG46_P must remain alive");
    let child = get_block_inner(&pool, "BUG46_C".into()).await.unwrap();
    assert!(child.deleted_at.is_none(), "BUG46_C must remain alive");

    // Zero `block_tag_inherited` rows reference BUG46_T in any column.
    let refs: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_tag_inherited \
         WHERE block_id = ? OR tag_id = ? OR inherited_from = ?",
        "BUG46_T",
        "BUG46_T",
        "BUG46_T",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        refs, 0,
        "no block_tag_inherited row may reference the purged tag in any column"
    );

    // And the tag row is physically gone from `blocks`.
    let exists = sqlx::query_scalar!("SELECT id FROM blocks WHERE id = ?", "BUG46_T")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(exists.is_none(), "BUG46_T must be physically removed");
}

// ======================================================================
// C3 (#345) — batch restore must restore only the root's exact cohort,
// not "any tombstoned descendant".
// ======================================================================

/// Sequence: `delete child@T1` (child becomes its own cascade root), then
/// `delete parent@T2` (cascade-deletes parent + its OTHER descendants, but
/// skips the already-deleted child, which keeps `deleted_at = T1`).
///
/// Batch-restoring the parent must un-delete ONLY the T2 cohort. The child
/// trashed independently at T1 must stay trashed — and the emitted
/// `RestoreBlock(deleted_at_ref=T2)` op must reference exactly the cohort a
/// peer's replay (or the single-row `restore_block_inner` path) would
/// restore. The pre-fix batch UPDATE used `AND deleted_at IS NOT NULL`,
/// which over-restored the T1 child and diverged from the emitted op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_restore_restores_only_root_cohort_not_unrelated_trashed_child() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // parent / child(deleted independently first) / sibling(deleted with parent)
    insert_block(&pool, "C3_PAR", "page", "parent", None, Some(1)).await;
    insert_block(
        &pool,
        "C3_CHD",
        "content",
        "child T1",
        Some("C3_PAR"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "C3_SIB",
        "content",
        "sibling T2",
        Some("C3_PAR"),
        Some(2),
    )
    .await;

    // 1) delete the child as its own root (T1). Production path: writes a
    //    `delete_block` op with created_at == the child's deleted_at.
    delete_block_inner(&pool, DEV, &mat, "C3_CHD".into())
        .await
        .unwrap();
    let child_t1 = get_block_inner(&pool, "C3_CHD".into())
        .await
        .unwrap()
        .deleted_at
        .expect("child must be soft-deleted at T1");

    // 2) delete the parent (T2). Cascade marks parent + sibling but SKIPS
    //    the already-deleted child (cascade filters deleted_at IS NULL), so
    //    the child keeps deleted_at = T1.
    delete_block_inner(&pool, DEV, &mat, "C3_PAR".into())
        .await
        .unwrap();
    let parent_t2 = get_block_inner(&pool, "C3_PAR".into())
        .await
        .unwrap()
        .deleted_at
        .expect("parent must be soft-deleted at T2");
    assert_ne!(
        child_t1, parent_t2,
        "child (T1) and parent (T2) must have distinct deleted_at"
    );
    // Child still carries its own T1 tombstone (cascade did not touch it).
    let chd_after_parent_delete = get_block_inner(&pool, "C3_CHD".into())
        .await
        .unwrap()
        .deleted_at;
    assert_eq!(
        chd_after_parent_delete,
        Some(child_t1),
        "child must retain its T1 tombstone after the parent's T2 cascade"
    );

    // 3) batch-restore the parent only.
    let resp = restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![BlockId::from_trusted("C3_PAR")])
        .await
        .unwrap();

    // Parent + sibling (T2 cohort) restored; the T1 child is NOT.
    assert_eq!(
        resp.affected_count, 2,
        "only the T2 cohort (parent + sibling) must be restored, not the T1 child"
    );
    let par = get_block_inner(&pool, "C3_PAR".into()).await.unwrap();
    let sib = get_block_inner(&pool, "C3_SIB".into()).await.unwrap();
    let chd = get_block_inner(&pool, "C3_CHD".into()).await.unwrap();
    assert!(par.deleted_at.is_none(), "parent must be restored");
    assert!(sib.deleted_at.is_none(), "sibling must be restored");
    assert_eq!(
        chd.deleted_at,
        Some(child_t1),
        "the independently-trashed T1 child MUST stay trashed (C3 over-restore bug)"
    );

    // 4) the emitted RestoreBlock op must carry the parent's T2 timestamp —
    //    the exact cohort the single-row restore_block_inner path would use.
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let restore_ops: Vec<_> = ops
        .iter()
        .filter(|o| o.op_type == "restore_block")
        .collect();
    assert_eq!(
        restore_ops.len(),
        1,
        "exactly one restore_block op (for the single restored root)"
    );
    assert!(
        restore_ops[0].payload.contains("C3_PAR"),
        "restore op must reference the parent root"
    );
    assert!(
        restore_ops[0].payload.contains(&format!("{parent_t2}")),
        "restore op's deleted_at_ref must be the parent's T2 timestamp ({parent_t2}); \
         payload = {}",
        restore_ops[0].payload
    );
}

/// #1884 — live-orphan regression (command path). Delete a CHILD as its own
/// trash root (T1), then delete its PARENT (T2; the cascade SKIPS the
/// already-deleted child). Restoring the CHILD via `restore_block_inner` must
/// also restore the soft-deleted PARENT — the contiguous tombstoned ancestor
/// chain up to the nearest live ancestor — so the child reattaches to a LIVE
/// parent instead of becoming a live orphan (absent from BOTH the tree, since
/// `list_children` filters `deleted_at IS NULL`, AND trash).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_child_under_deleted_parent_restores_parent_chain() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    insert_block(&pool, "O1_PG", "page", "page", None, Some(1)).await;
    insert_block(&pool, "O1_PAR", "content", "parent", Some("O1_PG"), Some(1)).await;
    insert_block(&pool, "O1_CHD", "content", "child", Some("O1_PAR"), Some(1)).await;

    // Tag the PAGE so the PARENT (and CHILD) inherit it. The parent's own
    // `block_tag_inherited` row is swept when the parent is soft-deleted
    // (`remove_subtree_inherited`); the restore must recompute inheritance
    // rooted at the restored ancestor, not just the child, or the restored
    // parent comes back missing its inherited tag (#1884 convergence guard).
    insert_block(&pool, "O1_TAG", "tag", "page-tag", None, None).await;
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind("O1_PG")
        .bind("O1_TAG")
        .execute(&pool)
        .await
        .unwrap();
    {
        let mut conn = pool.acquire().await.unwrap();
        agaric_store::tag_inheritance::recompute_subtree_inheritance(&mut conn, "O1_PG")
            .await
            .unwrap();
    }

    // 1) delete the CHILD as its own root (T1).
    delete_block_inner(&pool, DEV, &mat, "O1_CHD".into())
        .await
        .unwrap();
    let child_t1 = get_block_inner(&pool, "O1_CHD".into())
        .await
        .unwrap()
        .deleted_at
        .expect("child must be soft-deleted at T1");

    // 2) delete the PARENT (T2). Cascade marks parent + page-subtree but SKIPS
    //    the already-deleted child (filters deleted_at IS NULL), so the child
    //    keeps deleted_at = T1.
    delete_block_inner(&pool, DEV, &mat, "O1_PAR".into())
        .await
        .unwrap();
    let chd_after = get_block_inner(&pool, "O1_CHD".into())
        .await
        .unwrap()
        .deleted_at;
    assert_eq!(
        chd_after,
        Some(child_t1),
        "child must retain its own T1 tombstone after the parent's T2 cascade"
    );
    assert!(
        get_block_inner(&pool, "O1_PAR".into())
            .await
            .unwrap()
            .deleted_at
            .is_some(),
        "parent must be soft-deleted before the restore"
    );

    // 3) restore the CHILD via the single-row command path with its OWN T1
    //    cohort ref. The fix must walk UP and restore the deleted parent too.
    restore_block_inner(&pool, DEV, &mat, "O1_CHD".into(), child_t1)
        .await
        .unwrap();
    settle(&mat).await;

    // SETTLED state: child AND parent both LIVE; child reachable under a live
    // parent (so it is NOT an orphan).
    let chd = get_block_inner(&pool, "O1_CHD".into()).await.unwrap();
    let par = get_block_inner(&pool, "O1_PAR".into()).await.unwrap();
    assert!(
        chd.deleted_at.is_none(),
        "restored child must be live, got deleted_at={:?}",
        chd.deleted_at
    );
    assert!(
        par.deleted_at.is_none(),
        "the child's deleted PARENT must be restored too (no live orphan), \
         got deleted_at={:?}",
        par.deleted_at
    );
    assert_eq!(
        chd.parent_id.as_ref().map(BlockId::as_str),
        Some("O1_PAR"),
        "child must remain parented under O1_PAR"
    );

    // The child is reachable under its now-live parent: it is no longer absent
    // from BOTH the tree and trash.
    let live_children: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE parent_id = ? AND deleted_at IS NULL",
    )
    .bind("O1_PAR")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        live_children, 1,
        "the restored child must be a LIVE child of its restored parent"
    );

    // #1884 convergence guard: the restored PARENT must regain its inherited
    // tag from the page. Its `block_tag_inherited` row was swept at parent-
    // delete time; the restore must recompute inheritance rooted at the
    // restored ancestor (not just the child) or the parent comes back missing
    // its inherited tag. Both parent and child must inherit O1_TAG.
    let par_inh: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?",
    )
    .bind("O1_PAR")
    .bind("O1_TAG")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        par_inh, 1,
        "restored PARENT must re-inherit the page tag (inheritance recompute \
         must be rooted at the restored ancestor, not just the child)"
    );
    let chd_inh: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?",
    )
    .bind("O1_CHD")
    .bind("O1_TAG")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        chd_inh, 1,
        "restored CHILD must inherit the page tag through its restored parent"
    );
}

// ======================================================================
// C9 (#345) — same-epoch-ms collision must not conflate two cascade roots.
// ======================================================================

/// Two distinct delete events whose roots land on the SAME epoch-ms used to
/// be conflated by the structural heuristic (`parent.deleted_at =
/// b.deleted_at`), emitting one fewer Restore/Purge op than performed.
///
/// The fix derives roots from the `delete_block` op-log entries
/// (`op.created_at = blocks.deleted_at`), which is collision-proof. This
/// test constructs the collision deterministically: a child (root) and its
/// parent both deleted at the SAME timestamp `T`, each with its own
/// `delete_block` op. Both must be recognised as independent roots →
/// `restore_all_deleted_inner` emits TWO restore ops (and likewise purge).
///
/// Op-log rows are inserted directly (the production `now_ms()` is not
/// controllable in-test and is non-monotonic, which is exactly why the bug
/// could not be closed by the ms migration).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn same_ms_collision_emits_one_restore_op_per_root() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // parent P, child C under P. Child was deleted as its own root first,
    // then the parent — both happen to share the same epoch-ms `T`.
    insert_block(&pool, "C9_P", "page", "parent", None, Some(1)).await;
    insert_block(&pool, "C9_C", "content", "child", Some("C9_P"), Some(1)).await;

    let t: i64 = 1_700_000_000_000;
    // Both blocks tombstoned at the same ms (cascade skips the already-
    // deleted child, so the child keeps its own T == the parent's T).
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id IN ('C9_P', 'C9_C')")
        .bind(t)
        .execute(&pool)
        .await
        .unwrap();

    // One delete_block op per root, both with created_at == T. (op_log is
    // append-only; we INSERT, never UPDATE.)
    for (seq, id) in [(1_i64, "C9_C"), (2_i64, "C9_P")] {
        sqlx::query(
            "INSERT INTO op_log \
             (device_id, seq, hash, op_type, payload, created_at, block_id, origin) \
             VALUES (?, ?, ?, 'delete_block', ?, ?, ?, 'user')",
        )
        .bind(DEV)
        .bind(seq)
        .bind(format!("hash-{id}"))
        .bind(format!(
            "{{\"op_type\":\"delete_block\",\"block_id\":\"{id}\"}}"
        ))
        .bind(t)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    let resp = restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 2, "both blocks must be restored");

    // The bug: the structural heuristic saw parent.deleted_at == C.deleted_at
    // and demoted the child, emitting ONLY ONE restore op. The op-log
    // derivation recognises BOTH as roots → TWO restore ops.
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let restore_ops: Vec<_> = ops
        .iter()
        .filter(|o| o.op_type == "restore_block")
        .collect();
    assert_eq!(
        restore_ops.len(),
        2,
        "same-ms collision must still emit one restore op per root (C9), \
         got {}: {:?}",
        restore_ops.len(),
        restore_ops.iter().map(|o| &o.payload).collect::<Vec<_>>()
    );
    let payloads: String = restore_ops.iter().map(|o| o.payload.as_str()).collect();
    assert!(
        payloads.contains("C9_P"),
        "a restore op must name the parent"
    );
    assert!(
        payloads.contains("C9_C"),
        "a restore op must name the child"
    );
}

/// Purge counterpart of [`same_ms_collision_emits_one_restore_op_per_root`]:
/// two roots colliding on one epoch-ms must each get their own `PurgeBlock`
/// op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn same_ms_collision_emits_one_purge_op_per_root() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    insert_block(&pool, "C9P_P", "page", "parent", None, Some(1)).await;
    insert_block(&pool, "C9P_C", "content", "child", Some("C9P_P"), Some(1)).await;

    let t: i64 = 1_700_000_000_000;
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id IN ('C9P_P', 'C9P_C')")
        .bind(t)
        .execute(&pool)
        .await
        .unwrap();
    for (seq, id) in [(1_i64, "C9P_C"), (2_i64, "C9P_P")] {
        sqlx::query(
            "INSERT INTO op_log \
             (device_id, seq, hash, op_type, payload, created_at, block_id, origin) \
             VALUES (?, ?, ?, 'delete_block', ?, ?, ?, 'user')",
        )
        .bind(DEV)
        .bind(seq)
        .bind(format!("hash-{id}"))
        .bind(format!(
            "{{\"op_type\":\"delete_block\",\"block_id\":\"{id}\"}}"
        ))
        .bind(t)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    let resp = purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
    assert_eq!(resp.affected_count, 2, "both blocks must be purged");

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let purge_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "purge_block").collect();
    assert_eq!(
        purge_ops.len(),
        2,
        "same-ms collision must emit one purge op per root (C9), got {}",
        purge_ops.len()
    );
}
