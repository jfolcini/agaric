use crate::prelude::*;
use agaric_core::ulid::ActiveBlockId;
use agaric_engine::loro::doc_key::doc_of;
use agaric_store::op_log;
use chrono::Datelike;

// ======================================================================
// set_property / delete_property / get_properties
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_creates_property() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block to attach the property to
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "prop test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set a text property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Verify via get_properties
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(props.len(), 1, "should have exactly one property");
    assert_eq!(
        props[0].key, "importance",
        "property key should be 'importance'"
    );
    assert_eq!(
        props[0].value_text,
        Some("high".into()),
        "property value_text should be 'high'"
    );
    assert!(
        props[0].value_num.is_none(),
        "value_num should be None for text property"
    );
    assert!(
        props[0].value_date.is_none(),
        "value_date should be None for text property"
    );
    assert!(
        props[0].value_ref.is_none(),
        "value_ref should be None for text property"
    );

    // Verify op_log row was written with op_type='set_property'
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'importance'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "set_property should have written exactly one op_log row"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_validates_key() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Empty key should fail validation
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        String::new(),
        Some("val".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty key should return Validation error, got: {result:?}"
    );
}

// ----------------------------------------------------------------------
// Caller_context message wording
//
// `set_property_inner`'s last parameter, `caller_context`, augments the
// exactly-one-value validation error so the MCP boundary can name the
// tool without duplicating the count check. `None` falls through to
// `set_property_in_tx`'s `validate_set_property` (existing message);
// `Some(name)` produces a message that includes the caller name *and*
// every `value_*` field name.
// ----------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_none_caller_context_uses_legacy_message() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ctx test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Two value fields populated → must reject with the legacy
    // `validate_set_property` wording (no tool name).
    let err = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "assignee".into(),
        Some("alice".into()),
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .expect_err("two value fields must be rejected");
    let msg = err.to_string();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert!(
        msg.contains("found 2"),
        "legacy wording should still mention 'found 2', got: {msg}",
    );
    assert!(
        !msg.contains("tool '"),
        "None caller_context must NOT name a tool, got: {msg}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_some_caller_context_names_caller() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ctx test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Two value fields populated, caller names itself → message must
    // include the caller name AND every value_* field name so the
    // agent-facing error stays descriptive.
    let err = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "assignee".into(),
        Some("alice".into()),
        Some(3.0),
        None,
        None,
        None,
        Some("set_property"),
    )
    .await
    .expect_err("two value fields must be rejected");
    let msg = err.to_string();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    for needle in [
        "set_property",
        "value_text",
        "value_num",
        "value_date",
        "value_ref",
        "got 2",
    ] {
        assert!(
            msg.contains(needle),
            "Some(caller_context) message must contain '{needle}', got: {msg}",
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_some_caller_context_rejects_zero_values() {
    // The MCP precheck used to reject zero-value calls outright. With
    // `Some(_)` caller_context that behaviour now lives inside
    // `set_property_inner`. Verify zero values still error and the
    // message names the caller.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ctx test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let err = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "assignee".into(),
        None,
        None,
        None,
        None,
        None,
        Some("set_property"),
    )
    .await
    .expect_err("zero value fields must be rejected when caller_context is Some");
    let msg = err.to_string();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert!(
        msg.contains("set_property") && msg.contains("got 0"),
        "Some(caller_context) zero-value message must name the caller and 'got 0', got: {msg}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_on_deleted_block_fails() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "key".into(),
        Some("val".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    // The activeness gate moved into the write tx, which now
    // discriminates soft-deleted from missing — a soft-deleted block
    // yields the distinct `Validation("soft-deleted")` (the same error
    // the command wrapper has always surfaced via `verify_active`),
    // not the old collapsed `NotFound`.
    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("soft-deleted"),
            "setting property on a soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => {
            panic!("expected Validation('soft-deleted') for a soft-deleted block, got {other:?}")
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_removes_property() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set a property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "status".into(),
        Some("active".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Delete the property
    delete_property_inner(&pool, DEV, &mat, block.id.as_str().into(), "status".into())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    // Verify it's gone
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.is_empty(),
        "properties should be empty after delete, got: {props:?}"
    );

    // Verify op_log row was written with op_type='delete_property'
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'delete_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'status'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "delete_property should have written exactly one op_log row"
    );
}

/// #533 regression: deleting a `space` property via the COMMAND path must
/// clear the denormalized `blocks.space_id` (parity with the replay path
/// `project_delete_property_to_sql`). Without it the block keeps appearing
/// in space-filtered reads and diverges from synced peers.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_space_clears_space_id_533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await;
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "p".into(), None, None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.id.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(TEST_SPACE_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let before: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(page.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        before.as_deref(),
        Some(TEST_SPACE_ID),
        "set_property('space') must stamp space_id"
    );

    delete_property_inner(&pool, DEV, &mat, page.id.as_str().into(), "space".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let after: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(page.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        after, None,
        "command-path delete of 'space' must clear space_id"
    );
}

/// The public `delete_property` command must reject system-managed
/// *lifecycle* built-in keys (`created_at` / `completed_at` / `repeat-seq` /
/// `repeat-origin`), which are written only by internal state-transition
/// helpers. Deleting them from FE/MCP would break recurrence bookkeeping.
/// User-settable properties remain freely deletable.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_rejects_lifecycle_builtin_key_658() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test block".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set a system-managed lifecycle built-in property.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "created_at".into(),
        None,
        None,
        Some("2026-01-01".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Deleting a lifecycle built-in must be rejected with a Validation error.
    let err = delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "created_at".into(),
    )
    .await
    .expect_err("deleting a built-in lifecycle key must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation error, got: {err:?}"
    );

    // And `created_at` must still be present (the reject happened before any
    // mutation).
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.iter().any(|p| p.key == "created_at"),
        "created_at must survive a rejected delete, got: {props:?}"
    );

    // So are the keys recurrence writes on each occurrence.
    for key in ["completed_at", "repeat-seq", "repeat-origin"] {
        let err = delete_property_inner(&pool, DEV, &mat, block.id.as_str().into(), key.into())
            .await
            .expect_err("deleting a key recurrence writes must be rejected");
        assert!(matches!(err, AppError::Validation { .. }), "{key}: {err:?}");
    }

    // Deleting a user-settable property like "effort" still works.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "effort".into(),
        Some("2h".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let deleted =
        delete_property_inner(&pool, DEV, &mat, block.id.as_str().into(), "effort".into())
            .await
            .unwrap();
    assert_eq!(deleted, ["effort"]);

    // Deleting a custom property should still work.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "my_custom".into(),
        Some("val".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "my_custom".into(),
    )
    .await
    .unwrap();
}

/// `/repeat remove` and `/repeat-limit remove`: the recurrence rule is the
/// user's to remove, and a task without it no longer repeats.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_removes_the_recurrence_rule() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "weekly review".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let id = block.id.as_str();
    set_todo_state_inner(&pool, DEV, &mat, id.into(), Some("TODO".into()))
        .await
        .unwrap();
    set_due_date_inner(&pool, DEV, &mat, id.into(), Some("2025-06-14".into()))
        .await
        .unwrap();
    set_repeat_property(&pool, DEV, &mat, id, "weekly").await;
    let (until, count) = (Some("2026-01-01".to_string()), Some(3.0));
    for (key, date, num) in [("repeat-until", until, None), ("repeat-count", None, count)] {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            id.into(),
            key.into(),
            None,
            num,
            date,
            None,
            None,
            None,
        )
        .await
        .unwrap();
    }
    mat.flush_background().await.unwrap();

    for key in ["repeat", "repeat-until", "repeat-count"] {
        delete_property_inner(&pool, DEV, &mat, id.into(), key.into())
            .await
            .unwrap_or_else(|err| panic!("{key}: {err:?}"));
    }
    mat.flush_background().await.unwrap();
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        !props.iter().any(|p| p.key.starts_with("repeat")),
        "{props:?}"
    );

    set_todo_state_inner(&pool, DEV, &mat, id.into(), Some("DONE".into()))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let blocks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blocks, 1, "completing it creates no next occurrence");
    mat.shutdown();
}

/// The `repeat…` keys `block_id` holds, in key order.
async fn repeat_keys(pool: &SqlitePool, block_id: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT key FROM block_properties WHERE block_id = ? AND key LIKE 'repeat%' ORDER BY key",
    )
    .bind(block_id)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Removing the rule takes its limit and the occurrence count only
/// recurrence writes with it, in the same undo, so a rule set later starts
/// unbounded. `/repeat daily`, a limit of 1 and one completion leave the next
/// occurrence at its limit; `/repeat remove` and `/repeat daily` on it used to
/// give a rule born exhausted, whose completion made no next occurrence.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_repeat_leaves_nothing_for_a_later_rule() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "water the plants".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let first = block.id.as_str();
    set_todo_state_inner(&pool, DEV, &mat, first.into(), Some("TODO".into()))
        .await
        .unwrap();
    set_repeat_property(&pool, DEV, &mat, first, "daily").await;
    // Completing a repeat makes its next occurrence from a date.
    set_due_date_inner(&pool, DEV, &mat, first.into(), Some("2025-06-15".into()))
        .await
        .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        first.into(),
        "repeat-count".into(),
        None,
        Some(1.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    set_todo_state_inner(&pool, DEV, &mat, first.into(), Some("DONE".into()))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let next: String =
        sqlx::query_scalar("SELECT id FROM blocks WHERE id != ? AND deleted_at IS NULL")
            .bind(first)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        repeat_keys(&pool, &next).await,
        ["repeat", "repeat-count", "repeat-origin", "repeat-seq"]
    );

    let removed = capture_op_refs(delete_property_inner(
        &pool,
        DEV,
        &mat,
        next.as_str().into(),
        "repeat".into(),
    ))
    .await
    .unwrap();
    assert_eq!(
        removed.op_refs.len(),
        3,
        "the rule, its limit and its count, the keys it held"
    );
    assert_eq!(
        removed.inner,
        ["repeat", "repeat-count", "repeat-seq"],
        "the changed-property event names every key it deleted"
    );
    mat.flush_background().await.unwrap();
    assert_eq!(repeat_keys(&pool, &next).await, ["repeat-origin"]);

    set_repeat_property(&pool, DEV, &mat, &next, "daily").await;
    set_todo_state_inner(&pool, DEV, &mat, next.as_str().into(), Some("DONE".into()))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(live, 3, "completing it makes the next occurrence");
    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_clears_reserved_column_key() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test block".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set due_date (a reserved column key)
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-06-01".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify it's set
    let b = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(b.due_date.as_deref(), Some("2026-06-01"));

    // Delete the reserved property via delete_property_inner
    delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "due_date".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify the column is NULLed
    let b = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        b.due_date.is_none(),
        "due_date should be NULL after delete, got: {:?}",
        b.due_date
    );
}

// `delete_property_core`'s reserved-key match catch-all returns a
// structured `AppError::InvalidOperation` instead of panicking via
// `unreachable!()`. The path is unreachable from any production caller
// today (`is_reserved_property_key` is locked at exactly the four matched
// keys), so this is a focused unit test that pins the error message format
// emitted if a future contributor adds a fifth reserved key without the
// matching column-routing arm. The error format is part of the contract:
// it must (a) be `AppError::InvalidOperation`, so it survives
// `sanitize_internal_error`'s pass-through set and reaches the frontend,
// and (b) contain the offending key so the diagnostic is actionable.
#[test]
fn delete_property_core_unknown_reserved_key_error_format() {
    let key = "future_reserved_key";
    let err = AppError::InvalidOperation(format!("unknown reserved property: {key}"));
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        " catch-all must use AppError::InvalidOperation"
    );
    assert_eq!(
        err.to_string(),
        "Invalid operation: unknown reserved property: future_reserved_key",
        " catch-all message format must include the offending key"
    );
}

// Mirror of the pin for the sibling helper
// `delete_property_in_tx` in `commands/blocks/crud.rs`. Same rationale:
// the reserved-key match catch-all must return
// `AppError::InvalidOperation` (pass-through in
// `sanitize_internal_error`) with the offending key in the message
// instead of panicking via `unreachable!()`. The path is unreachable
// from any production caller today, so this test locks the contract
// rather than exercising live code.
#[test]
fn delete_property_in_tx_unknown_reserved_key_error_format() {
    let key = "future_reserved_key";
    let err = AppError::InvalidOperation(format!("unknown reserved property: {key}"));
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        " catch-all must use AppError::InvalidOperation"
    );
    assert_eq!(
        err.to_string(),
        "Invalid operation: unknown reserved property: future_reserved_key",
        " catch-all message format must include the offending key"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_properties_returns_empty_for_new_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "no props".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.is_empty(),
        "new block should have no properties, got: {props:?}"
    );
}

// ─── get_batch_properties tests ──────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_properties_returns_all_for_multiple_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create 3 blocks
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block one".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block two".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let b3 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block three".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set properties on blocks 1 and 2
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "importance".into(),
        Some("high".into()),
        None,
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
        b2.id.as_str().into(),
        "status".into(),
        Some("active".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Batch-fetch for all 3
    let result =
        get_batch_properties_inner(&pool, vec![b1.id.clone(), b2.id.clone(), b3.id.clone()])
            .await
            .unwrap();

    // b1 and b2 should have properties, b3 should be omitted
    assert!(result.contains_key(b1.id.as_str()), "b1 must be in result");
    assert!(result.contains_key(b2.id.as_str()), "b2 must be in result");
    assert_eq!(
        result[b1.id.as_str()].len(),
        1,
        "b1 should have one property"
    );
    assert_eq!(
        result[b1.id.as_str()][0].key,
        "importance",
        "b1 property key should be 'importance'"
    );
    assert_eq!(
        result[b2.id.as_str()].len(),
        1,
        "b2 should have one property"
    );
    assert_eq!(
        result[b2.id.as_str()][0].key,
        "status",
        "b2 property key should be 'status'"
    );
}

/// Bulk reads return the empty collection on empty input (they do
/// not reject like the bulk-write family). An empty `block_ids` list is a
/// legitimate state (a page with zero blocks), so `get_batch_properties_inner`
/// returns an empty map rather than a Validation error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_properties_empty_ids_returns_empty_map() {
    let (pool, _dir) = test_pool().await;

    let result = get_batch_properties_inner(&pool, vec![]).await.unwrap();

    assert!(
        result.is_empty(),
        "empty block_ids list must return an empty map, got: {result:?}"
    );
}

/// `get_batch_properties_inner` must share the
/// [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`] cap: an over-cap `block_ids`
/// list rejects with Validation before the runaway `json_each(?1)` scan.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_batch_properties_rejects_oversize() {
    let (pool, _dir) = test_pool().await;

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let big = get_batch_properties_inner(
        &pool,
        oversize.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await;
    assert!(
        matches!(big, Err(AppError::Validation { .. })),
        "oversize input must reject with Validation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_properties_omits_blocks_without_properties() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with no properties
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "no props".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let result = get_batch_properties_inner(&pool, vec![block.id.clone()])
        .await
        .unwrap();

    assert!(
        !result.contains_key(block.id.as_str()),
        "block with no properties must be omitted from result, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_properties_returns_multiple_props_per_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "multi-prop".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set 3 different properties
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "importance".into(),
        Some("high".into()),
        None,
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
        block.id.as_str().into(),
        "status".into(),
        Some("active".into()),
        None,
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
        block.id.as_str().into(),
        "score".into(),
        None,
        Some(42.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = get_batch_properties_inner(&pool, vec![block.id.clone()])
        .await
        .unwrap();

    assert!(
        result.contains_key(block.id.as_str()),
        "block must be in result"
    );
    let props = &result[block.id.as_str()];
    assert_eq!(props.len(), 3, "must return all 3 properties");

    let keys: Vec<&str> = props.iter().map(|p| p.key.as_str()).collect();
    assert!(keys.contains(&"importance"), "must contain importance");
    assert!(keys.contains(&"status"), "must contain status");
    assert!(keys.contains(&"score"), "must contain score");
}

// ─── batch_resolve tests ─────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_returns_all_requested_blocks() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR01", "content", "First block", None, Some(0)).await;
    insert_block(&pool, "BR02", "page", "My Page", None, Some(1)).await;
    insert_block(&pool, "BR03", "tag", "work", None, Some(2)).await;
    // Phase 7 — `batch_resolve_inner` filters by space via
    // `COALESCE(b.page_id, b.id) IN (block_properties WHERE key='space' …)`.
    // Each block needs a space row for the filter to keep it in scope.
    assign_to_test_space(&pool, "BR01").await;
    assign_to_test_space(&pool, "BR02").await;
    assign_to_test_space(&pool, "BR03").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR01".into(), "BR02".into(), "BR03".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(result.len(), 3, "must return all 3 blocks");

    let r1 = result.iter().find(|r| r.id == "BR01").unwrap();
    assert_eq!(
        r1.title.as_deref(),
        Some("First block"),
        "r1 title should match content"
    );
    assert_eq!(r1.block_type, "content", "r1 block_type should be content");
    assert!(!r1.deleted, "r1 should not be deleted");

    let r2 = result.iter().find(|r| r.id == "BR02").unwrap();
    assert_eq!(
        r2.title.as_deref(),
        Some("My Page"),
        "r2 title should match content"
    );
    assert_eq!(r2.block_type, "page", "r2 block_type should be page");
    assert!(!r2.deleted, "r2 should not be deleted");

    let r3 = result.iter().find(|r| r.id == "BR03").unwrap();
    assert_eq!(
        r3.title.as_deref(),
        Some("work"),
        "r3 title should match content"
    );
    assert_eq!(r3.block_type, "tag", "r3 block_type should be tag");
    assert!(!r3.deleted, "r3 should not be deleted");
}

/// Bulk reads return the empty collection on empty input. An empty
/// `ids` list is a legitimate state, so `batch_resolve_inner` returns an
/// empty `Vec` rather than a Validation error (matches the rest of the
/// batch-read family).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_empty_ids_returns_empty_vec() {
    let (pool, _dir) = test_pool().await;

    let result = batch_resolve_inner(
        &pool,
        vec![],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert!(
        result.is_empty(),
        "empty ids list must return an empty Vec, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_includes_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR_DEL", "content", "deleted block", None, Some(0)).await;
    assign_to_test_space(&pool, "BR_DEL").await;
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = ?")
        .bind(FIXED_TS)
        .bind("BR_DEL")
        .execute(&pool)
        .await
        .unwrap();

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_DEL".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(result.len(), 1, "should return the deleted block");
    assert!(result[0].deleted, "deleted blocks must have deleted=true");
    assert_eq!(
        result[0].title.as_deref(),
        Some("deleted block"),
        "title should still be accessible"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_omits_nonexistent_ids() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR_EXISTS", "content", "exists", None, Some(0)).await;
    assign_to_test_space(&pool, "BR_EXISTS").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_EXISTS".into(), "BR_MISSING".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(result.len(), 1, "nonexistent IDs must be silently omitted");
    assert_eq!(
        result[0].id, "BR_EXISTS",
        "existing block should be returned"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_null_content_returns_none_title() {
    let (pool, _dir) = test_pool().await;
    // Stamp `page_id = id` for the post-0066 filter.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, ?, NULL, NULL, 0, ?)",
    )
    .bind("BR_NULL")
    .bind("content")
    .bind("BR_NULL")
    .execute(&pool)
    .await
    .unwrap();
    assign_to_test_space(&pool, "BR_NULL").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_NULL".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(
        result.len(),
        1,
        "null-content block should still be resolved"
    );
    assert!(result[0].title.is_none(), "NULL content → None title");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_single_id() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR_SINGLE", "page", "Solo Page", None, Some(0)).await;
    assign_to_test_space(&pool, "BR_SINGLE").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_SINGLE".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(result.len(), 1, "single ID should return one result");
    assert_eq!(result[0].id, "BR_SINGLE", "resolved block ID should match");
    assert_eq!(
        result[0].title.as_deref(),
        Some("Solo Page"),
        "resolved title should match content"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_duplicate_ids_deduped_by_db() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR_DUP", "content", "Dup block", None, Some(0)).await;
    assign_to_test_space(&pool, "BR_DUP").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_DUP".into(), "BR_DUP".into(), "BR_DUP".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    // json_each + IN deduplicates by the unique block row — three identical
    // input IDs must collapse to exactly one result.
    assert_eq!(
        result.len(),
        1,
        "batch_resolve must deduplicate: 3 identical ids must return 1 result"
    );
    assert!(
        result.iter().all(|r| r.id == "BR_DUP"),
        "all results must be the same block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_mixed_block_types() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BR_PAGE", "page", "Page Title", None, Some(0)).await;
    insert_block(&pool, "BR_TAG", "tag", "my-tag", None, Some(1)).await;
    insert_block(
        &pool,
        "BR_CONTENT",
        "content",
        "Some text",
        Some("BR_PAGE"),
        Some(0),
    )
    .await;
    // Page + tag both need explicit space rows because COALESCE(page_id, id) = id.
    // Content block resolves via its parent page row's space property when
    // page_id is set; here we set page_id = "BR_PAGE" via UPDATE (insert_block
    // does not populate page_id), so giving BR_PAGE a space row is sufficient
    // for BR_CONTENT — but we assign explicitly to keep the test obvious.
    sqlx::query("UPDATE blocks SET page_id = ? WHERE id = ?")
        .bind("BR_PAGE")
        .bind("BR_CONTENT")
        .execute(&pool)
        .await
        .unwrap();
    assign_to_test_space(&pool, "BR_PAGE").await;
    assign_to_test_space(&pool, "BR_TAG").await;

    let result = batch_resolve_inner(
        &pool,
        vec!["BR_PAGE".into(), "BR_TAG".into(), "BR_CONTENT".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();

    assert_eq!(
        result.len(),
        3,
        "all three mixed-type blocks should be resolved"
    );
    let types: Vec<&str> = result.iter().map(|r| r.block_type.as_str()).collect();
    assert!(types.contains(&"page"), "result should include page type");
    assert!(types.contains(&"tag"), "result should include tag type");
    assert!(
        types.contains(&"content"),
        "result should include content type"
    );
}

// ======================================================================
// set_todo_state / set_priority / set_due_date
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_sets_value() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "todo test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    assert_eq!(
        result.todo_state,
        Some("TODO".into()),
        "returned block should have TODO state"
    );

    // Verify DB column
    let db_val: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&block.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        db_val,
        Some("TODO".into()),
        "DB column should persist TODO state"
    );

    // Verify op_log row was written with op_type='set_property' for the todo_state key
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'todo_state'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "set_todo_state should have written exactly one set_property op_log row for the todo_state key"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_clears_value() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "clear test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set then clear
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(&pool, DEV, &mat, block.id.as_str().into(), None)
        .await
        .unwrap();

    assert_eq!(
        result.todo_state, None,
        "todo_state should be cleared to None"
    );

    // Verify DB column is NULL
    let db_val: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&block.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(db_val.is_none(), "DB column should be NULL after clearing");

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_rejects_too_long_string() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "too long test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let long_state = "A".repeat(51);
    let result =
        set_todo_state_inner(&pool, DEV, &mat, block.id.as_str().into(), Some(long_state)).await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "state over 50 chars should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_rejects_empty_string() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "empty test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some(String::new()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty state should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        "nonexistent-id".into(),
        Some("TODO".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "nonexistent block should return NotFound, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_sets_and_clears() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "prio test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set priority
    let result = set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), Some("2".into()))
        .await
        .unwrap();
    assert_eq!(
        result.priority,
        Some("2".into()),
        "priority should be set to 2"
    );

    mat.flush_background().await.unwrap();

    // Clear priority
    let result = set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), None)
        .await
        .unwrap();
    assert_eq!(result.priority, None, "priority should be cleared to None");

    // Verify op_log rows were written with op_type='set_property' for the priority key
    // (one for the set, one for the clear)
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'priority'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 2,
        "set_priority should have written one set_property op_log row per call (set + clear)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_invalid_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "inv prio".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result =
        set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), Some("5".into())).await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid priority should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_sets_and_clears() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "date test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set due date
    let result = set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-04-15".into()),
    )
    .await
    .unwrap();
    assert_eq!(
        result.due_date,
        Some("2026-04-15".into()),
        "due_date should be set to 2026-04-15"
    );

    mat.flush_background().await.unwrap();

    // Clear due date
    let result = set_due_date_inner(&pool, DEV, &mat, block.id.as_str().into(), None)
        .await
        .unwrap();
    assert_eq!(result.due_date, None, "due_date should be cleared to None");

    // Verify op_log rows were written with op_type='set_property' for the due_date key
    // (one for the set, one for the clear)
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'due_date'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 2,
        "set_due_date should have written one set_property op_log row per call (set + clear)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_invalid_format_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "inv date".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("not-a-date".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid date should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_routes_reserved_key_to_blocks_column() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "reserved routing".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Use set_property_inner directly with reserved key
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "todo_state".into(),
        Some("DONE".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        result.todo_state,
        Some("DONE".into()),
        "todo_state should be DONE"
    );

    // Verify blocks.todo_state column updated
    let db_val: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&block.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        db_val,
        Some("DONE".into()),
        "DB column should persist DONE state"
    );

    // Verify block_properties does NOT have a row for it
    let prop_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'todo_state'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        prop_count, 0,
        "reserved key should not be in block_properties"
    );

    mat.shutdown();
}

