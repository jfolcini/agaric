//! Tests for the block draft writer — save, flush, delete, and conditional
//! save.  Covers happy paths, edge cases (empty/unicode/large content), and
//! the conditional-write optimisation in `save_draft_if_changed`.

use super::*;
use agaric_store::db::ReadPool;
use tempfile::TempDir;

// ── Deterministic test fixtures ─────────────────────────────────────

const BLOCK_A: &str = "01HZ0000000000000000BLOCKA";
const BLOCK_B: &str = "01HZ0000000000000000BLOCKB";
const DEVICE: &str = "test-device-001";
const CONTENT_V1: &str = "draft version 1";
const CONTENT_V2: &str = "draft version 2";

/// Create a fresh SQLite pool with migrations applied (temp directory).
///
/// Seeds `BLOCK_A` and `BLOCK_B` into the `blocks` table so that the
/// FK introduced by migration 0038 (
/// `block_drafts.block_id REFERENCES blocks(id) ON DELETE CASCADE`)
/// is satisfied for every `save_draft(.., BLOCK_A | BLOCK_B, ..)` call
/// in this module. Tests that need additional ad-hoc block ids must
/// insert them via [`seed_block`] before saving the draft.
async fn test_pool() -> (SqlitePool, TempDir) {
    let (pool, dir) = agaric_store::test_support::test_pool().await;
    for id in [BLOCK_A, BLOCK_B] {
        seed_block(&pool, id).await;
    }
    (pool, dir)
}

/// Insert a stub `blocks` row so a draft can be saved for `block_id`
/// Without violating the FK. Idempotent (`INSERT OR IGNORE`).
async fn seed_block(pool: &SqlitePool, block_id: &str) {
    sqlx::query(
        "INSERT OR IGNORE INTO blocks (id, block_type, content, position) \
         VALUES (?, 'content', '', 0)",
    )
    .bind(block_id)
    .execute(pool)
    .await
    .unwrap();
}

/// Insert a minimal `op_log` row for `device_id` at `seq`. Column values are
/// valid but otherwise arbitrary — these tests only exercise the
/// `MAX(seq) WHERE device_id = ?` anchor query, not op-log semantics.
async fn insert_op_log_row(pool: &SqlitePool, device_id: &str, seq: i64) {
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
         VALUES (?, ?, NULL, ?, 'create_block', '{}', 1767225600000)",
    )
    .bind(device_id)
    .bind(seq)
    .bind(format!("hash-{device_id}-{seq}"))
    .execute(pool)
    .await
    .unwrap();
}

/// Force a draft row's `updated_at` to an explicit epoch-ms value. Ordering /
/// freshness tests use this so they don't depend on sub-millisecond wall-clock
/// gaps between back-to-back `save_draft` calls (which can produce equal
/// timestamps and make an `<=` / `>=` assertion pass trivially).
async fn set_updated_at(pool: &SqlitePool, block_id: &str, updated_at: i64) {
    sqlx::query("UPDATE block_drafts SET updated_at = ? WHERE block_id = ?")
        .bind(updated_at)
        .bind(block_id)
        .execute(pool)
        .await
        .unwrap();
}

// ── save_draft ──────────────────────────────────────────────────────

#[tokio::test]
async fn save_draft_creates_row() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V1, None)
        .await
        .unwrap();

    let draft = get_draft(&pool, BLOCK_A)
        .await
        .unwrap()
        .expect("draft should exist after save");
    assert_eq!(draft.block_id, BLOCK_A, "block_id must match");
    assert_eq!(draft.content, CONTENT_V1, "content must match");
}

#[tokio::test]
async fn save_draft_upserts_existing_row() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V1, None)
        .await
        .unwrap();
    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V2, None)
        .await
        .unwrap();

    let drafts = get_all_drafts(&pool).await.unwrap();
    assert_eq!(drafts.len(), 1, "INSERT OR REPLACE must not duplicate rows");
    assert_eq!(
        drafts[0].content, CONTENT_V2,
        "content must be the latest version"
    );
}

/// `draft_anchor_seq` is the SAVING device's op-log high-water
/// (`MAX(seq)`), scoped to that device. The single-statement subquery form
/// (which folded the old separate SELECT MAX(seq) into the INSERT) must
/// still ignore other devices' rows: an other-device row with a HIGHER seq must
/// not bleed into this device's anchor.
#[tokio::test]
async fn save_draft_anchor_seq_is_this_devices_op_log_high_water() {
    let (pool, _dir) = test_pool().await;

    // This device: seqs 1,2,3 → high-water 3.
    for seq in 1..=3i64 {
        insert_op_log_row(&pool, DEVICE, seq).await;
    }
    // A DIFFERENT device carrying a HIGHER seq (5) that must be ignored.
    insert_op_log_row(&pool, "other-device-999", 5).await;

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V1, None)
        .await
        .unwrap();

    let draft = get_draft(&pool, BLOCK_A)
        .await
        .unwrap()
        .expect("draft should exist after save");
    assert_eq!(
        draft.draft_anchor_seq, 3,
        "anchor must be THIS device's MAX(seq), not the other device's higher seq"
    );
    assert_eq!(
        draft.draft_anchor_device.as_deref(),
        Some(DEVICE),
        "anchor device must be the saving device"
    );
}

