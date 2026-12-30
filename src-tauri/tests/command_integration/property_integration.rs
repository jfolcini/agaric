use super::common::*;
use agaric_core::error::ValidationCode;
use agaric_store::op_log;

// ======================================================================
// set_property / delete_property — op_log verification
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_writes_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "prop-log".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // seq 1 = create_block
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

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(ops.len(), 2, "create + set_property = 2 ops");
    assert_eq!(
        ops[1].op_type, "set_property",
        "op_type must be set_property"
    );
    assert_eq!(ops[1].device_id, DEV, "device_id must match");
    assert!(
        ops[1].payload.contains(block.id.as_str()),
        "payload must contain block_id"
    );
    assert!(
        ops[1].payload.contains("status"),
        "payload must contain property key"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_writes_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "prop-del-log".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // seq 1 = create_block, seq 2 = set_property
    // "status" is seeded as select with options
    // ["active","paused","done","archived"] (migration 0011).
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
    settle(&mat).await;

    delete_property_inner(&pool, DEV, &mat, block.id.as_str().into(), "status".into())
        .await
        .unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(ops.len(), 3, "create + set + delete = 3 ops");
    assert_eq!(
        ops[2].op_type, "delete_property",
        "op_type must be delete_property"
    );
    assert_eq!(ops[2].device_id, DEV, "device_id must match");
    assert!(
        ops[2].payload.contains(block.id.as_str()),
        "payload must contain block_id"
    );
    assert!(
        ops[2].payload.contains("status"),
        "payload must contain property key"
    );
}

// ======================================================================
// Set_property — error paths
// ======================================================================
//
// Pre-fix `set_property_inner` had only the
// `set_property_writes_op_log_entry` happy-path test in this file.
// Validation/NotFound coverage for the broader properties surface
// existed (e.g. `delete_property_on_deleted_block_returns_soft_deleted`,
// `create_property_def_*_returns_validation`) but `set_property_inner`
// itself had no direct error pins.  The three tests below close that
// gap, each pinning a specific error variant via `matches!()` per
// AGENTS.md "Backend test patterns" (no `.contains("not found")` —
// a reword of the message would slip past a substring check).

/// Pin the NotFound variant when the block_id does not
/// exist.  `set_property_inner` -> `set_property_in_tx`'s TOCTOU-safe
/// `SELECT ... WHERE id = ? AND deleted_at IS NULL` returns None and
/// the function maps it to `AppError::NotFound`.  A future refactor
/// that drops the existence guard (e.g. relies on FK failure for the
/// `block_properties` insert, surfacing as `Database`/`Internal`)
/// would slip past `delete_property_on_nonexistent_block_returns_not_found`
/// (different command surface) — this pin is `set_property`-specific.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Valid ULID format; no row exists in the DB.
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        "01ZZZZZZZZZZZZZZZZZZZZZZZZ".into(),
        "status".into(),
        Some("active".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "set_property on nonexistent block must return AppError::NotFound, got: {result:?}"
    );
}

/// Pin the Validation variant when the property key
/// violates `validate_set_property`'s format rules (1-64 chars,
/// alphanumeric + `_` + `-` only).  An empty key fires the
/// `key.is_empty()` branch in `op::validate_set_property`, which
/// runs *before* the DB existence check inside `set_property_in_tx`
/// — so this test passes even with a real, live block_id.  Mirrors
/// the `create_property_def_empty_key_returns_validation` pattern at
/// `:760` for the parallel `create_property_def_inner` surface.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_empty_key_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create a real block so the test is unambiguously exercising the
    // key-format validation, not the block existence check.
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "key-validation".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        // Empty key — fails the `1-64 characters` check in
        // `op::validate_set_property` *before* any DB write happens.
        String::new(),
        Some("any".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(
            result,
            Err(AppError::Validation {
                code: Some(ValidationCode::InvalidPropertyName),
                ..
            })
        ),
        "empty property key must return AppError::Validation, got: {result:?}"
    );
}