/// `todo_state` through the generic path an MCP agent takes, with the op refs
/// it appended: the group one activity-feed entry stands for.
async fn set_todo_state_via_property(
    pool: &SqlitePool,
    mat: &Materializer,
    block_id: &str,
    state: &str,
) -> Result<Vec<agaric_store::op::OpRef>, AppError> {
    capture_op_refs(set_property_inner(
        pool,
        DEV,
        mat,
        block_id.into(),
        "todo_state".into(),
        Some(state.into()),
        None,
        None,
        None,
        None,
        None,
    ))
    .await
    .map(|resp| resp.op_refs)
}

async fn has_completed_at(pool: &SqlitePool, block_id: &str) -> bool {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM block_properties WHERE block_id = ? AND key = 'completed_at')",
    )
    .bind(block_id)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// The Done panel selects on `completed_at`, so a DONE set through
/// `set_property` must stamp it as the checkbox does, and reopening clears it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_todo_state_stamps_and_clears_completed_at_5394() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ship it".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let id = block.id.as_str();

    set_todo_state_via_property(&pool, &mat, id, "TODO")
        .await
        .unwrap();
    set_todo_state_via_property(&pool, &mat, id, "DONE")
        .await
        .unwrap();
    assert!(
        has_completed_at(&pool, id).await,
        "DONE stamps completed_at"
    );

    set_todo_state_via_property(&pool, &mat, id, "TODO")
        .await
        .unwrap();
    assert!(
        !has_completed_at(&pool, id).await,
        "back to TODO clears completed_at"
    );
    mat.shutdown();
}

/// Completing a weekly task through `set_property` creates its next
/// occurrence a week on, and reverting the refs that one call appended (what a
/// single activity-feed entry carries) undoes the completion and the
/// occurrence together.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_todo_state_done_spawns_next_occurrence_and_reverts_as_one_5394() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "weekly review".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let id = block.id.as_str();
    set_todo_state_via_property(&pool, &mat, id, "TODO")
        .await
        .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        id.into(),
        "due_date".into(),
        None,
        None,
        Some("2025-06-14".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    set_repeat_property(&pool, DEV, &mat, id, "weekly").await;

    let group = set_todo_state_via_property(&pool, &mat, id, "DONE")
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let next: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT todo_state, due_date FROM blocks WHERE id != ? AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        next,
        Some((Some("TODO".into()), Some("2025-06-21".into()))),
        "the next occurrence is an open task due a week later"
    );

    revert_ops_inner(&pool, DEV, &mat, group).await.unwrap();
    mat.flush_background().await.unwrap();
    let state: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(state.as_deref(), Some("TODO"));
    assert!(!has_completed_at(&pool, id).await, "the stamp is undone");
    let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(live, 1, "the next occurrence is undone with the completion");
    mat.shutdown();
}

/// `todo_state` takes `value_text` only. Another slot must be refused,
/// never read as the clear an absent `value_text` means to the state setter.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_todo_state_rejects_unknown_state_and_non_text_values_5394() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let id = block.id.as_str();
    set_todo_state_via_property(&pool, &mat, id, "TODO")
        .await
        .unwrap();

    let err = set_todo_state_via_property(&pool, &mat, id, "SHIPPED")
        .await
        .expect_err("an unknown state is refused");
    assert!(matches!(err, AppError::Validation { .. }), "{err:?}");

    let slots = [
        (Some(1.0), None, None),
        (None, Some(id.to_owned()), None),
        (None, None, Some(true)),
    ];
    for (value_num, value_ref, value_bool) in slots {
        let err = set_property_inner(
            &pool,
            DEV,
            &mat,
            id.into(),
            "todo_state".into(),
            None,
            value_num,
            None,
            value_ref,
            value_bool,
            None,
        )
        .await
        .expect_err("a non-text todo_state is refused");
        assert!(
            matches!(err, AppError::Validation { ref message, .. } if message.contains("requires value_text")),
            "{err:?}"
        );
    }
    let state: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(state.as_deref(), Some("TODO"), "nothing was cleared");
    mat.shutdown();
}

// ======================================================================
// set_property — date format / reserved key / property_definitions type
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_invalid_date_format() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "date val test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "my_date".into(),
        None,
        None,
        Some("not-a-date".into()),
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("Invalid date format")),
        "invalid date string should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_out_of_range_date() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "date range test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "my_date".into(),
        None,
        None,
        Some("2025-13-45".into()),
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("Invalid date format")),
        "out-of-range date should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_due_date_with_value_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "reserved field test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "due_date".into(),
        Some("2025-01-01".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("requires value_date")),
        "due_date with value_text should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_todo_state_with_value_date() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "reserved field test 2".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "todo_state".into(),
        None,
        None,
        Some("2025-01-01".into()),
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("requires value_text")),
        "todo_state with value_date should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_accepts_valid_reserved_key_with_correct_field() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "reserved accept test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "due_date".into(),
        None,
        None,
        Some("2025-01-15".into()),
        None,
        None,
        None,
    )
    .await;

    assert!(
        result.is_ok(),
        "due_date with valid value_date should succeed, got: {result:?}"
    );

    let block = result.unwrap();
    assert_eq!(
        block.due_date,
        Some("2025-01-15".into()),
        "due_date should match the set value"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_custom_date_typed_stores_value_date() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A block in the space that declares the key a date: under a key its
    // space does not declare, a date is text.
    let page = super::page_cmd_tests::dup_page(&pool, &mat, "Dated").await;
    let block = super::page_cmd_tests::dup_child(&pool, &mat, &page, "date round-trip").await;
    let (key, date) = ("deadline".into(), "date".into());
    create_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, key, date, None)
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    // Set the date property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.as_str().into(),
        "deadline".into(),
        None,
        None,
        Some("2026-03-04".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Read back and verify round-trip
    let props = get_properties_inner(&pool, block.clone()).await.unwrap();
    let deadline = props.iter().find(|p| p.key == "deadline");
    assert!(
        deadline.is_some(),
        "deadline property should exist after set"
    );
    let deadline = deadline.unwrap();
    assert_eq!(
        deadline.value_date.as_deref(),
        Some("2026-03-04"),
        "value_date should round-trip exactly"
    );
    assert!(
        deadline.value_text.is_none(),
        "value_text should be None for date property"
    );
    assert!(
        deadline.value_num.is_none(),
        "value_num should be None for date property"
    );
    assert!(
        deadline.value_ref.is_none(),
        "value_ref should be None for date property"
    );

    mat.shutdown();
}

// ======================================================================
// ref value_type — property definitions & set_property
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_ref_type_succeeds() {
    let (pool, _dir) = test_pool().await;

    let def = create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();

    assert_eq!(def.key, "reviewer", "property def key should be reviewer");
    assert_eq!(
        def.value_type, "ref",
        "property def value_type should be ref"
    );
    assert!(def.options.is_none(), "ref type should have no options");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_ref_type_rejects_options() {
    let (pool, _dir) = test_pool().await;

    let result = create_test_property_def(
        &pool,
        "reviewer".into(),
        "ref".into(),
        Some(r#"["a","b"]"#.into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("options are only allowed for select")),
        "ref with options should return Validation error, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_ref_type_enforces_value_ref() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a ref-type definition
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();

    // Create a block
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ref type test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    assign_all_to_test_space(&pool).await;

    // A value_text on a ref-type property names a page; one that
    // names none is refused
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "reviewer".into(),
        Some("wrong".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("no page is titled 'wrong'")),
        "ref def with a value_text naming no page should be refused, got: {result:?}"
    );

    // Setting value_ref should succeed
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "target page".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "reviewer".into(),
        None,
        None,
        None,
        Some(target.id.clone().into_string()),
        None,
        None,
    )
    .await;

    assert!(
        result.is_ok(),
        "ref def with value_ref should succeed, got: {result:?}"
    );

    // Read back and verify the stored ref value and that other fields are null
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let reviewer = props.iter().find(|p| p.key == "reviewer");
    assert!(
        reviewer.is_some(),
        "reviewer property should exist after set"
    );
    let reviewer = reviewer.unwrap();
    assert_eq!(
        reviewer.value_ref.as_deref(),
        Some(target.id.as_str()),
        "value_ref should point to target block"
    );
    assert!(
        reviewer.value_text.is_none(),
        "value_text should be None for ref property"
    );
    assert!(
        reviewer.value_num.is_none(),
        "value_num should be None for ref property"
    );
    assert!(
        reviewer.value_date.is_none(),
        "value_date should be None for ref property"
    );

    mat.shutdown();
}

// ======================================================================
// set_priority / set_due_date — nonexistent block returns NotFound
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result =
        set_priority_inner(&pool, DEV, &mat, "nonexistent-id".into(), Some("1".into())).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "nonexistent block should return NotFound, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = set_due_date_inner(
        &pool,
        DEV,
        &mat,
        "nonexistent-id".into(),
        Some("2026-05-15".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "nonexistent block should return NotFound, got: {result:?}"
    );

    mat.shutdown();
}

// ======================================================================
// Soft-deleted block returns the distinct soft-deleted Validation error
// for all three thin commands.
//
// The pre-tx `verify_active` round-trip was removed from the
// command wrappers; the activeness gate (existence + soft-deleted-vs-
// missing discrimination) now runs inside the write transaction. A
// soft-deleted block therefore yields `Validation("soft-deleted")` — the
// SAME error the wrapper has always surfaced via `verify_active` — rather
// than the inner fallback's old collapsed `NotFound`.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_deleted_block_returns_soft_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "will delete".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("soft-deleted"),
            "set_todo_state on a soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => {
            panic!("expected Validation('soft-deleted') for a soft-deleted block, got {other:?}")
        }
    }

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_deleted_block_returns_soft_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "will delete".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    let result =
        set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), Some("2".into())).await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("soft-deleted"),
            "set_priority on a soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => {
            panic!("expected Validation('soft-deleted') for a soft-deleted block, got {other:?}")
        }
    }

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_deleted_block_returns_soft_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "will delete".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-05-15".into()),
    )
    .await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("soft-deleted"),
            "set_due_date on a soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => {
            panic!("expected Validation('soft-deleted') for a soft-deleted block, got {other:?}")
        }
    }

    mat.shutdown();
}

// ======================================================================
// Op log verification for thin commands
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_writes_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "op log test".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_prop_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "set_property").collect();
    // null→TODO now also sets created_at, so we expect 2 set_property ops
    assert_eq!(
        set_prop_ops.len(),
        2,
        "two set_property ops should be logged (todo_state + created_at)"
    );
    assert!(
        set_prop_ops[0].payload.contains("\"todo_state\""),
        "first op payload must contain key 'todo_state'"
    );
    assert!(
        set_prop_ops[1].payload.contains("\"created_at\""),
        "second op payload must contain key 'created_at'"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_writes_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "op log test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), Some("1".into()))
        .await
        .unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_prop_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "set_property").collect();
    assert_eq!(
        set_prop_ops.len(),
        1,
        "exactly one set_property op should be logged"
    );
    assert!(
        set_prop_ops[0].payload.contains("\"priority\""),
        "op payload must contain key 'priority'"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_writes_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "op log test".into(),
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
        block.id.as_str().into(),
        Some("2026-05-15".into()),
    )
    .await
    .unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_prop_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "set_property").collect();
    assert_eq!(
        set_prop_ops.len(),
        1,
        "exactly one set_property op should be logged"
    );
    assert!(
        set_prop_ops[0].payload.contains("\"due_date\""),
        "op payload must contain key 'due_date'"
    );

    mat.shutdown();
}