/// A draft saved with NO prior local op anchors at 0 (the `COALESCE(...,0)`
/// floor), even when another device already has ops in the log.
#[tokio::test]
async fn save_draft_anchor_seq_is_zero_without_local_ops() {
    let (pool, _dir) = test_pool().await;
    insert_op_log_row(&pool, "other-device-999", 7).await;

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V1, None)
        .await
        .unwrap();

    let draft = get_draft(&pool, BLOCK_A).await.unwrap().unwrap();
    assert_eq!(
        draft.draft_anchor_seq, 0,
        "no local op ⇒ anchor 0 (COALESCE floor), unaffected by other devices"
    );
}

#[tokio::test]
async fn save_draft_preserves_empty_content() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "", None).await.unwrap();

    let d = get_draft(&pool, BLOCK_A).await.unwrap().unwrap();
    assert_eq!(d.content, "", "empty string must round-trip");
}

#[tokio::test]
async fn save_draft_preserves_unicode_content() {
    let (pool, _dir) = test_pool().await;

    let cases: &[(&str, &str)] = &[
        ("01HZ000000000000000000EMOJI", "Hello 🌍🚀✨"),
        (
            "01HZ0000000000000000000CJK0",
            "你好世界 こんにちは 안녕하세요",
        ),
        ("01HZ00000000000000000000RTL", "مرحبا بالعالم"),
    ];

    for &(block_id, content) in cases {
        seed_block(&pool, block_id).await;
        save_draft(&pool, DEVICE, block_id, content, None)
            .await
            .unwrap();
        let d = get_draft(&pool, block_id).await.unwrap().unwrap();
        assert_eq!(
            d.content, content,
            "unicode content must round-trip for block {block_id}"
        );
    }
}

#[tokio::test]
async fn save_draft_handles_large_content() {
    let (pool, _dir) = test_pool().await;

    let large = "A".repeat(100 * 1024);
    save_draft(&pool, DEVICE, BLOCK_A, &large, None)
        .await
        .unwrap();

    let d = get_draft(&pool, BLOCK_A).await.unwrap().unwrap();
    assert_eq!(
        d.content.len(),
        100 * 1024,
        "100 KB content must round-trip"
    );
}

// Renamed from `save_draft_updated_at_does_not_regress_on_resave`: `save_draft`
// writes a fresh `now_ms()` on every save (no anti-regression logic), so the
// observable contract is that a resave REFRESHES `updated_at` to the current
// time. The old `>=` assertion was trivially true on an equal-millisecond
// resave and never proved an actual advance.
#[tokio::test]
async fn save_draft_refreshes_updated_at_on_resave() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V1, None)
        .await
        .unwrap();
    // Force the first save's timestamp far into the past so the resave's
    // wall-clock `now_ms()` is unambiguously later — a STRICT advance.
    set_updated_at(&pool, BLOCK_A, 1_000).await;
    let ts1 = get_draft(&pool, BLOCK_A).await.unwrap().unwrap().updated_at;
    assert_eq!(
        ts1, 1_000,
        "precondition: first timestamp forced to the past"
    );

    save_draft(&pool, DEVICE, BLOCK_A, CONTENT_V2, None)
        .await
        .unwrap();
    let ts2 = get_draft(&pool, BLOCK_A).await.unwrap().unwrap().updated_at;

    assert!(
        ts2 > ts1,
        "resave must refresh updated_at to the current time: {ts2} > {ts1}"
    );
}

// ── save_draft_if_changed ───────────────────────────────────────────

#[tokio::test]
async fn save_draft_if_changed_writes_when_no_prior_draft() {
    let (pool, _dir) = test_pool().await;

    let wrote = save_draft_if_changed(&pool, DEVICE, BLOCK_A, "hello")
        .await
        .unwrap();

    assert!(wrote, "first write with no prior draft must execute");
    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_some(),
        "draft row must exist after write"
    );
}

#[tokio::test]
async fn save_draft_if_changed_skips_identical_content() {
    let (pool, _dir) = test_pool().await;

    save_draft_if_changed(&pool, DEVICE, BLOCK_A, "hello")
        .await
        .unwrap();
    let ts_before = get_draft(&pool, BLOCK_A).await.unwrap().unwrap().updated_at;

    let wrote = save_draft_if_changed(&pool, DEVICE, BLOCK_A, "hello")
        .await
        .unwrap();

    assert!(!wrote, "identical content must be skipped");
    let ts_after = get_draft(&pool, BLOCK_A).await.unwrap().unwrap().updated_at;
    assert_eq!(
        ts_before, ts_after,
        "timestamp must not change when write is skipped"
    );
}

#[tokio::test]
async fn save_draft_if_changed_writes_when_content_differs() {
    let (pool, _dir) = test_pool().await;

    save_draft_if_changed(&pool, DEVICE, BLOCK_A, "hello")
        .await
        .unwrap();

    let wrote = save_draft_if_changed(&pool, DEVICE, BLOCK_A, "world")
        .await
        .unwrap();

    assert!(wrote, "different content must trigger a write");
    let d = get_draft(&pool, BLOCK_A).await.unwrap().unwrap();
    assert_eq!(d.content, "world", "content must be updated to new value");
}

