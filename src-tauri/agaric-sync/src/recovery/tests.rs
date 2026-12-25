use super::*;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::draft::save_draft;
use agaric_engine::materializer::Materializer;
use agaric_store::op::{CreateBlockPayload, EditBlockPayload, OpPayload};
use agaric_store::op_log::{append_local_op, append_local_op_at};
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use std::path::PathBuf;
use tempfile::TempDir;

/// Test wrapper. The production `recover_at_boot` enforces a
/// once-per-process contract via a static `AtomicBool`; tests need to
/// reset that guard before each invocation so multiple `tokio::test`
/// fixtures can each run their own recovery against a fresh pool. Use
/// this wrapper everywhere a test would call `recover_at_boot` directly
/// — the explicit "second-call returns Err" test calls the production
/// function directly to exercise the unguarded path.
///
/// The wrapper builds a per-call `Materializer` against the same
/// pool so the replay step inside `recover_at_boot` has a real
/// foreground queue to drain. Tests that don't need to inspect the
/// replay path get the same observable behaviour as before — a fresh
/// pool's op log is empty, so replay is a no-op.
async fn recover_at_boot_test(
    pool: &SqlitePool,
    device_id: &str,
) -> Result<RecoveryReport, AppError> {
    super::boot::reset_recovery_guard();
    let materializer = Materializer::new(pool.clone());
    // Recovery now replays the write-ahead sync inbox into a registry.
    // A fresh empty registry is fine here — these fixtures don't seed the
    // inbox, so the replay step is a no-op.
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
    let result = recover_at_boot(pool, device_id, &materializer, &registry).await;
    materializer.shutdown();
    result
}

/// Variant of [`recover_at_boot_test`] that also wires an
/// app-data directory onto the `Materializer` via `set_app_data_dir` BEFORE
/// calling `recover_at_boot` — the one thing every other caller in this
/// suite (and `integration_tests.rs`) skips. Production sets it in `lib.rs`
/// once `app.path().app_data_dir()` resolves, so `recover_at_boot`'s Step 3
/// attachment-backfill `match materializer.app_data_dir()` takes the
/// `Some(dir)` arm in real boots; every OTHER test wrapper here leaves it
/// permanently `None`, so that arm (and both backfill calls inside it) is
/// otherwise dead under test. `set_app_data_dir` warns and ignores a second
/// call, so it must run before the Materializer is handed to
/// `recover_at_boot` — same ordering constraint as production `lib.rs`.
async fn recover_at_boot_test_with_app_data_dir(
    pool: &SqlitePool,
    device_id: &str,
    app_data_dir: &std::path::Path,
) -> Result<RecoveryReport, AppError> {
    super::boot::reset_recovery_guard();
    let materializer = Materializer::new(pool.clone());
    materializer.set_app_data_dir(app_data_dir.to_path_buf());
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
    let result = recover_at_boot(pool, device_id, &materializer, &registry).await;
    materializer.shutdown();
    result
}

// -- Test fixture constants --
//
// All timestamps use `Z` (not `+00:00`) to match `now_rfc3339()` output.
// Mixing suffixes would break the lexicographic `>` comparison in
// `recover_single_draft`'s SQL query (see issue #48).

/// Far-past timestamp: any op created by `append_local_op` (which calls
/// `now_rfc3339()`) will have `created_at > FAR_PAST`, so the draft is
/// classified as "already flushed".
const FAR_PAST: i64 = 946_684_800_000;

/// Far-future timestamp: no op created by `append_local_op` will have
/// `created_at > FAR_FUTURE`, so the draft is classified as "unflushed"
/// and gets recovered.
const FAR_FUTURE: i64 = 4_070_908_800_000;

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path: PathBuf = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

/// Helper: insert a block row into the `blocks` table for testing.
async fn insert_test_block(pool: &SqlitePool, block_id: &str, content: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'content', ?, 0)",
    )
    .bind(block_id)
    .bind(content)
    .execute(pool)
    .await
    .unwrap();
}

/// `recover_at_boot`'s Step 3 attachment-backfill block
/// (`boot.rs`) is dead under every OTHER test in this suite because none of
/// them call `set_app_data_dir` — `materializer.app_data_dir()` always
/// returns `None`, so the block always takes the `None` arm and neither
/// `backfill_attachment_content_hashes` nor `backfill_attachment_blobs` (nor
/// the ordering between them, documented at `boot.rs` as load-bearing: the
/// blob pass "Runs AFTER the hash backfill above so as many rows as
/// possible carry a `content_hash` to group on") is ever exercised via
/// `recover_at_boot`.
///
/// This test drives the `Some(dir)` arm via
/// [`recover_at_boot_test_with_app_data_dir`] and seeds ONE hashless
/// attachment row backed by a real file, then asserts BOTH halves of the
/// contract with one seeded row:
///
/// - `content_hash` is populated — fails if either backfill call (or the
///   whole match arm) is deleted.
/// - An `attachment_blobs` row exists for the resulting hash and the row's
///   `fs_path` already equals the canonical blob path — fails independently
///   if the two calls are swapped: `backfill_attachment_blobs` only groups
///   rows that ALREADY carry a `content_hash` (see its module doc and the
///   `by_hash` grouping loop, which skips `content_hash IS NULL` rows
///   entirely), so a blob pass that runs BEFORE the hash pass sees this row
///   as unhashable and permanently excludes it from this boot's grouping —
///   there is no second pass within one `recover_at_boot` call to catch it
///   up.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_attachment_backfill_runs_hash_then_blob_3312() {
    let (pool, dir) = test_pool().await;
    let app_data_dir = dir.path();

    insert_test_block(&pool, "BLK-BOOT-ATT", "x").await;
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    let bytes: Vec<u8> = (0u8..=200).cycle().take(1500).collect();
    let fs_path = "attachments/boot-backfill.bin";
    std::fs::write(app_data_dir.join(fs_path), &bytes).unwrap();
    let size = i64::try_from(bytes.len()).unwrap();
    let expected_hash = blake3::hash(&bytes).to_hex().to_string();

    // Hashless attachment row (mirrors a pre-0093 / remote-op row) — no
    // `content_hash` column bound, so it starts NULL.
    sqlx::query(
        "INSERT INTO attachments \
         (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT-BOOT-1', 'BLK-BOOT-ATT', 'application/zip', 'f.bin', ?, ?, 1735689600000)",
    )
    .bind(size)
    .bind(fs_path)
    .execute(&pool)
    .await
    .unwrap();

    recover_at_boot_test_with_app_data_dir(&pool, "dev-boot-att", app_data_dir)
        .await
        .unwrap();

    // Half 1 — invocation: the hash backfill ran.
    let stored_hash: Option<String> =
        sqlx::query_scalar("SELECT content_hash FROM attachments WHERE id = 'ATT-BOOT-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        stored_hash.as_deref(),
        Some(expected_hash.as_str()),
        "recover_at_boot must backfill content_hash for a pre-existing \
         hashless attachment when app_data_dir is set"
    );

    // Half 2 — invocation AND ordering: the blob backfill ran, and it ran
    // AFTER the hash backfill in this SAME pass (only then would it see a
    // non-NULL content_hash to group this row under).
    let blob_path: Option<String> =
        sqlx::query_scalar("SELECT on_disk_path FROM attachment_blobs WHERE content_hash = ?")
            .bind(&expected_hash)
            .fetch_optional(&pool)
            .await
            .unwrap();
    assert_eq!(
        blob_path.as_deref(),
        Some(fs_path),
        "recover_at_boot must populate attachment_blobs from the \
         just-hashed row — only possible if the hash backfill ran BEFORE \
         the blob backfill within this same boot pass"
    );

    let row_fs_path: String =
        sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT-BOOT-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        row_fs_path, fs_path,
        "sole row for its hash: fs_path already equals the canonical blob path"
    );
}

// === 1. Single draft recovery ===

#[tokio::test]
async fn unflushed_draft_gets_recovered_as_synthetic_edit_block() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-A";

    // Create a block row so recovery doesn't skip it
    insert_test_block(&pool, block_id, "old content").await;

    // Create a draft with no corresponding op in op_log
    save_draft(&pool, device_id, block_id, "unflushed content", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    // The draft should have been recovered
    assert_eq!(report.drafts_recovered, vec!["block-A"]);
    assert_eq!(report.drafts_already_flushed, 0);

    // A synthetic edit_block op should exist in op_log
    let bid_upper = block_id.to_ascii_uppercase();
    let row: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE json_extract(payload, '$.block_id') = ? \
         AND op_type = 'edit_block'",
        bid_upper
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, 1);

    // The draft row should be deleted
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(drafts.is_empty());
}

/// The recovered draft's synthetic op must be dispatched through the
/// materializer as a foreground `ApplyOp` — not just written to SQL. The
/// observable contract: the apply cursor advances over the synthetic seq
/// (only `apply_op`'s in-tx `advance_apply_cursor` moves it), so the next
/// boot's `seq > cursor` walk treats the op as materialized BECAUSE it was,
/// rather than skipping an unapplied op. Before the fix the cursor stayed
/// behind and the engine never saw the recovered content.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_draft_is_dispatched_as_foreground_apply_op_620() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-620";
    let block_id = "block-620";

    insert_test_block(&pool, block_id, "old content").await;
    save_draft(&pool, device_id, block_id, "recovered content", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(report.drafts_recovered, vec![block_id.to_string()]);

    // The synthetic edit op exists…
    let synthetic_seq: i64 = sqlx::query_scalar!(
        r#"SELECT MAX(seq) as "seq!: i64" FROM op_log WHERE device_id = ? AND op_type = 'edit_block'"#,
        device_id,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(synthetic_seq >= 1, "synthetic edit_block op must exist");

    // …and it was APPLIED through the materializer: the cursor covers it.
    let cursor: i64 = sqlx::query_scalar!(
        r#"SELECT materialized_through_seq as "seq!: i64" FROM materializer_apply_cursor WHERE id = 1"#,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        cursor, synthetic_seq,
        "the apply cursor must advance over the synthetic op — proof the \
         ApplyOp was dispatched and applied (#620)"
    );

    // SQL content reflects the recovered draft (written in the recovery tx
    // and idempotently re-projected by the apply).
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("recovered content"));
}

/// When the synthetic edit op is committed to `op_log` but the
/// foreground `enqueue_foreground` fails, `recover_single_draft` must NOT
/// report a phantom success (`Ok(true)`) — it must return `Err` so the boot
/// loop funnels it into `draft_errors` instead of `drafts_recovered`.
///
/// The enqueue failure is forced by `shutdown()`-ing the materializer before
/// the call: a shut-down materializer's `fg_sender()` short-circuits on its
/// `shutdown_flag` and `enqueue_foreground` returns `AppError::Channel(..)`.
/// No materializer internals are touched — only its public `shutdown()`.
///
/// The committed `op_log` row must still be present (the SQL recovery is
/// intact; only the success-claim is withheld), so a later boot replay can
/// apply it — data is not lost, only the report is honest.
#[tokio::test]
async fn recover_single_draft_returns_err_when_enqueue_fails_1322() {
    use std::collections::HashSet;

    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1322";
    let block_id = "BLOCK000000000000000000322";

    insert_test_block(&pool, block_id, "old content").await;
    // Far-future timestamp so the draft is classified as unflushed and the
    // recovery path (synthetic op + enqueue) is taken.
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("recovered content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    // Pull the inserted draft as a `Draft` so we can drive
    // `recover_single_draft` directly.
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    let draft = drafts.into_iter().next().expect("one draft");

    // Build a materializer and immediately shut it down so the foreground
    // queue is closed — `enqueue_foreground` will return `Channel(..)`.
    let materializer = Materializer::new(pool.clone());
    materializer.shutdown();

    let mut existing_block_ids = HashSet::new();
    existing_block_ids.insert(block_id.to_string());

    let result = super::draft_recovery::recover_single_draft(
        &pool,
        device_id,
        &materializer,
        &draft,
        &existing_block_ids,
    )
    .await;

    // The enqueue failed, so recovery must report Err — not a phantom Ok(true).
    assert!(
        matches!(result, Err(AppError::Channel(_))),
        "enqueue failure must surface as Err(Channel), got: {result:?}"
    );

    // …but the synthetic op WAS committed to op_log (SQL recovery intact),
    // so a later boot replay can still apply it. Data is not lost.
    let synthetic_ops: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) as "n!: i64" FROM op_log WHERE device_id = ? AND op_type = 'edit_block'"#,
        device_id,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        synthetic_ops, 1,
        "the synthetic edit op must remain committed in op_log despite the \
         enqueue failure (only the success report is withheld)"
    );
}

/// The row recovery writes in its own transaction holds the replayed text,
/// not the draft's: with the enqueue failed, nothing else writes it before
/// the next boot.
#[tokio::test]
async fn recovery_writes_the_replayed_text_to_the_block_when_the_enqueue_fails() {
    let (pool, _dir) = test_pool().await;
    let block_id = "BLOCK000000000000000000141";
    // The block holds a peer's edit of the text the draft started from.
    insert_test_block(&pool, block_id, "ONE two").await;
    agaric_engine::draft::save_draft(&pool, "dev-141", block_id, "one two three", Some("one two"))
        .await
        .unwrap();
    let draft = agaric_engine::draft::get_draft(&pool, block_id)
        .await
        .unwrap()
        .expect("the draft");
    let materializer = Materializer::new(pool.clone());
    materializer.shutdown();

    let result = super::draft_recovery::recover_single_draft(
        &pool,
        "dev-141",
        &materializer,
        &draft,
        &std::collections::HashSet::from([block_id.to_string()]),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Channel(_))),
        "the fixture: the enqueue failed, got {result:?}"
    );
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("ONE two three"));
}

/// A draft whose content exceeds `MAX_CONTENT_LENGTH` must not be
/// recovered — boot recovery would otherwise append an over-cap `edit_block`
/// op that `edit_block_inner` and the flush paths both reject, and replicate
/// it to peers. `recover_single_draft` returns `Err` rather than `Ok(false)`
/// because `recover_at_boot` deletes the `block_drafts` row on `Ok`; that
/// boot-level retention is pinned by
/// `failed_boot_recovery_keeps_draft_and_recovers_on_next_boot_2540`.
#[tokio::test]
async fn recover_single_draft_rejects_oversized_draft_3262() {
    use std::collections::HashSet;

    let (pool, _dir) = test_pool().await;
    let device_id = "dev-3262";
    let block_id = "BLOCK000000000000000000326";

    insert_test_block(&pool, block_id, "old content").await;
    let oversized = "x".repeat(agaric_engine::block_ops::MAX_CONTENT_LENGTH + 1);
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(&oversized)
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    let draft = drafts.into_iter().next().expect("one draft");

    let materializer = Materializer::new(pool.clone());
    let mut existing_block_ids = HashSet::new();
    existing_block_ids.insert(block_id.to_string());

    let result = super::draft_recovery::recover_single_draft(
        &pool,
        device_id,
        &materializer,
        &draft,
        &existing_block_ids,
    )
    .await;
    materializer.shutdown();

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "an over-cap draft must surface as Err(Validation), got: {result:?}"
    );

    // No op was appended: the cap holds on the recovery path too.
    let ops: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM op_log"#)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ops, 0, "recovery must not append an over-cap op");

    // `blocks.content` is untouched — nothing half-applied.
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("old content"));
}

/// A draft whose `recover_single_draft` FAILS before commit must NOT
/// be deleted — the `block_drafts` row is the only surviving copy of the
/// user's unflushed text, and a transient DB error (WAL-lock contention,
/// busy_timeout) during boot must not convert a recoverable crash-draft into
/// permanent, silent data loss. The retained row must be recovered on the
/// NEXT boot once the transient condition clears.
///
/// The failure is induced with a `BEFORE INSERT ON op_log` trigger that
/// `RAISE(ABORT, …)` (mirroring `delete_failure_rolls_back_op_log_append` in
/// db/command_tx.rs) — a deterministic, schema-independent "the recovery tx's
/// op-log append fails". This is a PRE-commit failure: no synthetic edit op is
/// appended and `blocks.content` is not updated, so the draft is genuinely the
/// only copy of the text.
#[tokio::test]
async fn failed_boot_recovery_keeps_draft_and_recovers_on_next_boot_2540() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-2540";
    let block_id = "block-2540";

    // A block whose content is the STALE pre-crash value; the unflushed draft
    // carries the newer text.
    insert_test_block(&pool, block_id, "stale content").await;
    // Far-future timestamp so the draft is classified as unflushed and the
    // recovery path (synthetic op + content update) is taken.
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("precious unflushed text")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    // Poison the op-log: any INSERT aborts. `recover_single_draft` reaches its
    // IMMEDIATE tx's `append_local_op_in_tx` and errors BEFORE commit.
    sqlx::query(
        "CREATE TRIGGER op_log_abort BEFORE INSERT ON op_log \
         BEGIN SELECT RAISE(ABORT, 'op_log inserts forbidden'); END",
    )
    .execute(&pool)
    .await
    .unwrap();

    // First boot: recovery fails for this draft. `recover_at_boot` follows the
    // "log + continue" philosophy, so it returns Ok with the failure recorded
    // in `draft_errors` (not `drafts_recovered`).
    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert!(
        report.drafts_recovered.is_empty(),
        "recovery must NOT report success when the op-log append aborts"
    );
    assert_eq!(
        report.draft_errors.len(),
        1,
        "the failed recovery must be recorded in draft_errors"
    );

    // The draft row SURVIVES — the fix's core contract. Before #2540 the boot
    // loop deleted it unconditionally after logging the error, losing the text.
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert_eq!(
        drafts.len(),
        1,
        "the draft row must survive a FAILED recovery so the next boot can retry"
    );
    assert_eq!(drafts[0].content, "precious unflushed text");

    // No synthetic op was committed and content is untouched (pre-commit fail).
    let op_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_count, 0,
        "no synthetic op should be committed on failure"
    );
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("stale content"),
        "blocks.content must be untouched when recovery fails pre-commit"
    );

    // Clear the transient condition and boot again: the retained draft is now
    // recovered and its text lands in blocks.content — proof the retention
    // enables a real second-boot retry (not just data-at-rest).
    sqlx::query("DROP TRIGGER op_log_abort")
        .execute(&pool)
        .await
        .unwrap();

    let report2 = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(
        report2.drafts_recovered,
        vec![block_id.to_string()],
        "the retained draft must be recovered on the next boot"
    );
    assert!(report2.draft_errors.is_empty());

    let content2: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        content2.as_deref(),
        Some("precious unflushed text"),
        "the recovered draft's text must land in blocks.content on retry"
    );

    // And the draft row is finally cleaned up now that recovery succeeded.
    let drafts_after = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(
        drafts_after.is_empty(),
        "the draft row is deleted once recovery SUCCEEDS"
    );
}

#[tokio::test]
async fn already_flushed_draft_just_gets_deleted() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-B";

    // Create a block row so recovery doesn't skip it
    insert_test_block(&pool, block_id, "some content").await;

    // Insert a draft with a known-old timestamp so that the edit_block op's
    // created_at (Utc::now()) is *guaranteed* to be >.  This avoids a
    // flaky-test window where both calls land on the same clock tick.
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("some content")
        .bind(FAR_PAST)
        .execute(&pool)
        .await
        .unwrap();

    // Simulate that the flush already happened: write an edit_block op
    // whose created_at (Utc::now()) is well after the draft's updated_at.
    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(block_id),
        to_text: "some content".to_owned(),
        prev_edit: None,
        prior_text: None,
    });
    append_local_op(&pool, device_id, op).await.unwrap();

    // Count ops before recovery
    let before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert!(report.drafts_recovered.is_empty());
    assert_eq!(report.drafts_already_flushed, 1);

    // No new op should have been created
    let after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);

    // Draft row should be deleted
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(drafts.is_empty());
}

/// a real `edit_block` op at the EXACT same millisecond as
/// the draft's `updated_at`, but with DIFFERENT content, must NOT be
/// clobbered by recovery. `op_log.created_at` and `block_drafts.updated_at`
/// are both INTEGER ms from `now_ms()`, so same-ms collisions are real. The
/// old strict `created_at > updated_at` missed the same-ms edit → recovery
/// re-applied the (older) draft content over the newer edit. The fix counts
/// a same-ms op as superseding when its content differs from the draft, so
/// the draft is classified "already flushed" and the newer edit survives.
#[tokio::test]
async fn same_ms_real_edit_is_not_clobbered_by_recovery() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-sm";
    const TS: i64 = 1_700_000_000_000;

    insert_test_block(&pool, block_id, "old content").await;

    // A genuine, newer edit landed at exactly TS with content that DIFFERS
    // from the draft below.
    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(block_id),
        to_text: "newer real edit".to_owned(),
        prev_edit: None,
        prior_text: None,
    });
    append_local_op_at(&pool, device_id, op, TS).await.unwrap();

    // The crashed draft has updated_at == TS (same ms) with stale content.
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("stale draft content")
        .bind(TS)
        .execute(&pool)
        .await
        .unwrap();

    let before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    // The draft must be treated as already flushed — NOT recovered.
    assert!(
        report.drafts_recovered.is_empty(),
        "same-ms real edit must not trigger draft recovery; report={report:?}"
    );
    assert_eq!(report.drafts_already_flushed, 1);

    // No synthetic op appended → the newer edit content is preserved.
    let after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        before, after,
        "no synthetic clobbering op should be created"
    );

    // blocks.content must still reflect the pre-recovery value ("old content"),
    // not the stale draft. Recovery classified the draft as already-flushed and
    // must not have written anything to blocks.
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("old content"),
        "recovery must not have clobbered the block with stale draft content"
    );
}

/// a BACKWARD wall-clock step must not resurrect a stale
/// draft over a newer flushed edit.
///
/// Reproduces the bug: the user saved a draft, then a superseding flush op was
/// appended — but between the two, the system clock stepped BACKWARD (NTP /
/// manual correction), so the flush op's `created_at` is LESS than the draft's
/// `updated_at`. The old wall-clock comparator (`op.created_at > draft.updated_at`)
/// then counted 0 superseding ops and re-applied the OLDER draft, clobbering
/// the newer edit. The monotonic anchor (`op.seq > draft_anchor_seq`) is
/// immune: the flush op's `seq` is strictly greater than the draft's anchor
/// seq regardless of the clock, so the draft is correctly classified as
/// already-flushed and the newer edit survives.
#[tokio::test]
async fn backward_clock_step_does_not_resurrect_stale_draft_1256() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1256";
    let block_id = "block-1256";

    insert_test_block(&pool, block_id, "old content").await;

    // 1. The user saved a draft. Its anchor captures the op-log high-water at
    //    save time (MAX(seq) on this device == 0, since op_log is empty).
    save_draft(&pool, device_id, block_id, "stale draft content", None)
        .await
        .unwrap();
    let draft = agaric_engine::draft::get_draft(&pool, block_id)
        .await
        .unwrap()
        .expect("draft exists");
    assert_eq!(
        draft.draft_anchor_seq, 0,
        "anchor must capture the empty-op-log high-water"
    );
    assert_eq!(draft.draft_anchor_device.as_deref(), Some(device_id));

    // 2. A superseding flush/edit op lands AFTER the draft (seq 1 > anchor 0),
    //    but the clock stepped BACKWARD: the op's created_at is LESS than the
    //    draft's updated_at. This is the exact window the old comparator missed.
    let backward_ts = draft.updated_at - 100_000; // 100s in the past
    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(block_id),
        to_text: "newer flushed edit".to_owned(),
        prev_edit: None,
        prior_text: None,
    });
    let record = append_local_op_at(&pool, device_id, op, backward_ts)
        .await
        .unwrap();
    assert!(
        record.seq > draft.draft_anchor_seq,
        "the flush op's seq ({}) must exceed the draft anchor ({})",
        record.seq,
        draft.draft_anchor_seq
    );
    assert!(
        record.created_at < draft.updated_at,
        "test setup: flush op's created_at ({}) must be BEFORE the draft's \
         updated_at ({}) to model the backward clock step",
        record.created_at,
        draft.updated_at
    );

    let before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    // The draft must be classified as already-flushed — NOT recovered.
    assert!(
        report.drafts_recovered.is_empty(),
        "monotonic anchor must treat the seq>anchor flush as superseding even \
         under a backward clock step; report={report:?}"
    );
    assert_eq!(report.drafts_already_flushed, 1);

    // No synthetic clobbering op was appended.
    let after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        before, after,
        "no synthetic op should clobber the newer edit"
    );
}

/// #1256 control: a genuinely-unflushed draft (NO op with seq > anchor) is
/// still recovered. Proves the monotonic comparator did not become a blanket
/// "always skip" — it only suppresses recovery when a strictly-newer op exists.
#[tokio::test]
async fn unflushed_draft_with_no_newer_seq_is_still_recovered_1256() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1256c";
    let block_id = "block-1256c";

    insert_test_block(&pool, block_id, "old content").await;

    // Seed a PRIOR op so the anchor is non-zero (anchor == 1). The draft is
    // typed against that op's view; nothing newer follows.
    let prior = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id(block_id),
        block_type: "content".into(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "created".into(),
    });
    let prior_rec = append_local_op(&pool, device_id, prior).await.unwrap();

    save_draft(
        &pool,
        device_id,
        block_id,
        "genuinely unflushed content",
        None,
    )
    .await
    .unwrap();
    let draft = agaric_engine::draft::get_draft(&pool, block_id)
        .await
        .unwrap()
        .expect("draft exists");
    assert_eq!(
        draft.draft_anchor_seq, prior_rec.seq,
        "anchor must capture the prior op's seq"
    );

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    // No op with seq > anchor exists → the draft is recovered.
    assert_eq!(report.drafts_recovered, vec![block_id.to_owned()]);
    assert_eq!(report.drafts_already_flushed, 0);

    // The recovered content is now reflected in blocks.content.
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("genuinely unflushed content"));
}

/// The log's ops are gone after a compaction, so the draft's anchor is 0, and
/// the next sync brings this device's own old ops back from a peer. The user
/// wrote none of them after the draft.
#[tokio::test]
async fn an_unflushed_draft_outlives_its_devices_own_ops_coming_back_from_a_peer() {
    let (pool, _dir) = test_pool().await;
    let (peer, _peer_dir) = test_pool().await;
    let device_id = "dev-returned";
    let block_id = "block-returned";
    insert_test_block(&pool, block_id, "created").await;
    save_draft(&pool, device_id, block_id, "created, and typed since", None)
        .await
        .unwrap();
    let created = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id(block_id),
        block_type: "content".into(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "created".into(),
    });
    let returned = append_local_op(&peer, device_id, created).await.unwrap();
    agaric_engine::dag::ingest_replicated_record(&pool, &returned, "user")
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered, vec![block_id.to_owned()]);
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("created, and typed since"));
}