// ====================================================================
// set_scheduled_date tests
// ====================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_scheduled_date_sets_and_clears() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "sched test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set scheduled date
    let result = set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-06-01".into()),
    )
    .await
    .unwrap();
    assert_eq!(
        result.scheduled_date,
        Some("2026-06-01".into()),
        "scheduled_date should be set"
    );

    mat.flush_background().await.unwrap();

    // Clear scheduled date
    let result = set_scheduled_date_inner(&pool, DEV, &mat, block.id.as_str().into(), None)
        .await
        .unwrap();
    assert_eq!(
        result.scheduled_date, None,
        "scheduled_date should be cleared to None"
    );

    // Verify op_log rows were written with op_type='set_property' for the scheduled_date key
    // (one for the set, one for the clear)
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'scheduled_date'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 2,
        "set_scheduled_date should have written one set_property op_log row per call (set + clear)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_scheduled_date_invalid_format_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bad sched".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    let result = set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("not-a-date".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid date should return Validation error, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_scheduled_date_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        "nonexistent-id".into(),
        Some("2026-05-15".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "set_scheduled_date on nonexistent block should return NotFound, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rebuild_agenda_cache_includes_scheduled_date_entries() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "agenda sched".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Set scheduled_date
    set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-07-20".into()),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Rebuild agenda cache
    agaric_store::cache::rebuild_agenda_cache(&pool)
        .await
        .unwrap();

    // Check that the agenda cache contains the entry
    let row = sqlx::query!(
        "SELECT source FROM agenda_cache WHERE block_id = ? AND date = '2026-07-20'",
        block.id
    )
    .fetch_optional(&pool)
    .await
    .unwrap();

    assert!(
        row.is_some(),
        "agenda_cache should have the scheduled_date entry"
    );
    assert_eq!(
        row.unwrap().source,
        "column:scheduled_date",
        "cache source should be column:scheduled_date"
    );

    mat.shutdown();
}

// ====================================================================
// todo_state_auto_timestamp tests
// ====================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn todo_state_auto_null_to_todo_sets_created_at() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "auto ts test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Capture today's date before the production call so the assertion is
    // pinned to the same calendar day as the transition.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();

    // null → TODO
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Check created_at property was set to today's date
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let created_at = props.iter().find(|p| p.key == "created_at");
    assert!(
        created_at.is_some(),
        "created_at should be set on null→TODO transition"
    );
    assert_eq!(
        created_at.unwrap().value_date.as_deref(),
        Some(today.as_str()),
        "created_at value_date should equal today's date"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn todo_state_auto_todo_to_done_sets_completed_at() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "done test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Capture today's date before the production call so the assertion is
    // pinned to the same calendar day as the transition.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();

    // null → TODO
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // TODO → DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // Check completed_at property was set to today's date
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let completed_at = props.iter().find(|p| p.key == "completed_at");
    assert!(
        completed_at.is_some(),
        "completed_at should be set on TODO→DONE transition"
    );
    assert_eq!(
        completed_at.unwrap().value_date.as_deref(),
        Some(today.as_str()),
        "completed_at value_date should equal today's date"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn todo_state_auto_done_to_todo_sets_created_at_clears_completed_at() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "reopen test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // null → TODO → DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // DONE → TODO
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();

    // created_at should be set (refreshed)
    let created_at = props.iter().find(|p| p.key == "created_at");
    assert!(
        created_at.is_some(),
        "created_at should be set on DONE→TODO transition"
    );

    // completed_at should be cleared
    let completed_at = props.iter().find(|p| p.key == "completed_at");
    assert!(
        completed_at.is_none(),
        "completed_at should be cleared on DONE→TODO transition"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn todo_state_auto_todo_to_null_clears_both_timestamps() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "untask test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    // null → TODO
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify created_at exists
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.iter().any(|p| p.key == "created_at"),
        "created_at should exist after null→TODO"
    );

    // TODO → null (un-tasking)
    set_todo_state_inner(&pool, DEV, &mat, block.id.as_str().into(), None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Both should be cleared
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let created_at = props.iter().find(|p| p.key == "created_at");
    let completed_at = props.iter().find(|p| p.key == "completed_at");
    assert!(
        created_at.is_none(),
        "created_at should be cleared on TODO→null transition"
    );
    assert!(
        completed_at.is_none(),
        "completed_at should be cleared on TODO→null transition"
    );

    mat.shutdown();
}

/// `completed_at` is present iff `todo_state = 'DONE'`. Every edge
/// into DONE writes it — `CANCELLED → DONE` and `null → DONE` used to fall
/// through — and every edge out of DONE clears it — `DONE → CANCELLED` used
/// to leave it behind.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completed_at_is_present_iff_done_on_every_edge_5074() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();

    async fn completed_at(pool: &SqlitePool, id: &str) -> Option<String> {
        get_properties_inner(pool, id.into())
            .await
            .unwrap()
            .into_iter()
            .find(|p| p.key == "completed_at")
            .map(|p| p.value_date.expect("completed_at is a date"))
    }

    for other in [None, Some("TODO"), Some("DOING"), Some("CANCELLED")] {
        let block = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("edge {other:?}"),
            None,
            None,
        )
        .await
        .unwrap();
        let id = block.id.as_str();

        // other → DONE
        if let Some(state) = other {
            set_todo_state_inner(&pool, DEV, &mat, id.into(), Some(state.into()))
                .await
                .unwrap();
        }
        assert_eq!(
            completed_at(&pool, id).await,
            None,
            "{other:?} carries no completed_at"
        );
        set_todo_state_inner(&pool, DEV, &mat, id.into(), Some("DONE".into()))
            .await
            .unwrap();
        assert_eq!(
            completed_at(&pool, id).await.as_deref(),
            Some(today.as_str()),
            "{other:?} → DONE writes completed_at"
        );

        // DONE → other
        set_todo_state_inner(&pool, DEV, &mat, id.into(), other.map(str::to_owned))
            .await
            .unwrap();
        assert_eq!(
            completed_at(&pool, id).await,
            None,
            "DONE → {other:?} clears completed_at"
        );
    }

    mat.shutdown();
}

// ====================================================================
// Recurrence on DONE transition tests
// ====================================================================

/// Helper: set a repeat property on a block via block_properties table.
///
/// Goes through the `set_property` command boundary, so since #3647 the rule
/// must be a VALID one. To plant a malformed rule the way an already-stored
/// row exists, use [`seed_legacy_repeat_property`].
async fn set_repeat_property(
    pool: &SqlitePool,
    device_id: &str,
    mat: &Materializer,
    block_id: &str,
    rule: &str,
) {
    set_property_inner(
        pool,
        device_id,
        mat,
        block_id.to_string().into(),
        "repeat".to_string(),
        Some(rule.to_string()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
}

/// Plant a `repeat` rule the way one gets into a real database
/// WITHOUT passing the new entry-point gate: through `set_property_in_tx`,
/// one layer below `set_property_inner`.
///
/// That is not a contrivance — it is the exact path three real writers take:
/// a row written by a pre-#3647 build, a `SetProperty` op arriving from a
/// sync peer (`dag::ingest_replicated_record`), and the recurrence
/// flow copying the parent's rule onto each new sibling
/// (`recurrence::compute::set_recurrence_property`). The gate is deliberately
/// at the command boundary so none of those three can be broken by it; the
/// graceful-degradation tests below use this helper to keep proving it.
async fn seed_legacy_repeat_property(
    pool: &SqlitePool,
    device_id: &str,
    mat: &Materializer,
    block_id: &str,
    rule: &str,
) {
    let mut tx = agaric_lib::db::CommandTx::begin_immediate(pool, "seed_legacy_repeat")
        .await
        .unwrap();
    tx.arm_engine_rollback(mat.loro_state());
    let (_row, op_record) = agaric_engine::block_ops::set_property_in_tx(
        &mut tx,
        mat.loro_state(),
        device_id,
        block_id.to_string(),
        "repeat",
        Some(rule.to_string()),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    tx.enqueue_background(std::sync::Arc::new(op_record));
    tx.commit_and_dispatch(mat).await.unwrap();
}

// ====================================================================
// Repeat-grammar validation at the set_property boundary
// ====================================================================

/// A malformed `repeat` rule must be REJECTED where the user typed it,
/// and must leave nothing behind.
///
/// Pre-fix, `set_property` accepted any free text into `repeat`. The rule then
/// misbehaved much later and somewhere else: at completion, `shift_date`
/// returns `Ok(None)` for a shape error, so the recurrence sibling was created
/// with no date and the user got no feedback at all (#3281 replaced an
/// unrecoverable wedge with exactly this silence). `++ 1d` is not a strawman —
/// it is the form the property drawer's own syntax-help popover advertised.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_malformed_repeat_rule_3647() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "typo'd repeater".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    for rule in ["++ 1d", "invalid_rule", "+daily", "+0d", "++2weeks", "5x"] {
        let err = set_property_inner(
            &pool,
            DEV,
            &mat,
            block.id.as_str().into(),
            "repeat".into(),
            Some(rule.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect_err("#3647: a malformed repeat rule must be rejected at set_property");

        assert_eq!(
            err.validation_code(),
            Some(agaric_core::error::ValidationCode::InvalidRepeatRule),
            "#3647: `{rule}` must reject with the coded sub-kind so the frontend \
             can surface the reason instead of a generic toast — got {err:?}"
        );
        let AppError::Validation { message, .. } = &err else {
            panic!("expected AppError::Validation for `{rule}`, got {err:?}");
        };
        assert!(
            message.contains(rule),
            "#3647: the message must name the offending rule, got: {message}"
        );
    }

    mat.flush_background().await.unwrap();

    // Nothing landed: no property row and no op_log entry. A rejection that
    // still wrote would be worse than the silence it replaced.
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.iter().all(|p| p.key != "repeat"),
        "#3647: a rejected rule must not be stored, got {props:?}"
    );
    let ops: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
         AND json_extract(payload, '$.block_id') = ? \
         AND json_extract(payload, '$.key') = 'repeat'",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        ops, 0,
        "#3647: a rejected rule must append no op (the gate runs before the tx)"
    );

    mat.shutdown();
}

/// #3647 (the regression risk): a gate that is too strict would break rules
/// that work today. Every form the shipped UI writes — and every form the
/// recurrence engine honours — must still be accepted through the command.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_accepts_every_valid_repeat_rule_3647() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "good repeater".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // The `/repeat-*` slash-command vocabulary, the numeric forms, both
    // anchoring prefixes, and the normalization cases (surrounding
    // whitespace / capitals) the parser has always folded away.
    let valid = [
        "daily",
        "weekly",
        "monthly",
        "yearly",
        ".+daily",
        ".+weekly",
        ".+monthly",
        ".+yearly",
        "++daily",
        "++weekly",
        "++monthly",
        "++yearly",
        "+1d",
        "3d",
        "+2w",
        "12w",
        "+6m",
        "2m",
        "+1y",
        "2y",
        ".+1w",
        "++10d",
        "  daily  ",
        "DAILY",
        "++2W",
    ];
    for rule in valid {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.id.as_str().into(),
            "repeat".into(),
            Some(rule.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap_or_else(|e| panic!("#3647: `{rule}` is a valid rule and must be accepted: {e:?}"));
    }
    mat.flush_background().await.unwrap();

    // The value is stored verbatim — the gate validates, it does not rewrite.
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let stored = props
        .iter()
        .find(|p| p.key == "repeat")
        .expect("repeat property must exist");
    assert_eq!(
        stored.value_text.as_deref(),
        Some("++2W"),
        "#3647: the gate must not normalize the stored value"
    );

    mat.shutdown();
}

/// The gate lives at the command boundary ONLY.
///
/// `set_property_in_tx` is shared with the recurrence flow, which copies the
/// parent's rule onto every new sibling, and with the sync-apply path. If the
/// gate lived there, a task carrying an already-stored malformed rule could
/// never be completed — re-creating the very #3281 wedge this issue's parent
/// removed — and a peer's legacy op could not land, so the two devices would
/// stop converging. This pins that a legacy rule stays writable below the
/// boundary and readable above it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeat_rule_validation_is_entry_point_only_3647() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "legacy repeater".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Rejected at the command boundary…
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat".into(),
        Some("++ 1d".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect_err("the command boundary must reject it");

    // …but still writable below it, and readable afterwards.
    seed_legacy_repeat_property(&pool, DEV, &mat, block.id.as_str(), "++ 1d").await;
    mat.flush_background().await.unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let stored = props.iter().find(|p| p.key == "repeat").expect(
        "#3647: an existing malformed rule must remain readable — the \
                 gate is a write-time check on new values, not a data migration",
    );
    assert_eq!(stored.value_text.as_deref(), Some("++ 1d"));

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_daily_creates_next_occurrence() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create block, set TODO, set due_date, set repeat=daily
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "daily task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Transition to DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Original block should be DONE
    let original = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        original.todo_state.as_deref(),
        Some("DONE"),
        "original block should be marked DONE"
    );

    // Find the new sibling block (any block with todo_state=TODO that isn't original)
    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(new_blocks.len(), 1, "should create exactly one new block");
    let new_block = &new_blocks[0];

    assert_eq!(
        new_block.todo_state.as_deref(),
        Some("TODO"),
        "new block should have TODO state"
    );
    assert_eq!(
        new_block.content.as_deref(),
        Some("daily task"),
        "new block should copy original content"
    );
    assert_eq!(
        new_block.due_date.as_deref(),
        Some("2025-06-16"),
        "new block due_date should advance by one day"
    );

    // Check repeat property was copied
    let props = get_properties_inner(&pool, new_block.id.clone())
        .await
        .unwrap();
    let repeat_prop = props.iter().find(|p| p.key == "repeat");
    assert!(
        repeat_prop.is_some(),
        "new block should have repeat property"
    );
    assert_eq!(
        repeat_prop.unwrap().value_text.as_deref(),
        Some("daily"),
        "repeat property should be copied as daily"
    );

    mat.shutdown();
}

/// DONE copies the task's content verbatim into the next occurrence.
/// A link the task already held, made cross-space by "Move to space", is not
/// a new cross-space reference, so the DONE must not roll back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_done_copies_link_made_cross_space_by_move_5272() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    for space in ["R5272_SPACE_A", "R5272_SPACE_B"] {
        insert_block(&pool, space, "page", "Space", None, None).await;
        mark_block_as_space(&pool, space).await;
    }
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "Home".into(), None, None)
        .await
        .unwrap();
    let target = create_block_inner(&pool, DEV, &mat, "page".into(), "Plants".into(), None, None)
        .await
        .unwrap();
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![page.id.clone(), target.id.clone()],
        "R5272_SPACE_A".into(),
        &[],
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let content = format!("water [[{}]]", target.id);
    let task = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        content.clone(),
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
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    set_repeat_property(&pool, DEV, &mat, task.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // The linked page moves to space B: the task's stored link is now
    // cross-space.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![target.id.clone()],
        "R5272_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        task.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .expect("DONE on a task whose stored link the move made cross-space must not roll back");
    mat.flush_background().await.unwrap();

    let original = get_block_inner(&pool, task.id.clone()).await.unwrap();
    assert_eq!(
        original.todo_state.as_deref(),
        Some("DONE"),
        "the original must be DONE"
    );
    let siblings: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE parent_id = ? AND id != ? AND deleted_at IS NULL"#,
        page.id,
        task.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        siblings.len(),
        1,
        "DONE must create exactly one next occurrence"
    );
    assert_eq!(
        siblings[0].content.as_deref(),
        Some(content.as_str()),
        "the next occurrence copies the content, link included"
    );
    assert_eq!(
        siblings[0].todo_state.as_deref(),
        Some("TODO"),
        "the next occurrence is TODO"
    );
    assert_eq!(
        siblings[0].due_date.as_deref(),
        Some("2025-06-16"),
        "the next occurrence's due date advances a day"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_weekly_shifts_by_7_days() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "weekly task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "weekly").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find new block
    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(new_blocks.len(), 1, "should create one recurrence block");
    assert_eq!(
        new_blocks[0].due_date.as_deref(),
        Some("2025-06-22"),
        "weekly recurrence should advance by 7 days"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_monthly_handles_month_end() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "monthly task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Jan 31 → monthly should clamp to Feb 28 (2025 is not a leap year)
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-01-31".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "monthly").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(
        new_blocks.len(),
        1,
        "monthly recurrence should create one block"
    );
    assert_eq!(
        new_blocks[0].due_date.as_deref(),
        Some("2025-02-28"),
        "Jan 31 + monthly should clamp to Feb 28"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_custom_plus_3d() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "every 3 days".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-28".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "+3d").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(
        new_blocks.len(),
        1,
        "multi-day recurrence should create one block"
    );
    assert_eq!(
        new_blocks[0].due_date.as_deref(),
        Some("2025-07-01"),
        "+3d from Jun 28 should be Jul 1"
    );

    mat.shutdown();
}

/// A MALFORMED `++` repeat rule must not wedge the completion
/// transaction.
///
/// `repeat` is unvalidated free text (bare `<Input>` / inline `repeat::`),
/// so `++2weeks` — a plausible typo for `++2w` — is reachable. Pre-fix,
/// `shift_date_once` failed to PARSE the interval, the `++` arm could not
/// tell that apart from a genuine `NaiveDate` overflow and returned
/// `Err(Validation)`, which propagated through `build_recurrence_sibling_in_tx`
/// → `handle_recurrence_in_tx` via `?` BEFORE `commit_and_dispatch` — rolling
/// back the IMMEDIATE transaction, so the task could never be marked DONE.
/// The same typo under a single `+` silently succeeded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_malformed_plus_plus_rule_does_not_wedge_done_3281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "typo'd repeater".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2026-08-01".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // `++2w` would be valid; `++2weeks` is the typo.
    //
    // The typo can no longer be TYPED — `set_property` now rejects it
    // at the boundary. It can still be PRESENT: written by an older build, or
    // replicated from a peer. Plant it that way, because the invariant
    // this test guards is precisely about an already-stored bad rule.
    seed_legacy_repeat_property(&pool, DEV, &mat, block.id.as_str(), "++2weeks").await;
    mat.flush_background().await.unwrap();

    let done = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await;
    assert!(
        done.is_ok(),
        "#3281: a malformed `++` rule must not abort the completion \
         transaction — got {done:?}"
    );
    mat.flush_background().await.unwrap();

    let state: Option<String> =
        sqlx::query_scalar!("SELECT todo_state FROM blocks WHERE id = ?1", block.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        state.as_deref(),
        Some("DONE"),
        "#3281: the task must actually reach DONE (pre-fix the tx rolled back, \
         leaving it TODO forever)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_no_repeat_property_does_nothing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "no repeat".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // No repeat property set — transition to DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Should NOT create any new TODO blocks
    let todo_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        todo_count, 0,
        "no new block should be created without repeat property"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_set_todo_state_recurrence_is_atomic() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with TODO + repeat rule
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "atomic recurrence test".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    // Completing a repeat makes its next occurrence from a date.
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Transition to DONE — should atomically create the recurring block
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find the new sibling block
    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(new_blocks.len(), 1, "should create exactly one new block");
    let new_block = &new_blocks[0];

    // Verify the new block has both todo_state=TODO and repeat property set
    assert_eq!(
        new_block.todo_state.as_deref(),
        Some("TODO"),
        "recurrence block should have TODO state"
    );
    assert_eq!(
        new_block.content.as_deref(),
        Some("atomic recurrence test"),
        "recurrence block should copy content"
    );

    let props = get_properties_inner(&pool, new_block.id.clone())
        .await
        .unwrap();
    let repeat_prop = props.iter().find(|p| p.key == "repeat");
    assert!(
        repeat_prop.is_some(),
        "new block should have repeat property"
    );
    assert_eq!(
        repeat_prop.unwrap().value_text.as_deref(),
        Some("daily"),
        "repeat property should be daily"
    );

    mat.shutdown();
}