// ── delete_draft ────────────────────────────────────────────────────

#[tokio::test]
async fn delete_draft_removes_existing_row() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "content", None)
        .await
        .unwrap();
    delete_draft(&pool, BLOCK_A).await.unwrap();

    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_none(),
        "draft must be gone after delete"
    );
}

#[tokio::test]
async fn delete_draft_succeeds_when_row_missing() {
    let (pool, _dir) = test_pool().await;

    delete_draft(&pool, "nonexistent").await.unwrap();
}

// ── get_draft ───────────────────────────────────────────────────────

#[tokio::test]
async fn get_draft_returns_none_for_missing_block() {
    let (pool, _dir) = test_pool().await;

    let result = get_draft(&pool, "nonexistent").await.unwrap();
    assert!(result.is_none(), "missing block must return None");
}

#[tokio::test]
async fn get_draft_returns_draft_when_present() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "hello", None)
        .await
        .unwrap();

    let d = get_draft(&pool, BLOCK_A).await.unwrap().unwrap();
    assert_eq!(d.block_id, BLOCK_A);
    assert_eq!(d.content, "hello");
}

// ── get_all_drafts ──────────────────────────────────────────────────

#[tokio::test]
async fn get_all_drafts_returns_empty_vec_when_no_drafts() {
    let (pool, _dir) = test_pool().await;

    let drafts = get_all_drafts(&pool).await.unwrap();
    assert!(drafts.is_empty(), "empty DB must return no drafts");
}

#[tokio::test]
async fn get_all_drafts_ordered_by_updated_at_ascending() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "first", None)
        .await
        .unwrap();
    save_draft(&pool, DEVICE, BLOCK_B, "second", None)
        .await
        .unwrap();

    // Force DISTINCT, INVERTED timestamps: BLOCK_A (saved first) gets the LATER
    // time and BLOCK_B the earlier one. If the query orders by updated_at ASC
    // the result is BLOCK_B then BLOCK_A — the OPPOSITE of insertion order — so
    // the assertion can't pass merely because rows came back as inserted, nor
    // trivially on equal timestamps.
    set_updated_at(&pool, BLOCK_A, 2_000).await;
    set_updated_at(&pool, BLOCK_B, 1_000).await;

    let drafts = get_all_drafts(&pool).await.unwrap();
    assert_eq!(drafts.len(), 2, "should return both drafts");
    assert_eq!(
        drafts[0].block_id, BLOCK_B,
        "earliest updated_at must come first"
    );
    assert_eq!(
        drafts[1].block_id, BLOCK_A,
        "latest updated_at must come last"
    );
    assert!(
        drafts[0].updated_at < drafts[1].updated_at,
        "must be STRICTLY ascending: {} < {}",
        drafts[0].updated_at,
        drafts[1].updated_at,
    );
}

// ── draft_count ─────────────────────────────────────────────────────

#[tokio::test]
async fn draft_count_tracks_inserts_upserts_and_deletes() {
    let (pool, _dir) = test_pool().await;

    assert_eq!(draft_count(&pool).await.unwrap(), 0, "initially zero");

    save_draft(&pool, DEVICE, BLOCK_A, "a", None).await.unwrap();
    assert_eq!(draft_count(&pool).await.unwrap(), 1, "after first insert");

    save_draft(&pool, DEVICE, BLOCK_B, "b", None).await.unwrap();
    assert_eq!(draft_count(&pool).await.unwrap(), 2, "after second insert");

    save_draft(&pool, DEVICE, BLOCK_A, "a2", None)
        .await
        .unwrap();
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        2,
        "upsert must not increase count"
    );

    delete_draft(&pool, BLOCK_A).await.unwrap();
    assert_eq!(draft_count(&pool).await.unwrap(), 1, "after delete");
}

// ── flush_draft ─────────────────────────────────────────────────────

#[tokio::test]
async fn flush_draft_writes_op_and_removes_draft() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "final content", None)
        .await
        .unwrap();

    let record = flush_draft(&pool, DEVICE, BLOCK_A, "final content", None)
        .await
        .unwrap();

    assert_eq!(record.op_type, "edit_block", "op_type must be edit_block");
    assert_eq!(record.device_id, DEVICE, "device_id must match");
    let payload: EditBlockPayload =
        serde_json::from_str(&record.payload).expect("payload should parse as EditBlockPayload");
    assert_eq!(
        payload.block_id, BLOCK_A,
        "payload must reference the block"
    );
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        0,
        "draft must be deleted after flush"
    );
}

#[tokio::test]
async fn flush_draft_includes_prev_edit_in_payload() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "updated", None)
        .await
        .unwrap();

    let prev = Some((DEVICE.to_owned(), 3));
    let record = flush_draft(&pool, DEVICE, BLOCK_A, "updated", prev)
        .await
        .unwrap();

    assert_eq!(record.op_type, "edit_block");
    let payload: EditBlockPayload =
        serde_json::from_str(&record.payload).expect("payload should parse as EditBlockPayload");
    assert_eq!(
        payload.prev_edit,
        Some((DEVICE.to_owned(), 3)),
        "payload must contain prev_edit device reference"
    );
}

