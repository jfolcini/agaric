use crate::prelude::*;

// ======================================================================
// get_block_history
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_history_returns_ops_for_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "updated".into())
        .await
        .unwrap();

    let resp = get_block_history_inner(&pool, created.id, None, None, None)
        .await
        .unwrap();

    assert_eq!(resp.items.len(), 2, "create + edit = 2 ops");
    // Newest first (seq DESC)
    assert_eq!(
        resp.items[0].op_type, "edit_block",
        "newest op should be edit_block"
    );
    assert_eq!(
        resp.items[1].op_type, "create_block",
        "oldest op should be create_block"
    );
    // Locally-authored ops are not flagged replicated.
    assert!(
        resp.items.iter().all(|e| !e.is_replicated),
        "local-authored ops must have is_replicated = false"
    );
}

/// Ingest a REPLICATED (audit-only) CreateBlock from a foreign
/// device through the real sync-ingest core, so it lands with `is_replicated = 1`
/// and a populated `block_id`, exactly as a synced audit row would.
async fn append_replicated_create(
    pool: &SqlitePool,
    device_id: &str,
    seq: i64,
    block_id: &agaric_core::ulid::BlockId,
    ts: i64,
) {
    use agaric_store::op::{CreateBlockPayload, OpPayload};
    let mut payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: block_id.clone(),
        block_type: "content".into(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "from a foreign device".into(),
        space_id: None,
    });
    payload.normalize_block_ids();
    let op_type = payload.op_type_str().to_owned();
    let payload_json = agaric_store::op_log::serialize_inner_payload(&payload).unwrap();
    let hash = agaric_core::hash::compute_op_hash(device_id, seq, None, &op_type, &payload_json);
    let transfer = agaric_sync::sync_protocol::types::OpTransfer {
        device_id: device_id.to_owned(),
        seq,
        parent_seqs: None,
        hash,
        op_type,
        payload: payload_json,
        created_at: ts,
        origin: "user".to_owned(),
    };
    agaric_sync::sync_protocol::insert_replicated_op(pool, &transfer)
        .await
        .expect("replicated audit op must ingest");
}

/// A foreign-device op replicated as audit metadata surfaces in
/// the History view flagged `is_replicated = true` (so the UI can attribute it
/// and gate revert), while local-authored ops read `false`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_history_flags_replicated_foreign_ops_2481() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A locally-authored block: its op is not replicated.
    let local = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "local".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let local_hist = get_block_history_inner(&pool, local.id, None, None, None)
        .await
        .unwrap();
    assert!(!local_hist.items.is_empty());
    assert!(
        local_hist.items.iter().all(|e| !e.is_replicated),
        "local-authored ops must read is_replicated = false"
    );

    // A foreign device's replicated CreateBlock: audit-only, flagged replicated.
    let foreign_block = agaric_core::ulid::BlockId::test_id("FGN2481");
    append_replicated_create(&pool, "FOREIGN_DEV", 1, &foreign_block, 2).await;
    let foreign_hist = get_block_history_inner(&pool, foreign_block, None, None, None)
        .await
        .unwrap();
    assert_eq!(
        foreign_hist.items.len(),
        1,
        "the foreign create op appears in that block's history"
    );
    assert!(
        foreign_hist.items[0].is_replicated,
        "a foreign audit op must be flagged is_replicated = true"
    );
    assert_eq!(foreign_hist.items[0].device_id, "FOREIGN_DEV");
}

/// `get_block_history` used to pass the raw, un-normalised id to
/// SQL. `op_log.block_id` is stored canonical (uppercase) ULID, so a
/// lowercase caller id matched zero rows and the history came back EMPTY
/// silently. The fix normalises the id via `BlockId` before it reaches SQL,
/// so a lowercase id must now return the same history as the canonical
/// uppercase id.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_history_normalizes_lowercase_id_663() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "updated".into())
        .await
        .unwrap();

    let canonical = created.id.as_str().to_string();
    // Sanity: a real ULID is uppercase, so the lowercase form differs.
    let lower = canonical.to_ascii_lowercase();
    assert_ne!(
        canonical, lower,
        "canonical ULID should be uppercase (differs from its lowercase form)"
    );

    // Canonical-case query returns the full history (create + edit = 2).
    let resp_canonical =
        get_block_history_inner(&pool, BlockId::from(canonical.clone()), None, None, None)
            .await
            .unwrap();
    assert_eq!(
        resp_canonical.items.len(),
        2,
        "canonical-case id must return create + edit"
    );

    // Lowercase query (the bug case) must now return the SAME history,
    // not an empty page. This mirrors the IPC boundary, where the command
    // receives a `String` and normalises it via `BlockId::from`.
    let resp_lower = get_block_history_inner(&pool, BlockId::from(lower), None, None, None)
        .await
        .unwrap();
    assert_eq!(
        resp_lower.items.len(),
        resp_canonical.items.len(),
        "lowercase id must return the same history as the canonical id (was empty before #663)"
    );
    assert_eq!(
        resp_lower.items[0].seq, resp_canonical.items[0].seq,
        "lowercase and canonical histories must be identical"
    );
}

