use crate::sync_constants::BINARY_FRAME_CHUNK_SIZE;
use crate::sync_events::{RecordingEventSink, SyncEvent, SyncEventSink};
use crate::sync_files::*;
use crate::sync_protocol::SyncMessage;
use crate::transport::bulk::{recv_bulk, send_bulk};
use crate::transport::session::{recv_sync_message, send_sync_message};
use crate::transport::test_support::quic_pair;
use agaric_core::error::AppError;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;

// The three entry points as most tests here call them: against a peer with no
// refused offer on record. The tests about refusals pass their own record to
// `crate::sync_files::request_and_receive_files`.

async fn request_and_receive_files(
    send: &mut iroh::endpoint::SendStream,
    recv: &mut iroh::endpoint::RecvStream,
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    cancel: &AtomicBool,
    progress: Option<&FileTransferProgress<'_>>,
) -> Result<FileTransferStats, AppError> {
    let refused = RefusedOffers::default();
    crate::sync_files::request_and_receive_files(
        send,
        recv,
        pool,
        app_data_dir,
        &refused,
        cancel,
        progress,
    )
    .await
}

async fn run_file_transfer_initiator(
    send: &mut iroh::endpoint::SendStream,
    recv: &mut iroh::endpoint::RecvStream,
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    cancel: &AtomicBool,
    progress: Option<&FileTransferProgress<'_>>,
) -> Result<FileTransferStats, AppError> {
    let refused = RefusedOffers::default();
    crate::sync_files::run_file_transfer_initiator(
        send,
        recv,
        pool,
        app_data_dir,
        &refused,
        cancel,
        progress,
    )
    .await
}

async fn run_file_transfer_responder(
    send: &mut iroh::endpoint::SendStream,
    recv: &mut iroh::endpoint::RecvStream,
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    cancel: &AtomicBool,
    progress: Option<&FileTransferProgress<'_>>,
) -> Result<FileTransferStats, AppError> {
    let refused = RefusedOffers::default();
    crate::sync_files::run_file_transfer_responder(
        send,
        recv,
        pool,
        app_data_dir,
        &refused,
        cancel,
        progress,
    )
    .await
}

// ── find_missing_attachments ─────────────────────────────────────────

#[tokio::test]
async fn find_missing_returns_ids_for_missing_files() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    // Insert a block first (FK constraint)
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // Insert an attachment whose file does NOT exist on disk
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT1', 'BLK1', 'image/png', 'photo.png', 1024, 'attachments/att1.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Insert another attachment whose file DOES exist; `size_bytes`
    // Must match the on-disk length so size check accepts it.
    let existing_path = dir.path().join("attachments");
    std::fs::create_dir_all(&existing_path).unwrap();
    let existing_bytes: &[u8] = b"fake image data"; // 15 bytes
    std::fs::write(existing_path.join("att2.png"), existing_bytes).unwrap();

    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT2', 'BLK1', 'image/png', 'photo2.png', 15, 'attachments/att2.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert_eq!(missing.len(), 1, "only one attachment should be missing");
    assert_eq!(missing[0].id, "ATT1");
    assert_eq!(missing[0].fs_path, "attachments/att1.png");
}

#[tokio::test]
async fn find_missing_empty_db() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert!(
        missing.is_empty(),
        "empty DB should have no missing attachments"
    );
}

/// A non-`NotFoundmetadata()` error (here triggered by routing
/// through a regular file as if it were a directory, which surfaces
/// `ENOTDIR`) must still classify the entry as missing for sync
/// correctness. The accompanying `tracing::warn!` is observed via the
/// global subscriber when run with `RUST_LOG=warn`; this test asserts
/// only the behavioural contract (missing-list inclusion) because
/// `tracing` log capture is not wired into this crate's test harness.
#[tokio::test]
async fn find_missing_classifies_non_not_found_io_error_as_missing() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // Place a regular file where the attachment's parent path expects a
    // directory. `metadata()` on `<dir>/regular_file/under.png` then
    // errors with `ENOTDIR` (kind ≠ `NotFound`) on Linux/macOS — the
    // Exact branch added the warn-level log for. On Windows the
    // same path shape produces a non-`NotFound` error too (the kind
    // varies by version), so the assertion intentionally checks the
    // behavioural outcome rather than the error kind.
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    std::fs::write(
        dir.path().join("attachments/regular_file"),
        b"not a directory",
    )
    .unwrap();

    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT_ENOTDIR', 'BLK1', 'image/png', 'p.png', 1024, 'attachments/regular_file/under.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert_eq!(
        missing.len(),
        1,
        "non-NotFound IO error must still be classified as missing"
    );
    assert_eq!(missing[0].id, "ATT_ENOTDIR");
    assert_eq!(missing[0].fs_path, "attachments/regular_file/under.png");
}

// ── read_attachment_file ─────────────────────────────────────────────

#[test]
fn read_file_returns_data_and_hash() {
    let dir = TempDir::new().unwrap();
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();

    let content = b"hello world attachment data";
    std::fs::write(att_dir.join("test.png"), content).unwrap();

    let (data, hash) = read_attachment_file(dir.path(), "attachments/test.png").unwrap();
    assert_eq!(data, content);
    assert_eq!(hash.len(), 64, "blake3 hash should be 64 hex chars");

    // Verify hash is correct
    let expected_hash = blake3::hash(content).to_hex().to_string();
    assert_eq!(hash, expected_hash);
}

#[test]
fn read_file_not_found() {
    let dir = TempDir::new().unwrap();
    let result = read_attachment_file(dir.path(), "attachments/nonexistent.png");
    assert!(result.is_err(), "reading nonexistent file should fail");
}

// ── write_attachment_file ────────────────────────────────────────────

#[test]
fn write_file_creates_directories_and_writes() {
    let dir = TempDir::new().unwrap();
    let content = b"test attachment content";

    write_attachment_file(dir.path(), "attachments/subdir/test.png", content).unwrap();

    let full_path = dir.path().join("attachments/subdir/test.png");
    assert!(full_path.exists(), "file should exist after write");
    assert_eq!(std::fs::read(&full_path).unwrap(), content);
}

#[test]
fn write_file_overwrites_existing() {
    let dir = TempDir::new().unwrap();
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    std::fs::write(att_dir.join("test.png"), b"old data").unwrap();

    write_attachment_file(dir.path(), "attachments/test.png", b"new data").unwrap();
    assert_eq!(
        std::fs::read(att_dir.join("test.png")).unwrap(),
        b"new data"
    );
}

/// List `*.tmp-*` sibling entries in `dir` — the orphan shape a crashed
/// atomic write (`write_attachment_file`) would leave behind. Used to
/// assert the temp file never survives, on either the success or the
/// error path.
fn tmp_siblings(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(".tmp-"))
        })
        .collect()
}

/// A successful write must not leave the `<final>.tmp-<ulid>`
/// staging file behind: the atomic rename consumes it. Against the OLD
/// `std::fs::write` implementation this test is vacuous (no temp file was
/// ever created), so it only has teeth against the NEW atomic-rename
/// implementation regressing to "write temp, forget to rename/clean up".
#[test]
fn write_file_leaves_no_tmp_sibling_on_success() {
    let dir = TempDir::new().unwrap();
    write_attachment_file(dir.path(), "attachments/clean.png", b"payload").unwrap();

    let att_dir = dir.path().join("attachments");
    assert!(
        att_dir.join("clean.png").exists(),
        "final file should exist"
    );
    assert_eq!(
        tmp_siblings(&att_dir),
        Vec::<std::path::PathBuf>::new(),
        "no *.tmp-* orphan should remain after a successful atomic write"
    );
}

/// When the final rename step fails, the temp file written just
/// before it must be cleaned up rather than orphaned, and the error must
/// still surface to the caller. We induce the rename failure by making
/// `full_path` an existing (empty) directory: `write_all` + `sync_all` on
/// the sibling temp file succeed, but `fs::rename(temp, full_path)` fails
/// with `EISDIR` because the destination is a directory, not a file.
///
/// Against the OLD `std::fs::write(&full_path, data)` implementation this
/// exact scenario also errors (you cannot `write` over a directory), but it
/// never created a temp file in the first place — the orphan-free assertion
/// here is meaningless there. This test's value is specific to the NEW
/// write-then-rename implementation: it proves the temp file created before
/// the failing rename does not leak.
#[test]
fn write_file_cleans_up_temp_on_rename_failure() {
    let dir = TempDir::new().unwrap();
    let att_dir = dir.path().join("attachments");
    // Final path is an existing empty directory, not a file — rename(2)
    // onto it fails with EISDIR (oldpath is a regular file).
    std::fs::create_dir_all(att_dir.join("blocked.png")).unwrap();

    let result = write_attachment_file(dir.path(), "attachments/blocked.png", b"payload");
    assert!(
        result.is_err(),
        "write should fail when the destination is an existing directory"
    );
    assert!(
        att_dir.join("blocked.png").is_dir(),
        "the blocking directory should be untouched"
    );
    assert_eq!(
        tmp_siblings(&att_dir),
        Vec::<std::path::PathBuf>::new(),
        "no *.tmp-* orphan should remain after a failed write"
    );
}

// ── blake3 hash verification ─────────────────────────────────────────

#[test]
fn hash_verification_detects_corruption() {
    let data = b"original file content";
    let hash = blake3::hash(data).to_hex().to_string();

    // Correct data → hash matches
    let actual = blake3::hash(data).to_hex().to_string();
    assert_eq!(actual, hash);

    // Corrupted data → hash mismatch
    let corrupted = b"corrupted file content";
    let bad_hash = blake3::hash(corrupted).to_hex().to_string();
    assert_ne!(bad_hash, hash, "corrupted data must produce different hash");
}

// ── app_data_dir_from_pool ───────────────────────────────────────────

#[tokio::test]
async fn app_data_dir_from_pool_resolves_correctly() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    let resolved = app_data_dir_from_pool(&pool).await.unwrap();
    assert_eq!(
        resolved.canonicalize().unwrap(),
        dir.path().canonicalize().unwrap(),
        "resolved app_data_dir should match the temp directory"
    );
}

// ── get_attachment_fs_path ────────────────────────────────────────────

#[tokio::test]
async fn get_fs_path_returns_path_for_existing_attachment() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT1', 'BLK1', 'image/png', 'photo.png', 1024, 'attachments/att1.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let path = get_attachment_fs_path(&pool, "ATT1").await.unwrap();
    assert_eq!(path.as_deref(), Some("attachments/att1.png"));

    let none = get_attachment_fs_path(&pool, "NONEXISTENT").await.unwrap();
    assert!(none.is_none());
}

// ── resolve_offer_hash (stored content_hash short-circuit) ─────

/// (a) A backfilled `content_hash` that matches the on-disk file's size is
/// used DIRECTLY — the returned hash equals the stored value and the file is
/// never streamed/re-hashed. We prove "no re-hash" by storing a SENTINEL hash
/// that does NOT equal the file's real blake3: if the fast path fired we get
/// the sentinel back; if it fell through to a re-hash we'd get the real digest.
#[tokio::test]
async fn resolve_offer_hash_uses_stored_hash_without_rehash() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    let bytes: &[u8] = b"real attachment bytes";
    std::fs::write(att_dir.join("a.bin"), bytes).unwrap();
    let real_hash = blake3::hash(bytes).to_hex().to_string();
    // Deliberately-wrong stored hash so a re-hash would be observable.
    let sentinel = "deadbeef".repeat(8);
    assert_ne!(sentinel, real_hash);

    let meta = AttachmentSendMeta {
        fs_path: "attachments/a.bin".to_string(),
        size_bytes: i64::try_from(bytes.len()).expect("test fixture fits in i64"),
        content_hash: Some(sentinel.clone()),
    };
    let (size, hash) = resolve_offer_hash(dir.path(), &meta).await.unwrap();
    assert_eq!(size, bytes.len() as u64);
    assert_eq!(
        hash, sentinel,
        "stored hash must be used verbatim (no re-hash)"
    );
    // keep the pool referenced so the DB file lives for the test duration
    drop(pool);
}

/// (b) When `content_hash IS NULL`, fall back to the full re-hash and produce
/// the correct blake3 digest.
#[tokio::test]
async fn resolve_offer_hash_null_falls_back_to_rehash() {
    let dir = TempDir::new().unwrap();
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    let bytes: &[u8] = b"bytes with no stored hash";
    std::fs::write(att_dir.join("b.bin"), bytes).unwrap();
    let real_hash = blake3::hash(bytes).to_hex().to_string();

    let meta = AttachmentSendMeta {
        fs_path: "attachments/b.bin".to_string(),
        size_bytes: i64::try_from(bytes.len()).expect("test fixture fits in i64"),
        content_hash: None,
    };
    let (size, hash) = resolve_offer_hash(dir.path(), &meta).await.unwrap();
    assert_eq!(size, bytes.len() as u64);
    assert_eq!(
        hash, real_hash,
        "NULL content_hash must fall back to a real re-hash"
    );
}

/// (c) Size drift (the on-disk file no longer matches the DB row's
/// `size_bytes`, with a stale stored hash) must fall back and re-hash the
/// CURRENT bytes rather than ship the stale hash.
#[tokio::test]
async fn resolve_offer_hash_size_drift_falls_back_to_rehash() {
    let dir = TempDir::new().unwrap();
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    // File on disk now holds DIFFERENT (longer) bytes than the DB row records.
    let new_bytes: &[u8] = b"the file grew on disk since it was hashed";
    std::fs::write(att_dir.join("c.bin"), new_bytes).unwrap();
    let real_hash = blake3::hash(new_bytes).to_hex().to_string();
    let stale_hash = "abadcafe".repeat(8);
    assert_ne!(stale_hash, real_hash);

    let meta = AttachmentSendMeta {
        fs_path: "attachments/c.bin".to_string(),
        // DB row records the OLD (smaller) size — the guard must reject it.
        size_bytes: 5,
        content_hash: Some(stale_hash.clone()),
    };
    let (size, hash) = resolve_offer_hash(dir.path(), &meta).await.unwrap();
    assert_eq!(
        size,
        new_bytes.len() as u64,
        "must advertise the current on-disk size"
    );
    assert_eq!(
        hash, real_hash,
        "size drift must re-hash current bytes, not ship stale hash"
    );
    assert_ne!(hash, stale_hash);
}

// ── read + write round-trip ──────────────────────────────────────────

#[test]
fn write_then_read_roundtrip_preserves_data() {
    let dir = TempDir::new().unwrap();
    let original = b"binary attachment data \x00\x01\x02\xFF";

    write_attachment_file(dir.path(), "attachments/roundtrip.bin", original).unwrap();
    let (data, hash) = read_attachment_file(dir.path(), "attachments/roundtrip.bin").unwrap();

    assert_eq!(data, original, "data must survive write→read roundtrip");
    let expected_hash = blake3::hash(original).to_hex().to_string();
    assert_eq!(hash, expected_hash, "hash must match after roundtrip");
}

// ── empty file handling ──────────────────────────────────────────────

#[test]
fn write_and_read_empty_file() {
    let dir = TempDir::new().unwrap();
    write_attachment_file(dir.path(), "attachments/empty.bin", b"").unwrap();
    let (data, hash) = read_attachment_file(dir.path(), "attachments/empty.bin").unwrap();
    assert!(data.is_empty(), "empty file should read as empty");
    let expected_hash = blake3::hash(b"").to_hex().to_string();
    assert_eq!(hash, expected_hash, "empty file hash should match");
}

// ── large file handling ──────────────────────────────────────────────

#[test]
fn write_and_read_large_file() {
    let dir = TempDir::new().unwrap();
    // 1 MB file
    let data = vec![0xABu8; 1_000_000];
    write_attachment_file(dir.path(), "attachments/large.bin", &data).unwrap();
    let (read_data, hash) = read_attachment_file(dir.path(), "attachments/large.bin").unwrap();
    assert_eq!(read_data.len(), 1_000_000);
    assert_eq!(read_data, data);
    let expected_hash = blake3::hash(&data).to_hex().to_string();
    assert_eq!(hash, expected_hash);
}

// ── BINARY_FRAME_CHUNK_SIZE constant ────────────────────────────────

/// The constant is not a frame budget: QUIC has no frames and there is
/// no `MAX_MSG_SIZE` for it to stay under. What it *is* is the size of
/// `transport::bulk`'s copy buffer, and the file-transfer progress callback
/// ticks exactly once per filled buffer. So the property worth pinning is that
/// the two constants stay equal — if `BULK_COPY_BYTES` drifted, every
/// per-buffer progress assertion in this file would silently change cadence
/// without any of them failing.
#[test]
fn file_chunk_size_matches_the_bulk_copy_buffer() {
    assert_eq!(
        crate::transport::bulk::BULK_COPY_BYTES,
        BINARY_FRAME_CHUNK_SIZE,
        "progress ticks once per copy buffer; the two constants must stay equal"
    );
    assert_eq!(
        BINARY_FRAME_CHUNK_SIZE, 5_000_000,
        "BINARY_FRAME_CHUNK_SIZE should be 5 MB"
    );
}

