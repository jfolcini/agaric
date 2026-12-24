use crate::prelude::*;
use agaric_store::space::{SpaceId, SpaceScope};
use std::collections::HashMap;

// ======================================================================
// list_blocks with agenda_source filter
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_agenda_source_filter_due_date() {
    let (pool, _dir) = test_pool().await;

    // Insert blocks
    insert_block(&pool, "AG_DUE1", "content", "due task", None, None).await;
    insert_block(&pool, "AG_SCHED1", "content", "scheduled task", None, None).await;

    // Insert agenda_cache entries with different sources on the same date
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-01")
        .bind("AG_DUE1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-01")
        .bind("AG_SCHED1")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();

    // Filter by column:due_date — should only return AG_DUE1
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-08-01".into()),
        None,
        None,
        Some("column:due_date".into()),
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(resp.items.len(), 1, "should return only due_date items");
    assert_eq!(
        resp.items[0].id, "AG_DUE1",
        "returned item should be the due_date block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_agenda_source_filter_scheduled_date() {
    let (pool, _dir) = test_pool().await;

    // Insert blocks
    insert_block(&pool, "AG_DUE2", "content", "due task", None, None).await;
    insert_block(&pool, "AG_SCHED2", "content", "scheduled task", None, None).await;

    // Insert agenda_cache entries with different sources on the same date
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-02")
        .bind("AG_DUE2")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-02")
        .bind("AG_SCHED2")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();

    // Filter by column:scheduled_date — should only return AG_SCHED2
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-08-02".into()),
        None,
        None,
        Some("column:scheduled_date".into()),
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        1,
        "should return only scheduled_date items"
    );
    assert_eq!(
        resp.items[0].id, "AG_SCHED2",
        "returned item should be scheduled_date block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_agenda_no_source_returns_all() {
    let (pool, _dir) = test_pool().await;

    // Insert blocks
    insert_block(&pool, "AG_ALL1", "content", "due task", None, None).await;
    insert_block(&pool, "AG_ALL2", "content", "scheduled task", None, None).await;
    insert_block(&pool, "AG_ALL3", "content", "property task", None, None).await;

    // Insert agenda_cache entries with different sources on the same date
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-03")
        .bind("AG_ALL1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-03")
        .bind("AG_ALL2")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-08-03")
        .bind("AG_ALL3")
        .bind("property:created_at")
        .execute(&pool)
        .await
        .unwrap();

    // No source filter — should return all 3 items (backward compatible)
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-08-03".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        3,
        "no source filter should return all agenda items"
    );
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert!(ids.contains(&"AG_ALL1"), "should include AG_ALL1");
    assert!(ids.contains(&"AG_ALL2"), "should include AG_ALL2");
    assert!(ids.contains(&"AG_ALL3"), "should include AG_ALL3");
}

// ======================================================================
// list_blocks with agenda_date_range (date range query)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_date_range_returns_blocks_in_range() {
    let (pool, _dir) = test_pool().await;

    // Insert blocks for 3 different dates
    insert_block(&pool, "RNG_BLK1", "content", "task jan 15", None, None).await;
    insert_block(&pool, "RNG_BLK2", "content", "task jan 20", None, None).await;
    insert_block(&pool, "RNG_BLK3", "content", "task feb 05", None, None).await;

    // Insert agenda_cache entries
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-01-15")
        .bind("RNG_BLK1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-01-20")
        .bind("RNG_BLK2")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-02-05")
        .bind("RNG_BLK3")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();

    // Query full January range — should return BLK1 and BLK2, not BLK3
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-01-01".into()),
        Some("2025-01-31".into()),
        Some("column:due_date".into()),
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        2,
        "date range 2025-01-01..2025-01-31 should return 2 items"
    );
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert!(ids.contains(&"RNG_BLK1"), "BLK1 (jan 15) must be in range");
    assert!(ids.contains(&"RNG_BLK2"), "BLK2 (jan 20) must be in range");
    assert!(
        !ids.contains(&"RNG_BLK3"),
        "BLK3 (feb 05) must NOT be in range"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_date_range_single_day() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "RNG_SD1", "content", "single day task", None, None).await;
    insert_block(&pool, "RNG_SD2", "content", "other day task", None, None).await;

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-03-15")
        .bind("RNG_SD1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-03-16")
        .bind("RNG_SD2")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();

    // Range of a single day
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-03-15".into()),
        Some("2025-03-15".into()),
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(resp.items.len(), 1, "single-day range should return 1 item");
    assert_eq!(
        resp.items[0].id, "RNG_SD1",
        "single-day match should be RNG_SD1"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_date_range_validates_format() {
    let (pool, _dir) = test_pool().await;

    // Invalid date format
    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("bad".into()),
        Some("2025-01-31".into()),
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid start date must be rejected: {result:?}"
    );

    // start > end
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-02-01".into()),
        Some("2025-01-01".into()),
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "start > end must be rejected: {result:?}"
    );

    // Only one of start/end provided
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-01-01".into()),
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "only start without end must be rejected: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_date_range_with_source_filter() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "RNG_SRC1", "content", "due block", None, None).await;
    insert_block(&pool, "RNG_SRC2", "content", "sched block", None, None).await;

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-04-10")
        .bind("RNG_SRC1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-04-10")
        .bind("RNG_SRC2")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();

    // Range with source filter — only due_date source
    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-04-01".into()),
        Some("2025-04-30".into()),
        Some("column:due_date".into()),
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        1,
        "source filter should return only due_date items"
    );
    assert_eq!(
        resp.items[0].id, "RNG_SRC1",
        "filtered item should be the due_date block"
    );

    // Without source filter — both items
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        Some("2025-04-01".into()),
        Some("2025-04-30".into()),
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        2,
        "no source filter should return all items"
    );
}

// ======================================================================
// count_agenda_batch_by_source
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_empty_dates_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let result = count_agenda_batch_by_source_inner(&pool, vec![], &test_space_scope())
        .await
        .unwrap();
    assert!(
        result.is_empty(),
        "empty date list should produce empty counts"
    );
}