/// Pin the Validation variant when the supplied value
/// kind disagrees with the registered `property_definitions.value_type`.
/// `set_property_in_tx` performs runtime type validation against
/// `property_definitions` for non-reserved keys (block 1c/1d in
/// `commands/blocks/crud.rs`); a `value_type='date'` definition with
/// a `value_text` payload trips the explicit
/// `"Property '{key}' expects type '{expected}', got '{actual}'"`
/// branch.  This is the only test in the suite that exercises that
/// type-mismatch arm directly — `create_property_def_*_returns_validation`
/// covers the definition surface; `date_validation_*` covers
/// `list_blocks_inner`'s ISO parsing; neither hits this code path.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_inner_with_type_mismatch_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // 1. Register a `date`-typed property definition.  This is the
    //    `property_definitions` row that `set_property_in_tx`
    //    consults for the type-match arm.
    create_test_property_def(&pool, "deadline".into(), "date".into(), None)
        .await
        .unwrap();

    // 2. Create a real block to set the property on.
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "type-mismatch".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    assign_all_to_test_space(&pool).await;

    // 3. Provide a `value_text` payload (wrong type for a `date`
    //    definition).  `validate_set_property` accepts the call
    //    (exactly one value, key format ok), but the type-match arm
    //    inside `set_property_in_tx` rejects it with
    //    `Validation("Property 'deadline' expects type 'date', got 'text'.")`.
    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "deadline".into(),
        Some("not-a-date".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "value-type mismatch (text vs date-typed definition) must return \
         AppError::Validation, got: {result:?}"
    );
}

// ======================================================================
// Boolean property end-to-end
// ======================================================================

/// Register a `boolean`-typed property definition, set the
/// property on a real block via `set_property_inner`, and read it back
/// through `get_properties_inner`.  Exercises the full dispatch chain
/// for the new value type:
///
/// 1. `create_property_def_inner` accepts `value_type = "boolean"`
///    (the gating `matches!(...)` arm extended).
/// 2. `set_property_inner` accepts `value_bool = Some(true)` and routes
///    through `set_property_in_tx` to the `block_properties.value_bool`
///    column (INTEGER 0/1).
/// 3. `get_properties_inner` returns the row with `value_bool = Some(1)`
///    and all other typed columns NULL.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boolean_property_set_and_read_back() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // 1. Register a `boolean`-typed property definition.
    create_test_property_def(&pool, "flag".into(), "boolean".into(), None)
        .await
        .expect("create_property_def_inner must accept value_type='boolean'");

    // 2. Create a target block and set `flag = true`.
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "boolean-target".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "flag".into(),
        None,
        None,
        None,
        None,
        Some(true),
        None,
    )
    .await
    .expect("set_property_inner must accept value_bool=Some(true)");
    settle(&mat).await;

    // 3. Read back via `get_properties_inner`. SQLite stores booleans
    //    as INTEGER (0/1); `value_bool` deserializes to `Option<i64>`.
    let rows = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let flag = rows
        .iter()
        .find(|r| r.key == "flag")
        .expect("flag property must be present");
    assert_eq!(flag.value_bool, Some(1));
    assert!(flag.value_text.is_none());
    assert!(flag.value_num.is_none());
    assert!(flag.value_date.is_none());
    assert!(flag.value_ref.is_none());
}

/// `value_bool = Some(false)` round-trips as the literal `0`
/// integer in `block_properties.value_bool` (distinct from `NULL`,
/// which means "no value set").
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boolean_property_false_persists_as_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    create_test_property_def(&pool, "archived".into(), "boolean".into(), None)
        .await
        .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "boolean-false".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "archived".into(),
        None,
        None,
        None,
        None,
        Some(false),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let rows = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let archived = rows
        .iter()
        .find(|r| r.key == "archived")
        .expect("archived property must be present");
    assert_eq!(archived.value_bool, Some(0));
}

/// Providing `value_bool` for a property whose definition
/// declares a non-boolean `value_type` (e.g. `text`) trips the type
/// check in `set_property_in_tx` and returns `AppError::Validation`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boolean_property_type_mismatch_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // text-typed definition; supplying value_bool must be rejected.
    create_test_property_def(&pool, "label".into(), "text".into(), None)
        .await
        .unwrap();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "boolean-mismatch".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    assign_all_to_test_space(&pool).await;

    let result = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "label".into(),
        None,
        None,
        None,
        None,
        Some(true),
        None,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "value_bool against a text-typed definition must return Validation, got: {result:?}"
    );
}