// ======================================================================
// compute_edit_diff_inner
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_compute_edit_diff_inner_happy_path() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block with initial content
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello world".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // Edit the block to change its content
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone(),
        "hello universe".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find the edit_block op in the op_log
    let op_row = sqlx::query!(
        "SELECT device_id, seq FROM op_log \
         WHERE op_type = 'edit_block' \
         ORDER BY seq DESC LIMIT 1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let diff = compute_edit_diff_inner(&pool, op_row.device_id, op_row.seq)
        .await
        .unwrap();

    let spans = diff.expect("diff should be Some for an edit_block op");
    assert!(!spans.is_empty(), "diff should contain at least one span");

    // The diff should contain a Delete span with "world" and an Insert span with "universe"
    use agaric_core::word_diff::DiffTag;
    let delete_span = spans.iter().find(|s| s.tag == DiffTag::Delete);
    let insert_span = spans.iter().find(|s| s.tag == DiffTag::Insert);
    assert!(
        delete_span.is_some(),
        "diff should have a Delete span for the old word, got: {spans:?}"
    );
    assert!(
        insert_span.is_some(),
        "diff should have an Insert span for the new word, got: {spans:?}"
    );
    assert_eq!(
        delete_span.unwrap().value.trim(),
        "world",
        "Delete span must contain the removed word"
    );
    assert_eq!(
        insert_span.unwrap().value.trim(),
        "universe",
        "Insert span must contain the inserted word"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_compute_edit_diff_inner_same_text_produces_equal_spans() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block — this is the first (and only) op for this block
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "initial text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // Edit the block once — the prior text comes from create_block
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "initial text".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Grab the edit_block op
    let op_row = sqlx::query!(
        "SELECT device_id, seq FROM op_log \
         WHERE op_type = 'edit_block' \
         ORDER BY seq DESC LIMIT 1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let diff = compute_edit_diff_inner(&pool, op_row.device_id, op_row.seq)
        .await
        .unwrap();

    let spans = diff.expect("diff should be Some for an edit_block op");
    // Editing with the same text should yield all-Equal spans (no changes)
    use agaric_core::word_diff::DiffTag;
    assert!(
        spans.iter().all(|s| s.tag == DiffTag::Equal),
        "diff should contain only Equal spans when text is unchanged, got: {spans:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn test_compute_edit_diff_inner_invalid_op_returns_not_found() {
    let (pool, _dir) = test_pool().await;

    // Call with a device_id/seq that doesn't exist in the op_log
    let result = compute_edit_diff_inner(&pool, "nonexistent-device".into(), 999999).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound for a nonexistent op, got: {result:?}"
    );
}

// ======================================================================
// Compute_block_vs_current_diff_inner (Part B)
// ======================================================================
//
// The "block-vs-current" diff feeds the in-panel restore preview: given
// `historical_seq` (the op the user is hovering on) and the live
// `blocks.content`, it returns the word-level changes a restore would
// undo. Direction is `historical → current`, so `Insert` spans = "would
// be removed if you restore" and `Delete` spans = "would be brought back".

/// Modified block: live content differs from the historical version
/// produced by `historical_seq`. We must see at least one Delete + one
/// Insert span (the change between the two snapshots) and the
/// reconstructed live content (Equal + Insert spans) must equal the
/// current `blocks.content`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_returns_spans_for_modified_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // create + edit + edit — three ops, three snapshots.
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello world".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone(),
        "hello universe".into(),
    )
    .await
    .unwrap();
    edit_block_inner(
        &pool,
        DEV,
        &mat,
        created.id.clone(),
        "goodbye universe".into(),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Pick the FIRST edit's seq as `historical_seq` so the diff is
    // "hello universe" → "goodbye universe" (current).
    let first_edit = sqlx::query!(
        "SELECT created_at, seq FROM op_log WHERE op_type = 'edit_block' ORDER BY seq ASC LIMIT 1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let spans = compute_block_vs_current_diff_inner(
        &pool,
        created.id,
        first_edit.created_at,
        first_edit.seq,
    )
    .await
    .unwrap();

    use agaric_core::word_diff::DiffTag;
    assert!(
        spans.iter().any(|s| s.tag == DiffTag::Delete),
        "modified block must have a Delete span (text removed since historical), got: {spans:?}"
    );
    assert!(
        spans.iter().any(|s| s.tag == DiffTag::Insert),
        "modified block must have an Insert span (text added since historical), got: {spans:?}"
    );

    // Reconstruct the `current` side (Equal + Insert spans) and confirm
    // it matches the live `blocks.content` — guards against the diff
    // direction silently flipping.
    let reconstructed: String = spans
        .iter()
        .filter(|s| s.tag != DiffTag::Delete)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(reconstructed, "goodbye universe");
}

/// Unmodified block: the live content is byte-identical to the
/// historical version. The word-diff helper documents that identical
/// inputs collapse to all-Equal spans (or empty when both are ""), so
/// the response must contain zero Insert/Delete spans — what the UI
/// reads as "no changes since this version".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_returns_no_spans_for_unmodified_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "stable text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    // No further edits — current matches the create_block payload.
    mat.flush_background().await.unwrap();

    let create_op = sqlx::query!(
        "SELECT created_at, seq FROM op_log WHERE op_type = 'create_block' ORDER BY seq DESC LIMIT 1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let spans =
        compute_block_vs_current_diff_inner(&pool, created.id, create_op.created_at, create_op.seq)
            .await
            .unwrap();

    use agaric_core::word_diff::DiffTag;
    assert!(
        spans.iter().all(|s| s.tag == DiffTag::Equal),
        "unmodified block must produce only Equal spans, got: {spans:?}"
    );
}

/// Block deleted (soft-deleted) since `historical_seq`: the live row is
/// excluded by the `deleted_at IS NULL` filter. We surface this as a
/// `NotFound` error rather than fabricating an "all-removed" diff —
/// the UI's preview is meaningless for trashed blocks (the restore
/// flow there is "restore from trash", not "restore to historical
/// version") and the existing single-step `compute_edit_diff` remains
/// available as a fallback. This pins that contract.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_returns_not_found_for_soft_deleted_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "to be trashed".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    delete_block_inner(&pool, DEV, &mat, created.id.as_str().into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let create_op = sqlx::query!(
        "SELECT created_at, seq FROM op_log WHERE op_type = 'create_block' ORDER BY seq DESC LIMIT 1"
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let result =
        compute_block_vs_current_diff_inner(&pool, created.id, create_op.created_at, create_op.seq)
            .await;

    assert!(
        matches!(result, Err(AppError::NotFound(ref msg)) if msg.contains("soft-deleted")),
        "soft-deleted block must yield NotFound with a 'soft-deleted' diagnostic, got: {result:?}"
    );
}

