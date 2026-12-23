use crate::prelude::*;

// ======================================================================
// Op log compaction commands
// ======================================================================

#[tokio::test]
async fn get_compaction_status_returns_correct_counts() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Empty op log — expect zeros
    let status = get_compaction_status_inner(&pool).await.unwrap();
    assert_eq!(status.total_ops, 0, "empty log should have 0 total ops");
    assert!(
        status.oldest_op_date.is_none(),
        "empty log should have no oldest date"
    );
    assert_eq!(
        status.eligible_ops, 0,
        "empty log should have 0 eligible ops"
    );
    assert_eq!(
        status.retention_days,
        agaric_sync::snapshot::DEFAULT_RETENTION_DAYS,
        "retention_days should match default"
    );

    // Create a few blocks (each produces one op)
    create_block_inner(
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
    create_block_inner(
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
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block three".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();

    let status = get_compaction_status_inner(&pool).await.unwrap();
    assert_eq!(
        status.total_ops, 3,
        "should have 3 ops after creating 3 blocks"
    );
    assert!(
        status.oldest_op_date.is_some(),
        "should have an oldest date"
    );
    // All ops are recent (just created), so none should be eligible
    assert_eq!(
        status.eligible_ops, 0,
        "recently created ops should not be eligible"
    );

    mat.shutdown();
}

#[tokio::test]
async fn compact_op_log_cmd_deletes_old_ops() {
    let (pool, _dir) = test_pool().await;

    // Insert ops with old timestamps (> 90 days ago) directly into op_log
    let old_ts: i64 = 1_704_067_200_000;
    for i in 1..=5 {
        let block_id = format!("01HZ00000000000000000BLOCK{i:02}");
        // Insert a block so the op references a valid block
        insert_block(
            &pool,
            &block_id,
            "content",
            &format!("old block {i}"),
            None,
            Some(i),
        )
        .await;
        // Insert op_log entry with old timestamp
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
             VALUES (?, ?, 'create_block', ?, 'fakehash' || ?, ?)",
        )
        .bind(DEV)
        .bind(i)
        .bind(format!(
            r#"{{"block_id":"{block_id}","block_type":"content","content":"old block {i}","parent_id":null,"position":{i}}}"#
        ))
        .bind(i)
        .bind(old_ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Also insert a recent op
    let recent_block_id = "01HZ00000000000000000BLOCKRE";
    insert_block(
        &pool,
        recent_block_id,
        "content",
        "recent block",
        None,
        Some(6),
    )
    .await;
    let recent_ts = agaric_lib::db::now_ms();
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
         VALUES (?, ?, 'create_block', ?, 'fakehash_recent', ?)",
    )
    .bind(DEV)
    .bind(6)
    .bind(format!(
        r#"{{"block_id":"{recent_block_id}","block_type":"content","content":"recent block","parent_id":null,"position":6}}"#
    ))
    .bind(recent_ts)
    .execute(&pool)
    .await
    .unwrap();

    // Verify initial state
    let total_before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total_before, 6, "should have 6 ops before compaction");

    // Run compaction with 90-day retention
    let result = compact_op_log_cmd_inner(&pool, 90).await.unwrap();
    assert_eq!(result.ops_deleted, 5, "should report 5 old ops as deleted");

    // Verify remaining ops
    let total_after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        total_after, 1,
        "only the recent op should remain after compaction"
    );
}

/// A boot whose replay failed left ops in the log and in no engine, and the
/// next boot replays them from the log. The purge leaves them there.
#[tokio::test]
async fn a_purge_after_a_boot_that_left_ops_out_removes_no_history_6525() {
    let (pool, _dir) = test_pool().await;
    let block_id = "01HZ00000000000000000BLOCK01";
    insert_block(&pool, block_id, "content", "old block", None, Some(1)).await;
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
         VALUES (?, 1, 'create_block', ?, 'fakehash1', 1704067200000)",
    )
    .bind(DEV)
    .bind(format!(
        r#"{{"block_id":"{block_id}","block_type":"content","content":"old block","parent_id":null,"position":1}}"#
    ))
    .execute(&pool)
    .await
    .unwrap();
    let materializer = Materializer::new(pool.clone());
    materializer.loro_state().registry.boot_left_ops_out();

    let result = compaction::save_engines_then_compact(&pool, &materializer, 90).await;

    assert!(
        matches!(result, Err(AppError::Snapshot(_))),
        "the purge is refused, got {result:?}"
    );
    let ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        ops, 1,
        "the op past the retention window is still in the log"
    );
    materializer.shutdown();
}

/// The periodic tick, the daily snapshot job, suspend and exit all run
/// `compact_when_due`, which reads the op-log head, waits for the background
/// queue, and then moves the apply cursor up to the head it read. A purge that
/// empties the log during that wait clamps the cursor to 0, and the pass must
/// not put it back above the log.
///
/// Single-threaded on purpose: the pass is polled by hand, and the consumer
/// that answers its drain runs only while this test yields, so the pass cannot
/// reach its cursor write before the purge commits.
#[tokio::test]
async fn a_pass_that_read_the_head_before_a_purge_leaves_the_cursor_on_the_log_6518() {
    use std::future::Future;
    use std::sync::atomic::Ordering;

    let (pool, _dir) = test_pool().await;
    for seq in 1..=3_i64 {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
             VALUES (?, ?, 'create_block', '{}', 'fakehash' || ?, 1704067200000)",
        )
        .bind(DEV)
        .bind(seq)
        .bind(seq)
        .execute(&pool)
        .await
        .unwrap();
    }
    let materializer = Materializer::new(pool.clone());
    materializer.flush_background().await.unwrap();

    let mut pass = std::pin::pin!(agaric_engine::loro::snapshot::compact_when_due(
        &pool,
        &materializer
    ));
    // The pass reads the head before it asks the queue to drain, so the
    // consumer counting that request says the head is read.
    let drains = || materializer.metrics().bg_processed.load(Ordering::Relaxed);
    let drains_before = drains();
    while drains() == drains_before {
        let polled = std::future::poll_fn(|cx| std::task::Poll::Ready(pass.as_mut().poll(cx)));
        assert!(
            polled.await.is_pending(),
            "the pass finished before the purge ran"
        );
        tokio::task::yield_now().await;
    }

    let purge = compaction::save_engines_then_compact(&pool, &materializer, 90)
        .await
        .unwrap();
    assert_eq!(
        purge.ops_deleted, 3,
        "every op is past the retention window"
    );
    pass.await;

    let (cursor, frontier): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1), \
                (SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE is_replicated = 0)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (cursor, frontier),
        (0, 0),
        "the cursor stands on the emptied log"
    );
    materializer.shutdown();
}