// ── find_missing_attachments with multiple missing ───────────────────

#[tokio::test]
async fn find_missing_returns_all_missing_attachments() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // Insert 3 attachments, all with missing files
    for i in 1..=3 {
        sqlx::query(
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES (?, 'BLK1', 'image/png', ?, 100, ?, 1736942400000)",
        )
        .bind(format!("ATT{i}"))
        .bind(format!("file{i}.png"))
        .bind(format!("attachments/att{i}.png"))
        .execute(&pool)
        .await
        .unwrap();
    }

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert_eq!(missing.len(), 3, "all 3 attachments should be missing");
}

// ── truncated / partial file detection ─────────────────────────

/// A file that exists on disk but is shorter than the DB's
/// `size_bytes` (e.g. interrupted download, antivirus 0-byte stub,
/// partial write) MUST be re-classified as missing so the next sync
/// cycle re-requests it. With `Path::exists()` alone the truncated stub
/// would be treated as present forever.
#[tokio::test]
async fn find_missing_attachments_treats_truncated_file_as_missing() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // DB row claims size 1024 bytes...
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT_TRUNC', 'BLK1', 'image/png', 'photo.png', 1024, 'attachments/trunc.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    // ...but the on-disk stub is 0 bytes (interrupted download /
    // antivirus quarantine / partial write).
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    std::fs::write(att_dir.join("trunc.png"), b"").unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();

    assert!(
        missing.iter().any(|m| m.id == "ATT_TRUNC"),
        "truncated file (0 bytes vs DB's 1024) must be re-requested; got {missing:?}",
    );
}

// ── SyncMessage serde roundtrip for file transfer variants ───────────

#[test]
fn file_request_serde_roundtrip() {
    let msg = SyncMessage::FileRequest {
        attachment_ids: vec!["ATT1".into(), "ATT2".into(), "ATT3".into()],
    };
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed, msg, "FileRequest must survive serde roundtrip");
    assert!(
        json.contains("\"type\":\"FileRequest\""),
        "must contain type tag"
    );
}

#[test]
fn file_offer_serde_roundtrip() {
    let msg = SyncMessage::FileOffer {
        attachment_id: "ATT1".into(),
        size_bytes: 1_048_576,
        blake3_hash: "a".repeat(64),
        content_hash: None,
    };
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed, msg, "FileOffer must survive serde roundtrip");
}

#[test]
fn file_received_serde_roundtrip() {
    let msg = SyncMessage::FileReceived {
        attachment_id: "ATT1".into(),
    };
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed, msg, "FileReceived must survive serde roundtrip");
}

#[test]
fn file_transfer_complete_serde_roundtrip() {
    let msg = SyncMessage::FileTransferComplete;
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(
        parsed, msg,
        "FileTransferComplete must survive serde roundtrip"
    );
}

#[test]
fn file_request_empty_ids_serde_roundtrip() {
    let msg = SyncMessage::FileRequest {
        attachment_ids: vec![],
    };
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(
        parsed, msg,
        "FileRequest with empty ids must survive roundtrip"
    );
}

#[test]
fn file_offer_zero_size_serde_roundtrip() {
    let msg = SyncMessage::FileOffer {
        attachment_id: "ATT1".into(),
        size_bytes: 0,
        blake3_hash: "b".repeat(64),
        content_hash: None,
    };
    let json = serde_json::to_string(&msg).unwrap();
    let parsed: SyncMessage = serde_json::from_str(&json).unwrap();
    assert_eq!(
        parsed, msg,
        "FileOffer with zero size must survive roundtrip"
    );
}

// ── FileTransferStats default ────────────────────────────────────────

#[test]
fn file_transfer_stats_defaults_to_zero() {
    let stats = FileTransferStats::default();
    assert_eq!(stats.files_sent, 0);
    assert_eq!(stats.files_received, 0);
    assert_eq!(stats.bytes_sent, 0);
    assert_eq!(stats.bytes_received, 0);
    assert_eq!(stats.skipped_not_found, 0);
}

// ── MissingAttachment clone ──────────────────────────────────────────

#[test]
fn missing_attachment_is_cloneable_and_debuggable() {
    let ma = MissingAttachment {
        id: "ATT1".into(),
        fs_path: "attachments/att1.png".into(),
    };
    let clone = ma.clone();
    assert_eq!(clone.id, ma.id);
    assert_eq!(clone.fs_path, ma.fs_path);
    // Debug impl check
    let debug = format!("{ma:?}");
    assert!(debug.contains("ATT1"));
}

// ── File transfer protocol integration tests ─────────────────────────

// These tests build on `transport::test_support::quic_pair`, a live QUIC
// bi-stream between two loopback iroh endpoints. `pair.client` is the initiator
// and `pair.server` the responder. The pair owns both endpoints, so it must
// outlive the transfer; dropping it closes the connection, which is why nothing
// here calls a `shutdown`.

/// Insert a block + attachment record for protocol tests.
async fn insert_test_attachment(pool: &SqlitePool, att_id: &str, fs_path: &str, size: i64) {
    let blk_id = format!("BLK_{att_id}");
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'test')")
        .bind(&blk_id)
        .execute(pool)
        .await
        .unwrap();

    sqlx::query(
        "INSERT INTO attachments \
         (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, 'application/octet-stream', 'file.bin', ?, ?, unixepoch('now') * 1000)",
    )
    .bind(att_id)
    .bind(&blk_id)
    .bind(size)
    .bind(fs_path)
    .execute(pool)
    .await
    .unwrap();
}

// ── pretally_bytes_total (one IN query, no N+1) ───────────────────────

/// Reference implementation as a per-attachment N+1 loop.
/// The batched `pretally_bytes_total` must return exactly this sum for
/// every input, so the test asserts parity rather than a hardcoded total.
async fn pretally_bytes_total_loop_reference(pool: &SqlitePool, ids: &[String]) -> u64 {
    let mut total: u64 = 0;
    for id in ids {
        if let Ok(Some(meta)) = get_attachment_receive_meta(pool, id).await {
            total = total.saturating_add(u64::try_from(meta.size_bytes).unwrap_or(0));
        }
    }
    total
}

#[tokio::test]
async fn pretally_bytes_total_matches_per_attachment_loop() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    insert_test_attachment(&pool, "ATT_A", "attachments/a.bin", 1024).await;
    insert_test_attachment(&pool, "ATT_B", "attachments/b.bin", 15).await;
    insert_test_attachment(&pool, "ATT_C", "attachments/c.bin", 0).await;

    // Mix of present ids plus a MISSING id (never inserted). The missing id
    // must contribute nothing — exactly like the loop's `Ok(None)` arm.
    let ids: Vec<String> = ["ATT_A", "ATT_B", "ATT_MISSING", "ATT_C"]
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let batched = pretally_bytes_total(&pool, &ids).await;
    let looped = pretally_bytes_total_loop_reference(&pool, &ids).await;

    assert_eq!(
        batched, looped,
        "batched pre-tally must equal the per-attachment loop sum"
    );
    assert_eq!(batched, 1039, "1024 + 15 + 0 (+ 0 for the missing id)");
}

#[tokio::test]
async fn pretally_bytes_total_all_missing_and_empty_are_zero() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    // Empty request → zero (and no query at all).
    let empty: Vec<String> = Vec::new();
    assert_eq!(pretally_bytes_total(&pool, &empty).await, 0);
    assert_eq!(pretally_bytes_total_loop_reference(&pool, &empty).await, 0);

    // All-missing request → zero, matching the loop's every-id-`Ok(None)` path
    // (COALESCE(SUM(...), 0) over zero JOIN rows).
    let missing: Vec<String> = vec!["NOPE1".to_string(), "NOPE2".to_string()];
    let batched = pretally_bytes_total(&pool, &missing).await;
    assert_eq!(batched, 0, "all-missing pre-tally must be zero");
    assert_eq!(
        batched,
        pretally_bytes_total_loop_reference(&pool, &missing).await,
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_initiator_requests_and_receives_files() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    let responder_dir = TempDir::new().unwrap();
    let responder_pool = init_pool(&responder_dir.path().join("test.db"))
        .await
        .unwrap();

    let file_data = b"test photo data for protocol transfer";
    let expected_hash = blake3::hash(file_data).to_hex().to_string();

    // Both DBs have the same attachment record
    insert_test_attachment(
        &initiator_pool,
        "ATT01",
        "attachments/photo.jpg",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    insert_test_attachment(
        &responder_pool,
        "ATT01",
        "attachments/photo.jpg",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    // File exists ONLY on the responder side
    write_attachment_file(responder_dir.path(), "attachments/photo.jpg", file_data).unwrap();
    assert!(!initiator_dir.path().join("attachments/photo.jpg").exists());

    let mut pair = quic_pair().await;

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (responder_result, initiator_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &responder_pool,
            responder_dir.path(),
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None,
        ),
    );

    let sender_stats = responder_result.unwrap();
    let receiver_stats = initiator_result.unwrap();

    // File now exists in initiator's dir with correct data and hash
    let (data, hash) = read_attachment_file(initiator_dir.path(), "attachments/photo.jpg").unwrap();
    assert_eq!(data, file_data);
    assert_eq!(hash, expected_hash);

    // Stats
    assert_eq!(receiver_stats.files_received, 1);
    assert_eq!(
        receiver_stats.bytes_received,
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64")
    );
    assert_eq!(sender_stats.files_sent, 1);
    assert_eq!(
        sender_stats.bytes_sent,
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64")
    );
}

/// Per-copy-buffer file-transfer progress emission.
///
/// Pins the contract that `run_file_transfer_*` emits
/// [`SyncEvent::FileProgress`] events through the supplied event sink:
/// - one initial tick when the phase starts (so the UI gets a
///   denominator immediately),
/// - at least one tick mid-stream whose `bytes_done` is strictly
///   between 0 and `bytes_total` for an attachment larger than one
///   copy buffer,
/// - a terminal tick after the file finishes whose
///   `files_done == files_total` and `bytes_done == bytes_total`,
/// - a final `phase: "complete"` tick from the top-level
///   `run_file_transfer_initiator` so the UI can reset.
///
/// `transport::bulk` ticks once per filled copy buffer, and `BULK_COPY_BYTES ==
/// BINARY_FRAME_CHUNK_SIZE` (see
/// `file_chunk_size_matches_the_bulk_copy_buffer`). So a >1-buffer file
/// still fires the callback at least twice; the captured events let us
/// pin "bytes_done grows monotonically."
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_run_file_transfer_emits_per_buffer_progress() {
    use crate::sync_constants::BINARY_FRAME_CHUNK_SIZE;

    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();
    let responder_dir = TempDir::new().unwrap();
    let responder_pool = init_pool(&responder_dir.path().join("test.db"))
        .await
        .unwrap();

    // Build a file that spans more than one copy buffer (1.5 × buffer
    // size) so the callback fires at least twice — that's the whole
    // point of the streaming progress contract.
    let multi_buffer_size = BINARY_FRAME_CHUNK_SIZE + BINARY_FRAME_CHUNK_SIZE / 2;
    let file_data: Vec<u8> = (0..multi_buffer_size)
        .map(|i| u8::try_from(i % 251).expect("i % 251 < 256 fits in u8"))
        .collect();
    insert_test_attachment(
        &initiator_pool,
        "ATTBIG",
        "attachments/big.bin",
        i64::try_from(file_data.len()).expect("test fixture fits in i64"),
    )
    .await;
    insert_test_attachment(
        &responder_pool,
        "ATTBIG",
        "attachments/big.bin",
        i64::try_from(file_data.len()).expect("test fixture fits in i64"),
    )
    .await;
    write_attachment_file(responder_dir.path(), "attachments/big.bin", &file_data).unwrap();
    assert!(!initiator_dir.path().join("attachments/big.bin").exists());

    let mut pair = quic_pair().await;

    // Capture every SyncEvent emitted on the initiator (receiving) side.
    // Keep the concrete handle for assertions; clone-coerce a trait
    // object handle for the progress hook.
    let init_recorder: Arc<RecordingEventSink> = Arc::new(RecordingEventSink::new());
    let init_sink: Arc<dyn SyncEventSink> = init_recorder.clone();
    let init_progress = FileTransferProgress {
        event_sink: &init_sink,
        remote_device_id: "DEV_RESPONDER",
    };

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (responder_result, initiator_result) = tokio::join!(
        // Responder side: not under test for emission, no progress hook.
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &responder_pool,
            responder_dir.path(),
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            Some(&init_progress),
        ),
    );

    let _sender_stats = responder_result.unwrap();
    let receiver_stats = initiator_result.unwrap();
    assert_eq!(receiver_stats.files_received, 1);

    // Pull the file-progress envelope out of the recorded events.
    let recorded = init_recorder.events();
    let file_events: Vec<_> = recorded
        .iter()
        .filter_map(|e| match e {
            SyncEvent::FileProgress {
                phase,
                files_done,
                files_total,
                bytes_done,
                bytes_total,
                ..
            } => Some((
                phase.clone(),
                *files_done,
                *files_total,
                *bytes_done,
                *bytes_total,
            )),
            _ => None,
        })
        .collect();

    // ── Contract assertions ───────────────────────────────────────────
    assert!(
        file_events.len() >= 3,
        "expected at least an initial tick + ≥1 per-buffer tick + terminal file tick, got {}",
        file_events.len()
    );

    // Every event is in the "receiving" phase (the receive helper).
    for (phase, _, files_total, _, _) in &file_events {
        assert_eq!(phase, "receiving", "expected only receiving-phase events");
        assert_eq!(*files_total, 1, "files_total should be the requested count");
    }

    // First event: zero progress (the "denominator" tick).
    let (_, first_done, _, first_bytes, first_total) = &file_events[0];
    assert_eq!(*first_done, 0, "first tick: no files done yet");
    assert_eq!(*first_bytes, 0, "first tick: no bytes received yet");
    assert!(
        *first_total > 0,
        "first tick: bytes_total must be advertised"
    );

    // bytes_done grows monotonically across the recorded sequence.
    let mut prev = 0u64;
    for (_, _, _, bytes_done, _) in &file_events {
        assert!(
            *bytes_done >= prev,
            "bytes_done must be monotonically non-decreasing, saw {prev} then {bytes_done}"
        );
        prev = *bytes_done;
    }

    // At least one mid-stream tick (bytes_done > 0 AND < bytes_total).
    // This is what proves the per-buffer callback ran rather than just
    // pre/post.
    let saw_midstream = file_events
        .iter()
        .any(|(_, _, _, b, total)| *b > 0 && b < total);
    assert!(
        saw_midstream,
        "expected at least one per-buffer mid-stream tick, got {file_events:?}"
    );

    // Terminal file tick: files_done == files_total and bytes_done == bytes_total.
    let last = file_events.last().expect("events non-empty");
    assert_eq!(
        last.1, last.2,
        "terminal file tick: files_done == files_total"
    );
    assert_eq!(
        last.3, last.4,
        "terminal file tick: bytes_done == bytes_total"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_empty_transfer_when_no_missing_files() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    let responder_dir = TempDir::new().unwrap();
    let responder_pool = init_pool(&responder_dir.path().join("test.db"))
        .await
        .unwrap();

    let file_data = b"already present on both sides";

    insert_test_attachment(
        &initiator_pool,
        "ATT01",
        "attachments/photo.jpg",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    insert_test_attachment(
        &responder_pool,
        "ATT01",
        "attachments/photo.jpg",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    // File exists on BOTH sides → nothing to transfer
    write_attachment_file(initiator_dir.path(), "attachments/photo.jpg", file_data).unwrap();
    write_attachment_file(responder_dir.path(), "attachments/photo.jpg", file_data).unwrap();

    let mut pair = quic_pair().await;

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (responder_result, initiator_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &responder_pool,
            responder_dir.path(),
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None,
        ),
    );

    let sender_stats = responder_result.unwrap();
    let receiver_stats = initiator_result.unwrap();

    assert_eq!(receiver_stats.files_received, 0);
    assert_eq!(receiver_stats.bytes_received, 0);
    assert_eq!(sender_stats.files_sent, 0);
    assert_eq!(sender_stats.bytes_sent, 0);
}

// ── An offer is held to the hash the attachment was added with ──

/// A row naming the hash of `bytes`, as a peer's row does once the add op
/// carries it. Its own file is absent, so the receive loop requests it.
async fn insert_attachment_added_with(
    pool: &SqlitePool,
    att_id: &str,
    fs_path: &str,
    bytes: &[u8],
) {
    insert_test_attachment(pool, att_id, fs_path, i64::try_from(bytes.len()).unwrap()).await;
    sqlx::query("UPDATE attachments SET content_hash = ? WHERE id = ?")
        .bind(blake3::hash(bytes).to_hex().to_string())
        .bind(att_id)
        .execute(pool)
        .await
        .unwrap();
}

/// Offer `bytes`, hashed truthfully, for `attachment_id` through the
/// production receive loop. Returns the receiver's result and whether it ACKed.
async fn offer_file_5608(
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    attachment_id: &str,
    bytes: &[u8],
) -> (Result<FileTransferStats, AppError>, bool) {
    let mut pair = quic_pair().await;
    let size = u64::try_from(bytes.len()).unwrap();
    let hash = blake3::hash(bytes).to_hex().to_string();
    let (client, server) = (&mut pair.client, &mut pair.server);
    let att = attachment_id.to_owned();
    let payload = bytes.to_vec();
    let (receiver_done, receiver_done_rx) = tokio::sync::oneshot::channel::<()>();
    let sender = async move {
        let request = recv_sync_message(&mut server.recv).await.unwrap();
        assert!(
            matches!(&request, SyncMessage::FileRequest { attachment_ids } if attachment_ids == std::slice::from_ref(&att)),
            "the receiver asks for the row's bytes first, got {request:?}"
        );
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: att,
                size_bytes: size,
                blake3_hash: hash.clone(),
                content_hash: Some(hash),
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            std::io::Cursor::new(payload),
            size,
            |_| {},
        )
        .await
        .unwrap();
        // The receiver ACKs or ends the file phase without one. Its end, not a
        // clock, closes this wait, so a slow disk cannot turn an ACK into none.
        let acked = tokio::select! {
            reply = recv_sync_message(&mut server.recv) => {
                matches!(reply, Ok(SyncMessage::FileReceived { .. }))
            }
            _ = receiver_done_rx => false,
        };
        if acked {
            send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
                .await
                .unwrap();
        }
        acked
    };
    let cancel = AtomicBool::new(false);
    let receiver = async {
        let result = request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            pool,
            app_data_dir,
            &cancel,
            None,
        )
        .await;
        let _ = receiver_done.send(());
        result
    };
    let (acked, result) = tokio::join!(sender, receiver);
    (result, acked)
}