/// When two devices have `edit_block` ops at the same `seq`
/// value for the same block, `compute_block_vs_current_diff_inner` must
/// pick the latest-`created_at` op (cross-device tie-break) rather than
/// leaving the `LIMIT 1` winner undefined.
///
/// Without the fix (`ORDER BY seq DESC` alone), SQLite tie-breaks ties
/// by insertion-order / rowid, so the *older* op (dev1, inserted first)
/// wins — which doesn't match the user's mental model of "most recent
/// change".  With the fix (`ORDER BY created_at DESC, seq DESC`), the
/// newer op (dev2) always wins regardless of insertion order.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_picks_latest_created_at_on_seq_tie() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "current text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Synthetic op_log rows: two `edit_block` ops on the same block, same
    // `seq` value (the op_log PK is `(device_id, seq)`, so duplicates
    // across devices are valid), with deliberately divergent
    // `created_at` to force the tie-break path.
    //
    // dev1 inserted first (smaller rowid, *earlier* wall-clock time);
    // dev2 inserted second (larger rowid, *later* wall-clock time).
    // The query target is `seq <= 5` which matches both.
    let block_id_upper = created.id.as_str().to_string();
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind("dev1")
    .bind(5_i64)
    .bind("hash-dev1")
    .bind("edit_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","to_text":"from dev1 (older)"}}"#
    ))
    .bind(4_102_444_800_100_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind("dev2")
    .bind(5_i64)
    .bind("hash-dev2")
    .bind("edit_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","to_text":"from dev2 (newer)"}}"#
    ))
    .bind(4_102_444_800_500_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();

    // Reconstruct the historical-side text from the diff spans (Delete +
    // Equal). With the fix, this must be dev2's text — proving the
    // ORDER BY `created_at DESC, seq DESC` tie-break picked the newer
    // op even though dev1 was inserted first.
    //
    // The selected point is dev2's `(created_at, seq) =
    // (4_102_444_800_500, 5)`. dev1's op (smaller created_at) clears the
    // `created_at < ?c` arm; dev2's op clears `created_at = ?c AND
    // seq <= ?s`. Both are in range, and the canonical ORDER BY tie-break
    // picks dev2.
    let spans =
        compute_block_vs_current_diff_inner(&pool, block_id_upper.into(), 4_102_444_800_500, 5)
            .await
            .unwrap();
    use agaric_core::word_diff::DiffTag;
    let historical: String = spans
        .iter()
        .filter(|s| s.tag != DiffTag::Insert)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(
        historical, "from dev2 (newer)",
        "tie-break on seq must pick the later-created_at op (dev2's text), \
         not the earlier-inserted op (dev1's text). spans: {spans:?}"
    );
}

/// #382 (sub-fix A): the historical lookup must bound on the canonical
/// `(created_at, seq)` keyset, not bare per-device `seq`. `seq` is a
/// PER-DEVICE counter, so a cross-device op with a numerically SMALLER
/// seq but a LATER `created_at` must NOT leak past the selected point.
///
/// Seed: the SELECTED point is dev1's op `(created_at=1000, seq=10)`.
/// dev2 has an op `(created_at=2000, seq=3)` — smaller seq, later
/// wall-clock. Under the OLD `seq <= ?` bound, dev2's seq=3 passed the
/// filter and, sorted by `created_at DESC`, won the LIMIT 1 — returning
/// content NEWER than the point the user selected. Under the canonical
/// `(created_at < ?c OR (created_at = ?c AND seq <= ?s))` bound, dev2's
/// later `created_at` is excluded, so dev1's selected text wins.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_bounds_by_created_at_not_bare_seq() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "current text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let block_id_upper = created.id.as_str().to_string();

    // dev1: the SELECTED historical point — seq=10, created_at=1000.
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind("dev1")
    .bind(10_i64)
    .bind("hash-dev1-sel")
    .bind("edit_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","to_text":"SELECTED dev1"}}"#
    ))
    .bind(4_102_444_800_000_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();

    // dev2: smaller seq=3 but LATER created_at=2000. A bare-`seq <= 10`
    // bound would wrongly include this and, under `created_at DESC`,
    // surface it as the winner.
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind("dev2")
    .bind(3_i64)
    .bind("hash-dev2-future")
    .bind("edit_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","to_text":"FUTURE dev2 (must not win)"}}"#
    ))
    .bind(4_102_444_800_900_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();

    // Selected point = dev1's (created_at=…000, seq=10).
    let spans =
        compute_block_vs_current_diff_inner(&pool, block_id_upper.into(), 4_102_444_800_000, 10)
            .await
            .unwrap();

    use agaric_core::word_diff::DiffTag;
    let historical: String = spans
        .iter()
        .filter(|s| s.tag != DiffTag::Insert)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(
        historical, "SELECTED dev1",
        "bound must be the canonical (created_at, seq) keyset: dev2's smaller-seq \
         but later-created_at op must NOT leak past the selected point. spans: {spans:?}"
    );
}

// ======================================================================
// Find_undo_group_inner
// ======================================================================
//
// `find_undo_group_inner` collapses the FE's growing-window
// `list_page_history` re-fetch (executed after every Ctrl+Z) into a
// single recursive-CTE query that returns the count of consecutive
// same-device, within-window ops starting at the newest undoable op for a
// page since a bound. The tests below cover the four boundary
// conditions the FE previously implemented in JS:
//   1. isolated op (no neighbors within window) → 1
//   2. consecutive same-device ops within window → N
//   3. device-id boundary stops the group at the head segment
//   4. window-gap stops the group before the over-window op
//   5. an op older than the bound is not in the group

