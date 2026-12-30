use super::common::*;
use agaric_store::op_log;
use agaric_store::space::SpaceScope;

// ======================================================================
// page aliases — CRUD & resolution
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_and_get_page_aliases() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "My Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set aliases
    let inserted = set_page_aliases_inner(
        &pool,
        DEV,
        &mat,
        page.id.as_str(),
        vec!["my-alias".into(), "another".into()],
    )
    .await
    .unwrap();

    assert_eq!(inserted.len(), 2, "both aliases must be inserted");
    assert!(
        inserted.contains(&"my-alias".to_string()),
        "must contain my-alias"
    );
    assert!(
        inserted.contains(&"another".to_string()),
        "must contain another"
    );

    // Get aliases (returned sorted alphabetically)
    let fetched = get_page_aliases_inner(&pool, page.id.as_str())
        .await
        .unwrap();
    assert_eq!(
        fetched,
        vec!["another", "my-alias"],
        "aliases must be sorted alphabetically"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resolve_page_by_alias() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Resolvable Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_page_aliases_inner(&pool, DEV, &mat, page.id.as_str(), vec!["my-alias".into()])
        .await
        .unwrap();

    // Resolve by alias
    assign_all_to_test_space(&pool).await;
    let resolved = resolve_page_by_alias_inner(
        &pool,
        "my-alias",
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    assert!(resolved.is_some(), "alias must resolve to a page");

    let (resolved_id, resolved_title) = resolved.unwrap();
    assert_eq!(resolved_id, page.id, "resolved page ID must match");
    assert_eq!(
        resolved_title.as_deref(),
        Some("Resolvable Page"),
        "resolved title must match page content"
    );

    // Non-existent alias returns None
    let missing = resolve_page_by_alias_inner(
        &pool,
        "no-such-alias",
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    assert!(missing.is_none(), "unknown alias must return None");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn alias_collision_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let page_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page A".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page B".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Page A claims the alias first
    let inserted_a = set_page_aliases_inner(
        &pool,
        DEV,
        &mat,
        page_a.id.as_str(),
        vec!["shared-alias".into()],
    )
    .await
    .unwrap();
    assert_eq!(
        inserted_a,
        vec!["shared-alias"],
        "page A must own the alias"
    );

    // Page B tries to claim the same alias — refused, not silently dropped
    let err = set_page_aliases_inner(
        &pool,
        DEV,
        &mat,
        page_b.id.as_str(),
        vec!["shared-alias".into()],
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::DuplicatePageAlias),
        "a taken alias must be refused with its code, got {err:?}"
    );

    // The alias still resolves to page A
    assign_all_to_test_space(&pool).await;
    let resolved = resolve_page_by_alias_inner(
        &pool,
        "shared-alias",
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    assert!(resolved.is_some(), "alias must still resolve");
    assert_eq!(
        resolved.unwrap().0,
        page_a.id,
        "alias must still point to page A after collision"
    );

    assert!(
        get_page_aliases_inner(&pool, page_b.id.as_str())
            .await
            .unwrap()
            .is_empty(),
        "page B must own no alias after a collision"
    );
}

// ======================================================================
// Journal commands — today_journal / navigate_journal
// ======================================================================
//
// Every journal call now requires a `space_id`. Tests seed a
// space via `test_space()` and pass its ULID through.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn today_journal_creates_page_for_today() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let page = today_journal_inner(&pool, DEV, &mat, &space).await.unwrap();
    settle(&mat).await;

    assert_eq!(page.block_type, "page", "journal page must be a page block");
    assert_eq!(
        page.content,
        Some(today),
        "journal page content must be today's date"
    );
    assert!(page.deleted_at.is_none(), "page must not be soft-deleted");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn today_journal_returns_existing_page() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let first = today_journal_inner(&pool, DEV, &mat, &space).await.unwrap();
    settle(&mat).await;

    let second = today_journal_inner(&pool, DEV, &mat, &space).await.unwrap();
    settle(&mat).await;

    assert_eq!(
        first.id, second.id,
        "calling today_journal twice must return the same page (idempotent)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn navigate_journal_creates_page_for_date() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let date = "2025-03-15".to_string();
    let page = navigate_journal_inner(&pool, DEV, &mat, date.clone(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(page.block_type, "page");
    assert_eq!(
        page.content,
        Some(date),
        "journal page content must match the requested date"
    );

    // Verify persisted in DB
    let fetched = get_block_inner(&pool, page.id.clone()).await.unwrap();
    assert_eq!(fetched.id, page.id);
    assert_eq!(fetched.block_type, "page");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn navigate_journal_returns_existing_page_for_same_date() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let date = "2025-06-01".to_string();
    let first = navigate_journal_inner(&pool, DEV, &mat, date.clone(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    let second = navigate_journal_inner(&pool, DEV, &mat, date.clone(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        first.id, second.id,
        "navigating to the same date twice must return the same page"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn navigate_journal_different_dates_create_different_pages() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let page_a = navigate_journal_inner(&pool, DEV, &mat, "2025-01-10".into(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    let page_b = navigate_journal_inner(&pool, DEV, &mat, "2025-01-11".into(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    assert_ne!(
        page_a.id, page_b.id,
        "different dates must produce different pages"
    );
    assert_eq!(page_a.content, Some("2025-01-10".into()));
    assert_eq!(page_b.content, Some("2025-01-11".into()));

    mat.shutdown();
}

// ======================================================================
// Quick_capture_block — (global-shortcut quick capture)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_creates_today_journal_and_block() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let captured = quick_capture_block_inner(&pool, DEV, &mat, "captured note".into(), &space)
        .await
        .unwrap();
    let block = captured.appended.blocks[0].clone();
    settle(&mat).await;

    assert_eq!(
        block.block_type, "content",
        "quick capture must create a content block"
    );
    assert_eq!(
        block.content,
        Some("captured note".into()),
        "captured content must round-trip verbatim"
    );
    assert!(
        block.parent_id.is_some(),
        "captured block must be parented under today's journal page"
    );

    let parent_id = block.parent_id.clone().unwrap();
    let parent = get_block_inner(&pool, parent_id.clone()).await.unwrap();
    assert_eq!(
        parent.block_type, "page",
        "parent of a quick-captured block must be a page (the journal)"
    );
    assert_eq!(
        parent.content,
        Some(today),
        "parent must be today's journal page"
    );

    mat.shutdown();
}

/// Undoing a capture's `op_refs` takes the captured task and nothing else: the day page it
/// was the first line of can hold something newer by then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_undo_leaves_the_day_it_made() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let captured = capture_op_refs(Box::pin(quick_capture_block_inner(
        &pool,
        DEV,
        &mat,
        "[ ] call the dentist".into(),
        &space,
    )))
    .await
    .unwrap();
    settle(&mat).await;
    let newest_first = captured.op_refs.iter().rev().cloned().collect();
    undo_ops_inner(&pool, DEV, &mat, newest_first)
        .await
        .unwrap();
    settle(&mat).await;

    let task = captured.inner.appended.blocks[0].id.clone();
    let block = get_block_inner(&pool, task).await.unwrap();
    assert!(block.deleted_at.is_some(), "the captured task is undone");
    let day = get_block_inner(&pool, captured.inner.page.id)
        .await
        .unwrap();
    assert_eq!(day.deleted_at, None, "its day stays");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_reuses_existing_journal_page() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    // Pre-create today's journal page so the second call sees an existing page.
    let page = today_journal_inner(&pool, DEV, &mat, &space).await.unwrap();
    settle(&mat).await;

    let captured = quick_capture_block_inner(&pool, DEV, &mat, "after-create".into(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        (&captured.page.id, &captured.appended.blocks[0].parent_id),
        (&page.id, &Some(page.id.clone())),
        "quick capture must reuse the pre-existing today journal page"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_appends_two_blocks_when_called_twice() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    let first = quick_capture_block_inner(&pool, DEV, &mat, "first capture".into(), &space)
        .await
        .unwrap();
    settle(&mat).await;

    let second = quick_capture_block_inner(&pool, DEV, &mat, "second capture".into(), &space)
        .await
        .unwrap();
    settle(&mat).await;
    let [first, second] = [first, second].map(|captured| captured.appended.blocks[0].clone());

    assert_ne!(
        first.id, second.id,
        "two quick captures on the same day must produce two distinct blocks"
    );
    assert_eq!(
        first.parent_id, second.parent_id,
        "both quick-captured blocks must share the same today-journal parent"
    );

    mat.shutdown();
}

/// The day's blank last line stays last, where one goes on writing, and is not
/// written into: it may be open in the editor, whose save would replace the capture.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_goes_above_a_blank_last_line() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;
    let day = today_journal_inner(&pool, DEV, &mat, &space).await.unwrap();
    let line = |text: &'static str| {
        let (pool, mat, day) = (&pool, &mat, day.id.clone());
        async move {
            create_block_inner(
                pool,
                DEV,
                mat,
                "content".into(),
                text.into(),
                Some(day),
                None,
            )
            .await
            .unwrap()
        }
    };
    let capture = |text: &'static str| {
        let (pool, mat, space) = (&pool, &mat, &space);
        async move {
            quick_capture_block_inner(pool, DEV, mat, text.into(), space)
                .await
                .unwrap()
        }
    };
    let lines = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(day.id.as_str())
        .fetch_all(&pool)
        .await
        .unwrap()
    };

    line("").await;
    capture("one").await;
    capture("two").await;
    assert_eq!(lines().await, ["one", "two", ""]);

    line("written on").await;
    capture("three").await;
    assert_eq!(lines().await, ["one", "two", "", "written on", "three"]);

    // An empty task was begun, and what hangs under a line is on it.
    capture("[ ]").await;
    capture("four").await;
    assert_eq!(lines().await[5..], ["", "four"]);
    let holder = line("").await;
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "under it".into(),
        Some(holder.id),
        None,
    )
    .await
    .unwrap();
    capture("five").await;
    assert_eq!(lines().await[7..], ["", "five"]);
    let file_line = line("").await;
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('FILE', ?, 'text/plain', 'a.txt', 1, 'attachments/a.txt', 0)",
    )
    .bind(file_line.id.as_str())
    .execute(&pool)
    .await
    .unwrap();
    capture("six").await;
    assert_eq!(lines().await[9..], ["", "six"]);

    // An agent's goes there too.
    line("").await;
    let today = chrono::Local::now().date_naive();
    capture_to_journal_inner(&pool, DEV, &mat, &space, today, "seven")
        .await
        .unwrap();
    assert_eq!(lines().await[11..], ["seven", ""]);

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quick_capture_block_oversize_content_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = test_space(&pool, "Personal").await;

    // MAX_CONTENT_LENGTH = 256 KiB — anything larger must be rejected by
    // the append with a Validation error, propagated through the
    // quick_capture wrapper unchanged.
    let oversize = "x".repeat(256 * 1024 + 1);
    let result = quick_capture_block_inner(&pool, DEV, &mat, oversize, &space).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize content must produce AppError::Validation, got {result:?}"
    );

    mat.shutdown();
}

// ======================================================================
// restore_page_to_op — point-in-time page restore
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_reverts_edits_after_target() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create page + child block
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Restore Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "content-A".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Edit block: A → B
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "content-B".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Record the seq of the op that set content to B
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Edit block: B → C (this should be reverted).
    // No sleep needed: the restore query orders by (created_at, seq, device_id)
    // and `seq` is strictly monotonic per device, so this op sorts strictly
    // After `target_seq` even at an identical ms timestamp (see undo_redo).
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "content-C".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Verify block is at C before restore
    assert_eq!(
        get_block_inner(&pool, child.id.clone())
            .await
            .unwrap()
            .content,
        Some("content-C".into()),
        "block should be at content-C before restore"
    );

    // Restore to the seq that set content to B
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.clone().into_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Verify content reverted to B and ops_reverted > 0
    assert!(
        result.ops_reverted > 0,
        "should have reverted at least one op"
    );
    assert_eq!(
        get_block_inner(&pool, child.id).await.unwrap().content,
        Some("content-B".into()),
        "block content should revert to B after restore"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_with_all_pages_target() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 2 pages with children
    let page1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page 1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "orig-1".into(),
        Some(page1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page 2".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "orig-2".into(),
        Some(page2.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Record target seq before edits
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Edit blocks on both pages.
    // No sleep needed: the restore query orders by (created_at, seq, device_id)
    // and `seq` is strictly monotonic per device, so these ops sort strictly
    // After `target_seq` even at identical ms timestamps (see undo_redo).
    edit_block_inner(&pool, DEV, &mat, b1.id.clone(), "changed-1".into())
        .await
        .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, b2.id.clone(), "changed-2".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Restore to early seq with page_id = "__all__"
    let result =
        restore_page_to_op_inner(&pool, DEV, &mat, "__all__".into(), DEV.into(), target_seq)
            .await
            .unwrap();
    settle(&mat).await;

    assert_eq!(result.ops_reverted, 2, "should revert edits on both pages");
    assert_eq!(
        get_block_inner(&pool, b1.id).await.unwrap().content,
        Some("orig-1".into()),
        "b1 should revert to original"
    );
    assert_eq!(
        get_block_inner(&pool, b2.id).await.unwrap().content,
        Some("orig-2".into()),
        "b2 should revert to original"
    );

    mat.shutdown();
}

/// Verifies that restoring with an unknown page_id (but a valid target_seq)
/// returns `Ok` with `ops_reverted == 0`. The CTE finds no blocks for the
/// unknown page, so no ops qualify for revert.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_unknown_page_returns_ok_with_zero_reverted() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Seed at least one op so that target_seq=1 is valid in op_log
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Seed Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "seed child".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Use seq=1 (known to exist) but a page id that does not exist in blocks
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        "NONEXISTENT_PAGE_ID".into(),
        DEV.into(),
        1,
    )
    .await;

    assert!(
        result.is_ok(),
        "unknown page_id with a valid seq must return Ok, got: {result:?}"
    );
    assert_eq!(
        result.unwrap().ops_reverted,
        0,
        "unknown page_id must yield zero reverted ops"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_invalid_seq_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create page + child so ops exist
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Use the latest seq as target — nothing comes after it
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let latest_seq = ops.last().unwrap().seq;

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.into_string(),
        DEV.into(),
        latest_seq,
    )
    .await
    .unwrap();

    assert_eq!(
        result.ops_reverted, 0,
        "nothing to revert when target is the latest op"
    );
    assert_eq!(
        result.non_reversible_skipped, 0,
        "no non-reversible ops to skip"
    );
    assert!(result.results.is_empty(), "results should be empty");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_op_log_chain_valid_after_restore() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create page + child block
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Record target after creates
    let ops_snapshot = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops_snapshot.last().unwrap().seq;

    // Make edits that will be reverted.
    // No sleeps needed: the restore query orders by (created_at, seq, device_id)
    // and `seq` is strictly monotonic per device, so both edits sort strictly
    // After `target_seq` even at identical ms timestamps (see undo_redo).
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "edited-1".into())
        .await
        .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "edited-2".into())
        .await
        .unwrap();
    settle(&mat).await;

    let ops_before_restore = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let count_before = ops_before_restore.len();

    // Restore to target — should revert both edits
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.into_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(result.ops_reverted, 2, "should revert exactly 2 edit ops");

    // Fetch all ops after restore — reverse ops should be appended (not replacing old ones)
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        ops_after.len(),
        count_before + 2,
        "should have appended exactly 2 reverse ops to the op log"
    );

    // Verify the new reverse ops are at the end
    let reverse_ops = &ops_after[count_before..];
    for rev_op in reverse_ops {
        assert_eq!(
            rev_op.op_type, "edit_block",
            "reverse of edit_block should be edit_block, got: {}",
            rev_op.op_type
        );
    }

    mat.shutdown();
}