/// `count_agenda_batch_by_source_inner` must share the
/// [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`] cap: an over-cap `dates` list
/// rejects with Validation (checked before per-date format validation).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_rejects_oversize() {
    let (pool, _dir) = test_pool().await;

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("2025-06-{i:02}"))
        .collect();
    let big = count_agenda_batch_by_source_inner(&pool, oversize, &test_space_scope()).await;
    assert!(
        matches!(big, Err(agaric_core::error::AppError::Validation { .. })),
        "oversize input must reject with Validation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_returns_correct_breakdown() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "BS_BLK1", "content", "task 1", None, None).await;
    insert_block(&pool, "BS_BLK2", "content", "task 2", None, None).await;
    insert_block(&pool, "BS_BLK3", "content", "task 3", None, None).await;

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-09-01")
        .bind("BS_BLK1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-09-01")
        .bind("BS_BLK2")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-09-01")
        .bind("BS_BLK3")
        .bind("property:deadline")
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let result =
        count_agenda_batch_by_source_inner(&pool, vec!["2025-09-01".into()], &test_space_scope())
            .await
            .unwrap();

    let day = result.get("2025-09-01").expect("date should be present");
    assert_eq!(
        day.get("column:due_date"),
        Some(&1),
        "should have 1 due_date entry"
    );
    assert_eq!(
        day.get("column:scheduled_date"),
        Some(&1),
        "should have 1 scheduled_date entry"
    );
    assert_eq!(
        day.get("property:deadline"),
        Some(&1),
        "should have 1 property:deadline entry"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_excludes_deleted() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "BSD_LIVE", "content", "live", None, None).await;
    insert_block(&pool, "BSD_DEL", "content", "deleted", None, None).await;

    sqlx::query("UPDATE blocks SET deleted_at = 1735689600000 WHERE id = 'BSD_DEL'")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-09-02")
        .bind("BSD_LIVE")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-09-02")
        .bind("BSD_DEL")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let result =
        count_agenda_batch_by_source_inner(&pool, vec!["2025-09-02".into()], &test_space_scope())
            .await
            .unwrap();

    let day = result.get("2025-09-02").expect("date should be present");
    assert_eq!(
        day.get("column:due_date"),
        Some(&1),
        "only non-deleted block should be counted"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_leaves_out_finished_and_cancelled_tasks() {
    let (pool, _dir) = test_pool().await;

    // The second date holds finished tasks only, so it has no entry at all.
    for (id, date, state) in [
        ("BSC_NONE", "2025-09-03", None),
        ("BSC_TODO", "2025-09-03", Some("TODO")),
        ("BSC_DOING", "2025-09-03", Some("DOING")),
        ("BSC_DONE", "2025-09-03", Some("DONE")),
        ("BSC_CANCELLED", "2025-09-03", Some("CANCELLED")),
        ("BSC_DONE_2", "2025-09-04", Some("DONE")),
        ("BSC_CANCELLED_2", "2025-09-04", Some("CANCELLED")),
    ] {
        insert_block(&pool, id, "content", "task", None, None).await;
        sqlx::query("UPDATE blocks SET todo_state = ? WHERE id = ?")
            .bind(state)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
            .bind(date)
            .bind(id)
            .bind("column:due_date")
            .execute(&pool)
            .await
            .unwrap();
    }

    assign_all_to_test_space(&pool).await;
    let result = count_agenda_batch_by_source_inner(
        &pool,
        vec!["2025-09-03".into(), "2025-09-04".into()],
        &test_space_scope(),
    )
    .await
    .unwrap();

    assert_eq!(
        result,
        HashMap::from([(
            "2025-09-03".to_owned(),
            HashMap::from([("column:due_date".to_owned(), 3)])
        )]),
        "only the undone tasks and the plain dated block count"
    );
}

/// The views list a task by its due or scheduled date, so its count is there
/// too, though the cache has it under a property or a tag of that date.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_counts_a_task_by_the_date_that_lists_it() {
    let (pool, _dir) = test_pool().await;
    let (day, other) = ("2025-09-03", "2025-09-20");
    for (id, state, due, scheduled, source) in [
        (
            "BSL_DUE",
            Some("TODO"),
            Some(day),
            None,
            "property:deadline",
        ),
        ("BSL_BOTH", Some("DOING"), Some(day), Some(day), "tag:T1"),
        (
            "BSL_PLAN",
            Some("TODO"),
            Some(other),
            Some(day),
            "property:deadline",
        ),
        (
            "BSL_PLAN_ONLY",
            Some("TODO"),
            None,
            Some(day),
            "column:scheduled_date",
        ),
        (
            "BSL_PROPERTY",
            Some("TODO"),
            Some(other),
            None,
            "property:deadline",
        ),
        ("BSL_LINE", None, Some(day), None, "property:deadline"),
        ("BSL_PLAN_LINE", None, None, Some(day), "property:deadline"),
        ("BSL_DUE_LINE", None, Some(day), None, "column:due_date"),
    ] {
        insert_block(&pool, id, "content", "text", None, None).await;
        sqlx::query(
            "UPDATE blocks SET todo_state = ?, due_date = ?, scheduled_date = ? WHERE id = ?",
        )
        .bind(state)
        .bind(due)
        .bind(scheduled)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
            .bind(day)
            .bind(id)
            .bind(source)
            .execute(&pool)
            .await
            .unwrap();
    }

    assign_all_to_test_space(&pool).await;
    let result = count_agenda_batch_by_source_inner(&pool, vec![day.into()], &test_space_scope())
        .await
        .unwrap();

    assert_eq!(
        result,
        HashMap::from([(
            day.to_owned(),
            HashMap::from([
                ("column:due_date".to_owned(), 3),
                ("column:scheduled_date".to_owned(), 2),
                ("property:deadline".to_owned(), 3),
            ])
        )])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_single_date_returns_expected_counts() {
    // Regression test for json_each conversion preserves single-date semantics.
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "SGL_BLK1", "content", "t1", None, None).await;
    insert_block(&pool, "SGL_BLK2", "content", "t2", None, None).await;

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-10-01")
        .bind("SGL_BLK1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-10-01")
        .bind("SGL_BLK2")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let result =
        count_agenda_batch_by_source_inner(&pool, vec!["2025-10-01".into()], &test_space_scope())
            .await
            .unwrap();

    assert_eq!(result.len(), 1, "result contains exactly one date");
    let day = result.get("2025-10-01").expect("date should be present");
    assert_eq!(day.len(), 1, "day contains exactly one source bucket");
    assert_eq!(
        day.get("column:due_date"),
        Some(&2),
        "single-date query returns correct aggregated count"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_missing_dates_not_in_result() {
    // Regression test for dates with no agenda entries are omitted.
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "MIS_BLK", "content", "t", None, None).await;
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-11-01")
        .bind("MIS_BLK")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let result = count_agenda_batch_by_source_inner(
        &pool,
        vec![
            "2025-11-01".into(),
            "2025-11-02".into(),
            "2025-11-03".into(),
        ],
        &test_space_scope(),
    )
    .await
    .unwrap();

    assert_eq!(result.len(), 1, "only the one populated date is returned");
    assert!(
        result.contains_key("2025-11-01"),
        "populated date must be present"
    );
    assert!(
        !result.contains_key("2025-11-02"),
        "missing dates must not appear in result"
    );
    assert!(
        !result.contains_key("2025-11-03"),
        "missing dates must not appear in result"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_large_input_beyond_sqlite_param_limit() {
    // Regression test for json_each avoids the SQLite ~999 bind-parameter
    // limit that the old `IN (?, ?, …)` format-string approach hit at scale.
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "BIGAG_BLK1", "content", "t1", None, None).await;
    insert_block(&pool, "BIGAG_BLK2", "content", "t2", None, None).await;

    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-12-25")
        .bind("BIGAG_BLK1")
        .bind("column:due_date")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind("2025-12-26")
        .bind("BIGAG_BLK2")
        .bind("column:scheduled_date")
        .execute(&pool)
        .await
        .unwrap();

    // Build a list of 998 distinct dates in 2030 (all valid YYYY-MM-DD),
    // plus our two real dates, for 1000 total — beyond the old ~999
    // bind-parameter limit that the `IN (?, ?, …)` approach hit. None of the
    // 998 will match.
    let mut dates: Vec<String> = Vec::with_capacity(1000);
    let mut day = chrono::NaiveDate::from_ymd_opt(2030, 1, 1).unwrap();
    for _ in 0..998 {
        dates.push(day.format("%Y-%m-%d").to_string());
        day = day.succ_opt().unwrap();
    }
    dates.push("2025-12-25".into());
    dates.push("2025-12-26".into());

    assign_all_to_test_space(&pool).await;
    let result = count_agenda_batch_by_source_inner(&pool, dates, &test_space_scope())
        .await
        .unwrap();

    assert_eq!(result.len(), 2, "only two dates have agenda entries");
    assert_eq!(
        result
            .get("2025-12-25")
            .and_then(|d| d.get("column:due_date")),
        Some(&1),
        "2025-12-25 has one due_date entry"
    );
    assert_eq!(
        result
            .get("2025-12-26")
            .and_then(|d| d.get("column:scheduled_date")),
        Some(&1),
        "2025-12-26 has one scheduled_date entry"
    );
}

// ======================================================================
// list_projected_agenda — projected future occurrences (#644 task 8)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_returns_future_weekly_occurrences() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with a due date and repeat rule
    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Weekly task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set due date to 3 weeks before today so the weekly cadence
    // produces today as an exact hit, plus future weeks.
    let today = chrono::Local::now().date_naive();
    let due_date = (today - chrono::Duration::days(21))
        .format("%Y-%m-%d")
        .to_string();
    set_due_date_inner(&pool, DEV, &mat, resp.id.as_str().into(), Some(due_date))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat=weekly
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set todo_state=TODO
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Project 4 weeks ahead from today
    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(28))
        .format("%Y-%m-%d")
        .to_string();
    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(&pool, start, end, None, None, &test_space_scope())
        .await
        .unwrap()
        .items;

    // Weekly cadence with due_date = today - 21d projects onto today,
    // today + 7, +14, +21, +28 — all five hits fall in the inclusive
    // [today, today + 28] window the query filters on.
    assert_eq!(
        entries.len(),
        5,
        "weekly projection over 28 days yields exactly 5 entries, got {}",
        entries.len()
    );
    let expected_first = today.format("%Y-%m-%d").to_string();
    let expected_second = (today + chrono::Duration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    let expected_third = (today + chrono::Duration::days(14))
        .format("%Y-%m-%d")
        .to_string();
    assert_eq!(
        entries[0].projected_date, expected_first,
        "first projection"
    );
    assert_eq!(
        entries[1].projected_date, expected_second,
        "second projection"
    );
    assert_eq!(
        entries[2].projected_date, expected_third,
        "third projection"
    );
    assert_eq!(
        entries[0].source, "due_date",
        "projection source should be due_date"
    );
    assert_eq!(
        entries[0].block.id.as_str(),
        resp.id.as_str(),
        "projected block id should match original"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_respects_repeat_until_end_condition() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Limited task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some({
            let today = chrono::Local::now().date_naive();
            (today - chrono::Duration::days(14))
                .format("%Y-%m-%d")
                .to_string()
        }),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat-until to today + 8 days (should allow exactly 2 weekly occurrences:
    // today and today+7, since today+7 < today+8 but today+14 > today+8)
    let today = chrono::Local::now().date_naive();
    let until_date = (today + chrono::Duration::days(8))
        .format("%Y-%m-%d")
        .to_string();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-until".into(),
        None,
        None,
        Some(until_date),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(60))
        .format("%Y-%m-%d")
        .to_string();
    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(&pool, start, end, None, None, &test_space_scope())
        .await
        .unwrap()
        .items;

    assert_eq!(
        entries.len(),
        2,
        "should stop at repeat-until date: {entries:?}"
    );
    let expected_first = today.format("%Y-%m-%d").to_string();
    let expected_second = (today + chrono::Duration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    assert_eq!(
        entries[0].projected_date, expected_first,
        "first projection before until date"
    );
    assert_eq!(
        entries[1].projected_date, expected_second,
        "second projection before until date"
    );

    mat.shutdown();
}

// Re-enabled in session 559 — `list_projected_agenda_on_the_fly`
// no longer reads `chrono::Local::now()` directly; `today` is threaded in
// from `list_projected_agenda_inner_with_today` so this test can pin a
// fake today and the assertion stops drifting as the system clock advances.
//
// The repeat rule is `daily` (default mode — no `.+` or `++` prefix), so
// `today` does not change the projected dates; we still pin it to
// 2026-04-06 (the due date) for documentation, and to make the test robust
// against any future change that adds a "skip past today" behavior in
// default mode.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_respects_repeat_count_end_condition() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Counted task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat-count=3, repeat-seq=1 (1 occurrence done, 2 remaining)
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-count".into(),
        None,
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-seq".into(),
        None,
        Some(1.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Bypass the projected_agenda_cache (which itself reads
    // `chrono::Local::now()` during rebuild and was populated as a side
    // effect of the `set_property` ops above). Calling `_on_the_fly`
    // directly with a pinned `today` keeps the assertion stable across
    // system-clock advances. See the doc comment on
    // `list_projected_agenda_on_the_fly` for the full rationale.
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 4, 6).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 4, 7).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 4, 30).unwrap();
    let entries = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap()
    .items;

    assert_eq!(
        entries.len(),
        2,
        "should project only 2 remaining occurrences (count=3, seq=1)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_skips_done_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Done task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Mark as DONE — should be excluded from projection
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-05-04".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;

    // The original block is DONE, but set_todo_state may have created a new
    // TODO sibling with repeat. Filter to only entries from our block.
    let from_original: Vec<_> = entries
        .iter()
        .filter(|e| e.block.id.as_str() == resp.id.as_str())
        .collect();
    assert!(
        from_original.is_empty(),
        "DONE blocks should not be projected"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_validates_date_range() {
    let (pool, _dir) = test_pool().await;

    // Invalid date format
    let result = list_projected_agenda_inner(
        &pool,
        "not-a-date".into(),
        "2026-04-30".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "should reject invalid date"
    );

    // Start > end
    let result = list_projected_agenda_inner(
        &pool,
        "2026-05-01".into(),
        "2026-04-01".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "should reject start > end"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_empty_when_no_repeating_blocks() {
    let (pool, _dir) = test_pool().await;

    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-01".into(),
        "2026-04-30".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;

    assert!(
        entries.is_empty(),
        "should return empty when no repeating blocks exist"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_dot_plus_mode_projects_from_today() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Water plants".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Due date far in the past
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2025-01-01".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // From-completion mode: shifts from today
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some(".+weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Query a wide range that includes today + several weeks
    let today = chrono::Local::now().date_naive();
    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(60))
        .format("%Y-%m-%d")
        .to_string();

    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(&pool, start, end, None, None, &test_space_scope())
        .await
        .unwrap()
        .items;

    // .+ mode shifts from today, so first projection must be exactly today+7d
    assert!(!entries.is_empty(), ".+ mode should produce projections");
    let first_date =
        chrono::NaiveDate::parse_from_str(&entries[0].projected_date, "%Y-%m-%d").unwrap();
    assert_eq!(
        first_date,
        today + chrono::Duration::days(7),
        ".+ weekly first projection must be exactly today+7, got {first_date}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_plus_plus_mode_catches_up_to_today() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Catch-up task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Due date far in the past
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2025-01-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // ++ mode: advance on original cadence until > today
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("++weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let today = chrono::Local::now().date_naive();
    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();

    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(&pool, start, end, None, None, &test_space_scope())
        .await
        .unwrap()
        .items;

    // ++ mode should produce dates on the original Monday cadence.
    // Derive the first date on the 2025-01-06 weekly lattice that is strictly
    // after today: base + 7k days for the smallest k such that base + 7k > today.
    assert!(!entries.is_empty(), "++ mode should produce projections");
    let first_date =
        chrono::NaiveDate::parse_from_str(&entries[0].projected_date, "%Y-%m-%d").unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2025, 1, 6).unwrap();
    let days_since_base = (today - base).num_days();
    let k = (days_since_base / 7) + 1; // first k with base + 7k > today
    let expected_first = base + chrono::Duration::days(7 * k);
    assert_eq!(
        first_date, expected_first,
        "++ weekly from 2025-01-06 first in-range date must be {expected_first}, got {first_date}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_both_date_columns_produce_separate_entries() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Dual dates".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("weekly".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-20".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;

    // Should have entries from both due_date and scheduled_date.
    // Base date 2026-04-06, weekly: hits are 2026-04-13, 2026-04-20, 2026-04-27...
    // Range [2026-04-07, 2026-04-20] (both endpoints inclusive) → 2 hits per source.
    let due_entries: Vec<_> = entries.iter().filter(|e| e.source == "due_date").collect();
    let sched_entries: Vec<_> = entries
        .iter()
        .filter(|e| e.source == "scheduled_date")
        .collect();
    assert_eq!(
        due_entries.len(),
        2,
        "expected exactly 2 due_date weekly hits (2026-04-13, 2026-04-20) in the range"
    );
    assert_eq!(
        sched_entries.len(),
        2,
        "expected exactly 2 scheduled_date weekly hits (2026-04-13, 2026-04-20) in the range"
    );
    // Pin the exact projected dates.
    assert_eq!(
        due_entries[0].projected_date, "2026-04-13",
        "first due_date hit should be 2026-04-13"
    );
    assert_eq!(
        due_entries[1].projected_date, "2026-04-20",
        "second due_date hit should be 2026-04-20"
    );
    assert_eq!(
        sched_entries[0].projected_date, "2026-04-13",
        "first scheduled_date hit should be 2026-04-13"
    );
    assert_eq!(
        sched_entries[1].projected_date, "2026-04-20",
        "second scheduled_date hit should be 2026-04-20"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_exhausted_count_returns_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Exhausted".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // repeat-count=3, repeat-seq=3 → exhausted
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-count".into(),
        None,
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-seq".into(),
        None,
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-30".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;

    let from_block: Vec<_> = entries
        .iter()
        .filter(|e| e.block.id.as_str() == resp.id.as_str())
        .collect();
    assert!(
        from_block.is_empty(),
        "exhausted repeat-count should produce zero projections"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_limit_caps_results() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Daily task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Request 365 days of daily projections but limit to 5
    assign_all_to_test_space(&pool).await;
    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2027-04-06".into(),
        None,
        Some(5),
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;

    assert_eq!(entries.len(), 5, "limit should cap results to 5");

    mat.shutdown();
}

// The on-the-fly emit closure was restructured so the heavy
// block-row clone happens only for ACCEPTED entries (after the cursor/cap
// decision), not for every one of the up-to-10k projected occurrences. This
// is a pure perf refactor; the accepted page — entries, order, and cursor —
// must be byte-for-byte identical to the pre-refactor sort-then-truncate
// behaviour. This test pins that page for a daily repeater whose projected
// count (24 occurrences in range) far exceeds the page size (limit 5), and
// then walks the cursor to confirm the full sequence reassembles with no gap
// / duplicate / reorder across the page boundary.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_on_the_fly_page_and_cursor_stable_when_over_page_size() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        // Non-trivial content so the deferred clone has a real String to copy;
        // its survival in the accepted entries also proves the lazy `build`
        // closure carries the full block row through.
        "Daily standup — long-ish content body to exercise the String clone".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Pinned today + a 24-day inclusive window → daily rule emits exactly 24
    // in-range occurrences (2026-04-07 .. 2026-04-30), well over the 5-entry
    // page size. Call `_on_the_fly` directly with a pinned `today` so the
    // assertion does not drift with the system clock (mirrors
    // `projected_agenda_respects_repeat_count_end_condition`).
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 4, 6).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 4, 7).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 4, 30).unwrap();

    // The full expected in-range sequence (the sort-then-truncate ground
    // truth): every day from 2026-04-07 to 2026-04-30 inclusive.
    let mut expected_dates: Vec<String> = Vec::new();
    let mut d = range_start;
    while d <= range_end {
        expected_dates.push(d.format("%Y-%m-%d").to_string());
        d = d.succ_opt().unwrap();
    }
    assert_eq!(expected_dates.len(), 24, "sanity: 24 daily in-range hits");

    // Walk the cursor, accumulating every entry across pages. Each page is
    // capped at 5; the restructured cap/cursor logic must hand back the same
    // ordered slice the old code produced.
    let mut collected: Vec<agaric_store::pagination::ActiveProjectedAgendaEntry> = Vec::new();
    let mut cursor: Option<agaric_store::pagination::Cursor> = None;
    let mut pages = 0;
    loop {
        let page = list_projected_agenda_on_the_fly(
            &pool,
            range_start,
            range_end,
            5,
            pinned_today,
            cursor.as_ref(),
            None,
        )
        .await
        .unwrap();
        pages += 1;
        assert!(
            page.items.len() <= 5,
            "each page must respect the size cap (limit 5)"
        );
        // Every entry on the page carries the full (cloned) block row + the
        // formatted date the cheap key was derived from.
        for e in &page.items {
            assert_eq!(
                e.block.id.as_str(),
                resp.id.as_str(),
                "accepted entry must carry the source block row (deferred clone)"
            );
            assert_eq!(e.source, "due_date");
        }
        let has_more = page.has_more;
        let next = page.next_cursor.clone();
        collected.extend(page.items);
        if !has_more {
            assert!(next.is_none(), "no cursor when no more pages");
            break;
        }
        let next = next.expect("has_more implies a next_cursor");
        cursor = Some(agaric_store::pagination::Cursor::decode(&next).unwrap());
        assert!(pages < 20, "pagination must terminate");
    }

    // 24 occurrences / 5 per page → 5 pages (5+5+5+5+4).
    assert_eq!(pages, 5, "24 entries at 5/page must paginate in 5 pages");
    let got_dates: Vec<String> = collected.iter().map(|e| e.projected_date.clone()).collect();
    assert_eq!(
        got_dates, expected_dates,
        "cursor-walked sequence must equal the full ordered ground-truth \
         (no gap / duplicate / reorder across page boundaries)"
    );

    mat.shutdown();
}

// ======================================================================
// Template-page filtering (spec line 812)
// ======================================================================
//
// `list_projected_agenda_inner` — and by extension every downstream
// Agenda consumer, including the Google Calendar push — must
// exclude blocks whose owning page carries a `template` property so
// template scaffolding never surfaces in agenda output.
// These tests pin the filter in place on both branches of
// `list_projected_agenda_inner`: the on-the-fly fallback (empty cache)
// and the `projected_agenda_cache` read path (populated cache).

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_excludes_blocks_under_template_page() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page, mark it as a template, then create a repeating
    // task nested inside it.  Both blocks go through the real command
    // layer so `page_id` is populated correctly (migration 0027).
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Template library page".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.id.as_str().into(),
        "template".into(),
        Some("true".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Recurring template task".into(),
        Some(page.id.clone()),
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assign_all_to_test_space(&pool).await;
    // Cache path: the materializer has populated `projected_agenda_cache`
    // for the repeating task.  With the template filter, nothing should
    // come back.
    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-14".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;
    assert_eq!(
        entries.len(),
        0,
        "blocks under a template page must not surface via projected_agenda_cache"
    );

    // On-the-fly path: clear the cache and re-query.  The fallback
    // branch must apply the same filter.
    sqlx::query("DELETE FROM projected_agenda_cache")
        .execute(&pool)
        .await
        .unwrap();
    let entries_on_fly = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-14".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;
    assert_eq!(
        entries_on_fly.len(),
        0,
        "blocks under a template page must not surface via the on-the-fly fallback"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_includes_block_after_template_property_removed() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Same setup as above: template page → repeating child task.
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Was a template".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.id.as_str().into(),
        "template".into(),
        Some("true".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Now a real task".into(),
        Some(page.id.clone()),
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("2026-04-06".into()),
    )
    .await
    .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Sanity: with the template property set, the task is filtered out.
    assign_all_to_test_space(&pool).await;
    let filtered = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-10".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;
    assert_eq!(filtered.len(), 0);

    // Remove the template property and the task must re-enter the
    // agenda (on-the-fly path — we clear the cache to keep the test
    // deterministic).
    delete_property_inner(&pool, DEV, &mat, page.id.as_str().into(), "template".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    sqlx::query("DELETE FROM projected_agenda_cache")
        .execute(&pool)
        .await
        .unwrap();

    let entries = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-10".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap()
    .items;
    assert_eq!(
        entries.len(),
        4,
        "expected four daily projections (2026-04-07..2026-04-10) once template flag is cleared"
    );
    for entry in &entries {
        assert_eq!(entry.block.id.as_str(), task.id.as_str());
    }

    mat.shutdown();
}

// ======================================================================
// list_undated_tasks
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_returns_tasks_without_dates() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page and a content block with a TODO state but no dates
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "TaskPage".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "undated task".into(),
        Some(page.id.clone()),
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    assign_all_to_test_space(&pool).await;
    let resp = list_undated_tasks_inner(&pool, None, None, &test_space_scope())
        .await
        .unwrap();
    assert_eq!(
        resp.items.len(),
        1,
        "should return exactly one undated task"
    );
    assert_eq!(
        resp.items[0].id, task.id,
        "returned task id should match the created task"
    );
    assert_eq!(
        resp.items[0].todo_state.as_deref(),
        Some("TODO"),
        "returned task should have TODO state"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_excludes_dated_tasks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a content block with TODO state AND a due_date
    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "dated task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("2025-06-01".into()),
    )
    .await
    .unwrap();

    assign_all_to_test_space(&pool).await;
    let resp = list_undated_tasks_inner(&pool, None, None, &test_space_scope())
        .await
        .unwrap();
    assert!(
        resp.items.is_empty(),
        "tasks with due_date should be excluded"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_excludes_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "to delete".into(),
        None,
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    delete_block_inner(&pool, DEV, &mat, task.id.clone())
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let resp = list_undated_tasks_inner(&pool, None, None, &test_space_scope())
        .await
        .unwrap();
    assert!(resp.items.is_empty(), "deleted blocks should be excluded");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_pagination() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create 3 undated tasks
    for i in 0..3 {
        let task = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("task {i}"),
            None,
            None,
        )
        .await
        .unwrap();
        set_todo_state_inner(
            &pool,
            DEV,
            &mat,
            task.id.as_str().into(),
            Some("TODO".into()),
        )
        .await
        .unwrap();
    }

    // Page 1: limit = 2
    assign_all_to_test_space(&pool).await;
    let page1 = list_undated_tasks_inner(&pool, None, Some(2), &test_space_scope())
        .await
        .unwrap();
    assert_eq!(page1.items.len(), 2, "first page should contain 2 items");
    assert!(
        page1.has_more,
        "first page should indicate more results available"
    );
    assert!(
        page1.next_cursor.is_some(),
        "first page should provide a cursor for next page"
    );

    // Page 2: use cursor
    let page2 = list_undated_tasks_inner(&pool, page1.next_cursor, Some(2), &test_space_scope())
        .await
        .unwrap();
    assert_eq!(
        page2.items.len(),
        1,
        "second page should contain the remaining 1 item"
    );
    assert!(
        !page2.has_more,
        "second page should indicate no more results"
    );

    mat.shutdown();
}

// ======================================================================
// List_projected_agenda cursor pagination
// ======================================================================
//
// Previously the inner returned a flat `Vec<ProjectedAgendaEntry>` clamped
// to 500 entries with no escape hatch — entries beyond the cap were
// Silently dropped. changes the return type to a cursor-paginated
// `PageResponse` so callers can page past the cap, matching AGENTS.md
// invariant #3.
//
// Both tests seed >limit entries via repeating tasks projected over a
// long range, then assert (a) the first page's `next_cursor`/`has_more`
// flags are populated and (b) walking via successive cursor calls
// returns every entry exactly once with no overlap and no skips.

/// Helper: seed a single repeating block with a daily cadence anchored
/// before `today` so the on-the-fly fallback projects every day in the
/// requested range. Returns the block id.
async fn seed_daily_repeating_block(
    pool: &sqlx::SqlitePool,
    mat: &Materializer,
    label: &str,
    days_before_today: i64,
) -> String {
    let resp = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        format!("M25 {label}"),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let today = chrono::Local::now().date_naive();
    let due = (today - chrono::Duration::days(days_before_today))
        .format("%Y-%m-%d")
        .to_string();
    set_due_date_inner(pool, DEV, mat, resp.id.as_str().into(), Some(due))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        pool,
        DEV,
        mat,
        resp.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(pool, DEV, mat, resp.id.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    resp.id.to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_returns_next_cursor_when_capped() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Seed one daily-repeating block. Over 30 days that yields 30
    // projected entries — well above the limit of 5 we'll request.
    let _id = seed_daily_repeating_block(&pool, &mat, "capped", 1).await;

    let today = chrono::Local::now().date_naive();
    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();

    assign_all_to_test_space(&pool).await;
    let page1 = list_projected_agenda_inner(&pool, start, end, None, Some(5), &test_space_scope())
        .await
        .unwrap();
    assert_eq!(
        page1.items.len(),
        5,
        "first page should contain exactly the requested 5 entries (got {})",
        page1.items.len()
    );
    assert!(
        page1.has_more,
        "has_more must be true when more entries remain past the page cap"
    );
    assert!(
        page1.next_cursor.is_some(),
        "next_cursor must be populated when has_more is true so callers can page"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_walks_pages_correctly() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Seed one daily-repeating block whose due_date is one day before
    // today. The default-mode loop shifts BEFORE the in-range check, so
    // anchoring at today-1 makes today the first projection — across a
    // 9-day inclusive range [today, today+8] the cadence yields exactly
    // 9 entries. With limit=4 that becomes three pages: [4, 4, 1].
    let _id = seed_daily_repeating_block(&pool, &mat, "walk", 1).await;

    let today = chrono::Local::now().date_naive();
    let start = today.format("%Y-%m-%d").to_string();
    let end = (today + chrono::Duration::days(8))
        .format("%Y-%m-%d")
        .to_string();
    let page_size = 4;

    let mut walked: Vec<(String, String, String)> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut iterations = 0;
    assign_all_to_test_space(&pool).await;
    loop {
        iterations += 1;
        assert!(iterations < 10, "pagination must terminate (loop guard)");
        let page = list_projected_agenda_inner(
            &pool,
            start.clone(),
            end.clone(),
            cursor,
            Some(page_size),
            &test_space_scope(),
        )
        .await
        .unwrap();
        for entry in &page.items {
            walked.push((
                entry.projected_date.clone(),
                entry.block.id.as_str().into(),
                entry.source.clone(),
            ));
        }
        if !page.has_more {
            assert!(
                page.next_cursor.is_none(),
                "final page must not carry a next_cursor"
            );
            break;
        }
        cursor = page.next_cursor;
        assert!(cursor.is_some(), "intermediate page must have next_cursor");
    }

    assert_eq!(
        walked.len(),
        9,
        "walking all pages must yield exactly 9 entries (one daily projection per day in the inclusive 9-day range), got {}",
        walked.len()
    );

    // Strictly increasing on (projected_date, block_id) — same composite
    // keyset that the cursor encodes.
    for window in walked.windows(2) {
        let (a_date, a_id, _) = &window[0];
        let (b_date, b_id, _) = &window[1];
        assert!(
            (a_date.as_str(), a_id.as_str()) < (b_date.as_str(), b_id.as_str()),
            "pagination must yield strictly-increasing (date, block_id); \
             saw ({a_date}, {a_id}) → ({b_date}, {b_id})"
        );
    }

    // No duplicates across pages — every (date, id, source) appears once.
    let mut seen = std::collections::HashSet::new();
    for entry in &walked {
        assert!(
            seen.insert(entry.clone()),
            "duplicate entry across pages: {entry:?}"
        );
    }

    mat.shutdown();
}

// ======================================================================
// Shared fixture helper for the cross-space scoping tests
// ======================================================================

/// Fixture for the cross-space scoping tests below. Seeds the
/// two test space blocks (skipping space B when `b_ids` is empty so
/// the "nonexistent space" tests can reuse the helper without seeding
/// space B), then for each id in `a_ids` / `b_ids` invokes `seed` and
/// assigns the resulting block to `TEST_SPACE_ID` / `TEST_SPACE_B_ID`
/// respectively.
///
/// `seed` is responsible for the per-block setup the test needs
/// (insert_block + todo_state, seed_repeating_task, agenda_cache row,
/// etc.). The helper deliberately stays agnostic about block content
/// So all four sections can share it.
async fn seed_two_space_blocks<F>(pool: &sqlx::SqlitePool, a_ids: &[&str], b_ids: &[&str], seed: F)
where
    F: AsyncFn(&sqlx::SqlitePool, &str),
{
    ensure_test_space(pool).await;
    if !b_ids.is_empty() {
        ensure_test_space_b(pool).await;
    }
    for id in a_ids {
        seed(pool, id).await;
        assign_to_space(pool, id, TEST_SPACE_ID).await;
    }
    for id in b_ids {
        seed(pool, id).await;
        assign_to_space(pool, id, TEST_SPACE_B_ID).await;
    }
}

// ======================================================================
// Space scoping for list_undated_tasks_inner
// ======================================================================
//
// These tests cover the `Some(space_id)` branch of
// `list_undated_tasks_inner` so the shared
// `(?N IS NULL OR COALESCE(b.page_id, b.id) IN (...))` filter is
// verified end-to-end. They use raw `sqlx` inserts (via `insert_block`
// + `assign_to_space`) instead of `create_block_inner` because the
// command-layer path runs through `set_property_in_tx` which is
// already exercised by other tests; here we want to pin the read-side
// SQL filter only.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_returns_only_current_space_blocks_feat3p4() {
    let (pool, _dir) = test_pool().await;
    // Two undated tasks: one in space A, one in space B.
    seed_two_space_blocks(&pool, &["U_A1"], &["U_B1"], async |pool, id| {
        insert_block(pool, id, "content", "task", None, None).await;
        sqlx::query("UPDATE blocks SET todo_state = 'TODO' WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    })
    .await;

    let resp = list_undated_tasks_inner(
        &pool,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(
        ids,
        vec!["U_A1"],
        "space A filter must return exactly the A task; got {ids:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_with_nonexistent_space_id_returns_empty_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["U_A1"], &[], async |pool, id| {
        insert_block(pool, id, "content", "task", None, None).await;
        sqlx::query("UPDATE blocks SET todo_state = 'TODO' WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    })
    .await;

    let resp = list_undated_tasks_inner(
        &pool,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted("DOES_NOT_EXIST")),
    )
    .await
    .unwrap();
    assert!(
        resp.items.is_empty(),
        "nonexistent space must return zero rows, not error; got {} items",
        resp.items.len()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_undated_tasks_disjointness_feat3p4() {
    let (pool, _dir) = test_pool().await;
    // Multiple tasks per space to make the disjointness assertion meaningful.
    seed_two_space_blocks(
        &pool,
        &["U_A1", "U_A2", "U_A3"],
        &["U_B1", "U_B2"],
        async |pool, id| {
            insert_block(pool, id, "content", "task", None, None).await;
            sqlx::query("UPDATE blocks SET todo_state = 'TODO' WHERE id = ?")
                .bind(id)
                .execute(pool)
                .await
                .unwrap();
        },
    )
    .await;

    let a = list_undated_tasks_inner(
        &pool,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let b = list_undated_tasks_inner(
        &pool,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_B_ID)),
    )
    .await
    .unwrap();
    let a_ids: std::collections::HashSet<&str> = a.items.iter().map(|b| b.id.as_str()).collect();
    let b_ids: std::collections::HashSet<&str> = b.items.iter().map(|b| b.id.as_str()).collect();
    assert!(
        a_ids.is_disjoint(&b_ids),
        "list_undated_tasks queries scoped to disjoint spaces must \
         return disjoint result sets; intersection = {:?}",
        a_ids.intersection(&b_ids).collect::<Vec<_>>()
    );
    assert_eq!(a_ids.len(), 3, "expected 3 A tasks; got {a_ids:?}");
    assert_eq!(b_ids.len(), 2, "expected 2 B tasks; got {b_ids:?}");
}

// ======================================================================
// Space scoping for list_projected_agenda_inner
// ======================================================================
//
// These tests pin the on-the-fly fallback's space filter (the cache
// branch is exercised separately via the templates / template-page
// regression tests above). The on-the-fly path is reached when the
// cache is empty AND no cursor is supplied — using raw `sqlx` inserts
// for the repeating block guarantees the materializer hasn't populated
// `projected_agenda_cache`.

/// Insert a content block with a `repeat = daily` property and the
/// given due_date, so `list_projected_agenda_inner`'s on-the-fly
/// fallback picks it up. Caller is responsible for seeding the space
/// block + the `space` ref property if the test needs space scoping.
///
/// Stamps `page_id = id` so the post-migration-0066
/// space filter (`b.page_id IN (...)`) resolves through the direct
/// space-property write the caller does afterwards. Pre-migration-0066 the
/// COALESCE wrapper fell back to `b.id` implicitly.
async fn seed_repeating_task(pool: &sqlx::SqlitePool, id: &str, due_date: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, due_date, todo_state, page_id) \
         VALUES (?, 'content', 'repeating task', ?, 'TODO', ?)",
    )
    .bind(id)
    .bind(due_date)
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_returns_only_current_space_blocks_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["P_A1"], &["P_B1"], async |pool, id| {
        seed_repeating_task(pool, id, "2026-04-07").await;
    })
    .await;

    let resp = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-09".into(),
        None,
        Some(50),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let ids: std::collections::HashSet<&str> =
        resp.items.iter().map(|e| e.block.id.as_str()).collect();
    assert!(
        ids.contains("P_A1"),
        "space A scope must include P_A1; got {ids:?}"
    );
    assert!(
        !ids.contains("P_B1"),
        "space A scope must exclude P_B1; got {ids:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_with_nonexistent_space_id_returns_empty_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["P_A1"], &[], async |pool, id| {
        seed_repeating_task(pool, id, "2026-04-07").await;
    })
    .await;

    let resp = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-09".into(),
        None,
        Some(50),
        &SpaceScope::Active(SpaceId::from_trusted("DOES_NOT_EXIST")),
    )
    .await
    .unwrap();
    assert!(
        resp.items.is_empty(),
        "nonexistent space must produce zero projections; got {} items",
        resp.items.len()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_disjointness_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["P_A1", "P_A2"], &["P_B1"], async |pool, id| {
        seed_repeating_task(pool, id, "2026-04-07").await;
    })
    .await;

    let a = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-08".into(),
        None,
        Some(50),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let b = list_projected_agenda_inner(
        &pool,
        "2026-04-07".into(),
        "2026-04-08".into(),
        None,
        Some(50),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_B_ID)),
    )
    .await
    .unwrap();
    let a_ids: std::collections::HashSet<&str> =
        a.items.iter().map(|e| e.block.id.as_str()).collect();
    let b_ids: std::collections::HashSet<&str> =
        b.items.iter().map(|e| e.block.id.as_str()).collect();
    assert!(
        a_ids.is_disjoint(&b_ids),
        "projected agenda queries scoped to disjoint spaces must \
         return disjoint block sets; intersection = {:?}",
        a_ids.intersection(&b_ids).collect::<Vec<_>>()
    );
    assert!(a_ids.contains("P_A1"));
    assert!(a_ids.contains("P_A2"));
    assert!(b_ids.contains("P_B1"));
}

// ======================================================================
// Space scoping for count_agenda_batch_by_source_inner
// ======================================================================

/// Seed an `agenda_cache` row for `block_id` on `date` with an explicit
/// `source` (e.g. "property:scheduled_date").
async fn insert_agenda_cache_row_with_source(
    pool: &sqlx::SqlitePool,
    date: &str,
    block_id: &str,
    source: &str,
) {
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
        .bind(date)
        .bind(block_id)
        .bind(source)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_returns_only_current_space_blocks_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["CAS_A1"], &["CAS_B1"], async |pool, id| {
        insert_block(pool, id, "content", "x", None, None).await;
        insert_agenda_cache_row_with_source(pool, "2025-09-15", id, "property:due_date").await;
    })
    .await;

    let result = count_agenda_batch_by_source_inner(
        &pool,
        vec!["2025-09-15".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let inner = result
        .get("2025-09-15")
        .expect("date must be present in scoped result");
    assert_eq!(inner.get("property:due_date"), Some(&1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_with_nonexistent_space_id_returns_empty_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(&pool, &["CAS_A1"], &[], async |pool, id| {
        insert_block(pool, id, "content", "x", None, None).await;
        insert_agenda_cache_row_with_source(pool, "2025-09-15", id, "property:due_date").await;
    })
    .await;

    let result = count_agenda_batch_by_source_inner(
        &pool,
        vec!["2025-09-15".into()],
        &SpaceScope::Active(SpaceId::from_trusted("01NONEXISTENT0000000000000")),
    )
    .await
    .unwrap();
    assert!(result.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn count_agenda_batch_by_source_disjointness_feat3p4() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_blocks(
        &pool,
        &["CAS_A1", "CAS_A2", "CAS_A3"],
        &["CAS_B1", "CAS_B2"],
        async |pool, id| {
            insert_block(pool, id, "content", "x", None, None).await;
            insert_agenda_cache_row_with_source(pool, "2025-09-16", id, "property:due_date").await;
        },
    )
    .await;

    let dates = vec!["2025-09-16".into()];
    let a = count_agenda_batch_by_source_inner(
        &pool,
        dates.clone(),
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    let b = count_agenda_batch_by_source_inner(
        &pool,
        dates,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_B_ID)),
    )
    .await
    .unwrap();
    assert_eq!(a["2025-09-16"]["property:due_date"], 3);
    assert_eq!(b["2025-09-16"]["property:due_date"], 2);
}

// ======================================================================
// Projected agenda parity: cached path vs on-the-fly path
// ======================================================================
//
// `list_projected_agenda_inner` has two independent code paths that
// compute projected agenda entries: the cached path (single SQL query
// against `projected_agenda_cache`, populated by
// `cache::projected_agenda::rebuild_projected_agenda_cache`) and the
// on-the-fly fallback (in-memory recurrence projection in
// `list_projected_agenda_on_the_fly`). The recurrence semantics
// (`.+` / `++` / default modes, `repeat-until` / `repeat-count` end
// conditions) are duplicated across both, so a bugfix on one is easy
// to miss on the other.
//
// This test pins the fixture in 2050 so all due_dates are stable for
// ~25 years regardless of `chrono::Local::now()`, then asserts that the
// cached path (after rebuild) and the directly-invoked on-the-fly path
// return identical `(block_id, projected_date, source)` tuples for the
// same range. Visibility note: `list_projected_agenda_on_the_fly` is
// already `pub(crate)` and re-exported under `#[cfg(test)]` from
// `commands::mod`, so no production-code visibility lift
// is required for this test.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_cached_equals_on_the_fly() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Fixture: 5 blocks covering each repeat surface that has historically
    // drifted between the two paths. All due/scheduled dates pinned to
    // 2050 so the fixture is stable for ~25 years.
    //
    // Block A — due_date=2050-04-06, repeat=daily,  repeat-count=5
    // Block B — scheduled_date=2050-04-10, repeat=weekly, repeat-until=2050-05-01
    // Block C — due_date=2050-04-15, repeat=+3d,   repeat-count=3
    // Block D — due_date=2050-04-20, repeat=.+1w   (completion-based mode)
    // Block E — due_date=2050-04-25, repeat=++1w   (skip-past-today mode)
    //
    // Note: the plan wrote `.+ 1w` / `++ 1w` (with a space).
    // `recurrence::parser::shift_date_once` does not accept that format —
    // after the `.+` / `++` prefix is stripped, the residual ` 1w` fails
    // to parse (leading space). The supported formats are `.+1w` / `++1w`
    // (no space) or `.+weekly` / `++weekly`. Using the no-space form here
    // so the projection actually advances and the dot_plus / plus_plus
    // drift surfaces are genuinely exercised. This matches the existing
    // recurrence test conventions in `src/recurrence/tests.rs`
    // (`.+weekly`, `++weekly`, `.+3d`, `++daily`).

    // -- Block A: daily + repeat-count=5 --
    let a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "A daily count=5".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        a.id.as_str().into(),
        Some("2050-04-06".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        a.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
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
        a.id.as_str().into(),
        "repeat-count".into(),
        None,
        Some(5.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // -- Block B: weekly + repeat-until=2050-05-01, scheduled_date base --
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B weekly until".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    // No `set_scheduled_date_inner` helper — write directly via
    // set_property_inner with key='scheduled' or use the column. The
    // production path syncs `scheduled_date` from `block_properties` on
    // `set_property` for the `scheduled` reserved key. Use the column
    // directly for simplicity since both paths read `b.scheduled_date`.
    sqlx::query("UPDATE blocks SET scheduled_date = ? WHERE id = ?")
        .bind("2050-04-10")
        .bind(&b.id)
        .execute(&pool)
        .await
        .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b.id.as_str().into(),
        "repeat".into(),
        Some("weekly".into()),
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
        b.id.as_str().into(),
        "repeat-until".into(),
        None,
        None,
        Some("2050-05-01".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // -- Block C: +3d + repeat-count=3 --
    let c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "C +3d count=3".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        c.id.as_str().into(),
        Some("2050-04-15".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        c.id.as_str().into(),
        "repeat".into(),
        Some("+3d".into()),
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
        c.id.as_str().into(),
        "repeat-count".into(),
        None,
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // -- Block D: .+ 1w (completion-based mode) --
    let d = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "D dot-plus 1w".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        d.id.as_str().into(),
        Some("2050-04-20".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        d.id.as_str().into(),
        "repeat".into(),
        Some(".+1w".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // -- Block E: ++ 1w (skip-past-today mode) --
    let e = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "E plus-plus 1w".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        e.id.as_str().into(),
        Some("2050-04-25".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        e.id.as_str().into(),
        "repeat".into(),
        Some("++1w".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // 1. Rebuild the cache with a pinned `today`. Without
    //    this, the cache rebuild reads `chrono::Local::now()` and the
    //    fixture's 2050 dates fall outside the cache's 365-day horizon
    //    anchored at the device's wall clock — so the cache-or-fallback
    //    branch in `list_projected_agenda_inner` would silently fall
    //    through to on-the-fly and the test would be comparing two
    //    on-the-fly runs (with different `today` values). The
    //    `_with_today` variant mirrors `list_projected_agenda_inner_with_today`
    // .
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();

    // 2. Page through the cached path collecting all results. The range
    //    end sits at the bounded materialization's guaranteed-complete
    //    horizon (`pinned_today + HORIZON_DAYS`) so
    //    `list_projected_agenda_inner` serves the query FROM THE CACHE
    //    (a query past the horizon would route to on-the-fly, defeating
    //    the head-to-head). Within this window every fixture block has
    //    fewer than HORIZON_OCCURRENCES occurrences, so the cache (count-
    //    capped) and on-the-fly (range-clipped) paths emit the same set —
    //    parity is then a comparison on the shared
    //    `recurrence::project_block_dates` helper.
    let range_start = pinned_today;
    let range_end = pinned_today + chrono::Duration::days(agaric_store::cache::HORIZON_DAYS);
    let range_end_str = range_end.format("%Y-%m-%d").to_string();
    let mut cached_results = Vec::new();
    let mut cursor: Option<String> = None;
    assign_all_to_test_space(&pool).await;
    loop {
        let page = list_projected_agenda_inner(
            &pool,
            "2050-04-06".into(),
            range_end_str.clone(),
            cursor.clone(),
            Some(500),
            &test_space_scope(),
        )
        .await
        .unwrap();
        cached_results.extend(page.items);
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }

    // 3. Wipe the cache so the on-the-fly path runs unambiguously.
    sqlx::query("DELETE FROM projected_agenda_cache")
        .execute(&pool)
        .await
        .unwrap();

    // 4. Call the on-the-fly path directly with the same pinned `today`
    //    and matching range so `.+` / `++` mode anchors plus
    //    `[range_start, range_end]` clipping are byte-for-byte identical
    //    to the cache rebuild.
    let on_the_fly_results = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        500,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap()
    .items;

    // 5. The two paths must produce identical (block_id, projected_date,
    //    source) tuples in the same order. Mismatch ⇒ drift between the
    //    cache rebuild and the on-the-fly projector.
    //
    // First-run discovery (recorded as): Block D (`.+1w`
    // completion-based mode) emitted 112 entries via the cached path
    // but only 110 via on-the-fly across the original 390-day window —
    // a 2-entry drift in the dot-plus projection logic. The root cause
    // was duplicated per-block recurrence math: the cache clipped to
    // `today..horizon` while the on-the-fly path clipped to
    // `range_start..range_end`, and `today` was `Local::now()` in the
    // Cache vs the pinned fixture date in on-the-fly.
    // consolidated both into `recurrence::project_block_dates` so the
    // clip / mode / pre-emit semantics are now a single function the
    // two paths share — the drift surface is gone.
    let _ = (&a, &b, &c, &d, &e); // keep block bindings live for fixture readability
    assert_eq!(
        cached_results.len(),
        on_the_fly_results.len(),
        "cached and on-the-fly must return the same count"
    );
    for (i, (cached, otf)) in cached_results
        .iter()
        .zip(on_the_fly_results.iter())
        .enumerate()
    {
        assert_eq!(
            cached.block.id, otf.block.id,
            "entry {i}: block_id mismatch"
        );
        assert_eq!(
            cached.projected_date, otf.projected_date,
            "entry {i}: projected_date mismatch"
        );
        assert_eq!(cached.source, otf.source, "entry {i}: source mismatch");
    }

    mat.shutdown();
}

/// A query reaching PAST the bounded materialization horizon must
/// return complete results by falling back to on-the-fly projection, not a
/// truncated read of the count-capped cache.
#[tokio::test]
async fn projected_agenda_beyond_horizon_falls_back_to_on_the_fly() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A plain `daily` (default-mode ⇒ today-independent) block with no end
    // condition: an infinite series the cache truncates at
    // HORIZON_OCCURRENCES rows. Default mode means the projection does not
    // depend on `today`, so the cache rebuild (pinned today) and the
    // on-the-fly fallback (real device today, threaded by the guard) agree.
    let blk = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "daily forever".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = pinned_today.format("%Y-%m-%d").to_string();
    set_due_date_inner(&pool, DEV, &mat, blk.id.as_str().into(), Some(base.clone()))
        .await
        .unwrap();
    settle(&mat).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        blk.id.as_str().into(),
        "repeat".into(),
        Some("daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Rebuild with a pinned today: cache holds exactly HORIZON_OCCURRENCES
    // rows and advertises horizon = pinned_today + HORIZON_DAYS.
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();

    // Query well past the horizon (pinned_today + 200 days). 200 > the
    // 91-row cap, so a cache-only answer would be incomplete.
    const SPAN: i64 = 200;
    let far_end = (pinned_today + chrono::Duration::days(SPAN))
        .format("%Y-%m-%d")
        .to_string();

    let mut via_inner: Vec<(String, String, String)> = Vec::new();
    let mut cursor: Option<String> = None;
    assign_all_to_test_space(&pool).await;
    loop {
        let page = list_projected_agenda_inner(
            &pool,
            base.clone(),
            far_end.clone(),
            cursor.clone(),
            Some(500),
            &test_space_scope(),
        )
        .await
        .unwrap();
        via_inner.extend(page.items.iter().map(|e| {
            (
                e.block.id.as_str().to_string(),
                e.projected_date.clone(),
                e.source.clone(),
            )
        }));
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }

    // The cache alone holds only the capped 91 rows — fewer than the range
    // demands — so the guard MUST have routed to on-the-fly.
    let cache_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projected_agenda_cache")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        cache_rows,
        i64::try_from(agaric_store::cache::HORIZON_OCCURRENCES).unwrap(),
        "cache must hold exactly the capped occurrence count"
    );
    assert!(
        i64::try_from(via_inner.len()).unwrap() > cache_rows,
        "beyond-horizon query must return more rows than the capped cache holds \
         (got {}, cache has {cache_rows})",
        via_inner.len()
    );

    // …and the guarded answer must equal a direct on-the-fly computation
    // over the same range (complete, not truncated).
    let otf = list_projected_agenda_on_the_fly(
        &pool,
        pinned_today,
        pinned_today + chrono::Duration::days(SPAN),
        500,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap();
    let otf_tuples: Vec<(String, String, String)> = otf
        .items
        .iter()
        .map(|e| {
            (
                e.block.id.as_str().to_string(),
                e.projected_date.clone(),
                e.source.clone(),
            )
        })
        .collect();
    assert_eq!(
        via_inner, otf_tuples,
        "guarded fallback must match direct on-the-fly over the same range"
    );

    mat.shutdown();
}

// ======================================================================
// The empty-result probe is bounded by the guaranteed span
// ======================================================================
//
// `list_projected_agenda_inner` used to answer ANY empty first page by
// re-running the full on-the-fly recurrence expansion, on the theory that an
// empty window means an unpopulated cache. That costs O(repeating blocks ×
// horizon) — 217 ms at the 100K SLO fixture — every time a user's window
// legitimately holds no projected occurrences. Since #2601 the horizon row
// says exactly when the cache is authoritative, so the expansion is skipped
// for ranges inside `[rebuild_today - BACKWARD_WINDOW_DAYS, rebuild_today +
// HORIZON_DAYS]` (the backward part since #5421) and kept everywhere else.
//
// The two tests below pin both sides of that boundary. They deliberately
// DELETE a materialized row so the cache disagrees with the projector: that
// is the only way to observe which branch ran, since the two branches agree
// by construction whenever the cache is intact.

/// Seed one `daily` repeating block based `days_before` days ahead of
/// `pinned_today`, rebuild the cache anchored at `pinned_today`, and return
/// the block id. The rebuild advertises `pinned_today + HORIZON_DAYS`.
async fn seed_daily_repeater_and_rebuild(
    pool: &SqlitePool,
    id: &str,
    base: chrono::NaiveDate,
    pinned_today: chrono::NaiveDate,
) {
    insert_block(pool, id, "content", "daily repeater", None, None).await;
    sqlx::query("UPDATE blocks SET due_date = ?, todo_state = 'TODO' WHERE id = ?")
        .bind(base.format("%Y-%m-%d").to_string())
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(pool, pinned_today)
        .await
        .unwrap();
}

/// A range that lies wholly inside the span the last rebuild guarantees
/// complete must be answered FROM THE CACHE even when the cache has nothing
/// for it — no O(vault) expansion behind an empty page.
///
/// Observability trick: the single occurrence the window would contain is
/// deleted from the cache first. The projector would still produce it (it
/// recomputes from the repeat rule), so a non-empty page here proves the
/// fallback ran.
#[tokio::test]
async fn projected_agenda_empty_window_inside_horizon_does_not_expand() {
    let (pool, _dir) = test_pool().await;
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA3160A0000000000000000000", base, pinned_today).await;

    // A day inside [pinned_today, pinned_today + HORIZON_DAYS].
    let day = (pinned_today + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();
    let deleted = sqlx::query("DELETE FROM projected_agenda_cache WHERE projected_date = ?")
        .bind(&day)
        .execute(&pool)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(
        deleted, 1,
        "fixture: the rebuild must have materialized {day}"
    );

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();

    assert!(
        page.items.is_empty(),
        "a range inside the guaranteed span must be answered from the cache, \
         not re-expanded on the fly (#3160); got {} item(s)",
        page.items.len()
    );
    assert!(!page.has_more);
    assert!(page.next_cursor.is_none());
}

/// A range that STRADDLES the rebuild's reference date. The upper
/// bound is inside the horizon, so the old routing served it from the cache,
/// which holds nothing before `today`: the past half went missing from a
/// non-empty page with `has_more: false`, and the empty-window probe never
/// fired. Reachable through the MCP `get_agenda` tool, which forwards its
/// dates verbatim. Both ends of the guarantee now route the read.
#[tokio::test]
async fn projected_agenda_range_straddling_rebuild_today_keeps_the_past_half_3260() {
    let (pool, _dir) = test_pool().await;
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA3260A0000000000000000000", base, pinned_today).await;

    // Three days before today, three after: seven daily occurrences.
    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        "2050-04-03".to_owned(),
        "2050-04-09".to_owned(),
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();

    let mut dates: Vec<&str> = page
        .items
        .iter()
        .map(|e| e.projected_date.as_str())
        .collect();
    dates.sort_unstable();
    assert_eq!(
        dates,
        vec![
            "2050-04-03",
            "2050-04-04",
            "2050-04-05",
            "2050-04-06",
            "2050-04-07",
            "2050-04-08",
            "2050-04-09",
        ],
        "the three occurrences before the rebuild's reference date must not be dropped"
    );
    assert!(!page.has_more);
}

// ======================================================================
// The backward window: past days read the cache
// ======================================================================

/// Insert a non-DONE repeating block with the given date columns and rule.
async fn insert_repeater(
    pool: &SqlitePool,
    id: &str,
    due: Option<chrono::NaiveDate>,
    scheduled: Option<chrono::NaiveDate>,
    rule: &str,
) {
    let ymd = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, todo_state, due_date, scheduled_date)
         VALUES (?, 'content', 'repeater', 'TODO', ?, ?)",
    )
    .bind(id)
    .bind(due.map(ymd))
    .bind(scheduled.map(ymd))
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', ?)")
        .bind(id)
        .bind(rule)
        .execute(pool)
        .await
        .unwrap();
}

/// A past range inside `[rebuild_today - BACKWARD_WINDOW_DAYS, rebuild_today)`
/// is read from the cache, which must answer it exactly as the on-the-fly
/// projector the old routing used — kept as the oracle.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_past_window_is_read_from_the_cache_5421() {
    let (pool, _dir) = test_pool().await;
    let today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let ago = |n: i64| today - chrono::Duration::days(n);
    let ymd = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();

    // Every repeat surface, based in the past.
    insert_repeater(
        &pool,
        "PA5421A0000000000000000000",
        Some(ago(100)),
        None,
        "daily",
    )
    .await;
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_num) \
         VALUES ('PA5421A0000000000000000000', 'repeat-count', 50)",
    )
    .execute(&pool)
    .await
    .unwrap();
    insert_repeater(
        &pool,
        "PA5421B0000000000000000000",
        None,
        Some(ago(60)),
        "weekly",
    )
    .await;
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_date) \
         VALUES ('PA5421B0000000000000000000', 'repeat-until', ?)",
    )
    .bind(ymd(ago(10)))
    .execute(&pool)
    .await
    .unwrap();
    insert_repeater(
        &pool,
        "PA5421C0000000000000000000",
        Some(ago(45)),
        None,
        "+3d",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421D0000000000000000000",
        Some(ago(20)),
        None,
        ".+1w",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421E0000000000000000000",
        Some(ago(20)),
        None,
        "++1w",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421F0000000000000000000",
        Some(ago(5)),
        Some(ago(5)),
        "daily",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421G0000000000000000000",
        Some(ago(200)),
        None,
        "monthly",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421H0000000000000000000",
        Some(ago(30)),
        None,
        "daily",
    )
    .await;
    insert_repeater(
        &pool,
        "PA5421J0000000000000000000",
        Some(ago(30)),
        None,
        "daily",
    )
    .await;
    for (id, state) in [
        ("PA5421H0000000000000000000", "DONE"),
        ("PA5421J0000000000000000000", "CANCELLED"),
    ] {
        sqlx::query("UPDATE blocks SET todo_state = ? WHERE id = ?")
            .bind(state)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
    }

    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, today)
        .await
        .unwrap();

    let window = agaric_store::cache::BACKWARD_WINDOW_DAYS;
    let (start, end) = (ago(window), ago(1));
    let mut cached: Vec<(String, String, String)> = Vec::new();
    let mut cursor: Option<String> = None;
    assign_all_to_test_space(&pool).await;
    loop {
        let page = list_projected_agenda_inner_with_today(
            &pool,
            ymd(start),
            ymd(end),
            cursor.clone(),
            Some(7),
            &test_space_scope(),
            today,
        )
        .await
        .unwrap();
        cached.extend(page.items.iter().map(entry_key));
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }
    let projected: Vec<(String, String, String)> =
        list_projected_agenda_on_the_fly(&pool, start, end, 500, today, None, None)
            .await
            .unwrap()
            .items
            .iter()
            .map(entry_key)
            .collect();

    // A: 41 of its 50 counted days fall in the window; B: 7 weekly until
    // T-10; C: 14 every third day; F: 4 days x 2 sources; G: 3 months; the
    // today-anchored D/E project nothing before today, and DONE H and
    // CANCELLED J are skipped.
    assert_eq!(
        cached.len(),
        73,
        "cache rows over the past window: {cached:?}"
    );
    assert_eq!(
        cached, projected,
        "the cache must answer a past range exactly as the on-the-fly projector"
    );
    let b_dates: Vec<&str> = cached
        .iter()
        .filter(|(_, id, _)| id == "PA5421B0000000000000000000")
        .map(|(date, _, _)| date.as_str())
        .collect();
    let b_expected: Vec<String> = [53, 46, 39, 32, 25, 18, 11].map(|n| ymd(ago(n))).to_vec();
    assert_eq!(
        b_dates, b_expected,
        "a weekly task appears on its past days"
    );

    // Which branch answered: punch the one row on the window's first day out of
    // the cache. The projector would still produce it; the cache cannot.
    let deleted = sqlx::query("DELETE FROM projected_agenda_cache WHERE projected_date = ?")
        .bind(ymd(start))
        .execute(&pool)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(deleted, 1, "fixture: only A occurs on {start}");
    let page = list_projected_agenda_inner_with_today(
        &pool,
        ymd(start),
        ymd(start),
        None,
        Some(200),
        &test_space_scope(),
        today,
    )
    .await
    .unwrap();
    assert!(
        page.items.is_empty(),
        "a range starting on the window's first day must be read from the cache; \
         got {:?}",
        page.items.iter().map(entry_key).collect::<Vec<_>>()
    );
}

/// The other arm: a range starting one day before the backward window is not
/// covered, so the projector answers it even though the cache holds most of it.
#[tokio::test]
async fn projected_agenda_range_before_the_backward_window_still_expands_5421() {
    let (pool, _dir) = test_pool().await;
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2049, 12, 1).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA5421X0000000000000000000", base, pinned_today).await;

    let ago = |n: i64| {
        (pinned_today - chrono::Duration::days(n))
            .format("%Y-%m-%d")
            .to_string()
    };
    let window = agaric_store::cache::BACKWARD_WINDOW_DAYS;
    let (start, end) = (ago(window + 1), ago(window - 3));
    let cached: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM projected_agenda_cache WHERE projected_date BETWEEN ? AND ?",
    )
    .bind(&start)
    .bind(&end)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(cached, 4, "fixture: every day but the first is cached");

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        start,
        end,
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();

    let dates: Vec<&str> = page
        .items
        .iter()
        .map(|e| e.projected_date.as_str())
        .collect();
    assert_eq!(
        dates,
        vec![
            "2050-01-05",
            "2050-01-06",
            "2050-01-07",
            "2050-01-08",
            "2050-01-09"
        ],
        "a range reaching before the backward window is NOT covered by the \
         cache, so the on-the-fly projector must answer all of it (#5421)"
    );
}

/// After midnight, before the rollover rebuild runs, the cache still holds the
/// window ITS rebuild wrote, one day earlier than today's. The floor follows
/// the stored rebuild date, so that first day keeps reading the cache.
#[tokio::test]
async fn projected_agenda_backward_window_follows_the_rebuild_date_5421() {
    let (pool, _dir) = test_pool().await;
    let rebuilt_on = chrono::NaiveDate::from_ymd_opt(2050, 4, 5).unwrap();
    let read_today = rebuilt_on + chrono::Duration::days(1);
    let base = chrono::NaiveDate::from_ymd_opt(2049, 12, 1).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA5421Y0000000000000000000", base, rebuilt_on).await;

    let ymd = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();
    let floor = rebuilt_on - chrono::Duration::days(agaric_store::cache::BACKWARD_WINDOW_DAYS);
    let next = floor + chrono::Duration::days(1);
    // Punch the floor day out of the cache; the projector would still produce
    // it. `next` keeps the page non-empty, so the stale-cache empty-window
    // fallback cannot answer instead.
    let deleted = sqlx::query("DELETE FROM projected_agenda_cache WHERE projected_date = ?")
        .bind(ymd(floor))
        .execute(&pool)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(
        deleted, 1,
        "fixture: the rebuild must have materialized {floor}"
    );

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        ymd(floor),
        ymd(next),
        None,
        Some(200),
        &test_space_scope(),
        read_today,
    )
    .await
    .unwrap();

    let dates: Vec<&str> = page
        .items
        .iter()
        .map(|e| e.projected_date.as_str())
        .collect();
    assert_eq!(
        dates,
        vec![ymd(next).as_str()],
        "a range starting at the stale rebuild's window floor must be read from the cache"
    );
}

/// The freshness half of the guarantee. A cache rebuilt on an EARLIER day
/// still spans the requested range, but its `.+` (completion-anchored)
/// occurrences were projected from that earlier reference date and have since
/// moved. An empty window over a stale cache therefore proves nothing, and the
/// on-the-fly fallback must still run.
///
/// Pinned to the same hole-punch trick as
/// `projected_agenda_empty_window_inside_horizon_does_not_expand`: the two
/// tests differ ONLY in whether the read's `today` matches the rebuild's, so
/// together they pin the equality as the thing that decides the branch.
#[tokio::test]
async fn projected_agenda_empty_window_with_stale_rebuild_today_still_expands() {
    let (pool, _dir) = test_pool().await;
    let rebuilt_on = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA3160C0000000000000000000", base, rebuilt_on).await;

    // The read happens a day later — no rebuild has run since.
    let read_today = rebuilt_on + chrono::Duration::days(1);
    let day = (rebuilt_on + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();
    let deleted = sqlx::query("DELETE FROM projected_agenda_cache WHERE projected_date = ?")
        .bind(&day)
        .execute(&pool)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(
        deleted, 1,
        "fixture: the rebuild must have materialized {day}"
    );

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(200),
        &test_space_scope(),
        read_today,
    )
    .await
    .unwrap();

    let dates: Vec<&str> = page
        .items
        .iter()
        .map(|e| e.projected_date.as_str())
        .collect();
    assert_eq!(
        dates,
        vec![day.as_str()],
        "a cache whose reference date is no longer today cannot prove a window \
         empty — the fallback must still answer it (#3160)"
    );
}

/// A page the fallback answered hands out a cursor the stale cache holds
/// nothing past, so the page after it is the fallback's too.
#[tokio::test]
async fn projected_agenda_second_page_over_a_stale_cache_is_expanded_too() {
    let (pool, _dir) = test_pool().await;
    let rebuilt_on = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA5000A0000000000000000000", base, rebuilt_on).await;
    sqlx::query("DELETE FROM projected_agenda_cache")
        .execute(&pool)
        .await
        .unwrap();
    assign_all_to_test_space(&pool).await;

    let mut dates = Vec::new();
    let mut cursor = None;
    for _ in 0..2 {
        let page = list_projected_agenda_inner_with_today(
            &pool,
            "2050-04-08".into(),
            "2050-04-11".into(),
            cursor.take(),
            Some(2),
            &test_space_scope(),
            rebuilt_on + chrono::Duration::days(1),
        )
        .await
        .unwrap();
        dates.extend(page.items.into_iter().map(|e| e.projected_date));
        cursor = page.next_cursor;
    }

    assert_eq!(
        dates,
        ["2050-04-08", "2050-04-09", "2050-04-10", "2050-04-11"]
    );
    assert_eq!(cursor, None);
}

/// A horizon row written before migration 0105 carries no `rebuild_today`.
/// The lower bound is then unknown, so the cache must not be trusted to prove
/// a window empty — the pre-#3160 fallback behaviour, until the next rebuild
/// fills the column in.
#[tokio::test]
async fn projected_agenda_empty_window_with_null_rebuild_today_still_expands() {
    let (pool, _dir) = test_pool().await;
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    seed_daily_repeater_and_rebuild(&pool, "PA3160D0000000000000000000", base, pinned_today).await;

    // Simulate the row an older binary left behind.
    sqlx::query("UPDATE projected_agenda_horizon SET rebuild_today = NULL WHERE id = 0")
        .execute(&pool)
        .await
        .unwrap();

    let day = (pinned_today + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();
    sqlx::query("DELETE FROM projected_agenda_cache WHERE projected_date = ?")
        .bind(&day)
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();

    let dates: Vec<&str> = page
        .items
        .iter()
        .map(|e| e.projected_date.as_str())
        .collect();
    assert_eq!(
        dates,
        vec![day.as_str()],
        "a pre-0105 horizon row has no proven lower bound, so the fallback must \
         still answer the window (#3160)"
    );
}

// ======================================================================
// On-the-fly prefilter superset parity
// ======================================================================
//
// `list_projected_agenda_on_the_fly` now carries a date-overlap PREFILTER
// (`agenda.rs`): a repeating block is dropped from the fallback SELECT
// before the Rust expansion unless its repeat rule is today-anchored
// (`.+` / `++`) OR `due_date <= range_end` OR `scheduled_date <= range_end`.
// The prefilter must be a PROVABLE SUPERSET — it may shrink the work set
// but must never drop a block that would have projected an occurrence into
// `[range_start, range_end]`.
//
// The cache rebuild path runs the FULL expansion (no prefilter), so
// parity (on-the-fly == cache) proves the prefilter dropped nothing the
// full expansion includes. This fixture is engineered to catch a bad
// prefilter:
//
//   F2 — `.+1w` count=2, due_date = 2060-01-01 (AFTER range_end).
//        dot-plus is today-anchored ⇒ projects 2050-04-13 / 2050-04-20
//        into the window REGARDLESS of its base. A naive
//        `base <= range_end` prefilter would WRONGLY drop it. MUST appear.
//   F4 — `.+1w` count=2, due_date = 2000-01-01 (FAR BEFORE range_start).
//        Same today-anchored projection; base is irrelevant. MUST appear.
//   F3 — `++1w` count=2, due_date = 2050-01-01 (BEFORE range_start). The
//        plus-plus catch-up advances from the base past `today`, landing
//        2050-04-09 / 2050-04-16 in the window. MUST appear.
//   F5 — `weekly` count=3, due_date = 2052-01-01 (AFTER range_end).
//        Base-anchored, first occurrence is the base, which is beyond the
//        window and the series only moves forward ⇒ correctly ABSENT.
//        The prefilter drops it; the cache expands it to zero in-window
//        rows. Parity holds either way.
//   F6 — `+3d` count=4, due_date = 2050-04-01 (BEFORE range_start). The
//        first shift (04-04) lands before range_start and is skipped, the
//        next three (04-07/04-10/04-13) land in-window. Base before window
//        with a repeat that lands inside ⇒ present. Prefilter keeps it
//        (base <= range_end).
//   F7 — `weekly` count=3, due_date = 2051-03-30 — chosen so the first
//        shift lands EXACTLY on range_end (2051-04-06). Exercises the
//        inclusive upper bound (`<= range_end`) and the prefilter keep
//        for a base just inside the window. MUST appear, exactly once.
//   F8 — `"\t.+1w"` count=2, due_date = 2060-01-01 (AFTER range_end), with
//        a LEADING TAB before the `.+`. Rust's `repeat_rule.trim()` strips
//        the tab and classifies it today-anchored (projects from today);
//        SQLite `TRIM()` strips only ASCII space, so the OLD prefilter
//        (`LOWER(TRIM(bp.value_text)) LIKE '.+%'`) left the tab in place,
//        FAILED to match, and — base after range_end — DROPPED the block,
//        silently diverging from the cache path. The new contains-test
//        (`bp.value_text LIKE '%.+%'`) matches regardless of the leading
//        tab, so it MUST appear. This is the discriminating case for the
//        #2069 review nit.
//
// today / range are pinned to 2050 (matching the sibling parity test) so
// the cache rebuild's 365-day horizon and the on-the-fly anchors line up
// and the fixture is stable for ~25 years regardless of the wall clock.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_prefilter_is_superset_2069() {
    let (pool, _dir) = test_pool().await;

    // Insert a repeating block directly via SQL: a `due_date` column value
    // plus a `repeat` property (and an optional `repeat-count`). Raw SQL
    // gives precise control over base dates relative to the window without
    // routing through the command layer's date validators.
    async fn seed(
        pool: &sqlx::SqlitePool,
        id: &str,
        due_date: &str,
        repeat_rule: &str,
        repeat_count: Option<f64>,
    ) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, due_date, todo_state) \
             VALUES (?, 'content', 'repeating task', ?, 'TODO')",
        )
        .bind(id)
        .bind(due_date)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES (?, 'repeat', ?)",
        )
        .bind(id)
        .bind(repeat_rule)
        .execute(pool)
        .await
        .unwrap();
        if let Some(count) = repeat_count {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_num) \
                 VALUES (?, 'repeat-count', ?)",
            )
            .bind(id)
            .bind(count)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    seed(&pool, "F2_DOTPLUS_AFTER", "2060-01-01", ".+1w", Some(2.0)).await;
    seed(&pool, "F3_PLUSPLUS_BEFORE", "2050-01-01", "++1w", Some(2.0)).await;
    seed(
        &pool,
        "F4_DOTPLUS_FARBEFORE",
        "2000-01-01",
        ".+1w",
        Some(2.0),
    )
    .await;
    seed(&pool, "F5_WEEKLY_AFTER", "2052-01-01", "weekly", Some(3.0)).await;
    seed(&pool, "F6_PLUS3D_BEFORE", "2050-04-01", "+3d", Some(4.0)).await;
    seed(
        &pool,
        "F7_WEEKLY_BOUNDARY",
        "2051-03-30",
        "weekly",
        Some(3.0),
    )
    .await;
    // F8: leading TAB before `.+` (the review-nit discriminator). The
    // base is AFTER range_end so the old `LOWER(TRIM(...)) LIKE '.+%'` clause
    // would classify it base-anchored and drop it; the new `LIKE '%.+%'`
    // substring test keeps it.
    seed(&pool, "F8_DOTPLUS_TAB", "2060-01-01", "\t.+1w", Some(2.0)).await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let range_start = pinned_today;
    let range_end = pinned_today + chrono::Duration::days(365); // 2051-04-06
    let range_end_str = range_end.format("%Y-%m-%d").to_string();

    // 1. Build the cache with the pinned `today`, then page through the
    //    public read path. This 365-day query reaches past the bounded
    //    horizon (`pinned_today + 90`), so the read routes to the on-the-fly
    //    (prefiltered) projector — `pinned_today` is threaded via the
    //    `_with_today` variant so the future-dated `.+`/`++` fixtures anchor to
    //    2050, not the wall clock. This keeps the assertion meaningful: it pins
    //    the prefilter's superset output against the explicit expected set
    //    below (cache-vs-on-the-fly parity WITHIN the horizon is covered by
    //    `projected_agenda_cached_equals_on_the_fly`).
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();
    let mut cached_results = Vec::new();
    let mut cursor: Option<String> = None;
    assign_all_to_test_space(&pool).await;
    loop {
        let page = list_projected_agenda_inner_with_today(
            &pool,
            range_start.format("%Y-%m-%d").to_string(),
            range_end_str.clone(),
            cursor.clone(),
            Some(500),
            &test_space_scope(),
            pinned_today,
        )
        .await
        .unwrap();
        cached_results.extend(page.items);
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }

    // 2. Wipe the cache so the on-the-fly (prefiltered) path runs.
    sqlx::query("DELETE FROM projected_agenda_cache")
        .execute(&pool)
        .await
        .unwrap();
    let on_the_fly_results = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        500,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap()
    .items;

    // 3. Explicit expected (block_id, projected_date) set. All entries use
    //    the `due_date` source. Computed by hand against
    //    `recurrence::project_block_dates` (see the fixture doc above).
    //    F5 contributes nothing (correctly filtered / out of window).
    let expected: Vec<(&str, &str)> = {
        let mut v = vec![
            ("F2_DOTPLUS_AFTER", "2050-04-13"),
            ("F2_DOTPLUS_AFTER", "2050-04-20"),
            ("F4_DOTPLUS_FARBEFORE", "2050-04-13"),
            ("F4_DOTPLUS_FARBEFORE", "2050-04-20"),
            ("F3_PLUSPLUS_BEFORE", "2050-04-09"),
            ("F3_PLUSPLUS_BEFORE", "2050-04-16"),
            ("F6_PLUS3D_BEFORE", "2050-04-07"),
            ("F6_PLUS3D_BEFORE", "2050-04-10"),
            ("F6_PLUS3D_BEFORE", "2050-04-13"),
            ("F7_WEEKLY_BOUNDARY", "2051-04-06"),
            ("F8_DOTPLUS_TAB", "2050-04-13"),
            ("F8_DOTPLUS_TAB", "2050-04-20"),
        ];
        // Sort by the same (projected_date, block_id) key the BTreeMap /
        // SQL ORDER BY use, so the comparison is order-stable.
        v.sort_by(|a, b| (a.1, a.0).cmp(&(b.1, b.0)));
        v
    };

    let to_pairs =
        |items: &[agaric_store::pagination::ActiveProjectedAgendaEntry]| -> Vec<(String, String)> {
            items
                .iter()
                .map(|e| (e.block.id.as_str().to_string(), e.projected_date.clone()))
                .collect()
        };
    let cached_pairs = to_pairs(&cached_results);
    let otf_pairs = to_pairs(&on_the_fly_results);
    let expected_pairs: Vec<(String, String)> = expected
        .iter()
        .map(|(id, d)| ((*id).to_string(), (*d).to_string()))
        .collect();

    // The prefiltered on-the-fly path, the full-expansion cache path, and
    // the explicit expected set must all be byte-for-byte identical and
    // order-stable. Equality of on-the-fly and cache proves the prefilter
    // is a superset (it dropped nothing the full expansion includes); the
    // explicit set pins the exact occurrences so a future refactor cannot
    // drift both paths together.
    assert_eq!(
        otf_pairs, expected_pairs,
        "on-the-fly (prefiltered) result must match the explicit expected set"
    );
    assert_eq!(
        cached_pairs, expected_pairs,
        "public read path (on-the-fly fallback past the #2601 horizon) must \
         match the explicit expected set"
    );
    assert_eq!(
        otf_pairs, cached_pairs,
        "public read path == direct on-the-fly: the #2069 prefilter must be a \
         provable superset of the full expansion"
    );

    // Discriminating assertions: the today-anchored block whose base is
    // AFTER range_end (F2) is exactly the entry a naive `base <= range_end`
    // prefilter would wrongly drop — assert it is present. The base-anchored
    // block whose base is AFTER range_end (F5) must be absent.
    assert!(
        otf_pairs.iter().any(|(id, _)| id == "F2_DOTPLUS_AFTER"),
        "F2 (.+1w, base after range_end) must survive the prefilter via \
         today-anchoring — a naive `base <= range_end` filter would drop it"
    );
    assert!(
        otf_pairs.iter().any(|(id, _)| id == "F3_PLUSPLUS_BEFORE"),
        "F3 (++1w, base before range_start) must catch up into the window"
    );
    assert!(
        !otf_pairs.iter().any(|(id, _)| id == "F5_WEEKLY_AFTER"),
        "F5 (weekly, base after range_end) is base-anchored beyond the \
         window and must be absent"
    );
    // #2069 review nit: the today-anchored block with a LEADING TAB before
    // `.+` and a base AFTER range_end (F8). Rust's `repeat_rule.trim()`
    // strips the tab and projects from today, but SQLite `TRIM()` strips
    // only ASCII space — so the OLD `LOWER(TRIM(...)) LIKE '.+%'` prefilter
    // would have silently DROPPED it. The new `LIKE '%.+%'` substring test
    // keeps it. This assertion fails with the old clause, passes with the
    // new one.
    assert!(
        otf_pairs.iter().any(|(id, _)| id == "F8_DOTPLUS_TAB"),
        "F8 (\"\\t.+1w\", leading tab, base after range_end) must survive the \
         prefilter via the substring contains-test — the old `TRIM()`-based \
         prefix clause would drop it (SQLite TRIM strips only ASCII space, \
         while Rust's trim() strips the tab and projects from today)"
    );
}

// ======================================================================
// Agenda projection silently skips malformed dates
// ======================================================================

/// Inject a block whose `due_date` column carries a malformed value (not
/// `YYYY-MM-DD`) directly via SQL — bypasses `set_property_in_tx`'s
/// `is_valid_iso_date` guard so the parse-failure path in
/// `list_projected_agenda_on_the_fly` is reachable.
///
/// Asserts the block is dropped from the projection (entries.len() == 0)
/// rather than crashing the projector or surfacing as a phantom entry.
///
/// Best-effort warn-emission: this crate has no `tracing_test` /
/// `TestSubscriber` fixtures wired up (verified by grep prior to landing
/// See the comment in `commands/logging.rs` near the
/// dispatch tests), so we cannot assert on `tracing::warn!` output here.
/// The warn is emitted by `list_projected_agenda_on_the_fly` immediately
/// before each `continue` in the date-parse-failure paths; manual verify
/// with `RUST_LOG=warn` if you ever need to confirm it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn malformed_date_is_warned_and_skipped() {
    let (pool, _dir) = test_pool().await;

    // Insert a repeating task with a *malformed* due_date directly via
    // SQL. The schema permits arbitrary text in `due_date` (only the
    // command layer's `is_valid_iso_date` enforces the format), so this
    // simulates DB corruption / a hand-edited database / a hypothetical
    // sync-protocol bug that admitted a bad value.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, due_date, todo_state) \
         VALUES (?, 'content', 'broken task', ?, 'TODO')",
    )
    .bind("BAD_DATE_BLOCK")
    .bind("not-a-date")
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'repeat', 'daily')",
    )
    .bind("BAD_DATE_BLOCK")
    .execute(&pool)
    .await
    .unwrap();

    // Pin `today` to keep the assertion deterministic. The on-the-fly
    // path is what we want to exercise (the cache hasn't been built;
    // `test_pool` doesn't run the materializer).
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 4, 6).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 4, 1).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 4, 30).unwrap();
    let entries = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .expect("malformed date must be skipped, not propagated as an error")
    .items;

    assert!(
        entries.is_empty(),
        "block with malformed due_date must be skipped (not crashed-on, \
         not silently included); got {} entries",
        entries.len()
    );
}