/// The refusal comes before the content-addressed link: a blob this device
/// holds under the OFFERED hash is not linked to a row added with other bytes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_of_other_bytes_is_not_linked_to_a_blob_held_under_its_hash_5608() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let other = b"other bytes of that length";
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    std::fs::write(dir.path().join("attachments/other.bin"), other).unwrap();
    insert_blob_row(
        &pool,
        &blake3::hash(other).to_hex(),
        "attachments/other.bin",
        i64::try_from(other.len()).unwrap(),
    )
    .await;
    insert_attachment_added_with(
        &pool,
        "ATT_H",
        "attachments/h.bin",
        b"the bytes that were added!",
    )
    .await;

    let (result, acked) = offer_file_5608(&pool, dir.path(), "ATT_H", other).await;

    assert_eq!(
        result.expect("a refused offer is skipped").files_received,
        0
    );
    assert!(acked, "a skipped offer is ACKed, so the sender moves on");
    let fs_path: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT_H'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fs_path, "attachments/h.bin",
        "the row is not linked to the other bytes"
    );
}

/// The added bytes themselves are accepted, written and ACKed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_of_the_added_bytes_is_accepted_5608() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let added = b"the bytes that were added!";
    insert_attachment_added_with(&pool, "ATT_H", "attachments/h.bin", added).await;

    let (result, acked) = offer_file_5608(&pool, dir.path(), "ATT_H", added).await;

    assert_eq!(
        result.expect("the added bytes are accepted").files_received,
        1
    );
    assert!(acked, "an accepted offer is ACKed");
    assert_eq!(
        std::fs::read(dir.path().join("attachments/h.bin")).unwrap(),
        added
    );
}

// ── A refused offer is skipped, and the round's later files still arrive ──

/// Offer `refused` for `ATT_BAD` (its announced hash, then its bytes), then
/// `good` truthfully for `ATT_GOOD`, through the production receive loop.
/// Returns the receiver's result and how many offers it ACKed.
async fn offer_refused_then_good(
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    refused: (String, &[u8]),
    good: &[u8],
) -> (Result<FileTransferStats, AppError>, u32) {
    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);
    let (refused_hash, refused_bytes) = (refused.0, refused.1.to_vec());
    let offers = [
        ("ATT_BAD", refused_hash, refused_bytes),
        (
            "ATT_GOOD",
            blake3::hash(good).to_hex().to_string(),
            good.to_vec(),
        ),
    ];
    let (receiver_done, mut receiver_done_rx) = tokio::sync::oneshot::channel::<()>();
    let sender = async move {
        let request = recv_sync_message(&mut server.recv).await.unwrap();
        let SyncMessage::FileRequest { mut attachment_ids } = request else {
            panic!("the receiver asks for its missing files first, got {request:?}");
        };
        attachment_ids.sort();
        assert_eq!(attachment_ids, ["ATT_BAD", "ATT_GOOD"]);

        let mut acked = 0;
        for (attachment_id, hash, payload) in offers {
            let size = u64::try_from(payload.len()).unwrap();
            send_sync_message(
                &mut server.send,
                &SyncMessage::FileOffer {
                    attachment_id: attachment_id.into(),
                    size_bytes: size,
                    blake3_hash: hash.clone(),
                    content_hash: Some(hash),
                },
            )
            .await
            .unwrap();
            send_bulk(
                &mut server.send,
                std::io::Cursor::new(payload),
                size,
                |_| {},
            )
            .await
            .unwrap();
            // The receiver ACKs this offer or ends the file phase; its end,
            // not a clock, closes the wait.
            let reply = tokio::select! {
                reply = recv_sync_message(&mut server.recv) => reply.ok(),
                _ = &mut receiver_done_rx => None,
            };
            match reply {
                Some(SyncMessage::FileReceived { attachment_id: id }) if id == attachment_id => {
                    acked += 1;
                }
                _ => return acked,
            }
        }
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
        acked
    };
    let cancel = AtomicBool::new(false);
    let receiver = async {
        let result = request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            pool,
            app_data_dir,
            &cancel,
            None,
        )
        .await;
        let _ = receiver_done.send(());
        result
    };
    let (acked, result) = tokio::join!(sender, receiver);
    (result, acked)
}

/// The outcome every refusal must have: the refused file is ACKed so the
/// sender moves on, nothing is written for it, and the file after it lands.
fn assert_refused_file_skipped_and_good_file_received(
    app_data_dir: &std::path::Path,
    outcome: (Result<FileTransferStats, AppError>, u32),
    good: &[u8],
) {
    let (result, acked) = outcome;
    let stats = result.expect("one refused file must not end the file phase");
    assert_eq!(acked, 2, "both offers are ACKed, so the sender moves on");
    assert_eq!(stats.files_received, 1, "only the good file is counted");
    assert_eq!(stats.bytes_received, u64::try_from(good.len()).unwrap());
    assert_eq!(
        std::fs::read(app_data_dir.join("attachments/good.bin")).unwrap(),
        good
    );
    assert!(
        !app_data_dir.join("attachments/bad.bin").exists(),
        "nothing is written for the refused file"
    );
}

const GOOD_BYTES: &[u8] = b"the file after the bad one in the round";

/// A sender whose copy changed since the add (hashed fresh, so the offer names
/// other bytes than the row) is refused, and the next file still arrives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_of_other_bytes_does_not_block_the_files_after_it() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    insert_attachment_added_with(
        &pool,
        "ATT_BAD",
        "attachments/bad.bin",
        b"the bytes that were added!",
    )
    .await;
    insert_attachment_added_with(&pool, "ATT_GOOD", "attachments/good.bin", GOOD_BYTES).await;

    let other = b"other bytes of that length";
    let outcome = offer_refused_then_good(
        &pool,
        dir.path(),
        (blake3::hash(other).to_hex().to_string(), other),
        GOOD_BYTES,
    )
    .await;

    assert_refused_file_skipped_and_good_file_received(dir.path(), outcome, GOOD_BYTES);
}

/// A sender whose copy is a different length than the row records is refused,
/// and the next file still arrives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_of_another_size_does_not_block_the_files_after_it() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    // Hashless, so the offer reaches the size check.
    insert_test_attachment(&pool, "ATT_BAD", "attachments/bad.bin", 100).await;
    insert_attachment_added_with(&pool, "ATT_GOOD", "attachments/good.bin", GOOD_BYTES).await;

    let truncated = [0xAAu8; 60];
    let outcome = offer_refused_then_good(
        &pool,
        dir.path(),
        (blake3::hash(&truncated).to_hex().to_string(), &truncated),
        GOOD_BYTES,
    )
    .await;

    assert_refused_file_skipped_and_good_file_received(dir.path(), outcome, GOOD_BYTES);
}

/// A sender that offers its stored hash over bytes that no longer match it (a
/// same-size corruption) fails the commit's hash check, and the next file
/// still arrives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bytes_that_fail_the_offered_hash_do_not_block_the_files_after_them() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let added = b"the bytes that were added!";
    insert_attachment_added_with(&pool, "ATT_BAD", "attachments/bad.bin", added).await;
    insert_attachment_added_with(&pool, "ATT_GOOD", "attachments/good.bin", GOOD_BYTES).await;

    let outcome = offer_refused_then_good(
        &pool,
        dir.path(),
        (
            blake3::hash(added).to_hex().to_string(),
            b"other bytes of that length",
        ),
        GOOD_BYTES,
    )
    .await;

    assert_refused_file_skipped_and_good_file_received(dir.path(), outcome, GOOD_BYTES);
}

// ── A refused offer is not asked of that peer again ──

/// One file phase of this device under `refused`, against a peer that offers
/// each of `offers` it is asked for: the hash it announces, then its bytes.
/// Returns the ids this device asked for.
async fn file_phase_with_a_peer_offering(
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    refused: &RefusedOffers,
    offers: &[(&str, String, &[u8])],
) -> Vec<String> {
    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);
    let peer = async move {
        let request = recv_sync_message(&mut server.recv).await.unwrap();
        let SyncMessage::FileRequest { mut attachment_ids } = request else {
            panic!("the receiver asks for its missing files first, got {request:?}");
        };
        attachment_ids.sort();
        for (attachment_id, hash, payload) in offers {
            if !attachment_ids.iter().any(|id| id == attachment_id) {
                continue;
            }
            let size = u64::try_from(payload.len()).unwrap();
            send_sync_message(
                &mut server.send,
                &SyncMessage::FileOffer {
                    attachment_id: (*attachment_id).into(),
                    size_bytes: size,
                    blake3_hash: hash.clone(),
                    content_hash: Some(hash.clone()),
                },
            )
            .await
            .unwrap();
            send_bulk(
                &mut server.send,
                std::io::Cursor::new(payload.to_vec()),
                size,
                |_| {},
            )
            .await
            .unwrap();
            let reply = recv_sync_message(&mut server.recv).await.unwrap();
            assert!(
                matches!(&reply, SyncMessage::FileReceived { attachment_id: id } if id == attachment_id),
                "every offer is ACKed, got {reply:?}"
            );
        }
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
        attachment_ids
    };
    let cancel = AtomicBool::new(false);
    let receiver = crate::sync_files::request_and_receive_files(
        &mut client.send,
        &mut client.recv,
        pool,
        app_data_dir,
        refused,
        &cancel,
        None,
    );
    let (asked, result) = tokio::join!(peer, receiver);
    result.expect("the file phase ends cleanly");
    asked
}

const ADDED_BYTES: &[u8] = b"the bytes that were added!";
const OTHER_BYTES: &[u8] = b"other bytes of that length";

fn hash_of(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// A device whose `ATT_BAD` is missing, and the offer of it that a peer with a
/// damaged copy makes, for each way an offer is refused.
async fn device_and_refused_offer(case: &str) -> (TempDir, SqlitePool, (String, &'static [u8])) {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let offer = match case {
        "other bytes than the row's hash" => {
            insert_attachment_added_with(&pool, "ATT_BAD", "attachments/bad.bin", ADDED_BYTES)
                .await;
            (hash_of(OTHER_BYTES), OTHER_BYTES)
        }
        "another size than the row's" => {
            // Hashless, so the offer reaches the size check.
            insert_test_attachment(&pool, "ATT_BAD", "attachments/bad.bin", 100).await;
            (hash_of(OTHER_BYTES), OTHER_BYTES)
        }
        "bytes that fail the offered hash" => {
            insert_attachment_added_with(&pool, "ATT_BAD", "attachments/bad.bin", ADDED_BYTES)
                .await;
            (hash_of(ADDED_BYTES), OTHER_BYTES)
        }
        other => panic!("no such refusal: {other}"),
    };
    (dir, pool, offer)
}

const REFUSALS: [&str; 3] = [
    "other bytes than the row's hash",
    "another size than the row's",
    "bytes that fail the offered hash",
];

/// A file refused for its size or hash is left out of the next request to the
/// peer that offered it. A peer with no refusal on record, which is every peer
/// after a restart, is still asked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_file_is_not_asked_of_that_peer_again_and_is_asked_of_another() {
    for case in REFUSALS {
        let (dir, pool, (hash, bytes)) = device_and_refused_offer(case).await;
        let that_peer = RefusedOffers::default();
        let offers = [("ATT_BAD", hash, bytes)];

        let mut asked = Vec::new();
        for refused in [&that_peer, &that_peer, &RefusedOffers::default()] {
            asked.push(file_phase_with_a_peer_offering(&pool, dir.path(), refused, &offers).await);
        }

        assert_eq!(
            asked,
            [vec!["ATT_BAD"], vec![], vec!["ATT_BAD"]],
            "refused for {case}: asked once, not again of that peer, and of another"
        );
        assert!(
            !dir.path().join("attachments/bad.bin").exists(),
            "refused for {case}: nothing is stored"
        );
    }
}

/// A refusal holds against the row the offer was judged by. Once the row's
/// hash or size is another, the same offer may be right, so it is asked for
/// again, and here it is accepted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_file_is_asked_for_again_once_its_row_changes() {
    for (case, change) in [
        (
            "other bytes than the row's hash",
            format!(
                "UPDATE attachments SET content_hash = '{}'",
                hash_of(OTHER_BYTES)
            ),
        ),
        (
            "another size than the row's",
            format!("UPDATE attachments SET size_bytes = {}", OTHER_BYTES.len()),
        ),
    ] {
        let (dir, pool, (hash, bytes)) = device_and_refused_offer(case).await;
        let refused = RefusedOffers::default();
        let offers = [("ATT_BAD", hash, bytes)];
        file_phase_with_a_peer_offering(&pool, dir.path(), &refused, &offers).await;

        sqlx::query(sqlx::AssertSqlSafe(change))
            .execute(&pool)
            .await
            .unwrap();
        let asked = file_phase_with_a_peer_offering(&pool, dir.path(), &refused, &offers).await;

        assert_eq!(
            asked,
            ["ATT_BAD"],
            "refused for {case}, then the row changed"
        );
        assert_eq!(
            std::fs::read(dir.path().join("attachments/bad.bin")).unwrap(),
            bytes,
            "refused for {case}: the offer fits the changed row and is stored"
        );
    }
}

/// A file this device could not store is no refusal of the peer's copy: the
/// bytes passed their hash and the rename failed, so the next sync asks again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_this_device_failed_to_store_is_asked_for_again() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    insert_attachment_added_with(&pool, "ATT_BAD", "attachments/bad.bin", ADDED_BYTES).await;
    // A directory where the file belongs: the commit's rename fails.
    std::fs::create_dir_all(dir.path().join("attachments/bad.bin")).unwrap();
    let refused = RefusedOffers::default();
    let offers = [("ATT_BAD", hash_of(ADDED_BYTES), ADDED_BYTES)];

    let mut asked = Vec::new();
    for _ in 0..2 {
        asked.push(file_phase_with_a_peer_offering(&pool, dir.path(), &refused, &offers).await);
    }

    assert_eq!(asked, [["ATT_BAD"], ["ATT_BAD"]]);
    assert!(
        dir.path().join("attachments/bad.bin").is_dir(),
        "the rename failed, so the directory is still there"
    );
}

