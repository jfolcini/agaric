use crate::prelude::*;
use agaric_engine::loro::doc_key::doc_of;
use agaric_store::op::{
    CreateBlockPayload, DeletePropertyPayload, EditBlockPayload, OpPayload, OpRef,
    RemoveTagPayload, SetPropertyPayload,
};
use agaric_store::op_log;

/// #2549 regression-test helper: insert a REPLICATED (audit-only,
/// `is_replicated = 1`) op from a foreign device — a row ingested for
/// provenance that is NEVER applied to local state. Goes
/// through the real sync-ingest core (`dag::insert_replicated_op`) so the
/// denormalized `block_id` column is populated and `is_replicated = 1` is
/// stamped exactly as a synced audit row would be. Mirrors
/// `agaric-engine/tests/reverse_tests.rs::append_replicated_op`.
async fn append_replicated_op(
    pool: &SqlitePool,
    device_id: &str,
    seq: i64,
    mut payload: OpPayload,
    ts: i64,
) {
    payload.normalize_block_ids();
    let op_type = payload.op_type_str().to_owned();
    let payload_json = op_log::serialize_inner_payload(&payload).unwrap();
    let hash = agaric_core::hash::compute_op_hash(device_id, seq, None, &op_type, &payload_json);
    let transfer = agaric_sync::sync_protocol::types::OpTransfer {
        device_id: device_id.to_owned(),
        seq,
        parent_seqs: None,
        hash,
        op_type,
        payload: payload_json,
        created_at: ts,
        origin: "agent:codex".to_owned(),
    };
    agaric_sync::sync_protocol::insert_replicated_op(pool, &transfer)
        .await
        .expect("replicated audit op must ingest");
}

// ======================================================================
// Undo/Redo tests
// ======================================================================
//
// Removed 13 `tokio::time::sleep(Duration::from_millis(2))` calls
// that were used to ensure consecutive ops got distinct timestamps. They
// are no longer necessary because every undo/redo query in this code path
// uses `(created_at, seq[, device_id])` lexicographic ordering, and `seq`
// is strictly monotonic per device (enforced by `COALESCE(MAX(seq), 0) + 1`
// under `BEGIN IMMEDIATE` transactions in `op_log::append_local_op*`).
// Equal timestamps therefore still produce a total order on
// `(created_at, seq, device_id)`, so removing the sleep introduces no
// non-determinism. Do NOT re-add sleep guards here without first checking
// whether a new query path was added that compares `created_at` only.

/// Helper: create a page with children and return (page_id, child_ids)
async fn create_page_with_children(pool: &SqlitePool, mat: &Materializer) -> (String, Vec<String>) {
    let page = create_block_inner(
        pool,
        DEV,
        mat,
        "page".into(),
        "Test Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child1 = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "child one".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child2 = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "child two".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    (
        page.id.into_string(),
        vec![child1.id.into_string(), child2.id.into_string()],
    )
}

// -- list_page_history tests --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_returns_ops_for_page_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, child_ids) = create_page_with_children(&pool, &mat).await;

    // Edit child1 to produce more ops
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited child one".into(),
    )
    .await
    .unwrap();

    // Also create an unrelated block to ensure it's excluded
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "unrelated".into(),
        None,
        Some(10),
    )
    .await
    .unwrap();

    let result = list_page_history_inner(
        &pool,
        page_id.clone(),
        None,
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    // Should include: create_block (page), create_block (child1), create_block (child2), edit_block (child1)
    assert_eq!(
        result.items.len(),
        4,
        "should have 4 ops for page descendants"
    );

    // Verify all ops are for page or its descendants
    for entry in &result.items {
        let payload: serde_json::Value = serde_json::from_str(&entry.payload).unwrap();
        let block_id = payload["block_id"].as_str().unwrap();
        assert!(
            block_id == page_id || child_ids.contains(&block_id.to_string()),
            "op should be for page or its descendants, got block_id: {block_id}"
        );
    }

    // Newest first
    assert_eq!(result.items[0].op_type, "edit_block", "newest op first");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_with_op_type_filter() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, child_ids) = create_page_with_children(&pool, &mat).await;

    // Edit child1
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();

    let result = list_page_history_inner(
        &pool,
        page_id.clone(),
        Some("edit_block".into()),
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(result.items.len(), 1, "should only have edit_block ops");
    assert_eq!(
        result.items[0].op_type, "edit_block",
        "filtered op type should be edit_block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_pagination_works() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, child_ids) = create_page_with_children(&pool, &mat).await;

    // Edit child to have 4 total ops
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();

    // Page 1: limit 2
    let page1 = list_page_history_inner(
        &pool,
        page_id.clone(),
        None,
        &test_space_scope(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(page1.items.len(), 2, "first page should have 2 items");
    assert!(page1.has_more, "should have more items");
    assert!(page1.next_cursor.is_some(), "should have a cursor");

    // Page 2: use cursor from page 1
    let page2 = list_page_history_inner(
        &pool,
        page_id.clone(),
        None,
        &test_space_scope(),
        page1.next_cursor,
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(page2.items.len(), 2, "second page should have 2 items");
    assert!(!page2.has_more, "should be the last page");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_all_returns_ops_from_all_pages() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create two separate pages with children
    let (page_a, _children_a) = create_page_with_children(&pool, &mat).await;
    let page_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Second Page".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child of page b".into(),
        Some(page_b.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // __all__ should return ops from both pages
    assign_all_to_test_space(&pool).await;
    let result = list_page_history_inner(
        &pool,
        "__all__".to_string(),
        None,
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    // page_a (1 create) + 2 children + page_b (1 create) + child_b (1 create) = 5
    assert_eq!(
        result.items.len(),
        5,
        "should have ops from all pages, got: {}",
        result.items.len()
    );

    // Verify ops reference both pages' blocks
    let block_ids: Vec<String> = result
        .items
        .iter()
        .map(|e| {
            let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap();
            payload["block_id"].as_str().unwrap().to_string()
        })
        .collect();
    assert!(block_ids.contains(&page_a), "should contain ops for page_a");
    assert!(
        block_ids.contains(&page_b.id.clone().into_string()),
        "should contain ops for page_b"
    );
    assert!(
        block_ids.contains(&child_b.id.clone().into_string()),
        "should contain ops for child_b"
    );

    // Pagination: limit=2
    let page1 = list_page_history_inner(
        &pool,
        "__all__".to_string(),
        None,
        &test_space_scope(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(page1.items.len(), 2, "first page should have 2 items");
    assert!(page1.has_more, "should have more items");
    assert!(page1.next_cursor.is_some(), "should have a cursor");

    let page2 = list_page_history_inner(
        &pool,
        "__all__".to_string(),
        None,
        &test_space_scope(),
        page1.next_cursor,
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(page2.items.len(), 2, "second page should have 2 items");
    assert!(page2.has_more, "should still have more items");

    let page3 = list_page_history_inner(
        &pool,
        "__all__".to_string(),
        None,
        &test_space_scope(),
        page2.next_cursor,
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(page3.items.len(), 1, "third page should have 1 item");
    assert!(!page3.has_more, "should be the last page");
}

// -- revert_ops tests --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_reverses_single_edit() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create and edit a block
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let _edited = edit_block_inner(&pool, DEV, &mat, created.id.clone(), "modified".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify block is now "modified"
    let before_undo = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        before_undo.content,
        Some("modified".into()),
        "block should contain modified content before undo"
    );

    // Get the edit op's seq
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let edit_op = ops.iter().find(|o| o.op_type == "edit_block").unwrap();

    // Revert it
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: edit_op.seq,
        }],
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 1, "should have one result");
    assert_eq!(
        results[0].reversed_op.seq, edit_op.seq,
        "reversed op seq should match edit op"
    );
    assert_eq!(
        results[0].reversed_op_type, "edit_block",
        "reversed_op_type should record the op_type of the original op"
    );
    assert_eq!(
        results[0].new_op_type, "edit_block",
        "new op type should be edit_block"
    );
    assert!(
        !results[0].is_redo,
        "single revert should not be flagged as redo"
    );

    // Block should be back to "original"
    let after_undo = get_block_inner(&pool, created.id).await.unwrap();
    assert_eq!(
        after_undo.content,
        Some("original".into()),
        "content should revert to original"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_reverses_multiple_ops_in_correct_order() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Edit twice
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v2".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Get both edit ops
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let edit_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "edit_block").collect();
    assert_eq!(edit_ops.len(), 2, "should have exactly two edit ops");

    let op_refs: Vec<OpRef> = edit_ops
        .iter()
        .map(|o| OpRef {
            device_id: DEV.into(),
            seq: o.seq,
        })
        .collect();

    let results = revert_ops_inner(&pool, DEV, &mat, op_refs).await.unwrap();

    assert_eq!(results.len(), 2, "should have two results");

    // After reverting both edits, block should be back to "v0"
    let after = get_block_inner(&pool, created.id).await.unwrap();
    assert_eq!(
        after.content,
        Some("v0".into()),
        "content should revert to original after reversing both edits"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_appends_op_log_entry() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create and edit a block
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "before".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "after".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let ops_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let count_before = ops_before.len();
    let edit_op = ops_before
        .iter()
        .find(|o| o.op_type == "edit_block")
        .unwrap();

    // Revert the edit
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: edit_op.seq,
        }],
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 1, "should produce one result");

    // Verify the reverse op was appended to the op log
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        ops_after.len(),
        count_before + 1,
        "revert_ops_inner should append exactly one reverse op to the op log"
    );

    let reverse_op = ops_after.last().unwrap();
    assert_eq!(
        reverse_op.op_type, "edit_block",
        "reverse of edit_block should be edit_block"
    );
    assert_eq!(
        reverse_op.seq, results[0].new_op_ref.seq,
        "appended op seq should match the result's new_op_ref"
    );
}

/// A batch revert is undo-producing — its reverse op rows must
/// carry `op_log.is_undo = 1` (via `append_local_undo_op_in_tx`) so they are
/// legitimate redo targets and the activity feed / point-in-time restore can
/// distinguish them from ordinary forward edits. Pins the `is_undo` flag on
/// the row `revert_ops_inner` appends.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_inner_marks_reverse_op_is_undo() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "before".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "after".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let ops_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let edit_op = ops_before
        .iter()
        .find(|o| o.op_type == "edit_block")
        .unwrap();

    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: edit_op.seq,
        }],
    )
    .await
    .unwrap();
    assert_eq!(results.len(), 1, "should produce one result");

    let new_ref = &results[0].new_op_ref;

    // The forward edit op must NOT be flagged is_undo; the reverse op MUST be.
    let forward_is_undo: i64 =
        sqlx::query_scalar("SELECT is_undo FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(DEV)
            .bind(edit_op.seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        forward_is_undo, 0,
        "the original forward edit op must not be flagged is_undo"
    );

    let reverse_is_undo: i64 =
        sqlx::query_scalar("SELECT is_undo FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&new_ref.device_id)
            .bind(new_ref.seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        reverse_is_undo, 1,
        "#659: revert_ops_inner's reverse op row must carry is_undo = 1"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_rejects_non_reversible_op() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create and soft-delete and purge a block
    let created = create_block_inner(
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
    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, created.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    purge_block_inner(&pool, DEV, &mat, created.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Get the purge op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let purge_op = ops.iter().find(|o| o.op_type == "purge_block").unwrap();

    // Try to revert it — should fail
    let result = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: purge_op.seq,
        }],
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NonReversible { .. })),
        "should fail with NonReversible for purge_block, got: {result:?}"
    );
}

/// A block created, edited, deleted and purged, so it has no `blocks`
/// row left. Returns its id.
async fn purged_block_7388(pool: &SqlitePool, mat: &Materializer) -> String {
    let doomed = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "doomed".into(),
        None,
        Some(9),
    )
    .await
    .unwrap();
    edit_block_inner(pool, DEV, mat, doomed.id.clone(), "doomed, edited".into())
        .await
        .unwrap();
    delete_block_inner(pool, DEV, mat, doomed.id.clone())
        .await
        .unwrap();
    purge_block_inner(pool, DEV, mat, doomed.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    doomed.id.to_string()
}

async fn op_count_7388(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Reverting an op of a purged block used to answer success for
/// `create_block` / `delete_block` (appending a reverse that changed nothing)
/// and fail with "not found" for `edit_block`. Each is refused as
/// non-reversible, and no op is appended.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_refuses_ops_of_a_purged_block_7388() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let doomed = purged_block_7388(&pool, &mat).await;

    for op_type in ["create_block", "edit_block", "delete_block"] {
        let target = newest_op_ref(&pool, op_type, &doomed).await;
        let before = op_count_7388(&pool).await;
        let result = revert_ops_inner(&pool, DEV, &mat, vec![target]).await;
        assert!(
            matches!(result, Err(AppError::NonReversible { op_type: ref t }) if t == op_type),
            "reverting {op_type} of a purged block must be NonReversible, got: {result:?}"
        );
        assert_eq!(
            op_count_7388(&pool).await,
            before,
            "a refused revert of {op_type} must append no op"
        );
    }
}

/// A whole-vault point-in-time restore sweeps a purged block's ops.
/// It skips and counts them (with the static `purge_block`) and still reverts
/// the live block's edit, where it used to abort on the purged block's edit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_all_skips_and_counts_ops_of_a_purged_block_7388() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let keep = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "keep".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    let target = newest_op_ref(&pool, "create_block", keep.id.as_str()).await;

    edit_block_inner(&pool, DEV, &mat, keep.id.clone(), "modified".into())
        .await
        .unwrap();
    purged_block_7388(&pool, &mat).await;

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        "__all__".into(),
        target.device_id,
        target.seq,
    )
    .await
    .expect("restore must skip the purged block's ops, not abort on them");
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.non_reversible_skipped, 4,
        "create, edit and delete of the purged block (dynamic) plus its purge (static)"
    );
    assert_eq!(result.ops_reverted, 1, "only the live block's edit reverts");
    assert_eq!(
        get_block_inner(&pool, keep.id).await.unwrap().content,
        Some("keep".into()),
    );
}

/// Redo of an undone create, after the block was purged from Trash,
/// is refused as non-reversible instead of appending a restore that changes
/// nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_refuses_when_the_block_was_purged_7388() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let created = create_block_inner(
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
    mat.flush_background().await.unwrap();
    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "create_block", created.id.as_str()).await,
    )
    .await
    .unwrap();
    purge_block_inner(&pool, DEV, &mat, created.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let before = op_count_7388(&pool).await;
    let result = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id,
        undo.new_op_ref.seq,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::NonReversible { .. })),
        "redo onto a purged block must be NonReversible, got: {result:?}"
    );
    assert_eq!(
        op_count_7388(&pool).await,
        before,
        "a refused redo must append no op"
    );
}

// -- restore_page_to_op tests --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_reverts_ops_after_target() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page with 3 blocks
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Test Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "first".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "second".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    let b3 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "third".into(),
        Some(page.id.clone()),
        Some(3),
    )
    .await
    .unwrap();

    // Edit each block
    edit_block_inner(&pool, DEV, &mat, b1.id.clone(), "first-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Record the seq after b1 edit — this will be our restore target
    let ops_after_b1 = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_op = ops_after_b1
        .iter()
        .rev()
        .find(|o| o.op_type == "edit_block")
        .unwrap();
    let target_seq = target_op.seq;

    edit_block_inner(&pool, DEV, &mat, b2.id.clone(), "second-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, b3.id.clone(), "third-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify all blocks have edited content
    assert_eq!(
        get_block_inner(&pool, b2.id.clone()).await.unwrap().content,
        Some("second-edited".into()),
        "b2 should be edited before restore"
    );
    assert_eq!(
        get_block_inner(&pool, b3.id.clone()).await.unwrap().content,
        Some("third-edited".into()),
        "b3 should be edited before restore"
    );

    // Restore to the point after b1 edit
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.ops_reverted, 2,
        "should revert exactly 2 ops (b2 and b3 edits)"
    );
    assert_eq!(
        result.non_reversible_skipped, 0,
        "no non-reversible ops to skip"
    );

    // b1 should still be "first-edited" (at or before the target)
    assert_eq!(
        get_block_inner(&pool, b1.id).await.unwrap().content,
        Some("first-edited".into()),
        "b1 should keep its edit (at/before target)"
    );
    // b2 and b3 should be back to original
    assert_eq!(
        get_block_inner(&pool, b2.id).await.unwrap().content,
        Some("second".into()),
        "b2 should revert to original"
    );
    assert_eq!(
        get_block_inner(&pool, b3.id).await.unwrap().content,
        Some("third".into()),
        "b3 should revert to original"
    );
}

/// The device's clock was three days ahead for some of its steps. A page still
/// goes back to exactly the step chosen: what came before stays, what came
/// after is undone, last first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_goes_by_the_steps_not_the_clock() {
    // The steps: 0 adds the page, 1 adds a block, 2-4 edit it to its own number.
    for scope in ["page", "all"] {
        for (ahead, back_to) in [(1..=2, 2), (1..=2, 3), (3..=3, 2)] {
            let (pool, _dir) = test_pool().await;
            let mat = Materializer::new(pool.clone());
            let add = async |kind: &str, text: &str, parent| {
                create_block_inner(&pool, DEV, &mat, kind.into(), text.into(), parent, None)
                    .await
                    .unwrap()
                    .id
            };
            let page = add("page", "Page", None).await;
            let block = add("content", "1", Some(page.clone())).await;
            for text in ["2", "3", "4"] {
                edit_block_inner(&pool, DEV, &mat, block.clone(), text.into())
                    .await
                    .unwrap();
            }
            let steps = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
                .await
                .unwrap();
            assert_eq!(steps.len(), 5, "one op per step");
            let mut tx = pool.begin().await.unwrap();
            op_log::enable_op_log_mutation_bypass(&mut tx)
                .await
                .unwrap();
            for step in ahead.clone() {
                sqlx::query("UPDATE op_log SET created_at = created_at + 259200000 WHERE seq = ?")
                    .bind(steps[step].seq)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            op_log::disable_op_log_mutation_bypass(&mut tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();

            let result = restore_page_to_op_inner(
                &pool,
                DEV,
                &mat,
                if scope == "all" {
                    "__all__".into()
                } else {
                    page.to_string()
                },
                DEV.into(),
                steps[back_to].seq,
            )
            .await
            .unwrap();
            let undone: Vec<i64> = result.results.iter().map(|r| r.reversed_op.seq).collect();
            let later: Vec<i64> = steps[back_to + 1..].iter().rev().map(|o| o.seq).collect();
            assert_eq!(undone, later, "{scope}, {ahead:?} ahead, back to {back_to}");
            assert_eq!(
                get_block_inner(&pool, block).await.unwrap().content,
                Some(back_to.to_string()),
                "{scope}, {ahead:?} ahead, back to {back_to}"
            );
            mat.shutdown();
        }
    }
}

/// Verify that ops belonging to a purged block are not discovered by the
/// page-subtree walk used inside `restore_page_to_op_inner` (#2201: the
/// materialized `collect_subtree_ids_unbounded` walk, previously an inline
/// recursive CTE).  The walk reads the `blocks` table; once a block is
/// purged it is no longer in that table, so its ops are never reached and
/// `non_reversible_skipped` stays 0 — the purge's non-reversibility is
/// invisible to the walker, not "skipped" in the sense of encountering and
/// deciding to pass over.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_purged_block_ops_not_in_cte_scope() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "keep".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    // Record target
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Create another block, then purge it (non-reversible)
    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    delete_block_inner(&pool, DEV, &mat, b2.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    purge_block_inner(&pool, DEV, &mat, b2.id).await.unwrap();
    mat.flush_background().await.unwrap();

    // Also edit b1 (this IS reversible)
    edit_block_inner(&pool, DEV, &mat, b1.id.clone(), "modified".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // b2 was purged — it's no longer in the blocks table, so the recursive
    // CTE cannot discover its ops. Only b1's edit (on a live block) is found.
    assert_eq!(
        result.non_reversible_skipped, 0,
        "purged block ops not discoverable via recursive CTE on blocks table"
    );
    assert_eq!(
        result.ops_reverted, 1,
        "should revert exactly 1 op (edit_block b1)"
    );
    assert_eq!(
        get_block_inner(&pool, b1.id).await.unwrap().content,
        Some("keep".into()),
        "b1 should revert to original"
    );
}

/// The materialized page-subtree walk must include DELETED
/// descendants. The restore's ops-to-revert scan intentionally does NOT
/// filter `deleted_at IS NULL` (see the NOTE in `restore_page_to_op_inner`):
/// restoring to a point before a delete means un-deleting that block, so
/// the walk must still reach it to sweep its ops. A walk using the
/// `Active` filter (the delete-cascade shape) would silently drop both the
/// child's edit and its delete from the revert set.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_sweeps_ops_on_deleted_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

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
    mat.flush_background().await.unwrap();

    // Target = the point right after the child was created.
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // AFTER the target: edit the child, then soft-DELETE it. At restore
    // time the child row is tombstoned, so only a deleted-inclusive
    // subtree walk can discover these two ops.
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    delete_block_inner(&pool, DEV, &mat, child.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.ops_reverted, 2,
        "both the edit and the delete on the (now-deleted) child must be \
         swept — the page-subtree walk must include deleted blocks"
    );
    assert_eq!(
        result.non_reversible_skipped, 0,
        "edit_block and delete_block are both reversible"
    );

    let restored = get_block_inner(&pool, child.id).await.unwrap();
    assert!(
        restored.deleted_at.is_none(),
        "child must be un-deleted by the restore (delete op reverted)"
    );
    assert_eq!(
        restored.content,
        Some("original".into()),
        "child content must revert to its pre-target state (edit op reverted)"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_global_scope() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();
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
    mat.flush_background().await.unwrap();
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

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Edit blocks on BOTH pages
    edit_block_inner(&pool, DEV, &mat, b1.id.clone(), "changed-1".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    edit_block_inner(&pool, DEV, &mat, b2.id.clone(), "changed-2".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Global restore
    let result =
        restore_page_to_op_inner(&pool, DEV, &mat, "__all__".into(), DEV.into(), target_seq)
            .await
            .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(result.ops_reverted, 2, "should revert edits on both pages");
    assert_eq!(
        get_block_inner(&pool, b1.id).await.unwrap().content,
        Some("orig-1".into()),
        "b1 should revert"
    );
    assert_eq!(
        get_block_inner(&pool, b2.id).await.unwrap().content,
        Some("orig-2".into()),
        "b2 should revert"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_no_ops_after_target() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();

    assert_eq!(
        result.ops_reverted, 0,
        "no ops after target should mean zero reverts"
    );
    assert_eq!(
        result.non_reversible_skipped, 0,
        "no non-reversible ops to skip"
    );
    assert!(result.results.is_empty(), "results should be empty");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_includes_nested_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create page → parent block → nested child block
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
    mat.flush_background().await.unwrap();

    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "parent-orig".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child-orig".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    // Record target after initial setup
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Edit both the parent and the nested child
    edit_block_inner(&pool, DEV, &mat, parent.id.clone(), "parent-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "child-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify both are edited
    assert_eq!(
        get_block_inner(&pool, parent.id.clone())
            .await
            .unwrap()
            .content,
        Some("parent-edited".into()),
        "parent should be edited before restore"
    );
    assert_eq!(
        get_block_inner(&pool, child.id.clone())
            .await
            .unwrap()
            .content,
        Some("child-edited".into()),
        "child should be edited before restore"
    );

    // Page-scoped restore — must find nested child too
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.ops_reverted, 2,
        "should revert both parent and nested child edits"
    );
    assert_eq!(
        get_block_inner(&pool, parent.id).await.unwrap().content,
        Some("parent-orig".into()),
        "parent should revert to original"
    );
    assert_eq!(
        get_block_inner(&pool, child.id).await.unwrap().content,
        Some("child-orig".into()),
        "nested child should revert to original (recursive CTE)"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_invalid_target_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    // Use a seq that doesn't exist in the op log
    let result =
        restore_page_to_op_inner(&pool, DEV, &mat, page.id.to_string(), DEV.into(), 999_999).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "restoring to a non-existent target_seq should return NotFound, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_verifies_reverse_ops_in_op_log() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page with two content blocks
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
    mat.flush_background().await.unwrap();

    let b1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "alpha".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let b2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "beta".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();

    // Record ops count and target after creates
    let ops_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops_before.last().unwrap().seq;

    // Edit both blocks (these will be reverted)
    edit_block_inner(&pool, DEV, &mat, b1.id.clone(), "alpha-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, b2.id.clone(), "beta-edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let ops_before_restore = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let count_before = ops_before_restore.len();

    // Restore to target — should revert both edits
    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page.id.to_string(),
        DEV.into(),
        target_seq,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(result.ops_reverted, 2, "should revert exactly 2 edit ops");

    // Fetch all ops after restore — should have 2 new reverse ops appended
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        ops_after.len(),
        count_before + 2,
        "should have appended exactly 2 reverse ops to the op log"
    );

    // Verify the reverse ops have correct op_type values
    let reverse_ops = &ops_after[count_before..];
    for rev_op in reverse_ops {
        assert_eq!(
            rev_op.op_type, "edit_block",
            "reverse of edit_block should be edit_block, got: {}",
            rev_op.op_type
        );
    }

    // Verify hash chain integrity: each op's parent_seqs references the
    // previous op's hash, and the hash is correctly computed.
    for i in 1..ops_after.len() {
        let prev = &ops_after[i - 1];
        let curr = &ops_after[i];

        // parent_seqs should reference the previous seq
        let parent_seqs_parsed = curr.parsed_parent_seqs().unwrap();
        assert!(
            parent_seqs_parsed.is_some(),
            "non-genesis op (seq {}) must have parent_seqs",
            curr.seq
        );
        let parents = parent_seqs_parsed.unwrap();
        assert_eq!(
            parents.len(),
            1,
            "Phase 1 linear chain — exactly one parent expected"
        );
        assert_eq!(
            parents[0],
            (prev.device_id.clone(), prev.seq),
            "parent_seqs should reference the immediately preceding op"
        );

        // Recompute the hash and verify it matches
        let expected_hash = agaric_core::hash::compute_op_hash(
            &curr.device_id,
            curr.seq,
            curr.parent_seqs.as_deref(),
            &curr.op_type,
            &curr.payload,
        );
        assert_eq!(
            curr.hash, expected_hash,
            "hash for op seq {} should match recomputed value",
            curr.seq
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_skips_delete_attachment() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page with a content block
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
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child block".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    // Add an attachment BEFORE the target point (so it's part of baseline)
    let att_id = "ATT_RESTORE_001";
    let att_ts = agaric_lib::db::now_ms();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(att_id)
    .bind(&child.id)
    .bind("image/png")
    .bind("photo.png")
    .bind(1024_i64)
    .bind("attachments/photo.png")
    .bind(att_ts)
    .execute(&pool)
    .await
    .unwrap();

    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: child.id.clone(),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 1024,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        att_ts,
    )
    .await
    .unwrap();

    // Record target seq AFTER the add_attachment
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Now delete the attachment AFTER the target (non-reversible op)
    let del_ts = agaric_lib::db::now_ms();
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            fs_path: "attachments/photo.png".into(),
            filename: "photo.png".into(),
        }),
        del_ts,
    )
    .await
    .unwrap();

    sqlx::query("DELETE FROM attachments WHERE id = ?")
        .bind(att_id)
        .execute(&pool)
        .await
        .unwrap();

    // Also edit the child block after target (this IS reversible)
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "child edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Restore using global scope (__all__) so the delete_attachment op is
    // discoverable — page-scoped queries filter by payload $.block_id which
    // delete_attachment payloads lack (they use $.attachment_id instead).
    let result =
        restore_page_to_op_inner(&pool, DEV, &mat, "__all__".into(), DEV.into(), target_seq)
            .await
            .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.non_reversible_skipped, 1,
        "should count exactly 1 non-reversible op (delete_attachment)"
    );
    assert_eq!(
        result.ops_reverted, 1,
        "should revert exactly 1 reversible op (edit_block)"
    );
    assert_eq!(
        get_block_inner(&pool, child.id).await.unwrap().content,
        Some("child block".into()),
        "child block content should revert to original"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_finds_delete_attachment_in_page_scope() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page with a child block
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
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child block".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Add an attachment to the child block BEFORE the target point
    let att_id = "ATT_B59_001";
    let att_ts = agaric_lib::db::now_ms();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(att_id)
    .bind(&child.id)
    .bind("image/png")
    .bind("photo.png")
    .bind(1024_i64)
    .bind("attachments/photo.png")
    .bind(att_ts)
    .execute(&pool)
    .await
    .unwrap();

    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: child.id.clone(),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 1024,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        att_ts,
    )
    .await
    .unwrap();

    // Record target seq AFTER the add_attachment
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops.last().unwrap().seq;

    // Delete the attachment AFTER the target point (the op only, keeping the
    // row so the attachments-based EXISTS subquery can still resolve it).
    let del_ts = agaric_lib::db::now_ms();
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            fs_path: "attachments/photo.png".into(),
            filename: "photo.png".into(),
        }),
        del_ts,
    )
    .await
    .unwrap();

    // Also edit the child block after target (reversible)
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "child edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // PAGE-SCOPED restore (not __all__) — before the page-scoped restore fix, the
    // delete_attachment op was silently missed because it has
    // $.attachment_id instead of $.block_id.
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
    mat.flush_background().await.unwrap();

    // delete_attachment is in the non_reversible list, so it should be
    // discovered (counted as skipped) rather than silently missed.
    assert_eq!(
        result.non_reversible_skipped, 1,
        "page-scoped restore should find the delete_attachment op"
    );
    assert_eq!(
        result.ops_reverted, 1,
        "should revert exactly 1 reversible op (edit_block)"
    );
    assert_eq!(
        get_block_inner(&pool, child.id).await.unwrap().content,
        Some("child block".into()),
        "child block content should revert to original"
    );
}

// -- page undo tests --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_finds_delete_attachment_op() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // 1. Create a page with a child block
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Attachment Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child block".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // 2. Add an attachment to the child block
    let att_id = "ATT_UNDO_001";
    // Explicit timestamps (instead of consecutive `now_rfc3339()`
    // calls) so the ATT and subsequent DEL op cannot share a millisecond and
    // make the (created_at, seq) ordering test-fragile. Sibling sites in this
    // file already use `append_local_op_at` with explicit strings; this
    // closes the last residual `now_rfc3339()` collision in the file.
    // Use timestamps in the far future so they're strictly after the
    // page/child `create_block` ops (which use real `now_rfc3339()`),
    // ensuring undo's "most recent op" lookup finds the attachment ops.
    let att_ts: i64 = 4_072_161_600_000;
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(att_id)
    .bind(&child.id)
    .bind("image/png")
    .bind("photo.png")
    .bind(1024_i64)
    .bind("attachments/photo.png")
    .bind(att_ts)
    .execute(&pool)
    .await
    .unwrap();

    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: child.id.clone(),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 1024,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        att_ts,
    )
    .await
    .unwrap();

    // 3. Delete the attachment (append delete_attachment op + soft-delete)
    // Explicit timestamp strictly after `att_ts` for deterministic
    // ordering (see comment at the att_ts declaration above).
    let del_ts: i64 = 4_072_161_601_000;
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            fs_path: "attachments/photo.png".into(),
            filename: "photo.png".into(),
        }),
        del_ts,
    )
    .await
    .unwrap();

    // A delete hard-deletes the row (C7, #345).
    sqlx::query("DELETE FROM attachments WHERE id = ?")
        .bind(att_id)
        .execute(&pool)
        .await
        .unwrap();

    // 4. Undo the page's newest group — the 1 s gap keeps the delete alone in
    // it, so the group is exactly the delete_attachment op.
    let mut results = undo_page_group_inner(&pool, DEV, &mat, page.id.clone().into_string(), 0, 0)
        .await
        .expect("undo should find delete_attachment op on the page");
    assert_eq!(results.len(), 1, "the delete alone forms the group");
    let result = results.remove(0);

    assert_eq!(
        result.new_op_type, "add_attachment",
        "reversing delete_attachment should produce add_attachment"
    );
    assert!(
        !result.is_redo,
        "attachment undo should not be flagged as redo"
    );

    // 5. Verify the attachment row is back.
    let restored: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = ?")
        .bind(att_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(restored, 1, "attachment should be restored after undo");
}

// Regression for the review fix: undo of a rename must restore the
// ORIGINAL filename. `reverse_rename_attachment` swaps old/new, so the
// reverse-apply path must read `new_filename` (the restore target); reading
// `old_filename` made undo a silent no-op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_restores_renamed_attachment_filename() {
    use sqlx::Row;

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();
    let child = create_block_inner(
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
    mat.flush_background().await.unwrap();

    // Seed an attachment row, then append its add op (far-future ts so the
    // rename op below is the most-recent op on the page for undo's lookup).
    let att_id = "ATT_RENAME_UNDO_1";
    let add_ts: i64 = 4_072_161_600_000;
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(att_id)
    .bind(&child.id)
    .bind("image/png")
    .bind("original.png")
    .bind(8_i64)
    .bind("attachments/original")
    .bind(add_ts)
    .execute(&pool)
    .await
    .unwrap();
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: child.id.clone(),
            mime_type: "image/png".into(),
            filename: "original.png".into(),
            size_bytes: 8,
            fs_path: "attachments/original".into(),
            content_hash: None,
        }),
        add_ts,
    )
    .await
    .unwrap();

    // Forward rename → "renamed.png" (op + row update mirror the command path).
    let rename_ts: i64 = 4_072_161_601_000;
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::RenameAttachment(agaric_store::op::RenameAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            old_filename: "original.png".into(),
            new_filename: "renamed.png".into(),
        }),
        rename_ts,
    )
    .await
    .unwrap();
    sqlx::query("UPDATE attachments SET filename = ? WHERE id = ?")
        .bind("renamed.png")
        .bind(att_id)
        .execute(&pool)
        .await
        .unwrap();

    // Undo the most-recent op (the rename).
    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "rename_attachment", att_id).await,
    )
    .await
    .expect("undo should find the rename_attachment op");
    assert_eq!(result.new_op_type, "rename_attachment");

    let row = sqlx::query("SELECT filename FROM attachments WHERE id = ?")
        .bind(att_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let filename: String = row.get("filename");
    assert_eq!(
        filename, "original.png",
        "undo of rename must restore the original filename, not no-op"
    );
}