/// Companion test: malformed `repeat-until` triggers the same
/// warn-and-skip path. Same SQL-injection pattern as
/// `malformed_date_is_warned_and_skipped`, but the corruption lives in
/// `block_properties.value_date` for the `repeat-until` key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn malformed_repeat_until_is_warned_and_skipped() {
    let (pool, _dir) = test_pool().await;

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, due_date, todo_state) \
         VALUES (?, 'content', 'broken task', ?, 'TODO')",
    )
    .bind("BAD_UNTIL_BLOCK")
    .bind("2026-04-07")
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'repeat', 'daily')",
    )
    .bind("BAD_UNTIL_BLOCK")
    .execute(&pool)
    .await
    .unwrap();
    // Inject a malformed `repeat-until` via raw SQL. `value_date` is the
    // typed slot the materializer reads, and there is no CHECK constraint
    // — only the command-layer validator gates writes.
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_date) \
         VALUES (?, 'repeat-until', ?)",
    )
    .bind("BAD_UNTIL_BLOCK")
    .bind("garbage")
    .execute(&pool)
    .await
    .unwrap();

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 4, 6).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 4, 1).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 4, 30).unwrap();
    let entries = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .expect("malformed repeat-until must be skipped, not propagated")
    .items;

    assert!(
        entries.is_empty(),
        "block with malformed repeat-until must be skipped; got {} entries",
        entries.len()
    );
}