/// Helper: seed a page block plus a child block, then append `n`
/// `EditBlock` ops on the child with the supplied `(device_id,
/// timestamp_ms)` pairs (relative to a fixed base). Returns the page id
/// so the caller can pass it to `find_undo_group_inner`. Each op is
/// appended via `op_log::append_local_op_at` so the indexed
/// `op_log.block_id` column is populated automatically (matching the
/// real ingestion path).
async fn seed_page_with_ops(
    pool: &SqlitePool,
    mat: &Materializer,
    ops: &[(&str, i64)], // (device_id, offset_ms_from_base)
) -> (String, String) {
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

    let child = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "child".into(),
        Some(page.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Base timestamp far in the future so the test ops sort after the
    // synthetic create_block ops above (whose `created_at = now_rfc3339`).
    let base_secs: i64 = 4_102_444_800; // 2100-01-01T00:00:00Z

    for (i, (device_id, offset_ms)) in ops.iter().enumerate() {
        // Build a unique "edited" content per op so each op is a
        // distinct row (op_log PK is `(device_id, seq)` so duplicates
        // on the same device would collide anyway, but this also keeps
        // the test readable).
        let payload = OpPayload::EditBlock(agaric_store::op::EditBlockPayload {
            block_id: child.id.clone(),
            to_text: format!("edit-{i}"),
            prev_edit: None,
            prior_text: None,
        });
        // Op_log.created_at is INTEGER epoch-ms; pass the
        // millisecond value directly (numeric ordering replaces the old
        // Lex-monotonic RFC3339 invariant).
        let total_ms = base_secs * 1000 + offset_ms;
        op_log::append_local_op_at(pool, device_id, payload, total_ms)
            .await
            .unwrap();
    }

    (page.id.into_string(), child.id.into_string())
}

/// Single op, no neighbors → group of 1.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_returns_one_for_isolated_op() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _child_id) = seed_page_with_ops(&pool, &mat, &[("dev1", 0)]).await;

    let group = find_undo_group_inner(&pool, &page_id, 0, 500)
        .await
        .unwrap();
    // Note: the create_block ops for page+child also count toward the
    // page's undoable history (and they're authored by DEV, not dev1).
    // The most-recent op is dev1's edit, so the seed is dev1; the next
    // older op is DEV's create_child, which breaks the device match.
    assert_eq!(group, 1, "isolated op should yield a group of 1");
}

/// Five consecutive same-device ops within window → group of 5.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_groups_consecutive_same_device() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // 5 ops at 0, 100, 200, 300, 400 ms — all by dev1, all within 500 ms.
    let (page_id, _child_id) = seed_page_with_ops(
        &pool,
        &mat,
        &[
            ("dev1", 0),
            ("dev1", 100),
            ("dev1", 200),
            ("dev1", 300),
            ("dev1", 400),
        ],
    )
    .await;

    let group = find_undo_group_inner(&pool, &page_id, 0, 500)
        .await
        .unwrap();
    assert_eq!(group, 5, "5 consecutive same-device ops → group of 5");
}

/// Same-device ops separated by a foreign-device op → only the head
/// segment counts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_stops_at_device_boundary() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Newest first: dev1@400, dev1@300, dev2@200, dev1@100, dev1@0.
    // Group = dev1@400, dev1@300 (then dev2 breaks).
    let (page_id, _child_id) = seed_page_with_ops(
        &pool,
        &mat,
        &[
            ("dev1", 0),
            ("dev1", 100),
            ("dev2", 200),
            ("dev1", 300),
            ("dev1", 400),
        ],
    )
    .await;

    let group = find_undo_group_inner(&pool, &page_id, 0, 500)
        .await
        .unwrap();
    assert_eq!(
        group, 2,
        "device boundary should end the group at the head segment"
    );
}

/// One op falls outside the window → group ends before that op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_stops_at_window_gap() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Newest first: dev1@1000, dev1@900, dev1@100, dev1@0.
    // Walk: 1000 → 900 (Δ=100, in-window) → 100 (Δ=800, OUT of 500ms
    // window) → STOP. Group = 2.
    let (page_id, _child_id) = seed_page_with_ops(
        &pool,
        &mat,
        &[("dev1", 0), ("dev1", 100), ("dev1", 900), ("dev1", 1000)],
    )
    .await;

    let group = find_undo_group_inner(&pool, &page_id, 0, 500)
        .await
        .unwrap();
    assert_eq!(
        group, 2,
        "window gap should stop the group before the over-window op"
    );
}

/// The start of the visit cuts the group: an op stamped exactly then is taken,
/// an older one stays although it is inside the window, and what is left after
/// that is nothing. The batch reverts what `find_undo_group` sizes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_takes_nothing_older_than_since() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page_id, child_id) = seed_page_with_ops(
        &pool,
        &mat,
        &[("dev1", 0), ("dev1", 100), ("dev1", 200), ("dev1", 300)],
    )
    .await;
    let edits: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT seq, created_at FROM op_log WHERE op_type = 'edit_block' ORDER BY seq DESC",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let since = edits[2].1;

    let size = find_undo_group_inner(&pool, &page_id, since, 500)
        .await
        .unwrap();
    let undone = undo_page_group_inner(&pool, DEV, &mat, page_id.clone(), since, 500)
        .await
        .unwrap();
    assert_eq!(size, 3);
    assert_eq!(
        undone.iter().map(|r| r.reversed_op.seq).collect::<Vec<_>>(),
        edits[..3].iter().map(|(seq, _)| *seq).collect::<Vec<_>>()
    );
    mat.flush_background().await.unwrap();
    let text = async || -> Option<String> {
        sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(&child_id)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    assert_eq!(text().await.as_deref(), Some("edit-0"));

    let size = find_undo_group_inner(&pool, &page_id, since, 500)
        .await
        .unwrap();
    let undone = undo_page_group_inner(&pool, DEV, &mat, page_id, since, 500)
        .await
        .unwrap();
    assert_eq!((size, undone.len()), (0, 0));
    assert_eq!(text().await.as_deref(), Some("edit-0"));
}

/// Negative `window_ms` is rejected with a `Validation` error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_page_group_rejects_negative_window_ms() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let result = undo_page_group_inner(&pool, DEV, &mat, "any-page".into(), 0, -1).await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref m, .. }) if m.contains("window_ms")),
        "expected Validation error for negative window_ms, got: {result:?}"
    );
}

/// Returns 0 when the page has no undoable op since the bound.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_returns_zero_when_seed_missing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let (page_id, _child_id) = seed_page_with_ops(&pool, &mat, &[("dev1", 0)]).await;

    let group = find_undo_group_inner(&pool, &page_id, i64::MAX, 500)
        .await
        .unwrap();
    assert_eq!(group, 0, "no op since the bound should return 0");
}