// ======================================================================
// delete_property on deleted block — error path
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_on_deleted_block_returns_soft_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create block, set a property, then delete the block
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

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
    settle(&mat).await;

    delete_block_inner(&pool, DEV, &mat, block.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // Attempt to delete property on the now-soft-deleted block. #1627:
    // the activeness gate moved into the write tx, which discriminates a
    // soft-deleted block from a missing one — yielding the distinct
    // `Validation("soft-deleted")` (the same error the command wrapper
    // has always surfaced via `verify_active`) rather than the inner
    // fallback's old collapsed `NotFound`.
    let result =
        delete_property_inner(&pool, DEV, &mat, block.id.as_str().into(), "status".into()).await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("soft-deleted"),
            "delete_property on a soft-deleted block must report Validation 'soft-deleted', got: {msg}"
        ),
        other => {
            panic!("expected Validation('soft-deleted') for a soft-deleted block, got {other:?}")
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_on_nonexistent_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let result = delete_property_inner(
        &pool,
        DEV,
        &mat,
        "GHOST_PROP_BLK_999".into(),
        "whatever".into(),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "delete_property on nonexistent block must return AppError::NotFound"
    );
}

// ======================================================================
// get_batch_properties — happy paths & error paths
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_batch_properties_happy_path() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create two blocks via the command layer
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block A".into(),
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
        "block B".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set properties via command layer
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
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        b2.id.as_str().into(),
        "status".into(),
        Some("done".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Batch-fetch
    let result = get_batch_properties_inner(&pool, vec![b1.id.clone(), b2.id.clone()])
        .await
        .unwrap();

    assert_eq!(result.len(), 2, "both blocks must be in result");
    assert_eq!(result[b1.id.as_str()][0].key, "importance");
    assert_eq!(result[b1.id.as_str()][0].value_text, Some("high".into()));
    assert_eq!(result[b2.id.as_str()][0].key, "status");
    assert_eq!(result[b2.id.as_str()][0].value_text, Some("done".into()));
}

/// Bulk reads return the empty collection on empty input (they do
/// not reject like the bulk-write family). An empty `block_ids` list yields
/// an empty map rather than a Validation error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_batch_properties_empty_ids_returns_empty_map() {
    let (pool, _dir) = test_pool().await;

    let result = get_batch_properties_inner(&pool, vec![]).await.unwrap();

    assert!(
        result.is_empty(),
        "empty block_ids must return an empty map, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_batch_properties_does_not_affect_op_log() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "op-log check".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "key1".into(),
        Some("val".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Count op_log entries before the read-only batch call
    let ops_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();

    // Read-only batch fetch
    let _ = get_batch_properties_inner(&pool, vec![block.id.clone()])
        .await
        .unwrap();

    // op_log must not change
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        ops_before.len(),
        ops_after.len(),
        "get_batch_properties must not write to op_log"
    );
}

// ======================================================================
// Date validation edge cases — comprehensive format checks
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn date_validation_invalid_month_13_returns_validation() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-13-01".into()),
        None,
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
        "month=13 must return Validation error, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn date_validation_short_format_returns_validation() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-01".into()),
        None,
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
        "short date '2025-01' must return Validation error, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn date_validation_two_digit_year_returns_validation() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("25-1-1".into()),
        None,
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
        "'25-1-1' must return Validation error, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn date_validation_day_32_returns_validation() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("2025-01-32".into()),
        None,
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
        "day=32 must return Validation error, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn date_validation_non_date_string_returns_validation() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        Some("not-a-date".into()),
        None,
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
        "'not-a-date' must return Validation error, got: {result:?}"
    );
}