// === 2. Empty / no-op cases ===

#[tokio::test]
async fn recovery_with_no_drafts_returns_empty_report() {
    let (pool, _dir) = test_pool().await;

    let report = recover_at_boot_test(&pool, "dev-1").await.unwrap();

    assert!(report.drafts_recovered.is_empty());
    assert_eq!(report.drafts_already_flushed, 0);
    assert!(report.draft_errors.is_empty());
}

// `recovery_when_op_log_is_empty_draft_for_never_created_block` was deleted
// In / migration 0038: `block_drafts.block_id` now has a FK to
// `blocks(id) ON DELETE CASCADE`, so the "draft exists for a block id with
// no `blocks` row" precondition is schema-impossible. The recovery
// orphan-skip code path remains load-bearing for the *soft-deleted* branch
// — covered by `draft_for_soft_deleted_block_is_skipped_and_cleaned_up`
// below — and the FK invariant itself is asserted by
// `commands::drafts::draft_recovery_check_tests::cannot_save_draft_for_nonexistent_block`.

// === 3. prev_edit linkage ===

#[tokio::test]
async fn recovered_draft_uses_prev_edit_from_existing_op() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-C";

    // Create a block row so recovery doesn't skip it
    insert_test_block(&pool, block_id, "initial").await;

    // Create a block first (this will be the prev_edit reference)
    let create_op = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id(block_id),
        block_type: "content".to_owned(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "initial".to_owned(),
    });
    let create_record = append_local_op(&pool, device_id, create_op).await.unwrap();

    // Now save a draft (simulating that the user edited but the app crashed
    // before flushing). #1256: the draft is typed AFTER the create op, so
    // `save_draft` captures the post-create op-log high-water as the anchor —
    // the create op is the draft's BASELINE (seq <= anchor), not a superseding
    // flush. The monotonic comparator therefore finds no op with seq > anchor
    // and recovers the draft. (Previously this used a direct FAR_FUTURE INSERT
    // to beat the wall-clock comparator; the anchor makes that unnecessary.)
    save_draft(&pool, device_id, block_id, "edited content", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered, vec![block_id]);

    // The synthetic edit_block should reference the create op as prev_edit
    let bid_upper = block_id.to_ascii_uppercase();
    let row: String = sqlx::query_scalar!(
        "SELECT payload FROM op_log \
         WHERE op_type = 'edit_block' \
         AND json_extract(payload, '$.block_id') = ?",
        bid_upper
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let payload: serde_json::Value = serde_json::from_str(&row).unwrap();
    let prev_edit = payload["prev_edit"].as_array().unwrap();
    assert_eq!(prev_edit[0].as_str().unwrap(), device_id);
    assert_eq!(prev_edit[1].as_i64().unwrap(), create_record.seq);
}

#[tokio::test]
async fn prev_edit_uses_latest_op_when_both_create_and_edit_exist() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-D";

    // Create a block row so recovery doesn't skip it
    insert_test_block(&pool, block_id, "initial").await;

    // 1. create_block (seq 1)
    let create_op = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id(block_id),
        block_type: "content".to_owned(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "initial".to_owned(),
    });
    append_local_op(&pool, device_id, create_op).await.unwrap();

    // 2. edit_block (seq 2) — this should be the prev_edit
    let edit_op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(block_id),
        to_text: "v2".to_owned(),
        prev_edit: Some((device_id.to_owned(), 1)),
        prior_text: None,
    });
    let edit_record = append_local_op(&pool, device_id, edit_op).await.unwrap();

    // 3. Draft (unflushed). #1256: saved AFTER create(seq 1) + edit(seq 2), so
    // the anchor captures high-water 2 — both prior ops are the draft's
    // baseline (seq <= anchor) and neither supersedes it; the draft recovers.
    save_draft(&pool, device_id, block_id, "v3 unflushed", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered, vec![block_id]);

    // The synthetic op should reference the edit_block (seq 2), not create_block (seq 1)
    let bid_upper = block_id.to_ascii_uppercase();
    let row: String = sqlx::query_scalar!(
        "SELECT payload FROM op_log \
         WHERE op_type = 'edit_block' \
         AND json_extract(payload, '$.block_id') = ? \
         ORDER BY seq DESC LIMIT 1",
        bid_upper
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let payload: serde_json::Value = serde_json::from_str(&row).unwrap();
    let prev_edit = payload["prev_edit"].as_array().unwrap();
    assert_eq!(prev_edit[0].as_str().unwrap(), device_id);
    assert_eq!(prev_edit[1].as_i64().unwrap(), edit_record.seq);
}

// === 4. Multiple drafts ===

#[tokio::test]
async fn recovery_with_multiple_unflushed_drafts() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // Create 3 unflushed drafts for different blocks (with block rows)
    for i in 1..=3 {
        let bid = format!("block-{i}");
        insert_test_block(&pool, &bid, &format!("old-{i}")).await;
        save_draft(&pool, device_id, &bid, &format!("content-{i}"), None)
            .await
            .unwrap();
    }

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered.len(), 3);
    assert_eq!(report.drafts_already_flushed, 0);
    assert!(report.draft_errors.is_empty());

    // All 3 synthetic ops should be in the op_log
    let count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count, 3);

    // All drafts should be deleted
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(drafts.is_empty());
}

#[tokio::test]
async fn recovery_with_mixed_flushed_and_unflushed_drafts() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // Block rows for both drafts
    insert_test_block(&pool, "block-unflushed", "old unflushed").await;
    insert_test_block(&pool, "block-flushed", "flushed content").await;

    // Draft 1: unflushed (current timestamp — will be after any ops)
    save_draft(
        &pool,
        device_id,
        "block-unflushed",
        "unflushed content",
        None,
    )
    .await
    .unwrap();

    // Draft 2: already flushed (old timestamp + existing op)
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind("block-flushed")
        .bind("flushed content")
        .bind(FAR_PAST)
        .execute(&pool)
        .await
        .unwrap();
    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id("block-flushed"),
        to_text: "flushed content".to_owned(),
        prev_edit: None,
        prior_text: None,
    });
    append_local_op(&pool, device_id, op).await.unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered.len(), 1);
    assert!(
        report
            .drafts_recovered
            .contains(&"block-unflushed".to_owned())
    );
    assert_eq!(report.drafts_already_flushed, 1);

    // All drafts should be deleted
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(drafts.is_empty());
}

// === 5. Idempotency ===

#[tokio::test]
async fn recovery_idempotency_second_run_is_noop() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    insert_test_block(&pool, "block-X", "old X").await;
    save_draft(&pool, device_id, "block-X", "unflushed", None)
        .await
        .unwrap();

    // First recovery
    let r1 = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(r1.drafts_recovered.len(), 1);

    // Second recovery — everything was already cleaned up
    let r2 = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert!(r2.drafts_recovered.is_empty());
    assert_eq!(r2.drafts_already_flushed, 0);
    assert!(r2.draft_errors.is_empty());
}

/// The production `recover_at_boot` enforces a once-per-process
/// contract via a static `AtomicBool`. Calling it twice without
/// resetting the guard must return `AppError::InvalidOperation` BEFORE
/// touching the pool, NOT silently complete with an empty-batch report.
///
/// Note: this test calls the production `recover_at_boot` directly
/// (not the `recover_at_boot_test` wrapper) to exercise the unguarded
/// path, then resets the guard at the end so neighbouring tests are
/// not perturbed.
#[tokio::test]
async fn recover_at_boot_returns_err_on_second_call_without_reset() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // Reset BEFORE — neighbour tests may have left the guard tripped.
    super::boot::reset_recovery_guard();

    let materializer = Materializer::new(pool.clone());
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();

    // First call: succeeds.
    let r1 = recover_at_boot(&pool, device_id, &materializer, &registry).await;
    assert!(r1.is_ok(), "first call must succeed; got {r1:?}");

    // Second call without reset: must return InvalidOperation.
    let r2 = recover_at_boot(&pool, device_id, &materializer, &registry).await;
    match r2 {
        Err(AppError::InvalidOperation(msg)) => {
            assert!(
                msg.contains("more than once"),
                "error must reference the once-per-process contract; got {msg:?}",
            );
        }
        other => panic!("expected InvalidOperation, got {other:?}"),
    }

    materializer.shutdown();

    // Reset AFTER so this test does not perturb the global state for
    // any test that runs in the same process (under cargo test, not
    // nextest).
    super::boot::reset_recovery_guard();
}

// === 6. Report accuracy ===

#[tokio::test]
async fn recovery_report_counts_are_accurate() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // 3 unflushed drafts (with block rows)
    for i in 0..3 {
        let bid = format!("unfl-{i}");
        insert_test_block(&pool, &bid, &format!("old-{i}")).await;
        save_draft(&pool, device_id, &bid, &format!("c-{i}"), None)
            .await
            .unwrap();
    }

    // 2 already-flushed drafts (with block rows)
    for i in 0..2 {
        let bid = format!("fl-{i}");
        insert_test_block(&pool, &bid, "x").await;
        sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
            .bind(&bid)
            .bind("x")
            .bind(FAR_PAST)
            .execute(&pool)
            .await
            .unwrap();
        let op = OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(&bid),
            to_text: "x".to_owned(),
            prev_edit: None,
            prior_text: None,
        });
        append_local_op(&pool, device_id, op).await.unwrap();
    }

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered.len(), 3);
    assert_eq!(report.drafts_already_flushed, 2);
    assert!(report.draft_errors.is_empty());
}

// === 7. find_prev_edit unit tests ===

#[tokio::test]
async fn find_prev_edit_returns_none_when_no_ops_exist() {
    let (pool, _dir) = test_pool().await;

    let result = find_prev_edit(&pool, "nonexistent-block", "dev-1")
        .await
        .unwrap();
    assert!(result.is_none());
}

#[tokio::test]
async fn find_prev_edit_returns_most_recent_op_not_first() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-E";

    // Op 1: create_block
    append_local_op(
        &pool,
        device_id,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "v1".to_owned(),
        }),
    )
    .await
    .unwrap();

    // Op 2: edit_block — this is the most recent and should be returned
    let r2 = append_local_op(
        &pool,
        device_id,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "v2".to_owned(),
            prev_edit: Some((device_id.to_owned(), 1)),
            prior_text: None,
        }),
    )
    .await
    .unwrap();

    let result = find_prev_edit(&pool, block_id, device_id).await.unwrap();

    let (dev, seq) = result.expect("should find a prev_edit");
    assert_eq!(dev, device_id);
    assert_eq!(seq, r2.seq);
}

// -- error-path coverage -----------------------------------------------

/// Exercises the defensive error handling inside the draft-recovery loop by
/// dropping the `op_log` table so `recover_single_draft` fails on its first
/// SELECT. This covers the `Err(e)` match arm.
///
/// On a FAILED recovery the loop must NOT attempt `delete_draft` — the
/// draft is the only surviving copy of the user's text. We deliberately do
/// NOT install a delete-blocking trigger here: the only thing that can keep
/// the `block_drafts` row alive is the fix skipping the delete on `Err`. So
/// this test asserts both a single recover error (NOT two) and the survival
/// of the row, either of which would break under the old
/// unconditional-delete behaviour.
#[tokio::test]
async fn recover_at_boot_records_errors_when_draft_processing_fails() {
    let (pool, _dir) = test_pool().await;
    let device_id = "test-device";

    // Insert a block + draft so the recovery loop has something to iterate.
    insert_test_block(&pool, "BLOCK000000000000000000001", "content").await;
    save_draft(
        &pool,
        device_id,
        "BLOCK000000000000000000001",
        "content",
        None,
    )
    .await
    .unwrap();

    // Drop op_log → recover_single_draft's SELECT query fails.
    sqlx::query("DROP TABLE op_log")
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    // Single draft row → the loop iterates once. `recover_single_draft` fails
    // (op_log SELECT errors), and the delete is now SKIPPED, so there
    // is exactly ONE draft error (the recover), not two. Under the old
    // unconditional-delete behaviour this was 2.
    assert_eq!(
        report.draft_errors.len(),
        1,
        "expected exactly 1 draft error (recover only; delete skipped on Err), got: {:?}",
        report.draft_errors
    );
    assert_eq!(
        report.replay_errors.len(),
        1,
        "dropping op_log before recovery causes replay to error too: {:?}",
        report.replay_errors
    );
    assert!(
        report.drafts_recovered.is_empty(),
        "no drafts should be recovered when op_log is missing"
    );

    // The draft row must SURVIVE the failed recovery so the next boot
    // can retry it.
    let surviving: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        surviving, 1,
        "the draft row must survive a failed recovery (not be deleted)"
    );
}

// === 8. blocks.content consistency after recovery ===

#[tokio::test]
async fn recovery_updates_blocks_content_for_unflushed_draft() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-content-1";

    // Create a block with initial content
    insert_test_block(&pool, block_id, "old content").await;

    // Create an unflushed draft with new content (far-future timestamp
    // so it won't be classified as already-flushed).
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("recovered content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(report.drafts_recovered, vec![block_id]);

    // Verify blocks.content was updated to the draft's content
    let row: String = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", block_id)
        .fetch_one(&pool)
        .await
        .unwrap()
        .unwrap_or_default();
    assert_eq!(
        row, "recovered content",
        "blocks.content must equal the recovered draft content, not the old value"
    );
}

#[tokio::test]
async fn recovery_updates_blocks_content_for_multiple_drafts() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    for i in 1..=3 {
        let bid = format!("block-multi-{i}");
        insert_test_block(&pool, &bid, &format!("old-{i}")).await;
        sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
            .bind(&bid)
            .bind(format!("new-{i}"))
            .bind(FAR_FUTURE)
            .execute(&pool)
            .await
            .unwrap();
    }

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(report.drafts_recovered.len(), 3);

    for i in 1..=3 {
        let bid = format!("block-multi-{i}");
        let row: String = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", bid)
            .fetch_one(&pool)
            .await
            .unwrap()
            .unwrap_or_default();
        assert_eq!(
            row,
            format!("new-{i}"),
            "blocks.content for {bid} must be updated"
        );
    }
}

#[tokio::test]
async fn recovery_leaves_blocks_content_unchanged_for_already_flushed_draft() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-flushed-content";

    insert_test_block(&pool, block_id, "current content").await;

    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("stale draft")
        .bind(FAR_PAST)
        .execute(&pool)
        .await
        .unwrap();

    let op = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(block_id),
        to_text: "current content".to_owned(),
        prev_edit: None,
        prior_text: None,
    });
    append_local_op(&pool, device_id, op).await.unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(report.drafts_already_flushed, 1);

    let row: String = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", block_id)
        .fetch_one(&pool)
        .await
        .unwrap()
        .unwrap_or_default();
    assert_eq!(
        row, "current content",
        "already-flushed drafts must not overwrite blocks.content"
    );
}

// === 9. Edge cases: soft-deleted and orphaned blocks ===

#[tokio::test]
async fn draft_for_soft_deleted_block_is_skipped_and_cleaned_up() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-soft-deleted";

    insert_test_block(&pool, block_id, "original").await;
    sqlx::query("UPDATE blocks SET deleted_at = 1704067200000 WHERE id = ?")
        .bind(block_id)
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("orphaned draft content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert!(
        report.drafts_recovered.is_empty(),
        "draft for soft-deleted block must not be recovered"
    );
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(
        drafts.is_empty(),
        "draft row must be deleted even for soft-deleted blocks"
    );

    let op_count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(op_count, 0, "no synthetic op for soft-deleted block");
}

// `draft_for_nonexistent_block_is_skipped_and_cleaned_up` was deleted in
// migration 0038 — the FK `block_drafts.block_id REFERENCES blocks(id)
// ON DELETE CASCADE` prevents any orphan-draft state from being staged.
// See note above `recovery_when_op_log_is_empty_draft_for_never_created_block`
// (deleted at the same time) for the full rationale.

// === 9b. Edge cases: parent chain validation ===

#[tokio::test]
async fn draft_with_deleted_parent_is_skipped() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // Create parent block, then a child block parented to it
    insert_test_block(&pool, "PARENT01", "parent content").await;
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', ?, ?, 0)",
    )
    .bind("CHILD01")
    .bind("child content")
    .bind("PARENT01")
    .execute(&pool)
    .await
    .unwrap();

    // Soft-delete the parent
    sqlx::query("UPDATE blocks SET deleted_at = 1704067200000 WHERE id = ?")
        .bind("PARENT01")
        .execute(&pool)
        .await
        .unwrap();

    // Create an unflushed draft for the child
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind("CHILD01")
        .bind("orphaned child draft")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert!(
        report.drafts_recovered.is_empty(),
        "draft for block with deleted parent must not be recovered"
    );
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    assert!(
        drafts.is_empty(),
        "draft row must be deleted even when parent is deleted"
    );
}

#[tokio::test]
async fn draft_with_null_parent_is_recovered() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // insert_test_block creates a block with NULL parent_id
    insert_test_block(&pool, "ROOT01", "root content").await;

    // Create an unflushed draft (FAR_FUTURE ensures no matching op)
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind("ROOT01")
        .bind("updated root content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(
        report.drafts_recovered.len(),
        1,
        "draft with NULL parent must be recovered"
    );
    assert!(
        report.drafts_recovered.contains(&"ROOT01".to_string()),
        "recovered draft must be for ROOT01"
    );
}

#[tokio::test]
async fn draft_with_valid_parent_is_recovered() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";

    // Create parent and child, parent is NOT deleted
    insert_test_block(&pool, "PARENT02", "parent content").await;
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', ?, ?, 0)",
    )
    .bind("CHILD02")
    .bind("child content")
    .bind("PARENT02")
    .execute(&pool)
    .await
    .unwrap();

    // Create an unflushed draft for the child
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind("CHILD02")
        .bind("updated child content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(
        report.drafts_recovered.len(),
        1,
        "draft with valid (non-deleted) parent must be recovered"
    );
    assert!(
        report.drafts_recovered.contains(&"CHILD02".to_string()),
        "recovered draft must be for CHILD02"
    );
}

// === 9c. #29 / #4638: block_id shape is validated in every build ===

#[tokio::test]
async fn find_prev_edit_rejects_like_wildcard_block_id() {
    let (pool, _dir) = test_pool().await;
    let result = find_prev_edit(&pool, "block%id", "dev-1").await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "a malformed block_id must be Err(Validation), got: {result:?}"
    );
}

/// The same shape check on the draft path, pinned at its own site. A
/// `create_block` op for the malformed id makes the supersession COUNT
/// positive, so without the check `recover_single_draft` answers `Ok(false)`
/// and `recover_at_boot` deletes the draft as already flushed. It must
/// surface as `Err` so the boot loop records it in `draft_errors` and keeps
/// the row.
#[tokio::test]
async fn recover_single_draft_rejects_malformed_block_id_4638() {
    use std::collections::HashSet;

    let (pool, _dir) = test_pool().await;
    let device_id = "dev-4638";
    let block_id = "BLOCK%ID";

    insert_test_block(&pool, block_id, "old content").await;
    append_local_op(
        &pool,
        device_id,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "old content".to_owned(),
        }),
    )
    .await
    .unwrap();
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind("draft content")
        .bind(FAR_FUTURE)
        .execute(&pool)
        .await
        .unwrap();
    let drafts = agaric_engine::draft::get_all_drafts(&pool).await.unwrap();
    let draft = drafts.into_iter().next().expect("one draft");

    let materializer = Materializer::new(pool.clone());
    let mut existing_block_ids = HashSet::new();
    existing_block_ids.insert(block_id.to_string());

    let result = super::draft_recovery::recover_single_draft(
        &pool,
        device_id,
        &materializer,
        &draft,
        &existing_block_ids,
    )
    .await;
    materializer.shutdown();

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "a malformed draft block_id must be Err(Validation), got: {result:?}"
    );
    let edits: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) as "n!: i64" FROM op_log WHERE op_type = 'edit_block'"#
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        edits, 0,
        "no synthetic op may be appended for a malformed block_id"
    );
}

#[tokio::test]
async fn find_prev_edit_accepts_normal_ulid_block_id() {
    let (pool, _dir) = test_pool().await;
    // A normal alphanumeric ULID-like ID should not panic
    let result = find_prev_edit(&pool, "01ARZ3NDEKTSV4RRFFQ69G5FAV", "dev-1").await;
    assert!(result.is_ok(), "normal ULID block_id should be accepted");
}

// === 10. find_prev_edit: DAG-based head resolution ===

/// When `get_block_edit_heads` returns empty but a `create_block` exists,
/// `find_prev_edit` falls back to the `create_block` as the edit chain root.
#[tokio::test]
async fn find_prev_edit_falls_back_to_create_block_when_no_edit_heads() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-create-only";

    // Only a create_block, no edit_block — get_block_edit_heads returns [].
    let create_record = append_local_op(
        &pool,
        device_id,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "initial".to_owned(),
        }),
    )
    .await
    .unwrap();

    let result = find_prev_edit(&pool, block_id, device_id).await.unwrap();
    let (dev, seq) = result.expect("should fall back to create_block");
    assert_eq!(dev, device_id);
    assert_eq!(seq, create_record.seq);
}

/// Single `edit_block` head from one device — the DAG returns exactly one
/// head and `find_prev_edit` uses it directly.
#[tokio::test]
async fn find_prev_edit_returns_single_dag_head() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-1";
    let block_id = "block-single-head";

    // create_block (seq 1) + edit_block (seq 2) from same device.
    // get_block_edit_heads returns [(dev-1, 2)].
    append_local_op(
        &pool,
        device_id,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "v1".to_owned(),
        }),
    )
    .await
    .unwrap();

    let edit_record = append_local_op(
        &pool,
        device_id,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "v2".to_owned(),
            prev_edit: Some((device_id.to_owned(), 1)),
            prior_text: None,
        }),
    )
    .await
    .unwrap();

    let result = find_prev_edit(&pool, block_id, device_id).await.unwrap();
    let (dev, seq) = result.expect("should return the single DAG head");
    assert_eq!(dev, device_id);
    assert_eq!(seq, edit_record.seq);
}

/// ## Multi-head DAG resolution
///
/// When multiple devices have divergent `edit_block` heads,
/// `find_prev_edit` prefers the **local** device's head for crash
/// recovery. This avoids clock-skew issues where the old
/// `ORDER BY created_at DESC` approach would pick whichever device
/// had the furthest-ahead clock.
///
/// The sync orchestrator (when built later in Phase 4) will handle
/// merging divergent heads across devices.
#[tokio::test]
async fn find_prev_edit_prefers_local_device_head_when_multiple_heads_exist() {
    let (pool, _dir) = test_pool().await;
    let dev_a = "device-A";
    let dev_b = "device-B";
    let block_id = "block-multi-dev";

    // Create the block row (needed so the block_id exists)
    insert_test_block(&pool, block_id, "initial").await;

    // Device A: create_block at T=12:00 (earliest)
    append_local_op_at(
        &pool,
        dev_a,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "initial".to_owned(),
        }),
        1_736_942_400_000,
    )
    .await
    .unwrap();

    // Device A: edit_block at T=12:01
    let a_edit = append_local_op_at(
        &pool,
        dev_a,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "edit from A".to_owned(),
            prev_edit: Some((dev_a.to_owned(), 1)),
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await
    .unwrap();

    // Device B: edit_block at T=12:02 (later timestamp, but DAG resolution
    // should prefer local device, not latest timestamp)
    let b_edit = append_local_op_at(
        &pool,
        dev_b,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "edit from B".to_owned(),
            prev_edit: Some((dev_a.to_owned(), 1)),
            prior_text: None,
        }),
        1_736_942_520_000,
    )
    .await
    .unwrap();

    // When local device is device-A, should prefer A's head
    let result = find_prev_edit(&pool, block_id, dev_a).await.unwrap();
    let (dev, seq) = result.expect("should find a prev_edit");
    assert_eq!(
        dev, dev_a,
        "should prefer local device A's head, not B's (despite B having later timestamp)"
    );
    assert_eq!(seq, a_edit.seq, "should return device A's edit seq");

    // When local device is device-B, should prefer B's head
    let result = find_prev_edit(&pool, block_id, dev_b).await.unwrap();
    let (dev, seq) = result.expect("should find a prev_edit");
    assert_eq!(
        dev, dev_b,
        "should prefer local device B's head when B is the local device"
    );
    assert_eq!(seq, b_edit.seq, "should return device B's edit seq");
}

/// When there is NO local-device head among a multi-device
/// frontier, the tie-break must be deterministic — `max` on the full
/// `(device_id, seq)` key — rather than the old causally-meaningless
/// `max(seq)`. This branch does not occur during normal local crash
/// recovery (the local device owns a head whenever it has a draft to
/// recover); it is a defensive DAG-frontier heuristic, so we assert
/// reproducibility, not causal correctness.
#[tokio::test]
async fn find_prev_edit_multi_head_no_local_tiebreak_is_deterministic() {
    let (pool, _dir) = test_pool().await;
    let dev_a = "device-A";
    let dev_b = "device-B";
    let dev_c = "device-C"; // local device, NOT among the heads
    let block_id = "block-no-local-head";

    insert_test_block(&pool, block_id, "initial").await;

    // Shared create root.
    append_local_op_at(
        &pool,
        dev_a,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(block_id),
            block_type: "content".to_owned(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "initial".to_owned(),
        }),
        1_736_942_400_000,
    )
    .await
    .unwrap();

    // Device A head: HIGHER per-device seq but lexically-smaller device.
    // The old `max(seq)` would have picked A; the deterministic
    // `(device_id, seq)` key picks B.
    let _a_edit = append_local_op_at(
        &pool,
        dev_a,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "edit from A".to_owned(),
            prev_edit: Some((dev_a.to_owned(), 1)),
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await
    .unwrap();

    // Device B head.
    let b_edit = append_local_op_at(
        &pool,
        dev_b,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(block_id),
            to_text: "edit from B".to_owned(),
            prev_edit: Some((dev_a.to_owned(), 1)),
            prior_text: None,
        }),
        1_736_942_520_000,
    )
    .await
    .unwrap();

    // Local device is C (no head): tie-break must be deterministic and
    // stable across calls — the `(device_id, seq)`-max is device B.
    let first = find_prev_edit(&pool, block_id, dev_c).await.unwrap();
    let second = find_prev_edit(&pool, block_id, dev_c).await.unwrap();
    assert_eq!(
        first, second,
        "no-local-head tie-break must be deterministic across calls"
    );
    let (dev, seq) = first.expect("should still resolve a head");
    assert_eq!(
        dev, dev_b,
        "deterministic (device_id, seq) tie-break must pick device B (lexically greatest)"
    );
    assert_eq!(seq, b_edit.seq, "should return device B's edit seq");
}