/// An offer for an attachment with no local DB row must NOT stall
/// the sender. The receiver drains the offered bytes and ALWAYS sends a
/// `FileReceived` ACK on the skip path; the sender then unblocks and the
/// *next* file in the same round still transfers. Without the fix the
/// sender would block on its receive until the 180s `RECV_TIMEOUT`,
/// erroring the file phase and losing the round's remaining files.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_unknown_attachment_acks_and_round_continues() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    // The receiver only knows about ATT_KNOWN. The first offer is for
    // ATT_UNKNOWN (no DB row) — the skip path — followed by a valid
    // offer for ATT_KNOWN that must still land.
    let known_bytes = b"the second file in the round must still arrive";
    let known_hash = blake3::hash(known_bytes).to_hex().to_string();
    insert_test_attachment(
        &initiator_pool,
        "ATT_KNOWN",
        "attachments/known.bin",
        i64::try_from(known_bytes.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    let mut pair = quic_pair().await;

    let (client, server) = (&mut pair.client, &mut pair.server);

    let server_side = async move {
        // 1. Receive FileRequest (only ATT_KNOWN is missing locally).
        let msg = recv_sync_message(&mut server.recv).await.unwrap();
        match msg {
            SyncMessage::FileRequest { attachment_ids } => {
                assert_eq!(attachment_ids, vec!["ATT_KNOWN".to_string()]);
            }
            other => panic!("expected FileRequest, got {other:?}"),
        }

        // 2. Offer a file the receiver has no row for, then ship bytes.
        let unknown_bytes = b"bytes for a file the receiver does not track";
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_UNKNOWN".into(),
                size_bytes: u64::try_from(unknown_bytes.len())
                    .expect("invariant: test fixture file size fits in u64"),
                blake3_hash: blake3::hash(unknown_bytes).to_hex().to_string(),
                content_hash: None,
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            &unknown_bytes[..],
            u64::try_from(unknown_bytes.len()).expect("test fixture size fits in u64"),
            |_| {},
        )
        .await
        .unwrap();

        // 3. The fix: the receiver MUST ACK the skipped file promptly so
        //    we don't block here until RECV_TIMEOUT. Bound the wait so a
        //    regression fails fast instead of hanging the test.
        let ack = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            recv_sync_message(&mut server.recv),
        )
        .await
        .expect("#638: receiver must ACK the skipped unknown attachment (no stall)")
        .expect("receiving the skip ACK failed");
        assert!(
            matches!(
                ack,
                SyncMessage::FileReceived { ref attachment_id } if attachment_id == "ATT_UNKNOWN"
            ),
            "#638: expected FileReceived ACK for the skipped offer, got {ack:?}"
        );

        // 4. Now offer the known file — it must still transfer in the
        //    same round (the sender was not derailed by the skip). This is
        //    also the alignment check: the receiver's drain must have
        //    consumed exactly the unknown file's bytes, or this offer's
        //    length prefix would be read from the wrong stream offset.
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_KNOWN".into(),
                size_bytes: u64::try_from(known_bytes.len())
                    .expect("invariant: test fixture file size fits in u64"),
                blake3_hash: known_hash,
                content_hash: None,
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            &known_bytes[..],
            u64::try_from(known_bytes.len()).expect("test fixture size fits in u64"),
            |_| {},
        )
        .await
        .unwrap();

        let ack2 = recv_sync_message(&mut server.recv).await.unwrap();
        assert!(
            matches!(
                ack2,
                SyncMessage::FileReceived { ref attachment_id } if attachment_id == "ATT_KNOWN"
            ),
            "expected FileReceived ACK for the known file, got {ack2:?}"
        );

        // 5. Conclude this half of the round.
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel_init = AtomicBool::new(false);
    let ((), initiator_result) = tokio::join!(
        server_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None,
        ),
    );

    let stats = initiator_result.expect("receive must succeed despite the skipped offer");
    // The known file landed; the unknown one was deliberately discarded.
    assert_eq!(
        stats.files_received, 1,
        "only the known file should be counted as received"
    );
    let (data, hash) = read_attachment_file(initiator_dir.path(), "attachments/known.bin").unwrap();
    assert_eq!(data, known_bytes);
    assert_eq!(hash, blake3::hash(known_bytes).to_hex().to_string());
}

/// The temp-writer reject path (writer open fails, e.g. a
/// `create_dir_all` collision) has the same no-ACK shape as the
/// unknown-attachment path. It must drain the offered bytes and ACK so
/// the sender unblocks and the round's next file still transfers, rather
/// than stalling until the 180s `RECV_TIMEOUT`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_temp_writer_reject_acks_and_round_continues() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    // ATT_BAD's fs_path needs a parent dir `attachments/blocked` — we
    // plant a *regular file* at that path so `create_dir_all` fails with
    // NotADirectory, forcing `write_attachment_streaming` to error and
    // exercising the temp-writer reject path.
    let bad_bytes = b"bytes for a file whose temp writer cannot open";
    insert_test_attachment(
        &initiator_pool,
        "ATT_BAD",
        "attachments/blocked/bad.bin",
        i64::try_from(bad_bytes.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    let good_bytes = b"the file after the writer-reject must still arrive";
    let good_hash = blake3::hash(good_bytes).to_hex().to_string();
    insert_test_attachment(
        &initiator_pool,
        "ATT_GOOD",
        "attachments/good.bin",
        i64::try_from(good_bytes.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    // Plant the colliding regular file so the temp writer for ATT_BAD
    // fails to create its parent directory.
    std::fs::create_dir_all(initiator_dir.path().join("attachments")).unwrap();
    std::fs::write(
        initiator_dir.path().join("attachments/blocked"),
        b"not a dir",
    )
    .unwrap();

    let mut pair = quic_pair().await;

    let (client, server) = (&mut pair.client, &mut pair.server);

    let server_side = async move {
        // 1. Receive FileRequest. Both files are missing locally; the
        //    order is DB-driven, so accept either ordering and remember
        //    which we'll offer first.
        let msg = recv_sync_message(&mut server.recv).await.unwrap();
        let ids = match msg {
            SyncMessage::FileRequest { attachment_ids } => attachment_ids,
            other => panic!("expected FileRequest, got {other:?}"),
        };
        assert!(ids.contains(&"ATT_BAD".to_string()));
        assert!(ids.contains(&"ATT_GOOD".to_string()));

        // 2. Always offer ATT_BAD (the writer-reject) FIRST.
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_BAD".into(),
                size_bytes: u64::try_from(bad_bytes.len())
                    .expect("invariant: test fixture file size fits in u64"),
                blake3_hash: blake3::hash(bad_bytes).to_hex().to_string(),
                content_hash: None,
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            &bad_bytes[..],
            u64::try_from(bad_bytes.len()).expect("test fixture size fits in u64"),
            |_| {},
        )
        .await
        .unwrap();

        // 3. The fix: ACK must arrive promptly (no RECV_TIMEOUT stall).
        let ack = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            recv_sync_message(&mut server.recv),
        )
        .await
        .expect("#638: receiver must ACK after a temp-writer reject (no stall)")
        .expect("receiving the writer-reject ACK failed");
        assert!(
            matches!(
                ack,
                SyncMessage::FileReceived { ref attachment_id } if attachment_id == "ATT_BAD"
            ),
            "#638: expected FileReceived ACK for the writer-rejected offer, got {ack:?}"
        );

        // 4. Offer the good file — it must still transfer. Reading this
        //    offer at the right stream offset also proves the reject path
        //    drained exactly ATT_BAD's bytes, no more and no fewer.
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_GOOD".into(),
                size_bytes: u64::try_from(good_bytes.len())
                    .expect("invariant: test fixture file size fits in u64"),
                blake3_hash: good_hash,
                content_hash: None,
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            &good_bytes[..],
            u64::try_from(good_bytes.len()).expect("test fixture size fits in u64"),
            |_| {},
        )
        .await
        .unwrap();

        let ack2 = recv_sync_message(&mut server.recv).await.unwrap();
        assert!(
            matches!(
                ack2,
                SyncMessage::FileReceived { ref attachment_id } if attachment_id == "ATT_GOOD"
            ),
            "expected FileReceived ACK for the good file, got {ack2:?}"
        );

        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel_init = AtomicBool::new(false);
    let ((), initiator_result) = tokio::join!(
        server_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None,
        ),
    );

    let stats = initiator_result.expect("receive must succeed despite the temp-writer reject");
    assert_eq!(
        stats.files_received, 1,
        "only the good file should be counted as received"
    );
    let (data, hash) = read_attachment_file(initiator_dir.path(), "attachments/good.bin").unwrap();
    assert_eq!(data, good_bytes);
    assert_eq!(hash, blake3::hash(good_bytes).to_hex().to_string());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_large_file_chunking() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    let responder_dir = TempDir::new().unwrap();
    let responder_pool = init_pool(&responder_dir.path().join("test.db"))
        .await
        .unwrap();

    // File larger than one copy buffer (5 MB) → the bulk copy loop runs
    // more than once. 6 MB total guarantees at least one extra pass.
    let file_size = BINARY_FRAME_CHUNK_SIZE + 1_000_000;
    // `i % 256` is always in 0..256 so the `as u8` cast is exact, but
    // clippy can't prove that through the modulo on `usize`. Allow the
    // lint narrowly here rather than rewriting the deterministic byte
    // pattern with `try_from(...).expect(...)` boilerplate.
    #[allow(clippy::cast_possible_truncation)]
    let file_data: Vec<u8> = (0..file_size).map(|i| (i % 256) as u8).collect();
    let expected_hash = blake3::hash(&file_data).to_hex().to_string();

    insert_test_attachment(
        &initiator_pool,
        "ATT01",
        "attachments/large.bin",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    insert_test_attachment(
        &responder_pool,
        "ATT01",
        "attachments/large.bin",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    write_attachment_file(responder_dir.path(), "attachments/large.bin", &file_data).unwrap();
    assert!(!initiator_dir.path().join("attachments/large.bin").exists());

    let mut pair = quic_pair().await;

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (responder_result, initiator_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &responder_pool,
            responder_dir.path(),
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None,
        ),
    );

    let sender_stats = responder_result.unwrap();
    let receiver_stats = initiator_result.unwrap();

    // File received correctly despite chunking
    let (data, hash) = read_attachment_file(initiator_dir.path(), "attachments/large.bin").unwrap();
    assert_eq!(data.len(), file_data.len());
    assert_eq!(data, file_data);
    assert_eq!(hash, expected_hash);

    // Stats show correct byte counts
    assert_eq!(receiver_stats.files_received, 1);
    assert_eq!(
        receiver_stats.bytes_received,
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64")
    );
    assert_eq!(sender_stats.files_sent, 1);
    assert_eq!(
        sender_stats.bytes_sent,
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64")
    );
}

// ── find_missing_attachments with all files present ──────────────────

#[tokio::test]
async fn find_missing_attachments_all_files_present() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // Create both attachment files on disk; `size_bytes` in the DB
    // Rows below must match each file's on-disk length so
    // size check accepts them as present.
    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();
    std::fs::write(att_dir.join("att1.png"), b"image data 1").unwrap(); // 12 bytes
    std::fs::write(att_dir.join("att2.png"), b"image data 2").unwrap(); // 12 bytes

    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT1', 'BLK1', 'image/png', 'photo1.png', 12, 'attachments/att1.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES ('ATT2', 'BLK1', 'image/png', 'photo2.png', 12, 'attachments/att2.png', 1736942400000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert!(
        missing.is_empty(),
        "all files present on disk → no missing attachments"
    );
}

/// a DANGLING `attachment_blobs` row (the blob is
/// registered but its on-disk file has vanished) must NOT suppress a transfer.
/// `local_blob_path_if_present`'s on-disk check is what guards this — a
/// blob whose file is gone is treated as not-present, so the row whose own
/// file is also missing is still classified as missing and a full transfer is
/// requested. Without the on-disk check the bytes would be lost forever.
#[tokio::test]
async fn find_missing_attachments_not_skipped_when_blob_file_absent_1993() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    // No file is written to disk: neither the row's own fs_path nor the blob's
    // on_disk_path exist. The attachments dir does not even need to exist.
    let hash = "abc123def456deadbeefcafe";

    // Attachment row whose own file is absent, carrying a content_hash.
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
         VALUES ('ATT1', 'BLK1', 'image/png', 'photo.png', 12, 'attachments/att1.png', 1736942400000, ?)",
    )
    .bind(hash)
    .execute(&pool)
    .await
    .unwrap();

    // A DANGLING blob row for the same hash: registered, but its on_disk_path
    // file does not exist.
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
         VALUES (?, 'attachments/blob_gone.png', 12, 1736942400000)",
    )
    .bind(hash)
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();

    // The dangling blob row must NOT suppress the request: ATT1 is missing.
    assert_eq!(
        missing.len(),
        1,
        "a blob row whose file is absent must not suppress the transfer"
    );
    assert_eq!(missing[0].id, "ATT1");

    // And the row must NOT have been repointed at the (non-existent) blob path.
    let fs_path: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fs_path, "attachments/att1.png",
        "row must not be repointed at a blob whose file is absent"
    );
}

// ── find_missing_attachments concurrent probe ─────────────────────────

/// With `buffer_unordered(16)` the
/// per-row `tokio::fs::metadata` probes run concurrently and may complete
/// in any order. This test seeds ~100 attachments (mix of present /
/// missing / truncated) and asserts the returned set matches the expected
/// IDs **order-independently** — the previous serial loop happened to
/// preserve `SELECT` row order, but callers never relied on that and the
/// concurrent shape does not guarantee it.
#[tokio::test]
async fn find_missing_attachments_concurrent_probe_set_equality() {
    use std::collections::HashSet;

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'test')")
        .execute(&pool)
        .await
        .unwrap();

    let att_dir = dir.path().join("attachments");
    std::fs::create_dir_all(&att_dir).unwrap();

    // 100 attachments total. Classification by id mod 3:
    //   0 → present on disk with matching size_bytes (NOT missing)
    // 1 → row in DB, file absent on disk (missing, NotFound)
    // 2 → file present but truncated (size mismatch) (missing)
    const TOTAL: usize = 100;
    let mut expected_missing: HashSet<String> = HashSet::new();
    let payload: &[u8] = b"concurrent-probe-payload"; // 24 bytes
    let truncated: &[u8] = b"short"; // 5 bytes ≠ stored size_bytes (24)

    for i in 0..TOTAL {
        let id = format!("ATT{i:03}");
        let fs_path = format!("attachments/att{i:03}.bin");
        let on_disk = att_dir.join(format!("att{i:03}.bin"));
        match i % 3 {
            0 => {
                std::fs::write(&on_disk, payload).unwrap();
            }
            1 => {
                // intentionally no file on disk
                expected_missing.insert(id.clone());
            }
            _ => {
                std::fs::write(&on_disk, truncated).unwrap();
                expected_missing.insert(id.clone());
            }
        }

        sqlx::query(
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES (?, 'BLK1', 'application/octet-stream', ?, 24, ?, 1736942400000)",
        )
        .bind(&id)
        .bind(format!("att{i:03}.bin"))
        .bind(&fs_path)
        .execute(&pool)
        .await
        .unwrap();
    }

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();

    let got: HashSet<String> = missing.into_iter().map(|m| m.id).collect();
    assert_eq!(
        got, expected_missing,
        "buffer_unordered(16) probe must return the same set as the serial loop \
         regardless of completion order"
    );
}

// ── read_attachment_file hash determinism ─────────────────────────────

#[test]
fn read_attachment_file_hash_determinism() {
    let dir = TempDir::new().unwrap();
    let content = b"deterministic hash content";

    // Write the same content to two different paths
    write_attachment_file(dir.path(), "attachments/file_a.bin", content).unwrap();
    write_attachment_file(dir.path(), "attachments/file_b.bin", content).unwrap();

    let (_, hash_a) = read_attachment_file(dir.path(), "attachments/file_a.bin").unwrap();
    let (_, hash_b) = read_attachment_file(dir.path(), "attachments/file_b.bin").unwrap();

    assert_eq!(
        hash_a, hash_b,
        "identical content must produce identical blake3 hashes regardless of path"
    );
}

// ── write_attachment_file creates deeply nested parent dirs ───────────

#[test]
fn write_attachment_file_creates_deeply_nested_parent_dirs() {
    let dir = TempDir::new().unwrap();
    let content = b"deeply nested file content";

    write_attachment_file(dir.path(), "attachments/subdir/subdir2/file.bin", content).unwrap();

    let full_path = dir.path().join("attachments/subdir/subdir2/file.bin");
    assert!(
        full_path.exists(),
        "deeply nested file should exist after write"
    );
    assert_eq!(std::fs::read(&full_path).unwrap(), content);
}