// ======================================================================
// query_by_property — integration
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn query_by_property_happy_path() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);

    // Create blocks via command layer
    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task one".into(),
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
        "task two".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let b3 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task three".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set properties via command layer
    set_property_inner(
        &pool,
        DEV,
        &mat,
        b1.id.as_str().into(),
        "todo".into(),
        Some("TODO".into()),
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
        "todo".into(),
        Some("DONE".into()),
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
        b3.id.as_str().into(),
        "priority".into(),
        Some("1".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Query all blocks with 'todo' property (any value)
    assign_all_to_test_space(&pool).await;
    let result = query_by_property_inner(
        &pool,
        "todo".into(),
        None,
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(result.items.len(), 2, "two blocks have 'todo' property");

    // Query with value filter: only TODO
    let filtered = query_by_property_inner(
        &pool,
        "todo".into(),
        Some("TODO".into()),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(filtered.items.len(), 1, "only one block has todo=TODO");
    assert_eq!(filtered.items[0].id, b1.id);

    // Query nonexistent key: empty
    let empty = query_by_property_inner(
        &pool,
        "nonexistent".into(),
        None,
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    assert!(empty.items.is_empty(), "nonexistent key must return empty");
}

// ======================================================================
// Property definitions — happy paths
// ======================================================================

#[tokio::test]
async fn create_property_def_returns_correct_fields() {
    let (pool, _dir) = test_pool().await;
    let def = create_test_property_def(&pool, "custom_field".into(), "text".into(), None)
        .await
        .unwrap();
    assert_eq!(def.key, "custom_field");
    assert_eq!(def.value_type, "text");
    assert!(def.options.is_none(), "text-type must have no options");
    assert!(!def.created_at.is_empty(), "created_at must be set");
}

#[tokio::test]
async fn create_property_def_select_with_options() {
    let (pool, _dir) = test_pool().await;
    let opts = r#"["low","medium","high"]"#;
    let def =
        create_test_property_def(&pool, "severity".into(), "select".into(), Some(opts.into()))
            .await
            .unwrap();
    assert_eq!(def.key, "severity");
    assert_eq!(def.value_type, "select");
    assert_eq!(def.options.as_deref(), Some(opts));
}

#[tokio::test]
async fn create_property_def_idempotent() {
    let (pool, _dir) = test_pool().await;
    let opts = r#"["a","b"]"#;
    let first = create_test_property_def(&pool, "color".into(), "select".into(), Some(opts.into()))
        .await
        .unwrap();

    // Call again with different options — should return original unchanged
    let second = create_test_property_def(
        &pool,
        "color".into(),
        "select".into(),
        Some(r#"["x","y"]"#.into()),
    )
    .await
    .unwrap();

    assert_eq!(
        first.created_at, second.created_at,
        "original must be preserved"
    );
    assert_eq!(
        first.options, second.options,
        "options must remain unchanged on duplicate insert"
    );
}

#[tokio::test]
async fn list_property_defs_returns_all_ordered() {
    let (pool, _dir) = test_pool().await;
    // Delete seeded defaults to isolate this test
    sqlx::query("DELETE FROM property_definitions")
        .execute(&pool)
        .await
        .unwrap();

    create_test_property_def(&pool, "zeta".into(), "text".into(), None)
        .await
        .unwrap();
    create_test_property_def(&pool, "alpha".into(), "number".into(), None)
        .await
        .unwrap();
    create_test_property_def(&pool, "mid".into(), "date".into(), None)
        .await
        .unwrap();

    // Paginated; under the default limit the three defs and the built-ins
    // fit on page 1 (no second page expected).
    let page = list_property_defs_inner(&pool, TEST_SPACE_ID, None, None)
        .await
        .unwrap();
    let user_keys: Vec<&str> = page
        .items
        .iter()
        .filter(|d| !d.builtin)
        .map(|d| d.key.as_str())
        .collect();
    assert_eq!(
        user_keys,
        ["alpha", "mid", "zeta"],
        "results must be sorted by key"
    );
    assert_eq!(
        page.items.len(),
        3 + agaric_store::op::BUILTIN_PROPERTY_DEFS.len(),
        "the built-ins are listed with the user's rows"
    );
    assert!(!page.has_more);
    assert!(page.next_cursor.is_none());
}

/// The built-ins come from the constant, marked `builtin`, between
/// a new space's default rows in key order; `due` is not among them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_property_defs_lists_builtins_with_the_seeded_rows_5841() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let space = create_space_inner(&pool, DEV, &mat, "Fresh".into(), None)
        .await
        .unwrap();
    let page = list_property_defs_inner(&pool, space.as_str(), None, None)
        .await
        .unwrap();
    let listed: Vec<(&str, bool)> = page
        .items
        .iter()
        .map(|d| (d.key.as_str(), d.builtin))
        .collect();
    let mut expected: Vec<(&str, bool)> = agaric_store::op::BUILTIN_PROPERTY_DEFS
        .iter()
        .map(|def| (def.key, true))
        .chain(
            ["assignee", "effort", "location", "status", "url"]
                .into_iter()
                .map(|key| (key, false)),
        )
        .collect();
    expected.sort_unstable();
    assert_eq!(listed, expected, "built-ins and seeded rows, by key");

    let status = page.items.iter().find(|d| d.key == "status").unwrap();
    assert_eq!(status.value_type, "select");
    assert!(status.options.is_some());

    let priority = get_property_def_inner(&pool, TEST_SPACE_ID, "priority")
        .await
        .unwrap()
        .expect("priority is built in");
    assert!(priority.builtin, "get_property_def marks a built-in");
    assert_eq!(
        priority.options.as_deref(),
        Some(r#"["1","2","3"]"#),
        "the fixed priority levels"
    );
}

#[tokio::test]
async fn update_property_def_options_changes_options() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let opts1 = r#"["a","b"]"#;
    create_test_property_def(&pool, "mood".into(), "select".into(), Some(opts1.into()))
        .await
        .unwrap();

    let opts2 = r#"["x","y","z"]"#;
    let updated = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "mood".into(),
        opts2.into(),
    )
    .await
    .unwrap();

    assert_eq!(updated.options.as_deref(), Some(opts2));
    assert_eq!(updated.key, "mood");
    assert_eq!(updated.value_type, "select");
}

#[tokio::test]
async fn delete_property_def_removes_row() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    create_test_property_def(&pool, "temp".into(), "text".into(), None)
        .await
        .unwrap();

    delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "temp".into())
        .await
        .unwrap();

    // Paginated; consume the first page (only one fixture row remains).
    let page = list_property_defs_inner(&pool, TEST_SPACE_ID, None, None)
        .await
        .unwrap();
    assert!(
        !page.items.iter().any(|d| d.key == "temp"),
        "deleted def must not appear in list"
    );
}

// ======================================================================
// Property definitions — error paths
// ======================================================================

#[tokio::test]
async fn create_property_def_empty_key_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let result = create_test_property_def(&pool, String::new(), "text".into(), None).await;
    assert!(
        matches!(
            result,
            Err(AppError::Validation {
                code: Some(ValidationCode::InvalidPropertyName),
                ..
            })
        ),
        "empty key must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_key_too_long_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let long_key = "a".repeat(65);
    let result = create_test_property_def(&pool, long_key, "text".into(), None).await;
    assert!(
        matches!(
            result,
            Err(AppError::Validation {
                code: Some(ValidationCode::InvalidPropertyName),
                ..
            })
        ),
        "65-char key must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_invalid_chars_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let result = create_test_property_def(&pool, "has spaces".into(), "text".into(), None).await;
    assert!(
        matches!(
            result,
            Err(AppError::Validation {
                code: Some(ValidationCode::InvalidPropertyName),
                ..
            })
        ),
        "key with spaces must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_invalid_value_type_returns_validation() {
    let (pool, _dir) = test_pool().await;
    // `boolean` is now a valid value_type. Use a clearly bogus
    // identifier here to keep the negative-path coverage.
    let result = create_test_property_def(&pool, "flag".into(), "garbage".into(), None).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid value_type must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_select_without_options_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let result = create_test_property_def(&pool, "pick".into(), "select".into(), None).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "select without options must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_text_with_options_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let result =
        create_test_property_def(&pool, "note".into(), "text".into(), Some(r#"["a"]"#.into()))
            .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "text type with options must return Validation error"
    );
}

#[tokio::test]
async fn update_property_def_options_nonexistent_key_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let result = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "nonexistent".into(),
        r#"["a"]"#.into(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "update on nonexistent key must return NotFound"
    );
}

#[tokio::test]
async fn update_property_def_options_non_select_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    create_test_property_def(&pool, "mytext".into(), "text".into(), None)
        .await
        .unwrap();

    let result = update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "mytext".into(),
        r#"["a"]"#.into(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "update options on text-type must return Validation error"
    );
}