// === cache refresh after draft recovery ===

/// Regression test for after `recover_at_boot` rewrites a block's
/// `content` via a synthetic edit_block op, the FTS index still holds the
/// pre-recovery text (because the materializer isn't created yet when
/// recovery runs). `refresh_caches_for_recovered_drafts` must update the
/// FTS entries for every recovered block and block until the background
/// queue drains, so callers never observe the stale text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refresh_caches_for_recovered_drafts_updates_fts_for_recovered_blocks() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;
    use agaric_store::pagination::PageRequest;

    let (pool, _dir) = test_pool().await;
    let device_id = "test-device";
    let block_id = "BLOCK000000000000000000023";

    // Seed: block exists with the original content already indexed by FTS
    // (simulating a real device where recent ops were indexed before the
    // crash).
    insert_test_block(&pool, block_id, "original pre-crash text").await;
    agaric_store::fts::update_fts_for_block(&pool, block_id)
        .await
        .unwrap();

    // User typed a draft that never flushed (distinctive marker word the
    // post-recovery FTS must contain and the pre-recovery index must not).
    save_draft(&pool, device_id, block_id, "draft pineapple content", None)
        .await
        .unwrap();

    // Sanity: pre-recovery the new marker is not in the index.
    let page = PageRequest::new(None, Some(10)).unwrap();
    let stale_hits = agaric_store::fts::search_fts(
        &pool,
        "pineapple",
        &page,
        None,
        None,
        &agaric_store::search_types::SearchScope::AllSpaces,
        &[],
        &[],
        None,
        &agaric_store::fts::metadata_filter::MetadataPredicates::default(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        stale_hits.items.len(),
        0,
        "pre-recovery FTS must not contain the draft marker yet",
    );

    // Run recovery — appends synthetic edit_block, updates blocks.content,
    // but (by design, see the materializer note in draft_recovery.rs) does NOT update
    // FTS. So at this point the FTS index is stale.
    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(
        report.drafts_recovered,
        vec![block_id.to_owned()],
        "draft should have been recovered",
    );

    // Confirm the stale window exists before the fix kicks in.
    let stale_after_recovery = agaric_store::fts::search_fts(
        &pool,
        "pineapple",
        &page,
        None,
        None,
        &agaric_store::search_types::SearchScope::AllSpaces,
        &[],
        &[],
        None,
        &agaric_store::fts::metadata_filter::MetadataPredicates::default(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        stale_after_recovery.items.len(),
        0,
        "without cache refresh, FTS still reflects pre-recovery content",
    );

    // The fix: create the materializer and refresh caches for the
    // recovered blocks. When this returns, the FTS index must be current.
    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &report.drafts_recovered)
        .await
        .unwrap();

    let fresh_hits = agaric_store::fts::search_fts(
        &pool,
        "pineapple",
        &page,
        None,
        None,
        &agaric_store::search_types::SearchScope::AllSpaces,
        &[],
        &[],
        None,
        &agaric_store::fts::metadata_filter::MetadataPredicates::default(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        fresh_hits.items.len(),
        1,
        "after refresh_caches_for_recovered_drafts, FTS must contain the recovered draft content \
         (no stale-cache window)",
    );
    assert_eq!(
        fresh_hits.items[0].id, block_id,
        "FTS hit should point at the recovered block",
    );
}

/// A recovered draft of a block-ref target re-strips the block
/// that references it, which indexes the target's first line.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refresh_caches_for_recovered_drafts_re_strips_a_block_refs_referrer_6277() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;

    let (pool, _dir) = test_pool().await;
    let device_id = "test-device";
    let target = "BLOCK000000000000000000061";
    let referrer = "BLOCK000000000000000000062";
    insert_test_block(&pool, target, "old title").await;
    insert_test_block(&pool, referrer, &format!("see (({target}))")).await;
    agaric_store::cache::reindex_block_links(&pool, referrer)
        .await
        .unwrap();
    agaric_store::fts::update_fts_for_block(&pool, referrer)
        .await
        .unwrap();
    save_draft(&pool, device_id, target, "pineapple title", None)
        .await
        .unwrap();
    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    assert_eq!(report.drafts_recovered, vec![target.to_owned()], "seed");

    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &report.drafts_recovered)
        .await
        .unwrap();

    let stripped: String = sqlx::query_scalar("SELECT stripped FROM fts_blocks WHERE block_id = ?")
        .bind(referrer)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stripped, "see pineapple title");
}

/// `refresh_caches_for_recovered_drafts` on an empty list must be a
/// cheap no-op — it must not block waiting on a barrier the materializer
/// never processes (which would deadlock boot when no drafts were
/// recovered, the common case).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refresh_caches_for_recovered_drafts_is_noop_when_list_empty() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &[])
        .await
        .expect("no-op must not error");
}

// === I-Lifecycle-5: gate tag/page rebuilds on actual block_type ===
//
// `refresh_caches_for_recovered_drafts` previously enqueued
// `RebuildTagsCache + RebuildPagesCache` on every non-empty recovery batch,
// even when no recovered draft touched a `tag` or `page` block. That wastes
// boot-time cycles on a full O(N) scan of `blocks` for the common case
// where the user was editing content blocks. The fix gates the rebuilds on
// a single `json_each` SQL query that checks whether any recovered ID is
// actually a tag/page block.
//
// These tests pin the per-batch background-task counts via `bg_processed`
// (each `flush_background()` adds exactly one barrier task to the count).

/// Helper: insert a block of the given type for use in I-Lifecycle-5
/// tests. Mirrors `insert_test_block` but takes a `block_type`.
async fn insert_typed_test_block(
    pool: &SqlitePool,
    block_id: &str,
    block_type: &str,
    content: &str,
) {
    sqlx::query("INSERT INTO blocks (id, block_type, content, position) VALUES (?, ?, ?, 0)")
        .bind(block_id)
        .bind(block_type)
        .bind(content)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cache_refresh_skips_rebuilds_for_content_only_recovery_i_lifecycle_5() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;
    use std::sync::atomic::Ordering as AtomicOrdering;

    let (pool, _dir) = test_pool().await;
    let block_id = "BLOCK000000000000000000IL5C";

    // A content-only block with an unflushed draft.
    insert_typed_test_block(&pool, block_id, "content", "old content").await;
    save_draft(&pool, "dev-1", block_id, "draft content", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, "dev-1").await.unwrap();
    assert_eq!(report.drafts_recovered, vec![block_id.to_owned()]);

    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &report.drafts_recovered)
        .await
        .unwrap();

    // Per-draft we always enqueue UpdateFtsBlock + ReindexFtsReferences +
    // ReindexBlockLinks (= 3 tasks; the second since #6277 B3). The flush
    // barrier adds 1 more. With the I-Lifecycle-5 gate tripping,
    // RebuildTagsCache + RebuildPagesCache must NOT have been enqueued, so
    // the total processed is exactly 4 — not 6.
    let processed = materializer
        .metrics()
        .bg_processed
        .load(AtomicOrdering::Relaxed);
    assert_eq!(
        processed, 4,
        "content-only recovery must not enqueue RebuildTagsCache or RebuildPagesCache; \
         expected 3 per-block tasks + 1 barrier = 4, got {processed}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cache_refresh_enqueues_rebuilds_when_tag_block_recovered_i_lifecycle_5() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;
    use std::sync::atomic::Ordering as AtomicOrdering;

    let (pool, _dir) = test_pool().await;
    let tag_block_id = "BLOCK000000000000000000IL5T";

    // A tag block with an unflushed draft (e.g. user renamed the tag and
    // the app crashed before the edit_block flushed).
    insert_typed_test_block(&pool, tag_block_id, "tag", "old-tag-name").await;
    save_draft(&pool, "dev-1", tag_block_id, "renamed-tag", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, "dev-1").await.unwrap();
    assert_eq!(report.drafts_recovered, vec![tag_block_id.to_owned()]);

    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &report.drafts_recovered)
        .await
        .unwrap();

    // Expected: UpdateFtsBlock + ReindexFtsReferences + ReindexBlockLinks +
    // RebuildTagsCache + RebuildPagesCache + 1 barrier = 6.
    let processed = materializer
        .metrics()
        .bg_processed
        .load(AtomicOrdering::Relaxed);
    assert_eq!(
        processed, 6,
        "tag-block recovery must enqueue both RebuildTagsCache and RebuildPagesCache; \
         expected 3 per-block tasks + 2 rebuilds + 1 barrier = 6, got {processed}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cache_refresh_enqueues_rebuilds_when_page_block_recovered_i_lifecycle_5() {
    use super::refresh_caches_for_recovered_drafts;
    use agaric_engine::materializer::Materializer;
    use std::sync::atomic::Ordering as AtomicOrdering;

    let (pool, _dir) = test_pool().await;
    let page_block_id = "BLOCK000000000000000000IL5P";

    // A page block with an unflushed draft (e.g. user renamed the page
    // and the app crashed before the edit_block flushed).
    insert_typed_test_block(&pool, page_block_id, "page", "Old Page Title").await;
    save_draft(&pool, "dev-1", page_block_id, "Renamed Page Title", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, "dev-1").await.unwrap();
    assert_eq!(report.drafts_recovered, vec![page_block_id.to_owned()]);

    let materializer = Materializer::new(pool.clone());
    refresh_caches_for_recovered_drafts(&pool, &materializer, &report.drafts_recovered)
        .await
        .unwrap();

    // Expected: UpdateFtsBlock + ReindexFtsReferences + ReindexBlockLinks +
    // RebuildTagsCache + RebuildPagesCache + 1 barrier = 6.
    let processed = materializer
        .metrics()
        .bg_processed
        .load(AtomicOrdering::Relaxed);
    assert_eq!(
        processed, 6,
        "page-block recovery must enqueue both RebuildTagsCache and RebuildPagesCache; \
         expected 3 per-block tasks + 2 rebuilds + 1 barrier = 6, got {processed}",
    );
}

// ============================================================================
// Op_log.block_id indexed column regression tests
// ============================================================================

/// After migration 0030, every local op appended via `append_local_op` must
/// populate the `block_id` column (except for `delete_attachment`, which
/// has no block_id). The draft-recovery query paths depend on this.
#[tokio::test]
async fn local_append_populates_block_id_column() {
    let (pool, _dir) = test_pool().await;

    let bid = BlockId::test_id("BLKPERF26A");
    let op = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: bid.clone(),
        block_type: "content".into(),
        parent_id: None,
        position: Some(1),
        index: None,
        content: "hello".into(),
    });
    append_local_op(&pool, "dev-perf26", op).await.unwrap();

    // Read the indexed column directly.
    let row: Option<String> = sqlx::query_scalar(
        "SELECT block_id FROM op_log WHERE device_id = 'dev-perf26' AND seq = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        row.as_deref(),
        Some(bid.as_str()),
        "block_id column must match the typed payload's block_id"
    );
}

/// The `delete_attachment` op targets an attachment_id only; its payload has
/// no `block_id` field. The indexed column must be NULL for that variant so
/// block-scoped queries don't accidentally match it.
#[tokio::test]
async fn delete_attachment_stores_null_block_id() {
    use agaric_store::op::{AddAttachmentPayload, DeleteAttachmentPayload};

    let (pool, _dir) = test_pool().await;
    let bid = BlockId::test_id("BLKPERF26B");

    // Need a block for the AddAttachment to reference.
    insert_test_block(&pool, bid.as_str(), "x").await;

    // Append AddAttachment (has block_id) then DeleteAttachment (no block_id).
    append_local_op(
        &pool,
        "dev-perf26b",
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT-1"),
            block_id: bid.clone(),
            mime_type: "text/plain".into(),
            filename: "x.txt".into(),
            size_bytes: 1,
            fs_path: "/tmp/x.txt".into(),
            content_hash: None,
        }),
    )
    .await
    .unwrap();
    append_local_op(
        &pool,
        "dev-perf26b",
        OpPayload::DeleteAttachment(DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("ATT-1"),
            fs_path: "/tmp/x.txt".into(),
            filename: "x.txt".into(),
        }),
    )
    .await
    .unwrap();

    let add_bid: Option<String> = sqlx::query_scalar(
        "SELECT block_id FROM op_log WHERE device_id = 'dev-perf26b' AND op_type = 'add_attachment'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let del_bid: Option<String> = sqlx::query_scalar(
        "SELECT block_id FROM op_log WHERE device_id = 'dev-perf26b' AND op_type = 'delete_attachment'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        add_bid.as_deref(),
        Some(bid.as_str()),
        "AddAttachment stores block_id"
    );
    assert!(
        del_bid.is_none(),
        "DeleteAttachment must store NULL block_id"
    );
}

/// Scale test: 10K ops spread across 10 block_ids plus one target block.
/// Draft recovery for the target must complete correctly at 10K-op scale.
///
/// ## Why this is not (and cannot honestly be) `..._is_fast`
///
/// The name used to claim a wall-clock property (`_is_fast`) that the body
/// never checked — the only thing that could fail it was the nextest
/// harness timeout, which is CPU-contention headroom, not a perf budget
/// (see `.config/nextest.toml`'s `terminate-after` comment). A genuine 2x
/// regression (measured ~51s -> ~102s) would stay comfortably inside that
/// leash and pass silently; a loaded box can redden it with nothing
/// regressed at all (already observed: TIMED OUT at 120.048s under load).
///
/// ## The runtime that motivated #3560 was a fixture artifact
///
/// #3560 concluded the above while measuring 622ms insert vs 42.3s
/// "recovery", and reasoned that the 42.3s was "proportional, unavoidable
/// production work". That reasoning was sound but the premise was wrong.
/// The 42.3s was NOT this test's subject: it was Step 1.5 boot replay
/// (the boot-time op-log replay, added in 16b12af55 *after* this fixture landed)
/// draining the 10K ops that the fixture's own seeding left unmaterialized — a shape
/// production never has, since production materializes ops as it creates
/// them. The seeding block below now marks those ops materialized, so
/// replay drains nothing and `recover_elapsed` is draft recovery again.
/// Measured on the same box: 39.0s -> 19.7ms recovery, 39.76s -> 0.72s
/// total.
///
/// That does NOT resurrect `_is_fast`, and #3612 deliberately did not add a
/// wall-clock budget in its place. With the replay cost gone, recovery at
/// 10K ops measures 19.7-28.7ms — and with all three block_id indexes
/// dropped, so the supersession query degrades to the full-table
/// `SCAN op_log` this test exists to forbid, it measures 27.2ms. The
/// regression is INVISIBLE to wall-clock at this scale: a budget loose
/// enough not to flake would never fire, and one tight enough to fire would
/// be measuring scheduler noise. The `EXPLAIN QUERY PLAN` assertion below
/// is the guard with teeth; a timing assertion would only launder noise
/// into the appearance of one.
///
/// A *narrower* stable proxy does exist and is asserted below, as a bonus
/// guard rather than a justification for the name: `EXPLAIN QUERY PLAN` on
/// the supersession-check query of `draft::write_draft_in_tx` (agaric-engine)
/// pins that it resolves via a block-scoped index seek, not the O(N)
/// full-table scan the migration-0030 comment warns about. That assertion
/// only has teeth once the planner has statistics — see the `ANALYZE` and
/// its comment inline below, which is load-bearing, not incidental.
#[tokio::test]
async fn draft_recovery_at_10k_ops() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-perf26scale";

    // Seed the target block + one draft.
    let target = BlockId::test_id("BLKSCALE26");
    insert_test_block(&pool, target.as_str(), "seed").await;
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind(target.as_str())
        .bind("scale recovery text")
        .bind(1_704_067_200_000_i64)
        .execute(&pool)
        .await
        .unwrap();

    // Generate 10 distinct block_ids (none equal to target) and 1000 ops
    // per block = 10K ops total. All ops land in the far past so none
    // satisfy `created_at > draft.updated_at`.
    let mut noise_bids = Vec::with_capacity(10);
    for i in 0..10 {
        let bid = BlockId::test_id(&format!("BLKNOISE26{i:02}"));
        insert_test_block(&pool, bid.as_str(), "n").await;
        noise_bids.push(bid);
    }

    let start = std::time::Instant::now();
    // Wrap the 10K inserts in a single BEGIN IMMEDIATE transaction. The
    // per-op `append_local_op_at` variant commits each insert separately,
    // forcing 10K fsyncs and dominating the test wall-clock (~30s). Using
    // the `_in_tx` variant inside one transaction reduces setup to ~1s
    // while still exercising the same `append_local_op_in_tx` code path
    // that production uses for atomic multi-op sequences.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    for bid in &noise_bids {
        agaric_store::op_log::append_local_op_in_tx(
            &mut tx,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: bid.clone(),
                block_type: "content".into(),
                parent_id: None,
                position: Some(1),
                index: None,
                content: "n".into(),
            }),
            FAR_PAST,
        )
        .await
        .unwrap();
        for _ in 0..999 {
            agaric_store::op_log::append_local_op_in_tx(
                &mut tx,
                device_id,
                OpPayload::EditBlock(EditBlockPayload {
                    block_id: bid.clone(),
                    to_text: "n".into(),
                    prev_edit: None,
                    prior_text: None,
                }),
                FAR_PAST,
            )
            .await
            .unwrap();
        }
    }
    tx.commit().await.unwrap();

    // Mark the seeded ops as ALREADY MATERIALIZED.
    //
    // `append_local_op_in_tx` writes `op_log` rows without materializing
    // them, so without this the 10K seeded ops are all "unmaterialized" and
    // `recover_at_boot`'s Step 1.5 (boot-time op-log replay, added in 16b12af55
    // *after* this fixture was written) drives every one of them through the
    // full Materializer/Loro apply pipeline before draft recovery is even
    // reached. Measured: 551ms to insert vs 39.0s to "recover" — 98.6% of
    // this test's wall-clock was boot replay, not the block-scoped `op_log`
    // lookup this test exists to guard. That is a fixture artifact, not a
    // production shape: production materializes ops as they are created, so
    // boot replay normally has a near-empty tail to drain.
    //
    // Two rows are needed, and BOTH are load-bearing:
    //
    //  * the apply cursor at `MAX(op_log.seq)`, so the Step 1.5 walk
    //    (`WHERE seq > cursor`) selects zero rows; and
    //  * a `loro_doc_state` snapshot whose `applied_through_seq` covers that
    //    cursor, so Step 1.4's `heal_orphaned_apply_cursor` does NOT treat
    //    the cursor as orphaned. With `loro_doc_state` empty, a non-zero
    //    cursor means "the engine rehydrated to nothing", and the heal
    //    rewinds the cursor to 0 — replaying all 10K ops again and undoing
    //    the whole point of this block. (Same shape as
    //    `replay::tests::apply_cursor_preserved_when_snapshot_current`.)
    //
    // The snapshot blob itself is never parsed on this path: `recover_at_boot`
    // only ever reads `COUNT(*)` and `MIN(applied_through_seq)` from this
    // table, and the test's `LoroEngineRegistry` is constructed empty rather
    // than rehydrated from it.
    // Query text matches an existing `.sqlx` offline entry verbatim (alias
    // `m!` included) — a fresh spelling would need `cargo sqlx prepare` and
    // would fail the offline CI build until then.
    let max_seq: i64 = sqlx::query_scalar!(r#"SELECT MAX(seq) as "m!: i64" FROM op_log"#)
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state \
         (space_id, snapshot, updated_at, op_count, applied_through_seq) \
         VALUES ('test-space', X'00', 0, 0, ?)",
    )
    .bind(max_seq)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE materializer_apply_cursor SET materialized_through_seq = ? WHERE id = 1")
        .bind(max_seq)
        .execute(&pool)
        .await
        .unwrap();
    let insert_elapsed = start.elapsed();

    // Sanity: op_log has ~10K rows.
    let total_ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        total_ops, 10_000,
        "expected exactly 10K seeded ops, got {total_ops}"
    );

    // Bonus deterministic guard (does not carry the whole "_is_fast" claim
    // — see the doc comment above): at 10K-op scale, the supersession-check
    // query `draft::write_draft_in_tx` runs for every draft
    // must resolve via a BLOCK-SCOPED index seek — migration 0030's whole
    // point — and never degrade to the full-table scan its comment warns
    // about.
    //
    // ANALYZE first, deliberately. `EXPLAIN QUERY PLAN` never looks at bound
    // values; the plan comes from the schema plus `sqlite_stat1` alone. A
    // fresh test DB has no usable stats — `init_pool` runs no `ANALYZE` — so
    // SQLite falls back to generic row estimates and picks the
    // `(device_id, seq)` PRIMARY KEY autoindex, which walks every op this
    // device ever wrote. Crucially that stats-free plan is *identical* when
    // the `block_id` indexes are absent, so asserting on it is a gate that
    // cannot open (verified: dropping all three block_id indexes leaves this
    // test green). ANALYZE on the seeded rows gives the planner the
    // selectivity a populated production database has — where the periodic
    // `PRAGMA optimize` job reaches the same plan — and the assertion below then
    // reddens when the block-scoped index goes away.
    //
    // Both statements run on ONE pinned connection on purpose: SQLite caches
    // `sqlite_stat1` per connection and only reloads it on the connection that
    // ran ANALYZE, so issuing these against the pool can hand the EXPLAIN to a
    // sibling connection still holding the empty-table stats.
    let mut conn = pool.acquire().await.unwrap();
    sqlx::raw_sql("ANALYZE").execute(&mut *conn).await.unwrap();

    // Query text below is kept byte-for-byte identical to
    // `draft::write_draft_in_tx`'s query (only the
    // `EXPLAIN QUERY PLAN` prefix differs), bound with the same values that
    // query actually receives for this fixture's draft (draft_anchor_device
    // NULL -> falls back to `device_id`; draft_anchor_seq defaults to 0 per
    // migration 0092). The two literals are duplicated, not shared — sqlx's
    // compile-time-checked `query_scalar!` only accepts a literal, so a
    // shared `const` is not possible; `draft_recovery_supersession_sql_is_in_sync`
    // below fails if they drift apart.
    let plan: Vec<(i64, i64, i64, String)> = sqlx::query_as(
        "EXPLAIN QUERY PLAN \
         SELECT COUNT(*) FROM op_log \
         WHERE block_id = ?1 \
         AND op_type IN ('edit_block', 'create_block') \
         AND device_id = ?2 \
         AND is_replicated = 0 \
         AND seq > ?3",
    )
    .bind(target.as_str().to_ascii_uppercase())
    .bind(device_id)
    .bind(0i64)
    .fetch_all(&mut *conn)
    .await
    .unwrap();
    let plan_detail = plan
        .iter()
        .map(|r| r.3.as_str())
        .collect::<Vec<_>>()
        .join(" | ");
    // Single assertion: this is a single-table query (no joins, subqueries,
    // or ORDER BY / GROUP BY), so `EXPLAIN QUERY PLAN` always yields exactly
    // one plan row, and SQLite's EQP text for that row uses one of two
    // mutually exclusive templates — "SEARCH TABLE ... USING INDEX ..." or
    // "SCAN TABLE ...". A trailing `!plan_detail.contains("SCAN op_log")`
    // check here would be unreachable dead code: verified by construction
    // that dropping all three block_id-related indexes makes
    // `plan_detail` exactly `"SCAN op_log"`, which already fails the SEARCH
    // check below before any second assertion could run.
    assert!(
        plan_detail.contains("SEARCH op_log USING INDEX") && plan_detail.contains("(block_id=?)"),
        "draft recovery's supersession-check query must resolve via a \
         BLOCK-SCOPED index seek at 10K-op scale (migration 0030), not via a \
         whole-device seek or a full-table scan: {plan_detail}"
    );
    // Release the pinned connection before recovery reaches for the pool.
    drop(conn);

    // Run draft recovery. Without the indexed block_id column this would
    // json_extract across 10K rows per draft lookup.
    let recover_start = std::time::Instant::now();
    let report = recover_at_boot_test(&pool, device_id).await.unwrap();
    let recover_elapsed = recover_start.elapsed();

    assert_eq!(
        report.drafts_recovered,
        vec![target.as_str().to_owned()],
        "target draft must be recovered correctly at 10K scale"
    );

    // Keep the fixture honest about what `recover_elapsed` measures.
    //
    // Both halves are load-bearing and neither implies the other.
    // `ops_replayed == 0` alone is ALSO what a wholesale replay failure
    // reports (`recover_at_boot` catches the `Err` and synthesises a report
    // with `ops_replayed: 0` plus a "replay aborted: …" entry), so pinning it
    // on its own would accept "replay blew up" as if it were "replay had
    // nothing to do". `replay_errors` empty alone says nothing about volume.
    //
    // Together they assert the state the seeding block above set up actually
    // survived Step 1.4's heal: if a future change makes the heal rewind this
    // cursor, or makes the replay walk ignore it, `recover_elapsed` silently
    // goes back to being ~99% boot replay and this test stops measuring the
    // block-scoped lookup at all — with no other signal, exactly as happened
    // between c5b07d5a3 and 16b12af55.
    assert_eq!(
        report.ops_replayed, 0,
        "the seeded ops must already be materialized so boot replay has \
         nothing to drain — otherwise this test measures the replay pipeline, \
         not draft recovery's block-scoped op_log lookup (#3612)"
    );
    assert!(
        report.replay_errors.is_empty(),
        "boot replay must be a clean no-op, not a swallowed failure that also \
         reports ops_replayed = 0: {:?}",
        report.replay_errors
    );

    eprintln!(
        "draft_recovery_at_10k_ops: \
         inserted 10K ops in {insert_elapsed:?}, recovered in {recover_elapsed:?}"
    );
}