// ── File transfer integration tests against a hand-driven peer ───────
//
// One side runs the production helper; the other is driven message by
// message so the test can put shapes on the wire the production sender
// would never emit. Both sides are real QUIC halves of one bi-stream.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn receive_request_empty_request() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();
    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);

    let client_side = async move {
        send_sync_message(
            &mut client.send,
            &SyncMessage::FileRequest {
                attachment_ids: vec![],
            },
        )
        .await
        .unwrap();
        let msg = recv_sync_message(&mut client.recv).await.unwrap();
        assert!(matches!(msg, SyncMessage::FileTransferComplete));
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        client_side,
        receive_request_and_send_files(
            &mut server.send,
            &mut server.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_sent, 0);
    assert_eq!(stats.bytes_sent, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn receive_request_transfer_complete_instead() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();
    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);

    let client_side = async move {
        // Send FileTransferComplete instead of FileRequest
        send_sync_message(&mut client.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
        // Expect FileTransferComplete back from the responder
        let msg = recv_sync_message(&mut client.recv).await.unwrap();
        assert!(matches!(msg, SyncMessage::FileTransferComplete));
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        client_side,
        receive_request_and_send_files(
            &mut server.send,
            &mut server.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_sent, 0);
    assert_eq!(stats.bytes_sent, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn receive_request_sends_one_file() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    let file_data = b"attachment content for transfer test";
    let expected_hash = blake3::hash(file_data).to_hex().to_string();
    let expected_size =
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64");

    // Insert block + attachment and create the file on disk
    insert_test_attachment(
        &pool,
        "ATT_S1",
        "attachments/send1.bin",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    write_attachment_file(dir.path(), "attachments/send1.bin", file_data).unwrap();

    let mut pair = quic_pair().await;

    let (client, server) = (&mut pair.client, &mut pair.server);

    let client_side = async move {
        // Send FileRequest requesting one attachment
        send_sync_message(
            &mut client.send,
            &SyncMessage::FileRequest {
                attachment_ids: vec!["ATT_S1".into()],
            },
        )
        .await
        .unwrap();

        // Receive FileOffer
        let offer = recv_sync_message(&mut client.recv).await.unwrap();
        match offer {
            SyncMessage::FileOffer {
                attachment_id,
                size_bytes,
                blake3_hash,
                ..
            } => {
                assert_eq!(attachment_id, "ATT_S1");
                assert_eq!(size_bytes, expected_size);
                assert_eq!(blake3_hash, expected_hash);
            }
            other => panic!("expected FileOffer, got {other:?}"),
        }

        // Receive the payload. The offer's `size_bytes` is both the length
        // to read and — being the only figure we have — our own cap.
        let mut data: Vec<u8> = Vec::new();
        recv_bulk(
            &mut client.recv,
            &mut data,
            expected_size,
            expected_size,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(data, file_data);

        // Send FileReceived
        send_sync_message(
            &mut client.send,
            &SyncMessage::FileReceived {
                attachment_id: "ATT_S1".into(),
            },
        )
        .await
        .unwrap();

        // Receive FileTransferComplete
        let msg = recv_sync_message(&mut client.recv).await.unwrap();
        assert!(matches!(msg, SyncMessage::FileTransferComplete));
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        client_side,
        receive_request_and_send_files(
            &mut server.send,
            &mut server.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_sent, 1);
    assert_eq!(stats.bytes_sent, expected_size);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn request_receive_no_missing() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    // Insert attachment and create file on disk so nothing is missing
    let file_data = b"already present";
    insert_test_attachment(
        &pool,
        "ATT_P1",
        "attachments/present.bin",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    write_attachment_file(dir.path(), "attachments/present.bin", file_data).unwrap();

    let mut pair = quic_pair().await;

    let (client, server) = (&mut pair.client, &mut pair.server);

    let server_side = async move {
        // Receive empty FileRequest
        let msg = recv_sync_message(&mut server.recv).await.unwrap();
        match msg {
            SyncMessage::FileRequest { attachment_ids } => {
                assert!(attachment_ids.is_empty());
            }
            other => panic!("expected FileRequest, got {other:?}"),
        }
        // Send FileTransferComplete
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        server_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_received, 0);
    assert_eq!(stats.bytes_received, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn request_receive_one_file() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    let file_data = b"file content to receive over inmem connection";
    let expected_hash = blake3::hash(file_data).to_hex().to_string();
    let expected_size =
        u64::try_from(file_data.len()).expect("invariant: test fixture file size fits in u64");

    // Insert attachment record but do NOT create the file on disk (so it's missing)
    insert_test_attachment(
        &pool,
        "ATT_R1",
        "attachments/recv1.bin",
        i64::try_from(file_data.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    assert!(!dir.path().join("attachments/recv1.bin").exists());

    let mut pair = quic_pair().await;

    let hash_for_offer = expected_hash.clone();
    let (client, server) = (&mut pair.client, &mut pair.server);

    let server_side = async move {
        // Receive FileRequest
        let msg = recv_sync_message(&mut server.recv).await.unwrap();
        match msg {
            SyncMessage::FileRequest { attachment_ids } => {
                assert_eq!(attachment_ids, vec!["ATT_R1".to_string()]);
            }
            other => panic!("expected FileRequest, got {other:?}"),
        }

        // Send FileOffer
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_R1".into(),
                size_bytes: expected_size,
                blake3_hash: hash_for_offer,
                content_hash: None,
            },
        )
        .await
        .unwrap();

        // Send the payload
        send_bulk(&mut server.send, &file_data[..], expected_size, |_| {})
            .await
            .unwrap();

        // Receive FileReceived
        let ack = recv_sync_message(&mut server.recv).await.unwrap();
        assert!(matches!(
            ack,
            SyncMessage::FileReceived { attachment_id } if attachment_id == "ATT_R1"
        ));

        // Send FileTransferComplete
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        server_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_received, 1);
    assert_eq!(stats.bytes_received, expected_size);

    // Verify file was written to disk with correct content and hash
    let (data, hash) = read_attachment_file(dir.path(), "attachments/recv1.bin").unwrap();
    assert_eq!(data, file_data);
    assert_eq!(hash, expected_hash);
}

/// Chaos / partial-transfer recovery. The sender announces a payload,
/// delivers only a fraction of it, then finishes its half of the stream;
/// the receiver must:
///
/// (a) return `Err` from `request_and_receive_files`,
/// (b) leave NO file on disk at the offered `fs_path`
///     (the temp writer is unlinked on drop, and the rename only ever
///     happens after the full payload has hashed clean),
/// (c) keep the attachment row visible to `find_missing_attachments`
///     so the next sync cycle re-tries.
///
/// This pins the contract that ACK-after-write means a partial
/// transfer is fully recoverable on the next cycle, not silently
/// committed as a half-baked file.
///
/// The shortfall is expressed differently than it was under WebSocket:
/// there is no "frame" to be cut in half. The mock writes raw bytes
/// straight onto the stream and then calls `finish()`, so the receiver's
/// `recv_bulk` sees a clean end-of-stream while it is still owed bytes —
/// which `copy_exact` reports as `peer stopped sending at N bytes`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn request_receive_partial_transfer_sender_stops_short() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    // Offer an attachment whose declared size is much larger than what
    // we'll actually put on the wire. The receiver is owed more bytes
    // than the sender will deliver before finishing its stream, so
    // `recv_bulk` surfaces the end-of-stream as Err.
    let declared_size: u64 = 64 * 1024; // 64 KiB
    let partial_chunk: Vec<u8> = vec![0u8; 4 * 1024]; // only 4 KiB delivered

    // Hash is computed from a *plausible* full payload — never
    // verified in this test because the receiver returns Err before
    // hashing. We compute the hash of zero bytes as a placeholder.
    let placeholder_hash = blake3::hash(b"").to_hex().to_string();

    insert_test_attachment(
        &pool,
        "ATT_L72",
        "attachments/partial.bin",
        i64::try_from(declared_size).expect("invariant: 64 KiB fits in i64"),
    )
    .await;
    let final_path = dir.path().join("attachments/partial.bin");
    assert!(
        !final_path.exists(),
        "pre-condition: file must be missing on disk"
    );

    let mut pair = quic_pair().await;

    let (client, server) = (&mut pair.client, &mut pair.server);

    let server_side = async move {
        // Receive FileRequest from the receiver.
        let msg = recv_sync_message(&mut server.recv).await.unwrap();
        match msg {
            SyncMessage::FileRequest { attachment_ids } => {
                assert_eq!(attachment_ids, vec!["ATT_L72".to_string()]);
            }
            other => panic!("expected FileRequest, got {other:?}"),
        }

        // Send a FileOffer that promises more bytes than we'll ever
        // deliver — the receiver will sit in `recv_bulk` still owed the
        // rest, and see the stream end instead.
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_L72".into(),
                size_bytes: declared_size,
                blake3_hash: placeholder_hash,
                content_hash: None,
            },
        )
        .await
        .unwrap();

        // Write only the partial payload — deliberately NOT via
        // `send_bulk`, which would refuse to under-deliver — then finish
        // the stream so the receiver observes a clean end rather than
        // waiting out `BULK_IDLE_TIMEOUT`.
        server.send.write_all(&partial_chunk).await.unwrap();
        server.send.finish().expect("the sender's stream finishes");
    };

    let cancel = AtomicBool::new(false);
    let ((), result) = tokio::join!(
        server_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );

    // (a) Receive surfaces the truncated transfer as Err.
    assert!(
        result.is_err(),
        "a sender that stops short of the declared size must surface as Err; got {result:?}"
    );

    // (b) No half-written file on disk. guarantees the write
    // happens only after the full hash-verified payload is in
    // memory; an interrupted transfer must leave the path empty.
    assert!(
        !final_path.exists(),
        "no half-written file may appear on disk after a truncated \
         transfer; found unexpected file at {final_path:?}"
    );

    // (c) The attachment is still classified as missing so the next
    // Sync retries it. (`find_missing_attachments` re-detects
    // truncated files) makes the result deterministic regardless of
    // whether the OS allocated a 0-byte stub on the way.
    let still_missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    let still_missing_ids: Vec<&str> = still_missing.iter().map(|m| m.id.as_str()).collect();
    assert!(
        still_missing_ids.contains(&"ATT_L72"),
        "attachment must remain in find_missing_attachments after partial \
         transfer; got {still_missing_ids:?}"
    );
}

/// A transfer that fails part-way ends its progress with a `failed`
/// tick; no `complete` follows a failure, so without it the peer's device row
/// keeps the last frame.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initiator_transfer_failing_part_way_ends_progress_with_failed_5842() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    insert_test_attachment(&pool, "ATT_5842", "attachments/partial.bin", 64 * 1024).await;

    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);
    let server_side = async move {
        let _request = recv_sync_message(&mut server.recv).await.unwrap();
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_5842".into(),
                size_bytes: 64 * 1024,
                blake3_hash: blake3::hash(b"").to_hex().to_string(),
                content_hash: None,
            },
        )
        .await
        .unwrap();
        server.send.write_all(&[0u8; 4 * 1024]).await.unwrap();
        server.send.finish().expect("the sender's stream finishes");
    };

    let recorder = Arc::new(RecordingEventSink::new());
    let sink: Arc<dyn SyncEventSink> = recorder.clone();
    let progress = FileTransferProgress {
        event_sink: &sink,
        remote_device_id: "DEV_RESPONDER",
    };
    let cancel = AtomicBool::new(false);
    let ((), result) = tokio::join!(
        server_side,
        run_file_transfer_initiator(
            &mut client.send,
            &mut client.recv,
            &pool,
            dir.path(),
            &cancel,
            Some(&progress),
        ),
    );
    assert!(result.is_err(), "setup: the truncated transfer must fail");

    let phases: Vec<String> = recorder
        .events()
        .into_iter()
        .filter_map(|event| match event {
            SyncEvent::FileProgress { phase, .. } => Some(phase),
            _ => None,
        })
        .collect();
    assert_eq!(
        phases.last().map(String::as_str),
        Some("failed"),
        "{phases:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn responder_bidirectional_no_files() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    let mut pair = quic_pair().await;

    // Mock the initiator side.
    // Responder does: receive_request_and_send_files then request_and_receive_files
    // So initiator must:
    //   send FileRequest [] -> receive FileTransferComplete
    //   receive FileRequest [] -> send FileTransferComplete
    let (client, server) = (&mut pair.client, &mut pair.server);

    let initiator_side = async move {
        // Initiator sends FileRequest (no missing files)
        send_sync_message(
            &mut client.send,
            &SyncMessage::FileRequest {
                attachment_ids: vec![],
            },
        )
        .await
        .unwrap();
        // Responder receives it, has nothing to send, sends FileTransferComplete
        let msg = recv_sync_message(&mut client.recv).await.unwrap();
        assert!(matches!(msg, SyncMessage::FileTransferComplete));

        // Responder sends its own FileRequest (no missing files)
        let msg2 = recv_sync_message(&mut client.recv).await.unwrap();
        assert!(matches!(
            msg2,
            SyncMessage::FileRequest { attachment_ids } if attachment_ids.is_empty()
        ));
        // Initiator sends FileTransferComplete
        send_sync_message(&mut client.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        initiator_side,
        run_file_transfer_responder(
            &mut server.send,
            &mut server.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.unwrap();

    assert_eq!(stats.files_sent, 0);
    assert_eq!(stats.files_received, 0);
    assert_eq!(stats.bytes_sent, 0);
    assert_eq!(stats.bytes_received, 0);
}

// ── cancel signal breaks file transfer between files ────────────

///: when `cancel` is set after file 1's transfer, the
/// receiver must keep file 1 (already received + ACKed) but break out
/// before processing file 2.
///
/// Ordering is made deterministic to kill the prior flake: the mock
/// responder sends `FileOffer1` + file1 binary, then **receives ACK1**,
/// and only THEN stores `cancel = true`. Because the store is causally
/// after ACK1 (which the receiver sends at the *end* of iteration 1),
/// the receiver provably enters iteration 1 with `cancel == false`,
/// fully processes file 1, and observes the cancel no earlier than
/// iteration 2. The responder then sends NOTHING further, so the
/// receiver breaks via either the top-of-loop check (if the store is
/// already visible) or the cancel-aware wait in `request_and_receive_files`:
/// a bare `recv_sync_message` would otherwise block forever
/// here because the peer never sends another message. Under QUIC that
/// "forever" is literal — there is no per-receive `RECV_TIMEOUT`, and the
/// cancel-poll loop carries the only clock.
///
/// (Storing cancel *between* `FileOffer1` and the file1 binary would claim a
/// happens-before against iteration 1's top check that does not hold — both
/// merely happen after `FileRequest` — so under scheduling pressure the
/// receiver could break at iteration 1's top before consuming file1, leaving
/// the responder blocked on ACK1 until the nextest timeout.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn run_file_transfer_initiator_breaks_on_cancel() {
    use std::sync::Arc;

    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    let file1: &[u8] = b"first file body content for  test";
    let file2: &[u8] = b"second file body - should NOT be received after cancel";
    let hash1 = blake3::hash(file1).to_hex().to_string();
    // file2's hash is intentionally unused: file2 is never offered to the
    // receiver (the responder stops after ACK1), so there is no FileOffer2
    // to carry a blake3_hash. file2's *bytes* are still used to size its
    // attachment row so the receiver requests it (and we assert it never
    // lands on disk).

    // Two attachment rows: both missing on disk so the receiver
    // requests both. Names chosen to be obviously distinguishable.
    insert_test_attachment(
        &pool,
        "ATT_M47_1",
        "attachments/m47_1.bin",
        i64::try_from(file1.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;
    insert_test_attachment(
        &pool,
        "ATT_M47_2",
        "attachments/m47_2.bin",
        i64::try_from(file2.len()).expect("invariant: test fixture file size fits in i64"),
    )
    .await;

    let mut pair = quic_pair().await;

    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_responder = cancel.clone();

    let (client, server) = (&mut pair.client, &mut pair.server);

    // Mock responder: drives the protocol manually. It sets `cancel`
    // only AFTER receiving ACK1, so the cancel store is causally after
    // the receiver has finished iteration 1 (payload read, write, ACK).
    // The receiver therefore cannot observe cancel before iteration 2,
    // and `files_received` is deterministically 1.
    let responder_side = async move {
        // 1. Receive FileRequest for both files. `find_missing_attachments`
        //    fans the per-row metadata probe through `buffer_unordered(16)`
        //    (sync_files.rs:237) so the request order is non-deterministic
        //    in concurrent runs — assert set membership, not order.
        let req = recv_sync_message(&mut server.recv).await.unwrap();
        match req {
            SyncMessage::FileRequest { mut attachment_ids } => {
                attachment_ids.sort();
                assert_eq!(
                    attachment_ids,
                    vec!["ATT_M47_1".to_string(), "ATT_M47_2".to_string()],
                    " setup: both attachments must be requested"
                );
            }
            other => panic!(" setup: expected FileRequest, got {other:?}"),
        }

        // 2. Send FileOffer for file 1.
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_M47_1".into(),
                size_bytes: u64::try_from(file1.len())
                    .expect("invariant: test fixture file size fits in u64"),
                blake3_hash: hash1.clone(),
                content_hash: None,
            },
        )
        .await
        .unwrap();

        // 3. Send file 1's payload — receiver processes iteration 1.
        send_bulk(
            &mut server.send,
            file1,
            u64::try_from(file1.len()).expect("test fixture size fits in u64"),
            |_| {},
        )
        .await
        .unwrap();

        // 4. Receive ACK for file 1. The receiver sends this at the END
        //    of iteration 1, so everything below is causally after the
        //    receiver fully processed file 1.
        let ack = recv_sync_message(&mut server.recv).await.unwrap();
        assert!(
            matches!(
                ack,
                SyncMessage::FileReceived { ref attachment_id } if attachment_id == "ATT_M47_1"
            ),
            "receiver must ACK file 1 before observing cancel; got {ack:?}"
        );

        // 5.: store cancel ONLY after ACK1. This makes the
        //    cancel observation deterministic — the receiver has provably
        //    completed iteration 1, so it can only see cancel at/after
        //    iteration 2's start.
        cancel_responder.store(true, Ordering::Release);

        // 6. Send NOTHING further. file2 (`hash2`) must never be offered:
        //    the receiver breaks at iteration 2 — either at the top-of-loop
        //    cancel check (store already visible) or via the cancel-aware
        //    wait in `request_and_receive_files`. Sending a second
        //    FileOffer here would reintroduce a race, so we deliberately
        //    leave the connection idle until the receiver returns and the
        //    test drops it. Because this side is a plain future joined with
        //    the receiver (rather than a spawned task holding an owned
        //    connection), going idle here really does mean silence: the
        //    stream halves stay open and un-finished, so the receiver's only
        //    way out is the cancel poll.
    };

    // Initiator (receiver) side: run the production code path.
    let ((), stats) = tokio::join!(
        responder_side,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.expect("receive must return Ok with partial stats on cancel");

    // Contract:
    // (a) file 1 was successfully received,
    // (b) file 2 was NOT received,
    // (c) cancel flag is still set (cleared only by the daemon's
    //     CancelGuard, not by the file-transfer helper).
    assert_eq!(
        stats.files_received, 1,
        "exactly one file should be received before cancel takes effect"
    );
    assert!(
        dir.path().join("attachments/m47_1.bin").exists(),
        "file 1 must be on disk (it completed before cancel was observed)"
    );
    assert!(
        !dir.path().join("attachments/m47_2.bin").exists(),
        "file 2 must NOT be on disk — receiver must break before processing it"
    );
    assert!(
        cancel.load(Ordering::Acquire),
        "file-transfer helper does not clear cancel; that is the daemon's job"
    );
}

/// The sender's half: a cancel set while file 1 is in flight stops the round
/// before file 2 is offered, and the receiver still hears `FileTransferComplete`.
///
/// The requester sets `cancel` before it acknowledges file 1, and the sender reads
/// the flag for file 2 only after that acknowledgement has arrived.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn receive_request_stops_offering_files_on_cancel() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    let file1: &[u8] = b"the file in flight when the user cancels";
    let file2: &[u8] = b"the file the cancel must keep off the wire";
    for (att_id, fs_path, data) in [
        ("ATT_CANCEL_1", "attachments/cancel1.bin", file1),
        ("ATT_CANCEL_2", "attachments/cancel2.bin", file2),
    ] {
        insert_test_attachment(
            &pool,
            att_id,
            fs_path,
            i64::try_from(data.len()).expect("invariant: test fixture file size fits in i64"),
        )
        .await;
        write_attachment_file(dir.path(), fs_path, data).unwrap();
    }

    let mut pair = quic_pair().await;
    let (client, server) = (&mut pair.client, &mut pair.server);
    let cancel = AtomicBool::new(false);

    // A requester that takes whatever it is offered, so the count below is the
    // sender's own.
    let requester = async {
        send_sync_message(
            &mut client.send,
            &SyncMessage::FileRequest {
                attachment_ids: vec!["ATT_CANCEL_1".into(), "ATT_CANCEL_2".into()],
            },
        )
        .await
        .unwrap();

        let mut offered: Vec<String> = Vec::new();
        loop {
            match recv_sync_message(&mut client.recv).await.unwrap() {
                SyncMessage::FileOffer {
                    attachment_id,
                    size_bytes,
                    ..
                } => {
                    let mut data: Vec<u8> = Vec::new();
                    recv_bulk(&mut client.recv, &mut data, size_bytes, size_bytes, |_| {})
                        .await
                        .unwrap();
                    cancel.store(true, Ordering::Release);
                    send_sync_message(
                        &mut client.send,
                        &SyncMessage::FileReceived {
                            attachment_id: attachment_id.clone(),
                        },
                    )
                    .await
                    .unwrap();
                    offered.push(attachment_id);
                }
                SyncMessage::FileTransferComplete => break offered,
                other => panic!("expected FileOffer or FileTransferComplete, got {other:?}"),
            }
        }
    };

    let (offered, stats) = tokio::join!(
        requester,
        receive_request_and_send_files(
            &mut server.send,
            &mut server.recv,
            &pool,
            &app_data_dir,
            &cancel,
            None,
        ),
    );
    let stats = stats.expect("a cancelled send round ends cleanly");

    assert_eq!(
        stats.files_sent, 1,
        "the file in flight is finished and no other is sent"
    );
    assert_eq!(
        stats.bytes_sent,
        u64::try_from(file1.len()).expect("invariant: test fixture file size fits in u64")
    );
    assert_eq!(
        offered,
        ["ATT_CANCEL_1"],
        "file 2 must not be offered once the cancel is set"
    );
}

// ──: attachment path traversal validation ────────────
//
// These tests pin down `validate_attachment_fs_path` and the parse it
// delegates to against a malformed `fs_path` — regression coverage so the
// guard cannot silently regress if a future refactor of
// `read_attachment_file` / `write_attachment_file` / the attachment command
// layer removes the call.

#[test]
fn validate_rejects_parent_dir_traversal() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "../../etc/passwd");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "`../../etc/passwd` must be rejected, got {result:?}"
    );
}

#[test]
fn validate_rejects_single_parent_dir_traversal() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "../other_app/data");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "`../other_app/data` must be rejected, got {result:?}"
    );
}