// -- redo_page_op tests --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_page_op_reverses_undo_restoring_state() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_, child_ids) = create_page_with_children(&pool, &mat).await;

    // Edit child1
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Undo the edit
    let undo_result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "edit_block", child_ids[0].as_str()).await,
    )
    .await
    .unwrap();

    // Verify it's undone
    let after_undo = get_block_inner(&pool, child_ids[0].clone().into())
        .await
        .unwrap();
    assert_eq!(
        after_undo.content,
        Some("child one".into()),
        "content should revert after undo"
    );

    // Redo it
    let redo_result = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo_result.new_op_ref.device_id.clone(),
        undo_result.new_op_ref.seq,
    )
    .await
    .unwrap();

    assert!(redo_result.is_redo, "should be flagged as redo");
    assert_eq!(
        redo_result.new_op_type, "edit_block",
        "redo should produce edit_block op"
    );

    // Block should be back to "edited"
    let after_redo = get_block_inner(&pool, child_ids[0].clone().into())
        .await
        .unwrap();
    assert_eq!(
        after_redo.content,
        Some("edited".into()),
        "content should be restored after redo"
    );
}

// -- Full cycle test --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_cycle_create_edit_undo_redo() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create page + child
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
    mat.flush_background().await.unwrap();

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
    mat.flush_background().await.unwrap();

    // Edit
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "modified".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let after_edit = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after_edit.content,
        Some("modified".into()),
        "content should be modified after edit"
    );

    // Undo the edit (the most recent)
    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "edit_block", child.id.as_str()).await,
    )
    .await
    .unwrap();
    assert!(!undo.is_redo, "undo should not be flagged as redo");

    let after_undo = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after_undo.content,
        Some("original".into()),
        "undo should restore original content"
    );

    // Redo the undo
    let redo = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    assert!(redo.is_redo, "redo should be flagged as redo");

    let after_redo = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after_redo.content,
        Some("modified".into()),
        "redo should produce original edit result"
    );
}

// ======================================================================
// Extended Undo/Redo integration tests — Groups 1-4 (19 tests)
// ======================================================================

// -- Group 1: apply_reverse_in_tx — all variants (9 tests) --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_create_block_soft_deletes() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ephemeral".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Get the create_block op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let create_op = ops.iter().find(|o| o.op_type == "create_block").unwrap();

    // Revert the create (reverse = DeleteBlock → soft-deletes the block)
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: create_op.seq,
        }],
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 1, "should return one revert result");
    assert_eq!(
        results[0].new_op_type, "delete_block",
        "reverting create should produce delete_block"
    );
    assert_eq!(
        results[0].reversed_op_type, "create_block",
        "reversed_op_type must echo the create_block op_type being reverted"
    );

    // Verify the block is now soft-deleted
    let block = get_block_inner(&pool, created.id).await.unwrap();
    assert!(
        block.deleted_at.is_some(),
        "block should be soft-deleted after reverting create"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_delete_block_restores_with_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create parent + child
    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Child".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, parent.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify both are deleted
    let p_row = get_block_inner(&pool, parent.id.clone()).await.unwrap();
    assert!(p_row.deleted_at.is_some(), "parent should be deleted");

    // Get the delete_block op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let delete_op = ops.iter().find(|o| o.op_type == "delete_block").unwrap();

    // Revert the delete (reverse = RestoreBlock)
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: delete_op.seq,
        }],
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 1, "should return one revert result");
    assert_eq!(
        results[0].new_op_type, "restore_block",
        "reverting delete should produce restore_block"
    );

    // Verify both are restored
    let p_after = get_block_inner(&pool, parent.id.clone()).await.unwrap();
    assert!(
        p_after.deleted_at.is_none(),
        "parent should be restored after revert"
    );

    let c_after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert!(
        c_after.deleted_at.is_none(),
        "child should be restored after revert"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_move_block_restores_original_position() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create two parent pages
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
    mat.flush_background().await.unwrap();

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
    mat.flush_background().await.unwrap();

    // Create child under P1 at index 3 (0-based slot ⇒ provisional rank 4).
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "movable".into(),
        Some(p1.id.clone()),
        Some(3),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Move child to P2 at index 7, past the end.
    move_block_inner(&pool, DEV, &mat, child.id.clone(), Some(p2.id.clone()), 7)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify it's at P2.
    let before = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        before
            .parent_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(p2.id.as_str()),
        "block should be under P2 after move"
    );
    assert_eq!(before.position, Some(1), "the only block under P2");

    // Get the move_block op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let move_op = ops.iter().find(|o| o.op_type == "move_block").unwrap();

    // Revert the move
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: move_op.seq,
        }],
    )
    .await
    .unwrap();

    // Verify it's back at P1. The reverse move reads the original create
    // op (index 3) and restores that parent. #928: `apply_reverse_in_tx` now
    // reprojects the restored sibling group to dense 1-based positions (the
    // same densification the forward engine move runs), so the child — the SOLE
    // live block under P1 — converges to dense rank 1, NOT the gapped
    // provisional rank 4 the raw reverse UPDATE used to leave behind.
    let after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after
            .parent_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(p1.id.as_str()),
        "parent should be restored to P1"
    );
    assert_eq!(
        after.position,
        Some(1),
        "#928: sole restored child re-densifies to dense rank 1 after revert"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_add_tag_removes_association() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a tag block and a content block
    let tag = create_block_inner(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "my-tag".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let content = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "some text".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Add the tag
    add_tag_inner(&pool, DEV, &mat, content.id.clone(), tag.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify the tag is applied
    let before = sqlx::query("SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?")
        .bind(&content.id)
        .bind(&tag.id)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(before.is_some(), "tag should be applied");

    // Get the add_tag op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let add_tag_op = ops.iter().find(|o| o.op_type == "add_tag").unwrap();

    // Revert the add_tag (reverse = RemoveTag)
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: add_tag_op.seq,
        }],
    )
    .await
    .unwrap();

    // Verify the tag is removed
    let after = sqlx::query("SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?")
        .bind(&content.id)
        .bind(&tag.id)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(after.is_none(), "tag should be removed after revert");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_remove_tag_restores_association() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create tag + content
    let tag = create_block_inner(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "my-tag".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let content = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "some text".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Add tag, then remove tag
    add_tag_inner(&pool, DEV, &mat, content.id.clone(), tag.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    remove_tag_inner(&pool, DEV, &mat, content.id.clone(), tag.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify tag is removed
    let before = sqlx::query("SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?")
        .bind(&content.id)
        .bind(&tag.id)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(before.is_none(), "tag should be removed");

    // Get the remove_tag op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let remove_tag_op = ops.iter().find(|o| o.op_type == "remove_tag").unwrap();

    // Revert the remove_tag (reverse = AddTag)
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: remove_tag_op.seq,
        }],
    )
    .await
    .unwrap();

    // Verify the tag is restored
    let after = sqlx::query("SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?")
        .bind(&content.id)
        .bind(&tag.id)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(after.is_some(), "tag should be restored after revert");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_set_property_restores_prior_value() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set property to "high"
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

    // Set property to "low"
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "importance".into(),
        Some("low".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify it's "low"
    let props_before = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let p_before = props_before.iter().find(|p| p.key == "importance").unwrap();
    assert_eq!(
        p_before.value_text.as_deref(),
        Some("low"),
        "property value should be low before revert"
    );

    // Get the second set_property op (the one that set "low")
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "set_property").collect();
    let second_set = set_ops.last().unwrap();

    // Revert the second set (should restore "high")
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: second_set.seq,
        }],
    )
    .await
    .unwrap();

    // Verify it's back to "high"
    let props_after = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let p_after = props_after.iter().find(|p| p.key == "importance").unwrap();
    assert_eq!(
        p_after.value_text.as_deref(),
        Some("high"),
        "value should be restored to 'high' after reverting second set"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_set_property_first_produces_delete() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set property "color" = "red" (first set, no prior)
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "color".into(),
        Some("red".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Get the set_property op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_op = ops.iter().find(|o| o.op_type == "set_property").unwrap();

    // Revert the first set (no prior → reverse = DeleteProperty)
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: set_op.seq,
        }],
    )
    .await
    .unwrap();

    // Verify the property row no longer exists
    let props = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props.iter().all(|p| p.key != "color"),
        "property 'color' should be deleted after reverting first set"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_delete_property_restores_value() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set property "meeting_date" with value_date
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "meeting_date".into(),
        None,
        None,
        Some("2025-06-15".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Delete the property
    delete_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "meeting_date".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify property is gone
    let props_before = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        props_before.iter().all(|p| p.key != "meeting_date"),
        "property 'meeting_date' should be deleted"
    );

    // Get the delete_property op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let del_op = ops.iter().find(|o| o.op_type == "delete_property").unwrap();

    // Revert the delete (reverse = SetProperty with prior value)
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: del_op.seq,
        }],
    )
    .await
    .unwrap();

    // Verify the property is restored with value_date="2025-06-15"
    let props_after = get_properties_inner(&pool, block.id.clone()).await.unwrap();
    let due = props_after
        .iter()
        .find(|p| p.key == "meeting_date")
        .expect("property 'meeting_date' should be restored after reverting delete");
    assert_eq!(
        due.value_date.as_deref(),
        Some("2025-06-15"),
        "value_date should be restored to '2025-06-15'"
    );
}

/// C7: reverting an `add_attachment` must HARD-delete the row,
/// matching the runtime / materializer model
/// (`materializer::handlers::apply_delete_attachment_tx` runs
/// `DELETE FROM attachments`). Undo was previously the only producer of
/// soft-deleted attachment rows, and because `list_attachments_*` has no
/// `deleted_at` filter, a soft-delete left a tombstone visible in
/// listings that was never GC'd. After undo the row must be GONE, not
/// merely stamped with `deleted_at`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_add_attachment_hard_deletes_row() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block (needed for FK)
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Manually insert an attachment row
    let att_id = "ATT_TEST_001";
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(att_id)
    .bind(&block.id)
    .bind("image/png")
    .bind("photo.png")
    .bind(1024_i64)
    .bind("attachments/photo.png")
    .bind(FIXED_TS)
    .execute(&pool)
    .await
    .unwrap();

    // Append add_attachment op via op_log
    op_log::append_local_op_at(
        &pool,
        DEV,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: block.id.clone(),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 1024,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await
    .unwrap();

    // Get the add_attachment op
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let add_att_op = ops.iter().find(|o| o.op_type == "add_attachment").unwrap();

    // Revert the add_attachment (reverse = DeleteAttachment → hard-delete)
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: add_att_op.seq,
        }],
    )
    .await
    .unwrap();

    // C7: the row must be HARD-deleted — gone, not soft-deleted. A
    // lingering (`deleted_at IS NOT NULL`) tombstone would leak into
    // unfiltered `list_attachments_*` listings and never be GC'd.
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = ?")
        .bind(att_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        remaining, 0,
        "C7: reverting add_attachment must hard-DELETE the row, not soft-delete it"
    );
}

// -- Group 2: Error paths --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_nonexistent_undo_op_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = redo_page_op_inner(&pool, DEV, &mat, "FAKE".into(), 9999).await;

    assert!(result.is_err(), "redo with nonexistent op should fail");
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_empty_list_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let results = revert_ops_inner(&pool, DEV, &mat, vec![]).await.unwrap();

    assert!(
        results.is_empty(),
        "reverting empty list should return empty vec"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_mixed_reversible_non_reversible_rejects_all() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block and edit it (reversible op)
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "start".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(&pool, DEV, &mat, block.id.clone(), "edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Create another block, delete it, purge it (non-reversible)
    let doomed = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, doomed.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    purge_block_inner(&pool, DEV, &mat, doomed.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Gather op refs
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let edit_op = ops.iter().find(|o| o.op_type == "edit_block").unwrap();
    let purge_op = ops.iter().find(|o| o.op_type == "purge_block").unwrap();

    // Record op_log count before attempt
    let count_before = ops.len();

    // Try to revert both — should fail because purge is non-reversible
    let result = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![
            OpRef {
                device_id: DEV.into(),
                seq: edit_op.seq,
            },
            OpRef {
                device_id: DEV.into(),
                seq: purge_op.seq,
            },
        ],
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NonReversible { .. })),
        "should fail with NonReversible, got: {result:?}"
    );

    // Verify the edit was NOT reversed (block content unchanged)
    let after = get_block_inner(&pool, block.id).await.unwrap();
    assert_eq!(
        after.content,
        Some("edited".into()),
        "edit should NOT be reversed when batch is rejected"
    );

    // Verify op_log count unchanged
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(
        count_before,
        ops_after.len(),
        "no new ops should be appended when batch is rejected"
    );
}

// -- Group 3: list_page_history edge cases (3 tests) --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_deep_nesting_includes_grandchildren() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create: page → child → grandchild → great-grandchild
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Root".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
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
    mat.flush_background().await.unwrap();

    let grandchild = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "grandchild".into(),
        Some(child.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let great_grandchild = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "great-grandchild".into(),
        Some(grandchild.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Edit each to add more ops
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "child-edited".into())
        .await
        .unwrap();
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        grandchild.id.clone(),
        "grandchild-edited".into(),
    )
    .await
    .unwrap();
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        great_grandchild.id.clone(),
        "gg-edited".into(),
    )
    .await
    .unwrap();

    let result = list_page_history_inner(
        &pool,
        page.id.clone().into_string(),
        None,
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    // 4 creates + 3 edits = 7 ops
    assert_eq!(
        result.items.len(),
        7,
        "should include ops for all 4 levels of nesting"
    );

    // Verify all block IDs are from the page tree
    let valid_ids = [
        page.id.clone(),
        child.id.clone(),
        grandchild.id.clone(),
        great_grandchild.id.clone(),
    ];
    for entry in &result.items {
        let payload: serde_json::Value = serde_json::from_str(&entry.payload).unwrap();
        let block_id = payload["block_id"].as_str().unwrap();
        assert!(
            valid_ids.iter().any(|id| id == block_id),
            "op should be for a block in the page tree, got: {block_id}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_includes_ops_for_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create page + child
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
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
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
    mat.flush_background().await.unwrap();

    // Edit child
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "edited-child".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Delete child
    delete_block_inner(&pool, DEV, &mat, child.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let result = list_page_history_inner(
        &pool,
        page.id.clone().into_string(),
        None,
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    // Ops: create page + create child + edit child + delete child = 4
    assert_eq!(
        result.items.len(),
        4,
        "should include ops for deleted blocks too"
    );

    let op_types: Vec<&str> = result.items.iter().map(|e| e.op_type.as_str()).collect();
    assert!(
        op_types.contains(&"create_block"),
        "should include create_block ops"
    );
    assert!(
        op_types.contains(&"edit_block"),
        "should include edit_block ops"
    );
    assert!(
        op_types.contains(&"delete_block"),
        "should include delete_block ops"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_empty_page_returns_only_create() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Empty Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let result = list_page_history_inner(
        &pool,
        page.id.clone().into_string(),
        None,
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        result.items.len(),
        1,
        "empty page should have exactly 1 op (the create_block)"
    );
    assert_eq!(
        result.items[0].op_type, "create_block",
        "most recent op should be create_block"
    );
}

// -- Group 4: Multi-step cycles (2 tests) --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_redo_undo_redo_full_cycle_multiple_edits() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create page + child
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
    mat.flush_background().await.unwrap();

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
    mat.flush_background().await.unwrap();

    // Edit to "v1", then "v2"
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "v1".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let edit_v1 = newest_op_ref(&pool, "edit_block", child.id.as_str()).await;

    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "v2".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();
    let edit_v2 = newest_op_ref(&pool, "edit_block", child.id.as_str()).await;

    // 1) undo edit "v2" → content="v1"
    let undo1 = undo_op_inner(&pool, DEV, &mat, edit_v2).await.unwrap();
    let after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v1".into()),
        "after first undo, content should be v1"
    );

    // 2) undo edit "v1" → content="original"
    let undo2 = undo_op_inner(&pool, DEV, &mat, edit_v1).await.unwrap();
    let after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("original".into()),
        "after second undo, content should be original"
    );

    // 3) redo the second undo → reverses the undo2 op → content="v1"
    let _redo1 = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo2.new_op_ref.device_id.clone(),
        undo2.new_op_ref.seq,
    )
    .await
    .unwrap();
    let after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v1".into()),
        "after first redo, content should be v1"
    );

    // 4) redo the first undo → reverses the undo1 op → content="v2"
    let _redo2 = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo1.new_op_ref.device_id.clone(),
        undo1.new_op_ref.seq,
    )
    .await
    .unwrap();
    let after = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v2".into()),
        "after second redo, content should be v2"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_from_different_devices() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with DEV
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Manually append an edit_block op from "device-B".
    // Use a far-future timestamp so it sorts AFTER the create_block op
    // from DEV (whose created_at is now_rfc3339()). The reverse lookup
    // needs to find the create op *before* this edit in temporal order.
    let edit_payload = OpPayload::EditBlock(EditBlockPayload {
        block_id: block.id.clone(),
        to_text: "from-device-B".into(),
        prev_edit: None,
        prior_text: None,
    });
    let device_b_op =
        op_log::append_local_op_at(&pool, "device-B", edit_payload, 4_070_908_800_000)
            .await
            .unwrap();

    // Manually apply the edit to the blocks table (op_log doesn't do this)
    sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
        .bind("from-device-B")
        .bind(&block.id)
        .execute(&pool)
        .await
        .unwrap();

    // Verify content is "from-device-B"
    let before = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        before.content,
        Some("from-device-B".into()),
        "content should reflect device-B edit"
    );

    // Get the create_block op from DEV
    let dev_ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let create_op = dev_ops
        .iter()
        .find(|o| o.op_type == "create_block")
        .unwrap();

    // Revert both ops: edit from device-B and create from DEV
    // revert_ops_inner sorts newest-first: device-B edit (newer) then DEV create
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![
            OpRef {
                device_id: "device-B".into(),
                seq: device_b_op.seq,
            },
            OpRef {
                device_id: DEV.into(),
                seq: create_op.seq,
            },
        ],
    )
    .await
    .unwrap();

    assert_eq!(results.len(), 2, "should have two results");

    // After reverting device-B's edit: content should be "original"
    // After reverting DEV's create: block should be soft-deleted
    let after = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert!(
        after.deleted_at.is_some(),
        "block should be soft-deleted after reverting create"
    );
}

// -- Group 5: Additional integration tests (5 tests) --

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_includes_ops_after_block_moved_to_different_page() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create page A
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
    mat.flush_background().await.unwrap();

    // Create page B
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
    mat.flush_background().await.unwrap();

    // Create child under page A
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child text".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Edit child while under page A
    edit_block_inner(&pool, DEV, &mat, child.id.clone(), "edited child".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Move child to page B
    move_block_inner(
        &pool,
        DEV,
        &mat,
        child.id.clone(),
        Some(page_b.id.clone()),
        1,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Query page A history — child is no longer under A
    let history_a = list_page_history_inner(
        &pool,
        page_a.id.clone().into_string(),
        None,
        &test_space_scope(),
        None,
        Some(50),
    )
    .await
    .unwrap();

    // Query page B history — child is now under B
    let history_b = list_page_history_inner(
        &pool,
        page_b.id.clone().into_string(),
        None,
        &test_space_scope(),
        None,
        Some(50),
    )
    .await
    .unwrap();

    // Verify page B contains the child's ops (create, edit, move)
    let child_ops_in_b: Vec<_> = history_b
        .items
        .iter()
        .filter(|e| {
            let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap_or_default();
            payload.get("block_id").and_then(|v| v.as_str()) == Some(child.id.as_str())
        })
        .collect();

    // The child is now under B, so all ops for child should appear in B's history.
    assert_eq!(
        child_ops_in_b.len(),
        3,
        "page B history should include all 3 ops for the moved child (create, edit, move)"
    );

    // Page A should NOT include the child's ops anymore (child is no longer a descendant)
    let child_ops_in_a: Vec<_> = history_a
        .items
        .iter()
        .filter(|e| {
            let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap_or_default();
            payload.get("block_id").and_then(|v| v.as_str()) == Some(child.id.as_str())
        })
        .collect();
    assert!(
        child_ops_in_a.is_empty(),
        "page A history should NOT include ops for child that moved away"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_reverses_delete_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child content".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Delete the child
    delete_block_inner(&pool, DEV, &mat, child.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify deleted
    let deleted = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert!(deleted.deleted_at.is_some(), "child should be deleted");

    // Undo the delete
    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_block", child.id.as_str()).await,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.new_op_type, "restore_block",
        "undo of delete should produce restore"
    );

    // Verify restored
    let restored = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert!(
        restored.deleted_at.is_none(),
        "child should be restored after undo"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_reverses_move_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    let parent_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Parent A".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let parent_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Parent B".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "moveable".into(),
        Some(parent_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Move child from parent_a to parent_b
    move_block_inner(
        &pool,
        DEV,
        &mat,
        child.id.clone(),
        Some(parent_b.id.clone()),
        5,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify moved
    let moved = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        moved
            .parent_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(parent_b.id.as_str()),
        "block should be under parent_b after move"
    );

    // Undo the move
    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "move_block", child.id.as_str()).await,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.new_op_type, "move_block",
        "undo of move should produce move"
    );

    // Verify moved back
    let restored = get_block_inner(&pool, child.id.clone()).await.unwrap();
    assert_eq!(
        restored
            .parent_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(parent_a.id.as_str()),
        "child should be back under parent A"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_reverses_add_tag() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    let tag = create_block_inner(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "important".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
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
    mat.flush_background().await.unwrap();

    // Add tag to child
    add_tag_inner(&pool, DEV, &mat, child.id.clone(), tag.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Verify tag exists
    let count_before: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(&child.id)
            .bind(&tag.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count_before, 1, "tag should be applied before undo");

    // Undo the add_tag
    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "add_tag", child.id.as_str()).await,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.new_op_type, "remove_tag",
        "undoing add_tag should produce remove_tag"
    );

    // Verify tag removed
    let count_after: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(&child.id)
            .bind(&tag.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count_after, 0, "tag should be removed after undo");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_reverses_set_property() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();

    let child = create_block_inner(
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
    mat.flush_background().await.unwrap();

    // Set property
    set_property_inner(
        &pool,
        DEV,
        &mat,
        child.id.as_str().into(),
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

    // Verify property exists
    let props = get_properties_inner(&pool, child.id.clone()).await.unwrap();
    assert!(
        props
            .iter()
            .any(|p| p.key == "importance" && p.value_text.as_deref() == Some("high")),
        "importance property should be set to high"
    );

    // Undo the set_property — should produce delete_property since it was the first set
    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "set_property", child.id.as_str()).await,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        result.new_op_type, "delete_property",
        "undoing first set_property should produce delete_property"
    );

    // Verify property removed
    let props_after = get_properties_inner(&pool, child.id.clone()).await.unwrap();
    assert!(
        !props_after.iter().any(|p| p.key == "importance"),
        "property should be removed after undo"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sequential_undo_from_multiple_devices() {
    // Previously concurrent via tokio::spawn + join! (flaky ~0.03% due to
    // SQLite BEGIN IMMEDIATE scheduling). Made deterministic: sequential
    // undo from two devices proves multi-device undo safety without races.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a page and two child blocks
    let page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Multi-device Undo Page".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child_a = create_block_inner(
        &pool,
        "device-A",
        &mat,
        "content".into(),
        "Block from device-A".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let child_b = create_block_inner(
        &pool,
        "device-B",
        &mat,
        "content".into(),
        "Block from device-B".into(),
        Some(page.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Edit both blocks from their respective devices
    edit_block_inner(
        &pool,
        "device-A",
        &mat,
        child_a.id.clone(),
        "A-edited".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    edit_block_inner(
        &pool,
        "device-B",
        &mat,
        child_b.id.clone(),
        "B-edited".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify pre-undo state
    let a_before = get_block_inner(&pool, child_a.id.clone()).await.unwrap();
    let b_before = get_block_inner(&pool, child_b.id.clone()).await.unwrap();
    assert_eq!(
        a_before.content,
        Some("A-edited".into()),
        "child A should have edited content"
    );
    assert_eq!(
        b_before.content,
        Some("B-edited".into()),
        "child B should have edited content"
    );

    // Sequential undo from two devices: device-B undoes its edit, then
    // device-A undoes its own.
    let result_b = undo_op_inner(
        &pool,
        "device-B",
        &mat,
        newest_op_ref(&pool, "edit_block", child_b.id.as_str()).await,
    )
    .await
    .expect("undo edit_b should succeed");
    assert!(
        !result_b.is_redo,
        "first undo should not be flagged as redo"
    );

    let result_a = undo_op_inner(
        &pool,
        "device-A",
        &mat,
        newest_op_ref(&pool, "edit_block", child_a.id.as_str()).await,
    )
    .await
    .expect("undo edit_a should succeed");
    assert!(
        !result_a.is_redo,
        "second undo should not be flagged as redo"
    );

    // They should have different op refs (no duplicate ops)
    assert_ne!(
        result_a.new_op_ref, result_b.new_op_ref,
        "sequential undos from different devices should produce distinct ops"
    );

    // Verify both blocks reverted to pre-edit state
    let a_after = get_block_inner(&pool, child_a.id.clone()).await.unwrap();
    let b_after = get_block_inner(&pool, child_b.id.clone()).await.unwrap();
    assert_eq!(
        a_after.content,
        Some("Block from device-A".into()),
        "child A should be reverted"
    );
    assert_eq!(
        b_after.content,
        Some("Block from device-B".into()),
        "child B should be reverted"
    );

    // Verify op_log integrity: 2 create + 2 edit + 2 undo = 6 ops
    let total_ops: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE json_extract(payload, '$.block_id') IN \
         (SELECT id FROM blocks WHERE parent_id = ?)",
        page.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        total_ops, 6,
        "expected exactly 6 ops (2 creates + 2 edits + 2 undos), got {total_ops}"
    );
}

// ── #129: rows_affected checks in apply_reverse_in_tx ────────────

#[tokio::test]
async fn apply_reverse_remove_tag_on_nonexistent_is_idempotent() {
    let (pool, _dir) = test_pool().await;
    let mut tx = pool.begin().await.unwrap();

    let payload = OpPayload::RemoveTag(RemoveTagPayload {
        block_id: BlockId::test_id("GHOST_BLK"),
        tag_id: BlockId::test_id("GHOST_TAG"),
    });
    let result = apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &payload,
        agaric_lib::db::now_ms(),
        None,
    )
    .await;

    // RemoveTag is intentionally idempotent: deleting a nonexistent
    // association is a harmless no-op, symmetric with AddTag's INSERT OR IGNORE.
    assert!(
        result.is_ok(),
        "removing a nonexistent tag association should succeed (idempotent), got: {result:?}"
    );
}

#[tokio::test]
async fn apply_reverse_delete_property_on_nonexistent_is_idempotent() {
    let (pool, _dir) = test_pool().await;
    let mut tx = pool.begin().await.unwrap();

    let payload = OpPayload::DeleteProperty(DeletePropertyPayload {
        block_id: BlockId::test_id("GHOST_BLK"),
        key: "priority".into(),
        prior: None,
    });
    let result = apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &payload,
        agaric_lib::db::now_ms(),
        None,
    )
    .await;

    // I-CommandsCRUD-10: DeleteProperty's reverse is intentionally idempotent —
    // its forward counterpart (SetProperty) is already idempotent (INSERT OR
    // REPLACE), and a strict NotFound here would abort `revert_ops_inner`
    // batches when a property had been manually cleared between the original
    // op and the undo.
    assert!(
        result.is_ok(),
        "deleting a nonexistent property should succeed (idempotent), got: {result:?}"
    );
}

#[tokio::test]
async fn apply_reverse_delete_attachment_on_nonexistent_is_idempotent() {
    let (pool, _dir) = test_pool().await;
    let mut tx = pool.begin().await.unwrap();

    let payload = OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
        attachment_id: BlockId::test_id("ATT_GHOST"),
        fs_path: "attachments/ghost.bin".into(),
        filename: "ghost.bin".into(),
    });
    let result = apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &payload,
        agaric_lib::db::now_ms(),
        None,
    )
    .await;

    // I-CommandsCRUD-10: DeleteAttachment's reverse is intentionally idempotent —
    // its forward counterpart (AddAttachment) is already idempotent (INSERT OR
    // REPLACE), and a strict NotFound here would abort `revert_ops_inner`
    // batches when an attachment had been manually purged between the
    // original op and the undo. C7: the reverse now hard-DELETEs;
    // `DELETE ... WHERE id = ?` on a missing row is a 0-row no-op, so it
    // stays idempotent.
    assert!(
        result.is_ok(),
        "hard-deleting a nonexistent attachment should succeed (idempotent), got: {result:?}"
    );
}

// ======================================================================
// Apply_reverse_in_tx must route column-backed property keys to
// their `blocks` columns, never into `block_properties` (which would be
// aborted by the migration-0088 `key_not_reserved` CHECK for reserved
// keys, or silently desync `blocks.space_id` for `space`).
// ======================================================================

/// #604 (direct, materializer-free): drive `apply_reverse_in_tx` inside a
/// bare transaction so the assertions pin the IN-TX routing itself — a
/// post-commit materializer dispatch cannot mask a wrong write here.
///
/// Covers all three routing shapes:
/// 1. reverse `SetProperty` of a reserved key → UPDATE the same-named
///    `blocks` column (pre-fix: INSERT into block_properties → CHECK abort);
/// 2. reverse `DeleteProperty` of a reserved key → NULL the column
///    (pre-fix: 0-row DELETE no-op left the column stale);
/// 3. reverse `SetProperty` of `space` → stamp `blocks.space_id` for the whole
///    owning-page group; its reverse `DeleteProperty` leaves it.
#[tokio::test]
async fn apply_reverse_routes_column_backed_keys_to_blocks_columns_604() {
    let (pool, _dir) = test_pool().await;

    let block_id = BlockId::test_id("B604BLK");
    insert_block(&pool, block_id.as_str(), "content", "task", None, Some(1)).await;
    sqlx::query(
        "UPDATE blocks SET todo_state = 'DONE', scheduled_date = '2025-05-05' WHERE id = ?",
    )
    .bind(block_id.as_str())
    .execute(&pool)
    .await
    .unwrap();

    // Owning-page group for the `space` fan-out checks.
    ensure_test_space(&pool).await;
    let page_id = BlockId::test_id("B604PAGE");
    let child_id = BlockId::test_id("B604CHLD");
    insert_block(&pool, page_id.as_str(), "page", "P", None, Some(1)).await;
    insert_block(
        &pool,
        child_id.as_str(),
        "content",
        "c",
        Some(page_id.as_str()),
        Some(1),
    )
    .await;

    let mut tx = pool.begin().await.unwrap();

    // 1. Reverse SetProperty(todo_state="TODO") — e.g. undo of a later
    //    set_todo_state with this prior value.
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &OpPayload::SetProperty(SetPropertyPayload {
            block_id: block_id.clone(),
            key: "todo_state".into(),
            value_text: Some("TODO".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .expect("reverse SetProperty(todo_state) must not hit the 0088 CHECK");

    // 2. Reverse SetProperty(due_date) — date keys carry value_date.
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &OpPayload::SetProperty(SetPropertyPayload {
            block_id: block_id.clone(),
            key: "due_date".into(),
            value_text: None,
            value_num: None,
            value_date: Some("2025-03-04".into()),
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .expect("reverse SetProperty(due_date) must not hit the 0088 CHECK");

    // 3. Reverse DeleteProperty(scheduled_date) — undo of a first-set must
    //    NULL the column (the pre-fix DELETE on block_properties was a
    //    silent no-op that left the column populated).
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: block_id.clone(),
            key: "scheduled_date".into(),
            prior: None,
        }),
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .unwrap();

    // 4. Reverse SetProperty(space) — stamps space_id for the page group.
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &OpPayload::SetProperty(SetPropertyPayload {
            block_id: page_id.clone(),
            key: "space".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: Some(BlockId::from_trusted(TEST_SPACE_ID)),
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .expect("reverse SetProperty(space) must not hit the 0088 CHECK");

    tx.commit().await.unwrap();

    let row: (Option<String>, Option<String>, Option<String>) =
        sqlx::query_as("SELECT todo_state, due_date, scheduled_date FROM blocks WHERE id = ?")
            .bind(block_id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        row.0.as_deref(),
        Some("TODO"),
        "reverse SetProperty(todo_state) must restore blocks.todo_state"
    );
    assert_eq!(
        row.1.as_deref(),
        Some("2025-03-04"),
        "reverse SetProperty(due_date) must restore blocks.due_date"
    );
    assert_eq!(
        row.2, None,
        "reverse DeleteProperty(scheduled_date) must NULL blocks.scheduled_date"
    );

    for id in [page_id.as_str(), child_id.as_str()] {
        let space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            space.as_deref(),
            Some(TEST_SPACE_ID),
            "reverse SetProperty(space) must stamp space_id for the whole page group ({id})"
        );
    }

    // 5. Reverse DeleteProperty(space) — undo of a first space assignment
    //    leaves the space: the undo of the page's create finds its doc by it.
    let mut tx = pool.begin().await.unwrap();
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: page_id.clone(),
            key: "space".into(),
            prior: None,
        }),
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    for id in [page_id.as_str(), child_id.as_str()] {
        let space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            space.as_deref(),
            Some(TEST_SPACE_ID),
            "reverse DeleteProperty(space) must leave the page group in its space ({id})"
        );
    }

    // No column-backed key may have leaked into block_properties.
    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties \
         WHERE key IN ('todo_state', 'priority', 'due_date', 'scheduled_date', 'space')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        leaked, 0,
        "no column-backed key may be written to block_properties by undo"
    );
}

/// #604 (end-to-end): undoing a `set_property(todo_state)` that had a
/// prior value must restore `blocks.todo_state` to that prior value via
/// `revert_ops_inner`. Pre-fix this errored mid-undo: the reverse
/// SetProperty tried to INSERT `todo_state` into `block_properties` and
/// was aborted by the migration-0088 CHECK.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_set_todo_state_restores_blocks_column_604() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    for state in ["TODO", "DONE"] {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.id.as_str().into(),
            "todo_state".into(),
            Some(state.into()),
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

    // Revert the second set (the one that set "DONE").
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    // Since #5394 the sets also stamp `created_at` / `completed_at`.
    let set_ops: Vec<_> = ops
        .iter()
        .filter(|o| {
            o.op_type == "set_property"
                && serde_json::from_str::<serde_json::Value>(&o.payload).unwrap()["key"]
                    == "todo_state"
        })
        .collect();
    let second_set = set_ops.last().unwrap();
    let undo_results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: second_set.seq,
        }],
    )
    .await
    .expect("undo of set_property(todo_state) must not hit the 0088 CHECK");
    mat.flush_background().await.unwrap();

    let todo_state: Option<String> =
        sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(block.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        todo_state.as_deref(),
        Some("TODO"),
        "undo must restore blocks.todo_state to the prior value"
    );

    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'todo_state'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        leaked, 0,
        "undo must not create a block_properties row for todo_state"
    );

    // #604 (other direction): redo of the undo flows through the same
    // compute_reverse → apply_reverse_in_tx → projection path and must
    // restore blocks.todo_state to "DONE" — again without leaking a
    // block_properties row.
    let redo = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo_results[0].new_op_ref.device_id.clone(),
        undo_results[0].new_op_ref.seq,
    )
    .await
    .expect("redo of undo(set_property(todo_state)) must not hit the 0088 CHECK");
    assert!(redo.is_redo, "should be flagged as redo");
    mat.flush_background().await.unwrap();

    let todo_state: Option<String> =
        sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
            .bind(block.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        todo_state.as_deref(),
        Some("DONE"),
        "redo must restore blocks.todo_state to the undone value"
    );
    let leaked_after_redo: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'todo_state'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        leaked_after_redo, 0,
        "redo must not create a block_properties row for todo_state"
    );
}