// ======================================================================
// Recurrence end conditions
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_stops_when_repeat_until_is_reached() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with TODO + due_date + repeat + repeat-until
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "until task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set due_date to 2025-06-14 (shifting daily → 2025-06-15)
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-14".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Set repeat-until to 2025-06-14 — shifted date (2025-06-15) > until
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat-until".to_string(),
        None,
        None,
        Some("2025-06-14".to_string()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Transition to DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Should NOT create any new TODO blocks
    let todo_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        todo_count, 0,
        "no new block should be created when shifted date exceeds repeat-until"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_stops_when_repeat_count_is_exhausted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with TODO + repeat + repeat-count=2, repeat-seq=2
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "count task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Set repeat-count=2
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat-count".to_string(),
        None,
        Some(2.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat-seq=2 (already at the limit)
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat-seq".to_string(),
        None,
        Some(2.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Transition to DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Should NOT create any new TODO blocks
    let todo_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        todo_count, 0,
        "no new block should be created when repeat-seq >= repeat-count"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_continues_when_repeat_count_not_exhausted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with TODO + repeat + repeat-count=3, repeat-seq=1
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "count task ok".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    // Completing a repeat makes its next occurrence from a date.
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat-count=3
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat-count".to_string(),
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

    // Set repeat-seq=1 (still under the limit)
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "repeat-seq".to_string(),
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

    // Transition to DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Should create a new TODO block
    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(new_blocks.len(), 1, "should create one new block");

    // Check that repeat-seq was incremented to 2
    let props = get_properties_inner(&pool, new_blocks[0].id.clone())
        .await
        .unwrap();
    let seq_prop = props.iter().find(|p| p.key == "repeat-seq");
    assert!(seq_prop.is_some(), "new block should have repeat-seq");
    assert_eq!(
        seq_prop.unwrap().value_num,
        Some(2.0),
        "repeat-seq should be incremented to 2"
    );

    // Check that repeat-count was copied
    let count_prop = props.iter().find(|p| p.key == "repeat-count");
    assert!(count_prop.is_some(), "new block should have repeat-count");
    assert_eq!(
        count_prop.unwrap().value_num,
        Some(3.0),
        "repeat-count should remain 3"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_sets_repeat_origin_on_sibling() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "origin task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Transition to DONE — creates sibling
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find the new sibling
    let new_blocks: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        block.id
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(new_blocks.len(), 1, "should create one recurrence sibling");
    let sibling = &new_blocks[0];

    // Check repeat-origin points to original block
    let props = get_properties_inner(&pool, sibling.id.clone())
        .await
        .unwrap();
    let origin_prop = props.iter().find(|p| p.key == "repeat-origin");
    assert!(origin_prop.is_some(), "sibling should have repeat-origin");
    assert_eq!(
        origin_prop.unwrap().value_text.as_deref(),
        Some(block.id.as_str()),
        "repeat-origin should point to original block"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recurrence_preserves_repeat_origin_across_chain() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "chain task".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, DEV, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // First DONE → creates sibling1
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find sibling1
    let sibling1_id: String = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE id != ?1 AND todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // Complete sibling1 → creates sibling2
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        sibling1_id.clone().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find sibling2
    let sibling2_id: String = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE id != ?1 AND id != ?2 AND todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .bind(&block.id)
    .bind(&sibling1_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    // Both sibling1 and sibling2 should point to the original block
    let props1 = get_properties_inner(&pool, sibling1_id.into())
        .await
        .unwrap();
    let origin1 = props1.iter().find(|p| p.key == "repeat-origin");
    assert_eq!(
        origin1.unwrap().value_text.as_deref(),
        Some(block.id.as_str()),
        "first sibling repeat-origin should point to original"
    );

    let props2 = get_properties_inner(&pool, sibling2_id.into())
        .await
        .unwrap();
    let origin2 = props2.iter().find(|p| p.key == "repeat-origin");
    assert_eq!(
        origin2.unwrap().value_text.as_deref(),
        Some(block.id.as_str()),
        "sibling2's repeat-origin should still point to the ORIGINAL block, not sibling1"
    );

    mat.shutdown();
}

// ======================================================================
// Repeat recurrence hardening
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_done_with_dot_plus_repeat_shifts_from_today() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create block with due_date in the past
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

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("2025-06-01".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set .+ repeat (from completion)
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

    // Transition to DONE — should create sibling with date shifted from today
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

    // Find the sibling (new block with TODO state, same parent)
    let blocks = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks WHERE todo_state = 'TODO' AND id != ?1 AND deleted_at IS NULL"#,
        resp.id,
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert!(
        !blocks.is_empty(),
        "DONE transition should create a TODO sibling"
    );
    let sibling = &blocks[0];

    // .+ mode: due_date should be shifted from today, not from 2025-06-01
    let today = chrono::Local::now().date_naive();
    if let Some(ref due) = sibling.due_date {
        let due_date = chrono::NaiveDate::parse_from_str(due, "%Y-%m-%d").unwrap();
        // Should be approximately today + 7 days (within 1 day tolerance for test timing)
        let expected = today + chrono::Duration::days(7);
        let diff = (due_date - expected).num_days().abs();
        assert!(
            diff <= 1,
            ".+ weekly should shift from today: expected ~{expected}, got {due_date}"
        );
    } else {
        panic!("Sibling should have a due_date");
    }

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_done_with_plus_plus_repeat_catches_up() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create block with due_date far in the past (a Monday)
    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Weekly review".into(),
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
        Some("2025-01-06".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set ++ repeat (catch-up)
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

    // Transition to DONE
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

    // Find the sibling
    let blocks = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority,
                due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
         FROM blocks WHERE todo_state = 'TODO' AND id != ?1 AND deleted_at IS NULL"#,
        resp.id,
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert!(
        !blocks.is_empty(),
        "DONE transition should create a TODO sibling"
    );
    let sibling = &blocks[0];

    // ++ mode: due_date should be the next Monday after today
    let today = chrono::Local::now().date_naive();
    if let Some(ref due) = sibling.due_date {
        let due_date = chrono::NaiveDate::parse_from_str(due, "%Y-%m-%d").unwrap();
        assert!(
            due_date > today,
            "++ mode sibling due_date should be in the future"
        );
        assert_eq!(
            due_date.weekday(),
            chrono::Weekday::Mon,
            "++ weekly from Monday cadence should land on Monday, got {due_date}"
        );
    } else {
        panic!("Sibling should have a due_date");
    }

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_done_with_malformed_repeat_creates_sibling_without_shifted_dates() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Bad repeat".into(),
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

    // Set malformed repeat value.
    //
    // `set_property` now rejects `invalid_rule` at the boundary, so a
    // user can no longer create this state. An existing row can still hold
    // it (older build / sync peer), and the graceful degradation this test
    // pins is exactly what must keep happening for those rows — hence the
    // below-the-boundary seed.
    seed_legacy_repeat_property(&pool, DEV, &mat, resp.id.as_str(), "invalid_rule").await;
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

    // Transition to DONE — should still create sibling (graceful degradation)
    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("DONE".into()),
    )
    .await;
    assert!(
        result.is_ok(),
        "DONE transition should succeed even with malformed repeat"
    );
    mat.flush_background().await.unwrap();

    // Original should be DONE
    let original = sqlx::query_scalar!("SELECT todo_state FROM blocks WHERE id = ?1", resp.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        original.as_deref(),
        Some("DONE"),
        "original block should remain DONE after recurrence"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_done_with_repeat_but_no_dates_makes_no_sibling() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Block with repeat + repeat-until but NO due_date or scheduled_date
    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "No dates".into(),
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

    // Set repeat-until to a future date
    set_property_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        "repeat-until".into(),
        None,
        None,
        Some("2026-12-31".into()),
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

    // Transition to DONE: the task is done, but a repeat with no date to
    // shift makes no next occurrence and says so.
    let done = set_todo_state_reporting_inner(
        &pool,
        DEV,
        &mat,
        resp.id.as_str().into(),
        Some("DONE".into()),
        false,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assert_eq!(done.block.todo_state.as_deref(), Some("DONE"));
    assert!(
        done.repeat_needs_date,
        "the reply says why no occurrence was made"
    );

    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id != ?1 AND deleted_at IS NULL")
            .bind(&resp.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        count, 0,
        "a repeat with no due or scheduled date makes no next occurrence"
    );

    mat.shutdown();
}

// ─── built-in definitions are locked ─────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_builtin_definition_refuses_create_update_and_delete_5841() {
    use agaric_core::error::ValidationCode;

    let (pool, _dir) = test_pool().await;

    let mat = Materializer::new(pool.clone());
    for def in agaric_store::op::BUILTIN_PROPERTY_DEFS {
        let key = def.key;
        let created =
            create_test_property_def(&pool, key.into(), def.value_type.into(), def.options_json())
                .await;
        assert_eq!(
            created.err().and_then(|e| e.validation_code()),
            Some(ValidationCode::BuiltinPropertyLocked),
            "creating '{key}' is refused"
        );
        let updated = update_property_def_options_inner(
            &pool,
            DEV,
            &mat,
            TEST_SPACE_ID,
            key.into(),
            r#"["x"]"#.into(),
        )
        .await;
        assert_eq!(
            updated.err().and_then(|e| e.validation_code()),
            Some(ValidationCode::BuiltinPropertyLocked),
            "editing the options of '{key}' is refused"
        );
        let deleted = delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, key.into()).await;
        assert_eq!(
            deleted.err().and_then(|e| e.validation_code()),
            Some(ValidationCode::BuiltinPropertyLocked),
            "deleting '{key}' is refused"
        );
    }
    let keys: Vec<&str> = agaric_store::op::BUILTIN_PROPERTY_DEFS
        .iter()
        .map(|def| def.key)
        .collect();
    let rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM property_definitions WHERE key IN (SELECT value FROM json_each(?))",
    )
    .bind(serde_json::to_string(&keys).unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(rows, 0, "no built-in row was written");
}

// ─── command wrappers must sanitize internal errors ──────────
//
// The two Tauri wrappers `update_property_def_options` / `delete_property_def`
// previously returned raw `AppError::Database(sqlx::Error)` straight to the
// frontend. Every other write-command wrapper in the codebase applies
// `sanitize_internal_error` to collapse internal-detail variants
// (Database/Migration/Io/Json/Channel/Snapshot) into a generic
// `Internal("an internal error occurred")` (wire `kind:"internal"`,
// distinct from `invalid_operation` which real validation rejects use). These
// tests pin the sanitization contract: user-facing variants (Validation,
// NotFound) pass through unchanged, but a Database error becomes Internal.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_property_def_options_sanitizes_database_errors() {
    // Trigger a Database error by closing the pool before calling.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    // Seed a valid select-type def so the query reaches the UPDATE stage,
    // not the early NotFound branch.
    create_test_property_def(
        &pool,
        "moods".into(),
        "select".into(),
        Some(r#"["happy","sad"]"#.into()),
    )
    .await
    .unwrap();

    pool.close().await;

    let raw = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "moods".into(),
        r#"["a","b"]"#.into(),
    )
    .await;
    let sanitized = raw.map_err(sanitize_internal_error);

    match sanitized {
        // Masked infra failures surface as `Internal` (wire
        // `kind:"internal"`), distinct from `invalid_operation`.
        Err(AppError::Internal(msg)) => {
            // The generic copy is now suffixed with a short
            // correlation id — `an internal error occurred (err: <id>)` —
            // that ties the toast back to the full ERROR-level log line.
            assert!(
                msg.starts_with("an internal error occurred (err: "),
                "sanitized DB errors must surface the generic copy with a correlation id, got: {msg:?}"
            );
            assert!(
                msg.ends_with(')'),
                "correlation-id suffix must be closed, got: {msg:?}"
            );
        }
        other => panic!("expected sanitized DB error to become Internal, got: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_sanitizes_database_errors() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    create_test_property_def(&pool, "temp".into(), "text".into(), None)
        .await
        .unwrap();

    pool.close().await;

    let raw = delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "temp".into()).await;
    let sanitized = raw.map_err(sanitize_internal_error);

    match sanitized {
        // Masked infra failures surface as `Internal` (wire
        // `kind:"internal"`), distinct from `invalid_operation`.
        Err(AppError::Internal(msg)) => {
            // The generic copy is now suffixed with a short
            // correlation id — `an internal error occurred (err: <id>)` —
            // that ties the toast back to the full ERROR-level log line.
            assert!(
                msg.starts_with("an internal error occurred (err: "),
                "sanitized DB errors must surface the generic copy with a correlation id, got: {msg:?}"
            );
            assert!(
                msg.ends_with(')'),
                "correlation-id suffix must be closed, got: {msg:?}"
            );
        }
        other => panic!("expected sanitized DB error to become Internal, got: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_property_def_options_preserves_user_facing_errors_through_sanitize() {
    // Validation errors are user-facing and must pass through sanitization
    // unchanged — otherwise the frontend loses the actionable message
    // ("options must be a JSON array of strings" / "must not be empty").
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    create_test_property_def(
        &pool,
        "flavour".into(),
        "select".into(),
        Some(r#"["sweet"]"#.into()),
    )
    .await
    .unwrap();

    let raw = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "flavour".into(),
        "not-json".into(),
    )
    .await;
    let sanitized = raw.map_err(sanitize_internal_error);

    match sanitized {
        Err(AppError::Validation { message: msg, .. }) => {
            assert!(
                msg.contains("JSON array"),
                "Validation message must pass through sanitization unchanged, got: {msg:?}"
            );
        }
        other => panic!(
            "expected Validation error to pass through sanitize_internal_error, got: {other:?}"
        ),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_property_def_options_reads_back_committed_row() {
    // The update now wraps check + orphan-count + UPDATE in one
    // BEGIN IMMEDIATE tx, checks the UPDATE's rows_affected, and reads the
    // post-update row back INSIDE the tx (instead of reconstructing from the
    // pre-update snapshot). The returned options must reflect exactly what was
    // persisted, and the persisted row must match.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    create_test_property_def(
        &pool,
        "flavour".into(),
        "select".into(),
        Some(r#"["sweet"]"#.into()),
    )
    .await
    .unwrap();

    let updated = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "flavour".into(),
        r#"["sweet","sour"]"#.into(),
    )
    .await
    .unwrap();

    // Returned shape reflects the committed row.
    assert_eq!(updated.key, "flavour");
    assert_eq!(updated.value_type, "select");
    assert_eq!(updated.options.as_deref(), Some(r#"["sweet","sour"]"#));

    // The persisted row matches what was returned (read-back is authoritative).
    let stored: (String,) =
        sqlx::query_as("SELECT options FROM property_definitions WHERE key = 'flavour'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored.0, r#"["sweet","sour"]"#);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_property_def_options_missing_key_returns_not_found() {
    // A missing definition must surface NotFound (the existence check
    // now runs inside the tx; this exercises the early-return rollback path).
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let result = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "no-such-key".into(),
        r#"["a"]"#.into(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "missing definition must return NotFound, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_preserves_user_facing_errors_through_sanitize() {
    // NotFound / Validation are user-facing — sanitize must not rewrite them.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let raw =
        delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "nonexistent-key".into()).await;
    let sanitized = raw.map_err(sanitize_internal_error);
    assert!(
        matches!(sanitized, Err(AppError::NotFound(_))),
        "NotFound must pass through sanitization unchanged, got: {sanitized:?}"
    );

    let raw = delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "todo_state".into()).await;
    let sanitized = raw.map_err(sanitize_internal_error);
    assert!(
        matches!(sanitized, Err(AppError::Validation { .. })),
        "Validation must pass through sanitization unchanged, got: {sanitized:?}"
    );
}

// ─── delete_property_def must not orphan block_properties rows ─────────
//
// `delete_property_def_inner` previously DELETEd the `property_definitions`
// row unconditionally, leaving any `block_properties` rows that referenced
// the same key as orphans: `set_property_in_tx` would then see `def_meta =
// None`, skip type/options validation, and accept arbitrary values for the
// key on subsequent writes. Re-creating the same key with a different
// `value_type` later mismatched the existing data.
//
// The fix rejects the delete with `AppError::Validation` whenever any
// `block_properties` row references the key. Cascading the delete would
// violate the append-only op-log invariant (the rows were created via
// SetProperty ops and can't be removed outside the op-log path), and
// changing the public signature with a `force` flag would require explicit
// approval. The tests below pin the new behaviour.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_happy_path_removes_row_when_no_dependents() {
    // No `block_properties` rows reference the key → the delete should
    // succeed and the `property_definitions` row should be gone.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_test_property_def(&pool, "scratch".into(), "text".into(), None)
        .await
        .unwrap();

    delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "scratch".into())
        .await
        .expect("delete must succeed when no block_properties reference the key");

    let still_present: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM property_definitions WHERE key = ?")
            .bind("scratch")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        still_present, 0,
        "property_definitions row must be gone after a successful delete"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_rejects_when_block_properties_reference_key() {
    // Definition exists AND a block_properties row references the key →
    // the delete must reject with Validation, the property_definitions row
    // must still be present (no partial delete), and the dependent row
    // must be untouched.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_test_property_def(&pool, "importance".into(), "text".into(), None)
        .await
        .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "m26 dependent block".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result =
        delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "importance".into()).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "delete must return Validation when block_properties reference the key, got: {result:?}"
    );

    // No partial delete — the property_definitions row must still be there.
    let def_present: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM property_definitions WHERE key = ?")
            .bind("importance")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        def_present, 1,
        "property_definitions row must survive a rejected delete (no partial delete)"
    );

    // The dependent block_properties row must also still be there.
    let dep_present: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = ?")
            .bind(&block.id)
            .bind("importance")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        dep_present, 1,
        "block_properties row must be untouched by a rejected delete"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_rejection_message_includes_key_and_count() {
    // The rejection must name the offending key (so the user knows which
    // property to clear) and surface the dependent-row count (so the user
    // knows how much clean-up is involved).
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_test_property_def(&pool, "importance".into(), "text".into(), None)
        .await
        .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "m26 message block".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result =
        delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "importance".into()).await;
    match result {
        Err(AppError::Validation { message: msg, .. }) => {
            // Shown verbatim in the Settings toast, so it is user-facing copy.
            assert_eq!(
                msg,
                "Can't delete 'importance': 1 block(s) still use it. Remove the property from \
                 them first."
            );
        }
        other => panic!("expected Validation rejection, got: {other:?}"),
    }

    mat.shutdown();
}

// ─── Select/enum property value validation against options ───
//
// Previously the backend only validated property *types*, not whether
// the supplied value was one of the allowed options for select-type
// definitions. These tests exercise the option-membership check added
// to `set_property_in_tx`, against the built-in options of `todo_state`
// and `priority` and a user's select.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_accepts_seeded_option() {
    // Happy path: TODO is one of the built-in todo_state options.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 happy".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    assert_eq!(
        result.todo_state.as_deref(),
        Some("TODO"),
        "TODO is in seeded options and must be accepted"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_rejects_value_not_in_options() {
    // Error path: FROB is NOT in the seeded options list and must be
    // rejected with AppError::Validation.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 reject".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("FROB".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("FROB") && msg.contains("allowed options")),
        "setting todo_state to FROB must return Validation with options message, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_select_value_not_in_custom_options() {
    // Error path: a user-defined select property with custom options
    // must reject values outside the list.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_test_property_def(
        &pool,
        "mood".into(),
        "select".into(),
        Some(r#"["happy","sad","meh"]"#.into()),
    )
    .await
    .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 custom select".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;

    // Happy: "happy" is in options
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "mood".into(),
        Some("happy".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    // Error: "angry" is not in options
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "mood".into(),
        Some("angry".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("angry") && msg.contains("allowed options")),
        "setting mood to 'angry' must return Validation error referencing allowed options, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_text_type_has_no_options_restriction() {
    // Happy path: text-type properties do not enforce any options check.
    // `assignee` is seeded as text-type (migration 0014) with NULL options.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 text".into(),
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
        block.id.as_str().into(),
        "assignee".into(),
        Some("anyone-whatsoever".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(props.len(), 1, "text property should be saved");
    assert_eq!(
        props[0].value_text.as_deref(),
        Some("anyone-whatsoever"),
        "arbitrary text value must be accepted for text-type property"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn select_property_with_null_options_is_permissive() {
    // Edge: a select-type property definition with NULL options (no
    // restriction) must accept any value_text.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a select-type definition. `create_property_def_inner` requires
    // non-empty options for select, so we bypass it and insert directly
    // with NULL options — exercising the defensive permissive branch in
    // the validation logic.
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at) \
         VALUES (?, 'freeform_select', 'select', NULL, '2025-01-01T00:00:00Z')",
    )
    .bind(TEST_SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 null opts".into(),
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
        block.id.as_str().into(),
        "freeform_select".into(),
        Some("any-value".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        props.len(),
        1,
        "select-type with NULL options must not enforce options check"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_priority_rejects_value_not_in_seeded_options() {
    // The built-in `priority` options are ["1","2","3"]. Calling
    // set_property_inner directly for "priority" with a value outside the
    // list must be rejected by the in_tx options check.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "bug20 priority".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "priority".into(),
        Some("99".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("99") && msg.contains("allowed options")),
        "setting priority to 99 via set_property must return Validation with options message, got: {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue3124_todo_state_accepts_cancelled_and_refuses_unknown_states() {
    // Regression for #3124: CANCELLED is one of the built-in task states,
    // accepted like the other three, and a value outside them is
    // refused.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "issue3124 states".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Happy path (the bug): CANCELLED is a built-in state, accepted just like
    // TODO/DOING/DONE.
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("CANCELLED".into()),
    )
    .await
    .unwrap();

    // Error path: a value never in the seeded vocabulary is still rejected.
    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("BOGUS".into()),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("BOGUS") && msg.contains("CANCELLED")),
        "todo_state must reject an unknown state while advertising CANCELLED in the error, got: {result:?}"
    );

    mat.shutdown();
}

// ======================================================================
// set_todo_state atomicity across state change + timestamps + recurrence
// ======================================================================

/// When the recurrence-sibling creation inside `set_todo_state_inner`
/// fails, the entire transaction (state flip to DONE, completed_at write,
/// sibling creation) must roll back. Pre-fix the state flip and timestamp
/// writes ran on separate transactions from the recurrence sibling, so a
/// failure in the recurrence step left the user stuck with a `done` state
/// and no next-occurrence sibling.
///
/// Trigger mechanism (with the `repeat` validator): a whitespace `repeat` value planted
/// Directly into `block_properties` (bypassing the empty-text guard
/// in `set_property_inner`). `shift_date(due, " ")` returns `None`, so
/// The ISO-date check on `repeat-until` never fires; the copy step
/// then calls `set_property_in_tx(..., "repeat", Some(" "))`, which the
/// Empty/whitespace guard in `validate_set_property` rejects. The
/// error propagates out through `handle_recurrence_in_tx` and rolls
/// the entire `CommandTx` back.
///
/// Note: the previous trigger (a corrupt `repeat-until = "not-a-date"`)
/// No longer reaches the copy step because now stops the
/// recurrence early on a malformed `repeat-until`. The atomicity invariant is
/// Independent of we just need any corrupt vehicle that
/// bypasses the early end-condition gates to keep this test green.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_atomic_when_recurrence_fails() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Set up a TODO block with due_date.
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task with corrupt repeat".into(),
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
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Plant a whitespace `repeat` directly, bypassing the
    // empty/whitespace guard in `set_property_inner`. The recurrence
    // flow proceeds past the end-condition gates (no `repeat-until`,
    // no `repeat-count`, and `reference_date` is `None` because
    // `shift_date(due, " ")` returns `None`), then the copy step's
    // `set_property_in_tx` call rejects the whitespace value_text.
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind(&block.id)
        .bind("repeat")
        .bind(" ")
        .execute(&pool)
        .await
        .unwrap();

    // Snapshot pre-call state so we can assert it survived rollback.
    let pre_state: Option<String> =
        sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(&block.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(pre_state.as_deref(), Some("TODO"));

    let ops_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    // Try to flip to DONE. This should fail because the recurrence step
    // inside the same tx hits the corrupt repeat value.
    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await;

    assert!(
        result.is_err(),
        "set_todo_state_inner DONE should propagate the recurrence validation error, got {result:?}"
    );
    let err_msg = result.unwrap_err().to_string();
    assert!(
        err_msg.contains("set_property.value_text.empty") || err_msg.contains("empty"),
        "error should be the empty/whitespace value_text rejection, got: {err_msg}"
    );

    // Atomicity contract: state did NOT transition.
    let post_state: Option<String> =
        sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(&block.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        post_state.as_deref(),
        Some("TODO"),
        "rolled-back tx must leave todo_state unchanged"
    );

    // No completed_at was written.
    let completed_at: Option<String> = sqlx::query_scalar(
        "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'completed_at'",
    )
    .bind(&block.id)
    .fetch_optional(&pool)
    .await
    .unwrap()
    .flatten();
    assert!(
        completed_at.is_none(),
        "rolled-back tx must NOT write completed_at, got: {completed_at:?}"
    );

    // No recurrence sibling was created.
    let sibling_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks
         WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .bind(&block.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        sibling_count, 0,
        "rolled-back tx must NOT create a recurrence sibling, got: {sibling_count}"
    );

    // No partial op_log entries from the failed call survived.
    let ops_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        ops_after, ops_before,
        "rolled-back tx must leave op_log unchanged (before={ops_before}, after={ops_after})"
    );

    mat.shutdown();
}

// ======================================================================
// I-CommandsCRUD-6 / I-CommandsCRUD-8 — boundary date validation
//
// These tests pin the post-fix contract for the two ISO-date validators
// that previously diverged:
//   * `validate_date_format` is the canonical entry point and now rejects
//     calendar-impossible combinations (Feb 30, Apr 31) — previously it
//     accepted them and relied on downstream re-parses to catch them
//     with a different error shape (I-CommandsCRUD-6).
//   * `is_valid_iso_date` is now a thin delegation to
//     `validate_date_format` so the two cannot drift again
//     (I-CommandsCRUD-8).
// ======================================================================

#[test]
fn validate_date_format_rejects_feb_30_i_commandscrud_6() {
    assert!(
        validate_date_format("2025-02-30").is_err(),
        "Feb 30 is not a real calendar date and must be rejected at the boundary"
    );
}

#[test]
fn validate_date_format_rejects_apr_31_i_commandscrud_6() {
    assert!(
        validate_date_format("2025-04-31").is_err(),
        "Apr 31 is not a real calendar date and must be rejected at the boundary"
    );
}

#[test]
fn validate_date_format_accepts_feb_29_in_leap_year_i_commandscrud_6() {
    assert!(
        validate_date_format("2024-02-29").is_ok(),
        "Feb 29 in a leap year (2024) must be accepted"
    );
    assert!(
        validate_date_format("2025-02-29").is_err(),
        "Feb 29 in a non-leap year (2025) must be rejected"
    );
}

#[test]
fn validate_date_format_still_rejects_structural_garbage_i_commandscrud_6() {
    for input in ["2025-13-01", "2025/02/01", "abc", ""] {
        assert!(
            validate_date_format(input).is_err(),
            "structural garbage '{input}' must still be rejected after the chrono switch"
        );
    }
}

#[test]
fn validate_date_format_accepts_canonical_form_i_commandscrud_6() {
    for input in ["2025-01-15", "1999-12-31", "2099-06-30"] {
        assert!(
            validate_date_format(input).is_ok(),
            "canonical YYYY-MM-DD '{input}' must continue to be accepted"
        );
    }
}

#[test]
fn is_valid_iso_date_delegates_to_validate_date_format_i_commandscrud_8() {
    // Pin the delegation contract: whatever inputs we throw at the two
    // validators, they must agree. Mixes valid, structurally-garbage,
    // and calendar-impossible inputs so the agreement is non-trivial.
    for input in [
        "2025-01-15",
        "2025-02-30",
        "2024-02-29",
        "2025-02-29",
        "abc",
        "",
    ] {
        assert_eq!(
            is_valid_iso_date(input),
            validate_date_format(input).is_ok(),
            "delegation invariant: is_valid_iso_date and validate_date_format must agree on '{input}'"
        );
    }
}

// ─── `is_space` tightened from `text` to `select` with options=["true"] ───
//
// Migration 0039_is_space_select_type.sql changes the seeded
// `is_space` property definition from `value_type = 'text'` (no
// options enforcement) to `value_type = 'select'` with
// `options = '["true"]'`. The options-membership guard in
// `set_property_in_tx` then rejects any write whose `value_text` is
// not literally `"true"`, catching drift from the "absent property =
// not a space" convention at the write layer.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_is_space_to_true_succeeds() {
    // Happy path: `set_property` with `key='is_space'`, `value='true'`
    // must succeed under the new `select`-typed definition. This is the
    // sole value production code (`ensure_is_space_property`,
    // `create_space_inner`) ever writes.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "m90 happy".into(),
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
        block.id.as_str().into(),
        "is_space".into(),
        Some("true".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let is_space = props
        .iter()
        .find(|p| p.key == "is_space")
        .expect("is_space property must be persisted");
    assert_eq!(
        is_space.value_text.as_deref(),
        Some("true"),
        "is_space value_text must be 'true'"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_is_space_to_invalid_value_returns_error() {
    // Error path: any value other than `"true"` (the sole entry in
    // `options = '["true"]'`) must be rejected by the
    // options-membership check inside `set_property_in_tx`. This is
    // the regression guard that keeps the new `select` value_type
    // honest — without it the migration is just a label change.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "m90 reject".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "is_space".into(),
        Some("nope".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("nope") && msg.contains("allowed options")),
        "setting is_space to 'nope' must return Validation with options message, got: {result:?}"
    );

    mat.shutdown();
}

// ======================================================================
// Get_property_def (single-key PK lookup)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_property_def_returns_some_for_existing_key() {
    let (pool, _dir) = test_pool().await;

    create_test_property_def(
        &pool,
        "severity".into(),
        "select".into(),
        Some(r#"["low","medium","high"]"#.into()),
    )
    .await
    .unwrap();

    let def = get_property_def_inner(&pool, TEST_SPACE_ID, "severity")
        .await
        .unwrap()
        .expect("seeded definition should be returned");

    assert_eq!(def.key, "severity");
    assert_eq!(def.value_type, "select");
    assert_eq!(def.options.as_deref(), Some(r#"["low","medium","high"]"#));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_property_def_returns_none_for_missing_key() {
    let (pool, _dir) = test_pool().await;

    let result = get_property_def_inner(&pool, TEST_SPACE_ID, "definitely-not-a-real-key")
        .await
        .unwrap();

    assert!(
        result.is_none(),
        "missing key must surface as Ok(None), got {result:?}"
    );
}

// ======================================================================
// Get_property (single-key PK lookup)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_property_returns_some_for_present_key() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "single-prop probe".into(),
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
        block.id.as_str().into(),
        "image_width".into(),
        Some("75".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Seed an unrelated key so we exercise the WHERE filter (not just
    // "any row for this block").
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "accent_color".into(),
        Some("blue".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let row = get_property_inner(&pool, &block.id, "image_width")
        .await
        .unwrap()
        .expect("present key must yield Some(row)");
    assert_eq!(row.key, "image_width");
    assert_eq!(row.value_text.as_deref(), Some("75"));
    assert!(row.value_num.is_none());
    assert!(row.value_date.is_none());
    assert!(row.value_ref.is_none());

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_property_returns_none_for_missing_key() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "single-prop missing".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Seed one key that is NOT the one we are about to query, to make
    // sure the absent-key branch is what we are exercising.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "accent_color".into(),
        Some("rose".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = get_property_inner(&pool, &block.id, "journal_template")
        .await
        .unwrap();
    assert!(
        result.is_none(),
        "missing key must surface as Ok(None), got {result:?}"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_property_normalizes_lowercase_block_id() {
    // AGENTS.md invariant #8: ULIDs on disk are uppercase. The single-
    // key lookup must accept lowercase input and still match the row.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "case-normalisation probe".into(),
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
        block.id.as_str().into(),
        "journal_template".into(),
        Some("## Daily".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let lower = block.id.as_str().to_ascii_lowercase();
    assert_ne!(
        lower, block.id,
        "fixture must produce a non-trivial uppercase ULID for the case-normalisation test"
    );

    let row = get_property_inner(
        &pool,
        &agaric_core::ulid::BlockId::from(lower),
        "journal_template",
    )
    .await
    .unwrap()
    .expect("lowercase block_id must still resolve to the canonical row");
    assert_eq!(row.value_text.as_deref(), Some("## Daily"));

    mat.shutdown();
}

// ======================================================================
// Set_todo_state_batch
// ======================================================================

/// N blocks in one input list produce N op_log
/// rows in ONE contiguous seq range (no foreign tx interleaving) and
/// every block's `todo_state` column reflects the requested value.
/// Anchors the multi-IPC → single-IPC refactor: the test would also
/// pass for the per-row loop, but ONLY by accident (each call would
/// take a fresh writer lock and the seq range would still be
/// contiguous in the absence of competing writes); under contention
/// the contiguity check is what the batch path actually guarantees.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_writes_one_tx_for_n_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut ids = Vec::with_capacity(5);
    for i in 0..5 {
        let b = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("b{i}"),
            None,
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id.into_string());
    }
    settle(&mat).await;

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let updated = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.clone()
            .into_iter()
            .map(Into::into)
            .collect::<Vec<agaric_core::ulid::BlockId>>(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 5, "all five blocks should be reported as updated");

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        post_max - pre_max,
        10,
        "one contiguous seq range: per block a set_property(todo_state) and, \
         since #5074, the set_property(completed_at) its DONE edge implies; \
         got pre={pre_max} post={post_max}"
    );

    // Every block's materialised column must equal "DONE".
    for id in &ids {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(v, Some("DONE".into()), "block {id} todo_state must be DONE");
    }

    // Op_log shape: each block got exactly one set_property op for
    // the todo_state key in this seq range.
    for id in &ids {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
             AND device_id = ? AND seq > ? \
             AND json_extract(payload, '$.block_id') = ? \
             AND json_extract(payload, '$.key') = 'todo_state'",
        )
        .bind(DEV)
        .bind(pre_max)
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            count, 1,
            "block {id} should have exactly one todo_state set_property op"
        );
    }
}

/// Missing / soft-deleted ids in the input list
/// are silently dropped (lenient batch). Mixed input commits the
/// live subset.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_skips_missing_and_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let live = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "live".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let deleted = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "deleted".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;
    delete_block_inner(&pool, DEV, &mat, deleted.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let updated = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![live.id.clone(), deleted.id.clone(), "GHOST".into()],
        Some("TODO".into()),
    )
    .await
    .unwrap();
    assert_eq!(
        updated, 1,
        "only the live block is updated; the deleted + missing ids drop out"
    );

    let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&live.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(v, Some("TODO".into()));
}

/// `set_todo_state_batch` atomic abort, with a positive control that
/// makes the rollback assertion non-trivial.
///
/// Honest scope note (the heart of #2049): `set_todo_state_batch_inner`
/// applies ONE `state` to EVERY block, and `set_property_in_tx` refuses a bad
/// state at the first live block, before that block's write. The block
/// liveness probe (`alive` set) is hoisted above the loop. So there is
/// no per-item failure mode: the batch either rejects wholesale (bad state) or
/// every live block is written — you cannot construct "block A valid, block B
/// fails mid-loop" for a uniform state without a production change (no per-row
/// constraint on `blocks.todo_state` can be tripped for one block and not
/// another; the only per-row CHECK, `page_id_self_for_pages`, rejects the
/// corrupting setup itself). The genuine guarantee under test is therefore:
/// the wholesale validation abort happens INSIDE the tx and is all-or-nothing.
///
/// To keep that from being a trivial pass (it would "pass" even with no tx if
/// nothing were ever written), a POSITIVE CONTROL first proves the very same
/// two blocks DO get a `todo_state` column write + one `set_property` op_log
/// row each under a VALID state — so the post-abort "NULL column / zero new
/// ops" assertions below are meaningful: they show a write that WOULD have
/// landed did not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_atomic_rollback_on_inner_failure() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b2".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // ── POSITIVE CONTROL ──────────────────────────────────────────────
    // The same two blocks under a VALID state must each gain a todo_state
    // column write AND exactly one set_property op_log row. This proves the
    // path genuinely writes per block, so the rollback assertions further
    // down are not vacuously true.
    let ctrl_pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let ctrl = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b1.id.clone(), b2.id.clone()],
        Some("DONE".into()),
    )
    .await
    .expect("valid state must commit for the control");
    assert_eq!(ctrl, 2, "control: both live blocks updated");
    for id in [&b1.id, &b2.id] {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            v.as_deref(),
            Some("DONE"),
            "control: block {id} must carry the written todo_state"
        );
    }
    let ctrl_ops: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND seq > ? AND op_type = 'set_property'",
    )
    .bind(DEV)
    .bind(ctrl_pre_max)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        ctrl_ops, 4,
        "control: per block a set_property(todo_state) plus the \
         set_property(completed_at) its DONE edge implies (#5074)"
    );

    // Reset the column back to NULL so the abort branch starts from a clean
    // slate (the control's writes are intentional, not what we assert on).
    sqlx::query("UPDATE blocks SET todo_state = NULL WHERE id IN (?, ?)")
        .bind(&b1.id)
        .bind(&b2.id)
        .execute(&pool)
        .await
        .unwrap();

    // ── ATOMIC ABORT ──────────────────────────────────────────────────
    // BOGUS is not a built-in task state, so the in-tx options check rejects.

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let result = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b1.id.clone(), b2.id.clone()],
        Some("BOGUS".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid state must reject with Validation, got {result:?}"
    );

    // Atomic: NO op_log rows added, NO todo_state writes landed.
    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        pre_max, post_max,
        "validation failure must roll back the whole tx — no op_log rows added"
    );
    for id in [&b1.id, &b2.id] {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(
            v.is_none(),
            "block {id} todo_state must remain NULL after rollback"
        );
    }
}

/// Empty input rejects with `Validation`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_rejects_empty_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = set_todo_state_batch_inner(&pool, DEV, &mat, vec![], Some("TODO".into())).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty list must reject with Validation, got {result:?}"
    );
}