#[test]
fn validate_rejects_parent_dir_in_middle() {
    let dir = TempDir::new().unwrap();
    // Even if the path starts with a normal component, a `..` anywhere
    // can still escape.
    let result = validate_attachment_fs_path(dir.path(), "attachments/../../escape");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "`..` in the middle must be rejected, got {result:?}"
    );
}

#[cfg(unix)]
#[test]
fn validate_rejects_absolute_path_unix() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "/etc/passwd");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "absolute path `/etc/passwd` must be rejected, got {result:?}"
    );
}

#[cfg(windows)]
#[test]
fn validate_rejects_absolute_path_windows() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "C:\\Windows\\System32");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "absolute Windows path must be rejected, got {result:?}"
    );
}

#[test]
fn validate_accepts_standard_attachments_path() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "attachments/ABC123");
    let resolved = result.expect("standard attachment path should validate");
    assert!(
        resolved.starts_with(dir.path()),
        "resolved path must start with app_data_dir"
    );
    assert!(resolved.ends_with("attachments/ABC123"));
}

#[test]
fn validate_accepts_single_file_in_attachments() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "attachments/photo.png");
    assert!(result.is_ok(), "nested attachment path should validate");
}

#[test]
fn validate_rejects_empty_fs_path() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty path must be rejected, got {result:?}"
    );
}

/// `PathBuf::components()` returns one opaque `Normal` segment for
/// `"..\\..\\secrets"` on Linux, so a component-based validator would accept it
/// there and reject it on Windows. `\` is a separator on every platform — one
/// replicated op must canonicalize identically on every device, or two peers
/// disagree about which file a row names — and the result is confined to
/// `attachments/`, so this is rejected everywhere, for both reasons.
#[test]
fn validate_windows_style_backslashes_on_current_platform() {
    let dir = TempDir::new().unwrap();
    let result = validate_attachment_fs_path(dir.path(), "..\\..\\secrets");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "backslashes are separators on every platform now, so `..\\\\..\\\\secrets` \
         must be rejected identically everywhere, got {result:?}"
    );
}

/// The consequence that makes this a security bug rather
/// than a tidiness one. `app_data_dir` is not a private attachment store: the
/// SQLite database and its WAL sit directly in it. The old shape check refused
/// `..` and absolute paths but accepted **any other relative path**, and the
/// file-receive path writes a peer's bytes at whatever the row's `fs_path`
/// says. `fs_path: "notes.db"` was therefore a write primitive over the
/// database file.
///
/// Confinement to `attachments/` removes it for every caller of the resolver at
/// once — including a row that predates the parse, or one written by some
/// future writer that skipped it.
#[test]
fn a_relative_path_outside_the_attachments_root_cannot_reach_the_database_file_3370() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("notes.db");
    std::fs::write(&db, b"the real database").unwrap();

    for hostile in ["notes.db", "notes.db-wal", "./notes.db", "sub/../notes.db"] {
        let result = write_attachment_file(dir.path(), hostile, b"peer-supplied bytes");
        assert!(
            result.is_err(),
            "{hostile:?} names a file outside the attachments root and must be refused, \
             got {result:?}"
        );
    }

    assert_eq!(
        std::fs::read(&db).unwrap(),
        b"the real database",
        "the database file must be untouched"
    );
}

/// The other half of the confinement: the read side must not resolve a
/// non-attachment file for a peer either.
#[test]
fn a_relative_path_outside_the_attachments_root_cannot_be_read_back_3370() {
    let dir = TempDir::new().unwrap();
    std::fs::write(dir.path().join("notes.db"), b"the real database").unwrap();

    let result = validate_attachment_fs_path(dir.path(), "notes.db");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "reads must be confined to the attachments root too, got {result:?}"
    );
}

/// The resolver joins the *canonical* spelling, so equivalent
/// spellings of one file resolve to one path rather than to N distinct ones.
#[test]
fn equivalent_spellings_resolve_to_one_canonical_path_3370() {
    let dir = TempDir::new().unwrap();
    let expected = dir.path().join("attachments").join("photo.png");
    for spelling in [
        "attachments/photo.png",
        "attachments/./photo.png",
        "attachments//photo.png",
        "./attachments/photo.png",
    ] {
        let resolved = validate_attachment_fs_path(dir.path(), spelling).expect(spelling);
        assert_eq!(resolved, expected, "{spelling:?} must resolve canonically");
    }
}

// ── the resolver and the parse agree, join or no join ──────────────────

#[test]
fn shape_check_matches_full_validator() {
    // Every case the resolving validator rejects must also be rejected by the
    // parse it delegates to, and vice versa: the trust boundaries that check a
    // path before its target file exists go straight to `AttachmentFsPath`, so
    // the two must not be able to disagree.
    let cases = [
        ("", true),
        ("../../etc/passwd", true),
        ("../other", true),
        ("attachments/../escape", true),
        // Rejected on every platform now, not just Windows — the rules
        // are one shared parse, so they cannot differ per target.
        ("/etc/passwd", true),
        ("C:\\Windows", true),
        // Relative but outside the attachments root.
        ("notes.db", true),
        ("attachments", true),
        ("attachments/ABC", false),
        ("attachments/photo.png", false),
    ];
    let all: Vec<(&str, bool)> = cases.to_vec();

    let dir = TempDir::new().unwrap();
    for (input, should_fail) in all {
        let shape = agaric_core::attachment_path::AttachmentFsPath::parse(input);
        let full = validate_attachment_fs_path(dir.path(), input);
        assert_eq!(
            shape.is_err(),
            should_fail,
            "the parse disagreed on {input:?}: {shape:?}"
        );
        assert_eq!(
            full.is_err(),
            should_fail,
            "full validator disagreed on {input:?}: {full:?}"
        );
    }
}

// ── Integration: read_attachment_file enforces the validator ───────────

#[test]
fn read_attachment_file_rejects_traversal_without_touching_disk() {
    let dir = TempDir::new().unwrap();
    // Pre-create a file OUTSIDE the app data dir — if the validator is
    // missing, `..` traversal would let us read it.
    let parent = dir.path().parent().unwrap();
    let decoy = parent.join("agaric-bug35-decoy.txt");
    std::fs::write(&decoy, b"secret data").unwrap();

    // Compute a path that, without validation, would resolve into `decoy`.
    let file_name = decoy.file_name().unwrap().to_string_lossy();
    let traversal = format!("../{file_name}");

    let result = read_attachment_file(dir.path(), &traversal);
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "read_attachment_file must reject traversal path `{traversal}`, got {result:?}"
    );

    // Clean up decoy
    let _ = std::fs::remove_file(&decoy);
}

#[test]
fn write_attachment_file_rejects_traversal() {
    let dir = TempDir::new().unwrap();
    let result = write_attachment_file(dir.path(), "../../evil.bin", b"payload");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "write_attachment_file must reject traversal path, got {result:?}"
    );
}

#[test]
fn write_attachment_file_rejects_empty_path() {
    let dir = TempDir::new().unwrap();
    let result = write_attachment_file(dir.path(), "", b"payload");
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "write_attachment_file must reject empty path, got {result:?}"
    );
}

// ===========================================================================
// Streaming attachment transfer regression suite
// ===========================================================================
//
// These tests pin the low-memory streaming path introduced in:
//
//   • Sender uses `read_attachment_file_metadata` +
//     `transport::bulk::send_bulk` (no `Vec<u8>` of the full file on
//     the heap; peak heap is one `BULK_COPY_BYTES` buffer).
//   • Receiver uses `TempAttachmentWriter` (writes to
//     `<final>.tmp-<rand>`, hashes mid-write, atomic rename on
//     `commit`, drop unlinks the temp).
//
// The buffered-shape helpers (`read_attachment_file`,
// `write_attachment_file`) are still around for utility callers; the
// existing tests above continue to exercise them.

/// Sender streams a 50 MB attachment buffer-by-buffer onto the
/// wire and the receiver lands the bytes via a temp-file writer.
/// Asserts streaming byte-equality (received bytes match sent bytes),
/// correct transfer stats (files/bytes counts), and that the
/// metadata helper computes the same blake3 the receiver's commit does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_send_streams_without_full_vec_materialization() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    // 50 MB attachment — large enough to span ~10 copy buffers at
    // BULK_COPY_BYTES = 5 MB. A repeated 0..=250: computing each byte takes
    // longer than sending it.
    let file_size: usize = 50 * 1024 * 1024;
    let mut file_data = (0..=250).collect::<Vec<u8>>().repeat(file_size / 251 + 1);
    file_data.truncate(file_size);
    let expected_hash = blake3::hash(&file_data).to_hex().to_string();
    let expected_size = u64::try_from(file_size).expect("test fixture size fits in u64");

    insert_test_attachment(
        &pool,
        "ATT_M51_BIG",
        "attachments/m51_big.bin",
        i64::try_from(file_size).expect("test fixture size fits in i64"),
    )
    .await;
    write_attachment_file(dir.path(), "attachments/m51_big.bin", &file_data).unwrap();

    // Cross-check: the streaming metadata helper computes the same
    // hash + size as the buffered shape — the exact equality is the
    // Contract that lets the sender keep the existing
    // `FileOffer` wire shape.
    let (meta_size, meta_hash) =
        read_attachment_file_metadata(dir.path(), "attachments/m51_big.bin")
            .await
            .unwrap();
    assert_eq!(meta_size, expected_size);
    assert_eq!(meta_hash, expected_hash);

    let mut pair = quic_pair().await;

    // Initiator: request the file, drive the receive side.
    let init_dir = TempDir::new().unwrap();
    let init_pool = init_pool(&init_dir.path().join("init.db")).await.unwrap();
    let init_app = init_dir.path().to_path_buf();
    insert_test_attachment(
        &init_pool,
        "ATT_M51_BIG",
        "attachments/m51_big.bin",
        i64::try_from(file_size).expect("test fixture size fits in i64"),
    )
    .await;

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (resp_result, init_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &pool,
            &app_data_dir,
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &init_pool,
            &init_app,
            &cancel_init,
            None,
        ),
    );
    let send_stats = resp_result.expect(" streaming send must succeed");
    let recv_stats = init_result.expect(" streaming receive must succeed");

    assert_eq!(send_stats.files_sent, 1);
    assert_eq!(send_stats.bytes_sent, expected_size);
    assert_eq!(recv_stats.files_received, 1);
    assert_eq!(recv_stats.bytes_received, expected_size);

    // The received file matches byte-for-byte and produces the same
    // blake3 hash on the receiver side.
    let received = std::fs::read(init_dir.path().join("attachments/m51_big.bin")).unwrap();
    assert_eq!(received.len(), file_size);
    assert_eq!(blake3::hash(&received).to_hex().to_string(), expected_hash);
    assert_eq!(received, file_data);
}