#[tokio::test]
async fn flush_draft_succeeds_without_existing_draft_row() {
    let (pool, _dir) = test_pool().await;

    let record = flush_draft(&pool, DEVICE, BLOCK_A, "content", None)
        .await
        .unwrap();

    assert_eq!(record.op_type, "edit_block");
    assert_eq!(draft_count(&pool).await.unwrap(), 0, "no orphan draft rows");
}

#[tokio::test]
async fn flush_draft_only_deletes_target_block_draft() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "content A", None)
        .await
        .unwrap();
    save_draft(&pool, DEVICE, BLOCK_B, "content B", None)
        .await
        .unwrap();

    flush_draft(&pool, DEVICE, BLOCK_A, "content A", None)
        .await
        .unwrap();

    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_none(),
        "flushed block's draft must be gone"
    );
    assert!(
        get_draft(&pool, BLOCK_B).await.unwrap().is_some(),
        "other block's draft must be untouched"
    );
}

// ── delete_draft_in_tx ──────────────────────────────────────────────

#[tokio::test]
async fn delete_draft_in_tx_removes_row_on_commit() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "content", None)
        .await
        .unwrap();

    let mut tx = pool.begin().await.unwrap();
    delete_draft_in_tx(&mut tx, BLOCK_A).await.unwrap();
    tx.commit().await.unwrap();

    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_none(),
        "draft must be gone after committed tx"
    );
}

#[tokio::test]
async fn delete_draft_in_tx_rollback_preserves_row() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "content", None)
        .await
        .unwrap();

    let mut tx = pool.begin().await.unwrap();
    delete_draft_in_tx(&mut tx, BLOCK_A).await.unwrap();
    tx.rollback().await.unwrap();

    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_some(),
        "draft must survive a rolled-back tx"
    );
}

// ── flush_draft atomicity ───────────────────────────────────────────

#[tokio::test]
async fn flush_draft_is_atomic_op_and_draft_delete_share_transaction() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "atomic content", None)
        .await
        .unwrap();

    let record = flush_draft(&pool, DEVICE, BLOCK_A, "atomic content", None)
        .await
        .unwrap();

    // Op committed
    let op = agaric_store::op_log::get_op_by_seq(&ReadPool(pool.clone()), DEVICE, record.seq)
        .await
        .unwrap();
    assert_eq!(op.op_type, "edit_block", "op must be committed");

    // Draft deleted
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        0,
        "draft must be deleted atomically with op commit"
    );
}

#[tokio::test]
async fn flush_draft_rollback_neither_op_nor_draft_deleted() {
    use agaric_store::op_log::{append_local_op_in_tx, get_latest_seq};

    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "rollback test", None)
        .await
        .unwrap();

    let seq_before = get_latest_seq(&ReadPool(pool.clone()), DEVICE)
        .await
        .unwrap();

    // Manually replicate flush_draft's logic but roll back instead
    // of committing, to prove rollback semantics.
    {
        let op = OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(BLOCK_A),
            to_text: "rollback test".to_owned(),
            prev_edit: None,
            prior_text: None,
        });

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        append_local_op_in_tx(&mut tx, DEVICE, op, agaric_store::db::now_ms())
            .await
            .unwrap();
        delete_draft_in_tx(&mut tx, BLOCK_A).await.unwrap();
        tx.rollback().await.unwrap();
    }

    // Op must NOT have been committed
    let seq_after = get_latest_seq(&ReadPool(pool.clone()), DEVICE)
        .await
        .unwrap();
    assert_eq!(
        seq_before, seq_after,
        "op_log seq must not advance after rollback"
    );

    // Draft must still exist
    assert!(
        get_draft(&pool, BLOCK_A).await.unwrap().is_some(),
        "draft must survive a rolled-back flush"
    );
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        1,
        "draft count must remain 1 after rollback"
    );
}

#[tokio::test]
async fn flush_draft_sequential_flushes_produce_chained_ops() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "v1", None)
        .await
        .unwrap();
    let r1 = flush_draft(&pool, DEVICE, BLOCK_A, "v1", None)
        .await
        .unwrap();
    assert_eq!(r1.seq, 1);

    save_draft(&pool, DEVICE, BLOCK_A, "v2", None)
        .await
        .unwrap();
    let r2 = flush_draft(&pool, DEVICE, BLOCK_A, "v2", None)
        .await
        .unwrap();
    assert_eq!(r2.seq, 2, "second flush must chain to seq 2");

    // Both ops are in the log, no drafts remain
    assert_eq!(draft_count(&pool).await.unwrap(), 0);
    let ops = agaric_store::op_log::get_ops_since(&ReadPool(pool.clone()), DEVICE, 0)
        .await
        .unwrap();
    assert_eq!(ops.len(), 2, "both ops must be persisted");
}

// ── flush_draft partial-failure edge case ───────────────────────────