/// Reverse ops (undo/redo output) are NOT counted as undoable. Production
/// stores a reverse op with a PLAIN `op_type` (e.g. `edit_block`) plus
/// `op_log.is_undo = 1` — it does NOT write an `undo_*`/`redo_*` op_type
/// prefix (migration 0090; see `op_log::append_local_undo_op_in_tx`).
/// This test inserts that production-realistic shape (plain `edit_block`
/// op_type + `is_undo = 1`) so the SQL filter is exercised against the
/// value production actually emits, not a synthetic prefix production
/// never writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_undo_group_skips_reverse_ops() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Two consecutive same-device user edits forming a group of 2.
    let (page_id, child_id) = seed_page_with_ops(&pool, &mat, &[("dev1", 0), ("dev1", 100)]).await;

    // Insert a reverse op in the REAL production shape: a plain
    // `edit_block` op_type with `is_undo = 1`, authored by `dev2`, newer
    // than both user edits. Without the `is_undo = 0` filter, the group
    // would seed at THIS row (device=dev2) and the group would collapse
    // to 1 (the next op is dev1 → device break). With the filter, the
    // reverse op is excluded; the group seeds at the dev1@100 user edit and
    // is 2.
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, is_undo) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 1)",
    )
    .bind("dev2")
    .bind(1_i64)
    .bind("synthetic-hash")
    .bind("edit_block") // plain op_type, as production writes for reverse ops
    .bind(format!(r#"{{"block_id":"{child_id}","to_text":"x"}}"#))
    .bind(4_102_444_800_500_i64) // newer than both user edits
    .bind(&child_id)
    .execute(&pool)
    .await
    .unwrap();

    let group = find_undo_group_inner(&pool, &page_id, 0, 500)
        .await
        .unwrap();
    assert_eq!(
        group, 2,
        "reverse ops (is_undo = 1) must be filtered out — group should \
         be the 2 user edits, not collapsed by the reverse op"
    );
}

/// The restore PREVIEW must not hide replicated rows.
///
/// `get_block_history` deliberately LISTS replicated foreign ops, so
/// the panel offers them as history points. Selecting one — or any point at
/// or before the first local edit of a synced block — must render that row's
/// content, not `NotFound`. The preview's contract is to state what a
/// restore to this point would do, and the restore kernels follow the causal
/// pointer into replicated rows, so a provenance filter here would
/// both break the panel and make the preview lie about the restore.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_previews_replicated_rows_3644() {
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
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v1 local".into())
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Peer audit row, later than every local op — the shape `get_block_history`
    // surfaces to the panel as a selectable history point.
    let block_id_upper = created.id.as_str().to_string();
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, is_replicated) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 1)",
    )
    .bind("remote-dev")
    .bind(77_i64)
    .bind("hash-remote")
    .bind("edit_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","to_text":"foreign never applied","prev_edit":null}}"#
    ))
    .bind(4_102_444_800_900_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();

    let spans = compute_block_vs_current_diff_inner(
        &pool,
        block_id_upper.clone().into(),
        4_102_444_800_900,
        77,
    )
    .await
    .unwrap();

    use agaric_core::word_diff::DiffTag;
    let historical: String = spans
        .iter()
        .filter(|s| s.tag != DiffTag::Insert)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(
        historical, "foreign never applied",
        "#3644: selecting a replicated row in the history panel must preview \
         THAT row's content. spans: {spans:?}"
    );
}

/// The preview must not ERROR for a block that arrived via sync.
///
/// A peer-originated block's only `op_log` rows are replicated audit rows.
/// With a `is_replicated = 0` filter on the at-or-before scan, every history
/// point at or before the user's first local edit answered
/// `AppError::NotFound` — a visible failure in the History panel for every
/// synced block, on a read-only path that has no business failing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_does_not_error_for_synced_block_3644() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "peer text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    let block_id_upper = created.id.as_str().to_string();

    // Strip the local create op so the only row naming this block is the
    // peer's audit row — the state a peer-originated block has on a fresh
    // install. (Same compaction bypass `snapshot::compact_op_log` uses.)
    sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log WHERE block_id = ?1")
        .bind(&block_id_upper)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM _op_log_mutation_allowed")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id, is_replicated) \
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 1)",
    )
    .bind("remote-dev")
    .bind(1_i64)
    .bind("hash-peer-create")
    .bind("create_block")
    .bind(format!(
        r#"{{"block_id":"{block_id_upper}","block_type":"content","parent_id":null,"position":1,"content":"peer text"}}"#
    ))
    .bind(1_000_i64)
    .bind(&block_id_upper)
    .execute(&pool)
    .await
    .unwrap();

    let spans =
        compute_block_vs_current_diff_inner(&pool, block_id_upper.clone().into(), 1_000, 1).await;
    assert!(
        spans.is_ok(),
        "#3644: previewing a synced block's history point must not fail — got {spans:?}"
    );

    use agaric_core::word_diff::DiffTag;
    let historical: String = spans
        .unwrap()
        .iter()
        .filter(|s| s.tag != DiffTag::Insert)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(
        historical, "peer text",
        "#3644: the preview must render the peer's content"
    );
}