/// Collapse Rust's `\<newline><indent>` string-literal continuations, so
/// the source text of a wrapped literal can be compared against its value.
///
/// Normalizes `\r\n` to `\n` first: `include_str!` returns a file's raw
/// bytes verbatim, unlike the string-literal lexer (which treats CRLF and
/// LF continuations identically), so a CRLF checkout (e.g. Git-for-Windows'
/// default `core.autocrlf=true` on a repo with no `.gitattributes` pinning
/// `text=auto eol=lf`) would otherwise leave the `\` + `\r` unmatched and
/// fail to collapse the line at all.
fn collapse(src: &str) -> String {
    let src = src.replace("\r\n", "\n");
    let mut out = String::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && chars.peek() == Some(&'\n') {
            chars.next();
            while chars
                .peek()
                .is_some_and(|c| *c != '\n' && c.is_whitespace())
            {
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// `collapse` must treat a `\r\n`-terminated continuation line the same as a
/// bare `\n` one. Git-for-Windows checks this repo out with CRLF line endings
/// by default (no `.gitattributes` pins `text=auto eol=lf`), and
/// `include_str!` returns the file's raw bytes verbatim — it does not
/// normalize line endings the way the string-literal lexer does. Without
/// this, `draft_recovery_supersession_sql_is_in_sync` reddens spuriously on
/// a CRLF checkout, and CI (ubuntu-24.04 only) can never catch it.
#[test]
fn collapse_tolerates_crlf() {
    let lf = "SELECT COUNT(*) FROM op_log \\\n         WHERE block_id = ?1";
    let crlf = "SELECT COUNT(*) FROM op_log \\\r\n         WHERE block_id = ?1";
    let expected = "SELECT COUNT(*) FROM op_log WHERE block_id = ?1";
    // Pin both inputs to the known-good collapsed form, not just to each
    // other: two inputs collapsing to the SAME (still-wrong) string would
    // satisfy an `lf == crlf` check without proving either one actually
    // collapsed.
    assert_eq!(
        collapse(lf),
        expected,
        "collapse() must strip \\n continuations"
    );
    assert_eq!(
        collapse(crlf),
        expected,
        "collapse() must treat \\r\\n continuations the same as \\n ones"
    );
}

/// Drift guard for the duplicated SQL in `draft_recovery_at_10k_ops`.
///
/// That test runs `EXPLAIN QUERY PLAN` over its own copy of the
/// supersession-check query of `agaric_engine::draft::write_draft_in_tx`,
/// which recovery writes every draft through. sqlx's compile-time
/// checked `query_scalar!` accepts only a string literal, so the query cannot
/// be hoisted into a shared `const` and the copy is unavoidable. Without this
/// guard the copy would silently rot the moment the query changed,
/// leaving a query-plan assertion over a string nobody executes.
#[test]
fn draft_recovery_supersession_sql_is_in_sync() {
    const SUPERSESSION_SQL: &str = "SELECT COUNT(*) FROM op_log \
         WHERE block_id = ?1 \
         AND op_type IN ('edit_block', 'create_block') \
         AND device_id = ?2 \
         AND is_replicated = 0 \
         AND seq > ?3";

    // The production site still runs exactly this query.
    assert!(
        collapse(include_str!("../../../agaric-engine/src/draft.rs")).contains(SUPERSESSION_SQL),
        "the supersession-check query in agaric-engine's draft.rs changed; update the \
         EXPLAIN QUERY PLAN copy in draft_recovery_at_10k_ops (and this \
         guard) to match, or that plan assertion silently stops describing \
         production"
    );
    // The test site: the EXPLAIN copy is that query and nothing else.
    assert!(
        collapse(include_str!("tests.rs"))
            .contains(&format!("EXPLAIN QUERY PLAN {SUPERSESSION_SQL}")),
        "the EXPLAIN QUERY PLAN copy in draft_recovery_at_10k_ops no \
         longer matches the supersession-check query"
    );
}

/// With `idx_op_log_block_id` dropped (migration 0130),
/// `find_prev_edit`'s create-op fallback seeks `idx_op_log_block_created`.
#[tokio::test]
async fn find_prev_edit_create_fallback_seeks_block_created_index_6522() {
    const CREATE_FALLBACK_SQL: &str = "SELECT device_id, seq FROM op_log \
         WHERE block_id = ? \
         AND op_type = 'create_block' \
         ORDER BY created_at ASC, device_id ASC, seq ASC \
         LIMIT 1";
    assert!(
        collapse(include_str!("draft_recovery.rs")).contains(CREATE_FALLBACK_SQL),
        "find_prev_edit's create-op fallback in draft_recovery.rs changed; update \
         the copy here to match"
    );

    let (pool, _dir) = test_pool().await;
    // One connection: SQLite reloads `sqlite_stat1` only on the connection
    // that ran ANALYZE.
    let mut conn = pool.acquire().await.unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999) \
         INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
         SELECT 'dev-' || (i % 2), i + 1, 'h', \
                CASE WHEN i < 500 THEN 'create_block' ELSE 'edit_block' END, \
                '{}', 1000 + i, 'B' || (i % 500) \
         FROM n",
    )
    .execute(&mut *conn)
    .await
    .unwrap();
    sqlx::raw_sql("ANALYZE").execute(&mut *conn).await.unwrap();

    let plan: Vec<String> = sqlx::query_as::<_, (i64, i64, i64, String)>(sqlx::AssertSqlSafe(
        format!("EXPLAIN QUERY PLAN {CREATE_FALLBACK_SQL}"),
    ))
    .bind("B1")
    .fetch_all(&mut *conn)
    .await
    .unwrap()
    .into_iter()
    .map(|(_, _, _, detail)| detail)
    .collect();
    assert_eq!(
        plan.first().map(String::as_str),
        Some("SEARCH op_log USING INDEX idx_op_log_block_created (block_id=?)"),
        "find_prev_edit's create-op fallback must seek the (block_id, created_at) index: {plan:?}"
    );
}

/// SQLite caps bind parameters at `MAX_SQL_PARAMS` (999). A multi-
/// thousand-block paste crash can leave > 999 rows in `block_drafts`; the
/// boot-recovery batch query must chunk the IN clause or it fails with
/// "too many SQL variables". This test seeds ~1100 drafts and asserts
/// `recover_at_boot` returns Ok and processes every draft.
///
/// migration 0038 added a FK from `block_drafts.block_id` to
/// `blocks(id) ON DELETE CASCADE`, so each draft now needs a real
/// parent block — the historical "no `blocks` rows so everything lands
/// in the already-flushed bucket" shape can't be staged anymore.
/// The drafts are unflushed (FAR_FUTURE timestamps would over-complicate
/// per-draft recovery), so they end up in the recovered bucket; the
/// chunking guarantee under test is unchanged.
#[tokio::test]
async fn recover_at_boot_handles_more_than_999_drafts() {
    let (pool, _dir) = test_pool().await;

    const N: usize = 1100;
    for i in 0..N {
        // Use a wide block_id namespace so chunk boundaries (999, 998 per
        // chunk depending on MAX_SQL_PARAMS - 1) don't collide.
        let bid = format!("blk-{i:05}");
        insert_test_block(&pool, &bid, "x").await;
        save_draft(&pool, "dev-1", &bid, "x", None).await.unwrap();
    }

    // Sanity: all rows landed.
    let seeded: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(seeded, i64::try_from(N).expect("test constant N fits i64"));

    let report = recover_at_boot_test(&pool, "dev-1").await.unwrap();

    // What matters is that the batch IN-clause query did not blow up
    // with SQLITE_TOOBIG. Whether each draft lands in the "recovered"
    // or "already_flushed" bucket depends on op_log content; the sum
    // of the two must equal N.
    assert!(
        report.draft_errors.is_empty(),
        "no per-draft errors expected, got: {:?}",
        report.draft_errors,
    );
    assert_eq!(
        report.drafts_recovered.len() as u64 + report.drafts_already_flushed,
        N as u64,
        "every seeded draft must be accounted for",
    );

    // Drafts are deleted regardless of bucket — confirm cleanup.
    let remaining: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(remaining, 0, "all drafts must be cleaned up");
}

// =====================================================================
// Boot-time op-log replay path for unmaterialized ops
// =====================================================================
//
// These tests cover three layers:
//
//  1. The cursor advance happens atomically with the apply
//     (`advance_apply_cursor` is called inside the same tx as
//     `apply_op_tx`).
//  2. The `replay_unmaterialized_ops` walk re-enqueues every op past
//     the cursor and the cursor moves to the highest applied seq.
//  3. The full `recover_at_boot` path includes replay + draft recovery
//     in the right order.

use crate::recovery::replay::{
    REPLAY_CHUNK_SIZE, replay_unmaterialized_ops, replay_unmaterialized_ops_per_op,
};
use agaric_engine::materializer::MaterializeTask;
use agaric_store::op_log::OpRecord;
use std::sync::Arc as StdArc;

/// Read the cursor's `materialized_through_seq` for assertions.
async fn read_cursor(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar!(
        r#"SELECT materialized_through_seq as "seq!: i64" FROM materializer_apply_cursor WHERE id = 1"#,
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Force-set the cursor to a specific value (test-only helper).
async fn set_cursor(pool: &SqlitePool, seq: i64) {
    let now = agaric_store::db::now_ms();
    sqlx::query!(
        "UPDATE materializer_apply_cursor SET materialized_through_seq = ?, updated_at = ? WHERE id = 1",
        seq,
        now,
    )
    .execute(pool)
    .await
    .unwrap();
}

/// Single-op apply: cursor goes from 0 to record.seq.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_advances_cursor_atomic() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Append the op WITHOUT materialising — the materializer foreground
    // queue is the only path that should advance the cursor.
    let record = append_local_op(
        &pool,
        "dev-c2b",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("CURSOR_BLK_1"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "cursor-test".into(),
        }),
    )
    .await
    .unwrap();

    assert_eq!(read_cursor(&pool).await, 0, "cursor starts at 0");

    mat.enqueue_foreground(MaterializeTask::ApplyOp(StdArc::new(record.clone())))
        .await
        .unwrap();
    mat.flush_foreground().await.unwrap();

    assert_eq!(
        read_cursor(&pool).await,
        record.seq,
        "single apply must advance cursor to record.seq",
    );
    mat.shutdown();
}

/// Batch apply: cursor advances to the highest seq in the batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_apply_advances_cursor_to_max() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut records = Vec::new();
    for i in 1..=5 {
        let r = append_local_op(
            &pool,
            "dev-c2b-batch",
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("BATCH_BLK_{i}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("batch-{i}"),
            }),
        )
        .await
        .unwrap();
        records.push(r);
    }
    let max_seq = records.iter().map(|r| r.seq).max().unwrap();
    assert_eq!(max_seq, 5, "5 sequential appends produce seqs 1..=5");
    assert_eq!(read_cursor(&pool).await, 0, "cursor starts at 0");

    mat.enqueue_foreground(MaterializeTask::BatchApplyOps(StdArc::new(records)))
        .await
        .unwrap();
    mat.flush_foreground().await.unwrap();

    assert_eq!(
        read_cursor(&pool).await,
        max_seq,
        "batch apply must advance cursor to max(seq) in the batch",
    );
    mat.shutdown();
}

/// A batch where one op fails rolls back the cursor advance.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_apply_with_failure_does_not_advance_cursor() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Pre-set the cursor to a known sentinel so we can detect any
    // accidental advance even on a partial-rollback path.
    set_cursor(&pool, 7).await;

    // Two real ops, then a malformed third op: the third's `apply_op_tx`
    // returns `Err` because `serde_json::from_str::<CreateBlockPayload>`
    // fails on `{}` (missing required fields). The whole batch is rolled
    // back, including the cursor advance for the prior two ops.
    let ok1 = append_local_op(
        &pool,
        "dev-c2b-fail",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("FAIL_BLK_1"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "ok1".into(),
        }),
    )
    .await
    .unwrap();
    let ok2 = append_local_op(
        &pool,
        "dev-c2b-fail",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("FAIL_BLK_2"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(2),
            index: None,
            content: "ok2".into(),
        }),
    )
    .await
    .unwrap();
    let bad = OpRecord {
        device_id: "dev-c2b-fail".into(),
        seq: 100,
        parent_seqs: None,
        hash: "0000000000000000000000000000000000000000000000000000000000000000".into(),
        op_type: "create_block".into(),
        payload: "{}".into(),
        created_at: 1_777_507_200_000,
        block_id: None,
    };

    mat.enqueue_foreground(MaterializeTask::BatchApplyOps(StdArc::new(vec![
        ok1, ok2, bad,
    ])))
    .await
    .unwrap();
    mat.flush_foreground().await.unwrap();

    assert_eq!(
        read_cursor(&pool).await,
        7,
        "failed batch must NOT advance the cursor (tx rolled back)",
    );
    mat.shutdown();
}

/// Replay walks every op past the cursor and applies each one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_walks_unmaterialized_ops() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let device_id = "dev-c2b-replay";

    // Seed 10 CreateBlock ops in op_log with no primary-state apply.
    for i in 1..=10 {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("REPLAY_BLK_{i:02}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("replay-{i}"),
            }),
        )
        .await
        .unwrap();
    }
    set_cursor(&pool, 5).await;

    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();

    assert_eq!(
        report.ops_replayed, 5,
        "exactly seqs 6..=10 should have been re-enqueued",
    );
    assert!(
        report.replay_errors.is_empty(),
        "replay should have no errors: {:?}",
        report.replay_errors,
    );
    assert_eq!(
        read_cursor(&pool).await,
        10,
        "cursor must advance to the highest applied seq",
    );
    // State sanity: blocks 6..=10 must exist (5 ops were applied).
    // Blocks 1..=5 weren't enqueued for replay so they are absent.
    let visible: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(visible, 5, "blocks 6..=10 should be materialised");
    mat.shutdown();
}

/// Boot replay re-derives the per-block indexes, not just `blocks`.
///
/// Applying an op writes `blocks`; the derived indexes come from the
/// background fan-out `commit_and_dispatch` fires after the commit, in memory.
/// A hard kill between the commit and the consumer's drain takes that fan-out
/// with it, and replay used to re-apply the op and advance the cursor past it
/// while enqueuing nothing — so the block's row stayed out of `fts_blocks`
/// until someone edited it again. Concretely: text typed in the final seconds
/// before an OOM kill was not findable.
///
/// The op log here is the post-kill state: ops committed, cursor behind, no
/// index rows. `fts_blocks` is asserted EMPTY first so the post-replay
/// assertion cannot pass on a row that was already there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_re_derives_per_block_indexes_3298() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let device_id = "dev-3298-replay";

    for i in 1..=3 {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("IDX_BLK_{i:02}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("findable-{i}"),
            }),
        )
        .await
        .unwrap();
    }
    // Cursor at 1, so seq 1 is behind it and only seqs 2..=3 replay. The
    // assertions below then pin BOTH arms of "indexed iff applied": two blocks
    // materialise and are searchable, and the third is neither.
    //
    // What that does NOT pin is the walk's `seq > from_seq` lower bound —
    // widening it to `>=` leaves this green, and correctly so: a background
    // task for an op that never applied finds no `blocks` row and no-ops. The
    // bound is there to keep boot from re-dispatching the whole op log on every
    // launch, which is a cost, not a correctness property, so no assertion here
    // can express it.
    set_cursor(&pool, 1).await;

    // dynamic-sql: static SQL, test-only read-back (the compile-time macro form
    // pushes this module's rustc expansion past its stack limit).
    let indexed_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        indexed_before, 0,
        "the fixture must start with an empty index or the assertion below is vacuous"
    );

    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(report.ops_replayed, 2, "seqs 2..=3 only");
    assert!(
        report.replay_errors.is_empty(),
        "replay should have no errors: {:?}",
        report.replay_errors,
    );

    // The fan-out is enqueued on the BACKGROUND queue, which
    // `replay_unmaterialized_ops` deliberately does not drain — the boot path
    // returns once the foreground is applied. Drain it here.
    mat.flush_background().await.unwrap();

    // dynamic-sql: static SQL, test-only read-back (see above).
    let blocks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blocks, 2, "the ops themselves must have applied");

    // dynamic-sql: static SQL, test-only read-back (see above).
    let indexed: Vec<String> =
        sqlx::query_scalar("SELECT stripped FROM fts_blocks ORDER BY stripped")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        indexed,
        vec!["findable-2".to_owned(), "findable-3".to_owned()],
        "every replayed block must be searchable by its content, and only those \
         — seq 1 was behind the cursor, never applied, and must not be indexed"
    );

    mat.shutdown();
}

/// Boot replay hands each chunk's fan-out to the background queue as one
/// task. Dispatched per op, a replay of a few hundred ops offers the queue
/// more tasks than it holds before its consumer runs, and the surplus is shed
/// to the retry queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_of_several_hundred_ops_sheds_no_background_task() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    const N: i64 = 450;
    for i in 1..=N {
        append_local_op(
            &pool,
            "dev-replay-fanout",
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("SHED_BLK_{i:04}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("replayed-{i}"),
            }),
        )
        .await
        .unwrap();
    }

    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(report.ops_replayed, N as u64, "every op replays");
    mat.flush_background().await.unwrap();

    // dynamic-sql: static SQL, test-only read-back (see above).
    let indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (
            mat.metrics()
                .bg_dropped
                .load(std::sync::atomic::Ordering::Relaxed),
            indexed,
        ),
        (0, N),
        "the replay shed nothing, and every replayed block is searchable"
    );
    mat.shutdown();
}

/// The chunked cursor walk (`REPLAY_CHUNK_SIZE = 200`) was never
/// exercised beyond a single chunk, so multi-chunk pagination and the
/// classic chunk-boundary off-by-ones (an op at `seq == last_seen` skipped
/// or replayed twice across the chunk seam) had no coverage. This seeds 450
/// contiguous-seq CreateBlock ops (spanning THREE chunks: 1..=200, 201..=400,
/// 401..=450) from a fresh cursor and asserts:
///   * `ops_replayed == 450` exactly — no chunk-seam op dropped OR
///     double-enqueued (a duplicate would push the count past 450);
///   * every one of the 450 blocks materialises exactly once with its own
///     content — proven by a full count AND by spot-checking the blocks that
///     straddle each chunk boundary (seq 200/201 and 400/401), which is where
///     a `seq > last_seen` vs `seq >= last_seen` off-by-one would corrupt;
///   * the cursor lands on `MAX(seq) == 450`.
///
/// Seeding 450 real ops (rather than shrinking `REPLAY_CHUNK_SIZE` behind a
/// test-only const) keeps the production constant as the single source of
/// truth; the append+replay of 450 ops runs in a few seconds, well under the
/// >20s "prohibitive" bar.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_paginates_across_multiple_chunks_2237() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let device_id = "dev-2237-multichunk";

    // 450 ops → chunks [1..=200], [201..=400], [401..=450]. Each is a
    // distinct block with distinct content so "exactly once" is verifiable
    // per-record, not just in aggregate.
    const N: i64 = 450;
    for i in 1..=N {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("CHUNK_BLK_{i:04}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("chunk-replay-{i}"),
            }),
        )
        .await
        .unwrap();
    }

    // Contiguous seqs 1..=450 from a single device; MAX(seq) is the ceiling.
    let max_seq: i64 = sqlx::query_scalar!(r#"SELECT MAX(seq) as "m!: i64" FROM op_log"#)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(max_seq, N, "seeded {N} contiguous ops");

    // Fresh cursor (0) → the walk must page through all three chunks.
    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();

    assert_eq!(
        report.ops_replayed, N as u64,
        "every seeded op across all 3 chunks must be enqueued exactly once \
         (a dropped chunk-seam op undershoots, a duplicated one overshoots)",
    );
    assert!(
        report.replay_errors.is_empty(),
        "multi-chunk replay should have no errors: {:?}",
        report.replay_errors,
    );
    assert_eq!(
        read_cursor(&pool).await,
        N,
        "cursor must land on MAX(seq) after paging through every chunk",
    );

    // Exact-once materialisation in aggregate: all 450 blocks present.
    let visible: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM blocks"#)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        visible, N,
        "all {N} blocks must materialise exactly once (no chunk-seam gap)"
    );

    // Off-by-one pin: the ops that straddle each chunk boundary (last op of
    // one chunk + first of the next) must each materialise exactly once with
    // their own content. `last_seen = max(seq)` + strict `seq > last_seen`
    // means seq 200 belongs to chunk 1 only and seq 201 to chunk 2 only; a
    // `>=`/`>` slip would drop seq 201 or re-apply seq 200 here.
    for seq in [1i64, 200, 201, 400, 401, 450] {
        let want_id = BlockId::test_id(&format!("CHUNK_BLK_{seq:04}"))
            .as_str()
            .to_string();
        let content: String = sqlx::query_scalar!(
            r#"SELECT content as "c!: String" FROM blocks WHERE id = ?"#,
            want_id
        )
        .fetch_one(&pool)
        .await
        .unwrap_or_else(|_| panic!("boundary block for seq {seq} must exist exactly once"));
        assert_eq!(
            content,
            format!("chunk-replay-{seq}"),
            "boundary block seq {seq} must carry its own content (no cross-chunk mixup)"
        );
    }

    mat.shutdown();
}

/// Replay must FAIL LOUDLY when `op_log` spans multiple devices: the
/// single global apply cursor cannot represent per-device watermarks, so the
/// `WHERE seq > cursor` walk would silently drop the other device's low-seq
/// ops. The guard surfaces the latent multi-device bug instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_rejects_multi_device_op_log_412() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Two devices, each with its own per-device seq sequence (A/1,A/2,B/1,B/2).
    for (d, dev) in ["dev-A-412", "dev-B-412"].iter().enumerate() {
        for i in 1..=2 {
            append_local_op(
                &pool,
                dev,
                OpPayload::CreateBlock(CreateBlockPayload {
                    block_id: BlockId::test_id(&format!("BLK412D{d}N{i}")),
                    block_type: "content".into(),
                    parent_id: None,
                    position: Some(i),
                    index: None,
                    content: format!("op-{d}-{i}"),
                }),
            )
            .await
            .unwrap();
        }
    }

    let err = replay_unmaterialized_ops(&pool, &mat)
        .await
        .expect_err("multi-device replay must be rejected, not silently drop ops");
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        "expected InvalidOperation, got {err:?}"
    );
    assert!(
        err.to_string().contains("#412"),
        "error should reference #412: {err}"
    );
    mat.shutdown();
}

/// Running replay twice in succession is idempotent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_is_idempotent() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let device_id = "dev-c2b-idem";

    // Seed 3 ops, then run replay twice; the second run is a no-op.
    for i in 1..=3 {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("IDEM_BLK_{i}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("idem-{i}"),
            }),
        )
        .await
        .unwrap();
    }

    let r1 = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(r1.ops_replayed, 3, "first replay applies 3 ops");
    assert_eq!(read_cursor(&pool).await, 3);

    let r2 = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(
        r2.ops_replayed, 0,
        "second replay should re-enqueue nothing — cursor already at max",
    );
    assert_eq!(
        read_cursor(&pool).await,
        3,
        "cursor must be unchanged across a second idempotent replay",
    );
    mat.shutdown();
}

/// Replay against a fresh DB (no ops past the cursor) is a no-op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_empty_op_log_is_noop() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();

    assert_eq!(report.ops_replayed, 0, "empty op_log → no replay");
    assert!(report.replay_errors.is_empty());
    assert_eq!(read_cursor(&pool).await, 0, "cursor stays at initial 0");
    mat.shutdown();
}

/// A space, a page under it, both in SQL and in the engine, so the
/// ops a test appends under `page_id` take the engine path rather than the
/// `SpaceUnresolved` SQL-only fallback.
async fn seed_space_and_page(
    pool: &SqlitePool,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    space_id: &str,
    page_id: &str,
) {
    use agaric_engine::loro::doc_key::DocKey;

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(space_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'page', 'P', NULL, 0, ?, ?)",
    )
    .bind(page_id)
    .bind(page_id)
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    let space = DocKey::from_stored(space_id);
    let mut guard = state.registry.for_doc(&space, device_id).unwrap();
    guard
        .engine_mut()
        .apply_create_block(page_id, "page", "P", None, 0)
        .unwrap();
}

/// One `blocks` row as the oracle compares it: id, parent, content,
/// position, page, space, deleted.
type ProjectedRow = (String, String, String, i64, String, String, bool);

/// The oracle workload: `creates` children under `page_id`, a move of
/// the first child to the end of the group, edits round-robin over the
/// children, then a delete of the last child; `total` ops in all. Both halves
/// of a two-chunk replay are mixed, so the chunk transaction, the replay sink
/// and the end-of-replay reproject all take part.
fn oracle_workload(page_id: &str, child_ids: &[String], total: usize) -> Vec<OpPayload> {
    use agaric_store::op::{DeleteBlockPayload, MoveBlockPayload};

    let creates = child_ids.len();
    let mut ops: Vec<OpPayload> = child_ids
        .iter()
        .enumerate()
        .map(|(k, id)| {
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(id),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(page_id)),
                position: None,
                index: Some(i64::try_from(k).unwrap()),
                content: format!("c{k}"),
            })
        })
        .collect();
    ops.push(OpPayload::MoveBlock(MoveBlockPayload {
        block_id: BlockId::from_trusted(&child_ids[0]),
        new_parent_id: Some(BlockId::from_trusted(page_id)),
        new_position: i64::try_from(creates).unwrap(),
        new_index: Some(i64::try_from(creates - 1).unwrap()),
        prior: None,
    }));
    for e in 0..(total - creates - 2) {
        let id = &child_ids[e % creates];
        ops.push(OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::from_trusted(id),
            to_text: format!("edit {e} of {id}"),
            prev_edit: None,
            prior_text: None,
        }));
    }
    ops.push(OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(&child_ids[creates - 1]),
    }));
    ops
}

/// Append the oracle workload to the op log without applying it: the
/// state a boot finds after a session whose ops no snapshot holds.
async fn seed_oracle_workload(
    pool: &SqlitePool,
    device_id: &str,
    page_id: &str,
    child_ids: &[String],
    total: usize,
) {
    for op in oracle_workload(page_id, child_ids, total) {
        append_local_op(pool, device_id, op).await.unwrap();
    }
}