// ======================================================================
// list_projected_agenda fallback ordering + cursor.
//
// These tests target the on-the-fly fallback (`list_projected_agenda_on_the_fly`)
// directly, which is where the previous Rust-side `entries.sort_by(...)` +
// `entries.retain(...)` lived. The refactor swaps those post-hoc passes for a
// `BTreeMap` keyed by `(projected_date, block_id, source)` so:
//   - ordering is enforced at insertion time (mirrors the cache path's
//     `ORDER BY pac.projected_date ASC, pac.block_id ASC`);
//   - the cursor predicate `(date, id) > cursor` is checked inline before
//     each insert (mirrors the cache path's keyset `WHERE` clause);
//   - the map is bounded at `limit + 1` entries so the generation phase
//     never materialises more than one page past the boundary (mirrors
//     `LIMIT ?`).
// The recurrence expansion itself stays in Rust — `shift_date_once` parses
// org-mode-style rules that have no SQLite equivalent — so these tests
// pin the OBSERVABLE behaviour (ordering, cursor walk) the new container
// is supposed to enforce.
//
// We call `list_projected_agenda_on_the_fly` directly (not the wrapper
// `list_projected_agenda_inner`) for two reasons documented in the doc
// comment on `list_projected_agenda_on_the_fly`:
//   1. Pinning `today` keeps the assertion stable across system-clock
//      advances (the cache rebuild itself reads `chrono::Local::now()`).
//   2. The fallback path is the one we're exercising; populating the
//      cache via `set_property_inner` would short-circuit the assertion.
// AGENTS.md test patterns explicitly allow calling the inner function
// directly when the wrapper makes the fallback hard to trigger.