/// With two rows colliding on an identical `(created_at, seq)` across
/// devices, `ORDER BY created_at DESC, seq DESC` alone leaves the `LIMIT 1`
/// winner up to SQLite's row order. The canonical total order breaks the tie
/// on `device_id DESC`, exactly like `find_prior_text`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compute_block_vs_current_diff_tie_breaks_on_device_id_3281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "current text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    let block_id_upper = created.id.as_str().to_string();

    // Identical (created_at, seq); `dev_b` must win on `device_id DESC`.
    // `dev_b` is inserted FIRST so a rowid-order tie-break would pick `dev_a`.
    for (dev, text) in [("dev_b", "from dev_b"), ("dev_a", "from dev_a")] {
        sqlx::query(
            "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
        )
        .bind(dev)
        .bind(5_i64)
        .bind(format!("hash-{dev}"))
        .bind("edit_block")
        .bind(format!(
            r#"{{"block_id":"{block_id_upper}","to_text":"{text}","prev_edit":null}}"#
        ))
        .bind(4_102_444_800_500_i64)
        .bind(&block_id_upper)
        .execute(&pool)
        .await
        .unwrap();
    }

    let spans =
        compute_block_vs_current_diff_inner(&pool, block_id_upper.into(), 4_102_444_800_500, 5)
            .await
            .unwrap();

    use agaric_core::word_diff::DiffTag;
    let historical: String = spans
        .iter()
        .filter(|s| s.tag != DiffTag::Insert)
        .map(|s| s.value.as_str())
        .collect();
    assert_eq!(
        historical, "from dev_b",
        "#3281: an equal-(created_at, seq) collision must resolve \
         deterministically on device_id DESC. spans: {spans:?}"
    );
}

// ======================================================================
// Positional undo's group enumeration seeks both arms of its OR
// ======================================================================

/// `enumerate_undo_group_in_tx`'s production SQL, pinned to `history.rs`
/// below. Whole, because the window's `ORDER BY` decides how `ordered_ops`
/// reads `op_log`: without an index on the attachment arm it walked
/// `idx_op_log_created` over every row.
const UNDO_GROUP_SQL: &str = r#"WITH RECURSIVE page_blocks(id, depth) AS (
             SELECT id, 0 FROM blocks WHERE id = ?1
             UNION ALL
             SELECT b.id, pb.depth + 1 FROM blocks b JOIN page_blocks pb ON b.parent_id = pb.id
             WHERE pb.depth < 100
         ),
         ordered_ops AS (
             SELECT
                 ROW_NUMBER() OVER (ORDER BY ol.created_at DESC, ol.seq DESC, ol.device_id DESC) AS rn,
                 ol.device_id, ol.seq, ol.created_at
             FROM op_log ol
             WHERE (ol.block_id IN (SELECT id FROM page_blocks)
                 OR (ol.op_type IN ('delete_attachment', 'rename_attachment') AND (
                     EXISTS (SELECT 1 FROM attachments a
                         WHERE a.id = json_extract(ol.payload, '$.attachment_id')
                         AND a.block_id IN (SELECT id FROM page_blocks))
                     OR (ol.op_type = 'delete_attachment'
                         AND EXISTS (SELECT 1 FROM op_log src_add
                             WHERE src_add.op_type = 'add_attachment'
                             AND src_add.attachment_id = json_extract(ol.payload, '$.attachment_id')
                             AND src_add.block_id IN (SELECT id FROM page_blocks))))))
               AND ol.created_at >= ?2 AND ol.is_undo = 0 AND ol.is_replicated = 0
               AND (ol.origin = 'user' OR ol.origin LIKE 'agent:%')
               AND NOT (ol.block_id = ?1 AND (ol.op_type = 'create_block' OR (
                   ol.op_type = 'set_property' AND json_extract(ol.payload, '$.key') = 'space'
                   AND NOT EXISTS (SELECT 1 FROM op_log prior WHERE prior.block_id = ?1
                       AND (json_extract(prior.payload, '$.space_id') IS NOT NULL
                           OR json_extract(prior.payload, '$.key') = 'space')
                       AND (prior.created_at, prior.seq, prior.device_id)
                           < (ol.created_at, ol.seq, ol.device_id)))))
               AND NOT (ol.op_type IN ('create_block', 'delete_block') AND EXISTS (SELECT 1 FROM blocks b
                   WHERE b.id = ol.block_id AND b.deleted_at IS NOT NULL
                       AND b.block_type = 'content' AND TRIM(COALESCE(b.content, '')) = ''
                       AND NOT EXISTS (SELECT 1 FROM blocks c WHERE c.parent_id = b.id)
                       AND NOT EXISTS (SELECT 1 FROM op_log e WHERE e.block_id = b.id
                           AND (e.created_at < ?2 OR e.op_type NOT IN ('create_block', 'delete_block')))
                       AND b.id NOT IN (SELECT COALESCE(json_extract(m.payload, '$.new_parent_id'),
                           json_extract(m.payload, '$.parent_id'), '') FROM op_log m WHERE m.created_at >= ?2)))
               AND NOT EXISTS (SELECT 1 FROM op_log r
                   WHERE r.reverses_device_id = ol.device_id AND r.reverses_seq = ol.seq AND (
                   WITH RECURSIVE taken_back(device_id, seq, times) AS (SELECT r.device_id, r.seq, 0
                       UNION ALL SELECT u.device_id, u.seq, t.times + 1 FROM taken_back t
                       JOIN op_log u ON u.rowid = (SELECT n.rowid FROM op_log n WHERE n.is_undo = 1
                           AND n.reverses_device_id = t.device_id AND n.reverses_seq = t.seq
                           ORDER BY n.created_at DESC, n.seq DESC LIMIT 1))
                   SELECT MAX(times) % 2 FROM taken_back) = 0)
         ),
         walk(rn, device_id, seq, created_at, count_so_far) AS (
             SELECT rn, device_id, seq, created_at, 1 FROM ordered_ops WHERE rn = 1
             UNION ALL
             SELECT o.rn, o.device_id, o.seq, o.created_at, w.count_so_far + 1
             FROM walk w
             JOIN ordered_ops o ON o.rn = w.rn + 1
             WHERE o.device_id = w.device_id
               AND (w.created_at - o.created_at) <= ?3
               AND w.count_so_far < ?4
         )
         SELECT device_id AS "device_id!: String", seq AS "seq!: i64"
         FROM walk ORDER BY count_so_far"#;