/// Verify that flush_draft's atomic transaction prevents partial state:
/// if we create a draft and flush it, but then a *second* flush (on a
/// different block) encounters no draft to delete, the op is still
/// committed and the draft count remains zero — i.e. flush handles the
/// "delete-nothing" path gracefully because `DELETE WHERE` with zero
/// matches is not an error.
#[tokio::test]
async fn flush_draft_when_delete_draft_fails_after_op_commit() {
    let (pool, _dir) = test_pool().await;

    // Create and flush a draft for BLOCK_A — normal path.
    save_draft(&pool, DEVICE, BLOCK_A, "content A", None)
        .await
        .unwrap();
    let r1 = flush_draft(&pool, DEVICE, BLOCK_A, "content A", None)
        .await
        .unwrap();
    assert_eq!(r1.op_type, "edit_block");
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        0,
        "draft must be gone after flush"
    );

    // Now flush BLOCK_B which has NO draft row. The delete_draft_in_tx
    // inside flush_draft will DELETE 0 rows — this must succeed, not error.
    let r2 = flush_draft(&pool, DEVICE, BLOCK_B, "content B", None)
        .await
        .unwrap();
    assert_eq!(r2.op_type, "edit_block", "op should still be committed");
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        0,
        "no orphan drafts after flush with missing draft row"
    );

    // Verify both ops exist in the log
    let ops = agaric_store::op_log::get_ops_since(&ReadPool(pool.clone()), DEVICE, 0)
        .await
        .unwrap();
    assert_eq!(
        ops.len(),
        2,
        "both flush ops must be committed regardless of draft existence"
    );
}

// ── sweep_orphan_drafts ─────────────────────────────────────

/// Seed two drafts:
///   * `BLOCK_A` — backed by a live block row (must survive the sweep)
///   * a soft-deleted block id — draft must be removed
///
/// Migration 0038 added a FK from `block_drafts.block_id` to
/// `blocks(id) ON DELETE CASCADE`, so the historical "phantom block id
/// with no `blocks` row" case is now schema-impossible — `save_draft`
/// fails with `SQLITE_CONSTRAINT_FOREIGNKEY` before sweep can run.
/// `sweep_orphan_drafts` therefore remains load-bearing only for the
/// soft-deleted branch (FK references the row, not its `deleted_at`
/// column).
#[tokio::test]
async fn sweep_orphan_drafts_deletes_drafts_for_missing_blocks() {
    let (pool, _dir) = test_pool().await;

    // 1. Live block — draft should survive (BLOCK_A is auto-seeded by
    //    `test_pool`).
    save_draft(&pool, DEVICE, BLOCK_A, "live draft", None)
        .await
        .unwrap();

    // 2. Soft-deleted block — draft should be swept.
    let soft_deleted = "01HZ0000000000000000SOFTDEL";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, deleted_at) \
         VALUES (?, 'content', ?, 0, 1704067200000)",
    )
    .bind(soft_deleted)
    .bind("trashed")
    .execute(&pool)
    .await
    .unwrap();
    save_draft(&pool, DEVICE, soft_deleted, "draft for trashed block", None)
        .await
        .unwrap();

    assert_eq!(draft_count(&pool).await.unwrap(), 2, "2 drafts seeded");

    let removed = sweep_orphan_drafts(&pool).await.unwrap();

    assert_eq!(removed, 1, "soft-deleted draft must be swept");
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        1,
        "only the live-block draft must remain"
    );
    let surviving = get_draft(&pool, BLOCK_A).await.unwrap();
    assert!(
        surviving.is_some(),
        "draft for live block must survive the sweep"
    );
    assert!(
        get_draft(&pool, soft_deleted).await.unwrap().is_none(),
        "draft for soft-deleted block must be gone"
    );
}

#[tokio::test]
async fn sweep_orphan_drafts_returns_zero_when_all_drafts_are_live() {
    let (pool, _dir) = test_pool().await;

    // BLOCK_A is auto-seeded by `test_pool` (FK).
    save_draft(&pool, DEVICE, BLOCK_A, "live draft", None)
        .await
        .unwrap();

    let removed = sweep_orphan_drafts(&pool).await.unwrap();

    assert_eq!(removed, 0, "no orphans means no rows removed");
    assert_eq!(draft_count(&pool).await.unwrap(), 1, "draft preserved");
}

#[tokio::test]
async fn sweep_orphan_drafts_no_op_on_empty_table() {
    let (pool, _dir) = test_pool().await;

    let removed = sweep_orphan_drafts(&pool).await.unwrap();

    assert_eq!(removed, 0, "empty draft table sweeps nothing");
}

