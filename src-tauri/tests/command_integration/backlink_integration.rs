use super::common::*;
use agaric_store::backlink::BacklinkFilter;
use agaric_store::space::SpaceScope;
use std::collections::HashSet;

// ======================================================================
// list_property_keys — integration
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backlinks_list_property_keys_returns_distinct_sorted() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block one".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block two".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set properties: b1 has "zebra" and "alpha", b2 has "alpha"
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "zebra".into(),
        Some("z".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "alpha".into(),
        Some("a".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        b2.id.as_str().into(),
        "alpha".into(),
        Some("a2".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assign_all_to_test_space(&pool).await;

    let keys = list_property_keys_inner(&pool, TEST_SPACE_ID)
        .await
        .unwrap();

    assert_eq!(
        keys,
        vec!["alpha", "zebra"],
        "keys must be distinct and sorted"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backlinks_list_property_keys_empty_when_no_properties() {
    let (pool, _dir) = test_pool().await;

    let keys = list_property_keys_inner(&pool, TEST_SPACE_ID)
        .await
        .unwrap();

    assert!(keys.is_empty(), "no properties → empty vec");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backlinks_list_property_keys_includes_all_types() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set text property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "note".into(),
        Some("hello".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set numeric property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "count".into(),
        None,
        Some(42.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set date property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "due".into(),
        None,
        None,
        Some("2025-06-15".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assign_all_to_test_space(&pool).await;

    let keys = list_property_keys_inner(&pool, TEST_SPACE_ID)
        .await
        .unwrap();

    assert_eq!(keys.len(), 3, "three distinct keys");
    assert!(keys.contains(&"note".to_string()), "text key included");
    assert!(keys.contains(&"count".to_string()), "num key included");
    assert!(keys.contains(&"due".to_string()), "date key included");
}

// ======================================================================
// batch_resolve — wiring tests
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_returns_matching_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "resolve-page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "resolve-tag".into(),
        None,
        None,
    )
    .await
    .unwrap();
    // SQL-review §5.3 — `create_block_in_tx` only stamps `page_id =
    // self.id` for `block_type = 'page'`. Tag/content blocks at the top
    // level get `page_id = NULL`; the pre-§5.3 COALESCE fallback resolved
    // to `b.id`. Stamp `page_id = id` so the post-migration filter
    // (`b.page_id IN (...)`) finds the tag block.
    // Phase 7: batch_resolve_inner filters by space; assign both
    // blocks to the synthetic test space so the membership filter keeps
    // them in scope.
    assign_to_test_space(&pool, b1.id.as_str()).await;
    assign_to_test_space(&pool, b2.id.as_str()).await;
    // Drain create-time background dispatches BEFORE the post-stamp page_id
    // re-UPDATE below — without this, `RebuildPageIds` (one of the §5.3
    // FULL_CACHE_REBUILD_TASKS) races with the explicit `page_id = id`
    // stamp above and the rebuilder can overwrite b2.page_id back to NULL
    // (canonical for tag blocks), dropping the tag from the resolve set.
    // Surfaced as a 1-in-3 flake during the hygiene sweep.
    settle(&mat).await;
    // #533: stamp space_id alongside page_id — the settle() above ran
    // rebuild_space_ids, which derives space_id from page_id (NULL at that
    // moment), so the directly-assigned value must be restored here.
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(&b2.id)
        .bind(TEST_SPACE_ID)
        .bind(&b2.id)
        .execute(&pool)
        .await
        .unwrap();

    let resolved = batch_resolve_inner(
        &pool,
        vec![b1.id.clone(), b2.id.clone(), "NONEXISTENT".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(resolved.len(), 2, "only existing blocks should be returned");
    let ids: HashSet<&str> = resolved.iter().map(|r| r.id.as_str()).collect();
    assert!(ids.contains(b1.id.as_str()), "page block must be resolved");
    assert!(ids.contains(b2.id.as_str()), "tag block must be resolved");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_marks_deleted_block() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "soon-deleted".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    // SQL-review §5.3 — top-level content block has page_id=NULL.
    // Stamp page_id=id for the post-0066 space filter to resolve.
    sqlx::query("UPDATE blocks SET page_id = ? WHERE id = ?")
        .bind(&block.id)
        .bind(&block.id)
        .execute(&pool)
        .await
        .unwrap();
    assign_to_test_space(&pool, block.id.as_str()).await;

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // SQL-review §5.3 — the materializer's background
    // `cache::rebuild_page_ids` runs during `settle` and resets
    // `page_id` to NULL for any block with no ancestor page (a
    // top-level orphan content block is exactly that shape — no
    // parent, not itself a page). Re-stamp `page_id = id` after the
    // settle so the post-0066 space filter (`b.page_id IN (...)`)
    // resolves through the direct space-property write we did pre-
    // delete. Production never hits this shape (content blocks never
    // get direct space properties), so the work-around lives only in
    // the test fixture.
    // #533: re-stamp space_id too — rebuild_space_ids during settle
    // derived it from the (then-NULL) page_id and cleared it.
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(&block.id)
        .bind(TEST_SPACE_ID)
        .bind(&block.id)
        .execute(&pool)
        .await
        .unwrap();

    let resolved = batch_resolve_inner(
        &pool,
        vec![block.id.clone()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(resolved.len(), 1, "deleted block should still be resolved");
    assert!(resolved[0].deleted, "deleted flag must be true");
}

// ======================================================================
// get_backlinks — wiring tests
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_backlinks_returns_linking_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "target-page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let source = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "plain content".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    // Edit the source block to contain the [[target]] link. The edit_block
    // dispatch queues ReindexBlockLinks; settle() flushes it so block_links
    // is populated by the real materializer path — no manual INSERT needed.
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        source.id.clone(),
        format!("links to [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let resp = get_backlinks_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(resp.items.len(), 1, "one backlink expected");
    assert_eq!(
        resp.items[0].id.as_str(),
        source.id.as_str(),
        "source block must be the backlink"
    );
}

/// A table cell escapes a labelled link's pipe, `[[ULID\|label]]`, so the
/// row keeps its columns; the saved link is a backlink like a bare-pipe one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_table_cell_link_with_an_escaped_pipe_is_a_backlink() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "target-page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let source = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "plain content".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        source.id.clone(),
        format!("| [[{}\\|label]] | x |\n| --- | --- |", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let edges: Vec<(String, String)> =
        sqlx::query_as("SELECT source_id, target_id FROM block_links")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        edges,
        [(source.id.to_string(), target.id.to_string())],
        "the cell's link is the block's one block_links row"
    );
    assign_all_to_test_space(&pool).await;
    let scope = SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID));
    let resp = get_backlinks_inner(&pool, target.id.clone(), None, None, &scope)
        .await
        .unwrap();
    let ids: Vec<&str> = resp.items.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        ids,
        [source.id.as_str()],
        "the target lists the cell's block"
    );
    let counts = count_backlinks_batch_inner(&pool, vec![target.id.as_str().into()], &scope)
        .await
        .unwrap();
    assert_eq!(
        counts.get(target.id.as_str()),
        Some(&1),
        "the badge counts the cell's link"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_backlinks_empty_when_no_links() {
    let (pool, _dir) = test_pool().await;

    insert_block(
        &pool,
        "BL_ORPHAN",
        "content",
        "no links here",
        None,
        Some(1),
    )
    .await;

    assign_all_to_test_space(&pool).await;
    let resp = get_backlinks_inner(
        &pool,
        "BL_ORPHAN".into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert!(
        resp.items.is_empty(),
        "no backlinks expected for isolated block"
    );
}

// ======================================================================
// get_block_history — wiring tests
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_history_returns_ops_for_block() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "history-test".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    edit_block_inner(&pool, DEV, &mat, block.id.clone(), "v2".into())
        .await
        .unwrap();

    let resp = get_block_history_inner(&pool, block.id.clone(), None, None, None)
        .await
        .unwrap();

    // Exactly one create_block op + one edit_block op — nothing else touches this block.
    assert_eq!(
        resp.items.len(),
        2,
        "expected exactly 2 ops (create_block + edit_block), got {}",
        resp.items.len()
    );
    // History is ordered newest-first (seq DESC), so index 0 is edit_block.
    assert_eq!(
        resp.items[0].op_type, "edit_block",
        "newest op must be edit_block"
    );
    assert_eq!(
        resp.items[1].op_type, "create_block",
        "oldest op must be create_block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_history_empty_for_nonexistent_block() {
    let (pool, _dir) = test_pool().await;

    let resp = get_block_history_inner(&pool, "GHOST_HIST".into(), None, None, None)
        .await
        .unwrap();

    assert!(resp.items.is_empty(), "no history for nonexistent block");
}

// ======================================================================
// list_backlinks_grouped — happy paths, edge cases, filters
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_returns_groups_by_source_page() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create target page
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Source page 1 with two linking children
    let page1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Source1".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let c1a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        c1a.id.clone(),
        format!("link to [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let c1b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        c1b.id.clone(),
        format!("another link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Source page 2 with one linking child
    let page2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Source2".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let c2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page2.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        c2.id.clone(),
        format!("see [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.groups.len(),
        2,
        "expected 2 groups (one per source page)"
    );

    let ids: HashSet<String> = resp.groups.iter().map(|g| g.page_id.clone()).collect();
    assert!(ids.contains(page1.id.as_str()), "page1 must be in groups");
    assert!(ids.contains(page2.id.as_str()), "page2 must be in groups");

    let g1 = resp.groups.iter().find(|g| g.page_id == page1.id).unwrap();
    assert_eq!(g1.page_title.as_deref(), Some("Source1"), "page1 title");
    assert_eq!(g1.blocks.len(), 2, "page1 group must have 2 blocks");

    let g2 = resp.groups.iter().find(|g| g.page_id == page2.id).unwrap();
    assert_eq!(g2.page_title.as_deref(), Some("Source2"), "page2 title");
    assert_eq!(g2.blocks.len(), 1, "page2 group must have 1 block");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_empty_for_no_links() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Lonely".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert!(
        resp.groups.is_empty(),
        "no groups for a page with no backlinks"
    );
    assert_eq!(resp.total_count, 0, "total_count must be 0");
    assert_eq!(resp.filtered_count, 0, "filtered_count must be 0");
    assert!(!resp.has_more, "has_more must be false");
    assert!(resp.next_cursor.is_none(), "no cursor expected");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_empty_block_id_returns_error() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_backlinks_grouped_inner(
        &pool,
        "".into(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty block_id must return Validation error, got {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_single_block_page() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Single".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child.id.clone(),
        format!("ref [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(resp.groups.len(), 1, "exactly 1 group");
    assert_eq!(resp.groups[0].page_id, page1.id, "group page_id must match");
    assert_eq!(
        resp.groups[0].blocks.len(),
        1,
        "exactly 1 block in the group"
    );
    assert_eq!(
        resp.groups[0].blocks[0].id.as_str(),
        child.id.as_str(),
        "block id must match child"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_orphan_blocks_excluded_from_groups() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create an orphan content block (no page parent) that links to target
    let orphan = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        orphan.id.clone(),
        format!("orphan link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Stamp the orphan into the scoped space without giving it a page, so
    // only the orphan rule can drop it, not the space filter.
    ensure_test_space(&pool).await;
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id IN (?, ?)")
        .bind(TEST_SPACE_ID)
        .bind(target.id.as_str())
        .bind(orphan.id.as_str())
        .execute(&pool)
        .await
        .unwrap();
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    // Orphan content blocks (no page ancestor) are omitted from grouped results
    assert!(
        resp.groups.is_empty(),
        "orphan content block with no page ancestor should be omitted from grouped results"
    );
    // H-11: `total_count` and `filtered_count` are now computed *after*
    // orphan + self-reference filtering — per AGENTS.md "Backend
    // Patterns" #4, the count must match what the user actually sees.
    // The previous expectation (`total_count == 1`, `filtered_count == 1`)
    // pinned the old buggy behaviour where the UI badge claimed "1
    // backlink" but the rendered group list was empty. With H-11 the
    // post-filter counts agree with the rendered group total.
    assert_eq!(
        resp.total_count, 0,
        "orphan block excluded from total_count (H-11)"
    );
    assert_eq!(
        resp.filtered_count, 0,
        "orphan block excluded from filtered_count (H-11)"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_excludes_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page1 = create_block_inner(&pool, DEV, &mat, "page".into(), "Src".into(), None, Some(2))
        .await
        .unwrap();
    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child.id.clone(),
        format!("link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Verify it appears before deletion
    assign_all_to_test_space(&pool).await;
    let before = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();
    assert_eq!(before.groups.len(), 1, "link present before delete");

    // Soft-delete the linking block
    delete_block_inner(&pool, DEV, &mat, child.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let after = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert!(
        after.groups.is_empty(),
        "deleted block must be excluded from grouped results"
    );
    assert_eq!(after.total_count, 0, "deleted block not in base set");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_pagination() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create 3 source pages, each with one linking child
    let mut page_ids = Vec::new();
    for i in 0..3 {
        let page = create_block_inner(
            &pool,
            DEV,
            &mat,
            "page".into(),
            format!("Page{i}"),
            None,
            Some(i64::from(i + 2)),
        )
        .await
        .unwrap();
        settle(&mat).await;

        let child = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "placeholder".into(),
            Some(page.id.clone()),
            Some(1),
        )
        .await
        .unwrap();
        settle(&mat).await;

        edit_block_inner(
            &pool,
            DEV,
            &mat,
            child.id.clone(),
            format!("link [[{}]]", target.id),
        )
        .await
        .unwrap();
        settle(&mat).await;

        page_ids.push(page.id.clone());
    }

    // Request limit=1
    assign_all_to_test_space(&pool).await;
    let resp1 = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(resp1.groups.len(), 1, "first page must have 1 group");
    assert!(resp1.has_more, "must have more pages");
    assert!(resp1.next_cursor.is_some(), "next_cursor must be Some");

    // Fetch page 2 with cursor
    let resp2 = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        resp1.next_cursor.clone(),
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(resp2.groups.len(), 1, "second page must have 1 group");
    assert!(resp2.has_more, "must have a third page");
    assert_ne!(
        resp1.groups[0].page_id, resp2.groups[0].page_id,
        "page 2 must return a different group than page 1"
    );

    // Fetch page 3
    let resp3 = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        resp2.next_cursor.clone(),
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(resp3.groups.len(), 1, "third page must have 1 group");
    assert!(!resp3.has_more, "no more pages after third");

    // All three groups should be distinct
    let all_ids: HashSet<String> = vec![
        resp1.groups[0].page_id.clone(),
        resp2.groups[0].page_id.clone(),
        resp3.groups[0].page_id.clone(),
    ]
    .into_iter()
    .collect();
    assert_eq!(all_ids.len(), 3, "all three groups must be distinct pages");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_total_and_filtered_count() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Page 1 with 2 linking children
    let page1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Src1".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    for pos in 1..=2 {
        let child = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "placeholder".into(),
            Some(page1.id.clone()),
            Some(pos),
        )
        .await
        .unwrap();
        settle(&mat).await;

        edit_block_inner(
            &pool,
            DEV,
            &mat,
            child.id.clone(),
            format!("link [[{}]]", target.id),
        )
        .await
        .unwrap();
        settle(&mat).await;
    }

    // Page 2 with 1 linking child
    let page2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Src2".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let child2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page2.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child2.id.clone(),
        format!("link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Without filter
    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();
    assert_eq!(resp.total_count, 3, "total_count must be 3");
    assert_eq!(
        resp.filtered_count, 3,
        "filtered_count must equal total when no filter"
    );

    // With SourcePage filter — include only page1
    let filters = vec![BacklinkFilter::SourcePage {
        included: vec![page1.id.clone().into_string()],
        excluded: vec![],
    }];
    let resp_filtered = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        Some(filters),
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        resp_filtered.total_count, 3,
        "total_count unchanged with filter"
    );
    assert_eq!(
        resp_filtered.filtered_count, 2,
        "filtered_count must reflect only page1 blocks"
    );
    assert!(
        resp_filtered.filtered_count < resp_filtered.total_count,
        "filtered_count < total_count when filter is applied"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_with_source_page_include_filter() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create 3 source pages, each with one linking child
    let mut pages = Vec::new();
    for i in 0..3 {
        let page = create_block_inner(
            &pool,
            DEV,
            &mat,
            "page".into(),
            format!("Src{i}"),
            None,
            Some(i64::from(i + 2)),
        )
        .await
        .unwrap();
        settle(&mat).await;

        let child = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "placeholder".into(),
            Some(page.id.clone()),
            Some(1),
        )
        .await
        .unwrap();
        settle(&mat).await;

        edit_block_inner(
            &pool,
            DEV,
            &mat,
            child.id.clone(),
            format!("link [[{}]]", target.id),
        )
        .await
        .unwrap();
        settle(&mat).await;

        pages.push(page);
    }

    // Include only page 0
    let filters = vec![BacklinkFilter::SourcePage {
        included: vec![pages[0].id.clone().into_string()],
        excluded: vec![],
    }];

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        Some(filters),
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(resp.groups.len(), 1, "only 1 group should be returned");
    assert_eq!(
        resp.groups[0].page_id, pages[0].id,
        "group must be from included page"
    );
    assert_eq!(resp.total_count, 3, "total_count is all backlinks");
    assert!(
        resp.filtered_count < resp.total_count,
        "filtered_count must be less than total_count"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_with_source_page_exclude_filter() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create 3 source pages, each with one linking child
    let mut pages = Vec::new();
    for i in 0..3 {
        let page = create_block_inner(
            &pool,
            DEV,
            &mat,
            "page".into(),
            format!("Src{i}"),
            None,
            Some(i64::from(i + 2)),
        )
        .await
        .unwrap();
        settle(&mat).await;

        let child = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "placeholder".into(),
            Some(page.id.clone()),
            Some(1),
        )
        .await
        .unwrap();
        settle(&mat).await;

        edit_block_inner(
            &pool,
            DEV,
            &mat,
            child.id.clone(),
            format!("link [[{}]]", target.id),
        )
        .await
        .unwrap();
        settle(&mat).await;

        pages.push(page);
    }

    // Exclude page 1
    let filters = vec![BacklinkFilter::SourcePage {
        included: vec![],
        excluded: vec![pages[1].id.clone().into_string()],
    }];

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        Some(filters),
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.groups.len(),
        2,
        "2 groups should remain after excluding one page"
    );
    let group_ids: HashSet<String> = resp.groups.iter().map(|g| g.page_id.clone()).collect();
    assert!(
        !group_ids.contains(pages[1].id.as_str()),
        "excluded page must not appear in groups"
    );
    assert!(
        group_ids.contains(pages[0].id.as_str()),
        "page0 must still be present"
    );
    assert!(
        group_ids.contains(pages[2].id.as_str()),
        "page2 must still be present"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_with_source_page_include_and_exclude() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create 3 source pages, each with one linking child
    let mut pages = Vec::new();
    for i in 0..3 {
        let page = create_block_inner(
            &pool,
            DEV,
            &mat,
            "page".into(),
            format!("Src{i}"),
            None,
            Some(i64::from(i + 2)),
        )
        .await
        .unwrap();
        settle(&mat).await;

        let child = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "placeholder".into(),
            Some(page.id.clone()),
            Some(1),
        )
        .await
        .unwrap();
        settle(&mat).await;

        edit_block_inner(
            &pool,
            DEV,
            &mat,
            child.id.clone(),
            format!("link [[{}]]", target.id),
        )
        .await
        .unwrap();
        settle(&mat).await;

        pages.push(page);
    }

    // Include page0 and page1, but exclude page1 → only page0 should remain
    let filters = vec![BacklinkFilter::SourcePage {
        included: vec![
            pages[0].id.clone().into_string(),
            pages[1].id.clone().into_string(),
        ],
        excluded: vec![pages[1].id.clone().into_string()],
    }];

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        Some(filters),
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.groups.len(),
        1,
        "only page0 should remain after include+exclude"
    );
    assert_eq!(
        resp.groups[0].page_id, pages[0].id,
        "the sole group must be page0"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grouped_backlinks_with_contains_filter() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Src1".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Child with "alpha" keyword
    let alpha = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        alpha.id.clone(),
        format!("alpha link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Child with "beta" keyword on same page
    let beta = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page1.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        beta.id.clone(),
        format!("beta link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Page2 with "beta" keyword
    let page2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Src2".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let beta2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "placeholder".into(),
        Some(page2.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        beta2.id.clone(),
        format!("beta link [[{}]]", target.id),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Filter: only blocks containing "alpha"
    let filters = vec![BacklinkFilter::Contains {
        query: "alpha".into(),
    }];

    assign_all_to_test_space(&pool).await;
    let resp = list_backlinks_grouped_inner(
        &pool,
        target.id.clone(),
        Some(filters),
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.groups.len(),
        1,
        "only page1 group should match 'alpha' filter"
    );
    assert_eq!(
        resp.groups[0].page_id, page1.id,
        "matching group must be page1"
    );
    assert_eq!(
        resp.groups[0].blocks.len(),
        1,
        "only the alpha block should be in the group"
    );
    assert_eq!(
        resp.groups[0].blocks[0].id.as_str(),
        alpha.id.as_str(),
        "block must be the alpha block"
    );
    assert_eq!(resp.total_count, 3, "total_count reflects all 3 backlinks");
    assert_eq!(
        resp.filtered_count, 1,
        "filtered_count reflects only the alpha block"
    );
}