/// Every `blocks` row, as the oracle compares them.
async fn projected_rows(pool: &SqlitePool) -> Vec<ProjectedRow> {
    sqlx::query_as::<_, ProjectedRow>(
        "SELECT id, COALESCE(parent_id, ''), content, COALESCE(position, -1), \
                COALESCE(page_id, ''), COALESCE(space_id, ''), deleted_at IS NOT NULL \
         FROM blocks ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Seed the oracle workload on a fresh vault, replay it chunked
/// (production) or per op (the oracle), and read back the projection and
/// the cursor.
async fn replay_oracle_run(
    per_op: bool,
    device_id: &str,
    space_id: &str,
    page_id: &str,
    child_ids: &[String],
    total: usize,
) -> (ReplayReport, Vec<ProjectedRow>, i64, std::time::Duration) {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space_and_page(&pool, mat.loro_state(), device_id, space_id, page_id).await;
    seed_oracle_workload(&pool, device_id, page_id, child_ids, total).await;

    let started = std::time::Instant::now();
    let report = if per_op {
        replay_unmaterialized_ops_per_op(&pool, &mat).await.unwrap()
    } else {
        replay_unmaterialized_ops(&pool, &mat).await.unwrap()
    };
    let elapsed = started.elapsed();

    let rows = projected_rows(&pool).await;
    let cursor = read_cursor(&pool).await;
    mat.shutdown();
    (report, rows, cursor, elapsed)
}

fn oracle_child_ids(creates: usize) -> Vec<String> {
    (0..creates)
        .map(|k| {
            BlockId::test_id(&format!("O5418{k:05}"))
                .as_str()
                .to_string()
        })
        .collect()
}

/// Chunked replay must leave the same `blocks` projection and cursor
/// as the per-op replay it replaced. The same workload, spanning a chunk
/// boundary, on two vaults.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chunked_replay_matches_per_op_oracle_5418() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    const CREATES: usize = 50;
    let device_id = "dev-5418-oracle";
    // 250 ops: chunks [1..=200] and [201..=250].
    let total = usize::try_from(REPLAY_CHUNK_SIZE).unwrap() + 50;
    let child_ids = oracle_child_ids(CREATES);

    let (chunked_report, chunked, chunked_cursor, _) =
        replay_oracle_run(false, device_id, SPACE, PAGE_ID, &child_ids, total).await;
    let (per_op_report, per_op, per_op_cursor, _) =
        replay_oracle_run(true, device_id, SPACE, PAGE_ID, &child_ids, total).await;

    for report in [&chunked_report, &per_op_report] {
        assert_eq!(report.ops_replayed, total as u64);
        assert!(
            report.replay_errors.is_empty(),
            "{:?}",
            report.replay_errors
        );
    }
    assert_eq!(chunked_cursor, i64::try_from(total).unwrap());
    assert_eq!(per_op_cursor, chunked_cursor);

    // Absolute pins first, so an identical-but-wrong pair cannot pass: the
    // space, the page and every child are present; the last edit of child 0
    // (e = 150) is its content; the moved child ranks last among the live
    // children; the last child is deleted.
    assert_eq!(chunked.len(), CREATES + 2);
    let row = |id: &str| chunked.iter().find(|r| r.0 == id).unwrap();
    assert_eq!(
        row(&child_ids[0]).2,
        format!("edit 150 of {}", child_ids[0])
    );
    let live_max = chunked
        .iter()
        .filter(|r| r.1 == PAGE_ID && !r.6)
        .map(|r| r.3)
        .max()
        .unwrap();
    assert_eq!(row(&child_ids[0]).3, live_max);
    assert!(row(&child_ids[CREATES - 1]).6, "last child is deleted");

    assert_eq!(
        chunked, per_op,
        "chunked replay diverged from the per-op oracle"
    );
}

/// Boot-replay wall clock, per op against chunked, on the oracle
/// workload at 300 and 1,000 ops. A timing, not an assertion: run by hand with
/// `cargo nextest run --workspace --run-ignored only --no-capture -E 'test(replay_timing_5418)'`
/// and read the `replay_timing_5418:` lines.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "timing only (#5418); run by hand"]
async fn replay_timing_5418() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    for total in [300usize, 1000] {
        let child_ids = oracle_child_ids(total / 5);
        for per_op in [true, false] {
            let (report, _, _, elapsed) =
                replay_oracle_run(per_op, "dev-5418-timing", SPACE, PAGE_ID, &child_ids, total)
                    .await;
            assert_eq!(report.ops_replayed, total as u64);
            eprintln!("replay_timing_5418: ops={total} per_op={per_op} elapsed={elapsed:?}");
        }
    }
}

/// Apply `payload` the way a LOCAL command does: append it and apply
/// it to SQL and the engine in one `BEGIN IMMEDIATE` transaction, leaving the
/// apply cursor where it is, then hand the index fan-out to the background
/// queue.
async fn apply_like_a_command(
    pool: &SqlitePool,
    mat: &Materializer,
    device_id: &str,
    payload: OpPayload,
) -> agaric_store::op_log::OpRecord {
    apply_like_a_command_at(pool, mat, device_id, payload, agaric_store::db::now_ms()).await
}

/// [`apply_like_a_command`] stamped `created_at`, for a test that needs two ops
/// in one millisecond.
async fn apply_like_a_command_at(
    pool: &SqlitePool,
    mat: &Materializer,
    device_id: &str,
    payload: OpPayload,
    created_at: i64,
) -> agaric_store::op_log::OpRecord {
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "test_local_apply_5418")
        .await
        .unwrap();
    let record =
        agaric_store::op_log::append_local_op_in_tx(&mut tx, device_id, payload, created_at)
            .await
            .unwrap();
    agaric_engine::apply::kernel::apply_op_projected(&mut tx, &record, mat.loro_state(), false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    mat.dispatch_background(&record).unwrap();
    record
}

/// One block as the crash test compares engines: what the engine reads
/// back for it, its tombstone, its tags and its properties.
type EngineBlock = (
    String,
    Option<agaric_engine::loro::engine::BlockSnapshot>,
    Option<String>,
    Vec<String>,
    Vec<(String, agaric_engine::loro::engine::PropertyValue)>,
);

fn engine_blocks(
    mat: &Materializer,
    device_id: &str,
    space_id: &str,
    ids: &[&str],
) -> Vec<EngineBlock> {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(space_id);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&space, device_id)
        .unwrap();
    let engine = guard.engine_mut();
    ids.iter()
        .map(|id| {
            (
                (*id).to_string(),
                engine.read_block(id).unwrap(),
                engine.read_deleted_at(id).unwrap(),
                engine.read_tags(id).unwrap(),
                engine.read_all_properties_typed(id).unwrap(),
            )
        })
        .collect()
}

/// A crash after a snapshot pass replays only the ops that pass did
/// not persist, and still recovers the session's state.
///
/// The session applies ops the way commands do (SQL and engine in each op's
/// own transaction, cursor untouched), runs one snapshot pass, applies more,
/// and dies without the exit save. Boot rehydrates the engine from the pass's
/// snapshot and replays from the cursor that pass left. The tail must come
/// back whole — engine and SQL equal to the session's — while the ops the
/// snapshot holds are not replayed again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_after_a_snapshot_pass_replays_only_the_tail_5418() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    const TOTAL: usize = 30;
    const SNAPSHOTTED: usize = 5;
    let device_id = "dev-5418-crash";
    let child_ids = oracle_child_ids(10);
    let mut ids: Vec<&str> = child_ids.iter().map(String::as_str).collect();
    ids.push(PAGE_ID);
    let mut snapshotted = oracle_workload(PAGE_ID, &child_ids, TOTAL);
    // Children 5..=9 are created after the pass, then moved among and edited,
    // against siblings only the snapshot holds; child 9 is edited and then
    // deleted, so SQL already shows it deleted when its edit replays.
    let tail = snapshotted.split_off(SNAPSHOTTED);
    let (pool, _dir) = test_pool().await;

    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    for op in snapshotted {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    let tail_len = tail.len();
    for op in tail {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_sql = projected_rows(&pool).await;
    // The crash: no exit save, so the tail is in the op log and SQL only.
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(
        rehydrated, 1,
        "the pass's snapshot is what boot starts from"
    );
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();

    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        engine_blocks(&boot, device_id, SPACE, &ids),
        session_engine,
        "the engine must hold every op the session applied: the ones the snapshot \
         lacks come back only through replay"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    assert_eq!(
        report.ops_replayed,
        u64::try_from(tail_len).unwrap(),
        "boot replays what the pass did not persist, not the session"
    );
    assert_eq!(
        read_cursor(&pool).await,
        i64::try_from(TOTAL).unwrap(),
        "replay catches the cursor up to the head"
    );
    boot.shutdown();
}

/// A crash that finds rows saved and the cursor behind them: a kill
/// between a pass's rows and its cursor move, or after a save that never
/// moves it (a direct `save_all_engines`). Boot must not apply the ops those rows hold a second time: a
/// replayed op is a new write, over whatever a peer wrote to the block since.
/// It still owes them the index fan-out, which the kill took with the queue.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_crash_with_rows_saved_and_the_cursor_behind_replays_only_the_tail_6521() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000006521PG";
    const SAVED: usize = 3;
    const TAIL: usize = 2;
    let device_id = "dev-6521-rows";
    let child_ids = oracle_child_ids(SAVED + TAIL);
    let mut ids: Vec<&str> = child_ids.iter().map(String::as_str).collect();
    ids.push(PAGE_ID);
    let (pool, _dir) = test_pool().await;

    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    // A command's commit, without the index fan-out it hands to the queue.
    let create = async |k: usize| {
        let payload = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(&child_ids[k]),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: None,
            index: None,
            content: format!("findable-{k}"),
        });
        let mut tx = agaric_store::db::begin_immediate_logged(&pool, "test_local_apply_6521")
            .await
            .unwrap();
        let record = agaric_store::op_log::append_local_op_in_tx(
            &mut tx,
            device_id,
            payload,
            agaric_store::db::now_ms(),
        )
        .await
        .unwrap();
        agaric_engine::apply::kernel::apply_op_projected(
            &mut tx,
            &record,
            session.loro_state(),
            false,
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
    };
    for k in 0..SAVED {
        create(k).await;
    }
    let pass =
        agaric_engine::loro::snapshot::save_all_engines(&pool, &session.loro_state().registry)
            .await;
    assert_eq!(
        (pass.persisted_through, read_cursor(&pool).await),
        (Some(i64::try_from(SAVED).unwrap()), 0),
        "the fixture: the rows hold the first ops and the cursor did not move"
    );
    for k in SAVED..SAVED + TAIL {
        create(k).await;
    }
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_sql = projected_rows(&pool).await;
    // dynamic-sql: static SQL, test-only read-back.
    let indexed_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(indexed_before, 0, "the fixture: no fan-out ran");
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();

    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        report.ops_replayed,
        u64::try_from(TAIL).unwrap(),
        "boot applies the ops no saved row holds, and no other"
    );
    assert_eq!(
        engine_blocks(&boot, device_id, SPACE, &ids),
        session_engine,
        "the engine holds what the session's did"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    // dynamic-sql: static SQL, test-only read-back.
    let indexed: Vec<String> =
        sqlx::query_scalar("SELECT stripped FROM fts_blocks ORDER BY stripped")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        indexed,
        (0..SAVED + TAIL)
            .map(|k| format!("findable-{k}"))
            .collect::<Vec<_>>(),
        "every op past the cursor gets its index fan-out, applied again or not"
    );
    boot.shutdown();
}

/// Rows under different stamps, as an older build's pass could leave
/// them: boot applies what is above the lowest, since the row carrying it
/// holds nothing later.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_applies_the_ops_above_the_lowest_stamp_6521() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const LAGGING_SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
    const PAGE_ID: &str = "01HZ00000000000000006521PH";
    let device_id = "dev-6521-lowest";
    let child_ids = oracle_child_ids(3);
    let (pool, _dir) = test_pool().await;

    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    for child in &child_ids {
        let create = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(child),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: None,
            index: None,
            content: child.clone(),
        });
        apply_like_a_command(&pool, &session, device_id, create).await;
    }
    agaric_engine::loro::snapshot::save_all_engines(&pool, &session.loro_state().registry).await;
    let empty = agaric_engine::loro::engine::LoroEngine::with_peer_id(device_id)
        .unwrap()
        .export_snapshot()
        .unwrap();
    // dynamic-sql: static SQL, test-only fixture.
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count, applied_through_seq) \
         VALUES (?, ?, 0, 0, 1)",
    )
    .bind(LAGGING_SPACE)
    .bind(empty)
    .execute(&pool)
    .await
    .unwrap();
    session.flush_background().await.unwrap();
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();

    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        report.ops_replayed, 2,
        "ops 2 and 3 are above the lagging row's stamp"
    );
    boot.shutdown();
}

/// A crash leaves ops in the replayed tail on a block, and on a page,
/// that later ops in the same tail delete. SQL already shows them deleted when
/// those ops replay, so each op must still reach the engine through the space
/// the row names, and each delete must reach it with its whole cascade.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_ops_on_blocks_deleted_later_reach_the_engine_5630() {
    use agaric_engine::loro::engine::PropertyValue;
    use agaric_store::op::{
        AddPageAliasPayload, AddTagPayload, DeleteBlockPayload, DeletePropertyPayload,
        MoveBlockPayload, RemovePageAliasPayload, RemoveTagPayload, SetPropertyPayload,
    };

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005630PG";
    const X: &str = "T5630X";
    const Y: &str = "T5630Y";
    const Z: &str = "T5630Z";
    const W: &str = "T5630W";
    const TAG0: &str = "T5630TAG0";
    const TAG1: &str = "T5630TAG1";
    let device_id = "dev-5630-crash";
    let ids = [X, Y, Z, W, PAGE_ID];
    let id = BlockId::test_id;
    let create = |block: &str, parent: &str, index: i64| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: id(block),
            block_type: "content".into(),
            parent_id: Some(id(parent)),
            position: None,
            index: Some(index),
            content: block.into(),
        })
    };
    let set_property = |key: &str, value_text: Option<&str>, value_date: Option<&str>| {
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: id(X),
            key: key.into(),
            value_text: value_text.map(str::to_owned),
            value_num: None,
            value_date: value_date.map(str::to_owned),
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        })
    };
    let snapshotted = vec![
        create(X, PAGE_ID, 0),
        create(Y, X, 0),
        create(W, PAGE_ID, 1),
        set_property("due_date", None, Some("2026-10-01")),
        OpPayload::AddTag(AddTagPayload {
            block_id: id(X),
            tag_id: id(TAG0),
        }),
        OpPayload::AddPageAlias(AddPageAliasPayload {
            page_id: id(PAGE_ID),
            alias: "old alias".into(),
        }),
    ];
    let edits_before_x_is_deleted = vec![
        OpPayload::EditBlock(EditBlockPayload {
            block_id: id(X),
            to_text: "X edited".into(),
            prev_edit: None,
            prior_text: None,
        }),
        set_property("todo_state", Some("TODO"), None),
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: id(X),
            key: "due_date".into(),
            prior: None,
        }),
        OpPayload::AddTag(AddTagPayload {
            block_id: id(X),
            tag_id: id(TAG1),
        }),
        OpPayload::RemoveTag(RemoveTagPayload {
            block_id: id(X),
            tag_id: id(TAG0),
        }),
        create(Z, X, 1),
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: id(W),
            new_parent_id: Some(id(X)),
            new_position: 3,
            new_index: Some(2),
            prior: None,
        }),
    ];
    let edits_before_the_page_is_deleted = vec![
        OpPayload::RemovePageAlias(RemovePageAliasPayload {
            page_id: id(PAGE_ID),
            alias: "old alias".into(),
        }),
        OpPayload::AddPageAlias(AddPageAliasPayload {
            page_id: id(PAGE_ID),
            alias: "new alias".into(),
        }),
    ];
    let delete = |block: &str| {
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: id(block),
        })
    };
    let (pool, _dir) = test_pool().await;

    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    for tag in [TAG0, TAG1] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', ?, NULL, 0)",
        )
        .bind(tag)
        .bind(tag)
        .execute(&pool)
        .await
        .unwrap();
    }
    for op in snapshotted {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    for op in edits_before_x_is_deleted {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let x_deleted_at = apply_like_a_command(&pool, &session, device_id, delete(X))
        .await
        .created_at
        .to_string();
    for op in edits_before_the_page_is_deleted {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let page_deleted_at = apply_like_a_command(&pool, &session, device_id, delete(PAGE_ID))
        .await
        .created_at
        .to_string();
    let page_aliases = |mat: &Materializer| {
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
        let mut guard = mat
            .loro_state()
            .registry
            .for_doc(&space, device_id)
            .unwrap();
        guard.engine_mut().read_page_aliases(PAGE_ID).unwrap()
    };
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_aliases = page_aliases(&session);
    let session_sql = projected_rows(&pool).await;
    // The crash: no exit save, so the tail is in the op log and SQL only.
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(
        rehydrated, 1,
        "the pass's snapshot is what boot starts from"
    );
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );

    let booted = engine_blocks(&boot, device_id, SPACE, &ids);
    let block = |wanted: &str| booted.iter().find(|b| b.0 == wanted).unwrap();
    let x = block(X);
    let property = |key: &str| x.4.iter().find(|(k, _)| k == key).map(|(_, v)| v);
    assert_eq!(
        x.1.as_ref().map(|s| s.content.as_str()),
        Some("X edited"),
        "the edit reached the engine"
    );
    assert_eq!(
        property("todo_state"),
        Some(&PropertyValue::Str("TODO".into())),
        "the property set reached the engine"
    );
    assert_eq!(
        property("due_date"),
        None,
        "the property delete reached the engine"
    );
    assert_eq!(
        x.3,
        vec![TAG1.to_string()],
        "the tag add and remove reached the engine"
    );
    assert_eq!(
        block(Z).1.as_ref().and_then(|s| s.parent_id.as_deref()),
        Some(X),
        "the create under X reached the engine"
    );
    assert_eq!(
        block(W).1.as_ref().and_then(|s| s.parent_id.as_deref()),
        Some(X),
        "the move under X reached the engine"
    );
    for deleted in [X, Y, Z, W] {
        assert_eq!(
            block(deleted).2.as_deref(),
            Some(x_deleted_at.as_str()),
            "{deleted} is deleted in the engine at X's delete"
        );
    }
    assert_eq!(
        block(PAGE_ID).2.as_deref(),
        Some(page_deleted_at.as_str()),
        "the page is deleted in the engine at its own delete"
    );
    assert_eq!(
        page_aliases(&boot),
        Some(vec!["new alias".to_string()]),
        "the alias remove and add reached the engine"
    );
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    assert_eq!(page_aliases(&boot), session_aliases);
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    boot.shutdown();
}

/// A block moved into a node, moved back out, then the node deleted,
/// all in the replayed tail. The node's delete is already in SQL when the
/// moves replay, so the first move lands W under a tombstone the session never
/// saw there; W must come out live, in SQL and in the engine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_move_in_move_out_then_delete_the_old_parent_5630() {
    use agaric_store::op::{DeleteBlockPayload, MoveBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005630PG";
    const A: &str = "T5630PA";
    const P: &str = "T5630PP";
    const Q: &str = "T5630PQ";
    const W: &str = "T5630PW";
    let device_id = "dev-5630-move-out";
    let ids = [A, P, Q, W, PAGE_ID];
    let id = BlockId::test_id;
    let create = |block: &str, parent: &str, index: i64| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: id(block),
            block_type: "content".into(),
            parent_id: Some(id(parent)),
            position: None,
            index: Some(index),
            content: block.into(),
        })
    };
    let move_to = |block: &str, parent: &str, index: i64| {
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: id(block),
            new_parent_id: Some(id(parent)),
            new_position: index + 1,
            new_index: Some(index),
            prior: None,
        })
    };
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    for op in [
        create(A, PAGE_ID, 0),
        create(P, PAGE_ID, 1),
        create(Q, PAGE_ID, 2),
        create(W, A, 0),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    for op in [
        move_to(W, P, 0),
        move_to(W, Q, 0),
        OpPayload::DeleteBlock(DeleteBlockPayload { block_id: id(P) }),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_sql = projected_rows(&pool).await;
    // The crash: no exit save, so the tail is in the op log and SQL only.
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(
        rehydrated, 1,
        "the pass's snapshot is what boot starts from"
    );
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );

    let w_deleted_at: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(W)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(w_deleted_at, None, "W is live in SQL, as in the session");
    let booted = engine_blocks(&boot, device_id, SPACE, &ids);
    let w = booted.iter().find(|b| b.0 == W).unwrap();
    assert_eq!(w.2, None, "W is live in the engine");
    assert_eq!(
        w.1.as_ref().and_then(|s| s.parent_id.as_deref()),
        Some(Q),
        "W sits under Q in the engine"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    boot.shutdown();
}

/// The sequence that lost a block from the maintainer's Work engine.
/// A pre-#5418 session saved its engines at exit but left the apply cursor
/// behind, so the next boot replayed the whole session onto an engine that
/// already held it. Replayed over SQL that already shows C90 deleted, AKQ's
/// move in swept it into C90's tombstone and its move out took the SQL-only
/// fallback, so the engine kept AKQ under C90 and the later purge of C90 took
/// AKQ with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_over_an_engine_ahead_of_the_cursor_keeps_an_outdented_block_through_the_purge_5670()
{
    use agaric_store::op::{DeleteBlockPayload, MoveBlockPayload, PurgeBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005670PG";
    const BKK: &str = "T5670BKK";
    const C90: &str = "T5670C90";
    const AKQ: &str = "T5670AKQ";
    let device_id = "dev-5670";
    let id = BlockId::test_id;
    let create = |block: &str, parent: &str, index: i64| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: id(block),
            block_type: "content".into(),
            parent_id: Some(id(parent)),
            position: None,
            index: Some(index),
            content: block.into(),
        })
    };
    let move_to = |block: &str, parent: &str, index: i64| {
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: id(block),
            new_parent_id: Some(id(parent)),
            new_position: index + 1,
            new_index: Some(index),
            prior: None,
        })
    };
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    let mut seqs = Vec::new();
    for op in [
        create(BKK, PAGE_ID, 0),
        create(C90, PAGE_ID, 1),
        move_to(C90, BKK, 0),
        create(AKQ, BKK, 1),
        move_to(AKQ, C90, 0),
        move_to(AKQ, BKK, 0),
        OpPayload::DeleteBlock(DeleteBlockPayload { block_id: id(C90) }),
    ] {
        seqs.push(
            apply_like_a_command(&pool, &session, device_id, op)
                .await
                .seq,
        );
    }
    // The exit save of a pre-#5418 build: every engine persisted, the cursor
    // left before the session, and the row's stamp no higher than that cursor.
    // Boot applies what is above the stamp.
    let pass =
        agaric_engine::loro::snapshot::save_all_engines(&pool, &session.loro_state().registry)
            .await;
    assert_eq!(pass.saved, 1, "the exit save persists the one space");
    set_cursor(&pool, seqs[0] - 1).await;
    // dynamic-sql: static SQL, test-only fixture.
    sqlx::query("UPDATE loro_doc_state SET applied_through_seq = ?")
        .bind(seqs[0] - 1)
        .execute(&pool)
        .await
        .unwrap();
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(rehydrated, 1, "boot starts from the saved engine");
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        report.ops_replayed,
        u64::try_from(seqs.len()).unwrap(),
        "the whole session replays onto the engine that holds it"
    );
    apply_like_a_command(
        &pool,
        &boot,
        device_id,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: id(C90),
            space_id: None,
            descendants: Vec::new(),
            page_id: None,
        }),
    )
    .await;
    boot.flush_background().await.unwrap();

    // Every block the engine holds, against every row SQL holds, as
    // `id -> (parent, deleted)`.
    let engine: std::collections::BTreeMap<String, (Option<String>, bool)> = {
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
        let mut guard = registry.for_doc(&space, device_id).unwrap();
        let engine = guard.engine_mut();
        engine
            .live_blocks_preorder()
            .iter()
            .map(|block| {
                let block = block.as_str();
                let parent = engine.read_block(block).unwrap().unwrap().parent_id;
                let deleted = engine.read_deleted_at(block).unwrap().is_some();
                (block.to_owned(), (parent, deleted))
            })
            .collect()
    };
    let sql: std::collections::BTreeMap<String, (Option<String>, bool)> =
        sqlx::query_as::<_, (String, Option<String>, bool)>(
            "SELECT id, parent_id, deleted_at IS NOT NULL FROM blocks WHERE id <> ?",
        )
        .bind(SPACE)
        .fetch_all(&pool)
        .await
        .unwrap()
        .into_iter()
        .map(|(block, parent, deleted)| (block, (parent, deleted)))
        .collect();
    assert_eq!(
        engine.get(AKQ),
        Some(&(Some(BKK.to_owned()), false)),
        "AKQ survives C90's purge, live under BKK in the engine"
    );
    assert_eq!(engine, sql, "the engine and SQL hold the same tree");
    boot.shutdown();
}

/// The crash: `session` dies without the exit save, so its tail is in
/// the op log and SQL only. Then boot: rehydrate the `spaces` engines the last
/// snapshot pass persisted, and recover.
async fn crash_and_boot(
    pool: &SqlitePool,
    session: Materializer,
    device_id: &str,
    spaces: usize,
) -> Materializer {
    session.shutdown();
    drop(session);
    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(
        rehydrated, spaces,
        "the pass's snapshot is what boot starts from"
    );
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(pool, device_id, &boot, registry)
        .await
        .unwrap();
    boot.flush_background().await.unwrap();
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    boot
}

/// A content block `block` under `parent` at `index`, its content its id.
fn create_under(block: &str, parent: &str, index: i64) -> OpPayload {
    OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id(block),
        block_type: "content".into(),
        parent_id: Some(BlockId::test_id(parent)),
        position: None,
        index: Some(index),
        content: block.into(),
    })
}

/// A delete and a purge in the replayed tail, of a block the snapshot
/// holds. SQL no longer has the row, so neither op can name its space from
/// it; the purge must still reach the engine that holds the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_delete_then_purge_reaches_the_engine_5647() {
    use agaric_store::op::{DeleteBlockPayload, PurgeBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005647PG";
    const X: &str = "T5647X";
    const Y: &str = "T5647Y";
    const Z: &str = "T5647Z";
    let device_id = "dev-5647-purge";
    let ids = [X, Y, Z, PAGE_ID];
    let x = BlockId::test_id(X);
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    // Z sits before X, so the purge leaves no gap in the page's positions
    // for the end-of-replay reproject to close.
    for op in [
        create_under(X, PAGE_ID, 0),
        create_under(Y, X, 0),
        create_under(Z, PAGE_ID, 0),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    for op in [
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: x.clone(),
        }),
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: x,
            space_id: None,
            descendants: Vec::new(),
            page_id: None,
        }),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_sql = projected_rows(&pool).await;

    let boot = crash_and_boot(&pool, session, device_id, 1).await;

    let booted = engine_blocks(&boot, device_id, SPACE, &ids);
    for purged in [X, Y] {
        let block = booted.iter().find(|b| b.0 == purged).unwrap();
        assert_eq!(block.1, None, "{purged} is purged from the engine");
    }
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    boot.shutdown();
}