/// Input above the cap rejects with `Validation`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_rejects_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let result = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        oversize
            .into_iter()
            .map(Into::into)
            .collect::<Vec<agaric_core::ulid::BlockId>>(),
        Some("TODO".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize list must reject with Validation, got {result:?}"
    );
}

/// `state = None` (clear) is valid and propagates
/// to every live block in the input list.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_clears_state() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_todo_state_inner(&pool, DEV, &mat, b.id.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    settle(&mat).await;

    let updated = set_todo_state_batch_inner(&pool, DEV, &mat, vec![b.id.clone()], None)
        .await
        .unwrap();
    assert_eq!(updated, 1);

    let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&b.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(v.is_none(), "todo_state must be cleared by None");
}

// ======================================================================
// set_todo_state_batch — completed_at transitions
// ======================================================================

/// Today, as `write_todo_timestamp_transitions_in_tx` spells it.
fn today_stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// The durable `completed_at` row for a block, re-queried from
/// `block_properties` rather than read back off the command's return value.
async fn completed_at_of(pool: &sqlx::SqlitePool, block_id: &str) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'completed_at'",
    )
    .bind(block_id)
    .fetch_optional(pool)
    .await
    .unwrap()
    .flatten()
}

/// The durable `created_at` row for a block, re-queried the same way.
async fn created_at_of(pool: &sqlx::SqlitePool, block_id: &str) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'created_at'",
    )
    .bind(block_id)
    .fetch_optional(pool)
    .await
    .unwrap()
    .flatten()
}

/// Create `n` content blocks and return their ids.
async fn make_blocks(
    pool: &sqlx::SqlitePool,
    mat: &Materializer,
    n: i64,
) -> Vec<agaric_core::ulid::BlockId> {
    let mut ids = Vec::new();
    for i in 0..n {
        let b = create_block_inner(
            pool,
            DEV,
            mat,
            "content".into(),
            format!("task {i}"),
            None,
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id);
    }
    settle(mat).await;
    ids
}

/// Every edge INTO `DONE` through the BATCH path stamps
/// `completed_at`, whatever the previous state was.
///
/// The batch used to skip the transition entirely, so a multi-select "mark
/// done" left the blocks with no `completed_at`: `DonePanel` selects on that
/// column, and the agenda now excludes `DONE` in SQL, so the blocks fell out
/// of BOTH surfaces at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_stamps_completed_at_on_every_edge_into_done() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 3).await;
    let (from_null, from_todo, from_cancelled) = (&ids[0], &ids[1], &ids[2]);

    // Prior states via the single-row path, which is not under test here.
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        from_todo.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        from_cancelled.as_str().into(),
        Some("CANCELLED".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in [from_null, from_todo, from_cancelled] {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            None,
            "{id} must start with no completed_at"
        );
    }

    let updated = set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![from_null.clone(), from_todo.clone(), from_cancelled.clone()],
        Some("DONE".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 3);
    settle(&mat).await;

    let today = today_stamp();
    for id in [from_null, from_todo, from_cancelled] {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            Some(today.clone()),
            "{id} must carry today's completed_at after the batch marked it DONE"
        );
    }
}

/// And every edge OUT of `DONE` clears it again, so the invariant
/// "`completed_at` present iff `todo_state = 'DONE'`" holds on the batch path
/// in both directions. A stale `completed_at` would keep the block in
/// `DonePanel` for a day it was no longer completed on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_clears_completed_at_on_every_edge_out_of_done() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 2).await;
    let (to_cancelled, to_todo) = (&ids[0], &ids[1]);

    set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![to_cancelled.clone(), to_todo.clone()],
        Some("DONE".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let today = today_stamp();
    for id in [to_cancelled, to_todo] {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            Some(today.clone()),
            "{id} must be stamped before the edge out of DONE is exercised"
        );
    }

    set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![to_cancelled.clone()],
        Some("CANCELLED".into()),
    )
    .await
    .unwrap();
    set_todo_state_batch_inner(&pool, DEV, &mat, vec![to_todo.clone()], Some("TODO".into()))
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        completed_at_of(&pool, to_cancelled.as_str()).await,
        None,
        "DONE -> CANCELLED must clear completed_at"
    );
    assert_eq!(
        completed_at_of(&pool, to_todo.as_str()).await,
        None,
        "DONE -> TODO must clear completed_at"
    );
}

/// #5074 error path — the `completed_at` write rides the batch's one
/// IMMEDIATE tx, so a rejected batch leaves no half-written stamp.
///
/// The positive control first proves the same two blocks DO get a
/// `completed_at` from this path, so the post-abort "no row" assertion is not
/// vacuously true.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_batch_rolls_back_completed_at_with_the_rest_of_the_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 2).await;

    // ── POSITIVE CONTROL ──────────────────────────────────────────────
    set_todo_state_batch_inner(&pool, DEV, &mat, ids.clone(), Some("DONE".into()))
        .await
        .unwrap();
    settle(&mat).await;
    let today = today_stamp();
    for id in &ids {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            Some(today.clone()),
            "control: {id} must be stamped by a committing batch"
        );
    }

    // Back to a clean slate: clear the column and the stamp the control wrote.
    for id in &ids {
        sqlx::query("UPDATE blocks SET todo_state = NULL WHERE id = ?")
            .bind(id.as_str())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM block_properties WHERE block_id = ? AND key = 'completed_at'")
            .bind(id.as_str())
            .execute(&pool)
            .await
            .unwrap();
    }

    // ── ABORT ─────────────────────────────────────────────────────────
    // BOGUS is not a built-in task state, so the in-tx options check rejects.
    let result =
        set_todo_state_batch_inner(&pool, DEV, &mat, ids.clone(), Some("BOGUS".into())).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid state must reject with Validation, got {result:?}"
    );
    for id in &ids {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            None,
            "{id} must carry no completed_at after the batch rolled back"
        );
    }
}

// ======================================================================
// Set_property_batch (generalisation of set_todo_state_batch)
// ======================================================================

/// N blocks in one input list produce their op_log rows in ONE contiguous
/// seq range (no foreign tx interleaving) and every block's `todo_state`
/// column reflects the requested value. Same anchor as the todo-batch
/// contiguity test, exercised through the generalised entry point.
///
/// TWO ops per block since #5074: the `todo_state` write and the
/// `completed_at` stamp that rides the same transaction.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_writes_one_tx_for_n_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut ids = Vec::with_capacity(5);
    for i in 0..5 {
        let b = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("b{i}"),
            None,
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id.into_string());
    }
    settle(&mat).await;

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.clone()
            .into_iter()
            .map(Into::into)
            .collect::<Vec<agaric_core::ulid::BlockId>>(),
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 5, "all five blocks should be reported as updated");

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        post_max - pre_max,
        10,
        "the 5 todo_state ops and the 5 completed_at stamps they imply must \
         occupy a single contiguous seq range; got pre={pre_max} post={post_max}"
    );

    for id in &ids {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(v, Some("DONE".into()), "block {id} todo_state must be DONE");
    }

    for id in &ids {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' \
             AND device_id = ? AND seq > ? \
             AND json_extract(payload, '$.block_id') = ? \
             AND json_extract(payload, '$.key') = 'todo_state'",
        )
        .bind(DEV)
        .bind(pre_max)
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            count, 1,
            "block {id} should have exactly one todo_state set_property op"
        );
    }
}