/// Seed a non-DONE block carrying `due_date` + a `repeat = daily` property,
/// bypassing the command layer (and thus the materialiser that would
/// populate `projected_agenda_cache`). Returns nothing — the caller
/// already knows the id it passed in.
async fn insert_repeating_daily_block(pool: &SqlitePool, id: &str, due_date: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, todo_state, due_date) \
         VALUES (?, 'content', 'repeating task', 'TODO', ?)",
    )
    .bind(id)
    .bind(due_date)
    .execute(pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
}

/// `list_projected_agenda` fallback: entries come back already ordered by
/// `(projected_date ASC, block_id ASC)`. Three blocks with staggered
/// due-dates produce six daily occurrences in a six-day window; the
/// returned vector must be lex-sorted on `(projected_date, block_id)`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_fallback_orders_by_date_asc() {
    let (pool, _dir) = test_pool().await;

    // Block IDs chosen so the lexical (ID) tie-breaker is visible: on
    // 2026-06-04 both ZZZZ and AAAA produce an occurrence (ZZZZ's first
    // shift from due=2026-06-03, AAAA's second shift from due=2026-06-02).
    // The expected order on that date is AAAA < ZZZZ.
    insert_repeating_daily_block(&pool, "AAAA_REPEAT_01", "2026-06-02").await;
    insert_repeating_daily_block(&pool, "MMMM_REPEAT_02", "2026-06-03").await;
    insert_repeating_daily_block(&pool, "ZZZZ_REPEAT_03", "2026-06-03").await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 6, 1).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 6, 3).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 6, 5).unwrap();

    let resp = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap();
    let entries = resp.items;

    // Sanity: in `default` (no-prefix) recurrence mode the loop shifts
    // BEFORE adding, so the base date itself is excluded unless it falls
    // in range strictly after the first shift. AAAA's base is 06-02 (out
    // of range), so its first in-range entry is the first shift, 06-03,
    // then 06-04 and 06-05 → 3 entries. MMMM and ZZZZ both have base
    // 06-03 (in range): the base is skipped (default-mode shift-first),
    // then 06-04 and 06-05 land in range → 2 entries each. Seven total.
    assert_eq!(
        entries.len(),
        7,
        "expected 7 daily occurrences: {entries:?}"
    );

    // Lex-sorted on (projected_date, block_id) — the BTreeMap-based
    // fallback path must return entries already in this order without a
    // Rust-side `sort_by`. We assert that adjacent pairs satisfy the
    // ordering predicate.
    for window in entries.windows(2) {
        let a = &window[0];
        let b = &window[1];
        let a_key = (a.projected_date.as_str(), a.block.id.as_str());
        let b_key = (b.projected_date.as_str(), b.block.id.as_str());
        assert!(
            a_key < b_key,
            "entries must be sorted by (projected_date, block_id) ASC: \
             {a_key:?} should come before {b_key:?}"
        );
    }

    // Spot-check the (06-04, AAAA) < (06-04, ZZZZ) tie-break in particular.
    let day_04: Vec<&str> = entries
        .iter()
        .filter(|e| e.projected_date == "2026-06-04")
        .map(|e| e.block.id.as_str())
        .collect();
    assert_eq!(
        day_04,
        vec!["AAAA_REPEAT_01", "MMMM_REPEAT_02", "ZZZZ_REPEAT_03"],
        "same-date entries must be sorted by block_id ASC"
    );
}