/// A point-in-time restore whose swept suffix contains a
/// non-reversible op (here a position-less `move_block` whose only prior
/// placement is an ancient `create_block` carrying neither `index` nor
/// `position`) interleaved with a reversible op (an `edit_block`) must
/// COMPLETE: it reverses the reversible op and SKIPS+COUNTS the
/// non-reversible one, rather than aborting the entire restore with a
/// `NonReversible` error.
///
/// Before the fix, `restore_page_to_op_inner` only pre-filtered the STATIC
/// `[purge_block, delete_attachment]` op-types, so a `move_block` that
/// `compute_reverse_batch` discovers to be non-reversible at runtime
/// propagated its `NonReversible` via `?` and killed the whole restore.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_skips_non_reversible_and_completes() {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{CreateBlockPayload, MoveBlockPayload, OpPayload};
    use agaric_store::op_log::append_local_op_at;

    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // A real page + child so the reversible `edit_block`'s reverse can be
    // APPLIED against a live `blocks` row.
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Restore Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "content-A".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Phantom block: a `create_block` with BOTH `index` and `position` absent.
    // This op lives only in the op_log (no `blocks` row) and is not after the
    // restore target, so it is NOT swept — it exists solely as the
    // prior-placement context that makes the later move's reverse
    // non-reversible.
    let phantom = BlockId::test_id("NR_PHANTOM");
    append_local_op_at(
        &pool,
        DEV,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: phantom.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: None,
            index: None,
            content: "phantom".into(),
            space_id: None,
        }),
        1_000_000_000_000,
    )
    .await
    .unwrap();

    // Restore target: the state right after the seed history above.
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // (1) Reversible op AFTER target: edit the child A → B. Restore must
    // revert this back to A.
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "content-B".into())
        .await
        .unwrap();
    settle(&mat).await;

    // (2) Non-reversible op AFTER target: a `move_block` on the phantom
    // block whose only prior placement is the position-less create above.
    // `compute_reverse_batch` returns `NonReversible` for this op. Use a
    // `created_at` far in the future so it sorts strictly after the edit
    // and after the target in the membership sweep.
    append_local_op_at(
        &pool,
        DEV,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: phantom.clone(),
            new_parent_id: None,
            new_position: 5,
            new_index: None,
            prior: None,
        }),
        9_000_000_000_000,
    )
    .await
    .unwrap();

    // Restore to the seed point via the "__all__" sweep so both the edit
    // and the phantom move qualify, regardless of `blocks`-table state.
    let result =
        restore_page_to_op_inner(&pool, DEV, &mat, "__all__".into(), DEV.into(), target_seq)
            .await
            .expect("restore must COMPLETE, not abort, despite a non-reversible swept op");
    settle(&mat).await;

    // The reversible edit was reverted; the non-reversible move was
    // skipped and counted.
    assert_eq!(
        result.ops_reverted, 1,
        "exactly the one reversible edit_block should be reverted"
    );
    assert_eq!(
        result.non_reversible_skipped, 1,
        "the position-less move_block must be skipped and counted, not aborted on"
    );
    assert_eq!(
        get_block_inner(&pool, child.id).await.unwrap().content,
        Some("content-A".into()),
        "child content must revert to A even though a later op was non-reversible"
    );

    mat.shutdown();
}