/// #604 (end-to-end): undoing the FIRST `set_property(due_date)` (no prior
/// value → reverse = `delete_property`) must NULL `blocks.due_date`.
/// Pre-fix the reverse ran a 0-row DELETE against `block_properties` and
/// left the column populated.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_first_set_due_date_clears_blocks_column_604() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "due_date".into(),
        None,
        None,
        Some("2025-06-15".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_op = ops.iter().find(|o| o.op_type == "set_property").unwrap();
    let results = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: set_op.seq,
        }],
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assert_eq!(
        results[0].new_op_type, "delete_property",
        "undoing a first set_property must produce delete_property"
    );

    let due_date: Option<String> = sqlx::query_scalar("SELECT due_date FROM blocks WHERE id = ?")
        .bind(block.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        due_date, None,
        "undo of the first set must NULL blocks.due_date"
    );

    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'due_date'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        leaked, 0,
        "undo must not create a block_properties row for due_date"
    );
}

/// #604 (end-to-end): undoing a space re-assignment must restore
/// `blocks.space_id` to the prior space and never write a
/// `block_properties(key='space')` row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_set_space_restores_space_id_604() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "P".into(), None, None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    for space in [TEST_SPACE_ID, TEST_SPACE_B_ID] {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            page.id.as_str().into(),
            "space".into(),
            None,
            None,
            None,
            Some(space.into()),
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
    }

    // Revert the second assignment (A → B); space_id must return to A.
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let set_ops: Vec<_> = ops.iter().filter(|o| o.op_type == "set_property").collect();
    let second_set = set_ops.last().unwrap();
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: second_set.seq,
        }],
    )
    .await
    .expect("undo of set_property(space) must not hit the 0088 CHECK");
    mat.flush_background().await.unwrap();

    let space_id: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(page.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        space_id.as_deref(),
        Some(TEST_SPACE_ID),
        "undo must restore blocks.space_id to the prior space"
    );

    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'space'",
    )
    .bind(page.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        leaked, 0,
        "undo must not create a block_properties row for space"
    );
}

// ======================================================================
// Phase 2 — SpaceScope parity test (commands/history.rs)
// ======================================================================
//
// Asserts that `list_page_history_inner` honours the `&SpaceScope`
// boundary in `__all__` (cross-page) mode: `Active(SpaceId)` narrows to
// the named space.
// Per-page mode is space-bound by `page_id` already, so the scope is a
// no-op there (ignored at the SQL bind site).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_page_history_scope_parity() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Two pages, one per space — each `create_block_inner` appends one
    // CreateBlock op so the cross-page history surfaces both.
    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;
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
    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, page_b.id.as_str(), TEST_SPACE_B_ID).await;

    let active_a = list_page_history_inner(
        &pool,
        "__all__".into(),
        None,
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
        None,
        Some(50),
    )
    .await
    .unwrap();
    let block_ids: std::collections::HashSet<String> = active_a
        .items
        .iter()
        .map(|e| {
            let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap();
            payload["block_id"].as_str().unwrap().to_owned()
        })
        .collect();
    assert_eq!(
        block_ids,
        std::collections::HashSet::from([page_a.id.as_str().to_owned()]),
        "Active(TEST_SPACE_ID) must restrict ops to space A's blocks"
    );

    mat.shutdown();
}

// ======================================================================
// Reverse RestoreBlock must refresh `space_id` in step with
// `page_id` (#533 parity with the forward path it mirrors). A reverse
// MoveBlock into another space is refused instead.
// ======================================================================

/// Seed two registered spaces, a page in each, and a child subtree under
/// the space-A page. Returns nothing — fixed ids are used by the callers.
async fn seed_two_space_pages_657(pool: &SqlitePool) {
    // Space blocks first (spaces.id FK → blocks.id, migration 0089).
    for (id, pos) in [("SPACEA657", 1i64), ("SPACEB657", 2i64)] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'space', NULL, ?, ?)",
        )
        .bind(id)
        .bind(pos)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }
    // One page per space.
    for (id, pos, space) in [
        ("PAGE1657", 3i64, "SPACEA657"),
        ("PAGE2657", 4i64, "SPACEB657"),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'page', 'p', NULL, ?, ?, ?)",
        )
        .bind(id)
        .bind(pos)
        .bind(id)
        .bind(space)
        .execute(pool)
        .await
        .unwrap();
    }
    // Child + grandchild under the space-A page.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES ('CHILD657', 'content', 'c', 'PAGE1657', 1, 'PAGE1657', 'SPACEA657')",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES ('GRAND657', 'content', 'g', 'CHILD657', 1, 'PAGE1657', 'SPACEA657')",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn page_and_space_of(pool: &SqlitePool, id: &str) -> (Option<String>, Option<String>) {
    let row = sqlx::query("SELECT page_id, space_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap();
    use sqlx::Row;
    (row.get("page_id"), row.get("space_id"))
}

/// Undoing a delete restores the subtree into a
/// page whose space assignment changed while the subtree was tombstoned —
/// the reverse arm must stamp the CURRENT space, not resurrect the stale one.
#[tokio::test]
async fn apply_reverse_restore_block_refreshes_space_id_657() {
    let (pool, _dir) = test_pool().await;
    seed_two_space_pages_657(&pool).await;

    // Tombstone the subtree as one cohort, then move its owning page to
    // space B while it sits in the trash.
    const COHORT_TS: i64 = 1_600_000_000_000;
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id IN ('CHILD657','GRAND657')")
        .bind(COHORT_TS)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET space_id = 'SPACEB657' WHERE id = 'PAGE1657'")
        .execute(&pool)
        .await
        .unwrap();

    let payload = OpPayload::RestoreBlock(agaric_store::op::RestoreBlockPayload {
        block_id: BlockId::test_id("CHILD657"),
        deleted_at_ref: COHORT_TS,
    });
    let mut tx = pool.begin().await.unwrap();
    apply_reverse_in_tx(
        &mut tx,
        &agaric_engine::loro::shared::LoroState::new(),
        DEV,
        &payload,
        agaric_lib::db::now_ms(),
        None,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    for id in ["CHILD657", "GRAND657"] {
        let (page_id, space_id) = page_and_space_of(&pool, id).await;
        assert_eq!(
            page_id.as_deref(),
            Some("PAGE1657"),
            "{id}: page_id refreshed"
        );
        assert_eq!(
            space_id.as_deref(),
            Some("SPACEB657"),
            "{id}: restored subtree must pick up the page's CURRENT space (#657)"
        );
    }
}

// ======================================================================
// Redo_page_op must verify its target is an undo op.
// ======================================================================

/// Handing redo a FORWARD op ref (here: the original edit, not the
/// undo) must be rejected with `Validation` — before the fix it happily
/// reversed the forward op and labelled the result `is_redo: true`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_rejects_forward_op_ref_659() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_page_id, child_ids) = create_page_with_children(&pool, &mat).await;
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // The forward edit op's ref.
    let edit_seq: i64 = sqlx::query_scalar(
        "SELECT MAX(seq) FROM op_log WHERE device_id = ? AND op_type = 'edit_block'",
    )
    .bind(DEV)
    .fetch_one(&pool)
    .await
    .unwrap();

    let result = redo_page_op_inner(&pool, DEV, &mat, DEV.into(), edit_seq).await;
    let err = result.expect_err("redo of a forward op must be rejected (#659)");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert!(
        err.to_string().contains("not"),
        "error should explain the target is not an undo op: {err}"
    );

    // The forward edit's effect must be untouched.
    let after = get_block_inner(&pool, child_ids[0].clone().into())
        .await
        .unwrap();
    assert_eq!(
        after.content,
        Some("edited".into()),
        "rejected redo must not mutate state (#659)"
    );
    mat.shutdown();
}

/// The legitimate path still works — undo stamps `is_undo = 1` and
/// redo accepts the ref. (The end-to-end behaviour is covered by the
/// existing redo tests; this pins the flag itself.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_are_flagged_is_undo_659() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_, child_ids) = create_page_with_children(&pool, &mat).await;
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "edit_block", child_ids[0].as_str()).await,
    )
    .await
    .unwrap();

    let flag: i64 =
        sqlx::query_scalar("SELECT is_undo FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&undo.new_op_ref.device_id)
            .bind(undo.new_op_ref.seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(flag, 1, "undo-produced ops must carry is_undo = 1 (#659)");

    // And the forward edit op is NOT flagged.
    let forward_flag: i64 = sqlx::query_scalar(
        "SELECT is_undo FROM op_log WHERE device_id = ? AND op_type = 'edit_block' \
         ORDER BY seq ASC LIMIT 1",
    )
    .bind(DEV)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(forward_flag, 0, "forward ops keep is_undo = 0 (#659)");
    mat.shutdown();
}

// ======================================================================
// undo_page_group tests
//
// The batched group-undo command resolves the page subtree + the group's
// op refs ONCE and reverts them in a single IMMEDIATE transaction. These
// tests pin:
//   * a multi-op group reverts every op newest-first in one tx, appending the
//     reverse ops to the op_log in application (newest-first) order,
//   * a single-op group degenerates to one reverse,
//   * an empty group (seed op doesn't exist) is a clean no-op, and
//   * a non-reversible op anywhere in the group rolls the WHOLE tx back with
//     no partial undo (no reverse ops leaked, live state untouched).
//
// The undo group is delimited by the SAME rule as `find_undo_group_inner`:
// a consecutive run of same-`device_id`, within-`window_ms` ops in the page's
// newest-first op stream. To make a group span exactly the ops we want, the
// tests exploit the same-device boundary: an op by a DIFFERENT device breaks
// the walk, so a block CREATED by one device and then EDITED by another yields
// a group of just the edits (the cross-device create is excluded).
// ======================================================================

const OTHER_DEV: &str = "test-device-OTHER";

/// Toggle the op-log immutability bypass sentinel so a test can rewrite
/// `op_log.created_at` to carve deterministic grouping windows.
async fn set_op_log_mutation_bypass(pool: &SqlitePool, on: bool) {
    let sql = if on {
        "INSERT INTO _op_log_mutation_allowed (token) VALUES (1)"
    } else {
        "DELETE FROM _op_log_mutation_allowed"
    };
    sqlx::query(sql).execute(pool).await.unwrap();
}

/// A multi-op group is reverted newest-first in a single tx; the reverse ops
/// land in the op_log in application order, all flagged `is_undo = 1`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_reverts_multi_op_group_newest_first() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Block created by OTHER_DEV (this create op breaks the same-device walk,
    // so it is NOT part of the group) then edited twice by DEV.
    let created = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v2".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Resolve the two DEV edit ops (v1 = lower seq, v2 = higher seq).
    let edit_seqs: Vec<i64> = sqlx::query_scalar(
        "SELECT seq FROM op_log WHERE device_id = ? AND op_type = 'edit_block' ORDER BY seq ASC",
    )
    .bind(DEV)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(edit_seqs.len(), 2, "expected exactly two DEV edit ops");
    let (edit_v1_seq, edit_v2_seq) = (edit_seqs[0], edit_seqs[1]);

    let ops_before = op_log::get_ops_since(&ReadPool(pool.clone()), OTHER_DEV, 0)
        .await
        .unwrap()
        .len()
        + op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
            .await
            .unwrap()
            .len();

    // Batch-undo the group. A large window guarantees the two same-device
    // edits group; the cross-device create bounds the group at 2.
    let results = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone().into_string(),
        0,
        1_000_000,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Exactly the two edits, newest-first: v2 then v1.
    assert_eq!(
        results.len(),
        2,
        "group must span the two same-device edits"
    );
    assert_eq!(
        results[0].reversed_op.seq, edit_v2_seq,
        "newest-first: the first reversed op must be the newest edit (v2)"
    );
    assert_eq!(
        results[1].reversed_op.seq, edit_v1_seq,
        "the second reversed op must be the older edit (v1)"
    );
    assert!(
        results.iter().all(|r| r.reversed_op_type == "edit_block"),
        "both reversed ops are edit_block"
    );

    // Materialized content is back to the pre-group value.
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v0".into()),
        "reverting the whole group restores the pre-group content"
    );

    // Two reverse ops appended, in application (newest-first) order, both
    // flagged is_undo = 1.
    let ops_after = op_log::get_ops_since(&ReadPool(pool.clone()), OTHER_DEV, 0)
        .await
        .unwrap()
        .len()
        + op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
            .await
            .unwrap()
            .len();
    assert_eq!(
        ops_after,
        ops_before + 2,
        "the batch appends exactly one reverse op per reverted op"
    );
    assert!(
        results[0].new_op_ref.seq < results[1].new_op_ref.seq,
        "reverse ops are appended in application order (v2's reverse before v1's)"
    );
    for r in &results {
        let is_undo: i64 =
            sqlx::query_scalar("SELECT is_undo FROM op_log WHERE device_id = ? AND seq = ?")
                .bind(&r.new_op_ref.device_id)
                .bind(r.new_op_ref.seq)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(is_undo, 1, "#659: batch reverse ops must carry is_undo = 1");
    }

    mat.shutdown();
}

/// Deleting keys the block never held, a freeform one and a
/// column-backed one, appends nothing, so the page's undo group still reverts
/// the edit beside them. Each delete used to append an op whose reverse is
/// `NotFound`, aborting the whole group.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_survives_deleting_absent_properties() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    for key in ["effort", "due_date"] {
        let deleted =
            delete_property_inner(&pool, DEV, &mat, created.id.as_str().into(), key.into())
                .await
                .unwrap();
        assert_eq!(deleted, Vec::<String>::new(), "{key}: nothing was deleted");
    }
    settle(&mat).await;

    let results = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone().into_string(),
        0,
        1_000_000,
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(results.len(), 1, "the group is the edit alone");
    assert_eq!(results[0].reversed_op_type, "edit_block");
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v0".into()));

    mat.shutdown();
}

/// What [`peer_set_properties_synced_to_a`] leaves on device A.
struct PeerSetProperties {
    pool: SqlitePool,
    mat: Materializer,
    page: BlockId,
    block: BlockId,
    _dir: tempfile::TempDir,
}

/// `status`, `due_date`, `repeat` and `repeat-count` on a block.
type PeerValues = (Option<String>, Option<String>, Option<String>, Option<f64>);

/// The values device B sets in [`peer_set_properties_synced_to_a`].
fn values_b_set() -> PeerValues {
    (
        Some("active".into()),
        Some("2026-09-10".into()),
        Some("daily".into()),
        Some(3.0),
    )
}

async fn peer_values(pool: &SqlitePool, block: &BlockId) -> PeerValues {
    let props = get_properties_inner(pool, block.clone()).await.unwrap();
    let prop = |key: &str| props.iter().find(|p| p.key == key);
    let due_date: Option<String> = sqlx::query_scalar("SELECT due_date FROM blocks WHERE id = ?")
        .bind(block.as_str())
        .fetch_one(pool)
        .await
        .unwrap();
    (
        prop("status").and_then(|p| p.value_text.clone()),
        due_date,
        prop("repeat").and_then(|p| p.value_text.clone()),
        prop("repeat-count").and_then(|p| p.value_num),
    )
}

/// Device B sets a freeform key, a column-backed one and a `repeat`
/// rule with its `repeat-count` bound on a block, and ships the space to A as
/// the catch-up does. The values reach A through the engine, so A's op log
/// holds no op that set them: the lookup a delete's undo used to rely on finds
/// nothing there.
async fn peer_set_properties_synced_to_a() -> PeerSetProperties {
    use agaric_sync::sync_protocol::loro_sync::{apply_remote, prepare_outgoing};

    let (pool_b, _dir_b) = test_pool().await;
    let mat_b = Materializer::new(pool_b.clone());
    agaric_lib::spaces::bootstrap::bootstrap_spaces(&pool_b, OTHER_DEV, &mat_b)
        .await
        .unwrap();
    let space = create_space_inner(&pool_b, OTHER_DEV, &mat_b, "Shared".into(), None)
        .await
        .unwrap();
    let page = create_page_in_space_inner(
        &pool_b,
        OTHER_DEV,
        &mat_b,
        None,
        "Plan".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    let block = create_block_inner(
        &pool_b,
        OTHER_DEV,
        &mat_b,
        "content".into(),
        "water the plants".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    for (key, text, num) in [
        ("status", Some("active"), None),
        ("repeat", Some("daily"), None),
        ("repeat-count", None, Some(3.0)),
    ] {
        set_property_inner(
            &pool_b,
            OTHER_DEV,
            &mat_b,
            block.as_str().into(),
            key.into(),
            text.map(String::from),
            num,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
    }
    set_due_date_inner(
        &pool_b,
        OTHER_DEV,
        &mat_b,
        block.as_str().into(),
        Some("2026-09-10".into()),
    )
    .await
    .unwrap();
    settle(&mat_b).await;
    let msg = prepare_outgoing(
        &pool_b,
        &mat_b.loro_state().registry,
        &doc_of(&SpaceId::from_trusted(space.as_str())),
        OTHER_DEV,
        None,
    )
    .await
    .unwrap();
    mat_b.shutdown();

    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap::bootstrap_spaces(&pool, DEV, &mat)
        .await
        .unwrap();
    apply_remote(&pool, &mat.loro_state().registry, DEV, msg)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        peer_values(&pool, &block).await,
        values_b_set(),
        "sanity: B's values reached A"
    );
    let ops_on_block: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE block_id = ?")
        .bind(block.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ops_on_block, 0, "sanity: no op on A set them");
    PeerSetProperties {
        pool,
        mat,
        page,
        block,
        _dir: dir,
    }
}

/// A deletes the values B set, then undoes the page's group: every
/// value comes back and the group reverts whole. Each delete's undo used to
/// look for a local `set_property` to restore, find none, and answer
/// `NotFound`, which aborted the group. Covers both writers (the command's
/// own delete and the `repeat` bound it deletes in the same transaction) and
/// the batch kernel the group undo runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_restores_properties_a_peer_set_5918() {
    let a = peer_set_properties_synced_to_a().await;
    for key in ["status", "due_date", "repeat"] {
        delete_property_inner(&a.pool, DEV, &a.mat, a.block.as_str().into(), key.into())
            .await
            .unwrap();
    }
    settle(&a.mat).await;
    assert_eq!(
        peer_values(&a.pool, &a.block).await,
        (None, None, None, None),
        "sanity: the deletes removed every value, `repeat-count` with its rule"
    );

    let results =
        undo_page_group_inner(&a.pool, DEV, &a.mat, a.page.as_str().to_owned(), 0, 60_000)
            .await
            .expect("#5918: undoing the deletes of a peer's values must not fail");
    settle(&a.mat).await;

    assert_eq!(
        results.len(),
        4,
        "the group is the four deletes, `repeat-count` among them"
    );
    assert_eq!(
        peer_values(&a.pool, &a.block).await,
        values_b_set(),
        "every value B set is back"
    );
    a.mat.shutdown();
}

/// A changes the values B set, then undoes the page's group: every
/// value B set is back. Each set's undo used to look for a local op that set
/// the key before it, find none, and clear the key instead. Covers a freeform
/// key, a column-backed one, and the batch kernel the group undo runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_restores_values_a_peer_set_6014() {
    let a = peer_set_properties_synced_to_a().await;
    set_property_inner(
        &a.pool,
        DEV,
        &a.mat,
        a.block.as_str().into(),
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
    set_due_date_inner(
        &a.pool,
        DEV,
        &a.mat,
        a.block.as_str().into(),
        Some("2026-12-24".into()),
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        peer_values(&a.pool, &a.block).await,
        (
            Some("done".into()),
            Some("2026-12-24".into()),
            Some("daily".into()),
            Some(3.0)
        ),
        "sanity: A changed `status` and `due_date`"
    );

    let results =
        undo_page_group_inner(&a.pool, DEV, &a.mat, a.page.as_str().to_owned(), 0, 60_000)
            .await
            .unwrap();
    settle(&a.mat).await;

    assert_eq!(results.len(), 2, "the group is the two sets");
    assert_eq!(
        peer_values(&a.pool, &a.block).await,
        values_b_set(),
        "every value B set is back"
    );
    a.mat.shutdown();
}

/// Clearing a date is a `set_property` with no value, so clearing the
/// date B set and undoing it brings the date back the same way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_restores_a_date_a_peer_set_after_a_clear_6014() {
    let a = peer_set_properties_synced_to_a().await;
    set_due_date_inner(&a.pool, DEV, &a.mat, a.block.as_str().into(), None)
        .await
        .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        peer_values(&a.pool, &a.block).await.1,
        None,
        "sanity: A cleared `due_date`"
    );

    undo_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        newest_op_ref(&a.pool, "set_property", a.block.as_str()).await,
    )
    .await
    .unwrap();
    settle(&a.mat).await;

    assert_eq!(
        peer_values(&a.pool, &a.block).await,
        values_b_set(),
        "`due_date` is back"
    );
    a.mat.shutdown();
}

/// A single-op group degenerates to one reverse.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_single_op_group_degenerates() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Cross-device create bounds the group; a single DEV edit forms a group
    // of exactly one.
    let created = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let results = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone().into_string(),
        0,
        1_000_000,
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(results.len(), 1, "single-op group reverts exactly one op");
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v0".into()),
        "the single edit is reverted to v0"
    );
    mat.shutdown();
}

/// An empty group (no undoable op since the bound) is a clean
/// no-op: no reverse ops, live state untouched (the IMMEDIATE tx rolls back).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_empty_group_is_noop() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "only".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let count_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap()
        .len();

    // Every op of the page is older than the bound → no group.
    let results = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone().into_string(),
        i64::MAX,
        1_000_000,
    )
    .await
    .unwrap();

    assert!(results.is_empty(), "no seed op → empty result");
    let count_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap()
        .len();
    assert_eq!(
        count_after, count_before,
        "an empty group must not append any op (tx rolled back)"
    );
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("only".into()), "live state untouched");
    mat.shutdown();
}

/// A non-reversible op anywhere in the group aborts the WHOLE batch before any
/// reverse is applied: no partial undo, no reverse ops leaked, live state
/// untouched. The group is forced to include a `purge_block` op (statically
/// non-reversible) by raw-inserting one on a still-live block so it stays in
/// the page's op scope — a real purge would delete the block and drop the op
/// out of scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_rolls_back_on_non_reversible() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Raw-insert a `purge_block` op for the STILL-LIVE block, newest in the
    // stream (highest seq), same device + created_at as the edit so it groups.
    let edit_ts: i64 = sqlx::query_scalar(
        "SELECT created_at FROM op_log WHERE device_id = ? ORDER BY seq DESC LIMIT 1",
    )
    .bind(DEV)
    .fetch_one(&pool)
    .await
    .unwrap();
    let next_seq: i64 =
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) + 1 FROM op_log WHERE device_id = ?")
            .bind(DEV)
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, is_undo) \
         VALUES (?, ?, NULL, ?, 'purge_block', '{}', ?, ?, 0)",
    )
    .bind(DEV)
    .bind(next_seq)
    .bind("test-hash-purge")
    .bind(edit_ts)
    .bind(created.id.as_str())
    .execute(&pool)
    .await
    .unwrap();

    let count_before = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap()
        .len();

    // The group seeds at the purge op (newest); the group also spans the edit +
    // create. The non-reversible purge must abort the whole batch.
    let result = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone().into_string(),
        0,
        1_000_000,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NonReversible { .. })),
        "a non-reversible op in the group must abort the batch; got: {result:?}"
    );

    // Tx rolled back: no reverse ops appended, live content unchanged.
    let count_after = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap()
        .len();
    assert_eq!(
        count_after, count_before,
        "aborted batch must not append any reverse op (whole tx rolled back)"
    );
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v1".into()),
        "no partial undo: the edit stays applied"
    );
    mat.shutdown();
}

/// #2190 DIFFERENTIAL: the fused batch enumeration must select EXACTLY the op
/// set `find_undo_group` sizes — same same-device rule, same chained (not
/// seed-anchored) `window_ms` gap, same `is_undo = 0` exclusion.
///
/// Fixture (newest-first undoable stream, all on one page, window = 1000 ms):
///   [raw is_undo=1 op]            ← excluded from the stream entirely
///   e4 (DEV, T+5100) ┐ group A (e4→e3 gap 100 ≤ 1000;
///   e3 (DEV, T+5000) ┘           e3→e2 gap 4900 > 1000 breaks)
///   e2 (DEV, T+100)  ┐ group B (e2→e1 gap 100)
///   e1 (DEV, T)      ┘
///   create (OTHER_DEV)            ← same-device boundary
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_enumeration_matches_find_undo_group_differential() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    const WINDOW: i64 = 1000;

    let created = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    for v in ["v1", "v2", "v3", "v4"] {
        edit_block_inner(&pool, DEV, &mat, created.id.clone(), v.into())
            .await
            .unwrap();
        settle(&mat).await;
    }

    // Rewrite the DEV edits' timestamps to carve the two windows.
    let edit_seqs: Vec<i64> = sqlx::query_scalar(
        "SELECT seq FROM op_log WHERE device_id = ? AND op_type = 'edit_block' ORDER BY seq ASC",
    )
    .bind(DEV)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(edit_seqs.len(), 4);
    let base: i64 = 2_000_000_000_000;
    set_op_log_mutation_bypass(&pool, true).await;
    for (seq, ts) in edit_seqs
        .iter()
        .zip([base, base + 100, base + 5000, base + 5100])
    {
        sqlx::query("UPDATE op_log SET created_at = ? WHERE device_id = ? AND seq = ?")
            .bind(ts)
            .bind(DEV)
            .bind(seq)
            .execute(&pool)
            .await
            .unwrap();
    }
    // Ensure the OTHER_DEV create sits BELOW group B in the newest-first order.
    sqlx::query("UPDATE op_log SET created_at = ? WHERE device_id = ?")
        .bind(base - 100)
        .bind(OTHER_DEV)
        .execute(&pool)
        .await
        .unwrap();
    set_op_log_mutation_bypass(&pool, false).await;
    // A raw is_undo = 1 op newer than everything: must be INVISIBLE to both
    // the sizing walk and the batch enumeration.
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, is_undo) \
         VALUES (?, ?, NULL, 'h-undo-noise', 'edit_block', '{}', ?, ?, 1)",
    )
    .bind(DEV)
    .bind(edit_seqs[3] + 1)
    .bind(base + 5200)
    .bind(created.id.as_str())
    .execute(&pool)
    .await
    .unwrap();

    let page_id = created.id.clone().into_string();

    // ── first undo: both sides must agree on group A = {e4, e3} ─────────────
    let size_a = find_undo_group_inner(&pool, &page_id, 0, WINDOW)
        .await
        .unwrap();
    let group_a = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, WINDOW)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(size_a, 2, "window gap must bound group A at 2");
    assert_eq!(
        i32::try_from(group_a.len()).unwrap(),
        size_a,
        "batch enumeration must revert exactly the ops find_undo_group sized"
    );
    assert_eq!(
        (group_a[0].reversed_op.seq, group_a[1].reversed_op.seq),
        (edit_seqs[3], edit_seqs[2]),
        "group A must be e4 then e3, newest-first"
    );
    let after_a = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after_a.content, Some("v2".into()), "undoing e4,e3 → v2");

    // ── second undo: group B = {e2, e1} ────────────────────────────────
    // The first batch took group A out of the stream on both sides.
    let size_b = find_undo_group_inner(&pool, &page_id, 0, WINDOW)
        .await
        .unwrap();
    let group_b = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, WINDOW)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(size_b, 2, "group B spans e2,e1 down to the device boundary");
    assert_eq!(i32::try_from(group_b.len()).unwrap(), size_b);
    assert_eq!(
        (group_b[0].reversed_op.seq, group_b[1].reversed_op.seq),
        (edit_seqs[1], edit_seqs[0]),
        "group B must be e2 then e1 — the cross-device create is excluded"
    );
    let after_b = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after_b.content,
        Some("v0".into()),
        "undoing all four edits restores the created content"
    );
    mat.shutdown();
}

/// A blank block the app tidied away is outside the stream on both sides, but
/// only while its create is all there is of it: a block with changes of its own
/// keeps its delete there, without which none of them could be undone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_passes_over_a_tidied_block_without_changes_only() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let blank = |parent: &BlockId| {
        create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            String::new(),
            Some(parent.clone()),
            None,
        )
    };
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
    .unwrap()
    .id;
    let page_id = page.as_str().to_owned();

    // Written in, emptied again, left.
    let emptied = blank(&page).await.unwrap().id;
    for text in ["typed", ""] {
        edit_block_inner(&pool, DEV, &mat, emptied.clone(), text.into())
            .await
            .unwrap();
    }
    delete_leaked_block_inner(&pool, DEV, &mat, emptied.clone())
        .await
        .unwrap();
    // Left as it was made.
    let untouched = blank(&page).await.unwrap().id;
    delete_leaked_block_inner(&pool, DEV, &mat, untouched.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // No window: each undo takes one op.
    let mut undone = Vec::new();
    loop {
        let size = find_undo_group_inner(&pool, &page_id, 0, i64::MAX)
            .await
            .unwrap();
        let group = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, 0)
            .await
            .unwrap();
        settle(&mat).await;
        assert_eq!(
            usize::try_from(size).unwrap(),
            4 - undone.len(),
            "the sizing walk must leave out what the undo leaves out"
        );
        if group.is_empty() {
            break;
        }
        undone.extend(group.into_iter().map(|r| r.reversed_op_type));
    }
    assert_eq!(
        undone,
        ["delete_block", "edit_block", "edit_block", "create_block"]
    );
    mat.shutdown();
}

// ======================================================================
// Reverse-apply integrity — the reverse path must validate the CURRENT
// tree state before writing (cycle probe, target-parent liveness, #1884
// upward ancestor restore), exactly like its forward counterparts.
// ======================================================================