/// The boot one-shot of [`spawn_orphan_drafts_sweeper`]
/// must drain orphan drafts produced by a previous session before any
/// periodic tick fires. Asserts the orphan row is gone shortly after
/// the task is spawned, then sets the shutdown flag so the loop exits.
#[tokio::test]
async fn spawn_orphan_drafts_sweeper_runs_boot_one_shot() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    let (pool, _dir) = test_pool().await;

    // Seed an orphan draft: parent block exists but is soft-deleted, so
    // The FK still holds (FK references the row, not its
    // `deleted_at`) but the sweeper should remove the draft.
    let soft_deleted = "01HZ0000000000000000SOFTDEL";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, deleted_at) \
         VALUES (?, 'content', ?, 0, 1704067200000)",
    )
    .bind(soft_deleted)
    .bind("trashed")
    .execute(&pool)
    .await
    .unwrap();
    save_draft(&pool, DEVICE, soft_deleted, "draft for trashed block", None)
        .await
        .unwrap();
    assert_eq!(draft_count(&pool).await.unwrap(), 1, "orphan seeded");

    // Use a 1-hour interval so only the boot one-shot fires during the
    // test window — we are asserting the at-boot semantics, not the
    // periodic loop frequency.
    let shutdown = Arc::new(AtomicBool::new(false));
    spawn_orphan_drafts_sweeper(
        pool.clone(),
        std::time::Duration::from_secs(3600),
        shutdown.clone(),
        |fut| {
            tokio::spawn(fut);
        },
    );

    // Poll for the orphan to be gone — the spawn task runs concurrently.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut swept = false;
    while std::time::Instant::now() < deadline {
        if draft_count(&pool).await.unwrap() == 0 {
            swept = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    shutdown.store(true, Ordering::Release);
    assert!(
        swept,
        "spawn_orphan_drafts_sweeper must drain orphans during the boot one-shot"
    );
}

// ── block_id with LIKE wildcard characters ──────────────────────────

/// Block IDs containing SQL LIKE metacharacters (`%`, `_`) must be
/// stored and retrieved correctly.  The draft layer uses parameterised
/// queries so these characters should not be interpreted as wildcards.
#[tokio::test]
async fn block_id_with_like_wildcards() {
    let (pool, _dir) = test_pool().await;

    let ids_with_wildcards = [
        "01HZ0000000000000000BLK%01",
        "01HZ0000000000000000BLK_02",
        "01HZ000000000000000BLK%_03",
    ];

    for &bid in &ids_with_wildcards {
        seed_block(&pool, bid).await;
        save_draft(&pool, DEVICE, bid, &format!("content for {bid}"), None)
            .await
            .unwrap();
    }

    // Each draft must be independently retrievable by exact ID
    for &bid in &ids_with_wildcards {
        let d = get_draft(&pool, bid)
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("draft for {bid} should exist"));
        assert_eq!(d.block_id, bid, "block_id must match exactly");
        assert_eq!(
            d.content,
            format!("content for {bid}"),
            "content must match for {bid}"
        );
    }

    assert_eq!(
        draft_count(&pool).await.unwrap(),
        3,
        "all 3 drafts with LIKE-wildcard IDs must be stored"
    );

    // Delete with LIKE-wildcard ID
    delete_draft(&pool, ids_with_wildcards[0]).await.unwrap();
    assert!(
        get_draft(&pool, ids_with_wildcards[0])
            .await
            .unwrap()
            .is_none(),
        "draft with % in ID must be deletable"
    );
    assert_eq!(
        draft_count(&pool).await.unwrap(),
        2,
        "only the targeted draft must be deleted"
    );
}

// ── content containing JSON-like strings ────────────────────────────

/// Draft content that looks like JSON (`{"key": "val"}`) must not
/// break payload parsing or database round-trips.  Drafts store plain
/// text in the `content` column — no JSON interpretation should occur.
#[tokio::test]
async fn content_containing_json_like_strings() {
    let (pool, _dir) = test_pool().await;

    let json_like_contents = [
        r#"{"key": "val"}"#,
        r#"[1, 2, {"nested": true}]"#,
        r#"{"block_id": "fake", "op_type": "edit_block"}"#,
        r#"content with "quotes" and {braces}"#,
        r"null",
    ];

    for (i, content) in json_like_contents.iter().enumerate() {
        let bid = format!("01HZ000000000000000000JSON{i:02}");
        seed_block(&pool, &bid).await;
        save_draft(&pool, DEVICE, &bid, content, None)
            .await
            .unwrap();

        let d = get_draft(&pool, &bid)
            .await
            .unwrap()
            .expect("draft should exist");
        assert_eq!(
            &d.content, content,
            "JSON-like content must round-trip exactly: {content}"
        );
    }

    // Flush one of the JSON-like content drafts and verify the op payload
    let record = flush_draft(
        &pool,
        DEVICE,
        "01HZ000000000000000000JSON00",
        r#"{"key": "val"}"#,
        None,
    )
    .await
    .unwrap();

    assert_eq!(record.op_type, "edit_block");
    // Verify the payload is valid JSON containing the to_text field
    let payload: serde_json::Value = serde_json::from_str(&record.payload).unwrap();
    assert_eq!(
        payload["to_text"].as_str().unwrap(),
        r#"{"key": "val"}"#,
        "JSON-like content must be properly escaped in the op payload"
    );
}

// ── write_draft_in_tx ───────────────────────────────────────────────

/// `BLOCK_A` holds `current` and a draft of `content` typed from `base`.
async fn draft_over(pool: &SqlitePool, current: &str, content: &str, base: Option<&str>) {
    sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
        .bind(current)
        .bind(BLOCK_A)
        .execute(pool)
        .await
        .unwrap();
    save_draft(pool, DEVICE, BLOCK_A, content, base)
        .await
        .unwrap();
}