/// A restore in the replayed tail of a block deleted before the
/// snapshot, with its child, under a parent deleted after it. SQL already
/// holds the restore, so no row still carries the delete's timestamp and the
/// parent is live; the engine must still get the child and the parent back.
/// With `delete_again`, a later tail op deletes the block once more, or its
/// parent with it, so SQL holds that delete when the restore replays. With
/// `parent_in_tail`, the parent's first delete is a tail op too.
async fn crash_tail_restore(parent_in_tail: bool, delete_again: Option<&str>) {
    use agaric_store::op::{DeleteBlockPayload, RestoreBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005647PG";
    const P: &str = "T5647RP";
    const X: &str = "T5647RX";
    const Y: &str = "T5647RY";
    const Z: &str = "T5647RZ";
    let device_id = "dev-5647-restore";
    let ids = [P, X, Y, Z, PAGE_ID];
    let delete = |block: &str| {
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id(block),
        })
    };
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    for op in [
        create_under(P, PAGE_ID, 0),
        create_under(X, P, 0),
        create_under(Y, X, 0),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let x_deleted_at = apply_like_a_command(&pool, &session, device_id, delete(X))
        .await
        .created_at;
    if !parent_in_tail {
        apply_like_a_command(&pool, &session, device_id, delete(P)).await;
    }
    apply_like_a_command(&pool, &session, device_id, create_under(Z, PAGE_ID, 1)).await;
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    if parent_in_tail {
        apply_like_a_command(&pool, &session, device_id, delete(P)).await;
    }
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::test_id(X),
        deleted_at_ref: x_deleted_at,
    });
    apply_like_a_command(&pool, &session, device_id, restore).await;
    let deleted_again_at = match delete_again {
        Some(block) => Some(
            apply_like_a_command(&pool, &session, device_id, delete(block))
                .await
                .created_at
                .to_string(),
        ),
        None => None,
    };
    let session_engine = engine_blocks(&session, device_id, SPACE, &ids);
    let session_sql = projected_rows(&pool).await;

    let boot = crash_and_boot(&pool, session, device_id, 1).await;

    let booted = engine_blocks(&boot, device_id, SPACE, &ids);
    let deleted_at = |wanted: &str| booted.iter().find(|b| b.0 == wanted).unwrap().2.clone();
    let parent_deleted_at = deleted_again_at.clone().filter(|_| delete_again == Some(P));
    assert_eq!(
        deleted_at(P),
        parent_deleted_at,
        "{P} carries the restore, the later delete, and nothing older"
    );
    for restored in [X, Y] {
        assert_eq!(
            deleted_at(restored),
            deleted_again_at,
            "{restored} carries the restore, the later delete, and nothing older"
        );
    }
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    boot.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_restore_of_a_block_deleted_before_the_snapshot_5647() {
    crash_tail_restore(false, None).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_restore_then_delete_again_5647() {
    crash_tail_restore(false, Some("T5647RX")).await;
}

/// The restore of the block un-deletes its parent, and the tail then deletes
/// the parent with everything in it. The engine must get that delete for the
/// block and its child too, or a peer shows them again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_restore_then_delete_of_the_parent() {
    crash_tail_restore(false, Some("T5647RP")).await;
}

/// The parent's delete found the block already in the trash and left it out.
/// SQL has the block back when that delete replays, and must not lose it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_delete_of_the_parent_then_restore() {
    crash_tail_restore(true, None).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_delete_of_the_parent_then_restore_then_delete_again() {
    crash_tail_restore(true, Some("T5647RX")).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_delete_of_the_parent_then_restore_then_delete_of_the_parent() {
    crash_tail_restore(true, Some("T5647RP")).await;
}

/// A page moved to another space in the replayed tail, and with
/// `delete_after` deleted there later in the tail. SQL already names the new
/// space when the move replays (or, deleted, resolves none), so the move must
/// still prune the old space's doc and seed the new one, rows tombstoned
/// since included, and the row trashed before the move tombstoned at its own
/// delete. With `same_ms` the move is stamped in the millisecond the
/// row was trashed, a tie that `deleted_at` cannot order against the move.
/// `restored_before` is trashed and restored in the tail ahead of the move,
/// when the engine SQL names does not hold it yet.
async fn crash_tail_space_move(restored_before: Option<&str>, delete_after: bool, same_ms: bool) {
    use agaric_store::op::{
        DeleteBlockPayload, RestoreBlockPayload, SPACE_PROPERTY_KEY, SetPropertyPayload,
    };

    const S1: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const S2: &str = "01BX5ZZKBKACTAV9WEVGEMMVRZ";
    const A: &str = "01HZ0000000000000000005647";
    // B's id sorts before A's, so the hydrated A follows B in S2 whether its
    // seed reads the position SQL held at the move or the one the move's
    // reprojection left, which is what replay's hydration reads.
    const B: &str = "01HZ0000000000000000005640";
    const C: &str = "T5647SC";
    const D: &str = "T6080SD";
    let device_id = "dev-5647-space-move";
    let ids = [A, B, C, D];
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, S1, A).await;
    seed_space_and_page(&pool, session.loro_state(), device_id, S2, B).await;
    apply_like_a_command(&pool, &session, device_id, create_under(C, A, 0)).await;
    apply_like_a_command(&pool, &session, device_id, create_under(D, A, 1)).await;
    let trash_d = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::test_id(D),
    });
    let trashed_at = apply_like_a_command(&pool, &session, device_id, trash_d)
        .await
        .created_at;
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 2, "the pass persists both spaces");
    if let Some(block) = restored_before {
        let trash = OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id(block),
        });
        let deleted_at_ref = apply_like_a_command(&pool, &session, device_id, trash)
            .await
            .created_at;
        let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id(block),
            deleted_at_ref,
        });
        apply_like_a_command(&pool, &session, device_id, restore).await;
    }
    let move_at = if same_ms {
        trashed_at
    } else {
        agaric_store::db::now_ms()
    };
    let move_to_s2 = OpPayload::SetProperty(SetPropertyPayload {
        block_id: BlockId::test_id(A),
        key: SPACE_PROPERTY_KEY.into(),
        value_text: None,
        value_num: None,
        value_date: None,
        value_ref: Some(BlockId::test_id(S2)),
        value_bool: None,
        prior: None,
        value_list: None,
    });
    apply_like_a_command_at(&pool, &session, device_id, move_to_s2, move_at).await;
    let deleted_at = if delete_after {
        let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id(A),
        });
        let at = apply_like_a_command(&pool, &session, device_id, delete)
            .await
            .created_at;
        Some(at.to_string())
    } else {
        None
    };
    let session_s1 = engine_blocks(&session, device_id, S1, &ids);
    let session_s2 = engine_blocks(&session, device_id, S2, &ids);
    let session_sql = projected_rows(&pool).await;

    let boot = crash_and_boot(&pool, session, device_id, 2).await;

    let booted_s1 = engine_blocks(&boot, device_id, S1, &ids);
    let booted_s2 = engine_blocks(&boot, device_id, S2, &ids);
    let block = |engine: &[EngineBlock], wanted: &str| {
        engine.iter().find(|b| b.0 == wanted).unwrap().clone()
    };
    for moved in [A, C] {
        assert_eq!(
            block(&booted_s1, moved).1,
            None,
            "{moved} left the old space's doc"
        );
        let in_s2 = block(&booted_s2, moved);
        assert!(in_s2.1.is_some(), "{moved} is in the new space's doc");
        assert_eq!(
            in_s2.2, deleted_at,
            "{moved} carries the later delete, if any"
        );
    }
    let trashed = block(&booted_s2, D);
    assert_eq!(
        (block(&booted_s1, D).1, trashed.1.is_some(), trashed.2),
        (None, true, Some(trashed_at.to_string())),
        "{D}, trashed before the move, is only in the new space's doc, tombstoned at its delete"
    );
    assert_eq!(
        booted_s1, session_s1,
        "the old doc must match the session's"
    );
    assert_eq!(
        booted_s2, session_s2,
        "the new doc must match the session's"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    boot.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_space_move_reaches_the_engine_5647() {
    crash_tail_space_move(None, false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_space_move_then_delete_reaches_the_engine_5647() {
    crash_tail_space_move(None, true, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_space_move_in_the_millisecond_of_a_delete_6080() {
    crash_tail_space_move(None, false, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_page_restored_then_moved_to_another_space() {
    crash_tail_space_move(Some("01HZ0000000000000000005647"), false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_block_restored_then_its_page_moved_to_another_space() {
    crash_tail_space_move(Some("T5647SC"), false, false).await;
}

/// `(id, filename, fs_path, created_at)` of every `attachments` row, by id.
async fn attachment_rows(pool: &SqlitePool) -> Vec<(String, String, String, i64)> {
    sqlx::query_as("SELECT id, filename, fs_path, created_at FROM attachments ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

/// Attachment ops in a crashed tail reach the engine on replay, and
/// leave it agreeing with SQL. The delete's row is gone by then, so it finds
/// its block through the engine that holds the entry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_tail_attachment_ops_reach_the_engine_5608() {
    use agaric_store::op::{
        AddAttachmentPayload, DeleteAttachmentPayload, RenameAttachmentPayload,
    };

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005608PG";
    const X: &str = "T5608X";
    let device_id = "dev-5608-replay";
    let add = |att: &str| {
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::test_id(att),
            block_id: BlockId::test_id(X),
            mime_type: "image/png".into(),
            filename: format!("{att}.png"),
            size_bytes: 4,
            fs_path: format!("attachments/{att}"),
            content_hash: None,
        })
    };
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    // Neither add is replayed, so A2's row is gone when its delete replays.
    for op in [create_under(X, PAGE_ID, 0), add("T5608A2"), add("T5608A1")] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    for op in [
        OpPayload::RenameAttachment(RenameAttachmentPayload {
            attachment_id: BlockId::test_id("T5608A1"),
            old_filename: "T5608A1.png".into(),
            new_filename: "renamed.png".into(),
        }),
        OpPayload::DeleteAttachment(DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("T5608A2"),
            fs_path: "attachments/T5608A2".into(),
            filename: "T5608A2.png".into(),
        }),
        add("T5608A3"),
    ] {
        apply_like_a_command(&pool, &session, device_id, op).await;
    }
    let engine_entries = |mat: &Materializer| {
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
        let mut guard = mat
            .loro_state()
            .registry
            .for_doc(&space, device_id)
            .unwrap();
        guard.engine_mut().read_attachments(X).unwrap()
    };
    let session_engine = engine_entries(&session);
    let session_sql = attachment_rows(&pool).await;
    assert_eq!(
        session_sql.iter().map(|r| r.1.as_str()).collect::<Vec<_>>(),
        vec!["renamed.png", "T5608A3.png"],
        "the session's rows"
    );

    let boot = crash_and_boot(&pool, session, device_id, 1).await;

    let booted = engine_entries(&boot);
    let states: Vec<(String, String, bool)> = booted
        .iter()
        .flatten()
        .map(|e| {
            (
                e.attachment_id.clone(),
                e.fields.filename.clone(),
                e.deleted_at.is_some(),
            )
        })
        .collect();
    assert_eq!(
        states,
        vec![
            ("T5608A1".to_owned(), "renamed.png".to_owned(), false),
            ("T5608A2".to_owned(), "T5608A2.png".to_owned(), true),
            ("T5608A3".to_owned(), "T5608A3.png".to_owned(), false),
        ],
        "the rename, the delete and the add reached the engine"
    );
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    assert_eq!(
        attachment_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    boot.shutdown();
}

/// A replayed op that exhausted its retries comes back from the
/// retry queue. A later op in the same tail deleted its block, which only
/// replay routing still resolves a space through, so the retry must keep it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retried_replay_op_keeps_replay_routing_5647() {
    use agaric_engine::materializer::{MaterializeTask, retry_queue};
    use agaric_store::op::DeleteBlockPayload;

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005647PG";
    const X: &str = "T5647QX";
    let device_id = "dev-5647-retry";
    let (pool, _dir) = test_pool().await;
    let session = Materializer::new(pool.clone());
    seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
    apply_like_a_command(&pool, &session, device_id, create_under(X, PAGE_ID, 0)).await;
    let saved = agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session)
        .await
        .saved;
    assert_eq!(saved, 1, "the pass persists the one space");
    let edit = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::test_id(X),
        to_text: "X edited".into(),
        prev_edit: None,
        prior_text: None,
    });
    let edit = apply_like_a_command(&pool, &session, device_id, edit).await;
    let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::test_id(X),
    });
    let deleted_at = apply_like_a_command(&pool, &session, device_id, delete)
        .await
        .created_at
        .to_string();
    let session_engine = engine_blocks(&session, device_id, SPACE, &[X]);
    let session_sql = projected_rows(&pool).await;
    session.shutdown();
    drop(session);

    let boot = Materializer::new(pool.clone());
    let registry = &boot.loro_state().registry;
    let rehydrated = agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    assert_eq!(
        rehydrated, 1,
        "the pass's snapshot is what boot starts from"
    );
    // The edit's replay failed past its retries and the delete's replay
    // applied, moving the cursor past both.
    let failed = MaterializeTask::ReplayApplyOp(
        std::sync::Arc::new(edit.clone()),
        Some(agaric_engine::apply::kernel::ReplayDirtyParents::new()),
    );
    retry_queue::record_failure(&pool, &failed, "injected #5647", boot.metrics())
        .await
        .unwrap();
    set_cursor(&pool, edit.seq).await;
    let report = replay_unmaterialized_ops(&pool, &boot).await.unwrap();
    assert_eq!(report.ops_replayed, 1, "replay applies the delete alone");
    sqlx::query("UPDATE materializer_retry_queue SET next_attempt_at = 0")
        .execute(&pool)
        .await
        .unwrap();
    let re_enqueued = retry_queue::sweep_once(&pool, &pool, &boot).await.unwrap();
    assert_eq!(re_enqueued, 1, "the sweep re-enqueues the edit");
    boot.flush_foreground().await.unwrap();
    boot.flush_background().await.unwrap();

    let booted = engine_blocks(&boot, device_id, SPACE, &[X]);
    assert_eq!(
        booted[0].1.as_ref().map(|s| s.content.as_str()),
        Some("X edited"),
        "the retried edit reached the engine"
    );
    assert_eq!(
        booted[0].2.as_deref(),
        Some(deleted_at.as_str()),
        "X stays deleted"
    );
    assert_eq!(
        booted, session_engine,
        "the engine must match the session's"
    );
    assert_eq!(
        projected_rows(&pool).await,
        session_sql,
        "SQL must match the session's"
    );
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM materializer_retry_queue")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0, "the retry that applied clears its row");
    boot.shutdown();
}

/// One bad op inside a chunk. The chunk's transaction rolls back and
/// the consumer re-applies its ops one at a time, so the bad op alone lands in
/// the retry queue, every sibling applies, and the cursor passes all of them:
/// the outcome one task per op produced. A chunk persisted as a batch would
/// leave eleven retry rows; a chunk dropped whole would leave no children.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_op_inside_a_chunk_keeps_the_per_op_outcome_5418() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    let device_id = "dev-5418-badop";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space_and_page(&pool, mat.loro_state(), device_id, SPACE, PAGE_ID).await;

    let create = |k: usize| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(&format!("B5418{k:05}")),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: None,
            index: Some(i64::try_from(k).unwrap()),
            content: format!("c{k}"),
        })
    };
    for k in 0..5 {
        append_local_op(&pool, device_id, create(k)).await.unwrap();
    }
    // seq 6: the engine takes the create, then this trigger rejects its SQL
    // projection on every attempt.
    sqlx::query(
        "CREATE TRIGGER reject_5418 BEFORE INSERT ON blocks WHEN NEW.id = 'B541800099' \
         BEGIN SELECT RAISE(ABORT, 'injected #5418'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    let bad = append_local_op(&pool, device_id, create(99)).await.unwrap();
    assert_eq!(bad.seq, 6);
    for k in 5..10 {
        append_local_op(&pool, device_id, create(k)).await.unwrap();
    }

    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(report.ops_replayed, 11);
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        read_cursor(&pool).await,
        11,
        "cursor passes the bad op (MAX)"
    );

    let children: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT id FROM blocks WHERE parent_id = ? ORDER BY position",
    )
    .bind(PAGE_ID)
    .fetch_all(&pool)
    .await
    .unwrap();
    let expected: Vec<String> = (0..10).map(|k| format!("B5418{k:05}")).collect();
    assert_eq!(
        children, expected,
        "every sibling of the bad op applied, in op order"
    );
    let orphan_id = BlockId::test_id(&format!("B5418{:05}", 99))
        .as_str()
        .to_string();
    let orphans: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(&orphan_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(orphans, 0, "the bad op never lands");

    // Apply-op rows only: the background fan-out for the bad record may
    // persist its own per-block rows, and its timing is not this test's.
    let retry_rows: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT task_kind FROM materializer_retry_queue WHERE task_kind LIKE '%ApplyOp:%'",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        retry_rows,
        vec![format!("ReplayApplyOp:6:{device_id}")],
        "exactly the bad op is persisted for the sweeper, as a replayed op (#5647)"
    );
    // The failed chunk rewinds the engine with its SQL: the bad create's
    // engine half must not outlive the rolled-back transaction.
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&space, device_id)
        .unwrap();
    assert!(
        !guard.engine_mut().contains_block(&orphan_id),
        "the engine never keeps the op SQL rejected"
    );
    drop(guard);
    mat.shutdown();
}

/// A delete's descendant cohort reaches the engine with the
/// delete, so a purge behind it in the same chunk finds the cohort mirrored.
/// Mirrored only after the chunk's commit, the purge would have removed the
/// subtree first and the fan-out would meter each child as a block missing
/// from the engine. Counter-delta test on the process-global
/// `sql_only_fallback` count: run under nextest.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_then_purge_meters_no_fallback_5418() {
    use agaric_store::op::{DeleteBlockPayload, PurgeBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    let device_id = "dev-5418-purge";
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space_and_page(&pool, mat.loro_state(), device_id, SPACE, PAGE_ID).await;

    for (id, parent) in [("D5418P", PAGE_ID), ("D5418C", "D5418P")] {
        let create = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(id),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id(parent)),
            position: None,
            index: Some(0),
            content: id.into(),
        });
        append_local_op(&pool, device_id, create).await.unwrap();
    }
    let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::test_id("D5418P"),
    });
    append_local_op(&pool, device_id, delete).await.unwrap();
    let purge = OpPayload::PurgeBlock(PurgeBlockPayload {
        block_id: BlockId::test_id("D5418P"),
        space_id: None,
        descendants: Vec::new(),
        page_id: None,
    });
    append_local_op(&pool, device_id, purge).await.unwrap();

    let before = agaric_engine::apply::sql_only_fallback::count();
    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    let fallbacks = agaric_engine::apply::sql_only_fallback::count() - before;
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(fallbacks, 0, "the delete's cohort mirrors before the purge");
    let left: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM blocks WHERE id IN ('D5418P', 'D5418C')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(left, 0, "the purge removes the subtree");
    mat.shutdown();
}

/// Replay `P` with children `C1, C2`, padding edits up to the chunk
/// boundary, `DeleteBlock(P)` as the last op of the first chunk, then
/// `RestoreBlock(P)` and a create of `N` under `P` at live index 1, the two
/// in one chunk. Returns `P`'s children ordered by `position`.
async fn replay_restore_then_create(per_op: bool) -> Vec<String> {
    use agaric_store::op::{DeleteBlockPayload, RestoreBlockPayload};

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000005418PG";
    let device_id = "dev-5418-restore";
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space_and_page(&pool, mat.loro_state(), device_id, SPACE, PAGE_ID).await;

    let create = |id: &str, parent: &str, index: i64| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(id),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id(parent)),
            position: None,
            index: Some(index),
            content: id.into(),
        })
    };
    for (id, parent, index) in [("R5418P", PAGE_ID, 0), ("R5418C1", "R5418P", 0)] {
        append_local_op(&pool, device_id, create(id, parent, index))
            .await
            .unwrap();
    }
    append_local_op(&pool, device_id, create("R5418C2", "R5418P", 1))
        .await
        .unwrap();
    let mut seq = 3;
    while seq < REPLAY_CHUNK_SIZE - 1 {
        let edit = OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("R5418C1"),
            to_text: format!("edit {seq}"),
            prev_edit: None,
            prior_text: None,
        });
        seq = append_local_op(&pool, device_id, edit).await.unwrap().seq;
    }
    let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::test_id("R5418P"),
    });
    let deleted = append_local_op(&pool, device_id, delete).await.unwrap();
    assert_eq!(
        deleted.seq, REPLAY_CHUNK_SIZE,
        "the delete closes chunk one"
    );
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::test_id("R5418P"),
        deleted_at_ref: deleted.created_at,
    });
    append_local_op(&pool, device_id, restore).await.unwrap();
    append_local_op(&pool, device_id, create("R5418N", "R5418P", 1))
        .await
        .unwrap();

    let report = if per_op {
        replay_unmaterialized_ops_per_op(&pool, &mat).await.unwrap()
    } else {
        replay_unmaterialized_ops(&pool, &mat).await.unwrap()
    };
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    let children = sqlx::query_scalar::<_, String>(
        "SELECT id FROM blocks WHERE parent_id = 'R5418P' AND deleted_at IS NULL \
         ORDER BY position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    mat.shutdown();
    children
}

/// A restore's descendant cohort reaches the engine with the
/// restore, so a create under the restored block in the same chunk lands at
/// live index 1, between `C1` and `C2`, as it does per op. Mirrored only after
/// the chunk's commit, the create would still see both tombstoned and land
/// after them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_after_restore_matches_per_op_oracle_5418() {
    let expected = ["R5418C1", "R5418N", "R5418C2"].map(String::from).to_vec();
    assert_eq!(
        replay_restore_then_create(true).await,
        expected,
        "per-op oracle: N lands at live index 1"
    );
    assert_eq!(
        replay_restore_then_create(false).await,
        expected,
        "chunked replay must place N where the per-op replay does"
    );
}

/// `recover_at_boot` runs replay (step 1.5) before draft
/// recovery (step 2). After the call, replayed ops are applied AND the
/// draft recovery has run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_at_boot_includes_replay_step() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-c2b-boot";

    // Seed 5 unmaterialized create_block ops.
    let mut block_ids: Vec<String> = Vec::new();
    for i in 1..=5 {
        let bid = format!("BOOT_BLK_{i}");
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&bid),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("boot-{i}"),
            }),
        )
        .await
        .unwrap();
        block_ids.push(bid);
    }

    // Add a draft for a block that exists in `blocks` (we must insert
    // it manually because replay applies via the materializer queue,
    // and the draft path requires the row to exist before flushing).
    // The id must be alphanumeric per the draft-recovery shape check.
    let draft_block_id = "BOOTDRAFTBLK";
    insert_test_block(&pool, draft_block_id, "old draft target").await;
    save_draft(&pool, device_id, draft_block_id, "draft content", None)
        .await
        .unwrap();

    let report = recover_at_boot_test(&pool, device_id).await.unwrap();

    assert_eq!(
        report.ops_replayed, 5,
        "all 5 seeded ops should be replayed",
    );
    assert!(
        report.replay_errors.is_empty(),
        "replay must not error: {:?}",
        report.replay_errors,
    );
    assert_eq!(
        report.drafts_recovered,
        vec![draft_block_id.to_string()],
        "draft recovery still runs after replay",
    );

    // Blocks created by the replayed ops must be visible.
    for bid in &block_ids {
        let exists: Option<String> = sqlx::query_scalar("SELECT id FROM blocks WHERE id = ?")
            .bind(bid)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(exists.is_some(), "replayed block {bid} must exist");
    }
    // The recovered draft's synthetic edit op (seq 6) is now also
    // dispatched as a foreground ApplyOp, so the cursor covers it too —
    // before the fix it stopped at the last replayed op (5) and the
    // synthetic op was never engine-applied.
    assert_eq!(
        read_cursor(&pool).await,
        6,
        "cursor must advance over the replayed ops AND the synthetic draft op (#620)",
    );
}

/// A "second crash" mid-replay must not double-apply ops on the
/// next boot. Simulated by running replay, dropping the materializer,
/// then running replay again on the same DB.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_progress_marker_survives_second_crash() {
    let (pool, _dir) = test_pool().await;
    let device_id = "dev-c2b-crash";

    for i in 1..=10 {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(&format!("CRASH_BLK_{i:02}")),
                block_type: "content".into(),
                parent_id: None,
                position: Some(i),
                index: None,
                content: format!("crash-{i}"),
            }),
        )
        .await
        .unwrap();
    }

    // First "boot": run replay, then simulate a crash by shutting
    // down + dropping the materializer.
    {
        let mat = Materializer::new(pool.clone());
        let r = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
        assert_eq!(r.ops_replayed, 10);
        assert_eq!(read_cursor(&pool).await, 10);
        mat.shutdown();
    }

    let blocks_first: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blocks_first, 10);

    // Second "boot": fresh materializer, fresh replay invocation. The
    // cursor was persisted to disk so this run sees zero work.
    {
        let mat = Materializer::new(pool.clone());
        let r = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
        assert_eq!(
            r.ops_replayed, 0,
            "cursor at 10 means second-boot replay is a no-op",
        );
        assert_eq!(
            read_cursor(&pool).await,
            10,
            "cursor preserved across boots"
        );
        mat.shutdown();
    }

    let blocks_second: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        blocks_second, blocks_first,
        "no double-apply: block count must be unchanged across the second replay",
    );
}

// =====================================================================
// Boot-replay sibling-order regression.
//
// Boot replay re-drives every op past the apply cursor through the
// FULL `apply_op` path (foreground queue → `apply_op_tx` in-tx engine
// apply → commit → post-commit fanout). Before #603, each replayed op
// was ALSO re-applied post-commit via the legacy position path
// (`dispatch_for_record` → `merge::engine_apply`), which ignored the
// new-scheme `index`/`new_index` and converged engine sibling order
// toward ULID (creation) order — scrambling insert-above/move orders
// on every boot.
// =====================================================================