/// Confirm the receiver writes through a `<final>.tmp-<rand>`
/// path and the final filename only appears post-commit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_receive_writes_to_temp_then_renames() {
    let dir = TempDir::new().unwrap();
    let mut writer = write_attachment_streaming(dir.path(), "attachments/probe.bin")
        .await
        .expect("opening temp writer must succeed");

    // The temp path is a sibling of the final path with a
    // `.tmp-<32-hex>` suffix, and it exists on disk before any data
    // has been written through the writer.
    let final_path = dir.path().join("attachments/probe.bin");
    let temp_path = writer.temp_path().to_path_buf();
    assert!(
        temp_path.starts_with(dir.path().join("attachments")),
        "temp path must live in the same directory as the final path"
    );
    assert!(
        temp_path.exists(),
        "temp file must exist on disk before commit, got missing {temp_path:?}"
    );
    assert!(
        !final_path.exists(),
        "final file must NOT exist before commit"
    );

    // Drive bytes through the writer.
    let payload: &[u8] = b"some attachment bytes for the temp-file probe";
    writer.write_all(payload).await.unwrap();
    writer.flush().await.unwrap();

    // Mid-write: temp still present, final still absent.
    assert!(temp_path.exists());
    assert!(!final_path.exists());

    // Commit with the right hash → atomic rename, temp gone.
    let expected_hash = blake3::hash(payload).to_hex().to_string();
    writer.commit(&expected_hash).await.unwrap();

    assert!(
        !temp_path.exists(),
        "temp file must be gone after commit (rename consumed it)"
    );
    assert!(final_path.exists(), "final file must exist after commit");
    assert_eq!(std::fs::read(&final_path).unwrap(), payload);
}

/// The durable write→sync_all→rename→fsync(parent) path must
/// still commit successfully end-to-end and produce the exact bytes on
/// disk. This guards the fsync ordering added for power-loss durability:
/// a broken ordering (e.g. fsyncing a closed/renamed handle, or fsyncing
/// a directory that no longer exists) would surface here as a commit
/// error, and a corrupted write would surface as a byte mismatch. The
/// attachment is written into a nested subdirectory so the parent-dir
/// fsync in `commit` exercises the real (non-root) directory path.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_commit_durable_write_then_rename_2660() {
    let dir = TempDir::new().unwrap();
    let mut writer = write_attachment_streaming(dir.path(), "attachments/sub/durable.bin")
        .await
        .expect("opening temp writer must succeed");

    // A payload spanning multiple internal buffer flushes so the
    // sync_all() in commit has real data to persist.
    let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    writer.write_all(&payload).await.unwrap();
    writer.flush().await.unwrap();

    let expected_hash = blake3::hash(&payload).to_hex().to_string();
    // commit runs: flush → sync_all(temp) → rename → fsync(parent dir).
    // Any breakage in that ordering fails the commit here.
    writer
        .commit(&expected_hash)
        .await
        .expect("durable commit must succeed");

    let final_path = dir.path().join("attachments/sub/durable.bin");
    assert!(
        final_path.exists(),
        "renamed file must exist after a durable commit"
    );
    assert_eq!(
        std::fs::read(&final_path).unwrap(),
        payload,
        "committed file bytes must match the written payload exactly"
    );
    // The temp sibling must be consumed by the rename.
    let leftover_temps: Vec<_> = std::fs::read_dir(dir.path().join("attachments/sub"))
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
        .collect();
    assert!(
        leftover_temps.is_empty(),
        "no `.tmp-*` orphan may remain after a durable commit, found {leftover_temps:?}"
    );
}

/// Hash mismatch on commit must unlink the temp and surface
/// an `AppError::InvalidOperation("hash_mismatch: …")`. The final
/// file must NOT exist.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_receive_hash_mismatch_unlinks_temp() {
    let dir = TempDir::new().unwrap();
    let mut writer = write_attachment_streaming(dir.path(), "attachments/bad.bin")
        .await
        .unwrap();
    let temp_path = writer.temp_path().to_path_buf();

    writer.write_all(b"actual bytes").await.unwrap();
    writer.flush().await.unwrap();

    let wrong_hash = blake3::hash(b"different bytes").to_hex().to_string();
    let err = writer.commit(&wrong_hash).await.unwrap_err();
    match err {
        AppError::InvalidOperation(msg) => {
            assert!(
                msg.contains("hash_mismatch"),
                "hash mismatch error must mention `hash_mismatch`, got {msg:?}"
            );
        }
        other => panic!("expected InvalidOperation(hash_mismatch), got {other:?}"),
    }

    assert!(
        !temp_path.exists(),
        "temp file must be unlinked after a hash-mismatch commit failure"
    );
    let final_path = dir.path().join("attachments/bad.bin");
    assert!(
        !final_path.exists(),
        "final file must not exist after a failed commit"
    );
}

/// Dropping a `TempAttachmentWriter` mid-stream (no commit
/// reached, e.g. peer disconnect / cancel) must unlink the temp so
/// abandoned transfers do not leak `*.tmp-*` orphans.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_receive_drop_unlinks_temp() {
    let dir = TempDir::new().unwrap();
    let temp_path = {
        let mut writer = write_attachment_streaming(dir.path(), "attachments/abandoned.bin")
            .await
            .unwrap();
        let p = writer.temp_path().to_path_buf();
        writer.write_all(b"some partial bytes").await.unwrap();
        // Drop the writer without commit (mid-stream abandonment).
        drop(writer);
        p
    };

    assert!(
        !temp_path.exists(),
        "dropping a writer without commit must unlink the temp file"
    );
    let final_path = dir.path().join("attachments/abandoned.bin");
    assert!(
        !final_path.exists(),
        "final file must never have appeared on an abandoned transfer"
    );
}

/// Empty (zero-byte) attachments must still round-trip, and must do so
/// by putting **nothing at all** on the wire.
///
/// QUIC is a byte stream, and `send_bulk` with `total_size == 0` writes
/// zero bytes, so there is no empty sentinel frame. The property that
/// matters is:
/// *framing stays aligned across a zero-byte payload*. If the sender
/// wrote a stray byte, or the receiver's `recv_bulk` consumed one it was
/// not owed, the very next length prefix would be read at the wrong
/// offset.
///
/// Two things assert that here. The primary one is that the round
/// completes at all: the receiver reads the sender's
/// `FileTransferComplete` immediately after the empty payload, and the
/// sender reads the receiver's `FileReceived` ACK. Forced red by making
/// `send_bulk` emit one stray byte when `total_size == 0` — the receive
/// then fails with `peer announced a 1476395008-byte message`, i.e. a
/// length prefix read one byte off.
///
/// The trailing `SyncMessage` exchange covers the residue the round
/// itself cannot see: a stray byte emitted *after* the phase's last
/// message would leave both halves happy and the next phase on the same
/// stream misaligned.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_send_empty_file_moves_no_bytes_and_keeps_framing() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    let app_data_dir = dir.path().to_path_buf();

    // Empty attachment.
    insert_test_attachment(&pool, "ATT_M51_EMPTY", "attachments/empty.bin", 0).await;
    write_attachment_file(dir.path(), "attachments/empty.bin", b"").unwrap();

    let init_dir = TempDir::new().unwrap();
    let init_pool = init_pool(&init_dir.path().join("init.db")).await.unwrap();
    insert_test_attachment(&init_pool, "ATT_M51_EMPTY", "attachments/empty.bin", 0).await;

    let mut pair = quic_pair().await;

    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (resp_result, init_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &pool,
            &app_data_dir,
            &cancel_resp,
            None,
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &init_pool,
            init_dir.path(),
            &cancel_init,
            None
        ),
    );
    let send_stats = resp_result.unwrap();
    let recv_stats = init_result.unwrap();

    assert_eq!(send_stats.files_sent, 1);
    assert_eq!(send_stats.bytes_sent, 0);
    assert_eq!(recv_stats.files_received, 1);
    assert_eq!(recv_stats.bytes_received, 0);

    // Final file exists and is empty.
    let path = init_dir.path().join("attachments/empty.bin");
    assert!(path.exists());
    let received = std::fs::read(&path).unwrap();
    assert_eq!(received.len(), 0);

    // The alignment probe. A stray byte written or consumed anywhere in
    // the zero-byte path shifts this frame's length prefix and the
    // receive fails to deserialise.
    let probe = SyncMessage::ResetRequired {
        reason: "alignment probe".to_owned(),
    };
    send_sync_message(&mut pair.server.send, &probe)
        .await
        .expect("the responder can still frame a message after a zero-byte payload");
    let after = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        recv_sync_message(&mut pair.client.recv),
    )
    .await
    .expect("the follow-on message arrives promptly")
    .expect("the stream is still aligned on a message boundary");
    assert_eq!(
        after, probe,
        "a zero-byte attachment must leave the stream exactly where it found it"
    );
}

/// Verifies `TempAttachmentWriter`'s running hasher matches
/// `read_attachment_file_metadata` parity — no wire transfer.
/// Feeds bytes directly into the writer and asserts that the hash
/// recorded by the writer on `commit` equals the hash computed by
/// `read_attachment_file_metadata` for the same payload.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_streaming_writer_hasher_matches_file_metadata() {
    let dir = TempDir::new().unwrap();
    // Mid-sized payload (a few chunks worth) with a non-trivial byte
    // distribution.
    let payload_len = 12 * 1024 * 1024 + 17; // 12 MB + change
    #[allow(clippy::cast_possible_truncation)]
    let payload: Vec<u8> = (0..payload_len)
        .map(|i: usize| (i.wrapping_mul(31) % 256) as u8)
        .collect();
    let expected_hash = blake3::hash(&payload).to_hex().to_string();

    // Write the file via the buffered helper, then read its metadata
    // via the streaming helper.
    write_attachment_file(dir.path(), "attachments/round_trip.bin", &payload).unwrap();
    let (meta_size, meta_hash) =
        read_attachment_file_metadata(dir.path(), "attachments/round_trip.bin")
            .await
            .unwrap();
    assert_eq!(meta_size, payload_len as u64);
    assert_eq!(meta_hash, expected_hash);

    // Drive the bytes through TempAttachmentWriter (the receiver
    // shape) and confirm the running hasher matches.
    let dest_dir = TempDir::new().unwrap();
    let mut writer = write_attachment_streaming(dest_dir.path(), "attachments/round_trip.bin")
        .await
        .unwrap();
    writer.write_all(&payload).await.unwrap();
    writer.flush().await.unwrap();
    writer.commit(&expected_hash).await.unwrap();

    let dest = dest_dir.path().join("attachments/round_trip.bin");
    let dest_bytes = std::fs::read(&dest).unwrap();
    assert_eq!(dest_bytes, payload);
    assert_eq!(
        blake3::hash(&dest_bytes).to_hex().to_string(),
        expected_hash
    );
}

/// The wire-level bulk helpers this module's attachment path is built on
/// (`transport::bulk::send_bulk` / `recv_bulk`, replacing `SyncConnection`'s
/// `send_binary_streaming` / `receive_binary_streaming`) must round-trip an
/// `AsyncRead` source straight into an `AsyncWrite` sink. Probe with a
/// `std::io::Cursor` source + `Vec<u8>` sink at a size that is neither a
/// whole number of copy buffers nor smaller than one, so both the loop and
/// the short tail pass run, and confirm exact byte equality.
///
/// Note: this is now transport-layer coverage held at the caller's layer.
/// `transport::bulk`'s own tests cover the same shape over a real QUIC pair
/// (`a_multi_buffer_payload_survives_a_real_quic_round_trip`), including a
/// trailing marker that this test does not check.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bulk_helpers_streaming_round_trip() {
    let payload: Vec<u8> = (0..(BINARY_FRAME_CHUNK_SIZE * 2 + 7))
        // wrap-around byte pattern; clippy-narrowed truncation per the
        // existing protocol_large_file_chunking convention.
        .map(|i| {
            #[allow(clippy::cast_possible_truncation)]
            let b = (i % 256) as u8;
            b
        })
        .collect();
    let expected_size = u64::try_from(payload.len()).unwrap();

    let mut pair = quic_pair().await;

    let payload_clone = payload.clone();
    let mut sink: Vec<u8> = Vec::with_capacity(payload.len());
    let (send_result, recv_result) = tokio::join!(
        send_bulk(
            &mut pair.server.send,
            std::io::Cursor::new(payload_clone),
            expected_size,
            |_| {},
        ),
        recv_bulk(
            &mut pair.client.recv,
            &mut sink,
            expected_size,
            expected_size,
            |_| {},
        ),
    );
    send_result.unwrap();
    recv_result.unwrap();

    assert_eq!(sink.len(), payload.len());
    assert_eq!(sink, payload);
}

// ── Content-addressed skip-transfer ──────────────────────────────────

/// Insert an `attachment_blobs` row (the local content-addressed blob store).
async fn insert_blob_row(pool: &SqlitePool, content_hash: &str, on_disk_path: &str, size: i64) {
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
         VALUES (?, ?, ?, unixepoch('now') * 1000)",
    )
    .bind(content_hash)
    .bind(on_disk_path)
    .bind(size)
    .execute(pool)
    .await
    .unwrap();
}

/// When the RECEIVER already holds a local blob for the attachment's
/// content_hash (file present on disk + blob row), `find_missing_attachments`
/// classifies the row as NOT missing — so no FileRequest is issued for it and
/// no binary transfer occurs. The row is also repointed at the local blob.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn find_missing_skips_when_local_blob_present_1993() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let bytes = b"already-held bytes for skip transfer".to_vec();
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let size = i64::try_from(bytes.len()).unwrap();

    // The attachment row's OWN fs_path file is missing, but the bytes exist
    // under a DIFFERENT path that the blob owns.
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    let blob_path = "attachments/blob_canonical.bin";
    std::fs::write(dir.path().join(blob_path), &bytes).unwrap();
    insert_blob_row(&pool, &hash, blob_path, size).await;

    // Row points at a missing path but carries the matching content_hash.
    let blk = "BLK_SKIP";
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'x')")
        .bind(blk)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
         VALUES ('ATT_SKIP', ?, 'application/octet-stream', 'f.bin', ?, 'attachments/missing.bin', unixepoch('now')*1000, ?)",
    )
    .bind(blk)
    .bind(size)
    .bind(&hash)
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert!(
        missing.is_empty(),
        "row whose content_hash has a present local blob must NOT be missing: {missing:?}"
    );

    // The row was repointed at the canonical blob file.
    let fs_path: String =
        sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT_SKIP'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        fs_path, blob_path,
        "row must be repointed at the local blob"
    );
}

// ── local_blob_path_if_present size verification ─────────────────────
//
// A bare existence check masks a truncated/corrupt blob as "held locally"
// forever. `local_blob_path_if_present` stats the file and requires its
// on-disk length to equal the recorded `attachment_blobs.size_bytes`.

/// (a) Happy path: a blob file whose on-disk length MATCHES the recorded
/// `size_bytes` is returned as present (behaviour unchanged for healthy blobs).
#[tokio::test]
async fn local_blob_present_when_size_matches_2652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let bytes = b"complete blob contents".to_vec(); // 22 bytes
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let size = i64::try_from(bytes.len()).unwrap();

    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    let blob_path = "attachments/blob_ok.bin";
    std::fs::write(dir.path().join(blob_path), &bytes).unwrap();
    insert_blob_row(&pool, &hash, blob_path, size).await;

    let got = local_blob_path_if_present(&pool, dir.path(), &hash).await;
    assert_eq!(
        got.as_deref(),
        Some(blob_path),
        "a blob whose on-disk length matches size_bytes must be reported present"
    );
}

/// (b) Truncated blob: a blob file shorter than the recorded `size_bytes`
/// is treated as NOT present by `local_blob_path_if_present`, AND the attachment
/// whose only candidate is that truncated blob is classified as missing (so it
/// WILL be re-requested from a healthy peer). This is the core bug fix.
#[tokio::test]
async fn local_blob_absent_when_truncated_and_attachment_re_requested_2652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let full = b"the full and correct attachment payload".to_vec(); // 39 bytes
    let hash = blake3::hash(&full).to_hex().to_string();
    let size = i64::try_from(full.len()).unwrap();

    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    // Blob row registered with the CORRECT size, but its file on disk is a
    // truncated stub (interrupted download / partial write).
    let blob_path = "attachments/blob_trunc.bin";
    std::fs::write(dir.path().join(blob_path), b"short").unwrap(); // 5 bytes
    insert_blob_row(&pool, &hash, blob_path, size).await;

    // Direct: the truncated blob must not be reported present.
    assert!(
        local_blob_path_if_present(&pool, dir.path(), &hash)
            .await
            .is_none(),
        "a truncated blob (len < size_bytes) must be treated as NOT present"
    );

    // find_missing_attachments: a row whose own file is absent and whose only
    // blob candidate is the truncated stub must be classified as missing.
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'x')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
         VALUES ('ATT1', 'BLK1', 'application/octet-stream', 'f.bin', ?, 'attachments/att1.bin', 1736942400000, ?)",
    )
    .bind(size)
    .bind(&hash)
    .execute(&pool)
    .await
    .unwrap();

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert_eq!(
        missing.len(),
        1,
        "truncated blob must not mask the attachment"
    );
    assert_eq!(
        missing[0].id, "ATT1",
        "attachment backed only by a truncated blob must be re-requested"
    );

    // And the row must NOT have been repointed at the truncated blob.
    let fs_path: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fs_path, "attachments/att1.bin",
        "row must not be repointed at a truncated blob"
    );
}