#[tokio::test]
async fn delete_property_def_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = test_materializer(&pool);
    let result = delete_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, "ghost".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "delete nonexistent key must return NotFound"
    );
}

// ======================================================================
// Property definitions — edge cases
// ======================================================================

#[tokio::test]
async fn create_property_def_select_empty_options_returns_validation() {
    let (pool, _dir) = test_pool().await;
    let result =
        create_test_property_def(&pool, "empty".into(), "select".into(), Some("[]".into())).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "select with empty options array must return Validation error"
    );
}

#[tokio::test]
async fn create_property_def_with_hyphen_underscore_key() {
    let (pool, _dir) = test_pool().await;
    let def = create_test_property_def(&pool, "my-custom_prop".into(), "text".into(), None)
        .await
        .unwrap();
    assert_eq!(def.key, "my-custom_prop", "hyphen/underscore key must work");
}

// ---------------------------------------------------------------------------
// Reserved key routing: query_by_property + delete_property (#562 review fixes)
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn query_by_property_finds_reserved_key_in_blocks_column() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a content block and set its todo_state
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task one".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Query by reserved key — should find the block via blocks.todo_state column
    assign_all_to_test_space(&pool).await;
    let result = query_by_property_inner(
        &pool,
        "todo_state".into(),
        Some("TODO".into()),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        result.items.len(),
        1,
        "query_by_property with reserved key must find blocks with that column value"
    );
    assert_eq!(result.items[0].id, block.id);

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_clears_reserved_key_column() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a content block and set its priority
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "important".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_priority_inner(&pool, DEV, &mat, block.id.as_str().into(), Some("2".into()))
        .await
        .unwrap();
    settle(&mat).await;

    // Verify it's set
    let fetched = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        fetched.priority.as_deref(),
        Some("2"),
        "priority should be set before delete"
    );

    // Delete the reserved key property — should succeed and NULL the column
    delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "priority".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Verify column IS cleared
    let fetched = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        fetched.priority.is_none(),
        "priority should be NULL after delete, got: {:?}",
        fetched.priority
    );

    mat.shutdown();
}