/// Reverting an old move op AFTER the prior parent was reparented under the
/// moved block must be REJECTED (classified `NonReversible`), never commit a
/// `blocks.parent_id` cycle. The forward path guards this via the shared
/// `block_descendants::move_would_cycle` probe (`move_ops.rs`); the reverse
/// path (`reverse_move_block`) must run the same probe.
///
/// Reachable from the History view: select only the old 'moved' entry and
/// click Revert (`HistoryRevertDialog` → `revert_ops`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_of_move_rejects_cycle_forming_reverse() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;

    // A under page, B under A
    let a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "A".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B".into(),
        Some(a.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Op M: move B out to the page root
    move_block_inner(
        &pool,
        DEV,
        &mat,
        b.id.clone(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        0,
    )
    .await
    .unwrap();
    // capture M's op ref
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let m = ops.iter().rfind(|o| o.op_type == "move_block").unwrap();
    let m_seq = m.seq;

    // Now move A under B (valid: B is no longer inside A)
    move_block_inner(&pool, DEV, &mat, a.id.clone(), Some(b.id.clone()), 0)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Revert op M alone (History view arbitrary-selection revert). The reverse
    // MoveBlock targets prior parent A, which is now a DESCENDANT of B — the
    // interactive batch contract is abort-before-apply with a classified error.
    let res = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: m_seq,
        }],
    )
    .await;
    let err = res.expect_err(
        "reverting a move whose prior parent is now a descendant of the moved \
         block must be rejected, not committed as a parent_id cycle",
    );
    assert!(
        matches!(err, AppError::NonReversible { .. }),
        "cycle-forming reverse move must be classified NonReversible, got: {err:?}"
    );

    // The rejected revert must leave the tree exactly as it was: A under B,
    // B under the page — acyclic and fully reachable.
    let a_parent: Option<String> = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(a.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    let b_parent: Option<String> = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(b.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        a_parent.as_deref(),
        Some(b.id.as_str()),
        "rejected revert must leave A under B (tree unchanged)"
    );
    assert_eq!(
        b_parent.as_deref(),
        Some(page_id.as_str()),
        "rejected revert must leave B under the page (no cycle installed)"
    );
    mat.shutdown();
}

/// Reverting a move AFTER the prior parent was soft-deleted must be REJECTED
/// (classified `NonReversible`), never reparent a LIVE block under a
/// tombstone — such a block is invisible in both the tree and the trash, and
/// a later 'delete forever' on the tombstoned parent would hard-delete it
/// (the purge CTE walks without a `deleted_at` filter).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_of_move_rejects_tombstoned_prior_parent() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;

    let a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "A".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "C".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B".into(),
        Some(a.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Op M: move B from A to C
    move_block_inner(&pool, DEV, &mat, b.id.clone(), Some(c.id.clone()), 0)
        .await
        .unwrap();
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let m_seq = ops.iter().rfind(|o| o.op_type == "move_block").unwrap().seq;

    // Delete A (trash)
    delete_block_inner(&pool, DEV, &mat, a.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Revert op M alone: the reverse MoveBlock targets prior parent A, which
    // is now tombstoned. The revert must abort with a classified error.
    let res = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: m_seq,
        }],
    )
    .await;
    let err = res.expect_err(
        "reverting a move whose prior parent is soft-deleted must be rejected, \
         not leave a live block parented under a tombstone",
    );
    assert!(
        matches!(err, AppError::NonReversible { .. }),
        "reverse move onto a tombstoned parent must be classified NonReversible, got: {err:?}"
    );

    // The rejected revert must leave B exactly where it was: live under C.
    let (b_parent, b_deleted): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT parent_id, deleted_at FROM blocks WHERE id = ?")
            .bind(b.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        b_parent.as_deref(),
        Some(c.id.as_str()),
        "rejected revert must leave B under its current parent C"
    );
    assert!(b_deleted.is_none(), "B must remain live");
    mat.shutdown();
}

/// Reverting an old delete (History view / ActivityFeed single-op revert)
/// AFTER the parent was separately deleted must restore the tombstoned
/// ancestor chain too, exactly like the forward restore command
/// (`restore_block_inner`) and the materializer projection
/// (`project_restore_block_to_sql`) — otherwise the block comes back LIVE
/// under a still-tombstoned parent, invisible in both the tree and trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_of_delete_restores_tombstoned_ancestor_chain_1884() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;

    let a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "A".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B".into(),
        Some(a.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Op D1: delete B; then delete A (separate cohort, skips already-deleted B)
    delete_block_inner(&pool, DEV, &mat, b.id.clone())
        .await
        .unwrap();
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let d1_seq = ops
        .iter()
        .rfind(|o| o.op_type == "delete_block")
        .unwrap()
        .seq;
    delete_block_inner(&pool, DEV, &mat, a.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Revert D1 alone: the reverse RestoreBlock must clear B's cohort AND
    // restore the contiguous tombstoned ancestor chain (here: A), mirroring
    // the behaviour of every other restore writer.
    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: DEV.into(),
            seq: d1_seq,
        }],
    )
    .await
    .expect("reverting the child's delete must succeed");

    let (b_parent, b_deleted): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT parent_id, deleted_at FROM blocks WHERE id = ?")
            .bind(b.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    let a_deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(a.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(b_deleted.is_none(), "B must be restored live");
    assert_eq!(
        b_parent.as_deref(),
        Some(a.id.as_str()),
        "B keeps its parent A after the revert"
    );
    assert!(
        a_deleted.is_none(),
        "#1884: the revert must restore B's tombstoned ancestor A too — a live \
         block under a tombstoned parent is invisible in both tree and trash; \
         got A.deleted_at = {a_deleted:?}"
    );
    mat.shutdown();
}

/// Point-in-time restore (#2020 best-effort contract): a reverse move whose
/// prior parent was PURGED cannot be applied — it must be SKIPPED and counted
/// (`non_reversible_skipped`), not abort the whole restore with an opaque FK
/// error (and never write a dangling `parent_id`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_skips_reverse_move_onto_purged_parent() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;

    // P and Q under the page, X under P.
    let p = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "P".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let q = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "Q".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(4),
    )
    .await
    .unwrap();
    let x = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "X".into(),
        Some(p.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Restore target: the create-X op (the state just before the move below).
    let ops = op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let target_seq = ops
        .iter()
        .rfind(|o| o.op_type == "create_block")
        .unwrap()
        .seq;

    // Op M: move X from P to Q; then delete AND purge P — the reverse of M
    // now targets a parent that no longer exists at all.
    move_block_inner(&pool, DEV, &mat, x.id.clone(), Some(q.id.clone()), 0)
        .await
        .unwrap();
    delete_block_inner(&pool, DEV, &mat, p.id.clone())
        .await
        .unwrap();
    purge_block_inner(&pool, DEV, &mat, p.id.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let result = restore_page_to_op_inner(
        &pool,
        DEV,
        &mat,
        page_id.clone(),
        DEV.to_owned(),
        target_seq,
    )
    .await
    .expect(
        "restore must complete best-effort, skipping the unappliable reverse \
         move instead of aborting on a purged prior parent",
    );

    // Skipped: the reverse move onto the purged parent (dynamically
    // non-reversible). P's own delete/purge ops fall outside the page-scoped
    // membership CTE once the purge removed P's row, so the move is the only
    // candidate — and it must be SKIPPED, not applied (dangling `parent_id` /
    // FK abort) and not abort the restore.
    assert_eq!(
        result.non_reversible_skipped, 1,
        "the reverse move onto the purged parent must be skipped+counted; \
         got {result:?}"
    );
    assert_eq!(
        result.ops_reverted, 0,
        "nothing else was revertible; got {result:?}"
    );

    // X must stay live under Q — never re-parented to a nonexistent row.
    let (x_parent, x_deleted): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT parent_id, deleted_at FROM blocks WHERE id = ?")
            .bind(x.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        x_parent.as_deref(),
        Some(q.id.as_str()),
        "the skipped reverse move must leave X under its current parent Q"
    );
    assert!(x_deleted.is_none(), "X must remain live");
    mat.shutdown();
}

// ======================================================================
// Undo/redo cohort invariant — `op.created_at == blocks.deleted_at`
// (#1549 analogue for undo-produced deletes)
// ======================================================================

/// An undo-produced soft-delete (reverse of `create_block`) must stamp
/// `blocks.deleted_at` with the SAME value as the reverse op's
/// `op_log.created_at`, and that value must come from the process-monotonic
/// delete clock (`next_delete_ms`) — never a second independent `now_ms()`
/// read. Two clock reads break the redo chain (the later `RestoreBlock`
/// matches zero rows), and a non-monotonic stamp can collide with an
/// existing cohort (#1549 over-restore).
///
/// Determinism: the delete clock is pre-advanced ~2s into the future, so a
/// wall-clock (`now_ms`) stamp is guaranteed to violate the monotonic floor.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_produced_delete_cohorts_are_monotonic_and_match_op_created_at() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;

    // Two nested blocks whose creates form one undo group.
    let a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "A".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B".into(),
        Some(a.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Advance the process-global delete clock well past wall-clock so a
    // `now_ms()`-stamped cohort deterministically lands BELOW the floor.
    let mut floor = 0;
    for _ in 0..2000 {
        floor = agaric_lib::db::next_delete_ms();
    }

    // Group-undo the whole burst (routes through `revert_ops_in_tx`); every
    // reverse here is a DeleteBlock.
    let results = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, 60_000)
        .await
        .unwrap();
    settle(&mat).await;
    assert!(
        results.len() >= 2,
        "group undo must cover at least the two creates; got {results:?}"
    );

    let mut cohorts: Vec<i64> = Vec::new();
    for r in &results {
        assert_eq!(r.new_op_type, "delete_block");
        let (op_created_at, block_id): (i64, String) = sqlx::query_as(
            "SELECT created_at, block_id FROM op_log WHERE device_id = ? AND seq = ?",
        )
        .bind(&r.new_op_ref.device_id)
        .bind(r.new_op_ref.seq)
        .fetch_one(&pool)
        .await
        .unwrap();
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(&block_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        let deleted_at = deleted_at.unwrap_or_else(|| {
            panic!("undo of create must soft-delete block {block_id}, got live row")
        });
        assert_eq!(
            deleted_at, op_created_at,
            "cohort invariant: blocks.deleted_at must equal the reverse op's \
             op_log.created_at (block {block_id}) — otherwise redo's \
             RestoreBlock(deleted_at_ref) matches zero rows and silently no-ops"
        );
        assert!(
            deleted_at > floor,
            "undo-produced delete cohort must come from the monotonic delete \
             clock (next_delete_ms > pre-advanced floor {floor}), got {deleted_at} \
             for block {block_id} — a wall-clock stamp can collide with an \
             existing cohort (#1549)"
        );
        cohorts.push(deleted_at);
    }
    let mut deduped = cohorts.clone();
    deduped.sort_unstable();
    deduped.dedup();
    assert_eq!(
        deduped.len(),
        cohorts.len(),
        "each undo-produced delete must get a DISTINCT cohort timestamp; got {cohorts:?}"
    );
    // Silence unused warnings for ids the loop resolves dynamically.
    let _ = (a, b);
    mat.shutdown();
}

/// Behavioural pin for the cohort invariant: create → undo → redo must bring
/// the block back. (With two independent clock reads, redo's RestoreBlock
/// referenced a `deleted_at` that no row carried whenever the append and the
/// apply straddled a millisecond boundary.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_undo_redo_roundtrip_restores_block_live() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _children) = create_page_with_children(&pool, &mat).await;
    let c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "C".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(3),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "create_block", c.id.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.new_op_type, "delete_block");
    let deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(c.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(deleted.is_some(), "undo of create must soft-delete C");

    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(c.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        deleted.is_none(),
        "redo of undo-of-create must restore C live (RestoreBlock cohort must \
         match the undo op's deleted_at stamp); got deleted_at = {deleted:?}"
    );
    mat.shutdown();
}

/// Same invariant through the redo path's own delete stamping:
/// delete → undo (restore) → redo (re-delete) → undo (restore) must end with
/// the block live — the final RestoreBlock references the REDO op's
/// `created_at`, which must equal the `deleted_at` the redo stamped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_undo_redo_undo_chain_ends_with_block_live() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_, child_ids) = create_page_with_children(&pool, &mat).await;
    let target = agaric_core::ulid::BlockId::from_trusted(&child_ids[0]);

    delete_block_inner(&pool, DEV, &mat, target.clone())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Undo the delete → restore.
    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_block", target.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.new_op_type, "restore_block");

    // Redo → re-delete (appended as a forward op, `is_undo = 0`).
    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    let deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(target.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(deleted.is_some(), "redo must re-delete the block");

    // Undo again — targets the redo's delete op (newest is_undo = 0 op) and
    // must find its cohort.
    undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_block", target.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    let deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(target.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        deleted.is_none(),
        "undo of the redo's delete must restore the block live (cohort match); \
         got deleted_at = {deleted:?}"
    );
    mat.shutdown();
}

// ======================================================================
// Undo must keep the shared engine in step with SQL —
// otherwise the NEXT forward move reprojects the whole sibling group
// from the stale engine order, silently resurrecting the undone move.
// ======================================================================

/// Seed one pre-existing block into BOTH SQL and the engine tree
/// (mirrors `undo_integration.rs::seed_block_both`): a brand-new root page
/// created via op resolves no space yet and would take the SQL-only fallback,
/// so pre-existing roots are replayed straight into the engine.
async fn seed_block_into_sql_and_engine(
    pool: &SqlitePool,
    state: &agaric_engine::loro::shared::LoroState,
    id: &str,
    block_type: &str,
    content: &str,
    parent_id: Option<&str>,
    position: i64,
) {
    insert_block(pool, id, block_type, content, parent_id, Some(position)).await;
    let space = SpaceId::from_trusted(TEST_SPACE_ID);
    state
        .registry
        .seed(&doc_of(&space), DEV, |engine| {
            engine.apply_create_block(id, block_type, content, parent_id, position)
        })
        .expect("seed apply_create_block into engine");
}

/// Drive a single op through the production ENGINE path: append to the
/// op-log, then run the foreground ApplyOp (`dispatch_op` → `apply_*_via_loro`
/// + dense reprojection) and settle the background fan-out.
async fn dispatch_op_via_engine(
    pool: &SqlitePool,
    mat: &Materializer,
    payload: agaric_store::op::OpPayload,
) {
    let record = op_log::append_local_op(pool, DEV, payload)
        .await
        .expect("append_local_op");
    mat.dispatch_op(&record).await.expect("dispatch_op");
    settle(mat).await;
}

/// Undoing a move must drive the SAME reverse move into the engine:
/// the forward move path is engine-authoritative (it translates the requested
/// slot against the engine's sibling order and reprojects EVERY sibling's SQL
/// position from it), so a stale engine order silently re-applies the undone
/// move on the next forward move in the group.
///
/// Scenario: siblings X,Y,Z → move X to the end (Y,Z,X) → undo (X,Y,Z) →
/// move Y to the end. Expected X,Z,Y; with a stale engine the result was
/// Z,X,Y — the undone move of X resurrected.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_move_keeps_engine_order_in_step_with_sql() {
    use agaric_store::op::{CreateBlockPayload, MoveBlockPayload};

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    const S1: &str = "01HZUES000000000000000PAG1";
    const X: &str = "01HZUES0000000000000000XXX";
    const Y: &str = "01HZUES0000000000000000YYY";
    const Z: &str = "01HZUES0000000000000000ZZZ";

    seed_block_into_sql_and_engine(&pool, state, S1, "page", "page-1", None, 1).await;
    assign_all_to_test_space(&pool).await;

    // Create X,Y,Z as children of S1 through the engine path (slots 0,1,2).
    for (i, child) in [X, Y, Z].into_iter().enumerate() {
        dispatch_op_via_engine(
            &pool,
            &mat,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(child),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(S1)),
                position: None,
                index: Some(i64::try_from(i).unwrap()),
                content: child.into(),
                space_id: None,
            }),
        )
        .await;
    }
    assign_all_to_test_space(&pool).await;

    async fn sql_order(pool: &SqlitePool) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind("01HZUES000000000000000PAG1")
        .fetch_all(pool)
        .await
        .unwrap();
        rows.into_iter().map(|(id,)| id).collect::<Vec<_>>()
    }
    assert_eq!(sql_order(&pool).await, vec![X, Y, Z], "sanity: X,Y,Z");

    // Move X to the end (slot 2) — engine + SQL now hold Y,Z,X.
    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(X),
            new_parent_id: Some(BlockId::from_trusted(S1)),
            new_position: 3,
            new_index: Some(2),
            prior: None,
        }),
    )
    .await;
    assert_eq!(sql_order(&pool).await, vec![Y, Z, X], "after move: Y,Z,X");

    // Undo the move: SQL must return to X,Y,Z AND the engine must follow.
    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "move_block", X).await,
    )
    .await
    .expect("undo move");
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "move_block");
    assert_eq!(sql_order(&pool).await, vec![X, Y, Z], "after undo: X,Y,Z");
    {
        let space = SpaceId::from_trusted(TEST_SPACE_ID);
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        let engine_order = guard
            .engine_mut()
            .children_ordered_block_ids(Some(S1))
            .expect("children_ordered_block_ids");
        drop(guard);
        assert_eq!(
            engine_order,
            vec![X.to_owned(), Y.to_owned(), Z.to_owned()],
            "undo must drive the reverse move into the per-space engine — a \
             stale engine order re-applies the undone move on the next \
             forward move in this sibling group"
        );
    }

    // The user now sees X,Y,Z and moves Y to the end → expects X,Z,Y. With a
    // stale engine (Y,Z,X) the reprojection produced Z,X,Y instead.
    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(Y),
            new_parent_id: Some(BlockId::from_trusted(S1)),
            new_position: 3,
            new_index: Some(2),
            prior: None,
        }),
    )
    .await;
    assert_eq!(
        sql_order(&pool).await,
        vec![X, Z, Y],
        "the forward move AFTER an undo must project against the undone \
         order (X,Y,Z), not resurrect the undone move"
    );

    // ENGINE-PATH GUARD: all blocks must be present in the engine tree, so a
    // silent regression to the SQL-only fallback fails loudly.
    {
        let space = SpaceId::from_trusted(TEST_SPACE_ID);
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        for id in [S1, X, Y, Z] {
            assert!(
                guard
                    .engine_mut()
                    .read_block(id)
                    .expect("read_block")
                    .is_some(),
                "block {id} absent from the engine tree — ops took the SQL-only \
                 fallback, not the production engine path",
            );
        }
        drop(guard);
    }
    mat.shutdown();
}

/// Undo-of-delete (reverse `RestoreBlock`) staleness probe: the SQL restore
/// must reach the engine too, or the NEXT forward move in the
/// sibling group counts its slot without the restored block.
///
/// Scenario: X,Y,Z → delete X → undo (SQL: X,Y,Z again) → move Z to slot 1.
/// Expected X,Z,Y; an engine still holding X tombstoned takes slot 1 as the
/// one after Y, which leaves X,Y,Z.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_delete_keeps_engine_in_step_for_next_move() {
    use agaric_store::op::{CreateBlockPayload, DeleteBlockPayload, MoveBlockPayload};

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    const S1: &str = "01HZUED000000000000000PAG1";
    const X: &str = "01HZUED0000000000000000XXX";
    const Y: &str = "01HZUED0000000000000000YYY";
    const Z: &str = "01HZUED0000000000000000ZZZ";

    seed_block_into_sql_and_engine(&pool, state, S1, "page", "page-1", None, 1).await;
    assign_all_to_test_space(&pool).await;
    for (i, child) in [X, Y, Z].into_iter().enumerate() {
        dispatch_op_via_engine(
            &pool,
            &mat,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(child),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(S1)),
                position: None,
                index: Some(i64::try_from(i).unwrap()),
                content: child.into(),
                space_id: None,
            }),
        )
        .await;
    }
    assign_all_to_test_space(&pool).await;

    async fn sql_order(pool: &SqlitePool) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind("01HZUED000000000000000PAG1")
        .fetch_all(pool)
        .await
        .unwrap();
        rows.into_iter().map(|(id,)| id).collect::<Vec<_>>()
    }
    assert_eq!(sql_order(&pool).await, vec![X, Y, Z], "sanity: X,Y,Z");

    // Delete X through the engine path, then undo it.
    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::from_trusted(X),
        }),
    )
    .await;
    assert_eq!(sql_order(&pool).await, vec![Y, Z], "after delete: Y,Z");

    undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_block", X).await,
    )
    .await
    .expect("undo delete");
    settle(&mat).await;
    assert_eq!(sql_order(&pool).await, vec![X, Y, Z], "after undo: X,Y,Z");

    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(Z),
            new_parent_id: Some(BlockId::from_trusted(S1)),
            new_position: 2,
            new_index: Some(1),
            prior: None,
        }),
    )
    .await;
    assert_eq!(
        sql_order(&pool).await,
        vec![X, Z, Y],
        "the forward move AFTER an undo-of-delete must count its slot over \
         the restored sibling group (X,Y,Z → move Z to slot 1 → X,Z,Y)"
    );
    mat.shutdown();
}

/// Undo-of-create (reverse `DeleteBlock`) staleness probe: the SQL tombstone
/// must reach the engine too, or the NEXT forward move in the
/// sibling group counts its slot with the undone block still in it.
///
/// Scenario: X,Y → create Z before them (slot 0) → undo (SQL: X,Y) →
/// move X to slot 1. Expected Y,X; an engine still holding Z live takes slot 1
/// as the one after Z, which leaves X,Y.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_create_keeps_engine_in_step_for_next_move() {
    use agaric_store::op::{CreateBlockPayload, MoveBlockPayload};

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    const S1: &str = "01HZUEC000000000000000PAG1";
    const X: &str = "01HZUEC0000000000000000XXX";
    const Y: &str = "01HZUEC0000000000000000YYY";
    const Z: &str = "01HZUEC0000000000000000ZZZ";

    seed_block_into_sql_and_engine(&pool, state, S1, "page", "page-1", None, 1).await;
    assign_all_to_test_space(&pool).await;
    for (i, child) in [X, Y].into_iter().enumerate() {
        dispatch_op_via_engine(
            &pool,
            &mat,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(child),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(S1)),
                position: None,
                index: Some(i64::try_from(i).unwrap()),
                content: child.into(),
                space_id: None,
            }),
        )
        .await;
    }
    assign_all_to_test_space(&pool).await;

    // Create Z before X and Y, then undo it.
    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(Z),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(S1)),
            position: None,
            index: Some(0),
            content: Z.into(),
            space_id: None,
        }),
    )
    .await;
    assign_all_to_test_space(&pool).await;

    async fn sql_order(pool: &SqlitePool) -> Vec<String> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind("01HZUEC000000000000000PAG1")
        .fetch_all(pool)
        .await
        .unwrap();
        rows.into_iter().map(|(id,)| id).collect::<Vec<_>>()
    }
    assert_eq!(sql_order(&pool).await, vec![Z, X, Y], "sanity: Z,X,Y");

    undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "create_block", Z).await,
    )
    .await
    .expect("undo create");
    settle(&mat).await;
    assert_eq!(sql_order(&pool).await, vec![X, Y], "after undo: X,Y");

    // Move X to the end. The user sees X,Y and expects Y,X.
    dispatch_op_via_engine(
        &pool,
        &mat,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(X),
            new_parent_id: Some(BlockId::from_trusted(S1)),
            new_position: 2,
            new_index: Some(1),
            prior: None,
        }),
    )
    .await;
    assert_eq!(
        sql_order(&pool).await,
        vec![Y, X],
        "the forward move AFTER an undo-of-create must count its slot over the \
         live sibling group (X,Y → move X to slot 1 → Y,X)"
    );

    // The undone block must stay tombstoned in SQL with its cohort intact.
    let z_deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(Z)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(z_deleted.is_some(), "undone create must stay soft-deleted");
    mat.shutdown();
}

// ======================================================================
// Implicit undo is scoped to locally-authored ops
// (`op_log.is_replicated = 0`); explicit `revert_ops` stays unfiltered.
// ======================================================================

/// Flip an existing op-log row to `is_replicated = 1`, simulating a
/// replicated foreign audit record (migration 0099) without driving the
/// full sync-ingest path (`dag::insert_replicated_op` requires a valid
/// hash chain; the undo queries under test only read the flag). Uses the
/// same immutability-trigger bypass as `set_op_log_mutation_bypass`.
async fn mark_op_replicated(pool: &SqlitePool, device_id: &str, seq: i64) {
    set_op_log_mutation_bypass(pool, true).await;
    sqlx::query("UPDATE op_log SET is_replicated = 1 WHERE device_id = ? AND seq = ?")
        .bind(device_id)
        .bind(seq)
        .execute(pool)
        .await
        .unwrap();
    set_op_log_mutation_bypass(pool, false).await;
}

/// #2549 supersedes #2481 phase 2 here: explicit History-view revert of a
/// replicated audit ref is now REJECTED. #2481 had left `revert_ops`
/// deliberately unfiltered on `is_replicated`, but a replicated audit row
/// (migration 0099, #2495) was ingested for provenance only and NEVER applied
/// to local state, so appending its inverse would corrupt local state by
/// "undoing" a forward effect that never happened here. `revert_ops_in_tx`'s
/// `reject_replicated_targets` guard refuses the batch before any reverse is
/// computed. This exercises the guard through #2481's construction
/// (`append_local_op_at` + `mark_op_replicated`), complementing the real
/// sync-ingest path covered by
/// `tests/app_tests/reverse_tests.rs::revert_ops_rejects_replicated_target_2549`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_ops_rejects_replicated_ref_explicitly_2549() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Replicated foreign edit, newest in the block's history.
    let foreign_op = op_log::append_local_op_at(
        &pool,
        "device-B",
        OpPayload::EditBlock(EditBlockPayload {
            block_id: created.id.clone(),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        4_070_908_800_000,
    )
    .await
    .unwrap();
    mark_op_replicated(&pool, "device-B", foreign_op.seq).await;

    let err = revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![OpRef {
            device_id: "device-B".into(),
            seq: foreign_op.seq,
        }],
    )
    .await
    .expect_err("#2549: explicit revert of a replicated audit ref must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "#2549: reverting a replicated audit op must surface AppError::Validation, got {err:?}"
    );

    // The guard aborts before any reverse op is appended: no new undo-flagged
    // op exists and the block content is untouched by the rejected revert.
    let reverse_count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM op_log WHERE is_undo = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        reverse_count.0, 0,
        "no reverse op must be appended when the batch is rejected"
    );
    mat.shutdown();
}

/// Seed a page (page + child1 + child2) whose child1 carries two DEV edits
/// at controlled timestamps with a replicated foreign op on child2 timed
/// BETWEEN them. Returns (page_id, child1_id, dev edit seqs (older, newer)).
async fn seed_group_with_interleaved_replicated_op(
    pool: &SqlitePool,
    mat: &Materializer,
) -> (String, String, i64, i64) {
    let (page_id, child_ids) = create_page_with_children(pool, mat).await;

    // Controlled far-future timestamps: v1 at t1, foreign at t1+1000,
    // v2 at t1+2000. All newer than the create ops.
    let t1: i64 = 4_070_908_800_000;
    let v1 = op_log::append_local_op_at(
        pool,
        DEV,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: child_ids[0].clone().into(),
            to_text: "v1".into(),
            prev_edit: None,
            prior_text: None,
        }),
        t1,
    )
    .await
    .unwrap();
    let foreign = op_log::append_local_op_at(
        pool,
        "device-B",
        OpPayload::EditBlock(EditBlockPayload {
            block_id: child_ids[1].clone().into(),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        t1 + 1000,
    )
    .await
    .unwrap();
    mark_op_replicated(pool, "device-B", foreign.seq).await;
    let v2 = op_log::append_local_op_at(
        pool,
        DEV,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: child_ids[0].clone().into(),
            to_text: "v2".into(),
            prev_edit: None,
            prior_text: None,
        }),
        t1 + 2000,
    )
    .await
    .unwrap();

    (page_id, child_ids[0].clone(), v1.seq, v2.seq)
}

/// A replicated foreign row timed BETWEEN two local same-device ops must
/// neither join the undo group nor BREAK it: filtered out of `ordered_ops`,
/// the two local edits stay adjacent and group together. (Unfiltered, the
/// foreign row's device change would have capped the group at 1.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_ignores_replicated_ops_2481() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _child1, _v1_seq, _v2_seq) =
        seed_group_with_interleaved_replicated_op(&pool, &mat).await;

    let group = find_undo_group_inner(&pool, &page_id, 0, 1_000_000)
        .await
        .unwrap();
    assert_eq!(
        group, 2,
        "#2481: the replicated row must not break the local group — the two \
         DEV edits are adjacent once it is filtered out"
    );

    // The within-window gap is computed between the LOCAL ops (2000 ms),
    // not shrunk via the filtered foreign row (1000 ms hops): a 1500 ms
    // window must NOT bridge them.
    let tight = find_undo_group_inner(&pool, &page_id, 0, 1500)
        .await
        .unwrap();
    assert_eq!(
        tight, 1,
        "gap check runs between consecutive LOCAL ops (2000 ms apart)"
    );
    mat.shutdown();
}

/// The fused batch undo enumerates the same replicated-free group: exactly
/// the two DEV edits are reverted (newest first); the replicated foreign row
/// is neither reverted nor referenced.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_skips_replicated_ops_2481() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, child1_id, v1_seq, v2_seq) =
        seed_group_with_interleaved_replicated_op(&pool, &mat).await;

    let results = undo_page_group_inner(&pool, DEV, &mat, page_id, 0, 1_000_000)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(results.len(), 2, "group spans exactly the two DEV edits");
    assert_eq!(results[0].reversed_op.seq, v2_seq, "newest first");
    assert_eq!(results[0].reversed_op.device_id, DEV);
    assert_eq!(results[1].reversed_op.seq, v1_seq);
    assert_eq!(results[1].reversed_op.device_id, DEV);

    // Reverting v2 then v1 walks child1 back to its create-time content.
    let child1 = get_block_inner(&pool, child1_id.into()).await.unwrap();
    assert_eq!(child1.content, Some("child one".into()));

    // No reverse op was authored by (or for) the foreign device.
    let foreign_ops: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = 'device-B'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        foreign_ops, 1,
        "the replicated audit row stays the foreign device's only op"
    );
    mat.shutdown();
}

// ======================================================================
// Ref-addressed interactive undo (`undo_op` / `undo_ops`)
// ======================================================================

/// Helper: seq of the newest op of `op_type` authored by `device` for
/// `block_id`.
async fn newest_op_seq(pool: &SqlitePool, device: &str, op_type: &str, block_id: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT seq FROM op_log WHERE device_id = ? AND op_type = ? AND block_id = ? \
         ORDER BY seq DESC LIMIT 1",
    )
    .bind(device)
    .bind(op_type)
    .bind(block_id)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Helper: total op count for `device` (append-leak assertions).
async fn op_count(pool: &SqlitePool, device: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ?")
        .bind(device)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Happy path: `undo_op` reverses exactly the given ref — `UndoResult` with
/// `is_redo: false` and `new_op_ref` as the redo target, reverse op flagged `is_undo = 1` AND
/// linked to the reversed ref via `reverses_*` (migration 0101).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_reverses_captured_ref_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    // The ref the frontend would capture at notifyUndoNewAction time.
    let edit_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    let captured = OpRef {
        device_id: DEV.into(),
        seq: edit_seq,
    };

    let result = undo_op_inner(&pool, DEV, &mat, captured.clone())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(result.reversed_op.device_id, captured.device_id);
    assert_eq!(result.reversed_op.seq, captured.seq);
    assert_eq!(result.reversed_op_type, "edit_block");
    assert_eq!(result.new_op_type, "edit_block");
    assert!(!result.is_redo);

    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v0".into()), "edit reversed");

    // Reverse-op provenance: is_undo = 1, reverses_* = the captured
    // ref (migration 0101).
    let (is_undo, rev_dev, rev_seq): (i64, Option<String>, Option<i64>) = sqlx::query_as(
        "SELECT is_undo, reverses_device_id, reverses_seq FROM op_log \
         WHERE device_id = ? AND seq = ?",
    )
    .bind(&result.new_op_ref.device_id)
    .bind(result.new_op_ref.seq)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(is_undo, 1);
    assert_eq!(rev_dev.as_deref(), Some(DEV));
    assert_eq!(rev_seq, Some(edit_seq));
    mat.shutdown();
}

/// The race pinned dead: an op landing AFTER the ref was captured
/// (the swipe-delete toast-undo racing a dirty editor flush) must not
/// shift the target — the ref-addressed undo reverses the CAPTURED op,
/// not the newest one, no matter what appended in between.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_ignores_newer_op_race_2446() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    // Capture the ref of the v1 edit — the user's undo intent.
    let v1_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    let captured = OpRef {
        device_id: DEV.into(),
        seq: v1_seq,
    };

    // The racing flush: a NEW op lands between ref capture and the undo
    // IPC. Under positional addressing this shifted the offset and undid
    // the wrong op.
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone(),
        "v2-racing-flush".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = undo_op_inner(&pool, DEV, &mat, captured).await.unwrap();
    settle(&mat).await;

    assert_eq!(
        result.reversed_op.seq, v1_seq,
        "the CAPTURED op must be the one reversed, not the newest"
    );
    // Reverse of the v1 edit sets the text to its prior value (v0). Had the
    // newest op been reversed instead (the positional bug), content would
    // read "v1".
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v0".into()),
        "reversing the captured v1 edit restores v0; 'v1' would mean the \
         racing flush was undone instead (#2446 regression)"
    );
    mat.shutdown();
}