/// (c) Zero-length stub: a 0-byte blob file (the classic antivirus /
/// interrupted-write artefact) is likewise treated as NOT present.
#[tokio::test]
async fn local_blob_absent_when_zero_length_stub_2652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let full = b"non-empty expected contents".to_vec(); // 27 bytes
    let hash = blake3::hash(&full).to_hex().to_string();
    let size = i64::try_from(full.len()).unwrap();

    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    let blob_path = "attachments/blob_zero.bin";
    std::fs::write(dir.path().join(blob_path), b"").unwrap(); // 0 bytes
    insert_blob_row(&pool, &hash, blob_path, size).await;

    assert!(
        local_blob_path_if_present(&pool, dir.path(), &hash)
            .await
            .is_none(),
        "a zero-length blob stub must be treated as NOT present"
    );
}

/// Self-path hardening: a row must never self-satisfy from the very file
/// that just failed its size check. Here the blob's recorded `size_bytes`
/// MATCHES the truncated on-disk length (so the size check in
/// `local_blob_path_if_present` would pass), but because the blob's
/// `on_disk_path` equals the attachment's own `fs_path`, `maybe_link_local_blob`
/// refuses to link and the attachment stays classified as missing.
#[tokio::test]
async fn find_missing_does_not_self_satisfy_from_own_failing_file_2652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let hash = "self0path0hash0deadbeefcafe";
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    // The attachment's OWN file exists but is truncated (5 bytes) vs the DB's
    // authoritative size_bytes (24) → triggers the size-mismatch branch.
    let fs_path = "attachments/self.bin";
    std::fs::write(dir.path().join(fs_path), b"short").unwrap(); // 5 bytes

    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK1', 'content', 'x')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
         VALUES ('ATT1', 'BLK1', 'application/octet-stream', 'f.bin', 24, ?, 1736942400000, ?)",
    )
    .bind(fs_path)
    .bind(hash)
    .execute(&pool)
    .await
    .unwrap();

    // Blob row points at the SAME file, and its recorded size_bytes (5) matches
    // the truncated on-disk length — so only the self-path guard can save us.
    insert_blob_row(&pool, hash, fs_path, 5).await;

    let missing = find_missing_attachments(&pool, dir.path()).await.unwrap();
    assert_eq!(
        missing.len(),
        1,
        "row must not self-satisfy from its own failing file"
    );
    assert_eq!(missing[0].id, "ATT1");

    // Row must NOT have been repointed (it already pointed there, but assert the
    // link path did not "succeed" and suppress the request).
    let after: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(after, fs_path);
}

/// End-to-end skip: the receiver already has the blob → it issues NO
/// FileRequest for that attachment, so the sender transfers ZERO files.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_skip_transfer_when_receiver_has_blob_1993() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();
    let responder_dir = TempDir::new().unwrap();
    let responder_pool = init_pool(&responder_dir.path().join("test.db"))
        .await
        .unwrap();

    let file_data = b"bytes the initiator already holds via a blob".to_vec();
    let hash = blake3::hash(&file_data).to_hex().to_string();
    let size = i64::try_from(file_data.len()).unwrap();

    // Both sides know the attachment row.
    insert_test_attachment(&initiator_pool, "ATT01", "attachments/photo.jpg", size).await;
    insert_test_attachment(&responder_pool, "ATT01", "attachments/photo.jpg", size).await;
    // Set the initiator row's content_hash so the skip path can match.
    sqlx::query("UPDATE attachments SET content_hash = ? WHERE id = 'ATT01'")
        .bind(&hash)
        .execute(&initiator_pool)
        .await
        .unwrap();

    // Responder has the file; initiator does NOT at the row's path but DOES
    // hold it under a local blob (different path).
    write_attachment_file(responder_dir.path(), "attachments/photo.jpg", &file_data).unwrap();
    std::fs::create_dir_all(initiator_dir.path().join("attachments")).unwrap();
    let blob_path = "attachments/held_blob.bin";
    std::fs::write(initiator_dir.path().join(blob_path), &file_data).unwrap();
    insert_blob_row(&initiator_pool, &hash, blob_path, size).await;

    let mut pair = quic_pair().await;
    let cancel_resp = AtomicBool::new(false);
    let cancel_init = AtomicBool::new(false);
    let (responder_result, initiator_result) = tokio::join!(
        receive_request_and_send_files(
            &mut pair.server.send,
            &mut pair.server.recv,
            &responder_pool,
            responder_dir.path(),
            &cancel_resp,
            None
        ),
        request_and_receive_files(
            &mut pair.client.send,
            &mut pair.client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel_init,
            None
        ),
    );
    let sender_stats = responder_result.unwrap();
    let receiver_stats = initiator_result.unwrap();

    assert_eq!(
        sender_stats.files_sent, 0,
        "sender must transfer NO files (receiver had the blob)"
    );
    assert_eq!(
        receiver_stats.files_received, 0,
        "receiver must receive NO files"
    );
    assert_eq!(receiver_stats.bytes_received, 0);
}

/// Back-compat: a `FileOffer` WITHOUT `content_hash` (old-peer
/// simulation) still transfers correctly — the receiver falls back to the
/// mandatory `blake3_hash` for verification and writes the file.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_offer_without_content_hash_still_transfers_1993() {
    let initiator_dir = TempDir::new().unwrap();
    let initiator_pool = init_pool(&initiator_dir.path().join("test.db"))
        .await
        .unwrap();

    let file_data = b"old-peer bytes without content_hash field".to_vec();
    let hash = blake3::hash(&file_data).to_hex().to_string();
    let size_u64 = u64::try_from(file_data.len()).unwrap();
    insert_test_attachment(
        &initiator_pool,
        "ATT_OLD",
        "attachments/old.bin",
        i64::try_from(file_data.len()).unwrap(),
    )
    .await;

    let mut pair = quic_pair().await;

    // Old-peer sender: send a FileOffer with content_hash explicitly None,
    // then stream the bytes, then await the ack. It never reads the
    // receiver's `FileRequest` — that is deliberate and harmless, the
    // message just sits unread in the stream.
    let data_clone = file_data.clone();
    let hash_clone = hash.clone();
    let (client, server) = (&mut pair.client, &mut pair.server);
    let sender = async move {
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: "ATT_OLD".into(),
                size_bytes: size_u64,
                blake3_hash: hash_clone,
                content_hash: None,
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            std::io::Cursor::new(data_clone),
            size_u64,
            |_| {},
        )
        .await
        .unwrap();
        let _ack = recv_sync_message(&mut server.recv).await.unwrap();
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel = AtomicBool::new(false);
    let ((), recv_stats) = tokio::join!(
        sender,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            &initiator_pool,
            initiator_dir.path(),
            &cancel,
            None,
        ),
    );
    let recv_stats = recv_stats.unwrap();

    assert_eq!(
        recv_stats.files_received, 1,
        "old-peer offer must transfer normally"
    );
    let (data, got_hash) =
        read_attachment_file(initiator_dir.path(), "attachments/old.bin").unwrap();
    assert_eq!(data, file_data);
    assert_eq!(got_hash, hash);
}

// ── A receive must never orphan a live row's content_hash ─────
//
// `attachment_blobs` is the dedup INDEX (content_hash → the one canonical file
// holding those bytes). Two rules keep it honest, and the receive path must
// uphold both when a mapping for the incoming hash already exists:
//
//   1. a mapping must name bytes that EXIST (a mapping to absent bytes is the
//      strictly worse failure — `add_attachment` dedups
//      onto `on_disk_path` without checking it, so a stale mapping hands a
//      fresh row a deleted file);
//   2. every live `attachments` row carrying a `content_hash` must have a
//      mapping at all, or the next ingest of those bytes re-copies them.
//
// `cleanup_orphaned_attachments` prunes blob rows by `on_disk_path` only, never
// by `content_hash`, so rule 2 can only be upheld where the bytes are verified:
// at the write side.

/// Assert rule 2 above over the whole DB: every LIVE `attachments` row that
/// carries a `content_hash` resolves to an `attachment_blobs` entry.
///
/// Deliberately standalone rather than layered on the reconciliation oracle
/// (`rebuild_attachment_blobs_from_base`, which reports the same shape): that
/// oracle lives in the app crate, out of this crate's reach. The predicate is the
/// oracle's "live hash with no blob row" case.
async fn assert_every_live_content_hash_has_a_blob_row(pool: &SqlitePool, when: &str) {
    let orphaned: Vec<(String, String)> = sqlx::query_as(
        "SELECT a.id, a.content_hash FROM attachments a \
         WHERE a.content_hash IS NOT NULL \
           AND NOT EXISTS ( \
                 SELECT 1 FROM attachment_blobs b WHERE b.content_hash = a.content_hash \
             )",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert!(
        orphaned.is_empty(),
        "{when}: live attachments rows whose content_hash has NO attachment_blobs \
         entry — the dedup target was lost, so the next ingest of those bytes \
         re-copies instead of deduplicating (#3652): {orphaned:?}"
    );
}

/// Drive ONE real offer → stream → hash-verified commit → blob-register cycle
/// through the production receive loop, with a scripted stand-in peer.
///
/// The peer deliberately never reads the receiver's `FileRequest` and offers
/// exactly one file: what is under test is the receiver's blob bookkeeping
/// after a verified commit, not request negotiation. (Same shape as the
/// old-peer test above.)
async fn receive_one_offered_file(
    pool: &SqlitePool,
    app_data_dir: &std::path::Path,
    attachment_id: &str,
    bytes: &[u8],
    hash: &str,
) -> FileTransferStats {
    let mut pair = quic_pair().await;
    let size_u64 = u64::try_from(bytes.len()).unwrap();
    let (client, server) = (&mut pair.client, &mut pair.server);
    let att = attachment_id.to_string();
    let payload = bytes.to_vec();
    let offered_hash = hash.to_string();
    let sender = async move {
        send_sync_message(
            &mut server.send,
            &SyncMessage::FileOffer {
                attachment_id: att,
                size_bytes: size_u64,
                blake3_hash: offered_hash.clone(),
                content_hash: Some(offered_hash),
            },
        )
        .await
        .unwrap();
        send_bulk(
            &mut server.send,
            std::io::Cursor::new(payload),
            size_u64,
            |_| {},
        )
        .await
        .unwrap();
        let _ack = recv_sync_message(&mut server.recv).await.unwrap();
        send_sync_message(&mut server.send, &SyncMessage::FileTransferComplete)
            .await
            .unwrap();
    };

    let cancel = AtomicBool::new(false);
    let ((), stats) = tokio::join!(
        sender,
        request_and_receive_files(
            &mut client.send,
            &mut client.recv,
            pool,
            app_data_dir,
            &cancel,
            None,
        ),
    );
    stats.unwrap()
}

/// Seed the stale-mapping pre-state: a blob row maps `hash` → `PATH_A` and a live row
/// references `PATH_A`, but `PATH_A`'s bytes are GONE (partial restore, an
/// external cleanup of the attachments folder, a half-copied vault). A second
/// live row awaits the same bytes at `PATH_B` with nothing on disk yet.
///
/// The vanished file is what makes the receive reachable at all: the size check requires
/// a blob whose file is missing to NOT suppress a transfer, so the
/// content-addressed skip declines and the bytes really are streamed to
/// `PATH_B`.
async fn seed_stale_blob_mapping_3652(
    pool: &SqlitePool,
    dir: &std::path::Path,
    hash: &str,
    size: i64,
    path_a: &str,
    path_b: &str,
) {
    std::fs::create_dir_all(dir.join("attachments")).unwrap();
    insert_test_attachment(pool, "ATT_A", path_a, size).await;
    sqlx::query("UPDATE attachments SET content_hash = ? WHERE id = 'ATT_A'")
        .bind(hash)
        .execute(pool)
        .await
        .unwrap();
    insert_blob_row(pool, hash, path_a, size).await;
    insert_test_attachment(pool, "ATT_B", path_b, size).await;
    // Precondition: the mapping does not resolve, so the receive cannot skip.
    assert!(
        local_blob_path_if_present(pool, dir, hash).await.is_none(),
        "precondition: a blob mapping whose file is gone must not resolve"
    );
}

/// A receive that hash-verifies bytes whose `content_hash`
/// is already mapped to a STALE path must repoint the mapping at the bytes it
/// just proved present, instead of silently declining (`INSERT OR IGNORE`) and
/// leaving the index naming a file that does not exist.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn receive_repoints_a_stale_blob_mapping_at_the_verified_bytes_3652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let bytes = b"the very same bytes, landing at a second path".to_vec();
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let size = i64::try_from(bytes.len()).unwrap();
    const PATH_A: &str = "attachments/first.bin";
    const PATH_B: &str = "attachments/second.bin";

    seed_stale_blob_mapping_3652(&pool, dir.path(), &hash, size, PATH_A, PATH_B).await;

    let stats = receive_one_offered_file(&pool, dir.path(), "ATT_B", &bytes, &hash).await;
    assert_eq!(stats.files_received, 1, "the bytes must actually transfer");
    let (landed, landed_hash) = read_attachment_file(dir.path(), PATH_B).unwrap();
    assert_eq!(landed, bytes);
    assert_eq!(landed_hash, hash);

    // The dedup target for these bytes must now resolve — to the copy we just
    // verified, not to the vanished one.
    assert_eq!(
        local_blob_path_if_present(&pool, dir.path(), &hash)
            .await
            .as_deref(),
        Some(PATH_B),
        "after a verified receive the blob mapping for these bytes must name the \
         file that holds them; leaving it on the vanished path loses the dedup \
         target (#3652)"
    );
}

/// The four steps from the issue:
///
///   1. a blob row maps `H` → `A`;
///   2. a receive lands the SAME bytes at `B` (the mapping is stale, so the
///      content-addressed skip declines);
///   3. `A` becomes unreferenced and the GC's bulk prune deletes the `H` → `A`
///      row (it keys on `on_disk_path`, never on `content_hash`);
///   4. a live `attachments` row carrying `H` is left with no blob entry at all.
///
/// Step 4 is the assertion. The row's `content_hash` is populated the way
/// production populates it — the boot hash backfill — because the receive path
/// itself writes only `attachment_blobs`, never `attachments.content_hash`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gc_cannot_orphan_a_live_rows_content_hash_after_a_second_path_receive_3652() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    let bytes = b"bytes that outlive the path they were first mapped to".to_vec();
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let size = i64::try_from(bytes.len()).unwrap();
    const PATH_A: &str = "attachments/first.bin";
    const PATH_B: &str = "attachments/second.bin";

    // Steps 1 + 2.
    seed_stale_blob_mapping_3652(&pool, dir.path(), &hash, size, PATH_A, PATH_B).await;
    let stats = receive_one_offered_file(&pool, dir.path(), "ATT_B", &bytes, &hash).await;
    assert_eq!(stats.files_received, 1, "the bytes must actually transfer");

    // The boot hash backfill is what gives the received row its content_hash.
    let report = crate::recovery::backfill_attachment_content_hashes(&pool, dir.path())
        .await
        .unwrap();
    assert_eq!(
        report.hashed, 1,
        "only the received row (ATT_B) lacked a content_hash, and its file is now on disk"
    );
    assert_every_live_content_hash_has_a_blob_row(&pool, "before the GC pass").await;

    // Step 3: A becomes unreferenced, and the GC settles.
    sqlx::query("DELETE FROM attachments WHERE id = 'ATT_A'")
        .execute(&pool)
        .await
        .unwrap();
    agaric_engine::materializer::age_past_reap_window(&dir.path().join("attachments"));
    agaric_engine::materializer::cleanup_orphaned_attachments(&pool, None, dir.path())
        .await
        .unwrap();

    // Step 4: the invariant that must NOT be false.
    assert_every_live_content_hash_has_a_blob_row(&pool, "after the GC pass").await;

    // …and the surviving mapping must name bytes that exist (rule 1), so the
    // next ingest of these bytes dedups onto a real file.
    assert_eq!(
        local_blob_path_if_present(&pool, dir.path(), &hash)
            .await
            .as_deref(),
        Some(PATH_B),
        "the surviving blob mapping must resolve to the file that still holds \
         these bytes"
    );
    assert!(
        dir.path().join(PATH_B).exists(),
        "the referenced file must survive the GC pass"
    );
}