// ---------------------------------------------------------------------------
// Block fixed fields integration tests: thin commands + query_by_property
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_todo_state_then_query_by_property_returns_match() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task for query".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let result = query_by_property_inner(
        &pool,
        "todo_state".into(),
        Some("TODO".into()),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        result.items.len(),
        1,
        "query_by_property with todo_state=TODO must find the block"
    );
    assert_eq!(result.items[0].id, block.id);

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_due_date_then_query_by_property_returns_match() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "due date query".into(),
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
        block.id.as_str().into(),
        Some("2026-06-01".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assign_all_to_test_space(&pool).await;
    let result = query_by_property_inner(
        &pool,
        "due_date".into(),
        Some("2026-06-01".into()),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        false,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        result.items.len(),
        1,
        "query_by_property with due_date=2026-06-01 must find the block"
    );
    assert_eq!(result.items[0].id, block.id);

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thin_commands_survive_delete_property_cycle() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "cycle test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Set todo_state
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Verify it's set
    let fetched = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        fetched.todo_state.as_deref(),
        Some("TODO"),
        "todo_state should be TODO before delete"
    );

    // Delete the todo_state property — should succeed and NULL the column
    delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "todo_state".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Verify todo_state is cleared
    let fetched = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        fetched.todo_state.is_none(),
        "todo_state should be NULL after delete, got: {:?}",
        fetched.todo_state
    );

    mat.shutdown();
}

// ======================================================================
// List_property_defs_inner — cursor pagination
// ======================================================================
//
// `list_property_defs_inner` migrated from a flat `Vec<PropertyDefinition>`
// To a `PageResponse<PropertyDefinition>` so the MCP
// `list_property_defs` tool exposes the canonical cursor surface
// (AGENTS.md invariant #3). Ordered by `key ASC`. The keyset cursor
// (`Cursor::for_id(key)`) stores the string `key` in the cursor's `id`
// slot — the natural primary key on the table is a string, not a ULID,
// so the keyset is plain lexicographic. These four tests pin the
// contract end-to-end: limit-overflow → cursor; multi-page walk →
// strict ordering, no dup; no-cursor first-page; empty fixture →
// `has_more=false`.