/// A replicated foreign ref is rejected (Validation): the interactive
/// stack is scoped to locally-authored ops; explicit
/// `revert_ops` remains the sanctioned path for foreign ops.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_rejects_replicated_foreign_ref_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let foreign_op = op_log::append_local_op_at(
        &pool,
        "device-B",
        OpPayload::EditBlock(EditBlockPayload {
            block_id: created.id.clone(),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        4_070_908_800_000,
    )
    .await
    .unwrap();
    mark_op_replicated(&pool, "device-B", foreign_op.seq).await;

    let ops_before = op_count(&pool, DEV).await;
    let err = undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: "device-B".into(),
            seq: foreign_op.seq,
        },
    )
    .await
    .expect_err("a replicated foreign ref must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert_eq!(
        op_count(&pool, DEV).await,
        ops_before,
        "rejected undo must append nothing"
    );
    mat.shutdown();
}

/// A ref pointing at an UNDO op is rejected (Validation): reversing an
/// undo op is redo's job — `undo_op` must never masquerade as redo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_rejects_undo_op_ref_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let edit_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    let undo_result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: DEV.into(),
            seq: edit_seq,
        },
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Feeding the undo op's own ref back into undo must be rejected.
    let err = undo_op_inner(&pool, DEV, &mat, undo_result.new_op_ref)
        .await
        .expect_err("an undo-op ref must be rejected (that's redo's job)");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    mat.shutdown();
}

/// Idempotence guard: a ref that is currently reversed is rejected — a
/// double-submit (or stale stack entry) must not apply the same inverse
/// twice.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_rejects_already_reversed_ref_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let edit_ref = OpRef {
        device_id: DEV.into(),
        seq: newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await,
    };
    undo_op_inner(&pool, DEV, &mat, edit_ref.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let ops_before = op_count(&pool, DEV).await;
    let err = undo_op_inner(&pool, DEV, &mat, edit_ref)
        .await
        .expect_err("an already-reversed ref must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert_eq!(
        op_count(&pool, DEV).await,
        ops_before,
        "the rejected double-undo must append nothing"
    );
    // State untouched by the second attempt.
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v0".into()));
    mat.shutdown();
}

/// Cross-path stamping: a ref reversed via the POSITIONAL `undo_page_group`
/// is equally rejected by the ref-addressed guard — every reverse-producing
/// path stamps `reverses_*` (migration 0101), so the two addressing models
/// share one source of truth.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_rejects_ref_reversed_by_group_undo_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let edit_ref = OpRef {
        device_id: DEV.into(),
        seq: newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await,
    };

    // Positional undo reverses the edit (the root's create is the
    // page's birth, never a group member).
    let positional =
        undo_page_group_inner(&pool, DEV, &mat, created.id.clone().into_string(), 0, 0)
            .await
            .unwrap();
    settle(&mat).await;
    assert_eq!(positional.len(), 1, "sanity: the edit alone");
    assert_eq!(positional[0].reversed_op.seq, edit_ref.seq, "sanity");

    let err = undo_op_inner(&pool, DEV, &mat, edit_ref)
        .await
        .expect_err("a ref already reversed positionally must be rejected");
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::AlreadyReversed),
        "got: {err:?}"
    );
    mat.shutdown();
}

/// Mixed-style coherence, the OTHER direction: a POSITIONAL undo issued
/// AFTER a ref-addressed undo lands on the next-older op. An op already undone
/// is out of the walk, so the newest op it can take is always the next one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_after_ref_undo_takes_the_next_older_op_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;
    let e1_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v2".into())
        .await
        .unwrap();
    settle(&mat).await;
    let e2_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    assert!(e2_seq > e1_seq, "sanity");

    // Ref-addressed undo of the newest edit (the FE pops its captured ref).
    undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: DEV.into(),
            seq: e2_seq,
        },
    )
    .await
    .unwrap();
    settle(&mat).await;
    let mid = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(mid.content, Some("v1".into()), "ref-undo applied");

    let positional =
        undo_page_group_inner(&pool, DEV, &mat, created.id.clone().into_string(), 0, 0)
            .await
            .expect("positional undo after a ref-undo must target the next-older op");
    settle(&mat).await;
    assert_eq!(positional.len(), 1, "e1 alone: nothing older on the page");
    assert_eq!(
        positional[0].reversed_op.seq, e1_seq,
        "the walk must reverse e1, not double-revert the ref-undone e2"
    );
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v0".into()));
    mat.shutdown();
}

/// Undo → redo → undo: the redo op links to the undo op it reverses
/// (`reverses_*`), returning the ORIGINAL ref to the not-currently-reversed
/// state — so a subsequent ref-addressed undo of it is legal and works.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_allowed_again_after_redo_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let edit_ref = OpRef {
        device_id: DEV.into(),
        seq: newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await,
    };

    // Undo the edit, then redo it back.
    let undo_result = undo_op_inner(&pool, DEV, &mat, edit_ref.clone())
        .await
        .unwrap();
    settle(&mat).await;
    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo_result.new_op_ref.device_id.clone(),
        undo_result.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    let after_redo = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after_redo.content, Some("v1".into()), "redo re-applied");

    // The original ref is undoable again.
    let second = undo_op_inner(&pool, DEV, &mat, edit_ref.clone())
        .await
        .expect("after redo, the original ref must be undoable again");
    settle(&mat).await;
    assert_eq!(second.reversed_op.seq, edit_ref.seq);
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v0".into()));
    mat.shutdown();
}

/// Redo after a ref-addressed undo works exactly like redo after a group
/// undo — the `UndoResult.new_op_ref` is a legitimate redo target.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_after_ref_addressed_undo_works_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;

    let undo_result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: DEV.into(),
            seq: newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await,
        },
    )
    .await
    .unwrap();
    settle(&mat).await;
    let mid = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(mid.content, Some("v0".into()), "undo applied");

    let redo = redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo_result.new_op_ref.device_id.clone(),
        undo_result.new_op_ref.seq,
    )
    .await
    .expect("redo of a ref-addressed undo's new_op_ref must work");
    settle(&mat).await;
    assert!(redo.is_redo);
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v1".into()), "redo restored the edit");
    mat.shutdown();
}

/// A NonReversible target (reverse move onto a tombstoned prior parent)
/// aborts the interactive ref-addressed undo atomically: classified error,
/// no reverse op appended, live state untouched — the same contract as
/// `undo_page_group` (no skip).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_nonreversible_move_aborts_atomically_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A and C top-level; B under A. Move B → C, then trash A.
    let a = create_block_inner(&pool, DEV, &mat, "page".into(), "A".into(), None, Some(1))
        .await
        .unwrap();
    let c = create_block_inner(&pool, DEV, &mat, "page".into(), "C".into(), None, Some(2))
        .await
        .unwrap();
    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "B".into(),
        Some(a.id.clone()),
        Some(0),
    )
    .await
    .unwrap();
    settle(&mat).await;

    move_block_inner(&pool, DEV, &mat, b.id.clone(), Some(c.id.clone()), 0)
        .await
        .unwrap();
    settle(&mat).await;
    let move_ref = OpRef {
        device_id: DEV.into(),
        seq: newest_op_seq(&pool, DEV, "move_block", b.id.as_str()).await,
    };

    delete_block_inner(&pool, DEV, &mat, a.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let ops_before = op_count(&pool, DEV).await;
    let err = undo_op_inner(&pool, DEV, &mat, move_ref)
        .await
        .expect_err("reverse move onto a tombstoned prior parent must abort");
    assert!(
        matches!(err, AppError::NonReversible { .. }),
        "interactive contract: NonReversible aborts (no skip), got: {err:?}"
    );
    assert_eq!(
        op_count(&pool, DEV).await,
        ops_before,
        "the aborted undo must append nothing (tx rolled back)"
    );
    let (b_parent, b_deleted): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT parent_id, deleted_at FROM blocks WHERE id = ?")
            .bind(b.id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(b_parent.as_deref(), Some(c.id.as_str()), "B stays under C");
    assert!(b_deleted.is_none(), "B stays live");
    mat.shutdown();
}

/// Group form: `undo_ops` reverts an explicit ref set atomically, results
/// newest-first, every reverse op flagged + linked — the coalesced-group
/// analogue of `undo_page_group` without the positional walk.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_reverts_ref_set_newest_first_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_page_id, child_ids) = create_page_with_children(&pool, &mat).await;

    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[0].clone().into(),
        "one-edited".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        child_ids[1].clone().into(),
        "two-edited".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let seq1 = newest_op_seq(&pool, DEV, "edit_block", &child_ids[0]).await;
    let seq2 = newest_op_seq(&pool, DEV, "edit_block", &child_ids[1]).await;

    // Submit oldest-first to prove the command orders results itself.
    let results = undo_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![
            OpRef {
                device_id: DEV.into(),
                seq: seq1,
            },
            OpRef {
                device_id: DEV.into(),
                seq: seq2,
            },
        ],
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(results.len(), 2);
    assert_eq!(results[0].reversed_op.seq, seq2, "newest first");
    assert_eq!(results[1].reversed_op.seq, seq1);

    let c1 = get_block_inner(&pool, child_ids[0].clone().into())
        .await
        .unwrap();
    let c2 = get_block_inner(&pool, child_ids[1].clone().into())
        .await
        .unwrap();
    assert_eq!(c1.content, Some("child one".into()));
    assert_eq!(c2.content, Some("child two".into()));

    for r in &results {
        let (is_undo, rev_seq): (i64, Option<i64>) = sqlx::query_as(
            "SELECT is_undo, reverses_seq FROM op_log WHERE device_id = ? AND seq = ?",
        )
        .bind(&r.new_op_ref.device_id)
        .bind(r.new_op_ref.seq)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(is_undo, 1);
        assert_eq!(rev_seq, Some(r.reversed_op.seq), "reverses link stamped");
    }
    mat.shutdown();
}

/// Atomic abort: ONE bad ref (here: replicated foreign) rejects the WHOLE
/// batch before anything is applied — no partial undo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_aborts_whole_batch_on_foreign_ref_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;
    let good_seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;

    let foreign_op = op_log::append_local_op_at(
        &pool,
        "device-B",
        OpPayload::EditBlock(EditBlockPayload {
            block_id: created.id.clone(),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        4_070_908_800_000,
    )
    .await
    .unwrap();
    mark_op_replicated(&pool, "device-B", foreign_op.seq).await;

    let ops_before = op_count(&pool, DEV).await;
    let err = undo_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![
            OpRef {
                device_id: DEV.into(),
                seq: good_seq,
            },
            OpRef {
                device_id: "device-B".into(),
                seq: foreign_op.seq,
            },
        ],
    )
    .await
    .expect_err("one foreign ref must reject the whole batch");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    assert_eq!(
        op_count(&pool, DEV).await,
        ops_before,
        "atomic abort: nothing appended"
    );
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v1".into()),
        "the good ref must NOT have been reverted (atomic abort)"
    );
    mat.shutdown();
}

/// Nonexistent ref → NotFound (precise, names the ref).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_nonexistent_ref_returns_not_found_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let err = undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: "no-such-device".into(),
            seq: 42,
        },
    )
    .await
    .expect_err("a nonexistent ref must be NotFound");
    assert!(
        matches!(err, AppError::NotFound(_)),
        "expected NotFound, got: {err:?}"
    );
    mat.shutdown();
}

/// Duplicate refs in one batch are rejected up front — the guard reads
/// committed state and cannot see the first in-batch reverse, so allowing
/// duplicates would apply the same inverse twice inside one tx.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_rejects_duplicate_refs_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1".into())
        .await
        .unwrap();
    settle(&mat).await;
    let seq = newest_op_seq(&pool, DEV, "edit_block", created.id.as_str()).await;
    let r = OpRef {
        device_id: DEV.into(),
        seq,
    };

    let err = undo_ops_inner(&pool, DEV, &mat, vec![r.clone(), r])
        .await
        .expect_err("duplicate refs must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "expected Validation, got: {err:?}"
    );
    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(after.content, Some("v1".into()), "nothing applied");
    mat.shutdown();
}

/// Empty ref set is a clean no-op (mirrors `revert_ops`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_empty_returns_empty_2468() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let results = undo_ops_inner(&pool, DEV, &mat, vec![]).await.unwrap();
    assert!(results.is_empty());
    mat.shutdown();
}

// ======================================================================
// Reviewer-added completeness fixes.
//
// The original #2549 fix filtered `find_prior_*` prior-state walks and
// added `reject_replicated_targets` to `revert_ops_in_tx`. It missed the
// op_log reads that pick which ops a page undo or restore reverts:
//
//   * `undo_page_group_inner`'s group enumeration: a replicated row seeding
//     or joining the group trips the whole-batch reject.
//   * `restore_page_to_op_inner`'s "ops after target" sweep feeds
//     `revert_ops_in_tx` a whole-batch-reject guard: a single unrelated
//     replicated audit row anywhere in the swept range would abort an
//     otherwise legitimate point-in-time restore.
//
// Both are fixed by adding `is_replicated = 0` to the respective queries
// (see `commands/history.rs`). These tests cover the two gaps.
// ======================================================================

/// `restore_page_to_op_inner`'s sweep must exclude replicated audit
/// rows so an unrelated foreign op does not trip `reject_replicated_targets`
/// and abort an otherwise legitimate point-in-time restore, of one page or of
/// everything.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_page_to_op_ignores_replicated_op_in_sweep_2549() {
    for whole_vault in [false, true] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        let block = append_child(&pool, &mat, &page, "first").await;
        let target = newest_op_ref(&pool, "create_block", block.as_str()).await;
        edit_block_inner(&pool, DEV, &mat, block.clone(), "edited here".into())
            .await
            .unwrap();
        settle(&mat).await;
        // A peer's edit of the same block, stamped after the target.
        append_replicated_op(
            &pool,
            "remote-dev-2549",
            1,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: block.clone(),
                to_text: "foreign-edit".into(),
                prev_edit: None,
                prior_text: None,
            }),
            agaric_store::db::now_ms() + 60_000,
        )
        .await;

        let scope = if whole_vault {
            "__all__"
        } else {
            page.as_str()
        };
        let result = restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            scope.to_owned(),
            target.device_id,
            target.seq,
        )
        .await
        .unwrap_or_else(|e| panic!("restoring {scope} beside a peer's op: {e:?}"));
        settle(&mat).await;

        assert_eq!(
            (result.ops_reverted, result.non_reversible_skipped),
            (1, 0),
            "restoring {scope} reverts the local edit alone"
        );
        assert_eq!(
            text_of(&pool, &block).await.as_deref(),
            Some("first"),
            "restoring {scope}"
        );
    }
}

/// `undo_page_group_inner` (and by construction the identical
/// `find_undo_group_inner` CTE) must exclude replicated audit rows from
/// `ordered_ops`. A replicated row that is NEWER than every local op would
/// otherwise seed the walk (rn = 1), flow into
/// `revert_ops_in_tx`, and be rejected wholesale by
/// `reject_replicated_targets` — making group undo unusable. With the filter,
/// the row is invisible: the two local edits form the group and both revert.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_skips_replicated_rows_2549() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Block created by OTHER_DEV so the create op breaks the same-device
    // walk and bounds the group at the two DEV edits (mirrors
    // `undo_page_group_reverts_multi_op_group_newest_first`).
    let created = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "content".into(),
        "v0".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Two LOCAL edits, applied — the group that should be undone.
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "local-1".into())
        .await
        .unwrap();
    settle(&mat).await;
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "local-2".into())
        .await
        .unwrap();
    settle(&mat).await;

    // A REPLICATED (foreign, never-applied) edit on the same block with a
    // LATER created_at than both local edits: without the
    // `is_replicated = 0` filter it seeds the walk and the whole
    // group undo is rejected by `reject_replicated_targets`.
    append_replicated_op(
        &pool,
        "remote-dev-2549",
        1,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: created.id.clone(),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        agaric_lib::db::now_ms() + 999_999,
    )
    .await;

    let page_id = created.id.clone().into_string();

    // Sizing must agree with enumeration: the group is the two local edits.
    let size = find_undo_group_inner(&pool, &page_id, 0, 1_000_000)
        .await
        .expect("find_undo_group must succeed with a replicated row present");
    assert_eq!(
        size, 2,
        "group size must count only LOCAL undoable ops, not the replicated row (#2549)"
    );

    let results = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, 1_000_000)
        .await
        .expect("group undo must succeed by ignoring the replicated row (#2549)");
    settle(&mat).await;

    assert_eq!(
        results.len(),
        2,
        "both local edits must be reverted; the replicated row must not \
         seed/abort the group"
    );
    assert!(
        results.iter().all(|r| r.reversed_op.device_id == DEV),
        "every reversed op must be a LOCAL op"
    );

    let after = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("v0".into()),
        "content must revert to the pre-edit value, unaffected by the \
         never-applied foreign row"
    );
}

// ======================================================================
// Ctrl+Z on a block that ARRIVED VIA SYNC.
// ======================================================================

/// The ref-addressed undo (Ctrl+Z) of the first LOCAL edit of a
/// block that arrived via sync must restore the peer's content.
///
/// A peer-originated block is materialized locally through Loro, but the only
/// `op_log` row that names it is a REPLICATED audit row. The user's first
/// local edit therefore has no locally-authored predecessor for the blind
/// timestamp scan to find — its only reconstruction source is the CAUSAL
/// pointer `EditBlockPayload::prev_edit`, which names the peer's audit row.
///
/// This exercises the whole chain end-to-end: `find_prev_edit_in_tx` stamping
/// the pointer, `resolve_prev_edit_target` resolving it, and `undo_op_inner`
/// applying the result.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_restores_peer_content_for_synced_block_3644() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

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
    mat.flush_background().await.unwrap();
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "peer text".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Make the block look exactly like one that ARRIVED VIA SYNC: its content
    // is materialized (Loro applied the peer's op) but its only `op_log` row
    // is a replicated audit row authored by the peer. Drop the local create
    // op through the compaction bypass — the same escape hatch
    // `snapshot::compact_op_log` uses, and the same end state a
    // peer-originated block has on a fresh install.
    sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log WHERE block_id = ?1")
        .bind(block.id.as_str())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM _op_log_mutation_allowed")
        .execute(&pool)
        .await
        .unwrap();
    append_replicated_op(
        &pool,
        "remote-dev",
        1,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: block.id.clone(),
            block_type: "content".into(),
            parent_id: Some(page.id.clone()),
            position: Some(1),
            index: None,
            content: "peer text".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;

    edit_block_inner(&pool, DEV, &mat, block.id.clone(), "my edit".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "edit_block", block.id.as_str()).await,
    )
    .await;
    assert!(
        result.is_ok(),
        "#3644: Ctrl+Z after editing a synced block must not fail — got {result:?}"
    );
    mat.flush_background().await.unwrap();

    let after = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        after.content,
        Some("peer text".into()),
        "#3644: undo must restore the peer's content, which Loro really did \
         apply to this device"
    );
}

// ---------------------------------------------------------------------------
// A `list_page_history` position is NOT a position in the undo stream
//
// `list_page_history` carries no `is_undo = 0` and no `is_replicated = 0`
// filter; the positional-undo queries carry both. The two walks
// therefore number the same op-log differently, and anything mapping a
// position in one onto a position in the other is wrong by however many
// reverse ops and foreign audit rows sit ABOVE the target row.
//
// The consumer that did exactly that was `undoDeleteOfImpl`
// (`src/stores/undo.ts`), the swipe-delete toast's Undo: it took the delete's
// INDEX in the history list and passed it as an undo depth. It is now
// ref-addressed — it reads `(device_id, seq)` off the `HistoryEntry` it
// selected and calls `undo_op`.
//
// The rows that shift the mapping have to land above the delete, and two
// ordinary things put them there inside the toast's 5 s life:
//   * a Ctrl+Z (the fixture below) — its reverse op is `is_undo = 1`, listed
//     by history and skipped by the undo walk;
//   * a sync burst — a peer op whose `created_at` is ahead of this device's
//     clock sorts above the delete and is `is_replicated = 1`, skipped by the
//     undo walk for a different reason. No user action needed at all;
//     pinned separately by
//     `undo_op_refuses_a_replicated_foreign_delete_listed_by_history_4328`.
//
// The divergence is a property of the two queries and nothing here changes
// it (option 1 in the issue, adding the filters to `list_page_history`, was
// rejected: those rows genuinely happened and the History view exists to show
// what happened). The test below shows it no longer decides anything, because
// `(device_id, seq)` — already on every `HistoryEntry` — addresses the op
// regardless of how either query numbers its rows.
// ---------------------------------------------------------------------------

/// Fixture for the test below. A page with two children and an edit; then the
/// swipe's `delete_block`; then ONE undo of the earlier edit, whose `is_undo =
/// 1` reverse row lands ABOVE the delete. That single row is the whole skew:
/// the delete is at history index 1 and the newest op undo can take.
///
/// Returns `(page_id, child2_id, delete_ref, delete_index)`, where
/// `delete_index` is the delete's index in the history list.
async fn seed_history_index_vs_undo_order_4328(
    pool: &SqlitePool,
    mat: &Materializer,
) -> (String, String, OpRef, usize) {
    let (page_id, child_ids) = create_page_with_children(pool, mat).await;
    let child1 = child_ids[0].clone();
    let child2 = child_ids[1].clone();

    edit_block_inner(pool, DEV, mat, child1.clone().into(), "edited".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // The swipe.
    delete_block_inner(pool, DEV, mat, child2.clone().into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // The prior undo, by ref so it targets the EDIT and not the delete that is
    // now the newest undoable op. Its reverse op is stamped `now_ms()`
    // (`reverse_op_timestamp`), so it sorts above the delete.
    let edit_ref = find_op_ref(pool, &page_id, "edit_block").await;
    undo_op_inner(pool, DEV, mat, edit_ref)
        .await
        .expect("the prior undo must succeed");
    mat.flush_background().await.unwrap();

    let history =
        list_page_history_inner(pool, page_id.clone(), None, &test_space_scope(), None, None)
            .await
            .unwrap();

    let (idx, entry) = history
        .items
        .iter()
        .enumerate()
        .find(|(_, e)| e.op_type == "delete_block" && history_entry_block_id(e) == child2)
        .expect("the delete of child2 must appear in the page history");

    let delete_ref = OpRef {
        device_id: entry.device_id.clone(),
        seq: entry.seq,
    };
    (page_id, child2, delete_ref, idx)
}

/// `payload.block_id` of a history entry — the same field
/// `undoDeleteOfImpl`'s scan reads.
fn history_entry_block_id(entry: &HistoryEntry) -> String {
    serde_json::from_str::<serde_json::Value>(&entry.payload)
        .ok()
        .and_then(|v| v["block_id"].as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// Newest `(device_id, seq)` of the given op type on a page, via the history
/// list (so the test addresses ops the way the frontend does).
async fn find_op_ref(pool: &SqlitePool, page_id: &str, op_type: &str) -> OpRef {
    let history = list_page_history_inner(
        pool,
        page_id.to_owned(),
        Some(op_type.to_owned()),
        &test_space_scope(),
        None,
        None,
    )
    .await
    .unwrap();
    let entry = history
        .items
        .first()
        .unwrap_or_else(|| panic!("no {op_type} op on page {page_id}"));
    OpRef {
        device_id: entry.device_id.clone(),
        seq: entry.seq,
    }
}

/// The fix: address the op by `(device_id, seq)` read straight off the
/// `HistoryEntry` the scan selected, and the fixture undoes the right op
/// although the delete's history index is skewed by one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn swipe_delete_undo_targets_the_delete_by_ref_after_one_undo_4328() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (_page_id, child2, delete_ref, delete_index) =
        seed_history_index_vs_undo_order_4328(&pool, &mat).await;
    assert_eq!(delete_index, 1, "#4328 fixture must be skewed by one");

    let result = undo_op_inner(&pool, DEV, &mat, delete_ref.clone())
        .await
        .expect("ref-addressed undo of the delete must succeed");
    mat.flush_background().await.unwrap();

    assert_eq!(
        (
            result.reversed_op.device_id.as_str(),
            result.reversed_op.seq
        ),
        (delete_ref.device_id.as_str(), delete_ref.seq),
        "#4328: the ref-addressed undo must reverse exactly the op the history \
         scan selected"
    );
    assert_eq!(
        result.reversed_op_type, "delete_block",
        "#4328: and that op must be the delete, not a neighbour"
    );

    let restored = get_block_inner(&pool, child2.clone().into()).await.unwrap();
    assert!(
        restored.deleted_at.is_none(),
        "#4328: undoing the delete by ref must bring child2 back"
    );
}

/// The `is_replicated = 1` half of the same divergence, isolated. A foreign
/// audit `delete_block` for a block on this page IS listed by
/// `list_page_history` (correct — it happened on a peer) and IS refused by
/// `undo_op`. That refusal is why `undoDeleteOfImpl`'s scan skips
/// replicated entries rather than merely tolerating them: picking one would
/// make the toast a guaranteed error.
///
/// This pins the BEHAVIOUR, not one implementation of it, and that is
/// deliberate — falsification found TWO independent guards on this path and
/// disabling either alone leaves the test green:
///
///   1. `verify_undo_targets_in_tx`'s `row.is_replicated != 0` arm, which
///      `undo_ops_inner` runs inside the IMMEDIATE transaction;
///   2. `reverse::reject_replicated_targets`, which `revert_ops_in_tx` runs
///      before computing any reverse.
///
/// Both return `AppError::Validation`, so the assertion below cannot tell
/// them apart, and it is not trying to: what the frontend depends on is that
/// `undo_op` refuses, not which layer refuses. Verified by disabling BOTH —
/// only then does this test fail. If you remove one, this stays green on
/// purpose; if you remove both, it reddens.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_op_refuses_a_replicated_foreign_delete_listed_by_history_4328() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, child_ids) = create_page_with_children(&pool, &mat).await;
    let child1 = child_ids[0].clone();

    // A peer clock ahead of this device's: the audit row sorts ABOVE every
    // local op, which is also how a sync burst shifts a positional mapping
    // with no user action at all.
    append_replicated_op(
        &pool,
        "peer-device",
        7,
        OpPayload::DeleteBlock(agaric_store::op::DeleteBlockPayload {
            block_id: child1.clone().into(),
        }),
        agaric_lib::db::now_ms() + 60_000,
    )
    .await;

    let history = list_page_history_inner(&pool, page_id, None, &test_space_scope(), None, None)
        .await
        .unwrap();
    let foreign = history
        .items
        .first()
        .expect("#4328: history must be non-empty");
    assert!(
        foreign.op_type == "delete_block" && foreign.is_replicated,
        "#4328: the foreign delete must be LISTED, and newest — history shows \
         what happened, on every device. Got {:?}",
        (&foreign.op_type, foreign.is_replicated)
    );

    let err = undo_op_inner(
        &pool,
        DEV,
        &mat,
        OpRef {
            device_id: foreign.device_id.clone(),
            seq: foreign.seq,
        },
    )
    .await
    .expect_err("#4328: undo_op must refuse a replicated foreign op");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "#4328: the refusal is a Validation error (#2481), got {err:?}"
    );

    // The local block is untouched: an audit row is never applied here.
    let child = get_block_inner(&pool, child1.clone().into()).await.unwrap();
    assert!(
        child.deleted_at.is_none(),
        "#4328: an audit-only delete must not have deleted the local block"
    );
}

/// A bulk *Clear* over blocks that never carried `completed_at` must
/// stay undoable.
///
/// `write_todo_timestamp_transitions_in_tx` clears the lifecycle stamps on the
/// edges out of a state. Emitted unconditionally, the clear over two plain
/// `TODO` blocks appended a `DeleteProperty(completed_at)` per block for a key
/// neither had; such a delete records no prior value, so
/// `reverse_delete_property` looks in the op log, finds none, and answers
/// `NotFound`, which is not a skippable non-reversible — so
/// `compute_reverse_batch` aborted the WHOLE group and Ctrl+Z after the
/// gesture restored nothing.
///
/// The third block is `CANCELLED`, which is a task with no `created_at` (that
/// stamp is written only on the edges into `TODO` / `DOING`), so this covers
/// BOTH presence guards: removing either `prior.has_completed_at` or
/// `prior.has_created_at` turns this red at the `undo_page_group_inner` call.
///
/// The page and the prior states are written by `OTHER_DEV` so the same-device
/// walk bounds the group at exactly the `DEV` clear, and the restored states
/// are therefore the real prior ones rather than "no state".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_survives_a_bulk_clear_of_never_completed_blocks_5074() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let page = create_block_inner(
        &pool,
        OTHER_DEV,
        &mat,
        "page".into(),
        "Tasks".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let mut ids = Vec::new();
    for i in 0..3 {
        let b = create_block_inner(
            &pool,
            OTHER_DEV,
            &mat,
            "content".into(),
            format!("task {i}"),
            Some(page.id.clone()),
            Some(i + 1),
        )
        .await
        .unwrap();
        ids.push(b.id);
    }
    settle(&mat).await;

    // Prior states, written by the OTHER device so they are outside the
    // group: two open tasks (created_at, no completed_at) and one CANCELLED
    // (neither stamp).
    let open = ids[..2].to_vec();
    let cancelled = vec![ids[2].clone()];
    set_todo_state_batch_inner(&pool, OTHER_DEV, &mat, open.clone(), Some("TODO".into()))
        .await
        .unwrap();
    set_todo_state_batch_inner(
        &pool,
        OTHER_DEV,
        &mat,
        cancelled.clone(),
        Some("CANCELLED".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in &ids {
        let stamp: Option<String> = sqlx::query_scalar(
            "SELECT value_date FROM block_properties \
             WHERE block_id = ? AND key = 'completed_at'",
        )
        .bind(id.as_str())
        .fetch_optional(&pool)
        .await
        .unwrap()
        .flatten();
        assert_eq!(
            stamp, None,
            "fixture: {id} must never have carried a completed_at"
        );
    }
    let cancelled_created_at: Option<String> = sqlx::query_scalar(
        "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'created_at'",
    )
    .bind(ids[2].as_str())
    .fetch_optional(&pool)
    .await
    .unwrap()
    .flatten();
    assert_eq!(
        cancelled_created_at, None,
        "fixture: a CANCELLED block must never have carried a created_at"
    );

    // The gesture: multi-select all three, "Clear".
    let cleared = set_todo_state_batch_inner(&pool, DEV, &mat, ids.clone(), None)
        .await
        .unwrap();
    assert_eq!(cleared, 3);
    settle(&mat).await;
    for id in &ids {
        let state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(state, None, "fixture: {id} must be cleared before the undo");
    }

    // Ctrl+Z over the page.
    let results = undo_page_group_inner(
        &pool,
        DEV,
        &mat,
        page.id.clone().into_string(),
        0,
        1_000_000,
    )
    .await
    .expect("a bulk clear over never-completed blocks must stay undoable (#5074)");
    settle(&mat).await;

    assert!(
        !results.is_empty(),
        "the group must contain the cleared blocks' ops"
    );
    for (id, expected) in ids.iter().zip(["TODO", "TODO", "CANCELLED"]) {
        let state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            state.as_deref(),
            Some(expected),
            "{id} must be back to {expected} after the group undo"
        );
    }
}

// ======================================================================
// A move of a block created by an append is undoable
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_reverses_move_of_appended_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let a = append_child(&pool, &mat, &page, "A").await;
    let b = append_child(&pool, &mat, &page, "B").await;
    let c = append_child(&pool, &mat, &page, "C").await;

    move_block_inner(&pool, DEV, &mat, a.clone(), Some(page.clone()), 2)
        .await
        .unwrap();
    settle(&mat).await;
    let (device_id, seq): (String, i64) = sqlx::query_as(
        "SELECT device_id, seq FROM op_log WHERE block_id = ? AND op_type = 'move_block'",
    )
    .bind(a.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();

    let results = undo_ops_inner(&pool, DEV, &mat, vec![OpRef { device_id, seq }])
        .await
        .expect("a ref-addressed undo of a move of an appended block must undo (#5155)");
    settle(&mat).await;

    assert_eq!(results.len(), 1, "one op reversed");
    assert_eq!(
        results[0].reversed_op_type, "move_block",
        "the move is the op undone"
    );
    assert_eq!(
        live_children(&pool, &page).await,
        [a.as_str(), b.as_str(), c.as_str()],
        "A is back at the slot its append resolved to"
    );
}

// ======================================================================
// Reverse-path parity with the forward path
// ======================================================================

/// Does the engine hold `id`, in `space`?
fn in_doc(state: &agaric_engine::loro::shared::LoroState, space: &str, id: &str) -> bool {
    let space = SpaceId::from_trusted(space);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("for_doc");
    let engine = guard.engine_mut();
    let held = engine.contains_block(id) && engine.space_of(id).as_deref() == Some(space.as_str());
    drop(guard);
    held
}

/// Undoing a "Move to space" puts the page and its blocks back in the space
/// they left, in SQL and in the engine: a reverse that wrote SQL alone would
/// never reach another device.
///
/// Counter-delta test: reads the process-global `sql_only_fallback::count()`
/// (`src-tauri/tests/AGENTS.md` § "Process-global state"; nextest only).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_move_to_space_puts_the_page_back_in_its_space_5238() {
    use agaric_engine::apply::sql_only_fallback;

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();
    let page = space_page(&pool, &mat).await;
    let child = append_child(&pool, &mat, &page, "body").await;
    settle(&mat).await;
    ensure_test_space_b(&pool).await;

    // The header's "Move to space": A → B.
    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(TEST_SPACE_B_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in [page.as_str(), child.as_str()] {
        assert!(
            in_doc(state, TEST_SPACE_B_ID, id),
            "sanity: after the move {id} is in B"
        );
    }

    // Ctrl+Z undoes the space op.
    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "set_property", page.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "set_property");

    for id in [page.as_str(), child.as_str()] {
        let space_id: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            space_id.as_deref(),
            Some(TEST_SPACE_ID),
            "{id}: SQL back in A"
        );
        assert!(
            in_doc(state, TEST_SPACE_ID, id),
            "{id}: the undo must put the page back in A in the engine too"
        );
    }

    // A later edit takes the engine path — not the SQL-only fallback that
    // never syncs.
    let fallbacks_before = sql_only_fallback::count();
    edit_block_inner(&pool, DEV, &mat, child.clone(), "edited after undo".into())
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        sql_only_fallback::count() - fallbacks_before,
        0,
        "an edit after the undo must go through A's engine, not the SQL-only fallback"
    );
    let content = {
        let space = SpaceId::from_trusted(TEST_SPACE_ID);
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        let content = guard
            .engine_mut()
            .read_block_content(child.as_str())
            .expect("read_block_content");
        drop(guard);
        content
    };
    assert_eq!(
        content.as_deref(),
        Some("edited after undo"),
        "A's doc carries the post-undo edit"
    );

    // Redo takes the same arm the other way.
    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in [page.as_str(), child.as_str()] {
        assert!(
            in_doc(state, TEST_SPACE_B_ID, id),
            "{id}: the redo must put the page in B again"
        );
    }
    mat.shutdown();
}