#[tokio::test]
async fn compact_op_log_cmd_noop_when_no_old_ops() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create recent ops only
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "recent one".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "recent two".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    let result = compact_op_log_cmd_inner(&pool, 90).await.unwrap();
    assert_eq!(
        result.ops_deleted, 0,
        "no ops should be deleted when none are eligible"
    );

    // Verify all ops remain
    let total: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 2, "both recent ops should remain");

    mat.shutdown();
}

/// `compact_op_log_cmd_inner` reports the number of rows the purge
/// actually removed, which the frontier guard inside
/// `snapshot::compact_op_log` can make smaller than a pre-flight count of
/// eligible ops. Seeds N eligible ops and asserts `ops_deleted` matches the
/// real row delta in `op_log`.
#[tokio::test]
async fn compact_op_log_returns_real_deleted_count() {
    let (pool, _dir) = test_pool().await;

    // Pre-seed N=4 eligible (old) ops + 1 recent op so the recount,
    // the inner DELETE, and the actual table delta are all observable.
    let old_ts: i64 = 1_704_067_200_000;
    let n_old: i64 = 4;
    for i in 1..=n_old {
        let block_id = format!("01HZ00000000000000000BLK{i:03}");
        insert_block(
            &pool,
            &block_id,
            "content",
            &format!("old block {i}"),
            None,
            Some(i),
        )
        .await;
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
             VALUES (?, ?, 'create_block', ?, 'fakehash_old' || ?, ?)",
        )
        .bind(DEV)
        .bind(i)
        .bind(format!(
            r#"{{"block_id":"{block_id}","block_type":"content","content":"old block {i}","parent_id":null,"position":{i}}}"#
        ))
        .bind(i)
        .bind(old_ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // One recent op so the frontier is well-defined and the cutoff
    // comparison has a "kept" row to leave behind.
    let recent_block_id = "01HZ00000000000000000BLKREC";
    insert_block(
        &pool,
        recent_block_id,
        "content",
        "recent block",
        None,
        Some(n_old + 1),
    )
    .await;
    let recent_ts = agaric_lib::db::now_ms();
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, op_type, payload, hash, created_at) \
         VALUES (?, ?, 'create_block', ?, 'fakehash_recent', ?)",
    )
    .bind(DEV)
    .bind(n_old + 1)
    .bind(format!(
        r#"{{"block_id":"{}","block_type":"content","content":"recent block","parent_id":null,"position":{}}}"#,
        recent_block_id, n_old + 1
    ))
    .bind(recent_ts)
    .execute(&pool)
    .await
    .unwrap();

    let count_before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count_before,
        n_old + 1,
        "fixture should seed {} ops before compaction",
        n_old + 1
    );

    let result = compact_op_log_cmd_inner(&pool, 90).await.unwrap();

    let count_after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let actual_deleted = count_before - count_after;

    // Core invariant: the reported `ops_deleted` is the **real**
    // number of rows the inner DELETE removed, not a pre-flight count.
    assert_eq!(
        result.ops_deleted, actual_deleted,
        "ops_deleted ({}) must equal the actual op_log row delta ({}); \
          regression — wrapper is reporting a stale count",
        result.ops_deleted, actual_deleted
    );

    // Sanity: with the seeded fixture, exactly the old ops should go.
    assert_eq!(
        result.ops_deleted, n_old,
        "with {n_old} eligible ops and 1 recent op, ops_deleted must equal {n_old}"
    );
}

#[tokio::test]
async fn compact_op_log_cmd_rejects_retention_days_zero() {
    // Regression: retention_days = 0 must be rejected up-front with
    // AppError::validation("retention_days.too_small") before any DB work
    // (otherwise cutoff = now() and the entire op log is purged).
    let (pool, _dir) = test_pool().await;

    let result = compact_op_log_cmd_inner(&pool, 0).await;

    let err = result.expect_err("retention_days = 0 should be rejected");
    assert!(
        matches!(&err, AppError::Validation { message: msg, .. } if msg == "retention_days.too_small"),
        "expected AppError::validation(\"retention_days.too_small\"), got {err:?}"
    );

    // Belt-and-braces: also reject any value below the floor.
    let result = compact_op_log_cmd_inner(
        &pool,
        agaric_lib::commands::compaction::MIN_RETENTION_DAYS - 1,
    )
    .await;
    let err = result.expect_err("retention_days below floor should be rejected");
    assert!(
        matches!(&err, AppError::Validation { message: msg, .. } if msg == "retention_days.too_small"),
        "expected AppError::validation(\"retention_days.too_small\"), got {err:?}"
    );
}