/// An `edit_block` of `BLOCK_A` in `device_id`'s log at `seq`.
async fn insert_edit_of_block_a(pool: &SqlitePool, device_id: &str, seq: i64) {
    insert_edit(pool, device_id, seq, BLOCK_A).await;
}

async fn insert_edit(pool: &SqlitePool, device_id: &str, seq: i64, block_id: &str) {
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, NULL, ?, 'edit_block', '{}', 1767225600000, ?)",
    )
    .bind(device_id)
    .bind(seq)
    .bind(format!("hash-{device_id}-{seq}"))
    .bind(block_id)
    .execute(pool)
    .await
    .unwrap();
}

/// `DEVICE` writes `BLOCK_A`'s draft back, with no engine holding the block.
async fn write_back(pool: &SqlitePool) -> DraftWrite {
    let draft = get_draft(pool, BLOCK_A).await.unwrap().expect("a draft");
    let state = crate::loro::shared::LoroState::new();
    let mut tx = begin_immediate_logged(pool, "test").await.unwrap();
    let written = write_draft_in_tx(&mut tx, &state, DEVICE, &draft, (None, None))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    written
}

/// The texts `DEVICE` has written to `BLOCK_A`, and whether its draft is left.
async fn written_and_left(pool: &SqlitePool) -> (Vec<String>, bool) {
    let texts = sqlx::query_scalar(
        "SELECT json_extract(payload, '$.to_text') FROM op_log \
         WHERE device_id = ? AND payload != '{}' ORDER BY seq",
    )
    .bind(DEVICE)
    .fetch_all(pool)
    .await
    .unwrap();
    let left = get_draft(pool, BLOCK_A).await.unwrap().is_some();
    (texts, left)
}

fn written_text(written: &DraftWrite) -> Option<&str> {
    match written {
        DraftWrite::Written { to_text, .. } => Some(to_text),
        _ => None,
    }
}

#[tokio::test]
async fn save_draft_stores_the_base_text_it_is_given() {
    let (pool, _dir) = test_pool().await;

    save_draft(&pool, DEVICE, BLOCK_A, "one two three", Some("one two"))
        .await
        .unwrap();
    save_draft(&pool, DEVICE, BLOCK_B, "no base", None)
        .await
        .unwrap();

    let base = |draft: Option<Draft>| draft.unwrap().base_text;
    assert_eq!(
        base(get_draft(&pool, BLOCK_A).await.unwrap()).as_deref(),
        Some("one two")
    );
    assert_eq!(base(get_draft(&pool, BLOCK_B).await.unwrap()), None);
}

/// The block moved from "one two" to "ONE two" under an editor that typed
/// " three": the draft's change is replayed on the text the block holds.
#[tokio::test]
async fn a_draft_with_a_base_replays_its_change_on_the_current_text() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "ONE two", "one two three", Some("one two")).await;

    let written = write_back(&pool).await;

    assert_eq!(written_text(&written), Some("ONE two three"));
    assert_eq!(
        written_and_left(&pool).await,
        (vec!["ONE two three".to_owned()], false)
    );
}

/// A row saved before migration 0141 holds no base, and is written as it is.
#[tokio::test]
async fn a_draft_without_a_base_is_written_whole() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "ONE two", "one two three", None).await;

    let written = write_back(&pool).await;

    assert_eq!(written_text(&written), Some("one two three"));
    assert_eq!(
        written_and_left(&pool).await,
        (vec!["one two three".to_owned()], false)
    );
}

/// Both changed "one": nothing can be replayed, and the draft is written
/// whole, as a save with a `base_text` is.
#[tokio::test]
async fn a_draft_that_changed_the_same_text_is_written_whole() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "ONE two", "uno two", Some("one two")).await;

    let written = write_back(&pool).await;

    assert_eq!(written_text(&written), Some("uno two"));
}

#[tokio::test]
async fn a_draft_is_superseded_by_its_own_devices_later_edit() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "one two", "one two three", Some("one two")).await;
    insert_edit_of_block_a(&pool, DEVICE, 1).await;

    let written = write_back(&pool).await;

    assert!(matches!(written, DraftWrite::Superseded), "{written:?}");
    assert_eq!(
        written_and_left(&pool).await,
        (Vec::new(), false),
        "nothing is written and the stale row is gone"
    );
}

/// A peer's `seq` counts in the peer's log. Compared with this device's
/// anchor, its edit would delete the draft, and with it what the user typed.
#[tokio::test]
async fn a_peers_later_edit_does_not_supersede_a_draft() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "ONE two", "one two three", Some("one two")).await;
    insert_edit_of_block_a(&pool, "the-peer", 5).await;

    let written = write_back(&pool).await;

    assert_eq!(written_text(&written), Some("ONE two three"));
    assert_eq!(
        written_and_left(&pool).await,
        (vec!["ONE two three".to_owned()], false)
    );
}

/// The user typed here, then edited another block, and the app stopped.
#[tokio::test]
async fn an_edit_of_another_block_does_not_supersede_a_draft() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "one two", "one two three", Some("one two")).await;
    insert_edit(&pool, DEVICE, 1, BLOCK_B).await;

    let written = write_back(&pool).await;

    assert_eq!(written_text(&written), Some("one two three"));
}