/// Migration 0135: the block arm seeks `idx_op_log_block_created` and the
/// attachment arm `idx_op_log_attachment_ops`, so the enumeration, which runs
/// under the write lock, no longer reads the whole log.
#[tokio::test]
async fn undo_group_plan_seeks_the_attachment_ops_index_4335() {
    assert!(
        include_str!("../../src/commands/history.rs").contains(UNDO_GROUP_SQL),
        "the SQL pinned here is not enumerate_undo_group_in_tx's; copy it over and \
         re-check the plan assertions"
    );

    let (pool, _dir) = test_pool().await;
    // One connection: SQLite reloads `sqlite_stat1` only on the connection
    // that ran ANALYZE, which `PRAGMA optimize` does on a live vault.
    let mut conn = pool.acquire().await.unwrap();
    for analyzed in [false, true] {
        if analyzed {
            sqlx::query(
                "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999) \
                 INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
                 SELECT 'dev-' || (i % 3), i + 1, 'h', \
                        CASE WHEN i % 200 = 0 THEN 'delete_attachment' ELSE 'edit_block' END, \
                        '{}', 1000 + i / 2, \
                        CASE WHEN i % 200 = 0 THEN NULL ELSE 'B' || (i % 500) END \
                 FROM n",
            )
            .execute(&mut *conn)
            .await
            .unwrap();
            sqlx::query("ANALYZE").execute(&mut *conn).await.unwrap();
        }
        let lines: Vec<String> = sqlx::query_as::<_, (i64, i64, i64, String)>(sqlx::AssertSqlSafe(
            format!("EXPLAIN QUERY PLAN {UNDO_GROUP_SQL}"),
        ))
        .bind("P1")
        .bind(1_i64)
        .bind(0_i64)
        .bind(i64::try_from(history::MAX_REVERT_OPS).unwrap())
        .fetch_all(&mut *conn)
        .await
        .unwrap()
        .into_iter()
        .map(|(_, _, _, detail)| detail)
        .collect();
        for seek in [
            "SEARCH ol USING INDEX idx_op_log_block_created (block_id=? AND created_at>?)",
            "SEARCH ol USING INDEX idx_op_log_attachment_ops (op_type=?)",
            "SEARCH e USING INDEX idx_op_log_block_created (block_id=?)",
            "SEARCH r USING INDEX idx_op_log_reverses \
             (reverses_device_id=? AND reverses_seq=?)",
            "SEARCH n USING INDEX idx_op_log_reverses \
             (reverses_device_id=? AND reverses_seq=?)",
        ] {
            assert!(
                lines.iter().any(|l| l == seek),
                "analyzed={analyzed}: expected `{seek}` in {lines:#?}"
            );
        }
        assert!(
            !lines.iter().any(|l| l.starts_with("SCAN ol")),
            "analyzed={analyzed}: the log is scanned in {lines:#?}"
        );
    }
}

// ======================================================================
// A purge records its block's space, so History can list it
// ======================================================================

/// The `(op_type, payload)` of every row the space's History lists for
/// `block`, newest first.
async fn history_of_block_in_space(
    pool: &SqlitePool,
    space_id: &str,
    op_type: Option<&str>,
    block: &BlockId,
) -> Vec<(String, serde_json::Value)> {
    list_page_history_inner(
        pool,
        "__all__".into(),
        op_type.map(str::to_owned),
        &SpaceScope::Active(SpaceId::from_trusted(space_id)),
        None,
        Some(50),
    )
    .await
    .unwrap()
    .items
    .into_iter()
    .map(|e| {
        let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap();
        (e.op_type, payload)
    })
    .filter(|(_, payload)| payload["block_id"] == block.as_str())
    .collect()
}

/// Each purge command writes the purged block's space on its op, and History
/// lists the purge and the block's earlier ops in that space and no other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn history_lists_a_purge_and_the_purged_blocks_ops_in_its_space_7343() {
    for variant in ["purge_block", "purge_blocks_by_ids", "purge_all_deleted"] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        ensure_test_space_b(&pool).await;
        let doomed = append_child(&pool, &mat, &page, "doomed").await;
        // The walk reaches `a`'s children first, so `under_b`, made before
        // `under_a`, comes back unsorted unless the command sorts.
        let a = append_child(&pool, &mat, &doomed, "a").await;
        let b = append_child(&pool, &mat, &doomed, "b").await;
        let under_b = append_child(&pool, &mat, &b, "under b").await;
        let under_a = append_child(&pool, &mat, &a, "under a").await;
        delete_block_inner(&pool, DEV, &mat, doomed.clone())
            .await
            .unwrap();

        match variant {
            "purge_block" => {
                purge_block_inner(&pool, DEV, &mat, doomed.clone())
                    .await
                    .unwrap();
            }
            "purge_blocks_by_ids" => {
                purge_blocks_by_ids_inner(&pool, DEV, &mat, vec![doomed.clone()])
                    .await
                    .unwrap();
            }
            _ => {
                purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
            }
        }

        let purges =
            history_of_block_in_space(&pool, TEST_SPACE_ID, Some("purge_block"), &doomed).await;
        assert_eq!(
            purges.len(),
            1,
            "{variant}: History › Purge lists the purge"
        );
        assert_eq!(
            purges[0].1["space_id"], TEST_SPACE_ID,
            "{variant}: the op records the block's space"
        );
        // Ids made in the same millisecond order randomly, so the expected
        // order is the sorted ids, not the creation order.
        let mut descendants = [a.as_str(), b.as_str(), under_b.as_str(), under_a.as_str()];
        descendants.sort_unstable();
        assert_eq!(
            purges[0].1["descendants"],
            serde_json::json!(descendants),
            "{variant}: and the blocks purged with it, in id order"
        );
        for descendant in [&a, &under_a] {
            assert_eq!(
                history_of_block_in_space(&pool, TEST_SPACE_ID, None, descendant)
                    .await
                    .len(),
                1,
                "{variant}: a descendant's create stays in its space's History"
            );
            assert_eq!(
                history_of_block_in_space(&pool, TEST_SPACE_B_ID, None, descendant)
                    .await
                    .len(),
                0,
                "{variant}: and out of another space's"
            );
        }
        let op_types: Vec<String> = history_of_block_in_space(&pool, TEST_SPACE_ID, None, &doomed)
            .await
            .into_iter()
            .map(|(op_type, _)| op_type)
            .collect();
        assert_eq!(
            op_types,
            ["purge_block", "delete_block", "create_block"],
            "{variant}: the purged block's earlier ops stay in its space's History"
        );
        assert_eq!(
            history_of_block_in_space(&pool, TEST_SPACE_B_ID, None, &doomed)
                .await
                .len(),
            0,
            "{variant}: another space's History lists none of them"
        );
        mat.shutdown();
    }
}