/// `ids` live in `space`: the SQL column and the engine agree.
async fn assert_homed_in(
    pool: &SqlitePool,
    mat: &Materializer,
    ids: &[&BlockId],
    space: &str,
    when: &str,
) {
    for id in ids {
        let space_id: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(space_id.as_deref(), Some(space), "{when}: {id} in SQL");
        assert!(
            in_doc(mat.loro_state(), space, id.as_str()),
            "{when}: {id} must be in {space} in the engine"
        );
    }
}

/// Two pages in A, and a block moved from the first to the second
/// (by an agent, in the issue). Returns `(from, to, block, the move's ref)`.
async fn block_moved_between_pages_6047(
    pool: &SqlitePool,
    mat: &Materializer,
) -> (BlockId, BlockId, BlockId, OpRef) {
    let from = space_page(pool, mat).await;
    let to = create_page_in_space_inner(pool, DEV, mat, None, "To".into(), TEST_SPACE_ID.into())
        .await
        .unwrap();
    let block = append_child(pool, mat, &from, "moved").await;
    move_block_inner(pool, DEV, mat, block.clone(), Some(to.clone()), 0)
        .await
        .unwrap();
    settle(mat).await;
    let seq: i64 = sqlx::query_scalar(
        "SELECT seq FROM op_log WHERE op_type = 'move_block' AND block_id = ? AND device_id = ?",
    )
    .bind(block.as_str())
    .bind(DEV)
    .fetch_one(pool)
    .await
    .unwrap();
    let move_ref = OpRef {
        device_id: DEV.into(),
        seq,
    };
    (from, to, block, move_ref)
}

/// Edit `block` and assert the edit took `space`'s engine, not the SQL-only
/// fallback that never syncs.
async fn assert_next_edit_takes_the_engine(
    pool: &SqlitePool,
    mat: &Materializer,
    block: &BlockId,
    space: &str,
) {
    let fallbacks_before = agaric_engine::apply::sql_only_fallback::count();
    edit_block_inner(pool, DEV, mat, block.clone(), "edited after revert".into())
        .await
        .unwrap();
    settle(mat).await;
    assert_eq!(
        agaric_engine::apply::sql_only_fallback::count() - fallbacks_before,
        0,
        "the edit after the revert must take {space}'s engine, not the SQL-only fallback"
    );
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&SpaceId::from_trusted(space)), DEV)
        .expect("for_doc");
    let content = guard
        .engine_mut()
        .read_block_content(block.as_str())
        .expect("read_block_content");
    drop(guard);
    assert_eq!(
        content.as_deref(),
        Some("edited after revert"),
        "{space}'s doc carries the edit"
    );
}

/// Reverting a move after the destination page moved to another space takes the
/// block back to its old page and that page's space.
///
/// Counter-delta test: reads the process-global `sql_only_fallback::count()`
/// (`src-tauri/tests/AGENTS.md` § "Process-global state"; nextest only).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_of_a_move_takes_the_block_back_from_another_space_6047() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (from, to, block, move_ref) = block_moved_between_pages_6047(&pool, &mat).await;
    move_page_to_space_b(&pool, &mat, &to).await;
    assert_homed_in(&pool, &mat, &[&to, &block], TEST_SPACE_B_ID, "sanity").await;

    revert_ops_inner(&pool, DEV, &mat, vec![move_ref])
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        parent_of(&pool, &block).await.as_deref(),
        Some(from.as_str())
    );
    assert_homed_in(&pool, &mat, &[&block], TEST_SPACE_ID, "after the revert").await;
    assert_next_edit_takes_the_engine(&pool, &mat, &block, TEST_SPACE_ID).await;
    mat.shutdown();
}

async fn move_page_to_space_b(pool: &SqlitePool, mat: &Materializer, page: &BlockId) {
    ensure_test_space_b(pool).await;
    set_property_inner(
        pool,
        DEV,
        mat,
        page.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(TEST_SPACE_B_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(mat).await;
}

async fn parent_of(pool: &SqlitePool, block: &BlockId) -> Option<String> {
    sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(block.as_str())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The other half: within one space the revert still puts the block
/// back, in SQL and in the engine.
///
/// Counter-delta test: reads the process-global `sql_only_fallback::count()`
/// (`src-tauri/tests/AGENTS.md` § "Process-global state"; nextest only).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revert_of_a_move_within_one_space_puts_the_block_back_6047() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (from, _to, block, move_ref) = block_moved_between_pages_6047(&pool, &mat).await;

    revert_ops_inner(&pool, DEV, &mat, vec![move_ref])
        .await
        .expect("a revert within one space must apply");
    settle(&mat).await;

    let (parent, page): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT parent_id, page_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(parent.as_deref(), Some(from.as_str()), "SQL parent is back");
    assert_eq!(page.as_deref(), Some(from.as_str()), "SQL page is back");
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&SpaceId::from_trusted(TEST_SPACE_ID)), DEV)
        .expect("for_doc");
    let engine_parent = guard
        .engine_mut()
        .read_parent(block.as_str())
        .expect("read_parent");
    drop(guard);
    assert_eq!(
        engine_parent.as_deref(),
        Some(from.as_str()),
        "the engine's parent is back too"
    );
    assert_next_edit_takes_the_engine(&pool, &mat, &block, TEST_SPACE_ID).await;
    mat.shutdown();
}

/// The redo the same: the move is undone, the destination page moves to B, and
/// the redo takes the block there.
///
/// Counter-delta test: reads the process-global `sql_only_fallback::count()`
/// (`src-tauri/tests/AGENTS.md` § "Process-global state"; nextest only).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redo_of_a_move_takes_the_block_to_another_space_6047() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_from, to, block, move_ref) = block_moved_between_pages_6047(&pool, &mat).await;
    let undo = undo_op_inner(&pool, DEV, &mat, move_ref).await.unwrap();
    settle(&mat).await;
    move_page_to_space_b(&pool, &mat, &to).await;

    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(parent_of(&pool, &block).await.as_deref(), Some(to.as_str()));
    assert_homed_in(&pool, &mat, &[&block], TEST_SPACE_B_ID, "after the redo").await;
    assert_next_edit_takes_the_engine(&pool, &mat, &block, TEST_SPACE_B_ID).await;
    mat.shutdown();
}

/// A page in A with one block, born on a peer: the creates of both are
/// replicated audit rows. Then moved A → B here: the page's first LOCAL
/// `set_property(space)`, whose only prior is the replicated birth.
async fn peer_born_page_moved_to_b(pool: &SqlitePool, mat: &Materializer) -> (BlockId, BlockId) {
    let page = space_page(pool, mat).await;
    let block = append_child(pool, mat, &page, "body").await;
    settle(mat).await;
    ensure_test_space_b(pool).await;
    let birth: Vec<(String, i64)> =
        sqlx::query_as("SELECT device_id, seq FROM op_log WHERE block_id IN (?, ?)")
            .bind(page.as_str())
            .bind(block.as_str())
            .fetch_all(pool)
            .await
            .unwrap();
    assert_eq!(
        birth.len(),
        2,
        "the birth is the page's create and the block's"
    );
    for (device_id, seq) in &birth {
        mark_op_replicated(pool, device_id, *seq).await;
    }

    set_property_inner(
        pool,
        DEV,
        mat,
        page.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(TEST_SPACE_B_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(mat).await;
    assert_homed_in(
        pool,
        mat,
        &[&page, &block],
        TEST_SPACE_B_ID,
        "sanity: after the move",
    )
    .await;
    (page, block)
}

/// A page made in A here and moved to B: its birth is no part of an undo group,
/// and the move is, though it is the page's first `space` op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_undo_group_takes_back_the_first_move_of_a_page_made_here_7901() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    ensure_test_space_b(&pool).await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(TEST_SPACE_B_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page_id = page.as_str().to_owned();
    let group = undo_page_group_inner(&pool, DEV, &mat, page_id, 0, 60_000)
        .await
        .unwrap();
    settle(&mat).await;

    let undone: Vec<&str> = group.iter().map(|u| u.reversed_op_type.as_str()).collect();
    assert_eq!(undone, ["set_property"], "the move, and not the create");
    assert_homed_in(&pool, &mat, &[&page], TEST_SPACE_ID, "after the undo").await;
    mat.shutdown();
}

/// The group path shares the row universe: the move seeds a group of
/// one (the replicated birth rows neither join nor break it) and the group
/// undo re-homes the page the same way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_undo_group_restores_the_space_of_a_peer_born_page_5262() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, block) = peer_born_page_moved_to_b(&pool, &mat).await;
    let page_id = page.as_str().to_owned();

    assert_eq!(
        find_undo_group_inner(&pool, &page_id, 0, 60_000)
            .await
            .unwrap(),
        1,
        "the move seeds a group of one"
    );
    let group = undo_page_group_inner(&pool, DEV, &mat, page_id, 0, 60_000)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(group.len(), 1, "the group holds the move alone");
    assert_eq!(group[0].reversed_op_type, "set_property");
    assert_homed_in(
        &pool,
        &mat,
        &[&page, &block],
        TEST_SPACE_ID,
        "after the group undo",
    )
    .await;
    mat.shutdown();
}

/// The ref-addressed undo (History view, `undo_op` / `undo_ops`) runs
/// the batch kernel: same outcome, and the redo moves the page back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_restores_the_space_of_a_peer_born_page_5262() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, block) = peer_born_page_moved_to_b(&pool, &mat).await;
    let (device_id, seq): (String, i64) = sqlx::query_as(
        "SELECT device_id, seq FROM op_log WHERE block_id = ? AND is_replicated = 0",
    )
    .bind(page.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();

    let results = undo_ops_inner(&pool, DEV, &mat, vec![OpRef { device_id, seq }])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(results.len(), 1, "one op reversed");
    assert_eq!(results[0].reversed_op_type, "set_property");
    assert_homed_in(
        &pool,
        &mat,
        &[&page, &block],
        TEST_SPACE_ID,
        "after the undo",
    )
    .await;

    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        results[0].new_op_ref.device_id.clone(),
        results[0].new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_homed_in(
        &pool,
        &mat,
        &[&page, &block],
        TEST_SPACE_B_ID,
        "after the redo",
    )
    .await;
    mat.shutdown();
}

// ======================================================================
// Undoing a space move re-nests the pages the move detached
// ======================================================================

/// `(parent_id, position)` of a block's SQL row.
async fn sql_placement(pool: &SqlitePool, id: &BlockId) -> (Option<String>, Option<i64>) {
    sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
        .bind(id.as_str())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `(parent_id, position)` of a block in `space`'s doc.
fn doc_placement(
    state: &agaric_engine::loro::shared::LoroState,
    space: &str,
    id: &BlockId,
) -> (Option<String>, i64) {
    let space = SpaceId::from_trusted(space);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("for_doc");
    let snapshot = guard
        .engine_mut()
        .read_block(id.as_str())
        .expect("read_block")
        .expect("block in the doc");
    drop(guard);
    (snapshot.parent_id, snapshot.position)
}

/// A page nested under `parent` in space A, created the way the app does
/// (its create op records the slot it appended at).
async fn nested_page(
    pool: &SqlitePool,
    mat: &Materializer,
    parent: &BlockId,
    title: &str,
) -> BlockId {
    create_page_in_space_inner(
        pool,
        DEV,
        mat,
        Some(parent.as_str().to_owned()),
        title.into(),
        TEST_SPACE_ID.into(),
    )
    .await
    .unwrap()
}

/// The header's "Move to space" on `page`.
async fn move_page_to(pool: &SqlitePool, mat: &Materializer, page: &BlockId, space: &str) {
    set_property_inner(
        pool,
        DEV,
        mat,
        page.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(space.into()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(mat).await;
}

/// The ref of the newest local `set_property` op on `block`.
async fn newest_set_property_ref(pool: &SqlitePool, block: &BlockId) -> OpRef {
    let (device_id, seq): (String, i64) = sqlx::query_as(
        "SELECT device_id, seq FROM op_log \
         WHERE block_id = ? AND op_type = 'set_property' AND is_replicated = 0 \
         ORDER BY created_at DESC, seq DESC LIMIT 1",
    )
    .bind(block.as_str())
    .fetch_one(pool)
    .await
    .unwrap();
    OpRef { device_id, seq }
}

async fn inherited_tag_count(pool: &SqlitePool, block: &BlockId, tag: &BlockId) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?")
        .bind(block.as_str())
        .bind(tag.as_str())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Moving P to B re-rooted K (nested under P) and K2 (nested under
/// P's block C) in A, and no op recorded that, so undoing the move left them
/// roots. The undo must put each back under its parent at the slot its
/// LATEST placement op recorded, in A's doc and in SQL, with the tags
/// inherited down that chain back. K's latest placement is a move to slot 1,
/// not its create at slot 0, so the order pins which op was consulted. Redo
/// detaches them again through the forward path.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_ops_renests_the_pages_a_space_move_detached_5267() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();
    let page = space_page(&pool, &mat).await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    let c = append_child(&pool, &mat, &page, "body").await;
    move_block_inner(&pool, DEV, &mat, k.clone(), Some(page.clone()), 1)
        .await
        .unwrap();
    let k2 = nested_page(&pool, &mat, &c, "K2").await;
    let tag = create_block_inner(&pool, DEV, &mat, "tag".into(), "label".into(), None, None)
        .await
        .unwrap()
        .id;
    add_tag_inner(&pool, DEV, &mat, page.clone(), tag.clone())
        .await
        .unwrap();
    settle(&mat).await;
    ensure_test_space_b(&pool).await;
    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), k.as_str()],
        "precondition: K was moved behind C"
    );
    assert_eq!(live_children(&pool, &c).await, [k2.as_str()]);
    assert_eq!(
        inherited_tag_count(&pool, &k2, &tag).await,
        1,
        "precondition: K2 inherits P's tag"
    );

    move_page_to(&pool, &mat, &page, TEST_SPACE_B_ID).await;
    for id in [&k, &k2] {
        assert_eq!(
            sql_placement(&pool, id).await.0,
            None,
            "sanity: the move re-rooted {id} in A"
        );
        assert_eq!(doc_placement(state, TEST_SPACE_ID, id).0, None);
    }
    assert_eq!(
        inherited_tag_count(&pool, &k2, &tag).await,
        0,
        "sanity: the detach dropped the inherited tag"
    );

    let results = undo_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![newest_set_property_ref(&pool, &page).await],
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(results[0].reversed_op_type, "set_property");

    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), k.as_str()],
        "K is back under P at the slot its move recorded"
    );
    assert_eq!(
        live_children(&pool, &c).await,
        [k2.as_str()],
        "K2 is back under C"
    );
    assert_eq!(
        sql_placement(&pool, &k).await,
        (Some(page.as_str().to_owned()), Some(2))
    );
    assert_eq!(
        sql_placement(&pool, &k2).await,
        (Some(c.as_str().to_owned()), Some(1))
    );
    assert_eq!(
        doc_placement(state, TEST_SPACE_ID, &k),
        (Some(page.as_str().to_owned()), 2),
        "A's doc agrees: K second under P"
    );
    assert_eq!(
        doc_placement(state, TEST_SPACE_ID, &k2),
        (Some(c.as_str().to_owned()), 1),
        "A's doc agrees: K2 under C"
    );
    assert_eq!(
        inherited_tag_count(&pool, &k2, &tag).await,
        1,
        "K2 inherits P's tag down the restored chain"
    );

    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        results[0].new_op_ref.device_id.clone(),
        results[0].new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    for id in [&k, &k2] {
        assert_eq!(
            sql_placement(&pool, id).await.0,
            None,
            "the redo re-roots {id} again"
        );
        assert_eq!(doc_placement(state, TEST_SPACE_ID, id).0, None);
    }

    // Ctrl+Z once more: neither the detach nor the re-nest recorded an op, so
    // the latest placement ops still point under P.
    let again = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "set_property", page.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(again.reversed_op_type, "set_property");
    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), k.as_str()],
        "undo→redo→undo re-nests K"
    );
    assert_eq!(live_children(&pool, &c).await, [k2.as_str()]);
    mat.shutdown();
}

/// The same through the Pages view's batch move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_undo_of_move_blocks_to_space_renests_the_detached_page_5267() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();
    let page = space_page(&pool, &mat).await;
    let c = append_child(&pool, &mat, &page, "body").await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    settle(&mat).await;
    ensure_test_space_b(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_B_ID).await;

    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![page.clone()],
        TEST_SPACE_B_ID.into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(
        sql_placement(&pool, &k).await.0,
        None,
        "sanity: the batch move re-rooted K"
    );

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "set_property", page.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "set_property");
    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), k.as_str()],
        "K is back under P at the slot its create recorded"
    );
    assert_eq!(
        doc_placement(state, TEST_SPACE_ID, &k),
        (Some(page.as_str().to_owned()), 2),
        "A's doc agrees"
    );
    mat.shutdown();
}

/// A nested page moved alone leaves its parent in the other space, so it
/// enters the new one at the root (#7586); the undo puts it back under the
/// parent its create recorded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_nested_page_s_own_move_puts_it_back_under_its_parent_7586() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();
    let page = space_page(&pool, &mat).await;
    let c = append_child(&pool, &mat, &page, "body").await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    settle(&mat).await;
    ensure_test_space_b(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_B_ID).await;

    move_page_to(&pool, &mat, &k, TEST_SPACE_B_ID).await;
    settle(&mat).await;
    assert_eq!(
        sql_placement(&pool, &k).await.0,
        None,
        "K's parent stayed in the other space: K is a root of its new one"
    );
    assert_eq!(
        doc_placement(state, TEST_SPACE_B_ID, &k).0,
        None,
        "the new doc agrees"
    );

    undo_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![newest_set_property_ref(&pool, &k).await],
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), k.as_str()],
        "K is back under P at the slot its create recorded"
    );
    assert_eq!(
        doc_placement(state, TEST_SPACE_ID, &k),
        (Some(page.as_str().to_owned()), 2),
        "the doc agrees"
    );
    mat.shutdown();
}

/// A detached page the user placed since keeps that placement: K
/// was moved under another page Q, K2 to the root by an explicit move. Both
/// latest placement ops point away from P, so the undo leaves them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_leaves_a_detached_page_placed_elsewhere_since_5267() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    let k2 = nested_page(&pool, &mat, &page, "K2").await;
    let q = create_page_in_space_inner(&pool, DEV, &mat, None, "Q".into(), TEST_SPACE_ID.into())
        .await
        .unwrap();
    settle(&mat).await;
    ensure_test_space_b(&pool).await;

    move_page_to(&pool, &mat, &page, TEST_SPACE_B_ID).await;
    let space_op = newest_set_property_ref(&pool, &page).await;
    move_block_inner(&pool, DEV, &mat, k.clone(), Some(q.clone()), 0)
        .await
        .unwrap();
    move_block_inner(&pool, DEV, &mat, k2.clone(), None, 0)
        .await
        .unwrap();
    settle(&mat).await;

    undo_ops_inner(&pool, DEV, &mat, vec![space_op])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        sql_placement(&pool, &k).await.0.as_deref(),
        Some(q.as_str()),
        "K stays under Q"
    );
    assert_eq!(
        sql_placement(&pool, &k2).await.0,
        None,
        "K2 stays at the root it was moved to"
    );
    assert_eq!(
        live_children(&pool, &page).await,
        Vec::<String>::new(),
        "nothing re-nested under P"
    );
    mat.shutdown();
}

/// The placement consulted is the latest op on the page whoever
/// authored it: a peer's `move_block` audit row (ingested, never applied
/// locally) is the latest here and names slot 0, so the undo puts K first,
/// not at the slot its own local create recorded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_renests_by_a_peer_placement_op_5267() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let c = append_child(&pool, &mat, &page, "body").await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    settle(&mat).await;
    ensure_test_space_b(&pool).await;
    let after_local: i64 = sqlx::query_scalar("SELECT MAX(created_at) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    append_replicated_op(
        &pool,
        "peer-5267",
        1,
        OpPayload::MoveBlock(agaric_store::op::MoveBlockPayload {
            block_id: k.clone(),
            new_parent_id: Some(page.clone()),
            new_position: 1,
            new_index: Some(0),
            prior: None,
        }),
        after_local + 1,
    )
    .await;

    move_page_to(&pool, &mat, &page, TEST_SPACE_B_ID).await;
    assert_eq!(
        sql_placement(&pool, &k).await.0,
        None,
        "sanity: the move re-rooted K"
    );
    undo_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![newest_set_property_ref(&pool, &page).await],
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(
        live_children(&pool, &page).await,
        [k.as_str(), c.as_str()],
        "K re-enters at the peer op's slot 0"
    );
    mat.shutdown();
}

/// Only an undo re-nests: moving P back to A by hand is a fresh
/// forward move, and K stays the root the first move made it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_page_back_by_hand_does_not_renest_5267() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let k = nested_page(&pool, &mat, &page, "K").await;
    settle(&mat).await;
    ensure_test_space_b(&pool).await;
    move_page_to(&pool, &mat, &page, TEST_SPACE_B_ID).await;

    move_page_to(&pool, &mat, &page, TEST_SPACE_ID).await;
    let space_id: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(page.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        space_id.as_deref(),
        Some(TEST_SPACE_ID),
        "sanity: P is back in A"
    );
    assert_eq!(
        sql_placement(&pool, &k).await.0,
        None,
        "K keeps the root the first move gave it"
    );
    mat.shutdown();
}

async fn inherited_rows(pool: &SqlitePool) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT block_id, tag_id, inherited_from FROM block_tag_inherited \
         ORDER BY block_id, tag_id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/// `block_tag_inherited` as the undo left it, asserted equal to a full
/// rebuild, then returned for the scenario's own membership assertion.
async fn inherited_after_undo_equals_rebuild(
    pool: &SqlitePool,
    what: &str,
) -> Vec<(String, String, String)> {
    let after_undo = inherited_rows(pool).await;
    agaric_store::tag_inheritance::rebuild_all(pool)
        .await
        .unwrap();
    let rebuilt = inherited_rows(pool).await;
    assert_eq!(
        after_undo, rebuilt,
        "{what}: block_tag_inherited after the undo must equal a full rebuild"
    );
    rebuilt
}

/// A page with a tagged block `x`, a block `y`, and the tag — the #5240
/// fixture. `y` is under `x` when `y_under_x`, else a sibling of it.
async fn tagged_fixture(
    pool: &SqlitePool,
    mat: &Materializer,
    y_under_x: bool,
) -> (BlockId, BlockId, BlockId, BlockId) {
    let page = space_page(pool, mat).await;
    let x = append_child(pool, mat, &page, "x").await;
    let y = append_child(pool, mat, if y_under_x { &x } else { &page }, "y").await;
    let tag = BlockId::from_trusted("01TAG0000000000000000000T1");
    insert_block(pool, tag.as_str(), "tag", "t", None, None).await;
    (page, x, y, tag)
}

/// Undoing an add-tag must drop the tag the children inherited from it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_add_tag_clears_the_inherited_tag_on_children_5240() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_, x, y, tag) = tagged_fixture(&pool, &mat, true).await;

    add_tag_inner(&pool, DEV, &mat, x.clone(), tag.clone())
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        inherited_rows(&pool).await,
        vec![(y.to_string(), tag.to_string(), x.to_string())],
        "sanity: y inherits the tag from x"
    );

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "add_tag", x.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "add_tag");
    let rows = inherited_after_undo_equals_rebuild(&pool, "undo add-tag").await;
    assert_eq!(rows, vec![], "y must no longer inherit the undone tag");
    mat.shutdown();
}

/// Undoing an indent (a move under a tagged block) must drop the tag
/// the block inherited while indented.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_indent_clears_the_tag_inherited_while_indented_5240() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, x, y, tag) = tagged_fixture(&pool, &mat, false).await;
    add_tag_inner(&pool, DEV, &mat, x.clone(), tag.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // Tab: y under x.
    move_block_inner(&pool, DEV, &mat, y.clone(), Some(x.clone()), 0)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        inherited_rows(&pool).await,
        vec![(y.to_string(), tag.to_string(), x.to_string())],
        "sanity: indented y inherits x's tag"
    );

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "move_block", y.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "move_block");
    assert_eq!(live_children(&pool, &page).await, [x.as_str(), y.as_str()]);
    let rows = inherited_after_undo_equals_rebuild(&pool, "undo indent").await;
    assert_eq!(rows, vec![], "y back beside x must not inherit x's tag");
    mat.shutdown();
}

/// Undoing an outdent (a move out from under a tagged block) must
/// restore the tag the block inherits there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_outdent_restores_the_inherited_tag_5240() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, x, y, tag) = tagged_fixture(&pool, &mat, true).await;
    add_tag_inner(&pool, DEV, &mat, x.clone(), tag.clone())
        .await
        .unwrap();
    settle(&mat).await;

    // Shift-Tab: y out to the page.
    move_block_inner(&pool, DEV, &mat, y.clone(), Some(page.clone()), 1)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        inherited_rows(&pool).await,
        vec![],
        "sanity: outdented y inherits nothing"
    );

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "move_block", y.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "move_block");
    assert_eq!(live_children(&pool, &x).await, [y.as_str()]);
    let rows = inherited_after_undo_equals_rebuild(&pool, "undo outdent").await;
    assert_eq!(
        rows,
        vec![(y.to_string(), tag.to_string(), x.to_string())],
        "y back under x inherits x's tag again"
    );
    mat.shutdown();
}

/// Undoing a delete must re-link references written to a restored
/// DESCENDANT while it was trashed, as the Trash restore does for the whole
/// cohort. The undo path reindexed the seed alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_delete_relinks_references_to_restored_children_5252() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let x = append_child(&pool, &mat, &page, "x").await;
    let y = append_child(&pool, &mat, &x, "y").await;
    let other =
        create_page_in_space_inner(&pool, DEV, &mat, None, "Other".into(), TEST_SPACE_ID.into())
            .await
            .unwrap();
    let referrer = append_child(&pool, &mat, &other, "r").await;
    settle(&mat).await;

    delete_block_inner(&pool, DEV, &mat, x.clone())
        .await
        .unwrap();
    settle(&mat).await;
    // Written while y is trashed: the link token has no live target.
    edit_block_inner(&pool, DEV, &mat, referrer.clone(), format!("see [[{y}]]"))
        .await
        .unwrap();
    settle(&mat).await;
    let backlinks = get_backlinks_inner(&pool, y.clone(), None, None, &test_space_scope())
        .await
        .unwrap();
    assert_eq!(
        backlinks.items.len(),
        0,
        "sanity: a trashed y has no backlinks"
    );

    let undo = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_block", x.as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(undo.reversed_op_type, "delete_block");
    let backlinks = get_backlinks_inner(&pool, y.clone(), None, None, &test_space_scope())
        .await
        .unwrap();
    assert_eq!(
        backlinks.items.len(),
        1,
        "the undone delete must re-link the reference to the restored child y"
    );
    assert_eq!(backlinks.items[0].id.as_str(), referrer.as_str());
    mat.shutdown();
}

/// Positional undo stops at the page's birth: the root's own
/// `create_block` and its first `set_property(space)` are never seeds or group
/// members, so a Ctrl+Z past the page's content is a no-op instead of
/// trashing the page (or stripping its space) while it stays open.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_undo_stops_at_the_pages_birth_5259() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let typed = append_child(&pool, &mat, &page, "typed").await;
    settle(&mat).await;
    let page_id = page.as_str().to_owned();

    // Ctrl+Z: the typing goes — and ONLY the typing, although the birth ops
    // sit inside the window.
    let first = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, 60_000)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        first.len(),
        1,
        "the group holds the typed block's create alone"
    );
    assert_eq!(first[0].reversed_op_type, "create_block");
    assert_eq!(first[0].reversed_op.seq, {
        let seq: i64 = sqlx::query_scalar(
            "SELECT seq FROM op_log WHERE op_type = 'create_block' AND block_id = ?",
        )
        .bind(typed.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
        seq
    });

    // Ctrl+Z again: nothing left to undo.
    let second = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), 0, 60_000)
        .await
        .unwrap();
    assert!(second.is_empty(), "past the content the group is empty");

    let (deleted_at, space_id): (Option<i64>, Option<String>) =
        sqlx::query_as("SELECT deleted_at, space_id FROM blocks WHERE id = ?")
            .bind(page.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(deleted_at, None, "the page is not trashed");
    assert_eq!(
        space_id.as_deref(),
        Some(TEST_SPACE_ID),
        "the page keeps its space"
    );
    assert_eq!(live_children(&pool, &page).await, Vec::<String>::new());

    // The History view still lists the page's creation.
    let history = list_page_history_inner(&pool, page_id, None, &test_space_scope(), None, None)
        .await
        .unwrap();
    assert_eq!(
        history
            .items
            .iter()
            .filter(|e| e.op_type == "create_block" && !e.is_replicated)
            .count(),
        2,
        "History keeps the page's own create beside the typed block's"
    );
    mat.shutdown();
}

/// A peer's attachment reaches this device through the engine, so its
/// only `add_attachment` here is the peer's replicated op. Undoing this
/// device's delete of it rebuilds the row from that op, under the name and at
/// the path the row held when it was deleted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_deleting_a_peers_attachment_restores_it_5608() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_, child_ids) = create_page_with_children(&pool, &mat).await;
    let att_id = "01HZ5608PEERATTACHMENTXXXX";
    // Before the local delete, which `now` stamps.
    let add_ts: i64 = 1_700_000_000_000;
    append_replicated_op(
        &pool,
        "PEER-5608",
        1,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(att_id),
            block_id: BlockId::from_trusted(&child_ids[0]),
            mime_type: "image/png".into(),
            filename: "peer.png".into(),
            size_bytes: 4,
            fs_path: "attachments/PEERPATH".into(),
            content_hash: None,
        }),
        add_ts,
    )
    .await;
    // The row the import projected, at this device's path and renamed here.
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, 'image/png', 'kept.png', 4, 'attachments/LOCALPATH', ?)",
    )
    .bind(att_id)
    .bind(&child_ids[0])
    .bind(add_ts)
    .execute(&pool)
    .await
    .unwrap();
    delete_attachment_inner(&pool, DEV, &mat, dir.path(), BlockId::from_trusted(att_id))
        .await
        .unwrap();

    let result = undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "delete_attachment", att_id).await,
    )
    .await
    .expect("the delete reverses from the peer's add");

    assert_eq!(result.new_op_type, "add_attachment");
    let row: (String, String) =
        sqlx::query_as("SELECT filename, fs_path FROM attachments WHERE id = ?")
            .bind(att_id)
            .fetch_one(&pool)
            .await
            .expect("the row is back");
    assert_eq!(
        row,
        ("kept.png".to_owned(), "attachments/LOCALPATH".to_owned()),
        "as it stood when deleted"
    );
}

/// `(todo_state, priority, due_date, scheduled_date)` of a block, and its
/// `block_properties` rows as `(key, value_text, value_num, value_date,
/// value_ref, value_bool)`.
type ValueSlots = (
    (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ),
    Vec<(
        String,
        Option<String>,
        Option<f64>,
        Option<String>,
        Option<String>,
        Option<i64>,
    )>,
);