/// A row from before migration 0092 names no device: its anchor is read in
/// the log of the device writing it back.
#[tokio::test]
async fn a_draft_naming_no_device_is_superseded_by_the_writing_devices_edit() {
    let (pool, _dir) = test_pool().await;
    draft_over(&pool, "one two", "one two three", None).await;
    sqlx::query("UPDATE block_drafts SET draft_anchor_device = NULL")
        .execute(&pool)
        .await
        .unwrap();
    insert_edit_of_block_a(&pool, DEVICE, 1).await;

    let written = write_back(&pool).await;

    assert!(matches!(written, DraftWrite::Superseded), "{written:?}");
}

#[tokio::test]
async fn a_draft_at_the_content_limit_is_written_and_one_byte_over_is_kept() {
    let max = crate::block_ops::MAX_CONTENT_LENGTH;
    let (pool, _dir) = test_pool().await;

    draft_over(&pool, "", &"x".repeat(max), None).await;
    let at_the_limit = write_back(&pool).await;
    draft_over(&pool, "", &"y".repeat(max + 1), None).await;
    let over = write_back(&pool).await;

    assert_eq!(written_text(&at_the_limit).map(str::len), Some(max));
    assert!(
        matches!(over, DraftWrite::Oversized(len) if len == max + 1),
        "{over:?}"
    );
    let (texts, left) = written_and_left(&pool).await;
    assert_eq!(texts.len(), 1, "the oversized draft appends no op");
    assert!(left, "and its row is kept");
}

/// The limit is on the text written: a draft within it that the peer's edit
/// carries over it is refused too.
#[tokio::test]
async fn a_draft_the_rebase_carries_over_the_content_limit_is_kept() {
    let max = crate::block_ops::MAX_CONTENT_LENGTH;
    let (pool, _dir) = test_pool().await;
    let typed = format!("ab{}", "y".repeat(max - 2));
    draft_over(&pool, "Xab", &typed, Some("ab")).await;

    let written = write_back(&pool).await;

    assert!(
        matches!(written, DraftWrite::Oversized(len) if len == max + 1),
        "{written:?}"
    );
    assert_eq!(written_and_left(&pool).await, (Vec::new(), true));
}

// ── insta snapshot tests — the durable draft shape ──────────────
//
// WHY: `Draft` is two things at once. It is an IPC payload (`Serialize +
// Deserialize + specta::Type`) handed to the recovery UI, and it is the
// projection of a `block_drafts` row — so its field set is coupled to the
// schema, not just to a function signature. The two anchor fields,
// `draft_anchor_seq` / `draft_anchor_device` (migration 0092), are
// the pair the supersession query keys on: recovery treats a draft as
// superseded iff a block-scoped op exists with `seq > draft_anchor_seq` on
// the same device.
//
// The tests above assert the anchor VALUES the save path computes. These
// pin the SHAPE those values travel in — the thing #3453 showed can drift
// unasserted. Re-blessing one of these snapshots means the draft row or its
// wire form changed: check the supersession query in `draft.rs`, the
// `block_drafts` schema, and the generated TypeScript binding before
// accepting, because a rename that lands on all three silently is exactly
// the failure this pins against.
//
// DETERMINISM: both fixtures are built from literals — a `test_id` block id,
// a fixed epoch-ms `updated_at` — rather than from a live save, so there is
// no wall-clock timestamp and no generated ULID to redact.

/// Epoch-ms literal (2025-01-15T12:00:00Z), mirroring the `FIXED_TS`
/// convention used by the op-log snapshots in `agaric-store`.
const SNAPSHOT_UPDATED_AT: i64 = 1_736_942_400_000;

/// A populated draft: the anchor names a real device and a non-zero
/// high-water seq.
#[test]
fn snapshot_draft_wire_shape() {
    let draft = Draft {
        block_id: agaric_core::ulid::BlockId::test_id("BLKDRAFT01"),
        content: "a draft body".into(),
        updated_at: SNAPSHOT_UPDATED_AT,
        draft_anchor_seq: 7,
        draft_anchor_device: Some("test-device".into()),
        base_text: Some("a draft".into()),
    };
    insta::assert_yaml_snapshot!(draft);
}

/// The legacy / backfill row: `draft_anchor_seq` 0 ("no local op preceded
/// this draft", the `COALESCE(...,0)` floor) and `draft_anchor_device` NULL
/// ("matches the recovering device"). Both defaults are load-bearing in the
/// supersession query — a `0` that started serializing as `null`, or a
/// `None` that started being omitted from the object rather than emitted as
/// `null`, would change how the frontend and the query read a legacy draft.
/// Pinned alongside the populated case so both branches are covered.
#[test]
fn snapshot_draft_wire_shape_legacy_null_anchor() {
    let draft = Draft {
        block_id: agaric_core::ulid::BlockId::test_id("BLKDRAFT02"),
        content: "a legacy draft body".into(),
        updated_at: SNAPSHOT_UPDATED_AT,
        draft_anchor_seq: 0,
        draft_anchor_device: None,
        base_text: None,
    };
    insta::assert_yaml_snapshot!(draft);
}