/// New-scheme creates + a move replayed via the apply-cursor path must
/// leave the engine sibling order equal to SQL `ORDER BY position`,
/// and equal to the user's order — NOT ULID order.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_replay_preserves_new_scheme_sibling_order_603() {
    use agaric_engine::loro::doc_key::DocKey;

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
    const PAGE_ID: &str = "01HZ00000000000000000603PG";
    // Creation (ULID) order: A < B < C; expected final order is the
    // REVERSE so legacy-path convergence toward ULID order is caught.
    const BLOCK_A: &str = "01HZ00000000000000000603QA";
    const BLOCK_B: &str = "01HZ00000000000000000603QB";
    const BLOCK_C: &str = "01HZ00000000000000000603QC";
    let device_id = "dev-replay-order-603";

    let (pool, _dir) = test_pool().await;
    // Construct the materializer up front — its per-instance
    // LoroState is the registry both the engine seeding below and the
    // boot-replay pipeline mutate (no process global).
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    // Seed SQL: space block + page with `blocks.space_id` set (#533
    // column-only membership), and seed the engine with the same page.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    // `blocks.space_id` REFERENCES spaces(id) since migration 0089 —
    // register the space before stamping memberships.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'page', 'P', NULL, 0, ?, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    // Boot replay re-applies ops over ALREADY-materialized SQL (the
    // prior session's local commands wrote the rows; only the engine
    // is behind). Seed the children as the prior session left them —
    // full rows with `page_id`/`space_id` and final positions —
    // so each replayed op's in-tx space resolution stays on the engine
    // path (a MoveBlock anchors on the moved block itself).
    for (id, pos) in [(BLOCK_C, 1_i64), (BLOCK_B, 2), (BLOCK_A, 3)] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                 space_id) \
             VALUES (?, 'content', 'c', ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(PAGE_ID)
        .bind(pos)
        .bind(PAGE_ID)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    }
    {
        let space = DocKey::from_stored(SPACE);
        let mut guard = state.registry.for_doc(&space, device_id).unwrap();
        guard
            .engine_mut()
            .apply_create_block(PAGE_ID, "page", "P", None, 0)
            .unwrap();
    }

    // Append the session's ops WITHOUT materialising (the apply cursor
    // stays at 0, exactly like a session whose local commands never
    // advanced it): A appended, B insert-above (→ [B, A]), C between
    // (→ [B, C, A]), then C moved to the top (→ [C, B, A]).
    let new_scheme_create = |block_id: &str, index: i64| {
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(block_id),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: None,
            index: Some(index),
            content: "c".into(),
        })
    };
    for payload in [
        new_scheme_create(BLOCK_A, 0),
        new_scheme_create(BLOCK_B, 0),
        new_scheme_create(BLOCK_C, 1),
        OpPayload::MoveBlock(agaric_store::op::MoveBlockPayload {
            block_id: BlockId::from_trusted(BLOCK_C),
            new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            new_position: 99, // junk legacy breadcrumb — routing must use new_index
            new_index: Some(0),
            prior: None,
        }),
    ] {
        append_local_op(&pool, device_id, payload).await.unwrap();
    }
    assert_eq!(read_cursor(&pool).await, 0, "nothing materialised yet");

    // Boot-replay: walk `op_log WHERE seq > cursor` through the real
    // foreground queue (the `mat` constructed at the top, whose state
    // holds the seeded engine).
    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(report.ops_replayed, 4);
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(
        read_cursor(&pool).await,
        4,
        "cursor advanced through the move"
    );
    mat.shutdown();

    let expected = vec![
        BLOCK_C.to_string(),
        BLOCK_B.to_string(),
        BLOCK_A.to_string(),
    ];

    // Engine sibling order must be the user's order…
    let engine_order: Vec<String> = {
        let space = DocKey::from_stored(SPACE);
        let mut guard = state.registry.for_doc(&space, device_id).unwrap();
        guard
            .engine_mut()
            .children_ordered_block_ids(Some(PAGE_ID))
            .unwrap()
    };
    assert_eq!(
        engine_order, expected,
        "boot replay must preserve the user's sibling order (reverse of \
         ULID order) — legacy-path re-apply would converge toward [A, B, C]",
    );

    // …and SQL `ORDER BY position` must agree with the engine.
    let sql_order: Vec<String> = sqlx::query_as::<_, (String,)>(
        "SELECT id FROM blocks WHERE parent_id = ? ORDER BY position, id",
    )
    .bind(PAGE_ID)
    .fetch_all(&pool)
    .await
    .unwrap()
    .into_iter()
    .map(|(id,)| id)
    .collect();
    assert_eq!(
        sql_order, expected,
        "SQL ORDER BY position must match the engine order after replay",
    );
}

/// Boot replay must reproject each touched parent group ONCE from the
/// engine's FINAL state, and that batched reproject must be correct even when
/// the replayed ops span MORE THAN ONE read-chunk (`REPLAY_CHUNK_SIZE = 200`).
///
/// Seeds a page with >200 children (so the replay walk pages across the chunk
/// boundary), all appended in creation order, then a `MoveBlock` that moves the
/// LAST child to index 0. The children's SQL rows are pre-seeded (as a prior
/// session's already-materialized rows) with DELIBERATELY WRONG positions in
/// plain creation order — so if the end-of-replay reproject did NOT run (or ran
/// per-op against intermediate state), the SQL `position` order would disagree
/// with the engine's final sibling order. After replay we assert the engine
/// order and the SQL `ORDER BY position` order AGREE and match the expected
/// final order (the moved child first), proving the suppress-then-drain
/// batching yields the right SQL positions across a multi-chunk replay.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_replay_reprojects_batched_over_chunk_boundary_2295() {
    use agaric_engine::loro::doc_key::DocKey;

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000002295PG";
    // More than REPLAY_CHUNK_SIZE (200): 250 creates + 1 move = 251 ops,
    // spanning chunks [1..=200] and [201..=251].
    const N: usize = 250;
    let device_id = "dev-replay-2295";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    // Space block + registered space + page with `space_id`.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'page', 'P', NULL, 0, ?, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();

    // Stable child ids in creation order.
    let child_ids: Vec<String> = (0..N)
        .map(|k| {
            BlockId::test_id(&format!("C2295CHILD{k:04}"))
                .as_str()
                .to_string()
        })
        .collect();

    // Pre-seed each child's SQL row (already-materialized from the prior
    // session) with a DELIBERATELY WRONG position == creation order. Without
    // the end-of-replay reproject, SQL `ORDER BY position` would stay in
    // creation order and disagree with the engine's post-move final order.
    for (k, id) in child_ids.iter().enumerate() {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                 space_id) \
             VALUES (?, 'content', 'c', ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(PAGE_ID)
        .bind(i64::try_from(k).unwrap())
        .bind(PAGE_ID)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Seed the engine with just the page (the children enter the engine as the
    // replayed CreateBlock ops apply — the engine is "behind" SQL).
    {
        let space = DocKey::from_stored(SPACE);
        let mut guard = state.registry.for_doc(&space, device_id).unwrap();
        guard
            .engine_mut()
            .apply_create_block(PAGE_ID, "page", "P", None, 0)
            .unwrap();
    }

    // Append 250 new-scheme creates (each appended at its own index) WITHOUT
    // materialising, then a MoveBlock sending the LAST child to index 0.
    for (k, id) in child_ids.iter().enumerate() {
        append_local_op(
            &pool,
            device_id,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(id),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(PAGE_ID)),
                position: None,
                index: Some(i64::try_from(k).unwrap()),
                content: "c".into(),
            }),
        )
        .await
        .unwrap();
    }
    append_local_op(
        &pool,
        device_id,
        OpPayload::MoveBlock(agaric_store::op::MoveBlockPayload {
            block_id: BlockId::from_trusted(child_ids.last().unwrap()),
            new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            new_position: 99, // junk legacy breadcrumb — routing must use new_index
            new_index: Some(0),
            prior: None,
        }),
    )
    .await
    .unwrap();

    assert_eq!(read_cursor(&pool).await, 0, "nothing materialised yet");

    // Boot-replay across the chunk boundary.
    let report = replay_unmaterialized_ops(&pool, &mat).await.unwrap();
    assert_eq!(
        report.ops_replayed,
        (N + 1) as u64,
        "every create + the move must replay exactly once across both chunks"
    );
    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(read_cursor(&pool).await, i64::try_from(N + 1).unwrap());
    mat.shutdown();

    // Expected final order: the moved LAST child first, then the rest in
    // creation order.
    let mut expected: Vec<String> = Vec::with_capacity(N);
    expected.push(child_ids[N - 1].clone());
    expected.extend(child_ids[..N - 1].iter().cloned());

    // Engine sibling order reflects the move…
    let engine_order: Vec<String> = {
        let space = DocKey::from_stored(SPACE);
        let mut guard = state.registry.for_doc(&space, device_id).unwrap();
        guard
            .engine_mut()
            .children_ordered_block_ids(Some(PAGE_ID))
            .unwrap()
    };
    assert_eq!(
        engine_order, expected,
        "engine order must place the moved last child first"
    );

    // …and the batched end-of-replay reproject must have rewritten SQL
    // `position` to AGREE with the engine's final order (not the wrong
    // pre-seeded creation order).
    let sql_order: Vec<String> = sqlx::query_as::<_, (String,)>(
        "SELECT id FROM blocks WHERE parent_id = ? ORDER BY position, id",
    )
    .bind(PAGE_ID)
    .fetch_all(&pool)
    .await
    .unwrap()
    .into_iter()
    .map(|(id,)| id)
    .collect();
    assert_eq!(
        sql_order, expected,
        "SQL ORDER BY position must match the engine order after a batched, \
         multi-chunk boot replay (#2295)"
    );

    // Dense 1-based positions with no gaps/collisions: the moved child is 1.
    let moved_pos: i64 = sqlx::query_scalar("SELECT position FROM blocks WHERE id = ?")
        .bind(&child_ids[N - 1])
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        moved_pos, 1,
        "moved-to-top child must have dense position 1"
    );
}

/// The end-of-replay dense reproject must be per-group fault
/// isolated. Pre-fix, the per-parent loop `?`-propagated the FIRST error out
/// of `replay_unmaterialized_ops`, losing the dense reproject for every
/// remaining parent — unretryably, because the dirty set was already drained
/// and the apply cursor already advanced past the replayed ops. This test
/// poisons ONE sibling group (a trigger aborts any `position` UPDATE
/// touching one of its children) and asserts:
///   1. the replay is NOT reported as aborted (Ok report; ops applied,
///      cursor advanced),
///   2. the OTHER group still gets dense 1-based ranks,
///   3. the failure is recorded as a "reproject degraded" entry in
///      `replay_errors` (distinguishable from "replay aborted").
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn end_of_replay_reproject_continues_past_poisoned_group_2541() {
    use agaric_engine::loro::doc_key::DocKey;

    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_A: &str = "01HZ00000000000000002541PA";
    const PAGE_B: &str = "01HZ00000000000000002541PB";
    const N: usize = 3;
    let device_id = "dev-replay-2541";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let state = mat.loro_state();

    // Space block + registered space + two pages.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    for (i, page) in [PAGE_A, PAGE_B].iter().enumerate() {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                 space_id) \
             VALUES (?, 'page', 'P', NULL, ?, ?, ?)",
        )
        .bind(page)
        .bind(i64::try_from(i).unwrap())
        .bind(page)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Child ids per page, in creation order.
    let ids_for = |prefix: &str| -> Vec<String> {
        (0..N)
            .map(|k| {
                BlockId::test_id(&format!("{prefix}{k:04}"))
                    .as_str()
                    .to_string()
            })
            .collect()
    };
    let a_children = ids_for("A2541CH");
    let b_children = ids_for("B2541CH");

    // Pre-seed each child's SQL row (already materialized by a prior
    // session) with DELIBERATELY WRONG positions (10, 11, 12) so the
    // end-of-replay reproject has real work to do (dense ranks are 1..=3).
    for (page, children) in [(PAGE_A, &a_children), (PAGE_B, &b_children)] {
        for (k, id) in children.iter().enumerate() {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                     space_id) \
                 VALUES (?, 'content', 'c', ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(page)
            .bind(i64::try_from(10 + k).unwrap())
            .bind(page)
            .bind(SPACE)
            .execute(&pool)
            .await
            .unwrap();
        }
    }

    // Seed the engine with just the pages (children enter as the replayed
    // CreateBlock ops apply).
    {
        let space = DocKey::from_stored(SPACE);
        let mut guard = state.registry.for_doc(&space, device_id).unwrap();
        guard
            .engine_mut()
            .apply_create_block(PAGE_A, "page", "P", None, 0)
            .unwrap();
        guard
            .engine_mut()
            .apply_create_block(PAGE_B, "page", "P", None, 1)
            .unwrap();
    }

    // Unmaterialized creates: three under each page — TWO dirty groups.
    for (page, children) in [(PAGE_A, &a_children), (PAGE_B, &b_children)] {
        for (k, id) in children.iter().enumerate() {
            append_local_op(
                &pool,
                device_id,
                OpPayload::CreateBlock(CreateBlockPayload {
                    block_id: BlockId::from_trusted(id),
                    block_type: "content".into(),
                    parent_id: Some(BlockId::from_trusted(page)),
                    position: None,
                    index: Some(i64::try_from(k).unwrap()),
                    content: "c".into(),
                }),
            )
            .await
            .unwrap();
        }
    }

    // Poison page A's group: abort any `position` UPDATE that touches its
    // first child. The reproject writes the whole group in ONE statement,
    // so the abort degrades exactly that group (statement rolled back)
    // while page B's statement is unaffected.
    let poison_ddl = format!(
        "CREATE TRIGGER poison_reproject_2541 \
         BEFORE UPDATE OF position ON blocks \
         FOR EACH ROW WHEN NEW.id = '{}' \
         BEGIN SELECT RAISE(ABORT, 'poisoned sibling group (#2541 test)'); END",
        a_children[0]
    );
    sqlx::query(sqlx::AssertSqlSafe(poison_ddl.as_str()))
        .execute(&pool)
        .await
        .unwrap();

    let report = replay_unmaterialized_ops(&pool, &mat)
        .await
        .expect("#2541: a poisoned reproject group must NOT abort the replay");
    mat.shutdown();

    // 1. The replay itself succeeded: every op applied, cursor advanced.
    assert_eq!(
        report.ops_replayed,
        (2 * N) as u64,
        "all creates must replay despite the poisoned reproject group"
    );
    assert_eq!(
        read_cursor(&pool).await,
        i64::try_from(2 * N).unwrap(),
        "the apply cursor must advance past every replayed op"
    );

    // 3. The failure is visible as a DEGRADED-reprojection entry, not an
    //    aborted replay.
    assert_eq!(
        report.replay_errors.len(),
        1,
        "exactly the poisoned group must be recorded: {:?}",
        report.replay_errors
    );
    assert!(
        report.replay_errors[0].contains("reproject degraded"),
        "the report must distinguish reprojection-degraded from replay-aborted, \
         got: {}",
        report.replay_errors[0]
    );

    // 2. Page B's group still got dense 1-based ranks in creation order.
    for (k, id) in b_children.iter().enumerate() {
        let pos: i64 = sqlx::query_scalar("SELECT position FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            pos,
            i64::try_from(k + 1).unwrap(),
            "#2541: the healthy group must still be densely reprojected"
        );
    }
    // The poisoned group's single-statement UPDATE rolled back atomically —
    // its pre-seeded (stale) positions remain, pinning that the abort hit
    // group A and ONLY group A.
    for (k, id) in a_children.iter().enumerate() {
        let pos: i64 = sqlx::query_scalar("SELECT position FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            pos,
            i64::try_from(10 + k).unwrap(),
            "the poisoned group's positions must be left as-is (statement aborted)"
        );
    }
}

// === #1255: degraded-boot signal ===
//
// When the boot-time op-log replay fails wholesale, `recover_at_boot` must no
// longer swallow it into a `warn`-and-continue with no signal. It records
// the abort in `RecoveryReport::replay_errors`, and `replay_failed()` /
// `to_status()` expose a durable, user-visible signal (the
// `recovery:degraded` event payload). These tests assert the SIGNAL is
// produced — not merely a log line — by aborting the replay on a missing
// apply-cursor row and checking the returned report rather than scraping
// `tracing` output.

/// Insert a raw `op_log` row for `device_id` at `seq` (bypasses
/// `append_local_op`: only the row's device and seq matter to its callers).
async fn insert_raw_op(pool: &SqlitePool, device_id: &str, seq: i64) {
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
         VALUES (?, ?, NULL, ?, 'create_block', '{}', 1767225600000)",
    )
    .bind(device_id)
    .bind(seq)
    .bind(format!("{device_id}-hash-{seq}"))
    .execute(pool)
    .await
    .unwrap();
}

/// Delete the apply cursor's one row, so the replay aborts reading it.
async fn lose_the_apply_cursor(pool: &SqlitePool) {
    sqlx::query("DELETE FROM materializer_apply_cursor")
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn wholesale_replay_failure_surfaces_degraded_signal() {
    let (pool, _dir) = test_pool().await;

    // With no apply-cursor row `replay_unmaterialized_ops` returns Err, which
    // `recover_at_boot` captures into `replay_errors` (rather than aborting
    // boot). This is the exact path that used to be a silent `warn`.
    insert_raw_op(&pool, "dev-A", 1).await;
    lose_the_apply_cursor(&pool).await;

    let report = recover_at_boot_test(&pool, "dev-A").await.unwrap();

    // Boot still succeeded (the Result is Ok) — the app remains bootable.
    // But the failure is now OBSERVABLE, not silent:
    assert!(
        report.replay_failed(),
        "a wholesale replay abort must set replay_failed() (the user signal), \
         got replay_errors = {:?}",
        report.replay_errors,
    );
    assert!(
        !report.replay_errors.is_empty(),
        "replay_errors must carry the abort message for diagnostics",
    );
    assert!(
        report
            .replay_errors
            .iter()
            .any(|e| e.contains("replay aborted")),
        "the captured error should be the synthesised 'replay aborted: …' \
         message, got {:?}",
        report.replay_errors,
    );
    assert_eq!(
        report.ops_replayed, 0,
        "no ops were applied on a failed replay"
    );

    // The durable, frontend-facing status mirrors the failure.
    let status = report.to_status();
    assert!(
        status.degraded,
        "to_status() must report degraded on a failed replay"
    );
    assert_eq!(
        status.replay_errors, report.replay_errors,
        "the status carries the replay errors for the bug-report bundle",
    );
}

#[tokio::test]
async fn healthy_boot_is_not_degraded() {
    let (pool, _dir) = test_pool().await;

    // Single device (or empty op_log) → replay is a clean no-op.
    insert_raw_op(&pool, "dev-only", 1).await;

    let report = recover_at_boot_test(&pool, "dev-only").await.unwrap();

    assert!(
        !report.replay_failed(),
        "a single-device boot must NOT be flagged degraded, got {:?}",
        report.replay_errors,
    );
    let status = report.to_status();
    assert!(
        !status.degraded,
        "to_status() must report healthy on a clean boot"
    );
    assert!(status.replay_errors.is_empty());
}

/// Regression guard for the alternating real-backend WDIO lane investigation.
///
/// Every WDIO session after the first boots with the apply cursor ahead of the
/// Loro snapshot watermark: the harness kills the app (`tauriDriver.kill()`)
/// instead of letting Tauri's clean-exit handler persist a snapshot, and the
/// periodic snapshot interval (`SNAPSHOT_INTERVAL_SECS`, 5 min) never elapses in
/// a few-second session, so `loro_doc_state` stays empty while
/// `materializer_apply_cursor` is non-zero. `heal_orphaned_apply_cursor` then
/// rewinds the cursor to 0 and `replay_unmaterialized_ops` rebuilds every engine
/// from the full op-log. This pins the invariant the lane's failures were WRONGLY
/// blamed on: after that rewind→full-replay boot, a NEW block created through the
/// real local-op path MUST land in the `blocks` projection (the surface the
/// Journal view reads via `parent_id`) with its content intact. (The actual WDIO
/// failures were dropped keystrokes mangling the marker text client-side, not a
/// backend render gap — this test exists so a real backend regression here can't
/// hide behind that harness flake in future.)
#[tokio::test]
async fn rewind_boot_then_create_lands_in_projection_with_intact_content() {
    let (pool, _dir) = test_pool().await;
    let dev = "wdio-rewind-device";

    // build a vault through the real local-op path — a page block with
    // one pre-existing child — exactly as an earlier session leaves the shared
    // vault before the next boot.
    let page = BlockId::test_id("PAGEROOT0000000000000000000");
    let existing = BlockId::test_id("BLOCK1000000000000000000000");
    {
        let mat = Materializer::new(pool.clone());
        for (id, parent, block_type, content, position) in [
            (page.clone(), None, "page", "page", 0i64),
            (
                existing.clone(),
                Some(page.clone()),
                "content",
                "wdio-existing-block",
                0i64,
            ),
        ] {
            let record = append_local_op(
                &pool,
                dev,
                OpPayload::CreateBlock(CreateBlockPayload {
                    block_id: id,
                    block_type: block_type.into(),
                    parent_id: parent,
                    position: Some(position),
                    index: None,
                    content: content.into(),
                }),
            )
            .await
            .expect("append create op");
            mat.dispatch_op(&record).await.expect("dispatch create op");
        }
        mat.flush().await.expect("flush initial vault build");
        mat.shutdown();
    }

    // Confirm the WDIO boot precondition: cursor advanced, but no snapshot was
    // persisted (the cursor-ahead-of-snapshot state that forces the rewind).
    let cursor: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let snapshot_count: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM loro_doc_state")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        cursor > 0,
        "the live session must have advanced the apply cursor; got {cursor}"
    );
    assert_eq!(
        snapshot_count, 0,
        "no snapshot persisted — this is the cursor-ahead-of-snapshot precondition"
    );

    // boot into the rewind path. `heal_orphaned_apply_cursor` rewinds
    // the cursor to 0 and the replay walk re-applies the whole op-log. We own the
    // materializer here (rather than the `recover_at_boot_test` wrapper, which
    // shuts its own down) so we can drive a post-boot create through it.
    super::boot::reset_recovery_guard();
    let mat = Materializer::new(pool.clone());
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
    let report = recover_at_boot(&pool, dev, &mat, &registry)
        .await
        .expect("recover_at_boot");
    assert!(
        report.ops_replayed >= 2,
        "the rewind→full-replay must re-apply the whole op-log; ops_replayed={}",
        report.ops_replayed
    );

    // create a NEW block AFTER the rewind-rebuild boot.
    let created = BlockId::test_id("BLOCK2000000000000000000000");
    let record = append_local_op(
        &pool,
        dev,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: created.clone(),
            block_type: "content".into(),
            parent_id: Some(page.clone()),
            position: Some(1),
            index: None,
            content: "wdio-new-after-rewind".into(),
        }),
    )
    .await
    .expect("append post-boot create op");
    mat.dispatch_op(&record)
        .await
        .expect("dispatch post-boot create op");
    mat.flush().await.expect("flush post-boot create");
    mat.shutdown();

    // Assert the projection the Journal view reads: both the pre-existing block
    // and the post-rewind block are present under the page, and the new block's
    // content is intact (the backend never mangles text — only the WDIO
    // keystroke stream did).
    let children: Vec<(String, Option<String>)> = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT id, content FROM blocks \
         WHERE parent_id = ? AND deleted_at IS NULL \
         ORDER BY position, id",
    )
    .bind(page.as_str())
    .fetch_all(&pool)
    .await
    .unwrap();
    let ids: Vec<&str> = children.iter().map(|(id, _)| id.as_str()).collect();
    assert!(
        ids.contains(&existing.as_str()),
        "the pre-existing block must survive the rewind-rebuild boot; children={ids:?}"
    );
    assert!(
        ids.contains(&created.as_str()),
        "the block created after the rewind-rebuild boot must land in the projection; children={ids:?}"
    );
    let created_content = children
        .iter()
        .find(|(id, _)| id == created.as_str())
        .and_then(|(_, content)| content.clone());
    assert_eq!(
        created_content.as_deref(),
        Some("wdio-new-after-rewind"),
        "the post-rewind block's content must be intact"
    );
}

/// A healthy boot replays nothing and says nothing at warn
/// level about the apply cursor. A pass stamps its rows with the head it moves
/// the cursor to, so a vault that exited cleanly boots with nothing to heal.
///
/// Boot-level on purpose: the call site once announced a rewind whatever the
/// heal decided, so only a boot shows that nothing does.
#[tokio::test]
async fn a_healthy_boot_replays_nothing_and_is_silent_about_the_cursor_4018() {
    #[derive(Clone, Default)]
    struct LogBuf(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for LogBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogBuf {
        type Writer = LogBuf;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    let (pool, _dir) = test_pool().await;
    let dev = "healthy-boot-device";

    // Build a real vault through the local-op path.
    let mat = Materializer::new(pool.clone());
    for (id, content) in [
        ("PAGEONE00000000000000000000", "page one"),
        ("PAGETWO00000000000000000000", "page two"),
    ] {
        let record = append_local_op(
            &pool,
            dev,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(id),
                block_type: "page".into(),
                parent_id: None,
                position: Some(0),
                index: None,
                content: content.into(),
            }),
        )
        .await
        .expect("append create op");
        mat.dispatch_op(&record).await.expect("dispatch create op");
    }
    mat.flush().await.expect("flush vault build");
    mat.shutdown();

    let cursor: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(cursor > 0, "the session must have advanced the cursor");

    // The clean-exit shape: the pass stamped every space with the head it
    // moved the cursor to.
    sqlx::query(
        "INSERT INTO loro_doc_state \
         (space_id, snapshot, updated_at, op_count, applied_through_seq) \
         VALUES ('test-space', X'00', 0, 0, ?)",
    )
    .bind(cursor)
    .execute(&pool)
    .await
    .unwrap();

    let buf = LogBuf::default();
    let (out, report) = {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("warn"))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_writer(buf.clone())
                    .with_ansi(false),
            );
        let _guard = tracing::subscriber::set_default(subscriber);
        super::boot::reset_recovery_guard();
        let mat = Materializer::new(pool.clone());
        let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
        let report = recover_at_boot(&pool, dev, &mat, &registry)
            .await
            .expect("recover_at_boot");
        mat.shutdown();
        (
            String::from_utf8_lossy(&buf.0.lock().unwrap()).into_owned(),
            report,
        )
    };

    assert_eq!(
        report.ops_replayed, 0,
        "every op is in the snapshot the boot started from"
    );
    assert!(
        !out.contains("cursor"),
        "nothing was rewound, so nothing may say it was. Captured logs:\n{out}"
    );

    let cursor_after: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        cursor_after, cursor,
        "the cursor stays where the pass put it"
    );
}