/// `list_projected_agenda` fallback: paging via the returned cursor walks
/// the full sorted sequence with no overlap / no gap. Call once with
/// `limit = N` and again with the returned cursor; the second call's
/// first entry must be the (N+1)-th entry of the first call's full
/// ordering.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_projected_agenda_fallback_respects_cursor() {
    let (pool, _dir) = test_pool().await;

    // Two repeating blocks; daily rule across a 5-day window yields 10
    // occurrences total (5 per block).
    insert_repeating_daily_block(&pool, "CUR_A_REPEAT_01", "2026-07-01").await;
    insert_repeating_daily_block(&pool, "CUR_B_REPEAT_02", "2026-07-01").await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 6, 30).unwrap();
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 7, 2).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2026, 7, 6).unwrap();

    // Reference: full unpaginated ordering. With 10 entries and limit=200
    // the fallback returns the lot in a single page.
    let full = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap();
    let full_items = full.items;
    assert_eq!(
        full_items.len(),
        10,
        "expected 10 daily occurrences (5 dates × 2 blocks): {full_items:?}"
    );

    // First page: limit=3. We expect 3 entries returned and a next_cursor
    // pointing past entry #3 (zero-indexed: full_items[2]).
    let page_limit: i64 = 3;
    let page1 = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        page_limit,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(page1.items.len(), 3, "page 1 should respect limit=3");
    assert!(
        page1.has_more,
        "page 1 has_more must be true (10 total, limit=3)"
    );
    let cursor_token = page1
        .next_cursor
        .as_ref()
        .expect("page 1 must hand back a cursor");

    // Each entry in page 1 must match the first 3 entries of the full
    // ordering (i.e. the SQL-equivalent ORDER BY is already applied).
    for (idx, entry) in page1.items.iter().enumerate() {
        assert_eq!(
            (entry.projected_date.as_str(), entry.block.id.as_str()),
            (
                full_items[idx].projected_date.as_str(),
                full_items[idx].block.id.as_str()
            ),
            "page 1 entry {idx} must match full ordering[{idx}]"
        );
    }

    // Second page: decode the cursor and pass it back in. Its first
    // entry must be `full_items[3]` (i.e. entry #N+1 where N = page_limit).
    let decoded_cursor = agaric_store::pagination::Cursor::decode(cursor_token).unwrap();
    let page2 = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        page_limit,
        pinned_today,
        Some(&decoded_cursor),
        None,
    )
    .await
    .unwrap();

    assert!(
        !page2.items.is_empty(),
        "page 2 must contain entries past the cursor"
    );
    let next_idx = usize::try_from(page_limit).unwrap();
    assert_eq!(
        (
            page2.items[0].projected_date.as_str(),
            page2.items[0].block.id.as_str()
        ),
        (
            full_items[next_idx].projected_date.as_str(),
            full_items[next_idx].block.id.as_str()
        ),
        "page 2's first entry must be full_items[{next_idx}] — no overlap, no gap"
    );

    // Defence-in-depth: page 2 must not contain any (date, id) that was
    // already in page 1 (the cursor predicate is strict `>`, not `>=`).
    let page1_keys: std::collections::HashSet<(String, String)> = page1
        .items
        .iter()
        .map(|e| (e.projected_date.clone(), e.block.id.as_str().to_string()))
        .collect();
    for entry in &page2.items {
        let key = (
            entry.projected_date.clone(),
            entry.block.id.as_str().to_string(),
        );
        assert!(
            !page1_keys.contains(&key),
            "page 2 must not repeat any (date, id) from page 1: {key:?}"
        );
    }
}

// =====================================================================
// The projected-agenda keyset cursor must be TOTAL.
//
// `projected_agenda_cache`'s primary key is
// `(block_id, projected_date, source)`, so `(projected_date, block_id)` —
// the pair the cursor used to key on — is NOT unique: a block carrying
// both a `due_date` and a `scheduled_date` that project onto the same day
// produces two rows differing only in `source`. Verified against the live
// schema rather than assumed: `PRAGMA index_list` reports
// `sqlite_autoindex_projected_agenda_cache_1` (the PK) as the table's only
// UNIQUE index and `PRAGMA index_info` gives its columns as
// `(block_id, projected_date, source)`; migration 0104's
// `idx_projected_agenda_date_block` is a NON-unique index over the same
// three columns in the query's `ORDER BY` order.
//
// A strictly-greater keyset predicate over a non-unique key skips every
// duplicate past the first whenever a page boundary lands between them,
// and does so silently — the page still comes back holding a full `limit`
// rows, so nothing upstream can notice. The tests below page through a
// window that contains such pairs at every page size that can straddle
// one, and assert the concatenation of the pages equals the unpaginated
// result exactly (no drop, no duplicate).
// =====================================================================

/// Seed a non-DONE repeating block whose `due_date` and `scheduled_date`
/// are the SAME day, so the projector emits two occurrences — one per
/// source — for every projected date. This is the ordinary "task both due
/// and scheduled on the same day" case from #3206, not a contrived one.
async fn insert_dual_source_repeater(pool: &SqlitePool, id: &str, base: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, todo_state, due_date, scheduled_date)
         VALUES (?, 'content', 'due and scheduled together', 'TODO', ?, ?)",
    )
    .bind(id)
    .bind(base)
    .bind(base)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
}

/// `(projected_date, block_id, source)` triple of an entry — the full
/// keyset key, and the identity the pagination assertions compare on.
fn entry_key(
    entry: &agaric_store::pagination::ActiveProjectedAgendaEntry,
) -> (String, String, String) {
    (
        entry.projected_date.clone(),
        entry.block.id.as_str().to_string(),
        entry.source.clone(),
    )
}

/// The three blocks the tests seed, in `block_id` order.
const PA3206_IDS: [&str; 3] = [
    "PA3206A0000000000000000000",
    "PA3206B0000000000000000000",
    "PA3206C0000000000000000000",
];