async fn value_slots(pool: &SqlitePool, id: &str) -> ValueSlots {
    let columns =
        sqlx::query_as::<
            _,
            (
                Option<String>,
                Option<String>,
                Option<String>,
                Option<String>,
            ),
        >("SELECT todo_state, priority, due_date, scheduled_date FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap();
    let rows = sqlx::query_as::<
        _,
        (
            String,
            Option<String>,
            Option<f64>,
            Option<String>,
            Option<String>,
            Option<i64>,
        ),
    >(
        "SELECT key, value_text, value_num, value_date, value_ref, value_bool \
         FROM block_properties WHERE block_id = ? ORDER BY key",
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .unwrap();
    (columns, rows)
}

/// The refs of every `op_type` op on `block`, oldest first.
async fn op_refs_of_type(pool: &SqlitePool, op_type: &str, block: &str) -> Vec<OpRef> {
    sqlx::query_as::<_, (String, i64)>(
        "SELECT device_id, seq FROM op_log WHERE op_type = ? AND block_id = ? ORDER BY seq",
    )
    .bind(op_type)
    .bind(block)
    .fetch_all(pool)
    .await
    .unwrap()
    .into_iter()
    .map(|(device_id, seq)| OpRef { device_id, seq })
    .collect()
}

/// Write a value into every column-backed key and every typed
/// `block_properties` slot of `target`, straight to the tables: no local op
/// sets them, as when a peer's sync projected them. The date is under a
/// built-in key and the ref under a key the block's space declares a ref:
/// under a key with no definition each is text.
async fn seed_values_no_op_set(pool: &SqlitePool, target: &str, ref_target: &str) {
    assign_all_to_test_space(pool).await;
    create_test_property_def(pool, "p_ref".into(), "ref".into(), None)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE blocks SET todo_state = 'TODO', priority = '2', due_date = '2026-09-10', \
         scheduled_date = '2026-09-11' WHERE id = ?",
    )
    .bind(target)
    .execute(pool)
    .await
    .unwrap();
    for (key, text, num, date, reference, boolean) in [
        ("p_text", Some("hello"), None, None, None, None),
        ("p_num", None, Some(4.5_f64), None, None, None),
        ("meeting_date", None, None, Some("2026-01-02"), None, None),
        ("p_ref", None, None, None, Some(ref_target), None),
        ("p_bool", None, None, None, None, Some(1_i64)),
    ] {
        sqlx::query(
            "INSERT INTO block_properties \
             (block_id, key, value_text, value_num, value_date, value_ref, value_bool) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(target)
        .bind(key)
        .bind(text)
        .bind(num)
        .bind(date)
        .bind(reference)
        .bind(boolean)
        .execute(pool)
        .await
        .unwrap();
    }
}

/// A delete records the value it removes in the slot that value lives
/// in, so its undo restores every column-backed key and every typed
/// `block_properties` slot exactly. The values are written to the tables
/// directly: no local op set them, as when a peer's sync projected them, so the
/// op-log lookup the undo used to rely on finds nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_restores_every_value_slot_of_a_deleted_property_5918() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, child_ids) = create_page_with_children(&pool, &mat).await;
    let target = child_ids[0].clone();
    seed_values_no_op_set(&pool, &target, &child_ids[1]).await;
    let before = value_slots(&pool, &target).await;

    let keys = [
        "todo_state",
        "priority",
        "due_date",
        "scheduled_date",
        "p_text",
        "p_num",
        "meeting_date",
        "p_ref",
        "p_bool",
    ];
    for key in keys {
        delete_property_inner(&pool, DEV, &mat, target.clone().into(), key.into())
            .await
            .unwrap();
    }
    settle(&mat).await;
    assert_eq!(
        value_slots(&pool, &target).await,
        ((None, None, None, None), Vec::new()),
        "sanity: the deletes removed every value"
    );
    let deletes = op_refs_of_type(&pool, "delete_property", &target).await;
    assert_eq!(deletes.len(), keys.len(), "sanity: one delete op per key");

    revert_ops_inner(&pool, DEV, &mat, deletes)
        .await
        .expect("#5918: undoing the deletes of values no local op set must not fail");
    settle(&mat).await;

    assert_eq!(
        value_slots(&pool, &target).await,
        before,
        "every column and every typed slot is back exactly"
    );
    mat.shutdown();
}

/// A done task made bulleted is two writes, the list style's set and
/// the task's clear, and the frontend undoes the refs they return as one entry,
/// newest first. That gives back the task and the stamps cleared with it (their
/// refs are among those the clear returns) and drops the style; redone in the
/// order they were made, the refs take the task and its stamps off again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_redo_of_a_task_made_bulleted_by_the_refs_of_its_two_writes_6156() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, child_ids) = create_page_with_children(&pool, &mat).await;
    let target = child_ids[0].clone();
    // TODO, then DONE, leaves both stamps, `created_at` and `completed_at`.
    for state in ["TODO", "DONE"] {
        set_todo_state_inner(&pool, DEV, &mat, target.clone().into(), Some(state.into()))
            .await
            .unwrap();
    }
    settle(&mat).await;
    let task = value_slots(&pool, &target).await;
    let keys = |slots: &ValueSlots| slots.1.iter().map(|row| row.0.clone()).collect::<Vec<_>>();
    assert_eq!(task.0.0.as_deref(), Some("DONE"), "sanity: a done task");
    assert_eq!(
        keys(&task),
        ["completed_at", "created_at"],
        "sanity: it holds both stamps"
    );

    let style = capture_op_refs(set_property_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
        "listStyle".into(),
        Some("bullet".into()),
        None,
        None,
        None,
        None,
        None,
    ))
    .await
    .unwrap();
    let clear = capture_op_refs(delete_property_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
        "todo_state".into(),
    ))
    .await
    .unwrap();
    settle(&mat).await;
    let bulleted = value_slots(&pool, &target).await;
    assert_eq!(bulleted.0.0, None, "sanity: the clear took the state off");
    assert_eq!(
        keys(&bulleted),
        ["listStyle"],
        "sanity: the stamps went with the state, and the style stays"
    );
    assert_eq!(style.op_refs.len(), 1, "the style's set");
    assert_eq!(
        clear.op_refs.len(),
        3,
        "the state's delete, then the clear of each stamp"
    );

    let made: Vec<OpRef> = style.op_refs.into_iter().chain(clear.op_refs).collect();
    let undone = undo_ops_inner(&pool, DEV, &mat, made.into_iter().rev().collect())
        .await
        .expect("#6156: one undo of the two writes' refs must not fail");
    settle(&mat).await;
    assert_eq!(undone.len(), 4, "one reverse per op");
    assert_eq!(
        value_slots(&pool, &target).await,
        task,
        "the task and both stamps are back, and the style is gone"
    );

    for result in undone.iter().rev() {
        redo_page_op_inner(
            &pool,
            DEV,
            &mat,
            result.new_op_ref.device_id.clone(),
            result.new_op_ref.seq,
        )
        .await
        .expect("#6156: redoing each reverse must not fail");
    }
    settle(&mat).await;
    assert_eq!(
        value_slots(&pool, &target).await,
        bulleted,
        "the redo takes the task and both stamps off, and the style is back"
    );
    mat.shutdown();
}

/// The refs of setting each of `ids` to `style`, or of taking its
/// style off for `None`.
async fn set_list_styles(
    pool: &SqlitePool,
    mat: &Materializer,
    ids: &[String],
    style: Option<&str>,
) -> Vec<OpRef> {
    let mut refs = Vec::new();
    for id in ids {
        let written = match style {
            Some(style) => {
                capture_op_refs(set_property_inner(
                    pool,
                    DEV,
                    mat,
                    id.clone().into(),
                    "listStyle".into(),
                    Some(style.into()),
                    None,
                    None,
                    None,
                    None,
                    None,
                ))
                .await
                .unwrap()
                .op_refs
            }
            None => {
                capture_op_refs(delete_property_inner(
                    pool,
                    DEV,
                    mat,
                    id.clone().into(),
                    "listStyle".into(),
                ))
                .await
                .unwrap()
                .op_refs
            }
        };
        refs.extend(written);
    }
    refs
}

/// Bullets made tasks are the batch's set and the styles' clears, and
/// the frontend undoes the refs they return as one entry, newest first. That
/// gives back the bullets and takes the tasks and their stamps off, while a
/// priority written after them stays: an undo by position would take it too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_bullets_made_tasks_by_the_batch_refs_keeps_a_later_priority_6156() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, ids) = create_page_with_children(&pool, &mat).await;
    set_list_styles(&pool, &mat, &ids, Some("bullet")).await;
    settle(&mat).await;
    let mut bullets = Vec::new();
    for id in &ids {
        bullets.push(value_slots(&pool, id).await);
    }

    let batch = capture_op_refs(set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        ids.iter().map(|id| BlockId::from(id.clone())).collect(),
        Some("TODO".into()),
    ))
    .await
    .unwrap();
    let styles = set_list_styles(&pool, &mat, &ids, None).await;
    settle(&mat).await;
    assert_eq!(batch.inner, 2, "sanity: the batch set both blocks");
    assert_eq!(
        batch.op_refs.len(),
        4,
        "the state's set and the `created_at` stamp, per block"
    );
    assert_eq!(styles.len(), 2, "one clear per style");
    for id in &ids {
        let task = value_slots(&pool, id).await;
        assert_eq!(task.0.0.as_deref(), Some("TODO"), "sanity: a task");
        assert_eq!(task.1.len(), 1, "sanity: its stamp, and no style");
    }

    set_priority_inner(&pool, DEV, &mat, ids[0].clone().into(), Some("1".into()))
        .await
        .unwrap();
    let made: Vec<OpRef> = batch.op_refs.into_iter().chain(styles).collect();
    let undone = undo_ops_inner(&pool, DEV, &mat, made.into_iter().rev().collect())
        .await
        .expect("#6156: one undo of the batch's and the styles' refs must not fail");
    settle(&mat).await;

    assert_eq!(undone.len(), 6, "one reverse per op");
    let mut kept = bullets[0].clone();
    kept.0.1 = Some("1".into());
    assert_eq!(
        value_slots(&pool, &ids[0]).await,
        kept,
        "the bullet is back and the task gone, and the later priority stays"
    );
    assert_eq!(
        value_slots(&pool, &ids[1]).await,
        bullets[1],
        "the bullet is back and the task gone"
    );
    mat.shutdown();
}

/// The other direction: tasks made bulleted are the styles' sets and
/// the batch's clear, which records each task's state, so the undo of their
/// refs gives back the tasks and their stamps and takes the bullets off, while
/// a later priority stays. One task is done, so the clear also takes its
/// `completed_at` off, and the undo gives that back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_tasks_made_bulleted_by_the_batch_refs_keeps_a_later_priority_6156() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, ids) = create_page_with_children(&pool, &mat).await;
    let block_ids = || ids.iter().map(|id| BlockId::from(id.clone())).collect();
    set_todo_state_batch_inner(&pool, DEV, &mat, block_ids(), Some("TODO".into()))
        .await
        .unwrap();
    set_todo_state_inner(&pool, DEV, &mat, ids[1].clone().into(), Some("DONE".into()))
        .await
        .unwrap();
    settle(&mat).await;
    let mut tasks = Vec::new();
    for id in &ids {
        tasks.push(value_slots(&pool, id).await);
    }

    let styles = set_list_styles(&pool, &mat, &ids, Some("bullet")).await;
    let batch = capture_op_refs(set_todo_state_batch_inner(
        &pool,
        DEV,
        &mat,
        block_ids(),
        None,
    ))
    .await
    .unwrap();
    settle(&mat).await;
    // Per block the state's clear and its `created_at`'s; the done one's `completed_at` too.
    assert_eq!(batch.op_refs.len(), 5, "one ref per clear");
    for id in &ids {
        let bulleted = value_slots(&pool, id).await;
        assert_eq!(bulleted.0.0, None, "sanity: the clear took the state off");
        assert_eq!(bulleted.1.len(), 1, "sanity: the style, and no stamp");
    }

    set_priority_inner(&pool, DEV, &mat, ids[0].clone().into(), Some("1".into()))
        .await
        .unwrap();
    let made: Vec<OpRef> = styles.into_iter().chain(batch.op_refs).collect();
    let undone = undo_ops_inner(&pool, DEV, &mat, made.into_iter().rev().collect())
        .await
        .expect("#6156: one undo of the styles' and the batch's refs must not fail");
    settle(&mat).await;

    assert_eq!(undone.len(), 7, "one reverse per op");
    let mut kept = tasks[0].clone();
    kept.0.1 = Some("1".into());
    assert_eq!(
        value_slots(&pool, &ids[0]).await,
        kept,
        "the task and its stamp are back and the bullet gone, and the later priority stays"
    );
    assert_eq!(
        value_slots(&pool, &ids[1]).await,
        tasks[1],
        "the done task and both its stamps are back and the bullet gone"
    );
    mat.shutdown();
}

/// One bullet made a task is `set_todo_state`'s writes and the style's
/// clear, and the frontend undoes the refs they return as one entry, newest
/// first. That gives back the bullet and takes the task and its stamp off,
/// while a priority written after stays: an undo by position would take it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_bullet_made_a_task_by_the_refs_of_set_todo_state_keeps_a_later_priority_6156() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, ids) = create_page_with_children(&pool, &mat).await;
    let target = ids[0].clone();
    set_list_styles(&pool, &mat, std::slice::from_ref(&target), Some("bullet")).await;
    settle(&mat).await;
    let bullet = value_slots(&pool, &target).await;

    let state = capture_op_refs(Box::pin(set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
        Some("TODO".into()),
    )))
    .await
    .unwrap();
    let style = set_list_styles(&pool, &mat, std::slice::from_ref(&target), None).await;
    settle(&mat).await;
    assert_eq!(
        state.op_refs.len(),
        2,
        "the state's set and the `created_at` stamp"
    );
    assert_eq!(style.len(), 1, "the style's clear");
    let task = value_slots(&pool, &target).await;
    assert_eq!(task.0.0.as_deref(), Some("TODO"), "sanity: a task");
    assert_eq!(task.1.len(), 1, "sanity: its stamp, and no style");

    set_priority_inner(&pool, DEV, &mat, target.clone().into(), Some("1".into()))
        .await
        .unwrap();
    let made: Vec<OpRef> = state.op_refs.into_iter().chain(style).collect();
    let undone = undo_ops_inner(&pool, DEV, &mat, made.into_iter().rev().collect())
        .await
        .expect("#6156: one undo of the state's and the style's refs must not fail");
    settle(&mat).await;

    assert_eq!(undone.len(), 3, "one reverse per op");
    let mut kept = bullet;
    kept.0.1 = Some("1".into());
    assert_eq!(
        value_slots(&pool, &target).await,
        kept,
        "the bullet is back and the task and its stamp gone, and the later priority stays"
    );
    mat.shutdown();
}

/// Completing a repeating task also makes its next occurrence, in the
/// same transaction, so the refs `set_todo_state` returns cover that block's
/// creation and its properties too: one undo of them gives the block back as it
/// was, with no state and no `completed_at`, and takes the occurrence away, as
/// the group undo it replaces did. A bare ref-set would fail the whole undo on
/// any op it cannot reverse.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_repeating_task_completed_by_the_refs_of_set_todo_state_takes_its_next_occurrence_6156()
 {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page_id, ids) = create_page_with_children(&pool, &mat).await;
    let target = ids[0].clone();
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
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
    let before = value_slots(&pool, &target).await;
    let live_copies = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM blocks WHERE content = 'child one' AND deleted_at IS NULL",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(live_copies().await, 1, "sanity: one block of that text");

    let done = capture_op_refs(Box::pin(set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        target.clone().into(),
        Some("DONE".into()),
    )))
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(
        live_copies().await,
        2,
        "sanity: completing it made the next occurrence"
    );

    let undone = undo_ops_inner(
        &pool,
        DEV,
        &mat,
        done.op_refs.iter().cloned().rev().collect(),
    )
    .await
    .expect("#6156: one undo of the refs of a repeating completion must not fail");
    settle(&mat).await;

    assert_eq!(undone.len(), done.op_refs.len(), "one reverse per op");
    assert_eq!(
        value_slots(&pool, &target).await,
        before,
        "the block is as it was: no state, no `completed_at`"
    );
    assert_eq!(
        live_copies().await,
        1,
        "the next occurrence went with the completion"
    );
    mat.shutdown();
}

/// A set records the value it overwrites in the slot that value lives
/// in, so its undo restores every column-backed key and every typed
/// `block_properties` slot exactly. The values are written to the tables
/// directly: no local op set them, as when a peer's sync projected them, so the
/// op-log lookup the undo used to rely on finds nothing and clears the key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_restores_every_value_slot_a_set_overwrote_6014() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page_id, child_ids) = create_page_with_children(&pool, &mat).await;
    let target = child_ids[0].clone();
    seed_values_no_op_set(&pool, &target, &child_ids[1]).await;
    let before = value_slots(&pool, &target).await;

    for (key, text, num, date, reference, boolean) in [
        ("todo_state", Some("DOING"), None, None, None, None),
        ("priority", Some("1"), None, None, None, None),
        ("due_date", None, None, Some("2026-12-24"), None, None),
        ("scheduled_date", None, None, Some("2026-12-25"), None, None),
        ("p_text", Some("bye"), None, None, None, None),
        ("p_num", None, Some(7.0_f64), None, None, None),
        ("meeting_date", None, None, Some("2026-02-03"), None, None),
        ("p_ref", None, None, None, Some(page_id.as_str()), None),
        ("p_bool", None, None, None, None, Some(false)),
    ] {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            target.clone().into(),
            key.into(),
            text.map(String::from),
            num,
            date.map(String::from),
            reference.map(String::from),
            boolean,
            None,
        )
        .await
        .unwrap();
    }
    settle(&mat).await;
    assert_eq!(
        value_slots(&pool, &target).await.0,
        (
            Some("DOING".into()),
            Some("1".into()),
            Some("2026-12-24".into()),
            Some("2026-12-25".into())
        ),
        "sanity: the sets overwrote every column"
    );
    let sets = op_refs_of_type(&pool, "set_property", &target).await;

    revert_ops_inner(&pool, DEV, &mat, sets).await.unwrap();
    settle(&mat).await;

    assert_eq!(
        value_slots(&pool, &target).await,
        before,
        "every column and every typed slot is back exactly"
    );
    mat.shutdown();
}

/// `block`'s `note` text, `None` when it holds none.
async fn note_of(pool: &SqlitePool, block: &str) -> Option<String> {
    get_properties_inner(pool, BlockId::from_trusted(block))
        .await
        .unwrap()
        .into_iter()
        .find(|p| p.key == "note")
        .and_then(|p| p.value_text)
}

/// Sets `block`'s `note` to `text`.
async fn set_note(pool: &SqlitePool, mat: &Materializer, block: &str, text: &str) {
    set_property_inner(
        pool,
        DEV,
        mat,
        block.into(),
        "note".into(),
        Some(text.into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
}

/// Sets `note` to "old", removes it from the table the way a peer's delete
/// projects it (no local op), then sets it to "new".
async fn set_note_over_a_peer_delete(pool: &SqlitePool, mat: &Materializer, block: &str) {
    set_note(pool, mat, block, "old").await;
    sqlx::query("DELETE FROM block_properties WHERE block_id = ? AND key = 'note'")
        .bind(block)
        .execute(pool)
        .await
        .unwrap();
    assert_eq!(
        note_of(pool, block).await,
        None,
        "sanity: the peer's delete removed it"
    );
    set_note(pool, mat, block, "new").await;
    settle(mat).await;
    assert_eq!(
        note_of(pool, block).await,
        Some("new".into()),
        "sanity: the set after the delete landed"
    );
}

/// A set over a key a peer has since deleted records that the key was
/// absent, so its undo deletes the key instead of restoring the older local
/// value the op log still holds, through `undo_op` and `revert_ops`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_set_over_a_key_a_peer_deleted_deletes_it_6014() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_, child_ids) = create_page_with_children(&pool, &mat).await;

    set_note_over_a_peer_delete(&pool, &mat, &child_ids[0]).await;
    undo_op_inner(
        &pool,
        DEV,
        &mat,
        newest_op_ref(&pool, "set_property", child_ids[0].as_str()).await,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(
        note_of(&pool, &child_ids[0]).await,
        None,
        "undo_op: the key is gone, not back to the logged \"old\""
    );

    set_note_over_a_peer_delete(&pool, &mat, &child_ids[1]).await;
    let sets = op_refs_of_type(&pool, "set_property", &child_ids[1]).await;
    let newest = sets.last().cloned().expect("sanity: the block has set ops");
    revert_ops_inner(&pool, DEV, &mat, vec![newest])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        note_of(&pool, &child_ids[1]).await,
        None,
        "batch kernel: the key is gone, not back to the logged \"old\""
    );
    mat.shutdown();
}

// ======================================================================
// Undo on a device that syncs with another. Foreign state arrives
// through the engine; its op rows, when any arrive, are audit-only, so an
// undo rebuilt from this device's op log alone misses it.
// ======================================================================

/// One device of a two-device test.
struct Peer {
    pool: SqlitePool,
    mat: Materializer,
    id: &'static str,
    _dir: tempfile::TempDir,
}

async fn peer(id: &'static str) -> Peer {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap::bootstrap_spaces(&pool, id, &mat)
        .await
        .unwrap();
    Peer {
        pool,
        mat,
        id,
        _dir: dir,
    }
}

/// Ships `space`'s doc from `from` to `to` as the catch-up does. Only the doc
/// travels: no op row reaches `to`.
async fn ship(from: &Peer, to: &Peer, space: &BlockId) {
    use agaric_sync::sync_protocol::loro_sync::{apply_remote, prepare_outgoing};

    settle(&from.mat).await;
    let msg = prepare_outgoing(
        &from.pool,
        &from.mat.loro_state().registry,
        &doc_of(&SpaceId::from_trusted(space.as_str())),
        from.id,
        None,
    )
    .await
    .unwrap();
    apply_remote(&to.pool, &to.mat.loro_state().registry, to.id, msg)
        .await
        .unwrap();
    settle(&to.mat).await;
}

/// Makes, on `on`, a space holding a page with the blocks "x", "y" and "z".
/// Returns the space, the page and the three blocks in order.
async fn page_of_three(on: &Peer) -> (BlockId, BlockId, [BlockId; 3]) {
    let space = create_space_inner(&on.pool, on.id, &on.mat, "Shared".into(), None)
        .await
        .unwrap();
    let page = create_page_in_space_inner(
        &on.pool,
        on.id,
        &on.mat,
        None,
        "Plan".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    let mut blocks = Vec::new();
    for (index, text) in [(0, "x"), (1, "y"), (2, "z")] {
        let block = create_block_inner(
            &on.pool,
            on.id,
            &on.mat,
            "content".into(),
            text.into(),
            Some(page.clone()),
            Some(index),
        )
        .await
        .unwrap();
        blocks.push(block.id);
    }
    settle(&on.mat).await;
    let blocks: [BlockId; 3] = blocks.try_into().expect("three blocks");
    (space, page, blocks)
}

/// `parent`'s live children, in order.
async fn children(pool: &SqlitePool, parent: &BlockId) -> Vec<BlockId> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
         ORDER BY position ASC, id ASC",
    )
    .bind(parent.as_str())
    .fetch_all(pool)
    .await
    .unwrap()
    .iter()
    .map(|id| BlockId::from_trusted(id))
    .collect()
}

/// Indents `z` under `x`, as Tab does.
async fn indent(on: &Peer, z: &BlockId, x: &BlockId) {
    move_block_inner(&on.pool, on.id, &on.mat, z.clone(), Some(x.clone()), 0)
        .await
        .unwrap();
    settle(&on.mat).await;
    assert_eq!(
        children(&on.pool, x).await,
        vec![z.clone()],
        "sanity: the block is indented"
    );
}

/// B makes the blocks, A indents one and undoes it. A's op log holds
/// no create for a block born on B, so the undo found no slot to restore and
/// refused; the move now records the slot it left. The group undo and the ref
/// undo each run on a block that no earlier move or undo on A has placed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_moving_a_peer_born_block_restores_its_slot_6046() {
    let b = peer(OTHER_DEV).await;
    let (space, page, [x, y, z]) = page_of_three(&b).await;
    let a = peer(DEV).await;
    ship(&b, &a, &space).await;
    b.mat.shutdown();
    let laid_out = vec![x.clone(), y.clone(), z.clone()];
    assert_eq!(
        children(&a.pool, &page).await,
        laid_out,
        "sanity: B's blocks reached A"
    );
    assert!(
        op_refs_of_type(&a.pool, "create_block", z.as_str())
            .await
            .is_empty(),
        "sanity: A's op log holds no create for z"
    );

    indent(&a, &z, &x).await;
    let group = undo_page_group_inner(&a.pool, DEV, &a.mat, page.as_str().to_owned(), 0, 0)
        .await
        .expect("#6046: the group undo of the move must not refuse");
    settle(&a.mat).await;
    assert_eq!(group.len(), 1, "the move is A's only op on the page");
    assert_eq!(
        children(&a.pool, &page).await,
        laid_out,
        "group undo: z is back in its slot"
    );

    indent(&a, &y, &x).await;
    let moved = op_refs_of_type(&a.pool, "move_block", y.as_str())
        .await
        .pop()
        .expect("sanity: the indent is a move");
    undo_op_inner(&a.pool, DEV, &a.mat, moved)
        .await
        .expect("#6046: the ref undo of the move must not refuse");
    settle(&a.mat).await;
    assert_eq!(
        children(&a.pool, &page).await,
        laid_out,
        "batch kernel: y is back in its slot"
    );
    a.mat.shutdown();
}

/// A makes the blocks, B moves "z" to the top, and A indents it and
/// undoes that. B's move reached A through the engine alone, so the undo
/// rebuilt the slot from A's own create of "z" and put it back at the end,
/// reverting B's move. The move now records the slot it left: the top.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_moving_a_block_a_peer_moved_restores_the_peers_slot_6046() {
    let a = peer(DEV).await;
    let (space, page, [x, y, z]) = page_of_three(&a).await;
    let b = peer(OTHER_DEV).await;
    ship(&a, &b, &space).await;
    move_block_inner(&b.pool, OTHER_DEV, &b.mat, z.clone(), Some(page.clone()), 0)
        .await
        .unwrap();
    ship(&b, &a, &space).await;
    b.mat.shutdown();
    let peer_layout = vec![z.clone(), x.clone(), y.clone()];
    assert_eq!(
        children(&a.pool, &page).await,
        peer_layout,
        "sanity: B's move reached A"
    );

    indent(&a, &z, &x).await;
    undo_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        newest_op_ref(&a.pool, "move_block", z.as_str()).await,
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        children(&a.pool, &page).await,
        peer_layout,
        "z is back where B put it, not where A created it"
    );
    a.mat.shutdown();
}

/// `block`'s text.
async fn text_of(pool: &SqlitePool, block: &BlockId) -> Option<String> {
    get_block_inner(pool, block.clone()).await.unwrap().content
}

/// The newest `edit_block` op on `block`: its ref and its payload.
async fn newest_edit(pool: &SqlitePool, block: &BlockId) -> (OpRef, EditBlockPayload) {
    let edit = op_refs_of_type(pool, "edit_block", block.as_str())
        .await
        .pop()
        .expect("sanity: the block has an edit");
    let record = op_log::get_op_by_seq(&ReadPool(pool.clone()), &edit.device_id, edit.seq)
        .await
        .unwrap();
    (edit, serde_json::from_str(&record.payload).unwrap())
}

/// A edits "x" to "v1"; B, holding A's doc, edits it to "v2" at a LOWER `seq`
/// than A's edit, since `seq` counts per device; and the doc comes back to A.
/// `with_peer_row` also brings B's op row, as the op-log batch does. Without
/// it A holds B's text with no op behind it, as after a Loro merge.
async fn peer_edit_at_a_lower_seq(with_peer_row: bool) -> (Peer, BlockId) {
    let a = peer(DEV).await;
    let (space, _, [x, _, _]) = page_of_three(&a).await;
    edit_block_inner(&a.pool, DEV, &a.mat, x.clone(), "v1".into())
        .await
        .unwrap();
    let b = peer(OTHER_DEV).await;
    ship(&a, &b, &space).await;
    edit_block_inner(&b.pool, OTHER_DEV, &b.mat, x.clone(), "v2".into())
        .await
        .unwrap();
    let (a_edit, _) = newest_edit(&a.pool, &x).await;
    let (b_edit, _) = newest_edit(&b.pool, &x).await;
    assert!(
        b_edit.seq < a_edit.seq,
        "sanity: B's edit ({}) has the lower seq than A's ({})",
        b_edit.seq,
        a_edit.seq
    );
    if with_peer_row {
        let row: (String, i64, Option<String>, String, String, String, i64) = sqlx::query_as(
            "SELECT device_id, seq, parent_seqs, hash, op_type, payload, created_at \
             FROM op_log WHERE device_id = ? AND seq = ?",
        )
        .bind(&b_edit.device_id)
        .bind(b_edit.seq)
        .fetch_one(&b.pool)
        .await
        .unwrap();
        let transfer = agaric_sync::sync_protocol::types::OpTransfer {
            device_id: row.0,
            seq: row.1,
            parent_seqs: row.2,
            hash: row.3,
            op_type: row.4,
            payload: row.5,
            created_at: row.6,
            origin: "user".to_owned(),
        };
        agaric_sync::sync_protocol::insert_replicated_op(&a.pool, &transfer)
            .await
            .expect("B's edit row must ingest");
    }
    ship(&b, &a, &space).await;
    b.mat.shutdown();
    assert_eq!(
        text_of(&a.pool, &x).await.as_deref(),
        Some("v2"),
        "sanity: B's edit reached A"
    );
    (a, x)
}

/// A edits a block B edited and undoes it: B's text comes back. B's
/// edit has the lower `seq`, so the causal order the edit stamped its
/// predecessor by put A's own older edit first, and the undo brought back
/// "v1", erasing "v2" on every device. The edit now points at the row that
/// holds the live text, and records no text of its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_undo_after_a_peer_edit_at_a_lower_seq_restores_the_peers_text_6046() {
    let (a, x) = peer_edit_at_a_lower_seq(true).await;
    edit_block_inner(&a.pool, DEV, &a.mat, x.clone(), "v3".into())
        .await
        .unwrap();
    let (_, edit) = newest_edit(&a.pool, &x).await;
    assert_eq!(
        edit.prior_text, None,
        "B's row holds the overwritten text, so the edit records none"
    );

    undo_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        newest_op_ref(&a.pool, "edit_block", x.as_str()).await,
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        text_of(&a.pool, &x).await.as_deref(),
        Some("v2"),
        "B's text is back, not A's older \"v1\""
    );
    a.mat.shutdown();
}

/// The same with no op row from B, as after a Loro merge: no row
/// holds the text the edit overwrites, so the edit records it. The ref undo
/// runs the batch kernel.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_undo_restores_a_peer_text_no_op_row_holds_6046() {
    let (a, x) = peer_edit_at_a_lower_seq(false).await;
    edit_block_inner(&a.pool, DEV, &a.mat, x.clone(), "v3".into())
        .await
        .unwrap();
    let (edit_ref, edit) = newest_edit(&a.pool, &x).await;
    assert_eq!(
        edit.prior_text.as_deref(),
        Some("v2"),
        "the edit records the text no row holds"
    );

    undo_op_inner(&a.pool, DEV, &a.mat, edit_ref).await.unwrap();
    settle(&a.mat).await;
    assert_eq!(
        text_of(&a.pool, &x).await.as_deref(),
        Some("v2"),
        "B's text is back, not A's older \"v1\""
    );
    a.mat.shutdown();
}

/// Sets `block`'s `status` the way a peer's sync projects it: no local op.
async fn peer_sets_status(pool: &SqlitePool, block: &BlockId, status: &str) {
    sqlx::query("UPDATE block_properties SET value_text = ? WHERE block_id = ? AND key = 'status'")
        .bind(status)
        .bind(block.as_str())
        .execute(pool)
        .await
        .unwrap();
}

async fn status_of(pool: &SqlitePool, block: &BlockId) -> Option<String> {
    peer_values(pool, block).await.0
}

/// Every undo and redo records the value it overwrites, so each
/// restores what was live when the one it reverses ran, a value a peer set in
/// between included. Undoing a redo used to restore the last value this
/// device's op log held, over the peer's. Covers both places a reverse is
/// appended: the undo and the redo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_redo_keep_a_value_a_peer_set_in_between_6046() {
    let a = peer_set_properties_synced_to_a().await;
    set_property_inner(
        &a.pool,
        DEV,
        &a.mat,
        a.block.as_str().into(),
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
    settle(&a.mat).await;

    peer_sets_status(&a.pool, &a.block, "blocked").await;
    let undo = undo_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        newest_op_ref(&a.pool, "set_property", a.block.as_str()).await,
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        status_of(&a.pool, &a.block).await.as_deref(),
        Some("active"),
        "sanity: the undo restores what the set overwrote"
    );

    peer_sets_status(&a.pool, &a.block, "waiting").await;
    let redo = redo_page_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        undo.new_op_ref.device_id.clone(),
        undo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        status_of(&a.pool, &a.block).await.as_deref(),
        Some("blocked"),
        "the redo restores what the undo overwrote, not the set's \"done\""
    );

    peer_sets_status(&a.pool, &a.block, "paused").await;
    let undo_of_redo = undo_op_inner(&a.pool, DEV, &a.mat, redo.new_op_ref)
        .await
        .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        status_of(&a.pool, &a.block).await.as_deref(),
        Some("waiting"),
        "undoing the redo keeps the peer's value, not the undo's \"active\""
    );

    redo_page_op_inner(
        &a.pool,
        DEV,
        &a.mat,
        undo_of_redo.new_op_ref.device_id.clone(),
        undo_of_redo.new_op_ref.seq,
    )
    .await
    .unwrap();
    settle(&a.mat).await;
    assert_eq!(
        status_of(&a.pool, &a.block).await.as_deref(),
        Some("paused"),
        "redoing the ref undo restores what it overwrote, not the redo's \"blocked\""
    );
    a.mat.shutdown();
}