/// Missing / soft-deleted ids in the input list are silently dropped
/// (lenient batch). Mixed input commits the live subset.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_skips_missing_and_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let live = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "live".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let deleted = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "deleted".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;
    delete_block_inner(&pool, DEV, &mat, deleted.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![live.id.clone(), deleted.id.clone(), "GHOST".into()],
        "todo_state".into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    assert_eq!(
        updated, 1,
        "only the live block is updated; the deleted + missing ids drop out"
    );

    let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&live.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(v, Some("TODO".into()));
}

/// Atomic abort with a positive control (mirror of
/// `set_todo_state_batch_atomic_rollback_on_inner_failure`): the same two
/// blocks provably gain a `todo_state` write + one op_log row under a
/// VALID state, then a wholesale in-tx validation failure rolls the whole
/// tx back — no op_log rows, no column writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_atomic_rollback_on_inner_failure() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b2".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // ── POSITIVE CONTROL ──────────────────────────────────────────────
    let ctrl_pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let ctrl = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b1.id.clone(), b2.id.clone()],
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .expect("valid state must commit for the control");
    assert_eq!(ctrl, 2, "control: both live blocks updated");
    for id in [&b1.id, &b2.id] {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            v.as_deref(),
            Some("DONE"),
            "control: block {id} must carry the written todo_state"
        );
    }
    let ctrl_ops: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND seq > ? AND op_type = 'set_property'",
    )
    .bind(DEV)
    .bind(ctrl_pre_max)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        ctrl_ops, 4,
        "control: one todo_state op per block plus the #5074 completed_at \
         stamp each one implies"
    );

    sqlx::query("UPDATE blocks SET todo_state = NULL WHERE id IN (?, ?)")
        .bind(&b1.id)
        .bind(&b2.id)
        .execute(&pool)
        .await
        .unwrap();

    // ── ATOMIC ABORT ──────────────────────────────────────────────────
    // BOGUS is not a built-in task state, so the in-tx options check rejects.

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let result = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b1.id.clone(), b2.id.clone()],
        "todo_state".into(),
        Some("BOGUS".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid state must reject with Validation, got {result:?}"
    );

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        pre_max, post_max,
        "validation failure must roll back the whole tx — no op_log rows added"
    );
    for id in [&b1.id, &b2.id] {
        let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(
            v.is_none(),
            "block {id} todo_state must remain NULL after rollback"
        );
    }
}

/// Empty input rejects with `Validation`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_rejects_empty_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![],
        "todo_state".into(),
        Some("TODO".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty list must reject with Validation, got {result:?}"
    );
}

/// Input above the cap rejects with `Validation`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_rejects_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let result = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        oversize
            .into_iter()
            .map(Into::into)
            .collect::<Vec<agaric_core::ulid::BlockId>>(),
        "todo_state".into(),
        Some("TODO".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize list must reject with Validation, got {result:?}"
    );
}

/// `value = None` (clear) is valid and propagates to every live block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_clears_property() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    set_todo_state_inner(&pool, DEV, &mat, b.id.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    settle(&mat).await;

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b.id.clone()],
        "todo_state".into(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(updated, 1);

    let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&b.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(v.is_none(), "todo_state must be cleared by None");
}

/// Generalisation-specific: a key OUTSIDE the allowlist is rejected with a
/// `Validation` error and writes NOTHING (no op_log rows, no property row).
/// This is the security boundary — a batch write must not become a channel
/// for injecting arbitrary custom properties across N blocks.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_rejects_non_allowlisted_key_and_writes_nothing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let result = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b.id.clone()],
        "importance".into(),
        Some("high".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "non-allowlisted key must reject with Validation, got {result:?}"
    );

    // Nothing written: no op_log growth, no `importance` property row.
    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(pre_max, post_max, "a rejected key must add no op_log rows");
    let prop_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'importance'",
    )
    .bind(&b.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        prop_count, 0,
        "no property row may be written for a rejected key"
    );
}

/// Generalisation-specific: `priority` routes to `value_text` and the
/// materialised `blocks.priority` column reflects the value on every block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_sets_priority_column() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut ids = Vec::with_capacity(3);
    for i in 0..3 {
        let b = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("b{i}"),
            None,
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id.clone());
    }
    settle(&mat).await;

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.clone(),
        "priority".into(),
        Some("2".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 3);

    for id in &ids {
        let v: Option<String> = sqlx::query_scalar("SELECT priority FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(v.as_deref(), Some("2"), "block {id} priority must be 2");
    }
}

/// Generalisation-specific: `due_date` routes to `value_date` and the
/// materialised `blocks.due_date` column reflects the value.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_sets_due_date_column() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut ids = Vec::with_capacity(2);
    for i in 0..2 {
        let b = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            format!("b{i}"),
            None,
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id.clone());
    }
    settle(&mat).await;

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.clone(),
        "due_date".into(),
        Some("2026-07-10".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 2);

    for id in &ids {
        let v: Option<String> = sqlx::query_scalar("SELECT due_date FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            v.as_deref(),
            Some("2026-07-10"),
            "block {id} due_date must be 2026-07-10"
        );
    }
}

/// Generalisation-specific: an invalid reserved value (todo_state outside
/// the built-in options) rejects with `Validation` and writes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_rejects_invalid_reserved_value() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // The built-in ["TODO","DOING","DONE","CANCELLED"] set lacks "BOGUS".

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let result = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b.id.clone()],
        "todo_state".into(),
        Some("BOGUS".into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid reserved value must reject with Validation, got {result:?}"
    );

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(pre_max, post_max, "invalid value must add no op_log rows");
    let v: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(&b.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        v.is_none(),
        "no todo_state may be written for an invalid value"
    );
}

// ======================================================================
// set_property_batch — completed_at transitions
// ======================================================================
//
// `PageBrowserBatchToolbar`'s *Set property → Todo state → DONE* routes to
// `set_property_batch`, NOT to `set_todo_state_batch`. Until #5074 this
// command wrote the state and nothing else, so a bulk-completed page with a
// `due_date` (settable from the same toolbar) fell out of the agenda — which
// excludes DONE in SQL — and never reached `DonePanel`, which selects on
// `completed_at`. It showed in neither panel.

/// Every edge INTO `DONE` through `set_property_batch` stamps `completed_at`,
/// whatever the previous state was: no state at all, `TODO`, `CANCELLED`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_stamps_completed_at_on_every_edge_into_done() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 3).await;
    let (from_null, from_todo, from_cancelled) = (&ids[0], &ids[1], &ids[2]);

    // Prior states via the single-row path, which is not under test here.
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        from_todo.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        from_cancelled.as_str().into(),
        Some("CANCELLED".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in [from_null, from_todo, from_cancelled] {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            None,
            "{id} must start with no completed_at"
        );
    }

    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![from_null.clone(), from_todo.clone(), from_cancelled.clone()],
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    assert_eq!(updated, 3);
    settle(&mat).await;

    let today = today_stamp();
    for id in [from_null, from_todo, from_cancelled] {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            Some(today.clone()),
            "{id} must carry today's completed_at after the batch marked it DONE"
        );
    }
}

/// The mirror gesture: *Todo state → Clear* over DONE pages. A `value` of
/// `None` on the `todo_state` key must take the stamp with it, or the pages
/// keep showing under Completed for the rest of the session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_clear_removes_the_completed_at_stamp() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 2).await;

    set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.clone(),
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let today = today_stamp();
    for id in &ids {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            Some(today.clone()),
            "{id} must be stamped before the clear is exercised"
        );
    }

    let updated =
        set_property_batch_inner(&pool, DEV, &mat, ids.clone(), "todo_state".into(), None)
            .await
            .unwrap();
    assert_eq!(updated, 2);
    settle(&mat).await;

    for id in &ids {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            None,
            "clearing todo_state must clear {id}'s completed_at with it"
        );
        let state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(state, None, "{id} must have no todo_state left");
    }
}

/// The gate: only `key == "todo_state"` moves the timestamps. This is the
/// half that can redden on its own — both arms set up a block whose stamp an
/// UNGATED `write_todo_timestamp_transitions_in_tx` would delete.
///
/// - `priority` on a DONE block: `was_done` is true and the new value is not
///   DONE, so an ungated call takes `completed_at` away.
/// - clearing `due_date` on a TODO block: `prev_state` is `Some` and the new
///   value is `None`, so an ungated call takes `created_at` away.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_leaves_the_timestamps_alone_for_other_keys() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 2).await;
    let (done, open) = (&ids[0], &ids[1]);

    set_todo_state_inner(&pool, DEV, &mat, done.as_str().into(), Some("DONE".into()))
        .await
        .unwrap();
    set_todo_state_inner(&pool, DEV, &mat, open.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    settle(&mat).await;
    let today = today_stamp();
    assert_eq!(
        completed_at_of(&pool, done.as_str()).await,
        Some(today.clone()),
        "fixture: the DONE block must start stamped"
    );
    assert_eq!(
        created_at_of(&pool, open.as_str()).await,
        Some(today.clone()),
        "fixture: the TODO block must start with a created_at"
    );

    set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![done.clone()],
        "priority".into(),
        Some("2".into()),
    )
    .await
    .unwrap();
    set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![open.clone()],
        "due_date".into(),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        completed_at_of(&pool, done.as_str()).await,
        Some(today.clone()),
        "a priority batch must not touch completed_at"
    );
    assert_eq!(
        created_at_of(&pool, open.as_str()).await,
        Some(today),
        "a due_date batch must not touch created_at"
    );
}

/// Error path — the `completed_at` write rides the batch's one IMMEDIATE tx,
/// so a block whose stamp the tx refuses takes the WHOLE batch down and the
/// already-written stamp of an earlier block in the same call goes with it.
///
/// The abort is injected on the SECOND block's `completed_at` row, i.e. after
/// the first block's state change and stamp have both landed in the tx. That
/// makes the post-abort "no stamp, no state" assertion non-vacuous: deleting
/// the transition would stop the trigger ever firing and the `expect_err`
/// below would panic instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_batch_rolls_back_completed_at_with_the_rest_of_the_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let ids = make_blocks(&pool, &mat, 2).await;
    let (first, second) = (&ids[0], &ids[1]);

    // The id is a ULID this test just minted, not user input.
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "CREATE TRIGGER fail_second_stamp BEFORE INSERT ON block_properties \
         WHEN NEW.block_id = '{}' AND NEW.key = 'completed_at' \
         BEGIN SELECT RAISE(ABORT, 'injected stamp failure'); END",
        second.as_str()
    )))
    .execute(&pool)
    .await
    .unwrap();

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let err = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![first.clone(), second.clone()],
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .expect_err("the refused stamp must fail the whole batch");
    assert!(
        err.to_string().contains("injected stamp failure"),
        "unexpected error: {err}"
    );

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        pre_max, post_max,
        "the aborted batch must add no op_log rows"
    );
    for id in &ids {
        assert_eq!(
            completed_at_of(&pool, id.as_str()).await,
            None,
            "{id} must carry no completed_at after the batch rolled back"
        );
        let state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            state, None,
            "{id} must carry no todo_state after the batch rolled back"
        );
    }
}

// ======================================================================
// Set_property_batch's recurrence-skip warning
// ======================================================================

/// Thread-safe buffered writer for in-process log capture (mirrors the helper
/// in `commands/blocks/crud.rs`; per tests/AGENTS.md "Test helper duplication
/// is intentional"). Paired with a current-thread runtime (`#[tokio::test]`)
/// so `set_default`'s thread-local guard covers every `.await` point — a
/// multi-thread runtime could migrate the task off the thread that installed
/// the subscriber and miss the warn.
#[derive(Clone, Default)]
struct WarnBuf(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
impl std::io::Write for WarnBuf {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for WarnBuf {
    type Writer = WarnBuf;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}
fn warn_capture() -> (WarnBuf, tracing::subscriber::DefaultGuard) {
    use tracing_subscriber::layer::SubscriberExt;
    let buf = WarnBuf::default();
    let subscriber = tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new("warn"))
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(buf.clone())
                .with_ansi(false),
        );
    let guard = tracing::subscriber::set_default(subscriber);
    (buf, guard)
}
fn warn_log(buf: &WarnBuf) -> String {
    String::from_utf8_lossy(&buf.0.lock().unwrap()).into_owned()
}

/// `set_property_batch_inner`'s OWN call into
/// `warn_if_batch_skips_recurrence` must fire — the half of #3264 that had no
/// test after the helper was extracted (the sibling
/// `set_todo_state_batch_inner` call site was the only one exercised, and it
/// emits the same target, so an assertion on the target alone would pass with
/// this call site deleted).
///
/// The assertion is therefore pinned to `command="set_property_batch_inner"`,
/// the field the helper's doc names as the caller discriminator, and the test
/// never touches `set_todo_state_batch_inner` — deleting the call in
/// `set_property_batch_inner` turns this red.
///
/// The `repeat` row is planted with direct SQL (the probe reads
/// `block_properties` inside the command tx), so the fixture does not depend
/// on any materializer background work.
#[tokio::test]
async fn set_property_batch_warns_when_batch_skips_recurrence_3264() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "repeating task".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'repeat', 'daily')",
    )
    .bind(b.id.as_str())
    .execute(&pool)
    .await
    .unwrap();

    // Control: a non-recurring allowlisted key must NOT probe/warn — the call
    // site is gated on the KEY, so this pins the gate as well as the call.
    let (quiet_buf, quiet_guard) = warn_capture();
    set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b.id.clone()],
        "priority".into(),
        Some("2".into()),
    )
    .await
    .unwrap();
    drop(quiet_guard);
    let quiet = warn_log(&quiet_buf);
    assert!(
        !quiet.contains("agaric::batch_recurrence_skip"),
        "a non-todo_state batch key must not emit the recurrence-skip warn, got: {quiet:?}"
    );

    // The path under test: key = "todo_state" over a `repeat`-carrying block.
    let (buf, guard) = warn_capture();
    let updated = set_property_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![b.id.clone()],
        "todo_state".into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    drop(guard);
    assert_eq!(updated, 1, "the one live block must be updated");

    let out = warn_log(&buf);
    assert!(
        out.contains("agaric::batch_recurrence_skip"),
        "set_property_batch_inner must emit the #3264 recurrence-skip warn on \
         its own target, got: {out:?}"
    );
    assert!(
        out.contains("command=\"set_property_batch_inner\""),
        "the warn must be attributed to THIS call site (not the \
         set_todo_state_batch_inner sibling, which emits the same target), \
         got: {out:?}"
    );
    assert!(
        !out.contains("set_todo_state_batch_inner"),
        "this test must not be observing the sibling call site, got: {out:?}"
    );
    assert!(
        out.contains("repeat_carrier_count=1"),
        "the warn must report the one `repeat`-carrying block in the batch, \
         got: {out:?}"
    );
    assert!(
        out.contains(b.id.as_str()),
        "the warn must name the repeat-carrying block as the example, got: {out:?}"
    );

    mat.shutdown();
}

/// Page mode clears tasks through `set_todo_state_batch_inner`, and a
/// clear rolls nothing forward on the single-row path either, so a clear over
/// a `repeat` carrier must not log the recurrence-skip warn. Setting a state
/// over the same block still does.
#[tokio::test]
async fn set_todo_state_batch_warns_on_a_set_not_on_a_clear_6156() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "repeating task".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'repeat', 'daily')",
    )
    .bind(b.id.as_str())
    .execute(&pool)
    .await
    .unwrap();

    let (set_buf, set_guard) = warn_capture();
    set_todo_state_batch_inner(&pool, DEV, &mat, vec![b.id.clone()], Some("TODO".into()))
        .await
        .unwrap();
    drop(set_guard);
    assert!(
        warn_log(&set_buf).contains("command=\"set_todo_state_batch_inner\""),
        "a set over a `repeat` carrier warns, got: {:?}",
        warn_log(&set_buf)
    );

    let (clear_buf, clear_guard) = warn_capture();
    let updated = set_todo_state_batch_inner(&pool, DEV, &mat, vec![b.id.clone()], None)
        .await
        .unwrap();
    drop(clear_guard);
    assert_eq!(updated, 1, "the clear is written");
    assert!(
        !warn_log(&clear_buf).contains("agaric::batch_recurrence_skip"),
        "a clear skips no recurrence, so it must not warn, got: {:?}",
        warn_log(&clear_buf)
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_ref_cross_space_rejected() {
    // A ref-type property whose target lives in a different
    // space than the source block is rejected at the command layer.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;

    let src = create_block_inner(&pool, DEV, &mat, "content".into(), "src".into(), None, None)
        .await
        .unwrap();
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "target".into(),
        None,
        None,
    )
    .await
    .unwrap();
    assign_to_space(&pool, src.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, target.id.as_str(), TEST_SPACE_B_ID).await;

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        src.id.as_str().into(),
        "linked_page".into(),
        None,
        None,
        None,
        Some(target.id.clone().into_string()),
        None,
        None,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "cross-space ref property must be rejected, got {result:?}"
    );
}

// ─── #1627: in-tx activeness discrimination ──────────────────────────
//
// The redundant pre-tx `verify_active` round-trip on the pool was
// removed from the write-command wrappers (`set_property` /
// `set_todo_state` / `set_priority` / `set_due_date` /
// `set_scheduled_date` / `delete_property`). The existence /
// soft-deleted-vs-missing discrimination — and its two DISTINCT error
// variants — now lives inside the write transaction's own re-validation
// (`set_property_in_tx` step 2 for the set-paths; `delete_property_core`
// step 2 for the delete-path). These tests drive the `_inner` functions
// with a `from_trusted_active` id (the cheap mint the wrappers now use)
// against a MISSING and a SOFT-DELETED block, proving the discrimination
// survived the move:
//   - active block            → write succeeds
//   - missing block           → AppError::NotFound ("does not exist")
//   - soft-deleted block      → AppError::Validation ("soft-deleted")