/// Cache path: page a one-day window through `list_projected_agenda_inner_with_today`
/// at every page size, and assert the pages concatenate to the whole window.
///
/// The window holds six rows — three blocks × two sources — so page sizes
/// 1, 3 and 5 each put a boundary between a `(date, block)` duplicate pair
/// (after row 1, row 3 and row 5 respectively). Before #3206 those page
/// sizes each lost exactly the `scheduled_date` row of the straddled pair.
#[tokio::test]
async fn projected_agenda_cursor_keeps_duplicate_source_rows_3206() {
    let (pool, _dir) = test_pool().await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    let base_str = base.format("%Y-%m-%d").to_string();
    for id in PA3206_IDS {
        insert_dual_source_repeater(&pool, id, &base_str).await;
    }
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();

    // A single day well inside [pinned_today, pinned_today + HORIZON_DAYS],
    // so the horizon guard routes the read to the cache and not to the
    // on-the-fly projector.
    let day = (pinned_today + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();

    // Fixture guard: the rebuild must actually have written the duplicate
    // pairs. Without this a regression in the materializer would make the
    // pagination assertions below vacuously pass.
    let cache_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT block_id, source FROM projected_agenda_cache WHERE projected_date = ? ORDER BY block_id, source")
            .bind(&day)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        cache_rows,
        vec![
            (PA3206_IDS[0].to_string(), "due_date".to_string()),
            (PA3206_IDS[0].to_string(), "scheduled_date".to_string()),
            (PA3206_IDS[1].to_string(), "due_date".to_string()),
            (PA3206_IDS[1].to_string(), "scheduled_date".to_string()),
            (PA3206_IDS[2].to_string(), "due_date".to_string()),
            (PA3206_IDS[2].to_string(), "scheduled_date".to_string()),
        ],
        "fixture: each block must project BOTH sources onto {day}, giving \
         three (projected_date, block_id) duplicate pairs"
    );

    // Reference: the whole window in one page (limit 200 > 6 rows, so no
    // cursor is involved and the keyset predicate never runs).
    assign_all_to_test_space(&pool).await;
    let full = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();
    let expected: Vec<(String, String, String)> = full.items.iter().map(entry_key).collect();
    assert_eq!(
        expected.len(),
        6,
        "fixture: the unpaginated window must hold all six rows: {expected:?}"
    );
    assert!(!full.has_more);
    assert!(
        full.next_cursor.is_none(),
        "a page that exhausts the window must not hand out a cursor"
    );

    for page_size in 1..=6i64 {
        let mut collected: Vec<(String, String, String)> = Vec::new();
        let mut cursor: Option<String> = None;
        let mut pages = 0usize;
        loop {
            let page = list_projected_agenda_inner_with_today(
                &pool,
                day.clone(),
                day.clone(),
                cursor.clone(),
                Some(page_size),
                &test_space_scope(),
                pinned_today,
            )
            .await
            .unwrap();
            assert!(
                page.items.len() <= usize::try_from(page_size).unwrap(),
                "page size {page_size}: a page must never exceed its limit"
            );
            assert_eq!(
                page.next_cursor.is_some(),
                page.has_more,
                "page size {page_size}: `next_cursor` and `has_more` must agree"
            );
            collected.extend(page.items.iter().map(entry_key));
            pages += 1;
            assert!(
                pages <= 10,
                "page size {page_size}: pagination failed to terminate"
            );
            match page.next_cursor {
                Some(c) => cursor = Some(c),
                None => break,
            }
        }

        // The load-bearing assertion: paging must be a partition of the
        // window. Before #3206 `collected` was SHORT by one entry for every
        // boundary that fell between a duplicate pair — page size 1 lost
        // three rows, page sizes 3 and 5 lost one each — while every page
        // still came back full, which is why the bug was silent.
        assert_eq!(
            collected, expected,
            "page size {page_size}: paging must yield the window exactly \
             once, in order — no dropped row (#3206) and no duplicate"
        );

        // Last-page boundary: paging one step PAST the final row must give
        // an empty page that terminates, not a fallback re-expansion.
        let last = expected.last().unwrap();
        let past_end = agaric_store::pagination::Cursor::for_projected_agenda(
            last.1.as_str(),
            last.0.clone(),
            last.2.as_str(),
        )
        .encode()
        .unwrap();
        let empty = list_projected_agenda_inner_with_today(
            &pool,
            day.clone(),
            day.clone(),
            Some(past_end),
            Some(page_size),
            &test_space_scope(),
            pinned_today,
        )
        .await
        .unwrap();
        assert!(
            empty.items.is_empty(),
            "page size {page_size}: a cursor at the last row must yield an \
             empty page; got {:?}",
            empty.items.iter().map(entry_key).collect::<Vec<_>>()
        );
        assert!(!empty.has_more);
        assert!(empty.next_cursor.is_none());
    }
}

/// On-the-fly path: the same partition property, for the projector branch.
///
/// The two branches are swappable mid-pagination (the materializer may
/// populate the cache between two page requests), so they must agree on the
/// keyset. This test never rebuilds the cache, so `list_projected_agenda_inner`
/// would route here anyway; it calls the projector directly to pin `today`
/// and keep the assertion off the wall clock.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_fallback_cursor_keeps_duplicate_source_rows_3206() {
    let (pool, _dir) = test_pool().await;

    for id in PA3206_IDS {
        insert_dual_source_repeater(&pool, id, "2026-07-01").await;
    }
    let pinned_today = chrono::NaiveDate::from_ymd_opt(2026, 6, 30).unwrap();
    // One day: three blocks × two sources = six occurrences.
    let range_start = chrono::NaiveDate::from_ymd_opt(2026, 7, 3).unwrap();
    let range_end = range_start;

    let full = list_projected_agenda_on_the_fly(
        &pool,
        range_start,
        range_end,
        200,
        pinned_today,
        None,
        None,
    )
    .await
    .unwrap();
    let expected: Vec<(String, String, String)> = full.items.iter().map(entry_key).collect();
    assert_eq!(
        expected.len(),
        6,
        "fixture: the projector must emit both sources per block: {expected:?}"
    );
    assert!(!full.has_more);
    assert!(full.next_cursor.is_none());

    for page_size in 1..=6i64 {
        let mut collected: Vec<(String, String, String)> = Vec::new();
        let mut cursor: Option<agaric_store::pagination::Cursor> = None;
        let mut pages = 0usize;
        loop {
            let page = list_projected_agenda_on_the_fly(
                &pool,
                range_start,
                range_end,
                page_size,
                pinned_today,
                cursor.as_ref(),
                None,
            )
            .await
            .unwrap();
            assert_eq!(
                page.next_cursor.is_some(),
                page.has_more,
                "page size {page_size}: `next_cursor` and `has_more` must agree"
            );
            collected.extend(page.items.iter().map(entry_key));
            pages += 1;
            assert!(
                pages <= 10,
                "page size {page_size}: pagination failed to terminate"
            );
            match page.next_cursor {
                Some(c) => {
                    cursor = Some(agaric_store::pagination::Cursor::decode(&c).unwrap());
                }
                None => break,
            }
        }
        assert_eq!(
            collected, expected,
            "page size {page_size}: the on-the-fly branch must partition the \
             window exactly as the cache branch does (#3206)"
        );

        // Last-page boundary on this branch too.
        let last = expected.last().unwrap();
        let past_end = agaric_store::pagination::Cursor::for_projected_agenda(
            last.1.as_str(),
            last.0.clone(),
            last.2.as_str(),
        );
        let empty = list_projected_agenda_on_the_fly(
            &pool,
            range_start,
            range_end,
            page_size,
            pinned_today,
            Some(&past_end),
            None,
        )
        .await
        .unwrap();
        assert!(
            empty.items.is_empty(),
            "page size {page_size}: a cursor at the last row must yield an empty page"
        );
        assert!(!empty.has_more);
        assert!(empty.next_cursor.is_none());
    }
}

/// A cursor minted before #3206 carries no `source` in its `id` slot. Both
/// branches must still accept it — degrading to the old two-term predicate
/// for that one page rather than erroring out an in-flight cursor — and the
/// cursor they hand back must carry the full triple.
#[tokio::test]
async fn projected_agenda_pre_3206_cursor_still_decodes() {
    let (pool, _dir) = test_pool().await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base = chrono::NaiveDate::from_ymd_opt(2050, 3, 30).unwrap();
    let base_str = base.format("%Y-%m-%d").to_string();
    for id in PA3206_IDS {
        insert_dual_source_repeater(&pool, id, &base_str).await;
    }
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();
    let day = (pinned_today + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();

    // The pre-#3206 shape: `deleted_at` = date, `id` = bare block_id.
    let legacy = agaric_store::pagination::Cursor::for_id_and_deleted_at(
        PA3206_IDS[0].to_string(),
        Some(day.clone()),
    )
    .encode()
    .unwrap();

    assign_all_to_test_space(&pool).await;
    let page = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        Some(legacy),
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();

    // Old semantics for the legacy page: both of block A's rows are behind
    // the cursor, so the page resumes at block B.
    let keys: Vec<(String, String, String)> = page.items.iter().map(entry_key).collect();
    assert_eq!(
        keys,
        vec![
            (
                day.clone(),
                PA3206_IDS[1].to_string(),
                "due_date".to_string()
            ),
            (
                day.clone(),
                PA3206_IDS[1].to_string(),
                "scheduled_date".to_string()
            ),
            (
                day.clone(),
                PA3206_IDS[2].to_string(),
                "due_date".to_string()
            ),
            (
                day.clone(),
                PA3206_IDS[2].to_string(),
                "scheduled_date".to_string()
            ),
        ],
        "a pre-#3206 cursor must be honoured with its original two-term \
         semantics, not rejected"
    );

    // And the cursor this query hands out carries the full triple.
    let page1 = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(1),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();
    let issued = agaric_store::pagination::Cursor::decode(
        page1
            .next_cursor
            .as_deref()
            .expect("has_more implies cursor"),
    )
    .unwrap();
    assert_eq!(
        issued.projected_agenda_key(),
        (PA3206_IDS[0], Some("due_date")),
        "an issued cursor must round-trip the (block_id, source) pair"
    );
}

/// The cache branch and the on-the-fly projector are swappable *mid*
/// pagination: the materializer can populate (or a snapshot restore can
/// wipe) `projected_agenda_cache` between two page requests, and the
/// horizon guard then routes the next page to the other branch. A cursor
/// minted by either branch must therefore be consumed correctly by BOTH.
///
/// This alternates branches on every page — starting from each branch in
/// turn, at every page size that can straddle a `(date, block)` duplicate
/// pair — and asserts the concatenation is still an exact partition of the
/// window. Keying on `(date, block_id)` alone, or disagreeing about the
/// third term's meaning across the two branches, drops rows here.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_cursor_is_portable_across_both_branches_3206() {
    let (pool, _dir) = test_pool().await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base_str = chrono::NaiveDate::from_ymd_opt(2050, 3, 30)
        .unwrap()
        .format("%Y-%m-%d")
        .to_string();
    for id in PA3206_IDS {
        insert_dual_source_repeater(&pool, id, &base_str).await;
    }
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();

    let day_date = pinned_today + chrono::Duration::days(4);
    let day = day_date.format("%Y-%m-%d").to_string();

    // Both branches must agree on the unpaginated window before the
    // cross-branch paging assertion means anything.
    assign_all_to_test_space(&pool).await;
    let cache_full = list_projected_agenda_inner_with_today(
        &pool,
        day.clone(),
        day.clone(),
        None,
        Some(200),
        &test_space_scope(),
        pinned_today,
    )
    .await
    .unwrap();
    let fly_full =
        list_projected_agenda_on_the_fly(&pool, day_date, day_date, 200, pinned_today, None, None)
            .await
            .unwrap();
    let expected: Vec<(String, String, String)> = cache_full.items.iter().map(entry_key).collect();
    assert_eq!(
        expected,
        fly_full.items.iter().map(entry_key).collect::<Vec<_>>(),
        "fixture: the cache branch and the projector must see the same window"
    );
    assert_eq!(
        expected.len(),
        6,
        "fixture: six rows, three duplicate pairs"
    );

    for page_size in 1..=5i64 {
        for start_on_cache in [true, false] {
            let mut collected: Vec<(String, String, String)> = Vec::new();
            let mut cursor: Option<String> = None;
            let mut on_cache = start_on_cache;
            let mut pages = 0usize;
            loop {
                let page = if on_cache {
                    list_projected_agenda_inner_with_today(
                        &pool,
                        day.clone(),
                        day.clone(),
                        cursor.clone(),
                        Some(page_size),
                        &test_space_scope(),
                        pinned_today,
                    )
                    .await
                    .unwrap()
                } else {
                    let decoded = cursor
                        .as_deref()
                        .map(|c| agaric_store::pagination::Cursor::decode(c).unwrap());
                    list_projected_agenda_on_the_fly(
                        &pool,
                        day_date,
                        day_date,
                        page_size,
                        pinned_today,
                        decoded.as_ref(),
                        None,
                    )
                    .await
                    .unwrap()
                };
                collected.extend(page.items.iter().map(entry_key));
                pages += 1;
                assert!(
                    pages <= 10,
                    "page size {page_size} (start_on_cache={start_on_cache}): \
                     cross-branch pagination failed to terminate"
                );
                match page.next_cursor {
                    Some(c) => {
                        cursor = Some(c);
                        // Swap branches for the next page — the whole point.
                        on_cache = !on_cache;
                    }
                    None => break,
                }
            }
            assert_eq!(
                collected, expected,
                "page size {page_size} (start_on_cache={start_on_cache}): \
                 alternating the two branches must still partition the window \
                 exactly once (#3206)"
            );
        }
    }
}

/// `cursor` crosses the IPC boundary, so a client can hand
/// `list_projected_agenda` any string at all. #3206 packs two components
/// into the single `id` slot with a `\u{1f}` separator, which adds a
/// parsing step to that untrusted path. It must never panic: a structurally
/// invalid cursor has to surface `AppError::Validation`, and a
/// structurally VALID cursor carrying nonsense in the packed slot has to
/// page harmlessly (a client can only mis-page itself).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projected_agenda_rejects_or_survives_hostile_cursors_3206() {
    let (pool, _dir) = test_pool().await;

    let pinned_today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
    let base_str = chrono::NaiveDate::from_ymd_opt(2050, 3, 30)
        .unwrap()
        .format("%Y-%m-%d")
        .to_string();
    for id in PA3206_IDS {
        insert_dual_source_repeater(&pool, id, &base_str).await;
    }
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, pinned_today)
        .await
        .unwrap();
    assign_all_to_test_space(&pool).await;
    let day = (pinned_today + chrono::Duration::days(4))
        .format("%Y-%m-%d")
        .to_string();

    let run = |cursor: Option<String>| {
        let pool = pool.clone();
        let day = day.clone();
        async move {
            list_projected_agenda_inner_with_today(
                &pool,
                day.clone(),
                day,
                cursor,
                Some(2),
                &test_space_scope(),
                pinned_today,
            )
            .await
        }
    };

    // 1. Structurally invalid cursors — must be a clean validation error.
    for (label, raw) in [
        ("not base64", "not base64!!"),
        // URL_SAFE_NO_PAD("\xff\xfe") — decodes to bytes that are not UTF-8.
        ("invalid UTF-8", "__g"),
        // Valid base64 + valid UTF-8, but not JSON.
        ("not JSON", "bm90LWpzb24"),
        // Valid JSON object, but `Cursor::id` is a required field.
        ("JSON without id", "e30"),
    ] {
        let err = run(Some(raw.to_string()))
            .await
            .err()
            .unwrap_or_else(|| panic!("hostile cursor `{label}` must be rejected"));
        assert!(
            matches!(err, AppError::Validation { .. }),
            "hostile cursor `{label}` must surface a validation error, got {err:?}"
        );
    }

    // 2. Structurally VALID cursors whose packed `id` slot is abusive. None
    //    of these may panic; each must return a page and terminate.
    let sep = '\u{1f}';
    for (label, id) in [
        (
            "leading separator (empty block_id)",
            format!("{sep}due_date"),
        ),
        (
            "trailing separator (empty source)",
            format!("{}{sep}", PA3206_IDS[0]),
        ),
        ("separator only", sep.to_string()),
        (
            "several separators",
            format!("{}{sep}due_date{sep}extra{sep}", PA3206_IDS[0]),
        ),
        ("empty id", String::new()),
        // A source that sorts after every real source value.
        (
            "out-of-range source",
            format!("{}{sep}\u{10ffff}", PA3206_IDS[2]),
        ),
    ] {
        let cursor = agaric_store::pagination::Cursor {
            id,
            position: None,
            deleted_at: Some(day.clone()),
            seq: None,
            rank: None,
        }
        .encode()
        .unwrap();
        let page = run(Some(cursor))
            .await
            .unwrap_or_else(|e| panic!("hostile cursor `{label}` must not error: {e:?}"));
        assert!(
            page.items.len() <= 2,
            "hostile cursor `{label}`: a page must never exceed its limit"
        );
        assert_eq!(
            page.next_cursor.is_some(),
            page.has_more,
            "hostile cursor `{label}`: `next_cursor` and `has_more` must agree"
        );
        // Whatever it returns must still be a suffix of the real window in
        // key order — never a duplicate or an out-of-order row.
        let keys: Vec<(String, String, String)> = page.items.iter().map(entry_key).collect();
        let mut sorted = keys.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(
            keys, sorted,
            "hostile cursor `{label}`: rows must stay in key order without duplicates"
        );
    }
}