// ======================================================================
// list_page_links — graph view page relationship query
// ======================================================================

/// [`assign_all_to_test_space`] for a graph fixture whose links are already
/// cached: the raw space stamp skips the `RebuildPageLinkCache` a `space` op
/// dispatches, and the graph read filters on the cached `space_id`.
async fn assign_all_to_test_space_for_graph(pool: &SqlitePool) {
    assign_all_to_test_space(pool).await;
    agaric_store::cache::rebuild_page_link_cache(pool)
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_links_returns_empty_with_no_links() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 2 pages, no block_links
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page A".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page B".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let links = list_page_links_inner(
        &pool,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap()
    .edges;
    assert!(
        links.is_empty(),
        "should return empty vec when no block_links exist"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_links_rolls_up_content_block_links_to_pages() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create page P1 and P2
    let p1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page One".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let p2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Page Two".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create content block B1 under P1
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        format!("see [[{}]]", p2.id),
        Some(p1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Insert block_links row: B1 → P2
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(&b1.id)
        .bind(&p2.id)
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space_for_graph(&pool).await;
    let links = list_page_links_inner(
        &pool,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap()
    .edges;

    // Assert result has link with source_id = P1.id, target_id = P2.id (rolled up)
    let p1_to_p2 = links
        .iter()
        .find(|l| l.source_id.as_str() == p1.id.as_str() && l.target_id.as_str() == p2.id.as_str());
    assert!(
        p1_to_p2.is_some(),
        "should find link P1→P2 rolled up from content block B1→P2"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_links_excludes_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let p1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Source Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let p2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target Page".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create content block under P1
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        format!("link [[{}]]", p2.id),
        Some(p1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Insert block_links
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(&b1.id)
        .bind(&p2.id)
        .execute(&pool)
        .await
        .unwrap();

    // Soft-delete the source block
    delete_block_inner(&pool, DEV, &mat, b1.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    assign_all_to_test_space_for_graph(&pool).await;
    let links = list_page_links_inner(
        &pool,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap()
    .edges;
    let has_link = links
        .iter()
        .any(|l| l.source_id.as_str() == p1.id.as_str() && l.target_id.as_str() == p2.id.as_str());
    assert!(
        !has_link,
        "should NOT include links from deleted source blocks"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_links_excludes_self_links() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let p1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Self Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create a block under p1 that links back to p1 itself
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        format!("self [[{}]]", p1.id),
        Some(p1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Insert self-referential block_links entry (b1 under p1 → p1)
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(&b1.id)
        .bind(&p1.id)
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space_for_graph(&pool).await;
    let links = list_page_links_inner(
        &pool,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap()
    .edges;
    let self_link = links.iter().find(|l| l.source_id == l.target_id);
    assert!(
        self_link.is_none(),
        "should not include self-referencing links"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_links_deduplicates() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create 2 pages
    let p1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Source Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let p2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Target Page".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Create 2 content blocks under P1, both linking to P2
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        format!("first [[{}]]", p2.id),
        Some(p1.id.clone()),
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
        format!("second [[{}]]", p2.id),
        Some(p1.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Insert block_links for both content blocks → P2
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(&b1.id)
        .bind(&p2.id)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(&b2.id)
        .bind(&p2.id)
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space_for_graph(&pool).await;
    let links = list_page_links_inner(
        &pool,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
    )
    .await
    .unwrap()
    .edges;

    // Both b1 and b2 roll up to P1 → P2; DISTINCT should collapse to 1 edge
    let p1_to_p2_count = links
        .iter()
        .filter(|l| {
            l.source_id.as_str() == p1.id.as_str() && l.target_id.as_str() == p2.id.as_str()
        })
        .count();
    assert_eq!(
        p1_to_p2_count, 1,
        "should deduplicate multiple content blocks linking to the same target page"
    );

    mat.shutdown();
}