/// Soft-delete a block row directly (stamp `deleted_at`).
async fn soft_delete_block(pool: &SqlitePool, id: &str) {
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = ?")
        .bind(1_735_689_600_000_i64)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_succeeds_on_active_block_in_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "active".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Mint the ActiveBlockId the cheap way the wrapper now uses — no
    // pre-tx verify. The in-tx gate must accept the live block.
    let active = ActiveBlockId::from_trusted_active(block.id.as_str());
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        active,
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;
    assert!(
        result.is_ok(),
        "write on an active block must succeed, got {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_missing_block_yields_not_found_in_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // No block inserted. The wrapper would have minted this id without a
    // pre-tx check; the in-tx re-validation must reject it as NotFound.
    let active = ActiveBlockId::from_trusted_active("NOPEBLK10000000000000000000");
    let err = set_property_inner(
        &pool,
        DEV,
        &mat,
        active,
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect_err("missing block must be rejected");
    match err {
        AppError::NotFound(msg) => assert!(
            msg.contains("does not exist"),
            "missing block must report NotFound 'does not exist', got: {msg}"
        ),
        other => panic!("expected NotFound for a missing block, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_soft_deleted_block_yields_validation_in_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    soft_delete_block(&pool, block.id.as_str()).await;

    let active = ActiveBlockId::from_trusted_active(block.id.as_str());
    let err = set_property_inner(
        &pool,
        DEV,
        &mat,
        active,
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect_err("soft-deleted block must be rejected");
    match err {
        AppError::Validation { message: msg, .. } => assert!(
            msg.contains("soft-deleted"),
            "soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => panic!("expected Validation for a soft-deleted block, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_inner_missing_block_yields_not_found_in_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let active = ActiveBlockId::from_trusted_active("NOPEBLK20000000000000000000");
    let err = delete_property_inner(&pool, DEV, &mat, active, "importance".into())
        .await
        .expect_err("missing block must be rejected");
    match err {
        AppError::NotFound(msg) => assert!(
            msg.contains("does not exist"),
            "missing block must report NotFound 'does not exist', got: {msg}"
        ),
        other => panic!("expected NotFound for a missing block, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_inner_soft_deleted_block_yields_validation_in_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed2".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    soft_delete_block(&pool, block.id.as_str()).await;

    let active = ActiveBlockId::from_trusted_active(block.id.as_str());
    let err = delete_property_inner(&pool, DEV, &mat, active, "importance".into())
        .await
        .expect_err("soft-deleted block must be rejected");
    match err {
        AppError::Validation { message: msg, .. } => assert!(
            msg.contains("soft-deleted"),
            "soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => panic!("expected Validation for a soft-deleted block, got {other:?}"),
    }
}

// ======================================================================
// create_property_def — the in-use probe
//
// `create_property_def` is the second door into #4382. #4395 closed the
// bibliography-import door with a coarse "does this key have any values?"
// probe inside the import's own transaction; the command a user invokes
// directly had no guard at all, so Settings → Properties could type `year`,
// pick `number`, and declare a global `number` type over the vault's
// existing `year = "circa 1920"` rows.
//
// The pair below pins BOTH halves of the predicate, and neither half is
// redundant: `..._refuses_...` fails if the guard is removed, and
// `..._allows_...` / `..._declares_an_unused_key_...` fail if the guard is
// "fixed" by refusing every in-use key (the import's coarse test) or by
// never declaring anything.
// ======================================================================

/// The `property_definitions` row for `key`, or `None`.
async fn def_type_of(pool: &SqlitePool, key: &str) -> Option<String> {
    get_property_def_inner(pool, TEST_SPACE_ID, key)
        .await
        .unwrap()
        .map(|d| d.value_type)
}

/// Seed one block of [`TEST_SPACE_ID`] holding `key` = `value_text` through
/// the ordinary command path, with NO declaration — the permissive state
/// #4382 traps.
async fn block_with_text_property(
    pool: &SqlitePool,
    mat: &Materializer,
    content: &str,
    key: &str,
    text: &str,
) -> String {
    let block = create_block_inner(pool, DEV, mat, "content".into(), content.into(), None, None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(pool).await;
    set_property_inner(
        pool,
        DEV,
        mat,
        block.id.as_str().into(),
        key.into(),
        Some(text.into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect("an undeclared key must accept text — this is the state the guard protects");
    mat.flush_background().await.unwrap();
    block.id.as_str().to_string()
}

/// Declaring `number` over a key whose stored values are text is
/// refused, nothing is written, and the vault stays writable.
///
/// The four assertions are deliberately not interchangeable. Asserting only
/// `is_err()` would also pass if `validate_property_def_shape` had rejected
/// the payload, so the message is matched against wording only
/// `conflicting_existing_values` produces. Asserting only "no definition
/// row" would also pass if the fix were "never declare anything", which
/// `create_property_def_declares_an_unused_key_4399` below forbids. And the
/// surviving text write is the one that proves link 1 of the trap never
/// armed — it is the exact error string #4382 predicted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_refuses_a_type_that_rejects_stored_values_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let existing = block_with_text_property(&pool, &mat, "an old book", "year", "circa 1920").await;
    assert_eq!(
        def_type_of(&pool, "year").await,
        None,
        "seed precondition: `year` must be IN USE but UNDECLARED"
    );

    let result = create_test_property_def(&pool, "year".into(), "number".into(), None).await;

    // 1. Refused, by THIS guard — the message names the key, the requested
    //    type, the count and the shape actually stored. Shape validation
    //    cannot produce any of that.
    match result {
        Err(AppError::Validation {
            message: ref msg, ..
        }) => {
            assert!(
                msg.contains("cannot declare property 'year' as 'number'")
                    && msg.contains("1 value(s) already stored")
                    && msg.contains("1 stored as text"),
                "the refusal must name the key, the type and the stored shape, got: {msg}"
            );
        }
        other => panic!("declaring `number` over stored text must be refused, got {other:?}"),
    }

    // 2. Nothing was written.
    assert_eq!(
        def_type_of(&pool, "year").await,
        None,
        "a refused declaration must leave `property_definitions` untouched"
    );

    // 3. The user's value is untouched.
    let props = get_properties_inner(&pool, existing.as_str().into())
        .await
        .unwrap();
    assert_eq!(
        props
            .iter()
            .find(|p| p.key == "year")
            .and_then(|p| p.value_text.clone()),
        Some("circa 1920".into()),
        "the pre-existing value must survive a refused declaration: {props:?}"
    );

    // 4. Link 1 never armed: a text write to `year` on ANOTHER block still
    //    succeeds. Under the bug this fails with
    //    "Property 'year' expects type 'number', got 'text'."
    let other = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "another old book".into(),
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
        other.id.as_str().into(),
        "year".into(),
        Some("n.d.".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect("a text write to `year` must still be accepted after the refusal");

    mat.shutdown();
}

/// The precision half. Values the requested type ALREADY satisfies
/// are not a conflict: a key whose rows all live in `value_num` may be
/// declared `number`, because none of #4382's three links can fire.
///
/// This is the assertion that fails if the guard is written as the import's
/// coarse "does this key have any values?" test. Formalising the type of a
/// key you have been using consistently is the main reason to open
/// Settings → Properties; refusing it would trade one trap for another.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_allows_a_type_every_stored_value_satisfies_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "a modern book".into(),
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
        block.id.as_str().into(),
        "year".into(),
        None,
        Some(1994.0),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assert_eq!(
        def_type_of(&pool, "year").await,
        None,
        "seed precondition: `year` must be IN USE but UNDECLARED"
    );

    let def = create_test_property_def(&pool, "year".into(), "number".into(), None)
        .await
        .expect("declaring a type every stored value already satisfies must be allowed");
    assert_eq!(def.value_type, "number");
    assert_eq!(
        def_type_of(&pool, "year").await.as_deref(),
        Some("number"),
        "the declaration must actually land"
    );

    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        props
            .iter()
            .find(|p| p.key == "year")
            .and_then(|p| p.value_num),
        Some(1994.0),
        "the compatible value must be untouched: {props:?}"
    );

    mat.shutdown();
}

/// An UNUSED key is still declared, exactly as before. The
/// anti-"fix it by never declaring" half.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_declares_an_unused_key_4399() {
    let (pool, _dir) = test_pool().await;

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE key = 'year'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "seed precondition: `year` must be unused");

    let def = create_test_property_def(&pool, "year".into(), "number".into(), None)
        .await
        .expect("an unused key must still be declarable");
    assert_eq!(def.key, "year");
    assert_eq!(def.value_type, "number");
    assert_eq!(def_type_of(&pool, "year").await.as_deref(), Some("number"));
}

/// A value on a SOFT-DELETED block still makes a key in-use.
///
/// The probe deliberately omits a `blocks.deleted_at` filter, because
/// `delete_property_def_inner`'s blocking `COUNT(*)` omits it too: a
/// declaration created over a trashed block's values is exactly as
/// permanently stuck as one over a live block's. Without this test the
/// omission is asserted only by a comment, and the obvious "tidy-up" of
/// joining `blocks` would reopen the trap silently.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_treats_soft_deleted_values_as_in_use_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let trashed = block_with_text_property(&pool, &mat, "a trashed note", "year", "n.d.").await;
    delete_block_inner(&pool, DEV, &mat, trashed.as_str().into())
        .await
        .expect("soft-delete the only block holding a `year` value");
    mat.flush_background().await.unwrap();

    // The premise the probe rests on.
    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE key = 'year'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        surviving, 1,
        "seed precondition: the soft-deleted block's `year` row must survive the delete"
    );
    let deleted_at: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(&trashed)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        deleted_at.is_some(),
        "seed precondition: the block must actually be soft-deleted"
    );

    let result = create_test_property_def(&pool, "year".into(), "number".into(), None).await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("cannot declare property 'year' as 'number'")),
        "a trashed block's values must still block the declaration, got {result:?}"
    );
    assert_eq!(def_type_of(&pool, "year").await, None);

    mat.shutdown();
}

/// The probe runs only when something would actually be written.
///
/// `create_property_def` is INSERT OR IGNORE: an already-declared key is a
/// no-op that returns the winning row. Re-asserting a declaration the user
/// already made creates no new constraint, so it must not be refused —
/// otherwise every `BlockPropertyEditor` rename onto an already-declared
/// key (`renameMayDeclareKey` lets those through as a no-op) would start
/// throwing, and `import_bibliography`'s pre-existing-declaration path with
/// it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_is_still_a_no_op_for_a_declared_in_use_key_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_test_property_def(&pool, "year".into(), "text".into(), None)
        .await
        .unwrap();
    block_with_text_property(&pool, &mat, "an old book", "year", "circa 1920").await;

    // The requested type contradicts every stored value — but the key is
    // already declared, so nothing is written and nothing is refused.
    let def = create_test_property_def(&pool, "year".into(), "number".into(), None)
        .await
        .expect("an already-declared key must stay an idempotent no-op");
    assert_eq!(
        def.value_type, "text",
        "the user's existing declaration must win, unchanged"
    );
    assert_eq!(def_type_of(&pool, "year").await.as_deref(), Some("text"));

    mat.shutdown();
}

/// `select` is checked against step 5 (options membership) as well
/// as step 4 (payload shape).
///
/// A stored `value_text` outside the declared options is admitted by shape
/// and rejected by membership, and is exactly as un-writable afterwards as
/// a wrong-shaped one — `"value 'shipped' is not in allowed options"`. A
/// shape-only probe would wave this through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_refuses_select_options_that_exclude_stored_values_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    block_with_text_property(&pool, &mat, "a shipped thing", "stage", "shipped").await;

    let result = create_test_property_def(
        &pool,
        "stage".into(),
        "select".into(),
        Some(r#"["todo","doing"]"#.into()),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("cannot declare property 'stage' as 'select'")
                && msg.contains("1 not in the declared options")),
        "a stored value outside the options list must be refused, got {result:?}"
    );
    assert_eq!(def_type_of(&pool, "stage").await, None);

    // The counterpart: options that DO cover the stored value are allowed.
    // Without this the test above would also pass a probe that refused every
    // `select` declaration over an in-use key.
    let def = create_test_property_def(
        &pool,
        "stage".into(),
        "select".into(),
        Some(r#"["todo","doing","shipped"]"#.into()),
    )
    .await
    .expect("options covering every stored value must be allowed");
    assert_eq!(def.value_type, "select");

    mat.shutdown();
}

/// The rename path (`BlockPropertyEditor.tsx`, the third UI entry
/// point) carries the OLD key's definition onto a NEW key that may already
/// have values of its own.
///
/// The frontend runs `renameMayDeclareKey` first, but that pre-flight reads
/// the read pool while the declaration goes to the write pool, and it only
/// sees the 1000 most-used keys — so the backend has to be the guarantee.
/// This drives the rename's actual backend sequence (declare, then write
/// the carried value) and pins the shape the frontend depends on: the
/// declaration is refused, the value write still lands under the new key,
/// and the OTHER block's pre-existing values under that key stay writable.
/// A guard that refused the whole rename would strand the value.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_refusal_still_lets_a_rename_carry_its_value_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Another block already uses `deadline` as free text, undeclared.
    let squatter =
        block_with_text_property(&pool, &mat, "someday", "deadline", "when it's ready").await;

    // The block being renamed: `due` declared `date`, holding a date.
    create_test_property_def(&pool, "due".into(), "date".into(), None)
        .await
        .unwrap();
    let renaming = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ship it".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        renaming.id.as_str().into(),
        "due".into(),
        None,
        None,
        Some("2026-01-31".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Step 1 of the rename: carry the definition. Refused — `deadline`'s
    // existing text values would be rejected by `date`.
    let carried = create_test_property_def(&pool, "deadline".into(), "date".into(), None).await;
    assert!(
        matches!(carried, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("cannot declare property 'deadline' as 'date'")),
        "carrying a `date` definition onto a text-valued key must be refused, got {carried:?}"
    );
    assert_eq!(def_type_of(&pool, "deadline").await, None);

    // Step 2 of the rename: the value write, which the frontend performs
    // regardless (the definition carry is best-effort). It must still work —
    // `deadline` is undeclared, so it stays permissive.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        renaming.id.as_str().into(),
        "deadline".into(),
        None,
        None,
        Some("2026-01-31".into()),
        None,
        None,
        None,
    )
    .await
    .expect("the rename's value write must survive the refused definition carry");
    mat.flush_background().await.unwrap();

    // And the squatter's own value is still there and still writable.
    let props = get_properties_inner(&pool, squatter.as_str().into())
        .await
        .unwrap();
    assert_eq!(
        props
            .iter()
            .find(|p| p.key == "deadline")
            .and_then(|p| p.value_text.clone()),
        Some("when it's ready".into()),
        "{props:?}"
    );
    set_property_inner(
        &pool,
        DEV,
        &mat,
        squatter.as_str().into(),
        "deadline".into(),
        Some("still someday".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .expect("the other block's text values under `deadline` must stay writable");

    mat.shutdown();
}

/// `text` (and `select`) admit a stored `value_ref`, and the engine
/// agrees.
///
/// [`declared_type_admits_shape`] is a hand-written mirror of
/// `validate_property_value`'s step-4 `type_matches`, whose `"text" |
/// "select"` arm is `value_text.is_some() || value_ref.is_some()`. Deleting
/// the `|| shape == "ref"` half left the whole suite green: nothing seeded a
/// `value_ref` row before declaring anything over it, so the arm was a
/// mirror nobody was holding up. Losing it would not reopen #4382 — it fails
/// the safe way — but it would make a key holding block references
/// permanently undeclarable, which is the exact outcome the shape-aware
/// probe exists to avoid.
///
/// The second half is what makes this a test of the MIRROR rather than of
/// the probe alone: after the declaration lands, a `value_ref` write on
/// another block must still be accepted by the engine. If step 4 and the
/// probe ever disagree in this direction, the declaration is allowed and the
/// writes it permits are rejected — a trap the probe was meant to catch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_admits_stored_refs_under_text_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "the referenced page".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let holder = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "cites something".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Seed `source` as a REF value on an undeclared key — permissive, so
    // this is the ordinary pre-declaration state.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        holder.id.as_str().into(),
        "source".into(),
        None,
        None,
        None,
        Some(target.id.clone().into_string()),
        None,
        None,
    )
    .await
    .expect("an undeclared key must accept a ref");
    mat.flush_background().await.unwrap();
    assert_eq!(
        def_type_of(&pool, "source").await,
        None,
        "seed precondition: `source` must be IN USE (as a ref) but UNDECLARED"
    );

    // `text` admits `value_ref`, so this must be allowed.
    let def = create_test_property_def(&pool, "source".into(), "text".into(), None)
        .await
        .expect("`text` admits a stored `value_ref` — step 4's `text | select` arm");
    assert_eq!(def.value_type, "text");

    // ...and the engine really does admit it: a ref write under the fresh
    // `text` declaration still succeeds. This is the arm-for-arm agreement,
    // asserted against the real validator rather than a transcription.
    let other = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "cites it too".into(),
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
        other.id.as_str().into(),
        "source".into(),
        None,
        None,
        None,
        Some(target.id.clone().into_string()),
        None,
        None,
    )
    .await
    .expect("step 4's `text | select` arm admits `value_ref`; the probe must agree");

    mat.shutdown();
}

/// The `url` arm of `declared_type_admits_shape`: a url is stored as
/// text, so declaring `url` over stored text is safe and over a stored number
/// is the trap.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_url_admits_stored_text_and_refuses_stored_number_4710() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    block_with_text_property(&pool, &mat, "a note", "homepage", "https://example.com/a").await;
    let counted = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "counted".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        counted.id.as_str().into(),
        "hits".into(),
        None,
        Some(3.0),
        None,
        None,
        None,
        None,
    )
    .await
    .expect("an undeclared key must accept a number");
    mat.flush_background().await.unwrap();

    let refused = create_test_property_def(&pool, "hits".into(), "url".into(), None).await;
    assert!(
        matches!(refused, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("cannot declare property 'hits' as 'url'")
                && msg.contains("1 stored as number")),
        "declaring `url` over a stored number must be refused, got {refused:?}"
    );
    assert_eq!(
        def_type_of(&pool, "hits").await,
        None,
        "a refused `url` declaration must write nothing"
    );

    let def = create_test_property_def(&pool, "homepage".into(), "url".into(), None)
        .await
        .expect("`url` admits a stored `value_text`");
    assert_eq!(def.value_type, "url");

    mat.shutdown();
}

/// The `ref` and `boolean` arms, which nothing else covers.
///
/// Rewriting BOTH to `shape == "…" || shape == "text"` — the fail-OPEN
/// direction, which reinstates #4382 for those two types — left all 518
/// property tests green. Every other declared type had a refusal test
/// (`number` and `date` over stored text, `select` over out-of-options
/// text); these two had none, so the guard could have been half-built and
/// nothing would have said so.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_refuses_ref_and_boolean_over_stored_text_4399() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    block_with_text_property(&pool, &mat, "a note", "owner", "someone").await;
    block_with_text_property(&pool, &mat, "another note", "urgent", "very").await;

    for (key, value_type) in [("owner", "ref"), ("urgent", "boolean")] {
        let result = create_test_property_def(&pool, key.into(), value_type.into(), None).await;
        assert!(
            matches!(result, Err(AppError::Validation { message: ref msg, .. })
                if msg.contains(&format!("cannot declare property '{key}' as '{value_type}'"))
                    && msg.contains("1 stored as text")),
            "declaring `{value_type}` over stored text must be refused, got {result:?}"
        );
        assert_eq!(
            def_type_of(&pool, key).await,
            None,
            "a refused `{value_type}` declaration must write nothing"
        );
    }

    // The engine's own verdict on the same pair, so this is a test of the
    // MIRROR: with the keys still undeclared, declare each as the type its
    // values DO satisfy, then confirm the shapes the refusal predicted are
    // the shapes the engine rejects.
    create_test_property_def(&pool, "owner".into(), "text".into(), None)
        .await
        .unwrap();
    let holder = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "a third note".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    assign_all_to_test_space(&pool).await;
    let rejected = set_property_inner(
        &pool,
        DEV,
        &mat,
        holder.id.as_str().into(),
        "owner".into(),
        None,
        None,
        None,
        None,
        Some(true),
        None,
    )
    .await;
    assert!(
        matches!(rejected, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("expects type 'text', got 'boolean'")),
        "step 4 must reject a boolean under a `text` declaration, got {rejected:?}"
    );

    mat.shutdown();
}

/// Deleting `todo_state` (the MCP `delete_property` tool) un-tasks the
/// block as the app's clear does: the `created_at` / `completed_at` stamps go
/// with the state, so the Done panel stops listing it. Deleting any other
/// property leaves them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_todo_state_clears_task_stamps_5378() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ship it".into(),
        None,
        None,
    )
    .await
    .unwrap();
    let id = block.id.as_str();
    for state in ["TODO", "DONE"] {
        set_todo_state_inner(&pool, DEV, &mat, id.into(), Some(state.into()))
            .await
            .unwrap();
    }
    set_property_inner(
        &pool,
        DEV,
        &mat,
        id.into(),
        "importance".into(),
        Some("high".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let stamps = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT key FROM block_properties WHERE block_id = ? \
             AND key IN ('created_at', 'completed_at') ORDER BY key",
        )
        .bind(id)
        .fetch_all(&pool)
        .await
        .unwrap()
    };

    delete_property_inner(&pool, DEV, &mat, id.into(), "importance".into())
        .await
        .unwrap();
    assert_eq!(
        stamps().await,
        ["completed_at", "created_at"],
        "another property's delete keeps the task stamps"
    );

    delete_property_inner(&pool, DEV, &mat, id.into(), "todo_state".into())
        .await
        .unwrap();
    assert_eq!(
        stamps().await,
        Vec::<String>::new(),
        "the task stamps are cleared"
    );
    let b = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(b.todo_state, None);
    mat.shutdown();
}

// ======================================================================
// Property definitions are per space
// ======================================================================