/// The boot that moves a stuck sync delta to quarantine reports it in
/// the frontend-facing status, and the next boot reports 0 even though the
/// quarantined row is still there: the toast fires once, not on every start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_reports_quarantine_only_on_the_boot_that_moved_it_6057() {
    use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;

    let (pool, _dir) = test_pool().await;
    // Not a Loro blob, so no boot can ever project it; one boot of budget left.
    sqlx::query(
        "INSERT INTO loro_sync_inbox (space_id, bytes, created_at, unresolved_boots) \
         VALUES (?, ?, ?, ?)",
    )
    .bind("01HZ00000000000000000SPACE")
    .bind(vec![0xDE_u8, 0xAD, 0xBE, 0xEF])
    .bind(agaric_store::db::now_ms())
    .bind(QUARANTINE_AFTER_BOOTS - 1)
    .execute(&pool)
    .await
    .unwrap();

    let first = recover_at_boot_test(&pool, "dev-q").await.unwrap();
    assert_eq!(first.to_status().sync_quarantined_this_boot, 1);

    let second = recover_at_boot_test(&pool, "dev-q").await.unwrap();
    assert_eq!(second.sync_inbox_quarantine_pending, 1);
    assert_eq!(second.to_status().sync_quarantined_this_boot, 0);
}

// ---------------------------------------------------------------------------
// Boot from each engine's saved rows
// ---------------------------------------------------------------------------

/// The app's boot over `pool`: a new process's materializer, the rehydrate,
/// then boot recovery.
async fn boot_6521(pool: &SqlitePool, device_id: &str) -> (Materializer, RecoveryReport) {
    let mat = Materializer::new(pool.clone());
    let registry = &mat.loro_state().registry;
    agaric_engine::loro::snapshot::rehydrate_registry(pool, registry, device_id)
        .await
        .expect("rehydrate");
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(pool, device_id, &mat, registry)
        .await
        .expect("recover");
    (mat, report)
}

async fn boots_from_saved_rows(pool: &SqlitePool) -> bool {
    agaric_engine::loro::delta::boots_from_saved_rows(pool)
        .await
        .expect("read the marker")
}

/// One child of `parent` created as a command does it: the op, its SQL and
/// engine apply and, with `saving_its_delta`, the engine's delta in one
/// transaction; the index fan-out is left to a queue the kill takes.
async fn create_child_6521(
    pool: &SqlitePool,
    mat: &Materializer,
    device_id: &str,
    (block, parent, content): (&str, &str, &str),
    saving_its_delta: bool,
) {
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(block),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(parent)),
        position: None,
        index: None,
        content: content.to_owned(),
    });
    let state = mat.loro_state();
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "test_command_6521")
        .await
        .unwrap();
    let scope = agaric_engine::loro::revert::RevertScope::arm(state);
    let record = agaric_store::op_log::append_local_op_in_tx(
        &mut tx,
        device_id,
        payload,
        agaric_store::db::now_ms(),
    )
    .await
    .unwrap();
    agaric_engine::apply::kernel::apply_op_projected(&mut tx, &record, state, false)
        .await
        .unwrap();
    let pending = scope.detach();
    if saving_its_delta {
        agaric_engine::loro::delta::commit_with_deltas(tx, &state.registry, pending)
            .await
            .unwrap();
    } else {
        tx.commit().await.unwrap();
    }
}

/// A vault an older build left has a snapshot and, past it, ops that
/// are in no saved row. Its first boot replays them, as every boot did, and
/// from then on the saved rows hold every engine write: the next boot builds
/// the engines from them and applies no op, so nothing a peer wrote since is
/// written over. It still dispatches the index work the kill took.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_first_boot_replays_the_op_log_and_the_next_builds_from_saved_rows_6521() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ0000000000000006521PG2";
    const SAVED: usize = 2;
    const TAIL: usize = 3;
    let device_id = "dev-6521-first-boot";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
    let child_ids = oracle_child_ids(SAVED + TAIL + 1);
    let mut ids: Vec<&str> = child_ids.iter().map(String::as_str).collect();
    ids.push(PAGE_ID);
    let (pool, _dir) = test_pool().await;

    let older_build = Materializer::new(pool.clone());
    seed_space_and_page(&pool, older_build.loro_state(), device_id, SPACE, PAGE_ID).await;
    for id in &child_ids[..SAVED] {
        let child = (id.as_str(), PAGE_ID, "in the snapshot");
        create_child_6521(&pool, &older_build, device_id, child, false).await;
    }
    agaric_engine::loro::snapshot::save_all_engines(&pool, &older_build.loro_state().registry)
        .await;
    for id in &child_ids[SAVED..SAVED + TAIL] {
        let child = (id.as_str(), PAGE_ID, "past the snapshot");
        create_child_6521(&pool, &older_build, device_id, child, false).await;
    }
    older_build.shutdown();
    drop(older_build);
    assert!(
        !boots_from_saved_rows(&pool).await,
        "the fixture: no boot of this build has run"
    );

    let (first, report) = boot_6521(&pool, device_id).await;
    assert_eq!(
        report.ops_replayed,
        u64::try_from(TAIL).unwrap(),
        "the first boot replays the ops no saved row holds"
    );
    assert!(
        boots_from_saved_rows(&pool).await,
        "and then the saved rows hold every engine write"
    );
    let child = (
        child_ids[SAVED + TAIL].as_str(),
        PAGE_ID,
        "findable after the update",
    );
    create_child_6521(&pool, &first, device_id, child, true).await;
    let held = engine_blocks(&first, device_id, SPACE, &ids);
    let version = first.loro_state().registry.loro_vv(&space);
    first.shutdown();
    drop(first);

    let (second, report) = boot_6521(&pool, device_id).await;
    second.flush_background().await.unwrap();

    assert!(
        report.replay_errors.is_empty(),
        "{:?}",
        report.replay_errors
    );
    assert_eq!(report.ops_replayed, 0, "the second boot applies no op");
    assert_eq!(
        second.loro_state().registry.loro_vv(&space),
        version,
        "the engine is at the dead process's version: nothing was written to it again"
    );
    assert_eq!(
        engine_blocks(&second, device_id, SPACE, &ids),
        held,
        "and holds what the dead process's did"
    );
    // dynamic-sql: static SQL, test-only read-back.
    let indexed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fts_blocks WHERE stripped = 'findable after the update'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        indexed, 1,
        "an op past the cursor still gets the index work the kill took (#3298)"
    );
    second.shutdown();
}

/// A replay that aborted left ops in no engine, so the saved rows do
/// not hold every op and the next boot must replay again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_aborted_replay_leaves_the_next_boot_on_the_replay_6521() {
    let (pool, _dir) = test_pool().await;
    append_local_op(
        &pool,
        "dev-A-6521",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK6521D0"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "never replayed".into(),
        }),
    )
    .await
    .unwrap();
    lose_the_apply_cursor(&pool).await;

    let (mat, report) = boot_6521(&pool, "dev-A-6521").await;

    assert!(report.replay_failed(), "the fixture: the replay aborted");
    assert!(
        !boots_from_saved_rows(&pool).await,
        "an aborted replay must not leave boot building from saved rows"
    );
    mat.shutdown();
}

/// A cursor heal that fails leaves the cursor past ops no snapshot holds, and
/// the replay starts after them. They are in no engine, so the boot reports
/// the failure and the next one replays again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_cursor_heal_leaves_the_next_boot_on_the_replay_6525() {
    let (pool, _dir) = test_pool().await;
    append_local_op(
        &pool,
        "dev-6525",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK6525HEAL"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "past the cursor's snapshot".into(),
        }),
    )
    .await
    .unwrap();
    // The cursor covers the op and no snapshot does: the heal must rewind
    // it, and the trigger refuses the rewind.
    // dynamic-sql: static SQL, test-only fixture.
    sqlx::query(
        "UPDATE materializer_apply_cursor SET materialized_through_seq = 1 WHERE id = 1; \
         CREATE TRIGGER refuse_rewind_6525 BEFORE UPDATE ON materializer_apply_cursor \
         WHEN NEW.materialized_through_seq < OLD.materialized_through_seq \
         BEGIN SELECT RAISE(ABORT, 'injected #6525'); END",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (mat, report) = boot_6521(&pool, "dev-6525").await;

    assert_eq!(
        report.ops_replayed, 0,
        "the fixture: the replay started past the op"
    );
    assert_eq!(
        report.replay_errors,
        vec![
            "cursor heal failed: Database error: error returned from database: \
             (code: 1811) injected #6525"
                .to_owned()
        ],
        "the failed heal is a replay error"
    );
    assert!(
        !boots_from_saved_rows(&pool).await,
        "an op in no engine must not leave boot building from saved rows"
    );
    mat.shutdown();
}

/// What runs between a boot whose cursor heal failed and the next boot.
#[derive(Clone, Copy, Debug)]
enum CheckAfterAFailedHeal {
    /// The periodic check, with the rows below the threshold.
    BelowTheThreshold,
    /// The pass that check runs once a space's rows reach the threshold.
    ThresholdPass,
    /// The pass it runs when the rows stopped rebuilding the engines.
    FullPass,
}

/// A boot whose cursor heal failed left an op in the log and in no engine,
/// and the marker absent so that the next boot replays it. Whatever saves the
/// engines in between records no coverage past that op: a snapshot stamped
/// with the op-log head would start the next boot's replay above it.
async fn a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot(check: CheckAfterAFailedHeal) {
    const DEV: &str = "dev-6525";
    const SPACE: &str = "01HZ0000000000000006525SP1";
    const PAGE: &str = "01HZ0000000000000006525PG1";
    const GAP: &str = "01HZ0000000000000006525GAP";
    const LATER: &str = "01HZ0000000000000006525LTR";

    let (pool, _dir) = test_pool().await;
    let seeded = Materializer::new(pool.clone());
    seed_space_and_page(&pool, seeded.loro_state(), DEV, SPACE, PAGE).await;
    let saved =
        agaric_engine::loro::snapshot::save_all_engines(&pool, &seeded.loro_state().registry).await;
    assert_eq!(saved.saved, 1, "the fixture: the space has a snapshot");
    seeded.shutdown();
    // An op the snapshot lacks, under a cursor that covers it: the heal must
    // rewind the cursor, and the trigger refuses the rewind.
    append_local_op(
        &pool,
        DEV,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(GAP),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE)),
            position: None,
            index: None,
            content: "in no engine".into(),
        }),
    )
    .await
    .unwrap();
    // dynamic-sql: static SQL, test-only fixture.
    sqlx::query(
        "UPDATE materializer_apply_cursor SET materialized_through_seq = 1 WHERE id = 1; \
         CREATE TRIGGER refuse_rewind_6525 BEFORE UPDATE ON materializer_apply_cursor \
         WHEN NEW.materialized_through_seq < OLD.materialized_through_seq \
         BEGIN SELECT RAISE(ABORT, 'injected #6525'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    let (first, report) = boot_6521(&pool, DEV).await;
    assert!(report.replay_failed(), "the fixture: the heal failed");
    // The session goes on: a write, then the check.
    create_child_6521(&pool, &first, DEV, (LATER, PAGE, "later"), true).await;

    use agaric_engine::loro::snapshot::{compact_when_due, save_engines_and_advance_cursor};
    match check {
        CheckAfterAFailedHeal::BelowTheThreshold => {
            compact_when_due(&pool, &first).await;
        }
        CheckAfterAFailedHeal::ThresholdPass => {
            let pass = save_engines_and_advance_cursor(&pool, &first).await;
            assert_eq!(pass.saved, 1, "{check:?}: the fixture: the pass ran");
        }
        CheckAfterAFailedHeal::FullPass => {
            first.loro_state().registry.owe_full_pass();
            let saved = compact_when_due(&pool, &first).await;
            assert_eq!(saved, 1, "{check:?}: the fixture: the pass ran");
        }
    }

    first.shutdown();
    sqlx::query("DROP TRIGGER refuse_rewind_6525")
        .execute(&pool)
        .await
        .unwrap();
    let (second, report) = boot_6521(&pool, DEV).await;
    assert_eq!(
        report.replay_errors,
        Vec::<String>::new(),
        "{check:?}: the next boot heals and replays"
    );
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
    let mut children = second
        .loro_state()
        .registry
        .with_engine(&space, DEV, |engine| engine.list_children_walk(PAGE))
        .unwrap()
        .unwrap();
    children.sort();
    assert_eq!(
        children,
        [GAP, LATER],
        "{check:?}: the engine holds the op boot left out, and the later one once"
    );
    assert!(
        boots_from_saved_rows(&pool).await,
        "{check:?}: every op is in an engine again"
    );
    second.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot_6525() {
    a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot(
        CheckAfterAFailedHeal::BelowTheThreshold,
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_threshold_pass_after_a_failed_heal_leaves_the_op_for_the_next_boot_6525() {
    a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot(
        CheckAfterAFailedHeal::ThresholdPass,
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_pass_after_a_failed_heal_leaves_the_op_for_the_next_boot_6525() {
    a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot(CheckAfterAFailedHeal::FullPass)
        .await;
}

/// An op that exhausted its apply retries is in the op log and in no
/// engine. While one is parked, boot keeps replaying.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_parked_op_leaves_the_next_boot_on_the_replay_6521() {
    let (pool, _dir) = test_pool().await;
    // dynamic-sql: static SQL, test-only fixture.
    sqlx::query(
        "INSERT INTO materializer_retry_queue (block_id, task_kind, next_attempt_at) \
         VALUES ('BLOCK00000000000000006521A', 'ReplayApplyOp:7:dev-6521', 9999999999999)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (mat, report) = boot_6521(&pool, "dev-6521").await;

    assert!(!report.replay_failed(), "the fixture: the replay ran clean");
    assert!(
        !boots_from_saved_rows(&pool).await,
        "a parked op is in no saved row"
    );
    mat.shutdown();
}

/// A draft's op commits before its engine apply. Between the two the
/// saved rows do not hold every op, so the marker is gone before the op
/// commits (a kill there boots through the replay, which applies it) and back
/// once the apply has run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_is_written_back_with_the_marker_cleared_6521() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ0000000000000006521PG3";
    let device_id = "dev-6521-draft";
    let block = BlockId::test_id("DRAFT6521");
    let (pool, _dir) = test_pool().await;
    let (first, _) = boot_6521(&pool, device_id).await;
    seed_space_and_page(&pool, first.loro_state(), device_id, SPACE, PAGE_ID).await;
    agaric_engine::loro::snapshot::save_all_engines(&pool, &first.loro_state().registry).await;
    let child = (block.as_str(), PAGE_ID, "typed and saved");
    create_child_6521(&pool, &first, device_id, child, true).await;
    save_draft(
        &pool,
        device_id,
        block.as_str(),
        "typed and not saved",
        None,
    )
    .await
    .unwrap();
    first.shutdown();
    drop(first);
    assert!(boots_from_saved_rows(&pool).await, "the fixture");
    // dynamic-sql: static SQL, test-only probe of the marker at each op commit.
    sqlx::query("CREATE TABLE marker_at_op_6521 (present INTEGER NOT NULL)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER probe_marker_6521 AFTER INSERT ON op_log BEGIN \
           INSERT INTO marker_at_op_6521 \
           SELECT EXISTS(SELECT 1 FROM app_settings WHERE key = 'loro.boots_from_saved_rows'); \
         END",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (second, report) = boot_6521(&pool, device_id).await;

    assert_eq!(report.drafts_recovered, [block.as_str().to_owned()]);
    // dynamic-sql: static SQL, test-only read-back.
    let marker_at_op: Vec<i64> = sqlx::query_scalar("SELECT present FROM marker_at_op_6521")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        marker_at_op,
        [0],
        "the draft's op committed with the marker cleared"
    );
    assert!(
        boots_from_saved_rows(&pool).await,
        "and the marker is back once the op is in the engine"
    );
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
    let in_engine = second
        .loro_state()
        .registry
        .with_engine(&space, device_id, |engine| {
            engine.read_block_content(block.as_str())
        })
        .unwrap()
        .unwrap();
    assert_eq!(in_engine.as_deref(), Some("typed and not saved"));
    second.shutdown();
}
/// A draft that fails before its op commits leaves no op behind, so
/// it does not keep the vault on the replay boot: an over-long draft fails
/// that way at every boot, for as long as its row stays. One whose op
/// committed and whose engine apply could not be enqueued does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_draft_whose_op_committed_unapplied_keeps_boot_on_the_replay_6521() {
    let device_id = "dev-6521-draft-errors";
    let block = BlockId::test_id("DRAFTERR6521");
    let (pool, _dir) = test_pool().await;
    let (first, _) = boot_6521(&pool, device_id).await;
    first.shutdown();
    drop(first);
    insert_test_block(&pool, block.as_str(), "old content").await;
    let too_long = "x".repeat(agaric_engine::block_ops::MAX_CONTENT_LENGTH + 1);
    save_draft(&pool, device_id, block.as_str(), &too_long, None)
        .await
        .unwrap();

    let (second, report) = boot_6521(&pool, device_id).await;
    second.shutdown();
    drop(second);

    assert_eq!(
        report.draft_errors.len(),
        1,
        "the fixture: the draft failed"
    );
    assert!(
        boots_from_saved_rows(&pool).await,
        "no op was committed, so the saved rows still hold every op"
    );

    save_draft(
        &pool,
        device_id,
        block.as_str(),
        "typed and not saved",
        None,
    )
    .await
    .unwrap();
    let killed_queue = Materializer::new(pool.clone());
    let registry = &killed_queue.loro_state().registry;
    agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, device_id)
        .await
        .expect("rehydrate");
    killed_queue.shutdown();
    super::boot::reset_recovery_guard();
    let report = recover_at_boot(&pool, device_id, &killed_queue, registry)
        .await
        .expect("recover");

    assert_eq!(
        report.draft_errors.len(),
        1,
        "the fixture: the apply was not enqueued"
    );
    assert!(
        !boots_from_saved_rows(&pool).await,
        "the draft's op is in the log and in no engine"
    );
}

/// What boot costs over one database each way: from the saved rows,
/// and replaying the op log. The vault is one space of `blocks` blocks whose
/// engine a pass saved, then `tail` edits a session committed with their
/// deltas and was killed before the next pass. Each sample boots a fresh copy
/// (`rehydrate_registry`, then `recover_at_boot`), the two boots interleaved.
/// Prints `boot_cost: <boot> @ <blocks>+<tail> = median [min–max]` in ms;
/// nothing is budgeted.
///
/// ```sh
/// BOOT_COST_FULL=1 CARGO_PROFILE_RELEASE_LTO=off \
///   CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo test --release \
///   -p agaric-sync --lib boot_cost -- --ignored --nocapture
/// ```
///
/// Without `BOOT_COST_FULL` it runs at 500 blocks, which is what the weekly
/// `--run-ignored=only` sweep can afford in a debug build.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "measurement harness (#6521); see the doc comment for the command"]
async fn boot_cost_6521() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ0000000000000006521PG4";
    const SAMPLES: usize = 5;
    let device_id = "dev-6521-boot-cost";
    let full = std::env::var_os("BOOT_COST_FULL").is_some();
    let scales: &[(usize, usize)] = if full {
        &[(10_000, 1_000), (100_000, 1_000)]
    } else {
        &[(500, 50)]
    };

    for &(blocks, tail) in scales {
        let (pool, dir) = test_pool().await;
        let session = Materializer::new(pool.clone());
        seed_space_and_page(&pool, session.loro_state(), device_id, SPACE, PAGE_ID).await;
        // A hundred blocks to a parent, so no sibling group grows with the vault.
        let ids = oracle_child_ids(blocks);
        for (i, id) in ids.iter().enumerate() {
            let parent = match i % 100 {
                0 => PAGE_ID,
                slot => ids[i - slot].as_str(),
            };
            let child = (id.as_str(), parent, "a block of the vault");
            create_child_6521(&pool, &session, device_id, child, false).await;
        }
        agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&pool, &session).await;
        for k in 0..tail {
            let payload = OpPayload::EditBlock(EditBlockPayload {
                block_id: BlockId::from_trusted(&ids[(k * 7 + 1) % ids.len()]),
                to_text: format!("edited {k} times after the pass"),
                prev_edit: None,
                prior_text: None,
            });
            let state = session.loro_state();
            let mut tx = agaric_store::db::begin_immediate_logged(&pool, "test_edit_6521")
                .await
                .unwrap();
            let scope = agaric_engine::loro::revert::RevertScope::arm(state);
            let record = agaric_store::op_log::append_local_op_in_tx(
                &mut tx,
                device_id,
                payload,
                agaric_store::db::now_ms(),
            )
            .await
            .unwrap();
            agaric_engine::apply::kernel::apply_op_projected(&mut tx, &record, state, false)
                .await
                .unwrap();
            agaric_engine::loro::delta::commit_with_deltas(tx, &state.registry, scope.detach())
                .await
                .unwrap();
        }
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE);
        let held = session.loro_state().registry.loro_vv(&space);
        session.shutdown();
        drop(session);

        let mut timings: [Vec<std::time::Duration>; 2] = [Vec::new(), Vec::new()];
        for sample in 0..SAMPLES * 2 {
            let from_saved_rows = sample % 2 == 0;
            let copy = dir.path().join(format!("copy-{sample}.db"));
            // dynamic-sql: static SQL, test-only copy of the vault.
            sqlx::query("VACUUM INTO ?")
                .bind(copy.to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
            let copied = init_pool(&copy).await.unwrap();
            agaric_engine::loro::delta::set_boots_from_saved_rows(&copied, from_saved_rows)
                .await
                .unwrap();
            let started = std::time::Instant::now();
            let (mat, report) = boot_6521(&copied, device_id).await;
            timings[usize::from(!from_saved_rows)].push(started.elapsed());
            assert_eq!(
                report.ops_replayed,
                if from_saved_rows { 0 } else { tail as u64 },
                "the boot under test ran"
            );
            if from_saved_rows {
                assert_eq!(
                    mat.loro_state().registry.loro_vv(&space),
                    held,
                    "the saved rows rebuild the engine's whole history"
                );
            }
            mat.shutdown();
            copied.close().await;
            std::fs::remove_file(&copy).unwrap();
        }
        for (boot, mut samples) in ["from saved rows", "replaying the op log"]
            .into_iter()
            .zip(timings)
        {
            samples.sort();
            let ms = |d: std::time::Duration| d.as_secs_f64() * 1000.0;
            println!(
                "boot_cost: {boot} @ {blocks}+{tail} = {:.1} ms [{:.1}–{:.1}]",
                ms(samples[samples.len() / 2]),
                ms(samples[0]),
                ms(samples[samples.len() - 1]),
            );
        }
    }
}

/// A vault that synced with Agaric 0.1.19 or older holds its peer's ops in
/// `op_log`, and migration 0099 marked every row local, so the replay refused
/// the log at every boot. Boot flags the peer's rows and replays its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_flags_a_peers_ops_from_before_0099_as_replicated_and_replays_its_own() {
    let (pool, _dir) = test_pool().await;
    append_local_op(
        &pool,
        "dev-local",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLKOWN0099"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "written here".into(),
        }),
    )
    .await
    .unwrap();
    insert_raw_op(&pool, "dev-peer", 1).await;
    insert_raw_op(&pool, "dev-peer", 2).await;

    let report = recover_at_boot_test(&pool, "dev-local").await.unwrap();

    assert_eq!(
        (report.replay_errors.clone(), report.ops_replayed),
        (Vec::<String>::new(), 1),
        "the replay runs, over this device's op only"
    );
    let rows: Vec<(String, i64, i64)> =
        sqlx::query_as("SELECT device_id, seq, is_replicated FROM op_log ORDER BY device_id, seq")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            ("dev-local".to_owned(), 1, 0),
            ("dev-peer".to_owned(), 1, 1),
            ("dev-peer".to_owned(), 2, 1),
        ],
        "the peer's rows are flagged and this device's is not"
    );
    sqlx::query("UPDATE op_log SET is_replicated = 0")
        .execute(&pool)
        .await
        .expect_err("the op log is append-only again after the repair");
}

/// No replayed op puts a peer's block in the engine, since the replay walks past
/// its `create_block`: the engine holds the one a snapshot saved, with this
/// device's edit on it, and of the other only SQL has the text. The integrity
/// check reports that one missing from the engine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_engine_holds_a_peers_block_from_before_0099_only_from_a_snapshot() {
    const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const PAGE_ID: &str = "01HZ00000000000000007576PG";
    let device_id = "dev-local";
    let (saved, unsaved) = (BlockId::test_id("PEER7576A"), BlockId::test_id("PEER7576B"));
    let (pool, _dir) = test_pool().await;
    let before = agaric_engine::loro::shared::LoroState::new();
    seed_space_and_page(&pool, &before, device_id, SPACE, PAGE_ID).await;
    before
        .registry
        .for_doc(
            &agaric_engine::loro::doc_key::DocKey::from_stored(SPACE),
            device_id,
        )
        .unwrap()
        .engine_mut()
        .apply_create_block(saved.as_str(), "content", "from the peer", Some(PAGE_ID), 0)
        .unwrap();
    agaric_engine::loro::snapshot::save_all_engines(&pool, &before.registry).await;
    for (position, id) in [(1, &saved), (2, &unsaved)] {
        append_local_op(
            &pool,
            "dev-peer",
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: id.clone(),
                block_type: "content".into(),
                parent_id: Some(BlockId::from_trusted(PAGE_ID)),
                position: Some(position),
                index: None,
                content: "from the peer".into(),
            }),
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?1, 'content', 'from the peer', ?2, ?3, ?2, ?4)",
        )
        .bind(id.as_str())
        .bind(PAGE_ID)
        .bind(position)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
        append_local_op(
            &pool,
            device_id,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: id.clone(),
                to_text: "edited here".into(),
                prev_edit: None,
                prior_text: None,
            }),
        )
        .await
        .unwrap();
    }

    let (mat, report) = boot_6521(&pool, device_id).await;

    assert_eq!(
        (report.replay_errors.clone(), report.ops_replayed),
        (Vec::<String>::new(), 2),
        "the replay runs, over the local edits only"
    );
    let ids = [saved.as_str(), unsaved.as_str()];
    let in_engine: Vec<Option<String>> = engine_blocks(&mat, device_id, SPACE, &ids)
        .into_iter()
        .map(|(_, block, ..)| block.map(|b| b.content))
        .collect();
    assert_eq!(in_engine, [Some("edited here".to_owned()), None]);
    let in_sql: Vec<String> =
        sqlx::query_scalar("SELECT content FROM blocks WHERE block_type = 'content' ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(in_sql, ["edited here", "edited here"]);
    mat.shutdown();
}