// ======================================================================
// An undo that would revive a tag name or page title another live
// tag or page of its space now holds is refused whole, as the rename is,
// and changes nothing.
// ======================================================================

/// A block of `block_type` named `name` in [`TEST_SPACE_ID`], made through
/// the commands.
async fn named_block_6051(
    pool: &SqlitePool,
    mat: &Materializer,
    block_type: &str,
    name: &str,
) -> BlockId {
    ensure_test_space(pool).await;
    mark_block_as_space(pool, TEST_SPACE_ID).await;
    let id = if block_type == "page" {
        create_page_in_space_inner(pool, DEV, mat, None, name.into(), TEST_SPACE_ID.into())
            .await
            .unwrap()
    } else {
        create_block_inner_with_space(
            pool,
            DEV,
            mat,
            block_type.into(),
            name.into(),
            None,
            None,
            &test_space_scope(),
            None,
        )
        .await
        .unwrap()
        .id
    };
    settle(mat).await;
    id
}

/// The ref of the newest `op_type` op on `block`.
async fn newest_op_ref_6051(pool: &SqlitePool, op_type: &str, block: &BlockId) -> OpRef {
    let seq: i64 = sqlx::query_scalar(
        "SELECT MAX(seq) FROM op_log WHERE op_type = ? AND block_id = ? AND device_id = ?",
    )
    .bind(op_type)
    .bind(block.as_str())
    .bind(DEV)
    .fetch_one(pool)
    .await
    .unwrap();
    OpRef {
        device_id: DEV.into(),
        seq,
    }
}

async fn deleted_and_content_6051(pool: &SqlitePool, block: &BlockId) -> (bool, Option<String>) {
    let (deleted_at, content): (Option<i64>, Option<String>) =
        sqlx::query_as("SELECT deleted_at, content FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(pool)
            .await
            .unwrap();
    (deleted_at.is_some(), content)
}

async fn op_count_6051(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

fn assert_name_taken_6051<T: std::fmt::Debug>(result: Result<T, AppError>, what: &str) {
    let err = result.expect_err(what);
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::DuplicatePageTitle),
        "{what}: the refusal names the clash as a rename's does; got {err:?}"
    );
}

/// Delete tag `work`, make a new `work`, undo the delete: refused, the old tag
/// stays in the trash and no op is appended. Once the new tag is gone the same
/// undo restores it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_tag_delete_is_refused_while_its_name_is_taken_6051() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let old = named_block_6051(&pool, &mat, "tag", "work").await;
    delete_block_inner(&pool, DEV, &mat, old.clone())
        .await
        .unwrap();
    settle(&mat).await;
    let delete_ref = newest_op_ref_6051(&pool, "delete_block", &old).await;
    let new = named_block_6051(&pool, &mat, "tag", "work").await;
    let ops_before = op_count_6051(&pool).await;

    assert_name_taken_6051(
        undo_op_inner(&pool, DEV, &mat, delete_ref.clone()).await,
        "undoing the delete while a live tag holds `work`",
    );
    assert_name_taken_6051(
        revert_ops_inner(&pool, DEV, &mat, vec![delete_ref.clone()]).await,
        "reverting the delete from History or MCP while a live tag holds `work`",
    );
    assert_eq!(
        deleted_and_content_6051(&pool, &old).await,
        (true, Some("work".into())),
        "the refused undo leaves the old tag in the trash"
    );
    assert_eq!(op_count_6051(&pool).await, ops_before, "and appends no op");

    delete_block_inner(&pool, DEV, &mat, new).await.unwrap();
    settle(&mat).await;
    undo_op_inner(&pool, DEV, &mat, delete_ref)
        .await
        .expect("with the name free again, the undo restores the tag");
    assert_eq!(
        deleted_and_content_6051(&pool, &old).await,
        (false, Some("work".into()))
    );
    mat.shutdown();
}

/// The same for a page title, and a point-in-time restore refuses whole rather
/// than skipping the one op: the maintainer's rule for #6051.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_page_delete_is_refused_while_its_title_is_taken_6051() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let old = named_block_6051(&pool, &mat, "page", "Home").await;
    let child = append_child(&pool, &mat, &old, "a note").await;
    settle(&mat).await;
    let before_the_delete = newest_op_ref_6051(&pool, "create_block", &child).await;
    delete_block_inner(&pool, DEV, &mat, old.clone())
        .await
        .unwrap();
    settle(&mat).await;
    let delete_ref = newest_op_ref_6051(&pool, "delete_block", &old).await;
    let _new = named_block_6051(&pool, &mat, "page", "Home").await;
    let ops_before = op_count_6051(&pool).await;

    assert_name_taken_6051(
        revert_ops_inner(&pool, DEV, &mat, vec![delete_ref]).await,
        "reverting the delete while a live page is titled `Home`",
    );
    assert_name_taken_6051(
        restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            old.as_str().into(),
            before_the_delete.device_id,
            before_the_delete.seq,
        )
        .await,
        "restoring the page to before its delete while a live page is titled `Home`",
    );
    assert_eq!(
        deleted_and_content_6051(&pool, &old).await,
        (true, Some("Home".into())),
        "the refused undo leaves the old page in the trash"
    );
    assert!(
        deleted_and_content_6051(&pool, &child).await.0,
        "and its child with it"
    );
    assert_eq!(op_count_6051(&pool).await, ops_before, "and appends no op");
    mat.shutdown();
}

/// Undoing a rename back onto a name a live tag or page of the space has taken
/// since is refused, and the block keeps its current name.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_rename_onto_a_taken_name_is_refused_6051() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    for (block_type, old_name, new_name) in [("tag", "work", "job"), ("page", "Plan", "Draft")] {
        let renamed = named_block_6051(&pool, &mat, block_type, old_name).await;
        edit_block_inner(&pool, DEV, &mat, renamed.clone(), new_name.into())
            .await
            .unwrap();
        settle(&mat).await;
        let rename_ref = newest_op_ref_6051(&pool, "edit_block", &renamed).await;
        let _holder = named_block_6051(&pool, &mat, block_type, old_name).await;
        let ops_before = op_count_6051(&pool).await;

        assert_name_taken_6051(
            undo_op_inner(&pool, DEV, &mat, rename_ref).await,
            &format!("undoing the {block_type} rename while `{old_name}` is taken"),
        );
        assert_name_taken_6051(
            undo_page_group_inner(&pool, DEV, &mat, renamed.as_str().into(), 0, 0).await,
            &format!("the group undo of the {block_type} rename"),
        );
        assert_eq!(
            deleted_and_content_6051(&pool, &renamed).await,
            (false, Some(new_name.into())),
            "the refused undo leaves the {block_type} named `{new_name}`"
        );
        assert_eq!(op_count_6051(&pool).await, ops_before, "and appends no op");
    }
    mat.shutdown();
}

/// A page's undo reads through its own transaction: with the other
/// writer of a two-writer pool held, it completes instead of waiting out the
/// pool's acquire timeout.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_needs_no_second_writer_6976() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, children) = create_page_with_children(&pool, &mat).await;
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        children[0].clone().into(),
        "edited".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;
    // Apart from the creates, which a zero window would group with it when they
    // share its millisecond.
    set_op_log_mutation_bypass(&pool, true).await;
    sqlx::query("UPDATE op_log SET created_at = created_at + 1 WHERE op_type = 'edit_block'")
        .execute(&pool)
        .await
        .unwrap();
    set_op_log_mutation_bypass(&pool, false).await;

    // Both connections are open from the start: the acquire timeout then bounds
    // only a wait for the one held below.
    let writers = sqlx::sqlite::SqlitePoolOptions::new()
        .min_connections(2)
        .max_connections(2)
        .acquire_timeout(std::time::Duration::from_millis(500))
        .connect_with(agaric_store::db::base_connect_options(
            &dir.path().join("test.db"),
        ))
        .await
        .unwrap();
    let _held = writers.acquire().await.unwrap();

    let undone = undo_page_group_inner(&writers, DEV, &mat, page, 0, 0)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(undone.len(), 1);
    let content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(&children[0])
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content, "child one");
}

// ======================================================================
// Undoing a move leaves SQL on the engine's ranks. An import writes the
// engine's rank to the blocks it changed alone, so any other rank in the group
// lets one edited block jump past siblings it never moved past.
// ======================================================================

/// `parent`'s children in the engine, trashed ones included, each with the
/// rank the engine gives it.
fn engine_ranks(mat: &Materializer, parent: &BlockId) -> Vec<(String, i64)> {
    let space = SpaceId::from_trusted(TEST_SPACE_ID);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .unwrap();
    let order = guard
        .engine_mut()
        .children_ordered_block_ids(Some(parent.as_str()))
        .unwrap();
    drop(guard);
    order.into_iter().zip(1_i64..).collect()
}

/// `parent`'s children in SQL, trashed ones included, each with its position.
async fn sql_ranks(pool: &SqlitePool, parent: &BlockId) -> Vec<(String, i64)> {
    sqlx::query_as("SELECT id, position FROM blocks WHERE parent_id = ? ORDER BY position, id")
        .bind(parent.as_str())
        .fetch_all(pool)
        .await
        .unwrap()
}

/// Two trashed blocks, then `names`, all under a new child of `page`.
async fn parent_with_trash_first(
    pool: &SqlitePool,
    mat: &Materializer,
    page: &BlockId,
    names: &[&str],
) -> (BlockId, Vec<BlockId>) {
    let parent = append_child(pool, mat, page, "parent").await;
    let mut trashed = Vec::new();
    for _ in 0..2 {
        trashed.push(append_child(pool, mat, &parent, "gone").await);
    }
    let mut kept = Vec::new();
    for name in names {
        kept.push(append_child(pool, mat, &parent, name).await);
    }
    for id in trashed {
        delete_block_inner(pool, DEV, mat, id).await.unwrap();
    }
    settle(mat).await;
    (parent, kept)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_move_ranks_both_groups_as_the_engine_does() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let (from, abc) = parent_with_trash_first(&pool, &mat, &page, &["A", "B", "C"]).await;
    let (to, de) = parent_with_trash_first(&pool, &mat, &page, &["D", "E"]).await;
    let ids = |blocks: &[BlockId]| -> Vec<String> {
        blocks.iter().map(|b| b.as_str().to_owned()).collect()
    };

    for (what, target) in [("in its own group", &from), ("to another parent", &to)] {
        move_block_inner(&pool, DEV, &mat, abc[2].clone(), Some(target.clone()), 0)
            .await
            .unwrap();
        settle(&mat).await;
        undo_op_inner(
            &pool,
            DEV,
            &mat,
            newest_op_ref(&pool, "move_block", abc[2].as_str()).await,
        )
        .await
        .unwrap();
        settle(&mat).await;

        assert_eq!(live_children(&pool, &from).await, ids(&abc), "moved {what}");
        assert_eq!(live_children(&pool, &to).await, ids(&de), "moved {what}");
        for parent in [&from, &to] {
            assert_eq!(
                sql_ranks(&pool, parent).await,
                engine_ranks(&mat, parent),
                "SQL ranks after undoing a move {what}"
            );
        }
    }
    mat.shutdown();
}

/// With no engine to rank by, the live blocks of both groups rank among
/// themselves.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_move_the_engine_lacks_ranks_the_live_blocks_of_both_groups() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let (from, abc) = parent_with_trash_first(&pool, &mat, &page, &["A", "B", "C"]).await;
    let (to, de) = parent_with_trash_first(&pool, &mat, &page, &["D", "E"]).await;
    move_block_inner(&pool, DEV, &mat, abc[1].clone(), Some(to.clone()), 0)
        .await
        .unwrap();
    settle(&mat).await;
    mat.shutdown();

    let without_engine = Materializer::new(pool.clone());
    let moved = newest_op_ref(&pool, "move_block", abc[1].as_str()).await;
    undo_op_inner(&pool, DEV, &without_engine, moved)
        .await
        .unwrap();

    for (parent, blocks) in [(&from, &abc), (&to, &de)] {
        let ranks: Vec<(String, i64)> = sqlx::query_as(
            "SELECT id, position FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(parent.as_str())
        .fetch_all(&pool)
        .await
        .unwrap();
        let dense: Vec<(String, i64)> = blocks
            .iter()
            .map(|b| b.as_str().to_owned())
            .zip(1..)
            .collect();
        assert_eq!(ranks, dense);
    }
    without_engine.shutdown();
}

/// Two moves that swap a block each between two parents, recorded before moves
/// kept their prior placement, undone as one group: the block still waiting for
/// its own reverse shifts no slot, in SQL or in the engine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_swap_between_parents_leaves_the_engine_on_the_restored_order() {
    use agaric_store::op::MoveBlockPayload;
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let left = append_child(&pool, &mat, &page, "left").await;
    let right = append_child(&pool, &mat, &page, "right").await;
    let mut before = Vec::new();
    for (parent, names) in [(&left, ["l1", "A"]), (&right, ["B", "r1"])] {
        for name in names {
            before.push(append_child(&pool, &mat, parent, name).await);
        }
    }
    let [l1, a, b, r1] = &before[..] else {
        unreachable!("four children")
    };
    settle(&mat).await;
    // B lands ahead of l1, so A's slot 1 counts B unless it is left out.
    let mut refs = Vec::new();
    for (block, to) in [(a, &right), (b, &left)] {
        dispatch_op_via_engine(
            &pool,
            &mat,
            OpPayload::MoveBlock(MoveBlockPayload {
                block_id: block.clone(),
                new_parent_id: Some(to.clone()),
                new_position: 1,
                new_index: Some(0),
                prior: None,
            }),
        )
        .await;
        refs.push(newest_op_ref(&pool, "move_block", block.as_str()).await);
    }

    undo_ops_inner(&pool, DEV, &mat, refs).await.unwrap();
    settle(&mat).await;

    for (parent, order) in [(&left, [l1, a]), (&right, [b, r1])] {
        let want: Vec<(String, i64)> = order
            .map(|b| b.as_str().to_owned())
            .into_iter()
            .zip(1..)
            .collect();
        assert_eq!(engine_ranks(&mat, parent), want, "the engine's order");
        assert_eq!(sql_ranks(&pool, parent).await, want, "SQL's order");
    }
    mat.shutdown();
}

/// Delete X, restore it, delete it again, then delete its parent. Undoing the
/// first delete finds X in the trash by another delete, so it brings nothing
/// back: not X, and not the parent above it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_delete_already_restored_leaves_a_later_delete_alone() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let parent = append_child(&pool, &mat, &page, "parent").await;
    let block = append_child(&pool, &mat, &parent, "block").await;
    let first = delete_block_inner(&pool, DEV, &mat, block.clone())
        .await
        .unwrap();
    let first_ref = newest_op_ref(&pool, "delete_block", block.as_str()).await;
    restore_block_inner(&pool, DEV, &mat, block.clone(), first.deleted_at)
        .await
        .unwrap();
    for id in [&block, &parent] {
        delete_block_inner(&pool, DEV, &mat, id.clone())
            .await
            .unwrap();
    }
    settle(&mat).await;

    revert_ops_inner(&pool, DEV, &mat, vec![first_ref])
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        (
            deleted_and_content_6051(&pool, &block).await.0,
            deleted_and_content_6051(&pool, &parent).await.0,
        ),
        (true, true),
        "both stay in the trash in SQL"
    );
    let space = SpaceId::from_trusted(TEST_SPACE_ID);
    let live = {
        let mut guard = mat
            .loro_state()
            .registry
            .for_doc(&doc_of(&space), DEV)
            .unwrap();
        guard.engine_mut().live_block_ids().unwrap()
    };
    assert_eq!(live, vec![page.into_string()], "and in the engine");
    mat.shutdown();
}

/// A point-in-time restore over an op whose reverse today's data cannot take
/// skips and counts it, and reverts the rest.
async fn assert_restore_skips_one(
    pool: &SqlitePool,
    mat: &Materializer,
    page: &BlockId,
    target: OpRef,
    reverted: u64,
    what: &str,
) {
    settle(mat).await;
    let result = restore_page_to_op_inner(
        pool,
        DEV,
        mat,
        page.as_str().to_owned(),
        target.device_id,
        target.seq,
    )
    .await
    .unwrap_or_else(|e| panic!("{what}: the restore must not fail whole: {e:?}"));
    settle(mat).await;
    assert_eq!(
        (result.ops_reverted, result.non_reversible_skipped),
        (reverted, 1),
        "{what}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_skips_a_reference_to_a_block_purged_since() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let block = append_child(&pool, &mat, &page, "before").await;
    let tag = named_block_6051(&pool, &mat, "tag", "gone").await;
    let linked = named_block_6051(&pool, &mat, "page", "Linked").await;
    // Under a key with no definition the id would be text, which needs no block.
    create_test_property_def(&pool, "link".into(), "ref".into(), None)
        .await
        .unwrap();
    add_tag_inner(&pool, DEV, &mat, block.clone(), tag.clone())
        .await
        .unwrap();
    let set_link = |to: Option<BlockId>| {
        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.as_str().into(),
            "link".into(),
            None,
            None,
            None,
            to.map(|id| id.as_str().to_owned()),
            None,
            None,
        )
    };
    for (purged, what) in [(tag, "the tag"), (linked, "the page a property names")] {
        if what != "the tag" {
            set_link(Some(purged.clone())).await.unwrap();
        }
        settle(&mat).await;
        let target = OpRef {
            device_id: DEV.into(),
            seq: op_count_6051(&pool).await,
        };
        if what == "the tag" {
            remove_tag_inner(&pool, DEV, &mat, block.clone(), purged.clone())
                .await
                .unwrap();
        } else {
            delete_property_inner(&pool, DEV, &mat, block.as_str().into(), "link".into())
                .await
                .unwrap();
        }
        edit_block_inner(&pool, DEV, &mat, block.clone(), "after".into())
            .await
            .unwrap();
        delete_block_inner(&pool, DEV, &mat, purged.clone())
            .await
            .unwrap();
        purge_block_inner(&pool, DEV, &mat, purged).await.unwrap();

        assert_restore_skips_one(&pool, &mat, &page, target, 1, what).await;
        assert_eq!(
            text_of(&pool, &block).await.as_deref(),
            Some("before"),
            "{what}: the edit is reverted"
        );
    }
    mat.shutdown();
}

/// A peer's delete is no local op, so a restore cannot take it back: the edits
/// and moves of the block it trashed are skipped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_skips_an_edit_and_a_move_of_a_block_a_peer_deleted() {
    for what in ["an edit", "a move"] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        let gone = append_child(&pool, &mat, &page, "gone").await;
        let kept = append_child(&pool, &mat, &page, "before").await;
        let target = newest_op_ref(&pool, "create_block", kept.as_str()).await;
        if what == "an edit" {
            edit_block_inner(&pool, DEV, &mat, gone.clone(), "edited".into())
                .await
                .unwrap();
        } else {
            move_block_inner(&pool, DEV, &mat, gone.clone(), Some(kept.clone()), 0)
                .await
                .unwrap();
        }
        edit_block_inner(&pool, DEV, &mat, kept.clone(), "after".into())
            .await
            .unwrap();
        // The peer's delete, as an import projects it: rows, no local op.
        sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
            .bind(gone.as_str())
            .execute(&pool)
            .await
            .unwrap();

        assert_restore_skips_one(&pool, &mat, &page, target, 1, what).await;
        assert_eq!(
            text_of(&pool, &kept).await.as_deref(),
            Some("before"),
            "{what}: the other block's edit is reverted"
        );
        mat.shutdown();
    }
}

/// A block that was in the Trash at the target goes back there, also when the
/// clock was set back between its delete and the target.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_puts_a_block_back_in_the_trash_after_the_clock_was_set_back() {
    for scope in ["page", "all"] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        let block = append_child(&pool, &mat, &page, "in the Trash").await;
        let deleted_at = delete_block_inner(&pool, DEV, &mat, block.clone())
            .await
            .unwrap()
            .deleted_at;
        let other = append_child(&pool, &mat, &page, "other").await;
        let target = newest_op_ref(&pool, "create_block", other.as_str()).await;
        restore_block_inner(&pool, DEV, &mat, block.clone(), deleted_at)
            .await
            .unwrap();
        settle(&mat).await;
        let mut tx = pool.begin().await.unwrap();
        op_log::enable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        sqlx::query("UPDATE op_log SET created_at = created_at - 259200000 WHERE seq >= ?")
            .bind(target.seq)
            .execute(&mut *tx)
            .await
            .unwrap();
        op_log::disable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            if scope == "all" {
                "__all__".into()
            } else {
                page.to_string()
            },
            target.device_id,
            target.seq,
        )
        .await
        .unwrap();
        settle(&mat).await;
        assert!(
            get_block_inner(&pool, block)
                .await
                .unwrap()
                .deleted_at
                .is_some(),
            "{scope}"
        );
        mat.shutdown();
    }
}

/// Two blocks deleted in one millisecond, one on each side of the target, each
/// go back to what they were at it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_tells_two_deletes_of_one_millisecond_apart() {
    for scope in ["page", "all"] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        let trashed = append_child(&pool, &mat, &page, "in the Trash").await;
        let live = append_child(&pool, &mat, &page, "live").await;
        let at = delete_block_inner(&pool, DEV, &mat, trashed.clone())
            .await
            .unwrap()
            .deleted_at;
        let other = append_child(&pool, &mat, &page, "other").await;
        let target = newest_op_ref(&pool, "create_block", other.as_str()).await;
        let later = delete_block_inner(&pool, DEV, &mat, live.clone())
            .await
            .unwrap()
            .deleted_at;
        settle(&mat).await;
        let mut tx = pool.begin().await.unwrap();
        op_log::enable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        for sql in [
            "UPDATE op_log SET created_at = ?1 WHERE op_type = 'delete_block' AND block_id = ?2",
            "UPDATE blocks SET deleted_at = ?1 WHERE id = ?2",
        ] {
            sqlx::query(sql)
                .bind(at)
                .bind(live.as_str())
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        op_log::disable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        mat.loro_state()
            .registry
            .with_engine(
                &agaric_engine::loro::doc_key::DocKey::vault(),
                DEV,
                |engine| {
                    engine.apply_restore_from(live.as_str(), later).unwrap();
                    engine
                        .apply_delete_block(live.as_str(), &at.to_string())
                        .unwrap();
                },
            )
            .unwrap();
        agaric_engine::loro::snapshot::save_all_engines(&pool, &mat.loro_state().registry).await;
        for block in [&trashed, &live] {
            restore_block_inner(&pool, DEV, &mat, block.clone(), at)
                .await
                .unwrap();
        }
        settle(&mat).await;

        let result = restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            if scope == "all" {
                "__all__".into()
            } else {
                page.to_string()
            },
            target.device_id,
            target.seq,
        )
        .await
        .unwrap();
        settle(&mat).await;
        let mut in_trash = Vec::new();
        for block in [&trashed, &live] {
            let row = get_block_inner(&pool, block.clone()).await.unwrap();
            in_trash.push(row.deleted_at.is_some());
        }
        assert_eq!(in_trash, [true, false], "{scope}");
        // The restore of the one, and the delete of the other.
        assert_eq!(result.ops_reverted, 2, "{scope}");
        mat.shutdown();
    }
}

/// A block deleted and brought back since the target is live at the end of a
/// restore, as it was at the target, with its children and its old text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_keeps_a_block_that_was_deleted_and_brought_back() {
    // The peer's delete has to be later than the target, not in its millisecond.
    agaric_store::db::distinct_now_ms();
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;

    for (how, edited) in [
        ("undone", true),
        ("restored", true),
        ("restored", false),
        ("a peer's, restored", true),
        ("a peer's, restored", false),
    ] {
        let what = format!("a delete {how}, edited {edited}");
        let by_peer = how.starts_with("a peer's");
        let block = append_child(&pool, &mat, &page, "before").await;
        let child = append_child(&pool, &mat, &block, "child").await;
        let target = newest_op_ref(&pool, "create_block", child.as_str()).await;
        if edited {
            edit_block_inner(&pool, DEV, &mat, block.clone(), "after".into())
                .await
                .unwrap();
            settle(&mat).await;
        }
        let deleted_at = if by_peer {
            // As an import projects it: rows, no local op.
            let stamp = agaric_store::db::now_ms();
            sqlx::query("UPDATE blocks SET deleted_at = ?1 WHERE id = ?2 OR parent_id = ?2")
                .bind(stamp)
                .bind(block.as_str())
                .execute(&pool)
                .await
                .unwrap();
            stamp
        } else {
            delete_block_inner(&pool, DEV, &mat, block.clone())
                .await
                .unwrap()
                .deleted_at
        };
        settle(&mat).await;
        if how == "undone" {
            let delete = newest_op_ref(&pool, "delete_block", block.as_str()).await;
            undo_op_inner(&pool, DEV, &mat, delete).await.unwrap();
        } else {
            restore_block_inner(&pool, DEV, &mat, block.clone(), deleted_at)
                .await
                .unwrap();
        }
        settle(&mat).await;

        let result = restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            if edited { page.as_str() } else { "__all__" }.to_owned(),
            target.device_id,
            target.seq,
        )
        .await
        .unwrap();
        settle(&mat).await;

        assert_eq!(
            deleted_and_content_6051(&pool, &block).await,
            (false, Some("before".into())),
            "{what}"
        );
        assert_eq!(
            deleted_and_content_6051(&pool, &child).await,
            (false, Some("child".into())),
            "{what}"
        );
        assert_eq!(
            (result.ops_reverted, result.non_reversible_skipped),
            (u64::from(edited) + u64::from(!by_peer), 0),
            "{what}"
        );
        assert_eq!(
            sql_ranks(&pool, &page).await,
            engine_ranks(&mat, &page),
            "{what}"
        );
    }
    mat.shutdown();
}

/// A block that was in the trash at the target goes back there, and one revert
/// of a delete and the restore after it leaves the block live, as before both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reversing_a_restore_trashes_the_block_unless_its_delete_goes_too() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let block = append_child(&pool, &mat, &page, "text").await;
    let deleted = delete_block_inner(&pool, DEV, &mat, block.clone())
        .await
        .unwrap();
    settle(&mat).await;
    restore_block_inner(&pool, DEV, &mat, block.clone(), deleted.deleted_at)
        .await
        .unwrap();
    settle(&mat).await;
    let delete = newest_op_ref(&pool, "delete_block", block.as_str()).await;
    let restore = newest_op_ref(&pool, "restore_block", block.as_str()).await;

    revert_ops_inner(&pool, DEV, &mat, vec![restore, delete.clone()])
        .await
        .unwrap();
    settle(&mat).await;
    assert!(!deleted_and_content_6051(&pool, &block).await.0);

    let page_ids = [page.as_str(), "__all__"];
    for page_id in page_ids {
        restore_page_to_op_inner(
            &pool,
            DEV,
            &mat,
            page_id.into(),
            delete.device_id.clone(),
            delete.seq,
        )
        .await
        .unwrap();
        settle(&mat).await;
        assert!(
            deleted_and_content_6051(&pool, &block).await.0,
            "{page_id}: in the trash at the target"
        );
    }
    mat.shutdown();
}

/// An undo taken back from the History view puts its op in effect again, so the
/// page undo takes that op next, not the one before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_takes_an_op_whose_undo_was_reverted() {
    // Two ops of one millisecond would fall in one zero-width window.
    agaric_store::db::distinct_now_ms();
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let block = append_child(&pool, &mat, &page, "v0").await;
    for text in ["v1", "v2"] {
        edit_block_inner(&pool, DEV, &mat, block.clone(), text.into())
            .await
            .unwrap();
        settle(&mat).await;
    }
    let undo = async || {
        let undone = undo_page_group_inner(&pool, DEV, &mat, page.as_str().into(), 0, 0)
            .await
            .unwrap();
        settle(&mat).await;
        undone[0].new_op_ref.clone()
    };

    let undone = undo().await;
    revert_ops_inner(&pool, DEV, &mat, vec![undone])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(text_of(&pool, &block).await.as_deref(), Some("v2"));

    // The create and both edits, then one fewer per undo.
    for (standing, text) in [(3, "v1"), (2, "v0")] {
        assert_eq!(
            find_undo_group_inner(&pool, page.as_str(), 0, 60_000)
                .await
                .unwrap(),
            standing
        );
        undo().await;
        assert_eq!(text_of(&pool, &block).await.as_deref(), Some(text));
    }
    mat.shutdown();
}

/// The undo of an edit, taken back from the History view again and again: each
/// time the edit is in effect or not, and the page undo goes by that.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_passes_over_an_op_whose_undo_was_put_back() {
    // Two ops of one millisecond would fall in one zero-width window.
    agaric_store::db::distinct_now_ms();
    // Which of the undo and the reverts after it each revert takes back.
    for (reverts, shown, after_undo) in [
        (&[0][..], "v2", "v1"),
        (&[0, 1], "v1", "v0"),
        (&[0, 1, 2], "v2", "v1"),
        (&[0, 1, 0], "v2", "v1"),
    ] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        let block = append_child(&pool, &mat, &page, "v0").await;
        for text in ["v1", "v2"] {
            edit_block_inner(&pool, DEV, &mat, block.clone(), text.into())
                .await
                .unwrap();
            settle(&mat).await;
        }
        let undo = async || {
            let undone = undo_page_group_inner(&pool, DEV, &mat, page.as_str().into(), 0, 0)
                .await
                .unwrap();
            settle(&mat).await;
            undone[0].new_op_ref.clone()
        };

        let mut made = vec![undo().await];
        for &taken_back in reverts {
            let reverted = revert_ops_inner(&pool, DEV, &mat, vec![made[taken_back].clone()])
                .await
                .unwrap();
            made.push(reverted[0].new_op_ref.clone());
            settle(&mat).await;
        }
        assert_eq!(text_of(&pool, &block).await.as_deref(), Some(shown));

        undo().await;
        assert_eq!(
            text_of(&pool, &block).await.as_deref(),
            Some(after_undo),
            "reverts {reverts:?}"
        );
        mat.shutdown();
    }
}

/// A redo stands in for the edit it brought back, so a group that reaches both
/// takes the edit back once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_takes_a_redone_edit_once() {
    // Two ops of one millisecond would fall in one zero-width window.
    agaric_store::db::distinct_now_ms();
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let block = append_child(&pool, &mat, &page, "v0").await;
    edit_block_inner(&pool, DEV, &mat, block, "v1".into())
        .await
        .unwrap();
    settle(&mat).await;
    let undo = async |window_ms: i64| {
        let undone =
            undo_page_group_inner(&pool, DEV, &mat, page.as_str().into(), 0, window_ms).await;
        settle(&mat).await;
        undone.unwrap()
    };

    let edit_undone = undo(0).await[0].new_op_ref.clone();
    redo_page_op_inner(&pool, DEV, &mat, edit_undone.device_id, edit_undone.seq)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        undo(60_000)
            .await
            .iter()
            .map(|r| r.reversed_op_type.as_str())
            .collect::<Vec<_>>(),
        ["edit_block", "create_block"]
    );
    mat.shutdown();
}

/// The positional undo takes the newest op that is still in effect: past one
/// already undone, over one a redo brought back only once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_passes_over_ops_already_undone() {
    // Two ops of one millisecond would fall in one zero-width window.
    agaric_store::db::distinct_now_ms();
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let block = append_child(&pool, &mat, &page, "v0").await;
    let edit = async |text: &str| {
        edit_block_inner(&pool, DEV, &mat, block.clone(), text.into())
            .await
            .unwrap();
        settle(&mat).await;
    };
    let undo = async || {
        let undone = undo_page_group_inner(&pool, DEV, &mat, page.as_str().into(), 0, 0)
            .await
            .unwrap();
        settle(&mat).await;
        assert_eq!(undone.len(), 1, "one op per undo: {undone:?}");
        (
            undone[0].new_op_ref.clone(),
            text_of(&pool, &block).await.unwrap(),
        )
    };
    for text in ["v1", "v2", "v3"] {
        edit(text).await;
    }

    assert_eq!(undo().await.1, "v2");
    assert_eq!(undo().await.1, "v1");
    edit("v4").await;
    assert_eq!(undo().await.1, "v1", "the new edit goes first");
    let (first_edit_undone, text) = undo().await;
    assert_eq!(
        text, "v0",
        "then the oldest edit, the only one still standing"
    );

    redo_page_op_inner(
        &pool,
        DEV,
        &mat,
        first_edit_undone.device_id,
        first_edit_undone.seq,
    )
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(text_of(&pool, &block).await.as_deref(), Some("v1"));
    assert_eq!(
        find_undo_group_inner(&pool, page.as_str(), 0, 60_000)
            .await
            .unwrap(),
        2,
        "the create and the redo stand"
    );
    assert_eq!(undo().await.1, "v0", "a redone edit is undone again");
    let next = undo_page_group_inner(&pool, DEV, &mat, page.as_str().into(), 0, 0)
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        next.iter()
            .map(|r| r.reversed_op_type.as_str())
            .collect::<Vec<_>>(),
        ["create_block"],
        "and the edit it redid is not undone twice"
    );
    mat.shutdown();
}