// ======================================================================
// list_blocks with exclude_todo_states
// ======================================================================

/// Seed one agenda day: `(id, todo_state)` pairs, all on `date`, all in
/// `TEST_SPACE_ID`, all sourced `column:due_date`.
async fn seed_agenda_day(pool: &sqlx::SqlitePool, date: &str, rows: &[(&str, Option<&str>)]) {
    for (id, state) in rows {
        insert_block(pool, id, "content", "task", None, None).await;
        if let Some(s) = state {
            sqlx::query("UPDATE blocks SET todo_state = ? WHERE id = ?")
                .bind(s)
                .bind(id)
                .execute(pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
            .bind(date)
            .bind(id)
            .bind("column:due_date")
            .execute(pool)
            .await
            .unwrap();
    }
    assign_all_to_test_space(pool).await;
}

/// Call `list_blocks_inner` on the agenda-date branch.
async fn agenda_page(
    pool: &sqlx::SqlitePool,
    date: &str,
    exclude: Option<Vec<String>>,
    limit: Option<i64>,
) -> Result<
    agaric_store::pagination::PageResponse<agaric_store::pagination::ActiveBlockRow>,
    agaric_core::error::AppError,
> {
    list_blocks_inner(
        pool,
        None,
        None,
        None,
        Some(date.to_string()),
        None,
        None,
        None,
        exclude,
        None,
        limit,
        TEST_SPACE_ID.into(),
    )
    .await
}

/// A listed state is dropped; an unlisted one and a NULL state survive —
/// the `b.todo_state IS NULL OR …` arm of the predicate.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_agenda_excludes_listed_todo_states() {
    let (pool, _dir) = test_pool().await;
    seed_agenda_day(
        &pool,
        "2025-08-05",
        &[
            ("XTS_A_TODO", Some("TODO")),
            ("XTS_B_DONE", Some("DONE")),
            ("XTS_C_CANCEL", Some("CANCELLED")),
            ("XTS_D_NULL", None),
        ],
    )
    .await;

    let resp = agenda_page(&pool, "2025-08-05", Some(vec!["DONE".into()]), None)
        .await
        .unwrap();
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, vec!["XTS_A_TODO", "XTS_C_CANCEL", "XTS_D_NULL"]);

    // An empty exclusion list is no filter at all.
    let unfiltered = agenda_page(&pool, "2025-08-05", Some(vec![]), None)
        .await
        .unwrap();
    assert_eq!(unfiltered.items.len(), 4);
}

/// The whole point of pushing the filter into SQL: the exclusion runs
/// BEFORE `LIMIT`, so excluded rows cannot fill a page and strand the rows
/// behind them. A client-side drop after the page cap returns an empty page
/// here — which is what took `LoadMoreButton` down with it (#738 sub-2).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_agenda_exclusion_runs_before_the_page_limit() {
    let (pool, _dir) = test_pool().await;
    seed_agenda_day(
        &pool,
        "2025-08-06",
        &[
            ("XTS_P1_DONE", Some("DONE")),
            ("XTS_P2_DONE", Some("DONE")),
            ("XTS_P3_TODO", Some("TODO")),
        ],
    )
    .await;

    let resp = agenda_page(&pool, "2025-08-06", Some(vec!["DONE".into()]), Some(2))
        .await
        .unwrap();
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, vec!["XTS_P3_TODO"]);
    assert!(!resp.has_more);
    assert!(resp.next_cursor.is_none());
}

/// Only `pagination::list_agenda` carries the predicate, so asking any other
/// branch for it is a rejection rather than an unfiltered answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_rejects_exclude_todo_states_off_the_agenda_date_branch() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "XTS_PARENT", "page", "Home", None, None).await;
    insert_block(
        &pool,
        "XTS_CHILD",
        "content",
        "child",
        Some("XTS_PARENT"),
        Some(1),
    )
    .await;
    assign_all_to_test_space(&pool).await;

    let err = list_blocks_inner(
        &pool,
        Some(agaric_core::ulid::BlockId::from("XTS_PARENT")),
        None,
        None,
        None,
        None,
        None,
        None,
        Some(vec!["DONE".into()]),
        None,
        None,
        TEST_SPACE_ID.into(),
    )
    .await
    .expect_err("exclude_todo_states off the agenda-date branch must be refused");
    assert!(
        matches!(err, agaric_core::error::AppError::Validation { .. }),
        "expected Validation, got {err:?}"
    );

    // The same request WITHOUT the knob is served normally, so the rejection
    // is the filter's doing and not the fixture's.
    let ok = list_blocks_inner(
        &pool,
        Some(agaric_core::ulid::BlockId::from("XTS_PARENT")),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(),
    )
    .await
    .unwrap();
    assert_eq!(ok.items.len(), 1);
}

// =====================================================================
// agenda_range_inner — MCP `get_agenda`: dated blocks + projected repeats
//
// =====================================================================

/// Seed a block straight into `blocks`, bypassing the materializer, so the
/// projected half runs the deterministic on-the-fly projector.
async fn insert_dated_block(
    pool: &SqlitePool,
    id: &str,
    todo_state: Option<&str>,
    due_date: Option<&str>,
    scheduled_date: Option<&str>,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, todo_state, due_date, scheduled_date)
         VALUES (?, 'content', 'dated', ?, ?, ?)",
    )
    .bind(id)
    .bind(todo_state)
    .bind(due_date)
    .bind(scheduled_date)
    .execute(pool)
    .await
    .unwrap();
}

async fn insert_repeat_rule(pool: &SqlitePool, id: &str, rule: &str) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', ?)")
        .bind(id)
        .bind(rule)
        .execute(pool)
        .await
        .unwrap();
}

/// `(date, block_id, source, projected)` of every row, in page order.
fn range_rows(
    page: &PageResponse<agaric_store::pagination::AgendaRangeEntry>,
) -> Vec<(String, String, String, bool)> {
    page.items
        .iter()
        .map(|e| {
            (
                e.date.clone(),
                e.block.id.as_str().to_string(),
                e.source.clone(),
                e.projected,
            )
        })
        .collect()
}

fn row(date: &str, id: &str, source: &str, projected: bool) -> (String, String, String, bool) {
    (date.into(), id.into(), source.into(), projected)
}

#[tokio::test]
async fn agenda_range_returns_dated_and_projected_rows_once_5393() {
    let (pool, _dir) = test_pool().await;
    insert_dated_block(&pool, "AR_TODO", Some("TODO"), Some("2026-03-04"), None).await;
    // A dated block need not be a task.
    insert_dated_block(&pool, "AR_SCHED", None, None, Some("2026-03-05")).await;
    insert_dated_block(&pool, "AR_WEEKLY", Some("TODO"), Some("2026-03-03"), None).await;
    insert_repeat_rule(&pool, "AR_WEEKLY", "weekly").await;
    insert_dated_block(&pool, "AR_DONE", Some("DONE"), Some("2026-03-06"), None).await;
    insert_dated_block(&pool, "AR_OFF", Some("CANCELLED"), Some("2026-03-06"), None).await;
    insert_dated_block(&pool, "AR_FIRST", Some("TODO"), Some("2026-03-02"), None).await;
    insert_dated_block(&pool, "AR_LAST", Some("TODO"), None, Some("2026-03-15")).await;
    insert_dated_block(&pool, "AR_BEFORE", Some("TODO"), Some("2026-03-01"), None).await;
    insert_dated_block(&pool, "AR_AFTER", Some("TODO"), None, Some("2026-03-16")).await;
    insert_dated_block(&pool, "AR_GONE", Some("TODO"), Some("2026-03-07"), None).await;
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = 'AR_GONE'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES ('AR_TPL_PAGE', 'page', 'tpl', 'AR_TPL_PAGE')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES ('AR_TPL_PAGE', 'template', 'true')",
    )
    .execute(&pool)
    .await
    .unwrap();
    insert_dated_block(&pool, "AR_TPL", Some("TODO"), Some("2026-03-08"), None).await;
    sqlx::query(
        "UPDATE blocks SET parent_id = 'AR_TPL_PAGE', page_id = 'AR_TPL_PAGE' WHERE id = 'AR_TPL'",
    )
    .execute(&pool)
    .await
    .unwrap();

    assign_all_to_test_space(&pool).await;
    let page = agenda_range_inner(
        &pool,
        "2026-03-02".into(),
        "2026-03-15".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .unwrap();

    assert_eq!(
        range_rows(&page),
        vec![
            row("2026-03-02", "AR_FIRST", "due_date", false),
            row("2026-03-03", "AR_WEEKLY", "due_date", false),
            row("2026-03-04", "AR_TODO", "due_date", false),
            row("2026-03-05", "AR_SCHED", "scheduled_date", false),
            row("2026-03-10", "AR_WEEKLY", "due_date", true),
            row("2026-03-15", "AR_LAST", "scheduled_date", false),
        ]
    );
    assert!(!page.has_more);
    assert_eq!(page.next_cursor, None);
}

/// The dated rows, the cached projection and the one computed on the fly leave
/// out the tasks of a journal template that is not marked as a template.
#[tokio::test]
async fn agenda_leaves_out_the_journal_templates_tasks() {
    let (pool, _dir) = test_pool().await;
    let today = chrono::Local::now().date_naive();
    let day = |n: i64| {
        (today + chrono::Duration::days(n))
            .format("%Y-%m-%d")
            .to_string()
    };
    for (page, task) in [("AR_JT_PAGE", "AR_JT_TASK"), ("AR_OWN_PAGE", "AR_OWN_TASK")] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'p', ?1)",
        )
        .bind(page)
        .execute(&pool)
        .await
        .unwrap();
        insert_dated_block(&pool, task, Some("TODO"), Some(&day(0)), None).await;
        insert_repeat_rule(&pool, task, "weekly").await;
        sqlx::query("UPDATE blocks SET parent_id = ?1, page_id = ?1 WHERE id = ?2")
            .bind(page)
            .bind(task)
            .execute(&pool)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES ('AR_JT_PAGE', 'journal-template', 'true')",
    )
    .execute(&pool)
    .await
    .unwrap();
    assign_all_to_test_space(&pool).await;

    let expected = vec![
        row(&day(0), "AR_OWN_TASK", "due_date", false),
        row(&day(7), "AR_OWN_TASK", "due_date", true),
    ];
    let range = || async {
        let page = agenda_range_inner(&pool, day(0), day(8), None, None, &test_space_scope())
            .await
            .unwrap();
        range_rows(&page)
    };
    // Another value makes no template (#7786).
    let both = vec![
        row(&day(0), "AR_JT_TASK", "due_date", false),
        row(&day(0), "AR_OWN_TASK", "due_date", false),
        row(&day(7), "AR_JT_TASK", "due_date", true),
        row(&day(7), "AR_OWN_TASK", "due_date", true),
    ];
    let set_value = async |value: &str| {
        sqlx::query("UPDATE block_properties SET value_text = ?1 WHERE block_id = 'AR_JT_PAGE'")
            .bind(value)
            .execute(&pool)
            .await
            .unwrap();
    };
    assert_eq!(range().await, expected, "computed on the fly");
    set_value("Daily").await;
    assert_eq!(range().await, both, "computed on the fly");
    set_value("true").await;
    // A row the older rule left behind stays hidden until the next rebuild.
    agaric_store::cache::rebuild_projected_agenda_cache(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO projected_agenda_cache (block_id, projected_date, source) \
         VALUES ('AR_JT_TASK', ?1, 'due_date')",
    )
    .bind(day(7))
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(range().await, expected, "from the cache");
    set_value("Daily").await;
    assert_eq!(range().await, both, "from the cache");
}

/// A `.+` rule projects from today, so a base date of `today + 7` projects
/// onto itself: the block's own date must come back once, as the dated row.
#[tokio::test]
async fn agenda_range_dot_plus_base_date_appears_once_5393() {
    let (pool, _dir) = test_pool().await;
    let today = chrono::Local::now().date_naive();
    let day = |n: i64| {
        (today + chrono::Duration::days(n))
            .format("%Y-%m-%d")
            .to_string()
    };
    insert_dated_block(&pool, "AR_DOTPLUS", Some("TODO"), Some(&day(7)), None).await;
    insert_repeat_rule(&pool, "AR_DOTPLUS", ".+1w").await;

    assign_all_to_test_space(&pool).await;
    let page = agenda_range_inner(&pool, day(0), day(14), None, None, &test_space_scope())
        .await
        .unwrap();

    assert_eq!(
        range_rows(&page),
        vec![
            row(&day(7), "AR_DOTPLUS", "due_date", false),
            row(&day(14), "AR_DOTPLUS", "due_date", true),
        ]
    );
}

#[tokio::test]
async fn agenda_range_rejects_end_before_start_5393() {
    let (pool, _dir) = test_pool().await;
    let err = agenda_range_inner(
        &pool,
        "2026-05-01".into(),
        "2026-04-30".into(),
        None,
        None,
        &test_space_scope(),
    )
    .await
    .expect_err("end < start");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

/// Walking every page at every page size returns exactly the single-page
/// result: dated and projected rows share dates (and blocks), so page
/// boundaries land between the two halves and between the two sources.
/// `PG_E` and `PG_F` sort after the last projected row, so the walk's tail
/// continues only on the dated half's own lookahead.
#[tokio::test]
async fn agenda_range_cursor_walk_matches_single_page_5393() {
    let (pool, _dir) = test_pool().await;
    insert_dated_block(
        &pool,
        "PG_A",
        Some("TODO"),
        Some("2026-03-01"),
        Some("2026-03-02"),
    )
    .await;
    insert_repeat_rule(&pool, "PG_A", "daily").await;
    insert_dated_block(
        &pool,
        "PG_B",
        Some("TODO"),
        Some("2026-03-02"),
        Some("2026-03-02"),
    )
    .await;
    insert_dated_block(&pool, "PG_C", Some("TODO"), Some("2026-03-02"), None).await;
    insert_repeat_rule(&pool, "PG_C", "daily").await;
    insert_dated_block(&pool, "PG_D", None, None, Some("2026-03-03")).await;
    insert_dated_block(&pool, "PG_E", None, None, Some("2026-03-04")).await;
    insert_dated_block(&pool, "PG_F", None, None, Some("2026-03-04")).await;

    let (start, end) = ("2026-03-01", "2026-03-04");
    assign_all_to_test_space(&pool).await;
    let whole = agenda_range_inner(
        &pool,
        start.into(),
        end.into(),
        None,
        Some(500),
        &test_space_scope(),
    )
    .await
    .unwrap();
    let whole = range_rows(&whole);
    assert_eq!(
        whole,
        vec![
            row("2026-03-01", "PG_A", "due_date", false),
            row("2026-03-02", "PG_A", "due_date", true),
            row("2026-03-02", "PG_A", "scheduled_date", false),
            row("2026-03-02", "PG_B", "due_date", false),
            row("2026-03-02", "PG_B", "scheduled_date", false),
            row("2026-03-02", "PG_C", "due_date", false),
            row("2026-03-03", "PG_A", "due_date", true),
            row("2026-03-03", "PG_A", "scheduled_date", true),
            row("2026-03-03", "PG_C", "due_date", true),
            row("2026-03-03", "PG_D", "scheduled_date", false),
            row("2026-03-04", "PG_A", "due_date", true),
            row("2026-03-04", "PG_A", "scheduled_date", true),
            row("2026-03-04", "PG_C", "due_date", true),
            row("2026-03-04", "PG_E", "scheduled_date", false),
            row("2026-03-04", "PG_F", "scheduled_date", false),
        ]
    );

    for limit in 1..=whole.len() {
        let mut walked = Vec::new();
        let mut cursor = None;
        loop {
            let page = agenda_range_inner(
                &pool,
                start.into(),
                end.into(),
                cursor,
                Some(i64::try_from(limit).unwrap()),
                &test_space_scope(),
            )
            .await
            .unwrap();
            assert!(page.items.len() <= limit, "limit {limit}: page over limit");
            walked.extend(range_rows(&page));
            if !page.has_more {
                break;
            }
            cursor = page.next_cursor;
            assert!(cursor.is_some(), "limit {limit}: has_more without a cursor");
        }
        assert_eq!(
            walked, whole,
            "limit {limit}: walk differs from single page"
        );
    }
}