/// Each purge command records the page its root sat on, and that
/// page's own History then lists the purge and the earlier ops of the root and
/// of the blocks purged with it, and nothing purged off another page. A purged
/// page records none: it sat on itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pages_history_lists_a_block_purged_from_it_7394() {
    for variant in ["purge_block", "purge_blocks_by_ids", "purge_all_deleted"] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = space_page(&pool, &mat).await;
        // A title of its own each: one the space holds answers with that page.
        let mut other_pages = Vec::new();
        for title in ["Purged whole", "Purged from elsewhere"] {
            other_pages.push(
                create_page_in_space_inner(
                    &pool,
                    DEV,
                    &mat,
                    None,
                    title.into(),
                    TEST_SPACE_ID.into(),
                )
                .await
                .unwrap(),
            );
        }
        let [other_page, third_page] = other_pages.try_into().unwrap();
        let doomed = append_child(&pool, &mat, &page, "doomed").await;
        let under = append_child(&pool, &mat, &doomed, "under").await;
        let elsewhere = append_child(&pool, &mat, &third_page, "elsewhere").await;
        for root in [&doomed, &other_page, &elsewhere] {
            delete_block_inner(&pool, DEV, &mat, root.clone())
                .await
                .unwrap();
        }

        match variant {
            "purge_block" => {
                for root in [&doomed, &other_page, &elsewhere] {
                    purge_block_inner(&pool, DEV, &mat, root.clone())
                        .await
                        .unwrap();
                }
            }
            "purge_blocks_by_ids" => {
                purge_blocks_by_ids_inner(
                    &pool,
                    DEV,
                    &mat,
                    vec![doomed.clone(), other_page.clone(), elsewhere.clone()],
                )
                .await
                .unwrap();
            }
            _ => {
                purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
            }
        }

        let history_of = |op_type: Option<&'static str>| {
            let pool = pool.clone();
            let page = page.clone();
            async move {
                list_page_history_inner(
                    &pool,
                    page.as_str().to_owned(),
                    op_type.map(str::to_owned),
                    &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
                    None,
                    Some(50),
                )
                .await
                .unwrap()
                .items
                .into_iter()
                .map(|e| {
                    let payload: serde_json::Value = serde_json::from_str(&e.payload).unwrap();
                    (e.op_type, payload)
                })
                .collect::<Vec<_>>()
            }
        };
        let ops_of = |listed: &[(String, serde_json::Value)], block: &BlockId| -> Vec<String> {
            listed
                .iter()
                .filter(|(_, payload)| payload["block_id"] == block.as_str())
                .map(|(op_type, _)| op_type.clone())
                .collect()
        };

        let listed = history_of(None).await;
        assert_eq!(
            ops_of(&listed, &doomed),
            ["purge_block", "delete_block", "create_block"],
            "{variant}: the page's History lists the purge and the root's earlier ops"
        );
        assert_eq!(
            ops_of(&listed, &under),
            ["create_block"],
            "{variant}: and the ops of a block purged with it"
        );
        for off_page in [&other_page, &elsewhere] {
            assert_eq!(
                ops_of(&listed, off_page),
                Vec::<String>::new(),
                "{variant}: and nothing of a purge off another page"
            );
        }
        let purges = history_of(Some("purge_block")).await;
        assert_eq!(purges.len(), 1, "{variant}: History › Purge lists it");
        assert_eq!(
            purges[0].1["page_id"],
            page.as_str(),
            "{variant}: the op records the root's page"
        );

        let page_purge: String = sqlx::query_scalar(
            "SELECT payload FROM op_log WHERE op_type = 'purge_block' AND block_id = ?",
        )
        .bind(other_page.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
        let page_purge: serde_json::Value = serde_json::from_str(&page_purge).unwrap();
        assert_eq!(
            page_purge.get("page_id"),
            None,
            "{variant}: a purged page records no page"
        );
        mat.shutdown();
    }
}

/// #7343, sync: a peer's `purge_block` is stored as the bytes it sent and
/// checked only against their hash, so a field this build does not know
/// lands, as `space_id` lands on a build from before it. History reads the
/// space from the peer's op as from a local one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_peers_purge_lands_with_a_field_this_build_does_not_know_and_scopes_history_7343() {
    let (pool, _dir) = test_pool().await;
    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;
    let block = BlockId::test_id("PEERPURGED7343");
    let payload = format!(
        r#"{{"block_id":"{}","not_yet_a_field":true,"space_id":"{TEST_SPACE_ID}"}}"#,
        block.as_str()
    );
    let transfer = agaric_sync::sync_protocol::types::OpTransfer {
        device_id: "FOREIGN_DEV".to_owned(),
        seq: 1,
        parent_seqs: None,
        hash: agaric_core::hash::compute_op_hash("FOREIGN_DEV", 1, None, "purge_block", &payload),
        op_type: "purge_block".to_owned(),
        payload: payload.clone(),
        created_at: 2,
        origin: "user".to_owned(),
    };

    let inserted = agaric_sync::sync_protocol::insert_replicated_op(&pool, &transfer)
        .await
        .expect("the peer's purge must ingest");

    assert!(inserted, "the op is new to this log");
    let stored: String = sqlx::query_scalar(
        "SELECT payload FROM op_log WHERE device_id = 'FOREIGN_DEV' AND seq = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, payload, "stored as sent");
    assert_eq!(
        history_of_block_in_space(&pool, TEST_SPACE_ID, Some("purge_block"), &block)
            .await
            .len(),
        1,
        "listed in the space the peer's op records"
    );
    assert_eq!(
        history_of_block_in_space(&pool, TEST_SPACE_B_ID, None, &block)
            .await
            .len(),
        0,
        "and in no other"
    );
}