/// Helper: clear the seeded rows and seed `count` deterministic
/// property defs (`m85_def_<NNN>`) so the keyset ordering is
/// predictable. The built-ins still interleave with them.
async fn seed_paginated_property_defs(pool: &sqlx::SqlitePool, count: usize) -> Vec<String> {
    sqlx::query("DELETE FROM property_definitions")
        .execute(pool)
        .await
        .unwrap();
    let mut keys = Vec::with_capacity(count);
    for i in 0..count {
        let key = format!("m85_def_{i:03}");
        create_test_property_def(pool, key.clone(), "text".into(), None)
            .await
            .unwrap();
        keys.push(key);
    }
    keys
}

#[tokio::test]
async fn list_property_defs_returns_next_cursor_when_capped() {
    let (pool, _dir) = test_pool().await;
    // Seed 8 defs; with limit=5 the first page must overflow and
    // surface a cursor.
    seed_paginated_property_defs(&pool, 8).await;

    let page = list_property_defs_inner(&pool, TEST_SPACE_ID, None, Some(5))
        .await
        .unwrap();
    assert_eq!(
        page.items.len(),
        5,
        "first page should contain exactly the requested 5 entries (got {})",
        page.items.len()
    );
    assert!(
        page.has_more,
        "has_more must be true when more entries remain past the page cap"
    );
    assert!(
        page.next_cursor.is_some(),
        "next_cursor must be populated when has_more is true so callers can page"
    );
}

#[tokio::test]
async fn list_property_defs_walks_pages_correctly() {
    let (pool, _dir) = test_pool().await;
    // Seed exactly 10 defs; with the built-ins in between, limit=4 walks
    // several pages that mix both.
    let mut keys = seed_paginated_property_defs(&pool, 10).await;
    keys.extend(
        agaric_store::op::BUILTIN_PROPERTY_DEFS
            .iter()
            .map(|def| def.key.to_owned()),
    );
    keys.sort_unstable();

    let mut walked: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut iterations = 0;
    loop {
        iterations += 1;
        assert!(iterations < 10, "pagination must terminate (loop guard)");
        let page = list_property_defs_inner(&pool, TEST_SPACE_ID, cursor, Some(4))
            .await
            .unwrap();
        for row in &page.items {
            walked.push(row.key.clone());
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
        walked, keys,
        "walking all pages yields every seeded def and built-in once, in key order"
    );

    // Strictly increasing on key (lexicographic).
    for window in walked.windows(2) {
        assert!(
            window[0] < window[1],
            "pagination must yield strictly-increasing keys; \
             saw {} → {}",
            window[0],
            window[1],
        );
    }

    // No duplicates across pages.
    let mut seen = std::collections::HashSet::new();
    for key in &walked {
        assert!(
            seen.insert(key.clone()),
            "duplicate key across pages: {key}"
        );
    }
}

#[tokio::test]
async fn list_property_defs_with_no_cursor_returns_first_page() {
    let (pool, _dir) = test_pool().await;
    let keys = seed_paginated_property_defs(&pool, 3).await;

    let page = list_property_defs_inner(&pool, TEST_SPACE_ID, None, None)
        .await
        .unwrap();
    assert_eq!(
        page.items.len(),
        3 + agaric_store::op::BUILTIN_PROPERTY_DEFS.len(),
        "small fixture must fit on the first page under the default limit",
    );
    assert!(
        !page.has_more,
        "no second page expected for a small fixture"
    );
    assert!(page.next_cursor.is_none(), "no cursor when has_more=false");
    // The user rows must match the seeded keys in monotonic order.
    let returned: Vec<String> = page
        .items
        .iter()
        .filter(|r| !r.builtin)
        .map(|r| r.key.clone())
        .collect();
    assert_eq!(returned, keys, "first page rows must match seed order");
}