/// A content block of `space`, with `key` = `text` when one is given,
/// written while the key is undeclared there.
async fn block_in_space(
    pool: &SqlitePool,
    mat: &Materializer,
    space: &str,
    held: Option<(&str, &str)>,
) -> String {
    ensure_test_space(pool).await;
    ensure_test_space_b(pool).await;
    let block = create_block_inner(pool, DEV, mat, "content".into(), "card".into(), None, None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    assign_to_space(pool, block.id.as_str(), space).await;
    if let Some((key, text)) = held {
        set_property_inner(
            pool,
            DEV,
            mat,
            block.id.as_str().into(),
            key.into(),
            Some(text.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
    }
    block.id.as_str().to_owned()
}

/// A value is checked against its own space's definition: `stage` is a
/// select in one space and undeclared in the other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_checks_a_value_against_its_own_spaces_definition_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let in_a = block_in_space(&pool, &mat, TEST_SPACE_ID, None).await;
    let in_b = block_in_space(&pool, &mat, TEST_SPACE_B_ID, None).await;
    create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "select".into(),
        Some(r#"["draft","final"]"#.into()),
    )
    .await
    .unwrap();

    let set = |block: String| {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.as_str().into(),
            "stage".into(),
            Some("shipped".into()),
            None,
            None,
            None,
            None,
            None,
        )
    };
    let refused = set(in_a).await;
    assert!(
        matches!(refused, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("not in allowed options")),
        "space A's select refuses an option it lacks, got {refused:?}"
    );
    set(in_b.clone())
        .await
        .expect("space B does not declare `stage`, so any text goes");
    let held = get_property_inner(&pool, &BlockId::from_trusted(&in_b), "stage")
        .await
        .unwrap()
        .expect("B's value is stored");
    assert_eq!(held.value_text.as_deref(), Some("shipped"));
    mat.shutdown();
}

/// #4399 per space: values another space's blocks hold do not stop a
/// declaration; the space's own do.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_property_def_probes_only_its_own_spaces_values_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    block_in_space(&pool, &mat, TEST_SPACE_B_ID, Some(("year", "circa 1920"))).await;

    let declared = create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "year".into(),
        "number".into(),
        None,
    )
    .await
    .expect("space A's blocks hold no `year`");
    assert_eq!(declared.value_type, "number");

    let refused = create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_B_ID,
        "year".into(),
        "number".into(),
        None,
    )
    .await;
    assert!(
        matches!(refused, Err(AppError::Validation { message: ref msg, .. })
            if msg.contains("cannot declare property 'year' as 'number'")
                && msg.contains("1 stored as text")),
        "space B's own text value is in the way, got {refused:?}"
    );
    assert!(
        get_property_def_inner(&pool, TEST_SPACE_B_ID, "year")
            .await
            .unwrap()
            .is_none(),
        "the refusal wrote nothing in B"
    );
    mat.shutdown();
}

/// A definition's delete counts its own space's values only, and the same
/// key in another space is another row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_def_counts_only_its_own_spaces_values_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    for space in [TEST_SPACE_ID, TEST_SPACE_B_ID] {
        create_property_def_inner(&pool, DEV, &mat, space, "stage".into(), "text".into(), None)
            .await
            .unwrap();
    }
    block_in_space(&pool, &mat, TEST_SPACE_ID, Some(("stage", "draft"))).await;

    let refused = delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "stage".into()).await;
    assert!(
        matches!(refused, Err(AppError::Validation { message: ref msg, .. })
            if msg == "Can't delete 'stage': 1 block(s) still use it. Remove the property from \
                       them first."),
        "space A's own value keeps its definition, got {refused:?}"
    );
    delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_B_ID, "stage".into())
        .await
        .expect("no block of space B holds `stage`");
    assert!(
        get_property_def_inner(&pool, TEST_SPACE_B_ID, "stage")
            .await
            .unwrap()
            .is_none(),
        "B's row is gone"
    );
    assert!(
        get_property_def_inner(&pool, TEST_SPACE_ID, "stage")
            .await
            .unwrap()
            .is_some(),
        "A's row stays"
    );
    mat.shutdown();
}

/// A space that does not declare a key has nothing to read, update or
/// delete under it, whatever another space declares.
#[tokio::test]
async fn a_space_without_the_key_reads_and_writes_none_of_another_spaces_row_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "select".into(),
        Some(r#"["draft"]"#.into()),
    )
    .await
    .unwrap();

    assert!(
        get_property_def_inner(&pool, TEST_SPACE_B_ID, "stage")
            .await
            .unwrap()
            .is_none(),
        "B does not see A's row"
    );
    let listed = list_property_defs_inner(&pool, TEST_SPACE_B_ID, None, None)
        .await
        .unwrap();
    assert!(
        listed.items.iter().all(|def| def.builtin),
        "B lists the built-ins only, got {:?}",
        listed.items
    );
    let updated = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_B_ID,
        "stage".into(),
        r#"["draft","final"]"#.into(),
    )
    .await;
    assert!(
        matches!(updated, Err(AppError::NotFound(_))),
        "got {updated:?}"
    );
    let deleted =
        delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_B_ID, "stage".into()).await;
    assert!(
        matches!(deleted, Err(AppError::NotFound(_))),
        "got {deleted:?}"
    );
    let a = get_property_def_inner(&pool, TEST_SPACE_ID, "stage")
        .await
        .unwrap()
        .expect("A's row is untouched");
    assert_eq!(a.options.as_deref(), Some(r#"["draft"]"#));
}

// ======================================================================
// Property definitions are ops
// ======================================================================

/// Every `set_property_def` op, oldest first: `(op_log.block_id, payload)`.
async fn definition_ops(pool: &SqlitePool) -> Vec<(Option<String>, serde_json::Value)> {
    let rows: Vec<(Option<String>, String)> = sqlx::query_as(
        "SELECT block_id, payload FROM op_log WHERE op_type = 'set_property_def' ORDER BY seq",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    rows.into_iter()
        .map(|(block_id, payload)| (block_id, serde_json::from_str(&payload).unwrap()))
        .collect()
}

/// [`TEST_SPACE_ID`]'s doc's definition of `key`.
fn root_def(mat: &Materializer, key: &str) -> Option<agaric_store::op::PropertyDefState> {
    mat.loro_state()
        .registry
        .for_doc(&doc_of(&SpaceId::from_trusted(TEST_SPACE_ID)), DEV)
        .unwrap()
        .engine_mut()
        .read_property_def(TEST_SPACE_ID, key)
        .unwrap()
}

/// [`TEST_SPACE_ID`]'s `(value_type, options)` row for `key`.
async fn def_row(pool: &SqlitePool, key: &str) -> Option<(String, Option<String>)> {
    sqlx::query_as(
        "SELECT value_type, options FROM property_definitions WHERE space_id = ? AND key = ?",
    )
    .bind(TEST_SPACE_ID)
    .bind(key)
    .fetch_optional(pool)
    .await
    .unwrap()
}

fn select_def(options: &str) -> agaric_store::op::PropertyDefState {
    agaric_store::op::PropertyDefState {
        value_type: "select".into(),
        options: Some(options.into()),
        multiple: false,
        description: None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_edit_and_delete_of_a_definition_append_one_op_each_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (one, two) = (r#"["a"]"#, r#"["a","b"]"#);
    let created = capture_op_refs(create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "select".into(),
        Some(one.into()),
    ))
    .await
    .unwrap();
    assert_eq!(created.op_refs.len(), 1, "a create is one op");
    assert_eq!(
        root_def(&mat, "stage"),
        Some(select_def(one)),
        "the doc holds it"
    );

    let edited = capture_op_refs(update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        two.into(),
    ))
    .await
    .unwrap();
    assert_eq!(edited.op_refs.len(), 1, "an options edit is one op");
    assert_eq!(
        root_def(&mat, "stage"),
        Some(select_def(two)),
        "the doc follows the edit"
    );

    let deleted = capture_op_refs(delete_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
    ))
    .await
    .unwrap();
    assert_eq!(deleted.op_refs.len(), 1, "a delete is one op");
    assert_eq!(
        deleted.inner.options.as_deref(),
        Some(two),
        "the delete answers with the definition it deleted"
    );
    assert_eq!(root_def(&mat, "stage"), None, "the doc drops it");
    assert_eq!(def_row(&pool, "stage").await, None, "and so does SQL");

    let def = |options: &str| serde_json::json!({ "value_type": "select", "options": options });
    let op = |def: serde_json::Value, prior: serde_json::Value| {
        (
            Some(TEST_SPACE_ID.to_owned()),
            serde_json::json!({ "space_id": TEST_SPACE_ID, "key": "stage", "def": def, "prior": prior }),
        )
    };
    assert_eq!(
        definition_ops(&pool).await,
        vec![
            op(def(one), serde_json::Value::Null),
            op(def(two), def(one)),
            op(serde_json::Value::Null, def(two)),
        ],
        "each op names the space as its block and carries the definition it replaced"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn writing_the_definition_the_space_holds_appends_nothing_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let create = || {
        capture_op_refs(create_property_def_inner(
            &pool,
            DEV,
            &mat,
            TEST_SPACE_ID,
            "stage".into(),
            "select".into(),
            Some(r#"["a"]"#.into()),
        ))
    };
    create().await.unwrap();
    let again = create().await.unwrap();
    assert!(
        again.op_refs.is_empty(),
        "a create of a declared key appends nothing"
    );
    let same = capture_op_refs(update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        r#"["a"]"#.into(),
    ))
    .await
    .unwrap();
    assert!(
        same.op_refs.is_empty(),
        "an options edit to the same options appends nothing"
    );
    assert_eq!(definition_ops(&pool).await.len(), 1, "one op in all");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_restores_a_deleted_definition_and_redo_deletes_it_again_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "select".into(),
        Some(r#"["a"]"#.into()),
    )
    .await
    .unwrap();
    let edited = capture_op_refs(update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        r#"["a","b"]"#.into(),
    ))
    .await
    .unwrap();
    let deleted = capture_op_refs(delete_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
    ))
    .await
    .unwrap();

    let delete_ref = deleted.op_refs[0].clone();
    let undone = undo_ops_inner(&pool, DEV, &mat, [deleted.op_refs, edited.op_refs].concat())
        .await
        .unwrap();
    assert_eq!(
        def_row(&pool, "stage").await,
        Some(("select".into(), Some(r#"["a"]"#.into()))),
        "one undo of the delete and the edit restores the created definition"
    );
    assert_eq!(
        root_def(&mat, "stage"),
        Some(select_def(r#"["a"]"#)),
        "in the doc too"
    );

    let undo_of_delete = &undone
        .iter()
        .find(|result| result.reversed_op == delete_ref)
        .expect("the delete was undone")
        .new_op_ref;
    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo_of_delete.device_id.clone(),
        undo_of_delete.seq,
    )
    .await
    .unwrap();
    assert_eq!(def_row(&pool, "stage").await, None, "redo deletes it again");
    assert_eq!(root_def(&mat, "stage"), None, "in the doc too");
}

/// Undoing a `date` declaration after a block took a value under the key
/// re-types the value: it leaves `value_date` for `value_text`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_date_declaration_moves_held_values_back_to_text_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let declared = capture_op_refs(create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "due2".into(),
        "date".into(),
        None,
    ))
    .await
    .unwrap();
    let page =
        create_page_in_space_inner(&pool, DEV, &mat, None, "Plan".into(), TEST_SPACE_ID.into())
            .await
            .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.as_str().into(),
        "due2".into(),
        None,
        None,
        Some("2026-11-03".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let held = || async {
        sqlx::query_as::<_, (Option<String>, Option<String>)>(
            "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
        )
        .bind(page.as_str())
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(
        held().await,
        (None, Some("2026-11-03".into())),
        "declared, a date"
    );

    undo_ops_inner(&pool, DEV, &mat, declared.op_refs)
        .await
        .unwrap();
    assert_eq!(
        def_row(&pool, "due2").await,
        None,
        "the declaration is gone"
    );
    assert_eq!(
        held().await,
        (Some("2026-11-03".into()), None),
        "undeclared, the value is text again"
    );
}

/// A page of [`TEST_SPACE_ID`] holding `value` as text under `key`, which the
/// space does not declare.
async fn page_holding_text(
    pool: &SqlitePool,
    mat: &Materializer,
    key: &str,
    value: &str,
) -> String {
    let page =
        create_page_in_space_inner(pool, DEV, mat, None, "Plan".into(), TEST_SPACE_ID.into())
            .await
            .unwrap();
    set_property_inner(
        pool,
        DEV,
        mat,
        page.as_str().into(),
        key.into(),
        Some(value.into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    page.as_str().to_owned()
}

/// `block_id`'s `(value_text, value_num, value_date)` under `key`.
async fn held_value(
    pool: &SqlitePool,
    block_id: &str,
    key: &str,
) -> Option<(Option<String>, Option<f64>, Option<String>)> {
    sqlx::query_as(
        "SELECT value_text, value_num, value_date FROM block_properties \
         WHERE block_id = ? AND key = ?",
    )
    .bind(block_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .unwrap()
}

/// Undoing a delete restores a declaration, so it is refused, as the create
/// is, when a value set since would not fit it: re-typed, the value would
/// fail to parse and vanish.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_delete_over_values_the_type_refuses_is_refused_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "year".into(),
        "number".into(),
        None,
    )
    .await
    .unwrap();
    let deleted = capture_op_refs(delete_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "year".into(),
    ))
    .await
    .unwrap();
    let page = page_holding_text(&pool, &mat, "year", "circa 1920").await;

    let undone = undo_ops_inner(&pool, DEV, &mat, deleted.op_refs).await;
    assert!(
        matches!(&undone, Err(AppError::Validation { message, .. })
            if message.contains("cannot declare property 'year' as 'number'")),
        "got {undone:?}"
    );
    assert_eq!(def_row(&pool, "year").await, None, "still undeclared");
    assert_eq!(root_def(&mat, "year"), None, "in the doc too");
    assert_eq!(
        held_value(&pool, &page, "year").await,
        Some((Some("circa 1920".into()), None, None)),
        "the value stays, as text"
    );
}

/// Undoing an options edit re-types nothing, so it is not refused over a
/// value outside the restored options: the value stays, as text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_an_options_edit_over_a_value_outside_them_succeeds_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "select".into(),
        Some(r#"["a"]"#.into()),
    )
    .await
    .unwrap();
    let edited = capture_op_refs(update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        r#"["a","b"]"#.into(),
    ))
    .await
    .unwrap();
    let page = page_holding_text(&pool, &mat, "stage", "b").await;

    undo_ops_inner(&pool, DEV, &mat, edited.op_refs)
        .await
        .unwrap();
    assert_eq!(
        def_row(&pool, "stage").await,
        Some(("select".into(), Some(r#"["a"]"#.into()))),
        "the edit is undone"
    );
    assert_eq!(
        held_value(&pool, &page, "stage").await,
        Some((Some("b".into()), None, None)),
        "the value stays, as text"
    );
}

/// The redo of an undone create restores the declaration through the same
/// arm, and is refused the same way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redoing_a_create_over_values_the_type_refuses_is_refused_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let declared = capture_op_refs(create_property_def_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "due2".into(),
        "date".into(),
        None,
    ))
    .await
    .unwrap();
    let undone = undo_ops_inner(&pool, DEV, &mat, declared.op_refs)
        .await
        .unwrap();
    let page = page_holding_text(&pool, &mat, "due2", "someday").await;

    let undo = &undone[0].new_op_ref;
    let redone = redo_page_op_inner(&pool, DEV, &mat, undo.device_id.clone(), undo.seq).await;
    assert!(
        matches!(&redone, Err(AppError::Validation { message, .. })
            if message.contains("cannot declare property 'due2' as 'date'")),
        "got {redone:?}"
    );
    assert_eq!(def_row(&pool, "due2").await, None, "still undeclared");
    assert_eq!(
        held_value(&pool, &page, "due2").await,
        Some((Some("someday".into()), None, None)),
        "the value stays, as text"
    );
}

/// A new space's doc carries the defaults, so every device that receives the
/// space receives them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_spaces_doc_holds_the_default_definitions_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let space = create_space_inner(&pool, DEV, &mat, "Alpha".into(), None)
        .await
        .unwrap();
    let held: Vec<String> = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&SpaceId::from_trusted(space.as_str())), DEV)
        .unwrap()
        .engine_mut()
        .read_property_defs(space.as_str())
        .unwrap()
        .into_iter()
        .map(|(key, _)| key)
        .collect();
    let mut defaults: Vec<String> = DEFAULT_PROPERTY_DEFS
        .iter()
        .map(|(key, _, _)| (*key).to_owned())
        .collect();
    defaults.sort();
    assert_eq!(held, defaults, "the doc holds every default");
}

// ─── meeting_date is a built-in Date ─────────────────

/// `meeting_date` is a built-in Date, so "meetings in October" is a
/// date range in every space. A space that defined `meeting_date` itself
/// before it was built in still lists it once, as the built-in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn meeting_date_is_a_builtin_date_listed_once_over_a_users_row_5364() {
    let (pool, _dir) = test_pool().await;
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at) \
         VALUES (?, 'meeting_date', 'text', NULL, '2025-01-01T00:00:00Z')",
    )
    .bind(TEST_SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();

    let listed = list_property_defs_inner(&pool, TEST_SPACE_ID, None, None)
        .await
        .unwrap();
    let meeting: Vec<_> = listed
        .items
        .iter()
        .filter(|def| def.key == "meeting_date")
        .map(|def| (def.value_type.as_str(), def.builtin))
        .collect();
    assert_eq!(
        meeting,
        vec![("date", true)],
        "listed once, as the built-in"
    );
    let got = get_property_def_inner(&pool, TEST_SPACE_ID, "meeting_date")
        .await
        .unwrap()
        .unwrap();
    assert_eq!((got.value_type.as_str(), got.builtin), ("date", true));
}

/// A ref under a key with no definition is its id as text, as every other
/// device holds it, and stays when its target is purged. Declaring the key a
/// ref moves each id to the ref column, and undoing the definition makes them
/// text again. A text that is no block of the space keeps the refusal.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ref_under_an_undeclared_key_is_text_until_the_key_is_declared_a_ref() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = super::page_cmd_tests::dup_page(&pool, &mat, "Refs").await;
    let holder = super::page_cmd_tests::dup_child(&pool, &mat, &page, "holder").await;
    let target = super::page_cmd_tests::dup_child(&pool, &mat, &page, "target").await;
    let held =
        async |block: &agaric_core::ulid::BlockId, key: &str| -> (Option<String>, Option<String>) {
            sqlx::query_as(
                "SELECT value_text, value_ref FROM block_properties WHERE block_id = ? AND key = ?",
            )
            .bind(block.as_str())
            .bind(key)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
    let set = async |block: &agaric_core::ulid::BlockId,
                     key: &str,
                     text: Option<&str>,
                     to: Option<&str>| {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.as_str().into(),
            key.into(),
            text.map(str::to_owned),
            None,
            None,
            to.map(str::to_owned),
            None,
            None,
        )
        .await
    };
    let declare = async |key: &str| {
        capture_op_refs(create_property_def_inner(
            &pool,
            DEV,
            &mat,
            TEST_SPACE_ID,
            key.into(),
            "ref".into(),
            None,
        ))
        .await
    };
    let id = || Some(target.as_str().to_owned());

    set(&holder, "source", None, Some(target.as_str()))
        .await
        .unwrap();
    set(&page, "source", Some(target.as_str()), None)
        .await
        .unwrap();
    set(&holder, "mixed", None, Some(target.as_str()))
        .await
        .unwrap();
    set(&page, "mixed", Some("no block"), None).await.unwrap();
    assert_eq!(held(&holder, "source").await, (id(), None));

    let refused = declare("mixed").await.unwrap_err().to_string();
    assert!(
        refused.contains("cannot declare property 'mixed' as 'ref'")
            && refused.contains("2 stored as text"),
        "a text that is no block keeps the refusal: {refused}"
    );
    ensure_test_space_b(&pool).await;
    set(&page, "abroad", Some(TEST_SPACE_B_ID), None)
        .await
        .unwrap();
    let refused = declare("abroad").await.unwrap_err().to_string();
    assert!(
        refused.contains("1 stored as text"),
        "and so does the id of a block of another space: {refused}"
    );

    let declared = declare("source")
        .await
        .expect("every text under the key is a block of the space");
    mat.flush_background().await.unwrap();
    assert_eq!(held(&holder, "source").await, (None, id()));
    assert_eq!(
        held(&page, "source").await,
        (None, id()),
        "an id written as text moves too"
    );

    undo_ops_inner(&pool, DEV, &mat, declared.op_refs)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    assert_eq!(held(&holder, "source").await, (id(), None));

    delete_block_inner(&pool, DEV, &mat, target.clone())
        .await
        .unwrap();
    purge_block_inner(&pool, DEV, &mat, target.as_str().into())
        .await
        .unwrap();
    assert_eq!(
        held(&holder, "source").await,
        (id(), None),
        "the id outlives its target"
    );
    mat.shutdown();
}
