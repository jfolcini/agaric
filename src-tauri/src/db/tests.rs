use super::*;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, Sqlite, SqlitePool};
use std::path::Path;
use tempfile::TempDir;

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

async fn test_pools() -> (DbPools, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pools = init_pools(&db_path).await.unwrap();
    (pools, dir)
}

/// #534 / migration 0088: the reserved property keys
/// (`todo_state` / `priority` / `due_date` / `scheduled_date` / `space`)
/// are column-backed on `blocks` (the single source of truth). A direct
/// INSERT of such a key into `block_properties` must be rejected by the
/// migration-0088 `key_not_reserved` CHECK constraint, proving the guard
/// fires even when a caller bypasses the projection routing.
#[tokio::test]
async fn block_properties_rejects_reserved_key_534() {
    let (pool, _dir) = test_pool().await;

    // A normal block to own the (would-be) property row.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES ('GUARD1','content','guarded',NULL,1,'GUARD1')",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Each column-backed key must be rejected by the guard. #589:
    // iterate the single source of truth so a key added to the constant
    // without a matching CHECK migration fails this test.
    for key in agaric_store::op::COLUMN_BACKED_PROPERTY_KEYS {
        let res = sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)",
        )
        .bind("GUARD1")
        .bind(key)
        .bind("X")
        .execute(&pool)
        .await;
        assert!(
            res.is_err(),
            "INSERT of reserved key '{key}' into block_properties must be aborted by the \
                 migration-0088 guard (it is column-backed on blocks)"
        );
    }

    // Sanity: a non-reserved key still inserts fine, so the trigger is
    // narrowly scoped to the reserved set and not blocking everything.
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind("GUARD1")
        .bind("effort")
        .bind("high")
        .execute(&pool)
        .await
        .expect("a non-reserved key must still be allowed in block_properties");
}

/// #589 drift guard — the key list inside the migration-0088
/// `key_not_reserved` CHECK on `block_properties` must be EXACTLY
/// `op::COLUMN_BACKED_PROPERTY_KEYS` (both directions). Extracts the
/// `key NOT IN (...)` list from the live schema in `sqlite_master`
/// and compares it as a set against the single source of truth in
/// `op.rs`. Fails if a key is added to either side without the other.
#[tokio::test]
async fn reserved_key_set_matches_db_check_constraint_589() {
    use std::collections::BTreeSet;

    let (pool, _dir) = test_pool().await;

    let ddl: String =
        sqlx::query_scalar("SELECT sql FROM sqlite_master WHERE name = 'block_properties'")
            .fetch_one(&pool)
            .await
            .unwrap();

    // Locate the `key_not_reserved` CHECK, then its `key NOT IN (...)`
    // list. Parsing is anchored on the named constraint so an unrelated
    // NOT IN elsewhere in the DDL cannot be picked up by mistake.
    let (_, tail) = ddl
        .split_once("key_not_reserved")
        .expect("block_properties DDL must contain the key_not_reserved CHECK (migration 0088)");
    let (_, list_onward) = tail
        .split_once("NOT IN (")
        .expect("key_not_reserved CHECK must use `key NOT IN (...)`");
    let (list, _) = list_onward
        .split_once(')')
        .expect("key NOT IN list must be closed with ')'");

    let db_keys: BTreeSet<String> = list
        .split(',')
        .map(|s| s.trim().trim_matches('\'').to_owned())
        .collect();
    let const_keys: BTreeSet<String> = agaric_store::op::COLUMN_BACKED_PROPERTY_KEYS
        .iter()
        .map(|s| (*s).to_owned())
        .collect();

    assert_eq!(
        db_keys, const_keys,
        "the migration-0088 key_not_reserved CHECK and op::COLUMN_BACKED_PROPERTY_KEYS \
             must contain exactly the same keys — update them in lockstep (a new column-backed \
             key needs BOTH a new table-rebuild migration and a constant update)"
    );
}

/// #589 drift guard — `reserved_key_blocks_column` must map every key
/// in `op::COLUMN_BACKED_PROPERTY_KEYS` to a `blocks` column (the four
/// reserved keys to their same-named columns, `space` to `space_id`)
/// and reject everything else. Membership already delegates to
/// `is_column_backed_property_key`; this pins the per-key mapping arms
/// so a constant addition without a mapping arm fails here.
#[test]
fn reserved_key_blocks_column_covers_column_backed_set_589() {
    for key in agaric_store::op::COLUMN_BACKED_PROPERTY_KEYS {
        let col = reserved_key_blocks_column(key);
        assert!(
            col.is_some(),
            "column-backed key '{key}' must have a blocks-column mapping in \
                 reserved_key_blocks_column"
        );
        let expected = if key == agaric_store::op::SPACE_PROPERTY_KEY {
            "space_id"
        } else {
            key
        };
        assert_eq!(
            col,
            Some(expected),
            "'{key}' must map to blocks column '{expected}'"
        );
    }
    for key in ["effort", "assignee", "space_id", "created_at", ""] {
        assert!(
            reserved_key_blocks_column(key).is_none(),
            "non-column-backed key '{key}' must map to None (lives in block_properties)"
        );
    }
}

/// Issue #109 Phase 1 — `now_ms()` returns a plausible wall-clock
/// epoch-ms value. The test deliberately doesn't pin a value range
/// against `chrono::Utc::now()` to avoid a circular self-test; it
/// pins only the shape every downstream call site relies on (positive
/// value, well below i64::MAX). It does NOT assert monotonicity:
/// `now_ms()` is wall-clock, not OS-monotonic, and may step backward
/// (NTP) — ordering of writes is the `(created_at, seq)` query layer's
/// job, not this helper's.
#[test]
fn now_ms_returns_plausible_epoch_ms_109() {
    let a = now_ms();
    let b = now_ms();
    assert!(a > 0, "now_ms() must be positive (post-epoch)");
    assert!(b > 0, "now_ms() must be positive (post-epoch)");
    // Well below i64::MAX, where chrono panics. Year 2262-04-11
    // overflows i64 milliseconds; current date is in the 2020s, so
    // there's ~7 orders of magnitude of headroom.
    assert!(
        b < i64::MAX / 1000,
        "now_ms() must stay comfortably below i64::MAX for the foreseeable future"
    );
}

/// #1549 — `next_delete_ms()` is strictly increasing across rapid
/// successive calls, even when wall-clock `now_ms()` would repeat within
/// the same millisecond. This is the property that gives every distinct
/// delete a distinct `deleted_at` cohort key, so the restore-cohort
/// filter (`WHERE deleted_at = ?`) can't conflate two independent deletes.
#[test]
fn next_delete_ms_is_strictly_increasing_1549() {
    // A tight burst that — by construction — issues many calls within a
    // single wall-clock millisecond on any realistic machine. Each value
    // must be strictly greater than the previous one.
    let mut prev = next_delete_ms();
    assert!(prev > 0, "next_delete_ms() must be positive (post-epoch)");
    for _ in 0..10_000 {
        let cur = next_delete_ms();
        assert!(
            cur > prev,
            "next_delete_ms() must be strictly increasing: {cur} !> {prev}"
        );
        prev = cur;
    }
}

/// #1549 — concurrent callers never observe a torn read or a duplicate:
/// across N threads each pulling many values, every value handed out is
/// unique (the CAS loop is the single linearization point).
#[test]
fn next_delete_ms_unique_under_concurrency_1549() {
    use std::collections::HashSet;
    use std::sync::{Arc, Mutex};

    const THREADS: usize = 8;
    const PER_THREAD: usize = 5_000;

    let seen: Arc<Mutex<HashSet<i64>>> = Arc::new(Mutex::new(HashSet::new()));
    let handles: Vec<_> = (0..THREADS)
        .map(|_| {
            let seen = Arc::clone(&seen);
            std::thread::spawn(move || {
                let mut local = Vec::with_capacity(PER_THREAD);
                for _ in 0..PER_THREAD {
                    local.push(next_delete_ms());
                }
                let mut guard = seen.lock().unwrap();
                for v in local {
                    assert!(
                        guard.insert(v),
                        "duplicate delete timestamp handed out: {v}"
                    );
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(
        seen.lock().unwrap().len(),
        THREADS * PER_THREAD,
        "every concurrent call must yield a unique delete timestamp"
    );
}

#[tokio::test]
async fn init_pool_sets_wal_journal_mode() {
    let (pool, _dir) = test_pool().await;
    let row: (String,) = sqlx::query_as("PRAGMA journal_mode")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row.0.to_lowercase(), "wal", "journal_mode should be WAL");
}

#[tokio::test]
async fn init_pool_enables_foreign_keys() {
    let (pool, _dir) = test_pool().await;
    let row: (i64,) = sqlx::query_as("PRAGMA foreign_keys")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row.0, 1, "foreign_keys should be enabled (1)");
}

#[tokio::test]
async fn init_pool_enforces_foreign_key_constraint() {
    let (pool, _dir) = test_pool().await;
    // Attempt to insert a block with a non-existent parent_id should fail
    // because of the FK constraint on blocks.parent_id -> blocks.id.
    let result = sqlx::query!(
        "INSERT INTO blocks (id, block_type, content, parent_id) \
             VALUES (?, ?, ?, ?)",
        "CHILD",
        "content",
        "hi",
        "NONEXISTENT_PARENT",
    )
    .execute(&pool)
    .await;
    assert!(
        result.is_err(),
        "inserting a block with invalid parent_id should fail due to FK constraint"
    );
}

#[tokio::test]
async fn init_pool_runs_migrations_creating_blocks_table() {
    let (pool, _dir) = test_pool().await;
    let count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "blocks table should exist and be empty");
}

#[tokio::test]
async fn init_pool_with_invalid_path_returns_error() {
    let result = init_pool(Path::new("/nonexistent/path/to/db.sqlite")).await;
    assert!(
        result.is_err(),
        "init_pool with invalid path should return an error"
    );
}

/// Regression: migrations 0073 and 0080 rebuild `blocks` by
/// creating `_new_blocks`, copying data, then `DROP TABLE blocks`.
/// The original SQL declared `parent_id REFERENCES blocks(id)` and
/// `page_id REFERENCES blocks(id)` inside `_new_blocks`. After the
/// INSERT, `_new_blocks` itself became a child table with RESTRICT
/// and data, causing `DROP TABLE blocks` to fail with FK constraint.
/// The fix uses `REFERENCES _new_blocks(id)` (self-reference); after
/// `ALTER TABLE _new_blocks RENAME TO blocks`, SQLite rewrites the
/// reference to `blocks(id)`.
#[tokio::test]
async fn blocks_rebuild_self_fk_allows_drop() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true)
                .pragma("foreign_keys", "ON"),
        )
        .await
        .unwrap();

    sqlx::query(
        "CREATE TABLE blocks (
                id TEXT PRIMARY KEY NOT NULL,
                parent_id TEXT REFERENCES blocks(id),
                page_id TEXT REFERENCES blocks(id)
            )",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query("INSERT INTO blocks VALUES ('B1', NULL, 'B1')")
        .execute(&pool)
        .await
        .unwrap();

    // Reproduce the fixed migration pattern.
    sqlx::query(
        "CREATE TABLE _new_blocks (
                id TEXT PRIMARY KEY NOT NULL,
                parent_id TEXT REFERENCES _new_blocks(id),
                page_id TEXT REFERENCES _new_blocks(id),
                CONSTRAINT page_id_self_for_pages CHECK (
                    page_id = id
                )
            ) STRICT",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query("INSERT INTO _new_blocks SELECT * FROM blocks")
        .execute(&pool)
        .await
        .unwrap();

    // This DROP was the failure point before the fix.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query("ALTER TABLE _new_blocks RENAME TO blocks")
        .execute(&pool)
        .await
        .unwrap();

    let sql: (String,) =
        sqlx::query_as("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'blocks'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        sql.0.contains("REFERENCES \"blocks\"(id)"),
        "after rename the self-FK should point to blocks: {}",
        sql.0
    );
}

// ======================================================================
// DbPools tests
// ======================================================================

#[tokio::test]
async fn init_pools_write_pool_sets_wal() {
    let (pools, _dir) = test_pools().await;
    let row: (String,) = sqlx::query_as("PRAGMA journal_mode")
        .fetch_one(&pools.write)
        .await
        .unwrap();
    assert_eq!(
        row.0.to_lowercase(),
        "wal",
        "write pool journal_mode should be WAL"
    );
}

#[tokio::test]
async fn init_pools_read_pool_sets_wal() {
    let (pools, _dir) = test_pools().await;
    let row: (String,) = sqlx::query_as("PRAGMA journal_mode")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    // Read pool opens in WAL mode (shared journal with write pool)
    assert_eq!(
        row.0.to_lowercase(),
        "wal",
        "read pool journal_mode should be WAL"
    );
}

#[tokio::test]
async fn init_pools_write_pool_enables_foreign_keys() {
    let (pools, _dir) = test_pools().await;
    let row: (i64,) = sqlx::query_as("PRAGMA foreign_keys")
        .fetch_one(&pools.write)
        .await
        .unwrap();
    assert_eq!(row.0, 1, "write pool foreign_keys should be enabled");
}

#[tokio::test]
async fn init_pools_read_pool_enables_foreign_keys() {
    let (pools, _dir) = test_pools().await;
    let row: (i64,) = sqlx::query_as("PRAGMA foreign_keys")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(row.0, 1, "read pool foreign_keys should be enabled");
}

#[tokio::test]
async fn init_pools_write_pool_can_write() {
    let (pools, _dir) = test_pools().await;
    let result = sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "W1",
        "content",
        "hello",
    )
    .execute(&pools.write)
    .await;
    assert!(result.is_ok(), "write pool should accept writes");
}

#[tokio::test]
async fn init_pools_read_pool_rejects_writes() {
    let (pools, _dir) = test_pools().await;
    // The read pool has PRAGMA query_only = ON, so writes should fail
    let result = sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "R1",
        "content",
        "hello",
    )
    .execute(&pools.read)
    .await;
    assert!(
        result.is_err(),
        "read pool should reject INSERT due to query_only pragma"
    );
}

/// R2 (#347): `init_pools` asserts `PRAGMA query_only == 1` on the read
/// pool at boot. A correctly-wired pool passes the assertion (init
/// succeeds) AND every read connection reports `query_only = 1`, so the
/// structural guard against accidental writes through the read pool is
/// verified eagerly rather than on the first errant write.
#[tokio::test]
async fn init_pools_asserts_read_pool_query_only_at_boot() {
    let (pools, _dir) = test_pools().await;
    // init_pools returning Ok already means the boot assertion passed;
    // double-check the live pragma value on a fresh read connection.
    let query_only: i64 = sqlx::query_scalar("PRAGMA query_only")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(
        query_only, 1,
        "read pool must report PRAGMA query_only = 1 after init_pools boot assertion"
    );
}

#[tokio::test]
async fn init_pools_read_pool_rejects_update() {
    let (pools, _dir) = test_pools().await;
    // First insert via write pool
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "RU1",
        "content",
        "hello",
    )
    .execute(&pools.write)
    .await
    .unwrap();

    // Attempt UPDATE via read pool should fail
    let result = sqlx::query!(
        "UPDATE blocks SET content = ? WHERE id = ?",
        "modified",
        "RU1",
    )
    .execute(&pools.read)
    .await;
    assert!(
        result.is_err(),
        "read pool should reject UPDATE due to query_only pragma"
    );
}

#[tokio::test]
async fn init_pools_read_pool_rejects_delete() {
    let (pools, _dir) = test_pools().await;
    // First insert via write pool
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "RD1",
        "content",
        "hello",
    )
    .execute(&pools.write)
    .await
    .unwrap();

    // Attempt DELETE via read pool should fail
    let result = sqlx::query!("DELETE FROM blocks WHERE id = ?", "RD1")
        .execute(&pools.read)
        .await;
    assert!(
        result.is_err(),
        "read pool should reject DELETE due to query_only pragma"
    );
}

#[tokio::test]
async fn init_pools_read_pool_allows_select() {
    let (pools, _dir) = test_pools().await;
    // Insert via write pool
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "RS1",
        "content",
        "hello",
    )
    .execute(&pools.write)
    .await
    .unwrap();

    // SELECT via read pool should work
    let row = sqlx::query!("SELECT content FROM blocks WHERE id = ?", "RS1")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(
        row.content.as_deref(),
        Some("hello"),
        "read pool should allow SELECT queries"
    );
}

#[tokio::test]
async fn init_pools_read_sees_write_pool_data() {
    let (pools, _dir) = test_pools().await;
    // Write through write pool
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "VIS1",
        "content",
        "visible",
    )
    .execute(&pools.write)
    .await
    .unwrap();

    // Read pool should see the committed data (WAL mode)
    let count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "VIS1")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(
        count, 1,
        "read pool should see data committed by write pool"
    );
}

#[tokio::test]
async fn init_pools_migrations_ran_on_write_pool() {
    let (pools, _dir) = test_pools().await;
    // Verify migrations ran by checking blocks table exists (via read pool)
    let count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(
        count, 0,
        "blocks table should exist (migrations ran on write pool)"
    );
}

#[tokio::test]
async fn init_pools_read_pool_query_only_pragma_is_set() {
    let (pools, _dir) = test_pools().await;
    let row: (i64,) = sqlx::query_as("PRAGMA query_only")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(row.0, 1, "read pool should have query_only = ON (1)");
}

#[tokio::test]
async fn init_pools_write_pool_query_only_is_off() {
    let (pools, _dir) = test_pools().await;
    let row: (i64,) = sqlx::query_as("PRAGMA query_only")
        .fetch_one(&pools.write)
        .await
        .unwrap();
    assert_eq!(row.0, 0, "write pool should have query_only = OFF (0)");
}

#[tokio::test]
async fn init_pools_with_invalid_path_returns_error() {
    let result = init_pools(Path::new("/nonexistent/path/to/db.sqlite")).await;
    assert!(
        result.is_err(),
        "init_pools with invalid path should return an error"
    );
}

#[tokio::test]
async fn wal_autocheckpoint_is_configured() {
    let (pool, _dir) = test_pool().await;
    let row = sqlx::query_scalar!("PRAGMA wal_autocheckpoint")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, Some(5000), "wal_autocheckpoint should be 5000 pages");
}

#[tokio::test]
async fn init_pools_wal_autocheckpoint_configured() {
    let (pools, _dir) = test_pools().await;

    // Verify write pool has wal_autocheckpoint = 5000
    let write_val = sqlx::query_scalar!("PRAGMA wal_autocheckpoint")
        .fetch_one(&pools.write)
        .await
        .unwrap();
    assert_eq!(
        write_val,
        Some(5000),
        "write pool wal_autocheckpoint should be 5000 pages"
    );

    // Verify read pool has wal_autocheckpoint = 5000
    let read_val = sqlx::query_scalar!("PRAGMA wal_autocheckpoint")
        .fetch_one(&pools.read)
        .await
        .unwrap();
    assert_eq!(
        read_val,
        Some(5000),
        "read pool wal_autocheckpoint should be 5000 pages"
    );
}

// ======================================================================
// Performance PRAGMAs: cache_size, mmap_size, temp_store
// ======================================================================

#[tokio::test]
async fn init_pool_sets_performance_pragmas() {
    let (pool, _dir) = test_pool().await;

    // cache_size: stored as a negative value meaning KB. Platform-gated
    // (#420): 64 MB desktop / 8 MB Android. Assert against the source const.
    let cache_size = sqlx::query_scalar::<_, i64>("PRAGMA cache_size")
        .fetch_one(&pool)
        .await
        .unwrap();
    let expected_cache: i64 = super::CACHE_SIZE_PRAGMA.parse().unwrap();
    assert_eq!(
        cache_size, expected_cache,
        "cache_size should match CACHE_SIZE_PRAGMA"
    );

    // mmap_size: memory-mapped read region. Platform-gated (#420):
    // 256 MB desktop / 64 MB Android.
    let mmap_size = sqlx::query_scalar::<_, i64>("PRAGMA mmap_size")
        .fetch_one(&pool)
        .await
        .unwrap();
    let expected_mmap: i64 = super::MMAP_SIZE_PRAGMA.parse().unwrap();
    assert_eq!(
        mmap_size, expected_mmap,
        "mmap_size should match MMAP_SIZE_PRAGMA"
    );

    // temp_store: 2 == MEMORY (0 == DEFAULT, 1 == FILE, 2 == MEMORY).
    let temp_store = sqlx::query_scalar::<_, i64>("PRAGMA temp_store")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(temp_store, 2, "temp_store should be 2 (MEMORY)");
}

// ======================================================================
// (issue #103): after migration 0072 dropped the redundant
// idx_block_links_source, `WHERE source_id = ?` lookups must fall
// through to the PK autoindex (sqlite_autoindex_block_links_1). Lock
// that planner choice so a future schema change can't silently
// regress to a full table scan.
// ======================================================================

#[tokio::test]
async fn block_links_source_lookup_uses_pk_autoindex() {
    let (pool, _dir) = test_pool().await;
    let plan_rows: Vec<(i64, i64, i64, String)> =
        sqlx::query_as("EXPLAIN QUERY PLAN SELECT 1 FROM block_links WHERE source_id = ?")
            .bind("X")
            .fetch_all(&pool)
            .await
            .unwrap();
    let plan_text = plan_rows
        .iter()
        .map(|(_, _, _, detail)| detail.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        plan_text.contains("sqlite_autoindex_block_links_1"),
        "WHERE source_id = ? must use the PK autoindex after migration 0072 \
             dropped idx_block_links_source; got plan:\n{plan_text}"
    );
}

// ======================================================================
// Write pool allows two connections
// ======================================================================

#[tokio::test]
async fn init_pools_write_pool_allows_two_connections() {
    let (pools, _dir) = test_pools().await;
    // Acquire two write connections concurrently — should not deadlock
    // or timeout with max_connections(2).
    let conn1 = pools.write.acquire().await;
    assert!(conn1.is_ok(), "first write connection should succeed");
    let conn2 = pools.write.acquire().await;
    assert!(conn2.is_ok(), "second write connection should succeed");
}

// ======================================================================
// Slow pool acquire logging
// ======================================================================

/// Thread-safe buffered writer usable as a `tracing_subscriber::fmt`
/// writer so we can capture emitted log lines in-process.
#[derive(Clone, Default)]
struct BufWriter(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for BufWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for BufWriter {
    type Writer = BufWriter;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl BufWriter {
    fn contents(&self) -> String {
        let bytes = self.0.lock().unwrap();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

#[tokio::test]
async fn acquire_logged_fast_path_emits_no_warn() {
    use tracing_subscriber::layer::SubscriberExt;

    let (pool, _dir) = test_pool().await;

    let writer = BufWriter::default();
    // Install a scoped subscriber that only captures `warn` and above
    // via a BufWriter so we can inspect emitted events without racing
    // with the global subscriber.
    let subscriber = tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new("warn"))
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(writer.clone())
                .with_ansi(false),
        );
    let _guard = tracing::subscriber::set_default(subscriber);

    let result = acquire_logged(&pool, "test_fast").await;
    assert!(result.is_ok(), "fast acquire should succeed");
    drop(result);

    let contents = writer.contents();
    assert!(
        !contents.contains("slow pool acquire"),
        "fast pool acquire must not emit the slow-acquire warn, got log output: {contents:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn begin_immediate_logged_emits_warn_on_slow_acquire() {
    use tracing_subscriber::layer::SubscriberExt;

    // Build a dedicated pool with max_connections = 1 so that two
    // concurrent BEGIN IMMEDIATE callers force the second caller to
    // wait behind the first. The first caller sleeps for > SLOW_ACQUIRE
    // threshold while holding the connection, guaranteeing the second
    // caller's timed acquire crosses the threshold.
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("slow_acquire.db");
    let opts = base_connect_options(&db_path);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();

    let writer = BufWriter::default();
    let subscriber = tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new("warn"))
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(writer.clone())
                .with_ansi(false)
                .with_target(true),
        );
    let _guard = tracing::subscriber::set_default(subscriber);

    // Readiness handshake: the holder signals only after it provably
    // holds the sole connection, so the contender never has to guess a
    // scheduling window (a fixed pre-sleep can lose the race under CPU
    // saturation and false-red this test).
    let (conn_held_tx, conn_held_rx) = tokio::sync::oneshot::channel();

    // Hold the single pool slot for longer than SLOW_ACQUIRE_WARN_MS.
    let holder_pool = pool.clone();
    let holder = tokio::spawn(async move {
        let _conn = holder_pool.acquire().await.unwrap();
        // Connection is now provably held — signal the contender.
        let _ = conn_held_tx.send(());
        let sleep_ms = u64::try_from(SLOW_ACQUIRE_WARN_MS)
            .expect("invariant: SLOW_ACQUIRE_WARN_MS = 100 fits in u64")
            + 150;
        tokio::time::sleep(std::time::Duration::from_millis(sleep_ms)).await;
        // Drop releases the slot.
    });

    // Wait for the holder to actually acquire the connection before racing.
    conn_held_rx.await.unwrap();

    // This call must wait for the holder to release the slot, so the
    // acquire crosses the threshold and should emit a warn log.
    let tx = begin_immediate_logged(&pool, "test_slow").await;
    assert!(
        tx.is_ok(),
        "begin_immediate_logged should eventually succeed"
    );
    drop(tx);

    holder.await.unwrap();

    let contents = writer.contents();
    assert!(
        contents.contains("slow BEGIN IMMEDIATE"),
        "slow BEGIN IMMEDIATE must emit a warn log when acquire exceeds \
             SLOW_ACQUIRE_WARN_MS, got log output: {contents:?}"
    );
    assert!(
        contents.contains("test_slow"),
        "slow-acquire warn must include the caller-supplied label, got: {contents:?}"
    );
}

/// A migrated database behind a pool shaped like the app's write pool.
async fn two_writer_pool(busy_timeout: std::time::Duration) -> (SqlitePool, TempDir) {
    let (setup, dir) = test_pool().await;
    setup.close().await;
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(base_connect_options(&dir.path().join("test.db")).busy_timeout(busy_timeout))
        .await
        .unwrap();
    (pool, dir)
}

const WRITE_HOLD: std::time::Duration = std::time::Duration::from_millis(30);

/// Writers get the lock in the order they asked for it (#6567). Each is
/// polled once while the first holds the lock, which is when it joins the
/// queue. Left to SQLite's polling, the writer that takes the connection a
/// commit just freed begins before the one already waiting on the lock.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn writers_are_served_in_the_order_they_asked() {
    use std::future::Future as _;
    let (pool, _dir) = two_writer_pool(std::time::Duration::from_secs(5)).await;
    let served = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));

    let first = begin_immediate_logged(&pool, "test_first").await.unwrap();
    let mut waiting = Vec::new();
    for writer in 0..6 {
        let (pool, served) = (pool.clone(), std::sync::Arc::clone(&served));
        let mut turn = Box::pin(async move {
            let tx = begin_immediate_logged(&pool, "test_queued").await.unwrap();
            served.lock().unwrap().push(writer);
            tokio::time::sleep(WRITE_HOLD).await;
            tx.commit().await.unwrap();
        });
        let asked =
            std::future::poll_fn(|cx| std::task::Poll::Ready(turn.as_mut().poll(cx).is_pending()))
                .await;
        assert!(
            asked,
            "writer {writer} waits while the first holds the lock"
        );
        waiting.push(tokio::spawn(turn));
    }
    tokio::time::sleep(WRITE_HOLD).await;
    first.commit().await.unwrap();
    for writer in waiting {
        writer.await.unwrap();
    }

    assert_eq!(*served.lock().unwrap(), vec![0, 1, 2, 3, 4, 5]);
}

/// A writer that begins again the moment it commits does not keep another
/// out (#6567): the other is next in line, where polling for the lock it
/// lost every time and gave up at the busy timeout.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_writer_that_begins_again_at_once_does_not_starve_another() {
    let (pool, _dir) = two_writer_pool(std::time::Duration::from_millis(200)).await;
    let patient_is_done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (eager_holds_tx, eager_holds) = tokio::sync::oneshot::channel();

    let eager = tokio::spawn({
        let (pool, patient_is_done) = (pool.clone(), std::sync::Arc::clone(&patient_is_done));
        async move {
            let mut eager_holds_tx = Some(eager_holds_tx);
            while !patient_is_done.load(std::sync::atomic::Ordering::SeqCst) {
                let tx = begin_immediate_logged(&pool, "test_eager").await.unwrap();
                if let Some(holds) = eager_holds_tx.take() {
                    let _ = holds.send(());
                }
                tokio::time::sleep(WRITE_HOLD).await;
                tx.commit().await.unwrap();
            }
        }
    });
    eager_holds.await.unwrap();

    let patient = match begin_immediate_logged(&pool, "test_patient").await {
        Ok(tx) => tx.commit().await,
        Err(refused) => Err(refused),
    };
    patient_is_done.store(true, std::sync::atomic::Ordering::SeqCst);
    eager.await.unwrap();

    patient.expect("the writer that waited is served, not refused at the busy timeout");
}

// ======================================================================
// CommandTx newtype tests
// ======================================================================

use agaric_store::op_log::OpRecord;

/// Build a non-roundtrippable but structurally-valid `OpRecord` for
/// tests that only care about whether dispatch *fires* (the
/// materializer's internal payload parse will fail and emit a
/// `warn`, which is exactly what `Materializer::dispatch_commit`
/// promises to do). No real op-log row is written.
fn fake_op_record(device_id: &str, seq: i64, op_type: &str) -> OpRecord {
    OpRecord {
        device_id: device_id.to_string(),
        seq,
        parent_seqs: None,
        hash: "0".repeat(64),
        op_type: op_type.to_string(),
        payload: "{}".to_string(),
        created_at: 0,
        block_id: None,
    }
}

#[tokio::test]
async fn command_tx_begin_immediate_opens_write_tx() {
    let (pool, _dir) = test_pool().await;
    let mut tx = CommandTx::begin_immediate(&pool, "test_cmd_tx_open")
        .await
        .expect("begin_immediate should succeed");

    // Writes via Deref should work exactly like a plain Transaction.
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_OPEN",
        "content",
        "hello"
    )
    .execute(&mut **tx)
    .await
    .expect("write through CommandTx should succeed");

    tx.commit_without_dispatch()
        .await
        .expect("commit without dispatch should succeed");

    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_OPEN")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, 1, "commit_without_dispatch should persist the write");
}

#[tokio::test]
async fn command_tx_deref_passes_through_to_in_tx_helpers() {
    // Prove that an existing `&mut sqlx::Transaction<'_, Sqlite>`
    // helper accepts `&mut *cmd_tx` unchanged. This is the
    // Load-bearing invariant for the migration strategy.
    async fn in_tx_style_helper(
        tx: &mut sqlx::Transaction<'_, Sqlite>,
        id: &str,
    ) -> Result<(), sqlx::Error> {
        sqlx::query!(
            "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
            id,
            "content",
            "from_helper"
        )
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    let (pool, _dir) = test_pool().await;
    let mut cmd_tx = CommandTx::begin_immediate(&pool, "test_deref_passthrough")
        .await
        .unwrap();

    // The helper signature is unchanged from the pre-
    // codebase — the Deref/DerefMut impls on CommandTx are what
    // makes `&mut *cmd_tx` match its expected `&mut Transaction`.
    in_tx_style_helper(&mut cmd_tx, "CMDTX_DEREF")
        .await
        .expect("in-tx helper should accept &mut *cmd_tx");

    cmd_tx.commit_without_dispatch().await.unwrap();

    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_DEREF")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, 1, "helper-written row should be committed");
}

#[tokio::test]
async fn command_tx_drop_rolls_back_writes() {
    let (pool, _dir) = test_pool().await;
    {
        let mut tx = CommandTx::begin_immediate(&pool, "test_drop_rollback")
            .await
            .unwrap();
        sqlx::query!(
            "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
            "CMDTX_DROP",
            "content",
            "x"
        )
        .execute(&mut **tx)
        .await
        .unwrap();
        // Drop without commit — sqlx::Transaction's Drop impl rolls
        // back implicitly. CommandTx adds no new guarantee here; we
        // assert the behaviour is preserved.
    }
    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_DROP")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, 0, "drop without commit must roll back the write");
}

#[tokio::test]
async fn command_tx_explicit_rollback_discards_pending() {
    let (pool, _dir) = test_pool().await;
    let mut tx = CommandTx::begin_immediate(&pool, "test_explicit_rollback")
        .await
        .unwrap();
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_RB",
        "content",
        "x"
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    tx.enqueue_background(fake_op_record("DEV", 1, "create_block"));
    tx.enqueue_background(fake_op_record("DEV", 2, "edit_block"));
    assert_eq!(tx.pending_len(), 2, "enqueue should grow pending");

    tx.rollback().await.expect("rollback should succeed");

    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_RB")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, 0, "rollback must discard the write");
}

#[tokio::test]
async fn command_tx_commit_and_dispatch_returns_pending_count_and_persists_writes() {
    use crate::materializer::Materializer;

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());

    let mut tx = CommandTx::begin_immediate(&pool, "test_commit_dispatch")
        .await
        .unwrap();
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_C1",
        "content",
        "x"
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_C2",
        "content",
        "y"
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    tx.enqueue_background(fake_op_record("DEV", 1, "create_block"));
    tx.enqueue_background(fake_op_record("DEV", 2, "create_block"));
    tx.enqueue_background(fake_op_record("DEV", 3, "create_block"));

    let dispatched = tx
        .commit_and_dispatch(&materializer)
        .await
        .expect("commit_and_dispatch should succeed");
    assert_eq!(
        dispatched, 3,
        "commit_and_dispatch must return the pre-commit pending count"
    );

    let row = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM blocks WHERE id IN (?, ?)",
        "CMDTX_C1",
        "CMDTX_C2"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, 2, "commit must persist both writes");
}

#[tokio::test]
async fn command_tx_commit_and_dispatch_with_no_pending_returns_zero() {
    use crate::materializer::Materializer;

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());

    let mut tx = CommandTx::begin_immediate(&pool, "test_zero_pending")
        .await
        .unwrap();
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_ZERO",
        "content",
        "x"
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    assert_eq!(tx.pending_len(), 0, "no enqueue, no pending");

    let dispatched = tx.commit_and_dispatch(&materializer).await.unwrap();
    assert_eq!(
        dispatched, 0,
        "commit_and_dispatch with nothing enqueued must still commit and return 0"
    );

    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_ZERO")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, 1, "commit must have happened even with no dispatch");
}

#[tokio::test]
async fn command_tx_pending_len_reflects_enqueues() {
    let (pool, _dir) = test_pool().await;
    let mut tx = CommandTx::begin_immediate(&pool, "test_pending_len")
        .await
        .unwrap();

    assert_eq!(tx.pending_len(), 0);
    tx.enqueue_background(fake_op_record("DEV", 1, "create_block"));
    assert_eq!(tx.pending_len(), 1);
    tx.enqueue_background(fake_op_record("DEV", 2, "edit_block"));
    assert_eq!(tx.pending_len(), 2);
    tx.enqueue_background(fake_op_record("DEV", 3, "delete_block"));
    assert_eq!(tx.pending_len(), 3);

    // Cleanup (tx.rollback() also clears).
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn command_tx_commit_without_dispatch_clears_pending() {
    let (pool, _dir) = test_pool().await;
    let mut tx = CommandTx::begin_immediate(&pool, "test_commit_no_dispatch")
        .await
        .unwrap();
    sqlx::query!(
        "INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)",
        "CMDTX_ND",
        "content",
        "x"
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    tx.enqueue_background(fake_op_record("DEV", 1, "create_block"));
    tx.enqueue_background(fake_op_record("DEV", 2, "edit_block"));
    assert_eq!(tx.pending_len(), 2);

    // Escape hatch — commits the tx but explicitly skips dispatch.
    // The queued records are discarded.
    tx.commit_without_dispatch()
        .await
        .expect("commit_without_dispatch should succeed");

    let row = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", "CMDTX_ND")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        row, 1,
        "commit_without_dispatch must still commit the transaction"
    );
}

/// Regression: when `blocks` is missing but `op_log` still has
/// data (partial migration-73 DROP TABLE), `init_pool` must recreate
/// `blocks` from `op_log` and then restore dependent tables after
/// migrations so no user data is lost.
#[tokio::test]
async fn init_pool_recover_blocks_from_op_log_73() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");

    // Step 1: create a normal migrated database with some data.
    let pool = init_pool(&db_path).await.unwrap();

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES ('PAGE1','page','Page A',NULL,1,'PAGE1')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES ('CHILD1','content','child','PAGE1',1,'PAGE1')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES ('CHILD1','effort','high')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES ('CHILD1','PAGE1')")
        .execute(&pool)
        .await
        .unwrap();

    // Seed op_log with create_block ops so recovery has something to replay.
    // created_at is INTEGER ms in the migrated schema (Issue #109).
    let ts = chrono::Utc::now().timestamp_millis();
    sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', 1, 'h1', 'create_block', \
             '{\"block_id\":\"PAGE1\",\"block_type\":\"page\",\"content\":\"Page A\",\"parent_id\":null,\"position\":1}', \
             ?, 'user')",
        )
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', 2, 'h2', 'create_block', \
             '{\"block_id\":\"RECOV1\",\"block_type\":\"content\",\"content\":\"recovered\",\"parent_id\":\"PAGE1\",\"position\":2}', \
             ?, 'user')",
        )
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', 3, 'h3', 'set_property', \
             '{\"block_id\":\"RECOV1\",\"key\":\"due_date\",\"value_date\":\"2026-06-15\",\"value_text\":null,\"value_num\":null,\"value_ref\":null}', \
             ?, 'user')",
        )
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', 4, 'h4', 'add_tag', \
             '{\"block_id\":\"RECOV1\",\"tag_id\":\"PAGE1\"}', \
             ?, 'user')",
    )
    .bind(ts)
    .execute(&pool)
    .await
    .unwrap();

    // Step 2: simulate corruption — drop blocks.  CASCADE deletes
    // dependent rows, but the empty tables remain with FK references
    // to the missing blocks table, so we cannot run DML on them.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    // Step 3: reopen the database with init_pool — recovery should run.
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    // Step 4: verify blocks were recovered from op_log.
    let count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count, 2,
        "blocks should be recovered: PAGE1 and the op_log-only RECOV1"
    );

    // Verify the directly-inserted page survived.
    let page_exists: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM blocks WHERE id = 'PAGE1' AND block_type = 'page'"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(page_exists, 1, "original page should survive recovery");

    // Verify the op_log-recovered block exists with correct page_id.
    let recov = sqlx::query("SELECT id, content, page_id FROM blocks WHERE id = 'RECOV1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let recov_id: String = recov.try_get("id").unwrap();
    let recov_content: String = recov.try_get("content").unwrap();
    let recov_page_id: Option<String> = recov.try_get("page_id").unwrap();
    assert_eq!(recov_id, "RECOV1");
    assert_eq!(recov_content, "recovered");
    assert_eq!(
        recov_page_id,
        Some("PAGE1".to_string()),
        "page_id should be computed from parent chain"
    );

    // Verify dependent tables were restored post-migration. #534:
    // `due_date` is a reserved key — column-backed on `blocks`, NEVER a
    // `block_properties` row — so recovery must leave block_properties
    // empty for it (the value lands on blocks.due_date, asserted below).
    let prop_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = 'RECOV1' AND key = 'due_date'"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        prop_count, 0,
        "reserved key 'due_date' must NOT be recovered into block_properties (#534)"
    );

    let tag_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'RECOV1' AND tag_id = 'PAGE1'"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tag_count, 1, "tag should be recovered");

    // Verify denormalised column was backfilled.
    let due_row = sqlx::query("SELECT due_date FROM blocks WHERE id = 'RECOV1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let due: Option<String> = due_row.try_get("due_date").unwrap();
    assert_eq!(
        due,
        Some("2026-06-15".to_string()),
        "due_date should be backfilled from properties"
    );
}

/// Seed a fully-migrated pool with a space page, a content page, and a child
/// of that page (all `space_id` NULL), plus the given op_log rows, then run
/// `recover_derived_state_from_op_log` directly with the #616 positive
/// corruption signal forced `true` (op_log non-empty + empty derived tables
/// keep the secondary gate open), so this exercises the real production
/// Replay path against a real schema — without the temp-table path
/// that `DROP TABLE blocks` would trigger.
#[cfg(test)]
async fn seed_space_recovery_pool(ops: &[(i64, &str, &str)]) -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
    for (id, ptype, page_id) in [("SPACE1", "page", "SPACE1"), ("PAGE1", "page", "PAGE1")] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, ?, 'x', NULL, 1, ?)",
        )
        .bind(id)
        .bind(ptype)
        .bind(page_id)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES ('CHILD1','content','c','PAGE1',1,'PAGE1')",
    )
    .execute(&pool)
    .await
    .unwrap();
    // #708: `blocks.space_id` REFERENCES `spaces(id)` (0089), and the
    // recovery `space` arm skips targets missing from the registry.
    // Register SPACE1 directly (not via an `is_space` property row —
    // that would close the derived-recovery gate, which requires
    // `block_properties` empty). Registry rows are NOT derived state:
    // on a real recovery they survive, exactly as seeded here.
    sqlx::query("INSERT INTO spaces (id) VALUES ('SPACE1')")
        .execute(&pool)
        .await
        .unwrap();
    let ts = chrono::Utc::now().timestamp_millis();
    for (seq, op, payload) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(*op)
        .bind(*payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }
    recover_derived_state_from_op_log(&pool, true)
        .await
        .unwrap();
    (pool, dir)
}

#[cfg(test)]
async fn space_id_of(pool: &SqlitePool, id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// #534 regression: op-log recovery of a `set_property(space)` op must fan
/// the `blocks.space_id` column out to the whole owning-page group
/// (`WHERE id = ? OR page_id = ?`), exactly like the live
/// `project_set_property_to_sql` — not just the page's own row.
#[tokio::test]
async fn recovery_set_space_fans_out_to_page_group_534() {
    let (pool, _dir) = seed_space_recovery_pool(&[(
            1,
            "set_property",
            r#"{"block_id":"PAGE1","key":"space","value_ref":"SPACE1","value_text":null,"value_num":null,"value_date":null}"#,
        )])
        .await;

    assert_eq!(space_id_of(&pool, "PAGE1").await.as_deref(), Some("SPACE1"));
    assert_eq!(
        space_id_of(&pool, "CHILD1").await.as_deref(),
        Some("SPACE1"),
        "child must inherit the page's space_id via recovery fan-out (#534)"
    );
    let prop: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_properties")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        prop, 0,
        "space must not be recovered as a block_properties row"
    );
}

/// #534 regression: op-log recovery of a `delete_property(space)` must null
/// `blocks.space_id` for the whole owning-page group, not just the page row
/// — otherwise descendants are stranded with a stale space_id after a
/// recovery (the bug the adversarial review caught: clear used
/// `WHERE id = ?` only, while the live clear paths fan out).
#[tokio::test]
async fn recovery_clear_space_fans_out_to_page_group_534() {
    let (pool, _dir) = seed_space_recovery_pool(&[
            (
                1,
                "set_property",
                r#"{"block_id":"PAGE1","key":"space","value_ref":"SPACE1","value_text":null,"value_num":null,"value_date":null}"#,
            ),
            (2, "delete_property", r#"{"block_id":"PAGE1","key":"space"}"#),
        ])
        .await;

    assert_eq!(
        space_id_of(&pool, "PAGE1").await,
        None,
        "page space_id cleared"
    );
    assert_eq!(
        space_id_of(&pool, "CHILD1").await,
        None,
        "child space_id must ALSO clear via recovery fan-out, not be stranded (#534)"
    );
}

/// #2894 convergence: the derived-state recovery `remove_tag` arm now routes
/// through the shared `project_remove_tag_to_sql` projection instead of a
/// hand-rolled inline DELETE. This pins that the projection reproduces the
/// SAME settled `block_tags` state: a tag added then removed (later op wins,
/// LWW replay order) is absent, while an independently-added tag survives as a
/// positive control that the replay actually ran. Drives ops straight through
/// `recover_derived_state_from_op_log` on the real (migrated) schema — not the
/// transient command path — asserting the reprojected SQL state.
#[tokio::test]
async fn recovery_remove_tag_via_projection_matches_settled_state_2894() {
    // PAGE1 / CHILD1 / SPACE1 all exist as blocks (seed helper), so the
    // add_tag FK guards pass and the tag rows land before the remove replays.
    let (pool, _dir) = seed_space_recovery_pool(&[
        // CHILD1 tagged with PAGE1 (this one is later removed) ...
        (1, "add_tag", r#"{"block_id":"CHILD1","tag_id":"PAGE1"}"#),
        // ... and with SPACE1 (kept — positive control).
        (2, "add_tag", r#"{"block_id":"CHILD1","tag_id":"SPACE1"}"#),
        // remove_tag must win over the earlier add (LWW replay order).
        (3, "remove_tag", r#"{"block_id":"CHILD1","tag_id":"PAGE1"}"#),
    ])
    .await;

    let removed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'CHILD1' AND tag_id = 'PAGE1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        removed, 0,
        "remove_tag routed through project_remove_tag_to_sql must delete the (CHILD1, PAGE1) pair"
    );

    let kept: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'CHILD1' AND tag_id = 'SPACE1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        kept, 1,
        "the independently-added (CHILD1, SPACE1) tag must survive — positive control the replay ran"
    );
}

/// #2894 convergence: a `remove_tag` op targeting a pair that was never added
/// (no matching `block_tags` row) must be a harmless no-op on the recovery
/// path, exactly as the shared `project_remove_tag_to_sql` DELETE is — proving
/// the converged arm keeps the old inline DELETE's idempotence and does not
/// abort the replay tx.
#[tokio::test]
async fn recovery_remove_tag_absent_pair_is_noop_2894() {
    let (pool, _dir) = seed_space_recovery_pool(&[
        // Establish one real tag so the derived-recovery replay has work
        // (and the block_tags gate stays open) ...
        (1, "add_tag", r#"{"block_id":"CHILD1","tag_id":"SPACE1"}"#),
        // ... then remove a pair that was never added: 0-row DELETE, no error.
        (2, "remove_tag", r#"{"block_id":"CHILD1","tag_id":"PAGE1"}"#),
    ])
    .await;

    let kept: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'CHILD1' AND tag_id = 'SPACE1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        kept, 1,
        "the real tag must survive a no-op remove of an unrelated, never-added pair"
    );
}

/// #605 regression: op-log recovery of a `set_property(space)` op whose
/// target space block is absent (purged, or never present in the local
/// op_log) must be SKIPPED — `blocks.space_id` is `REFERENCES blocks(id)`
/// and binding the dangling ref straight in trips FK 787, aborting
/// recovery (and, because recovery refires every boot, turning one bad op
/// into a permanent boot failure). The prior valid space assignment must
/// survive (skip = unchanged, not NULL-clobber), and a second recovery
/// pass must be idempotent.
#[tokio::test]
async fn recovery_set_space_dangling_target_skips_not_aborts_605() {
    let (pool, _dir) = seed_space_recovery_pool(&[
            // Happy path first: existing space target applies.
            (
                1,
                "set_property",
                r#"{"block_id":"PAGE1","key":"space","value_ref":"SPACE1","value_text":null,"value_num":null,"value_date":null}"#,
            ),
            // Dangling target: GHOST_SPACE has no blocks row — must be
            // skipped without aborting the replay tx.
            (
                2,
                "set_property",
                r#"{"block_id":"PAGE1","key":"space","value_ref":"GHOST_SPACE","value_text":null,"value_num":null,"value_date":null}"#,
            ),
        ])
        .await;
    // seed_space_recovery_pool unwraps recover_derived_state_from_op_log,
    // so reaching here proves the dangling ref did not abort recovery.

    assert_eq!(
        space_id_of(&pool, "PAGE1").await.as_deref(),
        Some("SPACE1"),
        "dangling space op must be skipped, leaving the prior valid space (#605)"
    );
    assert_eq!(
        space_id_of(&pool, "CHILD1").await.as_deref(),
        Some("SPACE1"),
        "fan-out member must also keep the prior valid space (#605)"
    );

    // Second pass (recovery can refire on a later boot while the #616
    // pending marker survives) must be idempotent — no error, same end state.
    recover_derived_state_from_op_log(&pool, true)
        .await
        .expect("second recovery pass must be idempotent, not FK-abort (#605)");
    assert_eq!(space_id_of(&pool, "PAGE1").await.as_deref(), Some("SPACE1"));
    assert_eq!(
        space_id_of(&pool, "CHILD1").await.as_deref(),
        Some("SPACE1")
    );
}

/// #708: a `set_property(space)` op whose target EXISTS as a block but
/// was never flagged as a space (the #612 mis-stamp class) must also be
/// skipped — the rebuilt `blocks.space_id REFERENCES spaces(id)` FK
/// would otherwise abort recovery (permanent boot failure), exactly
/// like the #605 dangling case.
#[tokio::test]
async fn recovery_set_space_unregistered_target_skips_708() {
    let (pool, _dir) = seed_space_recovery_pool(&[
            (
                1,
                "set_property",
                r#"{"block_id":"PAGE1","key":"space","value_ref":"SPACE1","value_text":null,"value_num":null,"value_date":null}"#,
            ),
            // CHILD1 exists as a block but is NOT in the `spaces` registry —
            // must be skipped, leaving the prior valid assignment intact.
            (
                2,
                "set_property",
                r#"{"block_id":"PAGE1","key":"space","value_ref":"CHILD1","value_text":null,"value_num":null,"value_date":null}"#,
            ),
        ])
        .await;

    assert_eq!(
        space_id_of(&pool, "PAGE1").await.as_deref(),
        Some("SPACE1"),
        "an existing-but-unregistered target must be skipped (#708), \
             leaving the prior valid space"
    );
    assert_eq!(
        space_id_of(&pool, "CHILD1").await.as_deref(),
        Some("SPACE1"),
        "fan-out member must also keep the prior valid space (#708)"
    );
}

/// #605 regression, full boot path (DROP-TABLE corruption): the
/// recreated temp `blocks` table must carry `space_id` (no later
/// migration re-runs to add it — `_sqlx_migrations` already records
/// 0086), so a valid `set_property(space)` op replays onto the column
/// instead of aborting boot with "no such column: space_id"; and an op
/// whose target space block never reaches the recovered table must be
/// skipped, not turn `init_pool` into a permanent boot failure. The
/// dangling-target block survives with `space_id` NULL, and a subsequent
/// boot (recovery refires while `block_properties` / `block_tags` stay
/// empty) succeeds too.
#[tokio::test]
async fn init_pool_recovery_dangling_space_ref_boots_605() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    let ts = chrono::Utc::now().timestamp_millis();
    let ops: &[(i64, &str, &str)] = &[
        (
            1,
            "create_block",
            r#"{"block_id":"SPACE1","block_type":"page","content":"Space","parent_id":null,"position":1}"#,
        ),
        (
            2,
            "create_block",
            r#"{"block_id":"PAGE1","block_type":"page","content":"Page A","parent_id":null,"position":2}"#,
        ),
        (
            3,
            "create_block",
            r#"{"block_id":"PAGE2","block_type":"page","content":"Page B","parent_id":null,"position":3}"#,
        ),
        // #708: flag SPACE1 as a space, exactly as `create_space` logs it.
        // Replaying this property INSERT fires the 0089
        // `spaces_register_is_space` trigger, registering SPACE1 in the
        // `spaces` table — which the `space` arm's registry guard (and
        // the rebuilt `blocks.space_id` FK) now requires.
        (
            4,
            "set_property",
            r#"{"block_id":"SPACE1","key":"is_space","value_text":"true"}"#,
        ),
        // Valid target — must apply onto the temp table's space_id column.
        (
            5,
            "set_property",
            r#"{"block_id":"PAGE1","key":"space","value_ref":"SPACE1"}"#,
        ),
        // GHOST_SPACE has no create_block op — absent after recovery.
        (
            6,
            "set_property",
            r#"{"block_id":"PAGE2","key":"space","value_ref":"GHOST_SPACE"}"#,
        ),
    ];
    for (seq, op_type, payload) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Corrupt: drop blocks so recovery runs on reopen.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    // Boot 1: must NOT abort — neither with "no such column: space_id"
    // (temp-table schema) nor FK 787 (dangling ref) — the #605 regression.
    let pool = init_pool(&db_path)
        .await
        .expect("boot must survive set_property(space) replay incl. a dangling ref (#605)");
    let assert_space_ids = |pool: SqlitePool| async move {
        let valid: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'PAGE1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            valid.as_deref(),
            Some("SPACE1"),
            "valid space op must apply onto the recovered table's space_id (#605)"
        );
        let dangling: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'PAGE2'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            dangling, None,
            "block survives with space_id NULL when the target space is absent (#605)"
        );
    };
    assert_space_ids(pool).await;

    // Boot 2: must also succeed, and the recovered space assignments
    // must persist. (#708 note: boot 1's replay re-inserted the
    // `is_space` property row, so the derived-state gate is closed on
    // this boot and recovery is skipped — the boot must simply not
    // re-fail and the state must be stable.)
    let pool = init_pool(&db_path)
        .await
        .expect("recovery must stay idempotent across boots (#605)");
    assert_space_ids(pool).await;
}

/// #429 regression: recovery replay of a `delete_block` op must (1) cascade
/// the soft-delete through the whole subtree — a `delete_block` op encodes
/// only the root, so without a descendant walk children reappear live under
/// a tombstoned ancestor — and (2) stamp the op's OWN `created_at`, not a
/// shared boot-time `now`, so distinct delete cohorts stay distinct for
/// `list_trash` / `restore_block` grouping.
#[tokio::test]
async fn init_pool_recovery_cascades_delete_and_keeps_op_timestamp_429() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    // Deliberately-old delete timestamp so we can prove the recovered
    // `deleted_at` came from the op, not from boot-time `now`.
    const DELETE_TS_MS: i64 = 1_600_000_000_000; // 2020-09-13
    let create_ts: i64 = 1_500_000_000_000; // 2017, before the delete

    // Seed op_log: PAGE → CHILD → GRAND, then delete PAGE (root only).
    let creates = [
        (
            "s1",
            "P429",
            r#"{"block_id":"P429","block_type":"page","content":"P","parent_id":null,"position":1}"#,
        ),
        (
            "s2",
            "C429",
            r#"{"block_id":"C429","block_type":"content","content":"C","parent_id":"P429","position":1}"#,
        ),
        (
            "s3",
            "G429",
            r#"{"block_id":"G429","block_type":"content","content":"G","parent_id":"C429","position":1}"#,
        ),
    ];
    let mut seq = 1i64;
    for (h, _id, payload) in creates {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, 'create_block', ?, ?, 'user')",
        )
        .bind(seq)
        .bind(h)
        .bind(payload)
        .bind(create_ts)
        .execute(&pool)
        .await
        .unwrap();
        seq += 1;
    }
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', ?, 'sdel', 'delete_block', '{\"block_id\":\"P429\"}', ?, 'user')",
    )
    .bind(seq)
    .bind(DELETE_TS_MS)
    .execute(&pool)
    .await
    .unwrap();

    // Corrupt: drop blocks, reopen → recovery replays the op_log.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    // (1) Cascade: every subtree member is soft-deleted, none left live.
    let live: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE id IN ('P429','C429','G429') AND deleted_at IS NULL",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert!(
        live.is_empty(),
        "delete recovery must cascade to descendants; still-live: {live:?}"
    );

    // (2) Cohort + op timestamp: all three share one `deleted_at`, and it
    // is the 2020 op instant — not boot-time `now`. This DB is at head
    // (`_sqlx_migrations` records ≥ 0080 and post-DROP no later migration
    // re-runs to convert anything), so recovery writes INTEGER epoch-ms
    // (#618) — the encoding every at-head reader (`list_trash`,
    // `restore_block`) decodes as i64.
    let stamps: Vec<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id IN ('P429','C429','G429')")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(stamps.len(), 3, "all three rows recovered");
    assert!(
        stamps.iter().all(|s| *s == DELETE_TS_MS),
        "the whole cohort must share the delete op's epoch-ms instant: {stamps:?}"
    );
}

/// Insert a raw op_log row (post-0079 schema: INTEGER-ms `created_at`).
async fn insert_op(pool: &SqlitePool, seq: i64, op_type: &str, payload: &str, ts_ms: i64) {
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
    )
    .bind(seq)
    .bind(format!("h{seq}"))
    .bind(op_type)
    .bind(payload)
    .bind(ts_ms)
    .execute(pool)
    .await
    .unwrap();
}

/// #613 regression: recovery replay of a `restore_block` op must restore
/// the whole `(seed, deleted_at_ref)` cohort — production restore
/// un-deletes every descendant tombstoned by the SAME delete op — and
/// must respect the cohort token: a root deleted by a DIFFERENT
/// (earlier, unrelated) delete op must NOT be resurrected by a restore
/// carrying a non-matching `deleted_at_ref`.
#[tokio::test]
async fn init_pool_recovery_restore_cascades_cohort_613() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    const CREATE_TS: i64 = 1_500_000_000_000;
    const DELETE_X_TS: i64 = 1_590_000_000_000; // unrelated earlier delete
    const DELETE_P_TS: i64 = 1_600_000_000_000; // the restored cohort
    const RESTORE_TS: i64 = 1_610_000_000_000;

    // Tree: P613 → C613 → G613, plus an independent root X613.
    insert_op(
        &pool,
        1,
        "create_block",
        r#"{"block_id":"P613","block_type":"page","content":"P","parent_id":null,"position":1}"#,
        CREATE_TS,
    )
    .await;
    insert_op(&pool, 2, "create_block",
            r#"{"block_id":"C613","block_type":"content","content":"C","parent_id":"P613","position":1}"#,
            CREATE_TS).await;
    insert_op(&pool, 3, "create_block",
            r#"{"block_id":"G613","block_type":"content","content":"G","parent_id":"C613","position":1}"#,
            CREATE_TS).await;
    insert_op(
        &pool,
        4,
        "create_block",
        r#"{"block_id":"X613","block_type":"content","content":"X","parent_id":null,"position":2}"#,
        CREATE_TS,
    )
    .await;
    // X613 deleted by an independent earlier op.
    insert_op(
        &pool,
        5,
        "delete_block",
        r#"{"block_id":"X613"}"#,
        DELETE_X_TS,
    )
    .await;
    // P613 subtree deleted, then restored with the matching cohort token.
    insert_op(
        &pool,
        6,
        "delete_block",
        r#"{"block_id":"P613"}"#,
        DELETE_P_TS,
    )
    .await;
    insert_op(
        &pool,
        7,
        "restore_block",
        &format!(r#"{{"block_id":"P613","deleted_at_ref":{DELETE_P_TS}}}"#),
        RESTORE_TS,
    )
    .await;
    // A restore aimed at X613 with a NON-matching token must not
    // resurrect it (the #613 unrelated-restore hazard).
    insert_op(
        &pool,
        8,
        "restore_block",
        &format!(r#"{{"block_id":"X613","deleted_at_ref":{DELETE_P_TS}}}"#),
        RESTORE_TS,
    )
    .await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    // The whole delete(P613) cohort is live again — descendants included.
    let live: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE id IN ('P613','C613','G613') AND deleted_at IS NULL \
             ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        live,
        vec!["C613", "G613", "P613"],
        "restore recovery must un-delete the whole (seed, deleted_at_ref) cohort"
    );

    // X613 stays tombstoned with its original cohort stamp.
    let x_deleted_at: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = 'X613'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        x_deleted_at,
        Some(DELETE_X_TS),
        "a non-matching deleted_at_ref must not resurrect an unrelated deletion (#613)"
    );
}

/// #615 regression: recovery replay of a `purge_block` op must hard-delete
/// the whole subtree. The temp recovery table has no FK cascade, so a
/// root-only DELETE left purged descendants alive — and the orphan
/// cleanup then PROMOTED them to live top-level blocks.
#[tokio::test]
async fn init_pool_recovery_purge_cascades_subtree_615() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    const TS: i64 = 1_600_000_000_000;
    insert_op(
        &pool,
        1,
        "create_block",
        r#"{"block_id":"P615","block_type":"page","content":"P","parent_id":null,"position":1}"#,
        TS,
    )
    .await;
    insert_op(&pool, 2, "create_block",
            r#"{"block_id":"C615","block_type":"content","content":"C","parent_id":"P615","position":1}"#,
            TS).await;
    insert_op(&pool, 3, "create_block",
            r#"{"block_id":"G615","block_type":"content","content":"G","parent_id":"C615","position":1}"#,
            TS).await;
    // A survivor outside the purged subtree.
    insert_op(&pool, 4, "create_block",
            r#"{"block_id":"OUT615","block_type":"content","content":"O","parent_id":null,"position":2}"#,
            TS).await;
    insert_op(&pool, 5, "purge_block", r#"{"block_id":"P615"}"#, TS + 1000).await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    let purged_remnants: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id IN ('P615','C615','G615')")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        purged_remnants, 0,
        "purge recovery must delete the whole subtree — no descendant may \
             survive (let alone be promoted to a live root, #615)"
    );

    let survivor: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = 'OUT615'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(survivor, 1, "blocks outside the purged subtree survive");
}

/// #614 regression: derived-state recovery must replay `remove_tag` —
/// without the arm, every tag the user added and later removed
/// resurrects after a recovery. The kept tag doubles as the positive
/// control that the replay ran at all.
#[tokio::test]
async fn init_pool_recovery_removes_removed_tags_614() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    const TS: i64 = 1_600_000_000_000;
    insert_op(&pool, 1, "create_block",
            r#"{"block_id":"BLK614","block_type":"content","content":"b","parent_id":null,"position":1}"#,
            TS).await;
    insert_op(&pool, 2, "create_block",
            r#"{"block_id":"TAGKEEP614","block_type":"page","content":"keep","parent_id":null,"position":2}"#,
            TS).await;
    insert_op(&pool, 3, "create_block",
            r#"{"block_id":"TAGGONE614","block_type":"page","content":"gone","parent_id":null,"position":3}"#,
            TS).await;
    insert_op(
        &pool,
        4,
        "add_tag",
        r#"{"block_id":"BLK614","tag_id":"TAGKEEP614"}"#,
        TS + 100,
    )
    .await;
    insert_op(
        &pool,
        5,
        "add_tag",
        r#"{"block_id":"BLK614","tag_id":"TAGGONE614"}"#,
        TS + 200,
    )
    .await;
    insert_op(
        &pool,
        6,
        "remove_tag",
        r#"{"block_id":"BLK614","tag_id":"TAGGONE614"}"#,
        TS + 300,
    )
    .await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    let kept: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'BLK614' AND tag_id = 'TAGKEEP614'"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(kept, 1, "never-removed tag must be recovered (replay ran)");

    let resurrected: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'BLK614' AND tag_id = 'TAGGONE614'"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        resurrected, 0,
        "a removed tag must NOT resurrect after recovery (#614)"
    );
}

/// #651 regression: derived-state recovery must replay
/// `rename_attachment` — otherwise a recovered attachment reverts to its
/// pre-rename filename from the `add_attachment` op.
#[tokio::test]
async fn init_pool_recovery_replays_rename_attachment_651() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    const TS: i64 = 1_600_000_000_000;
    insert_op(&pool, 1, "create_block",
            r#"{"block_id":"BLK651","block_type":"content","content":"b","parent_id":null,"position":1}"#,
            TS).await;
    insert_op(&pool, 2, "add_attachment",
            r#"{"attachment_id":"ATT651","block_id":"BLK651","mime_type":"text/plain","filename":"draft.txt","size_bytes":12,"fs_path":"/tmp/draft.txt"}"#,
            TS + 100).await;
    insert_op(
        &pool,
        3,
        "rename_attachment",
        r#"{"attachment_id":"ATT651","old_filename":"draft.txt","new_filename":"final.txt"}"#,
        TS + 200,
    )
    .await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let pool = init_pool(&db_path).await.unwrap();

    let filename: String =
        sqlx::query_scalar("SELECT filename FROM attachments WHERE id = 'ATT651'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        filename, "final.txt",
        "recovered attachment must keep its post-rename filename (#651)"
    );
}

/// #3029 (SECURITY, defense-in-depth for #2989): the derived-state recovery
/// REPLAY path binds a PEER-supplied filename straight into
/// `attachments.filename`. A malicious peer's `add_attachment` /
/// `rename_attachment` carrying a traversal-shaped name (`../../evil.sh`) must
/// be SANITIZED on store — never a separator/`..`-bearing name — and the
/// replay must COMPLETE (a reject would wedge the whole recovery on one op, a
/// DoS blocking a legitimate restore). Pre-fix the replay binds were raw
/// (rename only checked non-empty), so this fails against pre-fix code.
#[tokio::test]
async fn init_pool_recovery_sanitizes_peer_traversal_filename_3029() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    const TS: i64 = 1_600_000_000_000;
    insert_op(
        &pool,
        1,
        "create_block",
        r#"{"block_id":"BLK3029","block_type":"content","content":"b","parent_id":null,"position":1}"#,
        TS,
    )
    .await;
    // Hostile peer add: POSIX-traversal display filename.
    insert_op(
        &pool,
        2,
        "add_attachment",
        r#"{"attachment_id":"ATT3029","block_id":"BLK3029","mime_type":"text/plain","filename":"../../evil.sh","size_bytes":4,"fs_path":"/tmp/evil.sh"}"#,
        TS + 100,
    )
    .await;
    // Hostile peer rename onto the same attachment.
    insert_op(
        &pool,
        3,
        "rename_attachment",
        r#"{"attachment_id":"ATT3029","old_filename":"../../evil.sh","new_filename":"../secret/evil.sh"}"#,
        TS + 200,
    )
    .await;

    // Trigger the corruption-recovery replay: drop `blocks`, then re-init (the
    // op-log pass rebuilds blocks + replays the attachment ops).
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    // The whole point: recovery must NOT error on the hostile ops.
    let pool = init_pool(&db_path).await.unwrap();

    let filename: String =
        sqlx::query_scalar("SELECT filename FROM attachments WHERE id = 'ATT3029'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        !filename.contains('/') && !filename.contains('\\'),
        "replayed filename {filename:?} must not contain a path separator"
    );
    assert!(
        !filename.chars().all(|c| c == '.'),
        "replayed filename {filename:?} must not be all-dots"
    );
    // Last-writer-wins: the rename op wins, sanitized (separators → '_').
    assert_eq!(
        filename, ".._secret_evil.sh",
        "peer traversal rename must be replayed as a sanitized single component"
    );

    // #3370: the same replay carries a peer-supplied `fs_path` — `/tmp/evil.sh`
    // here — and unlike `filename` that value reaches the filesystem. It must
    // land confined and canonical, not verbatim.
    let fs_path: String =
        sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT3029'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        fs_path, "attachments/ATT3029",
        "an unusable peer fs_path must be replaced by this device's own path on replay"
    );
}

/// #616 regression: the derived-state replay needs a POSITIVE corruption
/// signal — empty `block_properties` + `block_tags` alone are a
/// legitimate steady state post-0088 (reserved-key-only vaults), and the
/// old count-only gate re-ran the full op-log replay on every boot
/// (resurrecting removed state and burning O(op_count) per boot).
#[tokio::test]
async fn derived_recovery_requires_positive_corruption_signal_616() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

    // Healthy vault shape: blocks + ops exist, derived tables empty.
    for (id, pos) in [("BLK616", 1i64), ("TAG616", 2i64)] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'page', 'x', NULL, ?, ?)",
        )
        .bind(id)
        .bind(pos)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }
    insert_op(
        &pool,
        1,
        "add_tag",
        r#"{"block_id":"BLK616","tag_id":"TAG616"}"#,
        1_600_000_000_000,
    )
    .await;

    // No corruption signal: the gate must stay CLOSED — nothing replayed.
    recover_derived_state_from_op_log(&pool, false)
        .await
        .unwrap();
    let tags: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_tags")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        tags, 0,
        "without a positive corruption signal the replay must not run (#616)"
    );

    // Crash-retry path: the persisted pending marker (written by
    // `ensure_blocks_table_exists` in the recovery tx) opens the gate
    // even when this boot's in-memory flag is false — and a successful
    // replay clears it.
    sqlx::query("INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .bind(now_ms())
        .execute(&pool)
        .await
        .unwrap();
    // #3268: the recovery is now TWO passes (state, then attachments after the
    // engine reprojection), and the marker is the whole sequence's — retired by
    // the LAST pass, so a crash in between still retries. Drive both, as
    // `init_pool` does.
    let attachments_pending = recover_derived_state_from_op_log(&pool, false)
        .await
        .unwrap();
    assert!(
        attachments_pending,
        "the marker opened the gate, so the attachment pass is owed (#3268)"
    );
    recover_attachments_from_op_log(&pool).await.unwrap();
    let tags: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_tags")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(tags, 1, "the pending marker must open the gate (#616)");
    let marker_left: i64 =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(DERIVED_RECOVERY_PENDING_KEY)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        marker_left, 0,
        "a successful replay must clear the pending marker (#616)"
    );
}

/// #616 boot-loop regression: a reserved-key-only vault (op_log non-empty,
/// derived tables legitimately empty) must NOT re-run the derived replay
/// on every `init_pool` boot. Before the fix, each boot resurrected the
/// removed tag below.
#[tokio::test]
async fn init_pool_does_not_replay_derived_state_every_boot_616() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    for (id, pos) in [("BLK616B", 1i64), ("TAG616B", 2i64)] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'page', 'x', NULL, ?, ?)",
        )
        .bind(id)
        .bind(pos)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }
    // History where the tag was added then removed — live tables
    // correctly hold no row. The old every-boot replay would re-add it
    // (the missing remove_tag arm, #614) or at best burn a full replay.
    insert_op(
        &pool,
        1,
        "add_tag",
        r#"{"block_id":"BLK616B","tag_id":"TAG616B"}"#,
        1_600_000_000_000,
    )
    .await;
    drop(pool);

    // Healthy reboot — no corruption, no marker: the replay must not run.
    let pool = init_pool(&db_path).await.unwrap();
    let tags: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_tags")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        tags, 0,
        "a healthy boot must not replay the op-log into the derived tables (#616)"
    );
}

/// #429 (review fix): `op_created_at_rfc3339` must read a **TEXT** rfc3339
/// `created_at` verbatim — the partial-migration-73 recovery target has
/// not run migration 0079, so `created_at` is still TEXT, and reading it
/// as `i64` first would corrupt the cohort timestamp. Also covers the
/// INTEGER-ms (post-0079) era and the defensive all-digit-TEXT case.
#[tokio::test]
async fn op_created_at_rfc3339_reads_text_and_integer_created_at() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("t.db")).await.unwrap();

    // TEXT rfc3339 (the recovery target population: 0079 not yet run).
    let row = sqlx::query("SELECT '2020-09-13T12:26:40+00:00' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_created_at_rfc3339(&row, "FALLBACK"),
        "2020-09-13T12:26:40+00:00",
        "TEXT rfc3339 created_at must be preserved, not coerced via i64"
    );

    // INTEGER-ms created_at (post-0079).
    let row = sqlx::query("SELECT 1600000000000 AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    let got = op_created_at_rfc3339(&row, "FALLBACK");
    assert!(got.starts_with("2020-09-13"), "INTEGER ms → rfc3339: {got}");

    // Defensive: TEXT column holding an all-digit ms value.
    let row = sqlx::query("SELECT '1600000000000' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    let got = op_created_at_rfc3339(&row, "FALLBACK");
    assert!(
        got.starts_with("2020-09-13"),
        "all-digit TEXT → rfc3339: {got}"
    );

    // Empty / unreadable → fallback.
    let row = sqlx::query("SELECT '' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(op_created_at_rfc3339(&row, "FALLBACK"), "FALLBACK");
}

/// #618: `op_created_at_ms` must read every `created_at` era to epoch-ms —
/// INTEGER ms (post-0079, the population the ms delete arm actually
/// serves), the defensive all-digit-TEXT case, TEXT rfc3339 (converted
/// to the exact instant via chrono), and fallback when unreadable.
#[tokio::test]
async fn op_created_at_ms_reads_integer_text_digit_and_rfc3339_618() {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join("t.db")).await.unwrap();

    // INTEGER ms (post-0079 op_log — the era this helper serves).
    let row = sqlx::query("SELECT 1600000000000 AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_created_at_ms(&row, -1),
        1_600_000_000_000,
        "INTEGER ms created_at must be read verbatim"
    );

    // Defensive: TEXT column holding an all-digit ms value.
    let row = sqlx::query("SELECT '1600000000000' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_created_at_ms(&row, -1),
        1_600_000_000_000,
        "all-digit TEXT created_at must parse to ms"
    );

    // TEXT rfc3339 → converted to ms via chrono (an i64 read of a TEXT
    // value fails sqlx's type check, so only the String path serves it).
    let row = sqlx::query("SELECT '2020-09-13T12:26:40+00:00' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_created_at_ms(&row, -1),
        1_600_000_000_000,
        "rfc3339 TEXT created_at must convert to the exact instant in ms"
    );

    // Empty / unreadable → fallback.
    let row = sqlx::query("SELECT '' AS created_at")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        op_created_at_ms(&row, -1),
        -1,
        "unreadable created_at must fall back"
    );
}

/// #618: seed a real `_sqlx_migrations` bookkeeping table recording every
/// migration with `version <= through` as applied. Checksums come from the
/// same `sqlx::migrate!` expansion production uses, so a subsequent
/// `init_pool` boot validates the applied set and resumes at
/// `through + 1` — exactly like a real DB whose later migration crashed.
/// (The DDL mirrors sqlx-sqlite's `ensure_migrations_table`; the real
/// migrator's `CREATE TABLE IF NOT EXISTS` then no-ops over it.)
async fn seed_sqlx_migrations_through(pool: &SqlitePool, through: i64) {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )",
    )
    .execute(pool)
    .await
    .unwrap();

    let migrator = sqlx::migrate!("./migrations");
    for m in migrator.iter() {
        if !m.migration_type.is_up_migration() || m.version > through {
            continue;
        }
        sqlx::query(
            "INSERT INTO _sqlx_migrations \
                 (version, description, success, checksum, execution_time) \
                 VALUES (?, ?, TRUE, ?, -1)",
        )
        .bind(m.version)
        .bind(m.description.as_ref())
        .bind(m.checksum.as_ref())
        .execute(pool)
        .await
        .unwrap();
    }
}

/// #618 mechanical pin of the wedge: an rfc3339 TEXT `deleted_at` in the
/// (non-STRICT) recovered `blocks` table makes the 0085 rebuild re-run
/// fail — its bulk copy moves `deleted_at` RAW into the
/// `_new_blocks … deleted_at INTEGER … STRICT` column with no julianday()
/// conversion (only 0080 converts), so SQLite raises
/// SQLITE_CONSTRAINT_DATATYPE. With INTEGER epoch-ms (the #618 recovery
/// output) the same re-run succeeds and preserves the instant.
#[tokio::test]
async fn text_deleted_at_wedges_0085_rerun_integer_ms_passes_618() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 84).await;
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    // The pre-#618 recovery temp table: non-STRICT, TEXT deleted_at.
    let temp_ddl_text = "CREATE TABLE blocks (
            id             TEXT NOT NULL PRIMARY KEY,
            block_type     TEXT NOT NULL DEFAULT 'content',
            content        TEXT,
            parent_id      TEXT,
            position       INTEGER,
            deleted_at     TEXT,
            todo_state     TEXT,
            priority       TEXT,
            due_date       TEXT,
            scheduled_date TEXT,
            page_id        TEXT
        )";
    sqlx::query(temp_ddl_text).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, content, deleted_at) \
             VALUES ('B618', 'x', '2020-09-13T12:26:40+00:00')",
    )
    .execute(&pool)
    .await
    .unwrap();

    let migrator = sqlx::migrate!("./migrations");
    let sql_0085 = migrator
        .iter()
        .find(|m| m.version == 85 && m.migration_type.is_up_migration())
        .expect("migration 0085 exists")
        .sql
        .as_str()
        .to_owned();

    let mut tx = pool.begin().await.unwrap();
    let err = sqlx::query(sqlx::AssertSqlSafe(sql_0085))
        .execute(&mut *tx)
        .await
        .expect_err(
            "0085 re-run over rfc3339 TEXT deleted_at must fail on the STRICT INTEGER column",
        );
    let msg = err.to_string();
    assert!(
        msg.contains("deleted_at"),
        "the failure must be the deleted_at datatype mismatch: {msg}"
    );
    tx.rollback().await.unwrap();

    // Same era, INTEGER epoch-ms deleted_at (the #618 recovery output):
    // the re-run succeeds (apply_migrations_through panics on failure)
    // and the instant survives to the rebuilt STRICT table.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    let temp_ddl_ms = "CREATE TABLE blocks (
            id             TEXT NOT NULL PRIMARY KEY,
            block_type     TEXT NOT NULL DEFAULT 'content',
            content        TEXT,
            parent_id      TEXT,
            position       INTEGER,
            deleted_at     INTEGER,
            todo_state     TEXT,
            priority       TEXT,
            due_date       TEXT,
            scheduled_date TEXT,
            page_id        TEXT
        )";
    sqlx::query(temp_ddl_ms).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO blocks (id, content, deleted_at) VALUES ('B618', 'x', 1600000000000)")
        .execute(&pool)
        .await
        .unwrap();
    apply_migrations_through(&pool, 84, 85).await;
    let got: i64 = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = 'B618'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        got, 1_600_000_000_000,
        "epoch-ms deleted_at must pass the 0085 rebuild verbatim"
    );
}

/// #618 end-to-end: a DB whose 0085 rebuild crashed after the DROP
/// committed (`_sqlx_migrations` records 0084, `blocks` missing) must
/// boot. Recovery replays the delete op as INTEGER epoch-ms (0080 is
/// applied, so no julianday() conversion ever re-runs), the 0085..head
/// re-run copies it into the STRICT INTEGER column, and a second boot
/// stays healthy — the pre-#618 code wedged here permanently (boot 1
/// failed 0085 on the TEXT deleted_at; every later boot found `blocks`
/// present, skipped recovery, and failed 0085 the same way).
#[tokio::test]
async fn init_pool_recovery_at_0085_era_writes_ms_deleted_at_618() {
    let (pool, dir) = unmigrated_pool().await;
    let db_path = dir.path().join("test.db");
    apply_migrations_through(&pool, 0, 84).await;
    seed_sqlx_migrations_through(&pool, 84).await;

    const DELETE_TS_MS: i64 = 1_600_000_000_000; // 2020-09-13
    const CREATE_TS_MS: i64 = 1_500_000_000_000; // 2017, before the delete

    // op_log.created_at is INTEGER ms at v84 (0079 applied).
    let ops: &[(i64, &str, &str, i64)] = &[
        (
            1,
            "create_block",
            r#"{"block_id":"P618","block_type":"page","content":"P","parent_id":null,"position":1}"#,
            CREATE_TS_MS,
        ),
        (
            2,
            "create_block",
            r#"{"block_id":"C618","block_type":"content","content":"C","parent_id":"P618","position":1}"#,
            CREATE_TS_MS,
        ),
        (3, "delete_block", r#"{"block_id":"P618"}"#, DELETE_TS_MS),
    ];
    for (seq, op_type, payload, ts) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev618', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // The 0085-era crash state: blocks gone, bookkeeping says 0084.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    // Boot 1: recovery + the 0085..head re-run must succeed.
    let pool = init_pool(&db_path).await.expect(
        "boot at the 0085 era must not wedge on the STRICT INTEGER deleted_at re-rebuild (#618)",
    );
    let stamps: Vec<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id IN ('P618', 'C618')")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(stamps.len(), 2, "both subtree members must be recovered");
    assert!(
        stamps.iter().all(|s| *s == DELETE_TS_MS),
        "deleted_at must be the delete op's epoch-ms instant, got {stamps:?}"
    );
    drop(pool);

    // Boot 2: the wedge class is permanent, so prove the second boot is
    // healthy and the recovered cohort is stable.
    let pool = init_pool(&db_path)
        .await
        .expect("second boot must stay healthy (#618 wedge was permanent)");
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at = ?")
        .bind(DELETE_TS_MS)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count, 2,
        "recovered deletion cohort must persist across boots"
    );
}

/// #618 era parity (the pre-0080 population /#429 originally
/// served): with `_sqlx_migrations` recording only ≤0078, recovery must
/// STILL write rfc3339 TEXT — 0080's julianday() backfill re-runs and is
/// the designated converter. The op's instant must survive to head as the
/// exact epoch-ms value.
#[tokio::test]
async fn init_pool_recovery_pre_0080_era_text_deleted_at_converts_via_0080_618() {
    let (pool, dir) = unmigrated_pool().await;
    let db_path = dir.path().join("test.db");
    apply_migrations_through(&pool, 0, 78).await;
    seed_sqlx_migrations_through(&pool, 78).await;

    // op_log.created_at is still TEXT rfc3339 at v78 (0079 not yet run).
    const DELETE_TS_RFC: &str = "2020-09-13T12:26:40+00:00";
    const DELETE_TS_MS: i64 = 1_600_000_000_000;
    let ops: &[(i64, &str, &str, &str)] = &[
        (
            1,
            "create_block",
            r#"{"block_id":"P618B","block_type":"page","content":"P","parent_id":null,"position":1}"#,
            "2017-07-14T02:40:00+00:00",
        ),
        (2, "delete_block", r#"{"block_id":"P618B"}"#, DELETE_TS_RFC),
    ];
    for (seq, op_type, payload, ts) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev618', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    let pool = init_pool(&db_path)
        .await
        .expect("pre-0080-era recovery must keep booting (#429 population)");
    let got: i64 = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = 'P618B'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        got, DELETE_TS_MS,
        "0080's julianday() backfill must convert the recovery's rfc3339 deleted_at \
             to the exact op instant"
    );
}

/// #618 sibling wedge (the #605 space_id column, era-inverted): on a DB
/// whose `_sqlx_migrations` records exactly 0085 (0086 unapplied), the
/// recovery temp table must NOT carry `space_id` — 0086's
/// `ALTER TABLE blocks ADD COLUMN space_id` re-runs at boot and would
/// abort with "duplicate column name". (The #605 era — 0086 recorded, no
/// re-run — keeps the column; that path is pinned by the #605/#708 tests.)
#[tokio::test]
async fn init_pool_recovery_at_0086_era_omits_space_id_so_rerun_adds_it_618() {
    let (pool, dir) = unmigrated_pool().await;
    let db_path = dir.path().join("test.db");
    apply_migrations_through(&pool, 0, 85).await;
    seed_sqlx_migrations_through(&pool, 85).await;

    sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev618', 1, 'h1', 'create_block', \
             '{\"block_id\":\"P618C\",\"block_type\":\"page\",\"content\":\"P\",\"parent_id\":null,\"position\":1}', \
             1600000000000, 'user')",
        )
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    let pool = init_pool(&db_path).await.expect(
        "boot at the exactly-0085 era must not wedge 0086's ADD COLUMN space_id re-run (#618)",
    );
    // 0086 re-ran: the column exists, and the recovered block is intact.
    let space_id: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'P618C'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(space_id, None, "recovered block boots with space_id NULL");
}

/// Regression: derived-state recovery must not crash when op_log
/// contains `set_property` / `add_tag` ops that reference blocks absent
/// from the recovered `blocks` table (purged locally, or created on
/// another device and never present in the local op_log).  Those ops'
/// FK columns (`block_id`, `value_ref`, `tag_id` → blocks(id)) would
/// otherwise trip `FOREIGN KEY constraint failed (787)` and abort
/// startup.  Dangling ops must be skipped; valid ones still recovered.
#[tokio::test]
async fn init_pool_recovery_skips_dangling_fk_refs_73() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");

    let pool = init_pool(&db_path).await.unwrap();

    let ts = chrono::Utc::now().timestamp_millis();

    // Seed op_log. Only PAGE1 / CHILD1 get create_block ops, so they are
    // the only blocks rebuilt; every GHOST_* id below is absent from the
    // recovered blocks table.
    let ops: &[(i64, &str, &str)] = &[
        (
            1,
            "create_block",
            "{\"block_id\":\"PAGE1\",\"block_type\":\"page\",\"content\":\"Page A\",\"parent_id\":null,\"position\":1}",
        ),
        (
            2,
            "create_block",
            "{\"block_id\":\"CHILD1\",\"block_type\":\"content\",\"content\":\"child\",\"parent_id\":\"PAGE1\",\"position\":2}",
        ),
        // Valid property on a live block — must survive.
        (
            3,
            "set_property",
            "{\"block_id\":\"CHILD1\",\"key\":\"effort\",\"value_text\":\"high\"}",
        ),
        // Dangling block_id (GHOST_BLOCK never created) — must be skipped.
        (
            4,
            "set_property",
            "{\"block_id\":\"GHOST_BLOCK\",\"key\":\"effort\",\"value_text\":\"low\"}",
        ),
        // Dangling value_ref (sole value points at missing block) — skip whole row.
        (
            5,
            "set_property",
            "{\"block_id\":\"CHILD1\",\"key\":\"related\",\"value_ref\":\"GHOST_REF\"}",
        ),
        // Valid tag — must survive.
        (
            6,
            "add_tag",
            "{\"block_id\":\"CHILD1\",\"tag_id\":\"PAGE1\"}",
        ),
        // Dangling tag_id — skip.
        (
            7,
            "add_tag",
            "{\"block_id\":\"CHILD1\",\"tag_id\":\"GHOST_TAG\"}",
        ),
        // Dangling tagged block_id — skip.
        (
            8,
            "add_tag",
            "{\"block_id\":\"GHOST_BLOCK\",\"tag_id\":\"PAGE1\"}",
        ),
    ];
    for (seq, op_type, payload) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Corrupt: drop blocks so recovery runs on reopen.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    // Must NOT panic / error with FK 787 — this is the regression.
    let pool = init_pool(&db_path)
        .await
        .expect("recovery must skip dangling FK refs instead of crashing");

    // Valid property recovered.
    let prio: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = 'CHILD1' AND key = 'effort'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        prio, 1,
        "valid property on a live block should be recovered"
    );

    // Dangling-block property skipped.
    let ghost_prop: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE block_id = 'GHOST_BLOCK'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(ghost_prop, 0, "property on a missing block must be skipped");

    // Dangling value_ref property skipped entirely.
    let related: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = 'CHILD1' AND key = 'related'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        related, 0,
        "property whose sole value_ref dangles must be skipped"
    );

    // Valid tag recovered; dangling tags skipped.
    let good_tag: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'CHILD1' AND tag_id = 'PAGE1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        good_tag, 1,
        "tag between two live blocks should be recovered"
    );

    let bad_tags: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE tag_id = 'GHOST_TAG' OR block_id = 'GHOST_BLOCK'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        bad_tags, 0,
        "tags referencing a missing block must be skipped"
    );
}

/// Regression: a `set_property` op that CLEARS a value (all `value_*`
/// fields null — e.g. un-setting `todo_state`) must be replayed as a
/// row-removal, not an all-NULL INSERT. The all-NULL row violates the
/// `exactly_one_value` CHECK (migration 0062) and previously panicked
/// the whole app at startup with `(275) CHECK constraint failed:
/// exactly_one_value` while recovering derived tables from the op_log.
#[tokio::test]
async fn init_pool_recovery_handles_clear_property_op() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    let ts = chrono::Utc::now().timestamp_millis();

    let ops: &[(i64, &str, &str)] = &[
        (
            1,
            "create_block",
            "{\"block_id\":\"PAGE1\",\"block_type\":\"page\",\"content\":\"P\",\"parent_id\":null,\"position\":1}",
        ),
        (
            2,
            "create_block",
            "{\"block_id\":\"B1\",\"block_type\":\"content\",\"content\":\"b\",\"parent_id\":\"PAGE1\",\"position\":2}",
        ),
        // Set a generic property, then CLEAR it (the all-NULL op that
        // crashed boot). A non-reserved key keeps this exercising the
        // generic block_properties clear→DELETE path the regression guards
        // (reserved keys are column-backed, covered separately by #534).
        (
            3,
            "set_property",
            "{\"block_id\":\"B1\",\"key\":\"status\",\"value_text\":\"DOING\"}",
        ),
        (
            4,
            "set_property",
            "{\"block_id\":\"B1\",\"key\":\"status\",\"value_text\":null,\"value_num\":null,\"value_date\":null,\"value_ref\":null,\"value_bool\":null}",
        ),
        // An unrelated property that stays set — must survive the recovery.
        (
            5,
            "set_property",
            "{\"block_id\":\"B1\",\"key\":\"effort\",\"value_text\":\"high\"}",
        ),
    ];
    for (seq, op_type, payload) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Drop blocks so the empty-derived-tables recovery runs on reopen.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    // Must NOT panic with the exactly_one_value CHECK — the regression.
    let pool = init_pool(&db_path)
        .await
        .expect("recovery must replay a clear-property op as a delete, not crash");

    // Cleared property is row-absent.
    let todo: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = 'B1' AND key = 'status'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(todo, 0, "a cleared property must not be re-inserted");

    // The still-set property survives.
    let prio: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = 'B1' AND key = 'effort'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(prio, 1, "an unrelated set property must still be recovered");
}

/// Regression (#374): the `blocks`-table rebuild in migrations 0073/0080
/// runs `DROP TABLE blocks` under `foreign_keys = ON`, which cascade-
/// deletes every `attachments` row (migration 0061 gave
/// `attachments.block_id` an `ON DELETE CASCADE`). `attachments` is the
/// one AUTHORITATIVE child of `blocks` (not a derived cache), so that
/// silently destroyed file metadata. Recovery must rebuild the table from
/// the op-log `add_attachment` payloads, honouring later
/// `delete_attachment` ops and skipping attachments whose owning block is
/// gone. The `DROP TABLE blocks` below reproduces the exact cascade.
#[tokio::test]
async fn init_pool_recovery_restores_attachments_374() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    let ts = chrono::Utc::now().timestamp_millis();

    let ops: &[(i64, &str, &str)] = &[
        (
            1,
            "create_block",
            "{\"block_id\":\"PAGE1\",\"block_type\":\"page\",\"content\":\"P\",\"parent_id\":null,\"position\":1}",
        ),
        (
            2,
            "create_block",
            "{\"block_id\":\"CHILD1\",\"block_type\":\"content\",\"content\":\"b\",\"parent_id\":\"PAGE1\",\"position\":2}",
        ),
        // Live attachment on a recovered block — must be restored verbatim.
        (
            3,
            "add_attachment",
            "{\"attachment_id\":\"ATT1\",\"block_id\":\"CHILD1\",\"mime_type\":\"image/png\",\"filename\":\"a.png\",\"size_bytes\":123,\"fs_path\":\"attachments/ATT1.png\"}",
        ),
        // Attachment whose owning block was never created — must be skipped
        // (restoring it would trip the block_id FK and abort startup).
        (
            4,
            "add_attachment",
            "{\"attachment_id\":\"ATT2\",\"block_id\":\"GHOST\",\"mime_type\":\"image/png\",\"filename\":\"g.png\",\"size_bytes\":7,\"fs_path\":\"attachments/ATT2.png\"}",
        ),
        // Added then deleted — the later delete must win (net absent).
        (
            5,
            "add_attachment",
            "{\"attachment_id\":\"ATT3\",\"block_id\":\"CHILD1\",\"mime_type\":\"text/plain\",\"filename\":\"t.txt\",\"size_bytes\":4,\"fs_path\":\"attachments/ATT3.txt\"}",
        ),
        (
            6,
            "delete_attachment",
            "{\"attachment_id\":\"ATT3\",\"fs_path\":\"attachments/ATT3.txt\"}",
        ),
    ];
    for (seq, op_type, payload) in ops {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
                 VALUES ('dev1', ?, ?, ?, ?, ?, 'user')",
        )
        .bind(seq)
        .bind(format!("h{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(ts)
        .execute(&pool)
        .await
        .unwrap();
    }

    // DROP blocks so the reopen rebuilds it from the op-log create ops
    // (and, under FK=ON, cascade-empties `attachments` exactly as the
    // 0073/0080 rebuild does). `attachments` is empty here because the
    // owning blocks don't exist yet — they're only materialised during
    // recovery — so the op-log replay is the sole source of restoration.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);

    let pool = init_pool(&db_path)
        .await
        .expect("recovery must restore attachments without crashing");

    // The live attachment is restored with every column intact.
    let row = sqlx::query(
        "SELECT block_id, mime_type, filename, size_bytes, fs_path, created_at \
             FROM attachments WHERE id = 'ATT1'",
    )
    .fetch_optional(&pool)
    .await
    .unwrap()
    .expect("live attachment ATT1 must be recovered from the op log");
    let block_id: String = row.try_get("block_id").unwrap();
    let mime: String = row.try_get("mime_type").unwrap();
    let filename: String = row.try_get("filename").unwrap();
    let size: i64 = row.try_get("size_bytes").unwrap();
    let fs_path: String = row.try_get("fs_path").unwrap();
    let created_at: i64 = row.try_get("created_at").unwrap();
    assert_eq!(block_id, "CHILD1");
    assert_eq!(mime, "image/png");
    assert_eq!(filename, "a.png");
    assert_eq!(size, 123);
    assert_eq!(fs_path, "attachments/ATT1.png");
    assert_eq!(
        created_at, ts,
        "created_at must come from the op's timestamp"
    );

    // Attachment on a missing block is skipped (no FK abort).
    let ghost: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = 'ATT2'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ghost, 0, "attachment on a missing block must be skipped");

    // Added-then-deleted attachment stays absent (delete wins).
    let deleted: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = 'ATT3'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(deleted, 0, "a deleted attachment must not be resurrected");

    // Idempotency: a second boot (recovery re-walks the op log because
    // this fixture has no properties/tags) must not duplicate or error —
    // `INSERT OR IGNORE` keeps ATT1 at exactly one row.
    drop(pool);
    let pool = init_pool(&db_path)
        .await
        .expect("a second recovery pass must not crash");
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 1, "recovery must be idempotent across boots");
}

// ======================================================================
// Issue #376 — data-preservation across destructive migrations.
//
// Every other db-level test runs `sqlx::migrate!` against an EMPTY
// database (see `test_pool` above), so no existing test seeds
// pre-existing rows and migrates them forward. The two destructive
// classes that were previously unvalidated:
//   1. The `blocks` table rebuild in 0073 / 0080 (DROP/RENAME under
//      `foreign_keys = ON`; the class that caused the #374 attachments
//      data loss).
//   2. The TEXT->INTEGER millisecond backfills in 0074-0082 that convert
//      legacy RFC-3339 timestamps via
//      `CAST(ROUND((julianday(col) - 2440587.5) * 86400000.0) AS INTEGER)`.
//
// The harness below applies migrations INCREMENTALLY up to a target
// version, lets a test seed rows into the intermediate schema, then
// applies the remaining migrations to head — something `sqlx::migrate!`
// (all-or-nothing against an empty DB) cannot do.
// ======================================================================

/// Build a raw pool with the SAME pragmas production uses
/// ([`base_connect_options`] — notably `foreign_keys = ON`), but WITHOUT
/// running any migrations. Migrations are then applied by hand via
/// [`apply_migrations_through`] so a test can interpose a seed step at an
/// intermediate schema version.
///
/// `max_connections(1)` keeps every statement (and therefore the
/// per-connection `foreign_keys = ON` pragma) on a single connection, so
/// the FK-cascade behaviour during the DROP/RENAME exactly matches a
/// real single-connection migration run.
async fn unmigrated_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(base_connect_options(&db_path))
        .await
        .unwrap();
    (pool, dir)
}

/// Apply every UP migration whose `version` is in `(after, through]`, in
/// ascending version order, by executing each migration's raw SQL string
/// against `pool`. Down-migrations are skipped.
///
/// Mechanism notes:
/// * The migrator is the same `sqlx::migrate!("./migrations")` expansion
///   production uses; `.iter()` yields `Migration { version, sql,
///   migration_type, .. }` in source order, which we sort by version to
///   be robust to ordering.
/// * sqlx's SQLite driver executes a multi-statement raw SQL string
///   (which every rebuild migration is) when handed to
///   `sqlx::query(sql).execute(&mut tx)` — verified by these tests
///   reaching head successfully through the 0073/0080 rebuilds.
/// * CRUCIALLY, each migration is run inside its OWN transaction, exactly
///   as sqlx's `Migrate::apply` does (`self.begin()` … `tx.commit()`, see
///   sqlx-sqlite `migrate.rs`), keeping the harness faithful to prod
///   atomicity: an aborted rebuild rolls back wholesale. Note what the
///   transaction does NOT do — it does not change FK semantics at the
///   DROP. `DROP TABLE blocks` under `foreign_keys = ON` performs an
///   implicit `DELETE FROM blocks` whose effects land at the end of the
///   DROP statement itself, in or out of a transaction (verified against
///   SQLite 3.50): every child's `ON DELETE CASCADE` fires immediately
///   (the #374/#606 data loss, pinned by the `*_376` / `*_606` tests
///   below), and if any NON-cascade child still holds referencing rows
///   the DROP aborts with `FOREIGN KEY constraint failed`. The shipped
///   rebuilds succeed because every populated child of `blocks` carries
///   `ON DELETE CASCADE` — i.e. is silently wiped — NOT because of any
///   commit-time FK "re-validation" (the mechanism 0085's header
///   imagines; no such row re-check exists at COMMIT).
/// * We do NOT touch sqlx's `_sqlx_migrations` bookkeeping table; this
///   harness is test-only and never hands the DB back to
///   `sqlx::migrate!`, so version tracking is irrelevant here.
async fn apply_migrations_through(pool: &SqlitePool, after: i64, through: i64) {
    // Collect owned (version, SQL) pairs up front so nothing borrows the
    // local `Migrator` across the awaits below. The SQL strings come from
    // our own checked-in migration files, so `AssertSqlSafe` (which
    // accepts a non-'static `String`) is appropriate — there is no
    // untrusted input here.
    let migrator = sqlx::migrate!("./migrations");
    let mut migs: Vec<(i64, String)> = migrator
        .iter()
        .filter(|m| m.migration_type.is_up_migration())
        .map(|m| (m.version, m.sql.as_str().to_owned()))
        .collect();
    migs.sort_by_key(|(version, _)| *version);
    for (version, sql) in migs {
        if version > after && version <= through {
            let mut tx = pool
                .begin()
                .await
                .unwrap_or_else(|e| panic!("begin tx for migration {version}: {e}"));
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .execute(&mut *tx)
                .await
                .unwrap_or_else(|e| panic!("migration {version} failed to apply: {e}"));
            tx.commit()
                .await
                .unwrap_or_else(|e| panic!("commit migration {version}: {e}"));
        }
    }
}

/// Apply every UP migration with `version > after`, to head.
async fn apply_migrations_to_head(pool: &SqlitePool, after: i64) {
    apply_migrations_through(pool, after, i64::MAX).await;
}

// ----------------------------------------------------------------------
// Deliverable 1: the julianday CAST formula, in isolation.
//
// This pins the exact backfill expression used by every ms migration
// (0074-0082) against the chrono ground truth: correctness, rounding,
// and NULL/malformed handling. It runs on a bare connection (no schema),
// so it is immune to migration drift.
// ----------------------------------------------------------------------

/// Evaluate the production backfill expression for one bound input.
async fn julianday_ms(pool: &SqlitePool, input: Option<&str>) -> Option<i64> {
    sqlx::query_scalar::<_, Option<i64>>(
        "SELECT CAST(ROUND((julianday(?) - 2440587.5) * 86400000.0) AS INTEGER)",
    )
    .bind(input)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn julianday_cast_matches_chrono_376() {
    use chrono::DateTime;

    let (pool, _dir) = unmigrated_pool().await;

    // NULL in -> NULL out.
    assert_eq!(
        julianday_ms(&pool, None).await,
        None,
        "NULL timestamp must convert to NULL ms"
    );

    // Representative valid RFC-3339 forms. Each `expected` is computed
    // independently by chrono so the assertion is a true cross-check of
    // the SQL formula, not a self-test.
    let cases = [
        "2025-08-15T12:00:00Z",
        "2025-08-15T12:00:00+00:00",
        "2025-08-15T12:00:00.123Z",
        // chrono parses the space-separated form via parse_from_rfc3339
        // only with a 'T'; SQLite's julianday accepts the space form, so
        // we compare against the equivalent 'T' instant below.
    ];
    for input in cases {
        let expected = DateTime::parse_from_rfc3339(input)
            .unwrap_or_else(|e| panic!("chrono should parse {input}: {e}"))
            .timestamp_millis();
        let got = julianday_ms(&pool, Some(input)).await;
        assert_eq!(
            got,
            Some(expected),
            "SQL julianday formula for {input} must equal chrono's {expected} ms"
        );
    }

    // Space-separated form: SQLite's julianday accepts "YYYY-MM-DD HH:MM:SS"
    // and treats it as UTC, identical to the 'T'/'Z' instant.
    let space_input = "2025-08-15 12:00:00";
    let space_expected = DateTime::parse_from_rfc3339("2025-08-15T12:00:00Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        julianday_ms(&pool, Some(space_input)).await,
        Some(space_expected),
        "space-separated timestamp must convert to the same UTC ms as the 'T'/'Z' form"
    );

    // Sub-second precision survives the ROUND (123 ms above proves it;
    // assert it explicitly is non-zero in the fractional part).
    let sub = DateTime::parse_from_rfc3339("2025-08-15T12:00:00.123Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        sub % 1000,
        123,
        "sub-second component must be 123 ms (sanity on the chrono ground truth)"
    );

    // Malformed input: SQLite's julianday() returns NULL for an
    // unparseable string, so the whole expression yields NULL. This pins
    // the "NULL on malformed" behaviour the migrations rely on (a
    // malformed legacy value becomes NULL rather than aborting the
    // backfill or producing garbage).
    assert_eq!(
        julianday_ms(&pool, Some("not-a-date")).await,
        None,
        "malformed timestamp must convert to NULL (SQLite julianday returns NULL)"
    );
}

// ----------------------------------------------------------------------
// Deliverable 2: the `blocks` rebuilds and the #374 cascade, observed
// through the REAL migration SQL via the seed-then-migrate harness.
//
// After migration 0061, `attachments.block_id` carries
// `REFERENCES blocks(id) ON DELETE CASCADE`. The 0073 and 0080 blocks
// rebuilds run `DROP TABLE blocks` under `foreign_keys = ON`.
//
// IMPORTANT — what these tests pin (and why the naive "child survives"
// assertion is WRONG): empirically, and by the project's own design,
// `DROP TABLE blocks` under `foreign_keys = ON` IMMEDIATELY fires the
// `ON DELETE CASCADE` and deletes every `attachments` row — even inside
// the per-migration transaction sqlx uses (the cascade is part of the
// DROP, not a deferred FK *validation*). This is the exact #374 data
// loss. Production does NOT prevent it at the migration layer; it
// RECOVERS the rows at startup from the op-log `add_attachment` payloads
// (see `recover_derived_state_from_op_log`, and the
// `init_pool_recovery_restores_attachments_374` regression test). These
// harness tests therefore pin the real, faithful contract:
//   * the migration path cascade-deletes the attachment row (a tripwire:
//     if a future change makes the rebuild preserve children, that's a
//     behaviour change to flag and re-evaluate against the recovery
//     logic), AND
//   * the parent `blocks` row and the authoritative `op_log` record both
//     SURVIVE the rebuild — i.e. nothing the recovery depends on is lost,
//     so the #374 restoration remains possible.
// ----------------------------------------------------------------------

/// Seed one page block, one attachment child, and the op-log
/// `add_attachment` record (the authoritative source the #374 recovery
/// replays) into the post-0061 intermediate schema. At seed time both
/// `attachments.created_at` and `op_log.created_at` are still legacy
/// `TEXT` (their ms cutovers are 0081/0079), so the timestamps are
/// RFC-3339 strings.
///
/// Seeds only `blocks` + `attachments` (the attachment's `created_at`
/// stays TEXT until 0081, so this is used at intermediate versions where
/// that column is still TEXT). The corresponding op-log `add_attachment`
/// record is seeded by each caller via [`seed_add_attachment_op`] with a
/// `created_at` of the correct type for that version (TEXT before 0079,
/// INTEGER ms after).
async fn seed_block_and_attachment(pool: &SqlitePool, block_id: &str, att_id: &str) {
    // A page block satisfies the page_id_self_for_pages CHECK that 0073
    // introduces (block_type='page' => page_id=id).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES (?, 'page', 'seeded page', ?)",
    )
    .bind(block_id)
    .bind(block_id)
    .execute(pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO attachments \
             (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES (?, ?, 'image/png', 'pic.png', 123, ?, '2025-08-15T12:00:00Z')",
    )
    .bind(att_id)
    .bind(block_id)
    .bind(format!("attachments/{att_id}.png"))
    .execute(pool)
    .await
    .unwrap();
}

/// Seed an op-log `add_attachment` record. `created_at` is bound as a raw
/// pre-formatted SQL literal fragment so callers can pass an RFC-3339
/// string literal (pre-0079, TEXT column) or an integer ms literal
/// (post-0079, INTEGER STRICT column).
async fn seed_add_attachment_op(
    pool: &SqlitePool,
    block_id: &str,
    att_id: &str,
    op_seq: i64,
    created_at_literal: &str,
) {
    let payload = format!(
        "{{\"attachment_id\":\"{att_id}\",\"block_id\":\"{block_id}\",\
             \"mime_type\":\"image/png\",\"filename\":\"pic.png\",\
             \"size_bytes\":123,\"fs_path\":\"attachments/{att_id}.png\"}}"
    );
    let sql = format!(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev376', {op_seq}, 'h', 'add_attachment', ?, {created_at_literal}, 'user')"
    );
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(payload)
        .execute(pool)
        .await
        .unwrap();
}

/// Seed before the FIRST blocks rebuild (0073) and migrate all the way to
/// head through BOTH rebuilds (0073 and 0080). Pins the #374 cascade:
/// the attachment is destroyed by the DROP, while the parent block and
/// the op-log record (the recovery source) both survive.
#[tokio::test]
async fn blocks_rebuild_cascade_deletes_attachment_but_keeps_recovery_source_376() {
    let (pool, _dir) = unmigrated_pool().await;
    // Bring the schema up to just before the first blocks rebuild.
    apply_migrations_through(&pool, 0, 72).await;
    seed_block_and_attachment(&pool, "BLK376A", "ATT376A").await;
    // At v72 op_log.created_at is still TEXT, so seed a valid RFC-3339
    // string; 0079's julianday backfill converts it cleanly and the row
    // survives to head.
    seed_add_attachment_op(&pool, "BLK376A", "ATT376A", 1, "'2025-08-15T12:00:00Z'").await;

    // Migrate through 0073, 0080, and the ms cutovers to head.
    apply_migrations_to_head(&pool, 72).await;

    // #374: the ON DELETE CASCADE child is destroyed by the blocks DROP.
    let att_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = 'ATT376A'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        att_count, 0,
        "the blocks rebuild's `DROP TABLE blocks` under FK=ON cascade-deletes the \
             attachment (the #374 data-loss class). If this ever becomes 1, the rebuild's \
             FK behaviour changed — re-evaluate against recover_derived_state_from_op_log"
    );

    // The parent block itself is copied through every rebuild — never lost.
    let blk_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'BLK376A'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        blk_count, 1,
        "the parent block must survive both blocks rebuilds (bulk-copy, not cascade)"
    );

    // The authoritative op-log record survives, so the #374 recovery can
    // restore the attachment at the next startup.
    let op_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE device_id = 'dev376' AND op_type = 'add_attachment'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        op_count, 1,
        "the op-log add_attachment record (the recovery source) must survive the rebuilds"
    );
}

/// Narrower variant: seed right before the SECOND blocks rebuild (0080)
/// so the attachment crosses only that DROP/RENAME. Guards the 0080
/// cascade independently of 0073, and confirms the recovery source
/// (op_log) survives that rebuild too.
#[tokio::test]
async fn blocks_0080_rebuild_cascade_deletes_attachment_376() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0079 is the last migration before the 0080 blocks rebuild.
    apply_migrations_through(&pool, 0, 79).await;
    seed_block_and_attachment(&pool, "BLK376B", "ATT376B").await;
    // At v79 op_log.created_at is already INTEGER STRICT (the 0079 cutover
    // ran), so seed an integer ms literal.
    seed_add_attachment_op(&pool, "BLK376B", "ATT376B", 1, "1755259200000").await;

    apply_migrations_to_head(&pool, 79).await;

    let att_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE id = 'ATT376B'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        att_count, 0,
        "the 0080 blocks rebuild cascade-deletes the attachment (#374 class)"
    );

    let op_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE device_id = 'dev376' AND op_type = 'add_attachment'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        op_count, 1,
        "the op-log recovery source must survive the 0080 rebuild"
    );
}

/// #1993 Phase 1 — seed pre-0094 attachments (two rows with identical
/// bytes/hash + one distinct), apply the 0094 migration, run the Rust blob
/// backfill, and assert: exactly ONE `attachment_blobs` row per distinct
/// hash, files preserved, and duplicate rows repointed at the canonical
/// blob file. Uses the seed-then-migrate harness so the real migration SQL
/// (table create + fs_path UNIQUE drop) runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_blobs_backfill_dedups_pre_0094_rows_1993() {
    let (pool, dir) = unmigrated_pool().await;
    // Migrate up to 0093 (content_hash column present, fs_path UNIQUE still
    // in force — so the duplicate-bytes rows must use DISTINCT fs_paths).
    apply_migrations_through(&pool, 0, 93).await;

    let app_data_dir = dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();

    let dup_bytes = b"identical bytes across two blocks".to_vec();
    let dup_hash = blake3::hash(&dup_bytes).to_hex().to_string();
    let solo_bytes = b"a different attachment entirely".to_vec();
    let solo_hash = blake3::hash(&solo_bytes).to_hex().to_string();

    // Three blocks, three files, three rows. Two rows share dup_hash.
    for (blk, att, path, bytes, hash) in [
        (
            "BLK1993A",
            "ATT1993A",
            "attachments/a.bin",
            &dup_bytes,
            &dup_hash,
        ),
        (
            "BLK1993B",
            "ATT1993B",
            "attachments/b.bin",
            &dup_bytes,
            &dup_hash,
        ),
        (
            "BLK1993C",
            "ATT1993C",
            "attachments/c.bin",
            &solo_bytes,
            &solo_hash,
        ),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) \
                 VALUES (?, 'page', 'seed', ?)",
        )
        .bind(blk)
        .bind(blk)
        .execute(&pool)
        .await
        .unwrap();
        std::fs::write(app_data_dir.join(path), bytes).unwrap();
        sqlx::query(
                "INSERT INTO attachments \
                 (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
                 VALUES (?, ?, 'application/zip', 'f.bin', ?, ?, 1735689600000, ?)",
            )
            .bind(att)
            .bind(blk)
            .bind(i64::try_from(bytes.len()).unwrap())
            .bind(path)
            .bind(hash)
            .execute(&pool)
            .await
            .unwrap();
    }

    // Apply 0094 (creates attachment_blobs, drops fs_path UNIQUE).
    apply_migrations_to_head(&pool, 93).await;

    // Run the Rust-side backfill (SQLite cannot hash; the migration only
    // creates the empty table).
    let report = crate::recovery::backfill_attachment_blobs(&pool, app_data_dir)
        .await
        .unwrap();
    assert_eq!(report.blobs_created, 2, "two distinct hashes → two blobs");
    assert_eq!(report.rows_repointed, 1, "the duplicate row is repointed");

    // Exactly one blob row per distinct hash.
    let blob_n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blob_n, 2);

    // The two duplicate rows now resolve to ONE canonical file.
    let pa: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1993A'")
        .fetch_one(&pool)
        .await
        .unwrap();
    let pb: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1993B'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pa, pb, "duplicate rows must share one canonical blob path");
    // Canonical file is preserved on disk.
    assert!(
        app_data_dir.join(&pa).exists(),
        "canonical blob file preserved"
    );
    // The solo attachment is unaffected.
    let pc: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = 'ATT1993C'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pc, "attachments/c.bin");
    assert!(app_data_dir.join(&pc).exists());
}

// ----------------------------------------------------------------------
// Issue #708 — the 0089 `spaces` registry + `blocks` rebuild.
//
// 0089 is the FIRST blocks rebuild after the #606 lesson (DROP TABLE
// blocks under foreign_keys=ON cascade-wipes children immediately —
// pinned by the #376 tests above), so these tests assert the new
// contract: the authoritative satellites `page_aliases` / `block_drafts`
// are PRESERVED across the rebuild, the registry is backfilled from
// `is_space = 'true'` property rows (live AND soft-deleted), valid
// memberships survive, and mis-stamped memberships (#612 class) are
// NULLed rather than aborting the migration.
// ----------------------------------------------------------------------

/// Assert the complete seeded 0089 contract at a particular migration
/// boundary so no later migration can accidentally repair a broken branch.
async fn assert_spaces_0089_fixture_state(pool: &SqlitePool, stage: &str) {
    let registered: Vec<String> = sqlx::query_scalar("SELECT id FROM spaces ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap();
    assert_eq!(
        registered,
        vec!["S1708".to_string(), "S2708".to_string()],
        "{stage}: registry must contain exactly the live and soft-deleted is_space blocks"
    );

    for (block_id, expected) in [
        ("P1708", Some("S1708")),
        ("C1708", Some("S1708")),
        ("P2708", None),
    ] {
        let actual: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
            .bind(block_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(
            actual.as_deref(),
            expected,
            "{stage}: membership result drifted for {block_id}"
        );
    }

    let alias: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM page_aliases WHERE page_id = 'P1708' AND alias = 'alias-708'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(alias, 1, "{stage}: page_aliases must survive (#606)");

    let draft: Option<(String, i64)> =
        sqlx::query_as("SELECT content, updated_at FROM block_drafts WHERE block_id = 'P1708'")
            .fetch_optional(pool)
            .await
            .unwrap();
    assert_eq!(
        draft,
        Some(("draft content 606".to_string(), 1755259200000)),
        "{stage}: block_drafts must survive byte-for-byte (#606)"
    );

    let scratch: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE name LIKE '\\_preserve\\_%' ESCAPE '\\' \
             OR name = '_spaces_backfill'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(scratch, 0, "{stage}: 0089 must drop its scratch tables");
}

/// Seed a representative pre-0089 (v88) database and migrate to head.
#[tokio::test]
async fn spaces_0089_backfill_preserves_satellites_and_repairs_orphans_708() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 88).await;

    // Two space blocks: S1 live, S2 soft-deleted (#681 shape) — both
    // flagged `is_space = 'true'`.
    for (id, deleted) in [("S1708", "NULL"), ("S2708", "1700000000000")] {
        let sql = format!(
            "INSERT INTO blocks (id, block_type, content, page_id, deleted_at) \
                 VALUES (?, 'page', 'Space', ?, {deleted})"
        );
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(id)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
                 VALUES (?, 'is_space', 'true')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    // P1: page legitimately in S1 (+ a content child, fan-out shape).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES ('P1708', 'page', 'Page', 'P1708', 'S1708')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id) \
             VALUES ('C1708', 'content', 'c', 'P1708', 'P1708', 'S1708')",
    )
    .execute(&pool)
    .await
    .unwrap();
    // P2: mis-stamped membership (#612 class) — `space_id` points at
    // P1, a block that is NOT a space. Legal under the pre-0089
    // `REFERENCES blocks(id)`.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES ('P2708', 'page', 'Page', 'P2708', 'P1708')",
    )
    .execute(&pool)
    .await
    .unwrap();

    // The #606 satellites — authoritative, NOT op-log-recoverable.
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES ('P1708', 'alias-708')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO block_drafts (block_id, content, updated_at) \
             VALUES ('P1708', 'draft content 606', 1755259200000)",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Assert at the exact 0088 → 0089 boundary first. Jumping straight to
    // head would let a later trigger/property migration accidentally heal a
    // registry row that 0089 itself failed to preserve.
    apply_migrations_through(&pool, 88, 89).await;
    assert_spaces_0089_fixture_state(&pool, "immediately after 0089").await;

    // Then prove later migrations do not regress the state.
    apply_migrations_to_head(&pool, 89).await;
    assert_spaces_0089_fixture_state(&pool, "at migration head").await;
}

/// Fresh-DB (head) contract: the `spaces_register_is_space` trigger
/// registers a block the moment its `is_space = 'true'` property row
/// lands, and the rebuilt FK rejects stamping `blocks.space_id` with
/// anything that is not registered — the #612 bug class made
/// unrepresentable.
#[tokio::test]
async fn spaces_0089_trigger_registers_and_fk_rejects_non_spaces_708() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_to_head(&pool, 0).await;

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES ('SREG708', 'page', 'Space', 'SREG708')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES ('PREG708', 'page', 'Page', 'PREG708')",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Not yet registered → stamping the FK fails for BOTH a plain block
    // and the not-yet-flagged space block.
    for target in ["PREG708", "SREG708"] {
        let res = sqlx::query("UPDATE blocks SET space_id = ? WHERE id = 'PREG708'")
            .bind(target)
            .execute(&pool)
            .await;
        assert!(
            res.is_err(),
            "space_id = '{target}' must violate the spaces(id) FK before registration"
        );
    }

    // Flag it — the trigger registers it.
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES ('SREG708', 'is_space', 'true')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let registered: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spaces WHERE id = 'SREG708'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        registered, 1,
        "is_space INSERT must register the block via the 0089 trigger"
    );

    // Now the stamp succeeds.
    sqlx::query("UPDATE blocks SET space_id = 'SREG708' WHERE id = 'PREG708'")
        .execute(&pool)
        .await
        .expect("registered space must be a valid space_id FK target");

    // Re-flagging is idempotent (INSERT OR REPLACE shape re-fires the
    // trigger; INSERT OR IGNORE absorbs it).
    sqlx::query(
        "INSERT OR REPLACE INTO block_properties (block_id, key, value_text) \
             VALUES ('SREG708', 'is_space', 'true')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let still_one: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spaces WHERE id = 'SREG708'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(still_one, 1, "re-flagging must not duplicate registry rows");

    // Purging the space block cascades the registry row away and
    // SET-NULLs the surviving membership (graceful degrade; the boot
    // backfill reassigns).
    sqlx::query("DELETE FROM blocks WHERE id = 'SREG708'")
        .execute(&pool)
        .await
        .unwrap();
    let gone: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spaces WHERE id = 'SREG708'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(gone, 0, "purging the block must cascade the registry row");
    let nulled: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'PREG708'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        nulled, None,
        "ON DELETE SET NULL must clear surviving memberships on space purge"
    );
}

// ----------------------------------------------------------------------
// Deliverable 3: ms-conversion preservation on real seeded data.
//
// Seed legacy TEXT timestamps into `op_log.created_at` just before its
// ms-backfill migration (0079), migrate to head, and assert each INTEGER
// ms value equals the chrono expectation. op_log.created_at is NOT NULL,
// so we exercise the valid `...Z`, `+00:00`, sub-second, and space forms
// here; NULL handling is pinned by Deliverable 1's formula test and by
// the blocks.deleted_at nullable path below.
// ----------------------------------------------------------------------

/// Insert one op_log row with a legacy RFC-3339 `created_at` string at
/// the pre-0079 schema. (device_id, seq) is the PK; op_log at this point
/// has columns through 0064's `attachment_id`.
async fn seed_op_log_row(pool: &SqlitePool, seq: i64, created_at: &str) {
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, hash, op_type, payload, created_at, origin) \
             VALUES ('dev376', ?, 'h', 'create', '{}', ?, 'user')",
    )
    .bind(seq)
    .bind(created_at)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn op_log_created_at_ms_backfill_preserves_instants_376() {
    use chrono::DateTime;

    let (pool, _dir) = unmigrated_pool().await;
    // 0078 is the last migration before op_log's ms cutover (0079).
    apply_migrations_through(&pool, 0, 78).await;

    // seq -> legacy RFC-3339 string. All representative forms.
    let rows = [
        (1_i64, "2025-08-15T12:00:00Z"),
        (2, "2025-08-15T12:00:00+00:00"),
        (3, "2025-08-15T12:00:00.123Z"),
        (4, "2025-08-15 12:00:00"),
    ];
    for (seq, ts) in rows {
        seed_op_log_row(&pool, seq, ts).await;
    }

    apply_migrations_to_head(&pool, 78).await;

    // Every seeded row must survive the rebuild (no row loss), and its
    // created_at must now be the chrono-computed ms instant.
    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = 'dev376'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        surviving, 4,
        "all seeded op_log rows must survive the 0079 rebuild"
    );

    for (seq, ts) in rows {
        // chrono parse_from_rfc3339 needs a 'T'; normalise the space form.
        let normalized = ts.replacen(' ', "T", 1);
        let normalized = if normalized.ends_with('Z')
            || normalized.contains('+')
            || normalized.matches('-').count() > 2
        {
            normalized
        } else {
            format!("{normalized}Z")
        };
        let expected = DateTime::parse_from_rfc3339(&normalized)
            .unwrap_or_else(|e| panic!("chrono should parse {normalized}: {e}"))
            .timestamp_millis();
        let got: i64 = sqlx::query_scalar(
            "SELECT created_at FROM op_log WHERE device_id = 'dev376' AND seq = ?",
        )
        .bind(seq)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            got, expected,
            "op_log seq {seq} ({ts}) must backfill to chrono's {expected} ms"
        );
    }
}

/// blocks.deleted_at ms cutover (0080) on the NULLABLE column: a live
/// block (NULL deleted_at) must stay NULL, and a soft-deleted block's
/// RFC-3339 string must convert to the chrono ms instant. Seeded just
/// before 0080 (after 0079), migrated to head.
#[tokio::test]
async fn blocks_deleted_at_ms_backfill_handles_null_and_value_376() {
    use chrono::DateTime;

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 79).await;

    // Live block: deleted_at NULL.
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('LIVE376', 'content', 'x')")
        .execute(&pool)
        .await
        .unwrap();
    // Soft-deleted block: legacy RFC-3339 deleted_at string.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, deleted_at) \
             VALUES ('DEL376', 'content', 'y', '2025-08-15T12:00:00.123Z')",
    )
    .execute(&pool)
    .await
    .unwrap();

    apply_migrations_to_head(&pool, 79).await;

    let live: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = 'LIVE376'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        live, None,
        "a live block's NULL deleted_at must stay NULL through 0080"
    );

    let expected = DateTime::parse_from_rfc3339("2025-08-15T12:00:00.123Z")
        .unwrap()
        .timestamp_millis();
    let del: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = 'DEL376'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        del,
        Some(expected),
        "a soft-deleted block's RFC-3339 deleted_at must backfill to chrono's {expected} ms"
    );
}

// ======================================================================
// Issue #606 — blocks rebuilds cascade-wipe AUTHORITATIVE satellites.
//
// `page_aliases.page_id` (0061) and `block_drafts.block_id` (0038) carry
// `REFERENCES blocks(id) ON DELETE CASCADE`. NEITHER re-materializes at
// boot (nor, since #616, do attachments / properties / tags):
// page_aliases is an engine projection only disaster recovery reprojects
// (it had no op_log entries before #5387) and block_drafts is
// device-local. So the `DROP TABLE blocks` in each shipped rebuild
// (0073, 0080, 0085) permanently destroyed both tables for upgrading
// users — the cascade fires as part of the DROP itself, inside the
// migration transaction (see the #376 section above). 0085's header
// comment claiming the rebuild is safe for referencing FK rows is FALSE
// for cascade children; migrations are append-only so the correction
// lives in migrations/AGENTS.md §Table-rebuild and in these tests.
//
// Forward-looking contract pinned here:
//   * tripwire — 0085 (the last shipped rebuild) does wipe both tables
//     (documents the real shipped behaviour; if it ever "heals", the
//     harness drifted);
//   * drift guard — the detector below scans EVERY migration's SQL for a
//     `DROP TABLE blocks` statement, asserts the known-wiping set is
//     exactly {0073, 0080, 0085}, explicitly pins the 0089 registry
//     introduction, and for every post-0089 rebuild seeds aliases, drafts,
//     a trigger-registered space, and a member mapping. Every dimension must
//     survive both the rebuild boundary and migration to head;
//   * end-to-end — rows seeded right after 0085 must survive every
//     later migration to head.
// ======================================================================

/// The last shipped blocks rebuild that cascade-wiped the authoritative
/// satellites. Rebuilds with a version above this MUST preserve them.
/// Do NOT bump this constant to silence a failing drift test — fix the
/// new rebuild migration to copy the satellites aside instead.
const LAST_WIPING_BLOCKS_REBUILD: i64 = 85;

/// 0089 introduces the spaces registry while rebuilding blocks. It has a
/// dedicated 0088→0089 regression above because a post-0089 registry fixture
/// cannot be seeded before the table exists.
const SPACES_REGISTRY_BLOCKS_REBUILD: i64 = 89;

/// Every shipped blocks rebuild that destroyed page_aliases +
/// block_drafts (damage is unrecoverable; list is closed).
const KNOWN_WIPING_BLOCKS_REBUILDS: [i64; 3] = [73, 80, 85];

/// True if `sql` contains a `DROP TABLE [IF EXISTS] blocks` STATEMENT
/// (line comments stripped, whitespace collapsed, case-insensitive,
/// `blocks` matched as a whole identifier).
///
/// Known bounded gaps (deliberate; matching repo SQL style is enough):
/// a quoted (`"blocks"`) or schema-qualified (`main.blocks`) drop, a
/// rename-first rebuild (`ALTER TABLE blocks RENAME TO _old_blocks` —
/// which ALSO re-points child FKs at the renamed table before dropping
/// it), or a `--` inside a string literal earlier on the same line all
/// evade this detector. None void the protection: any future migration
/// that wipes the legacy satellites — however it spells the drop — still
/// fails `page_aliases_and_block_drafts_survive_migrations_after_0085_606`,
/// which seeds at 0085 and asserts survival to head. Missing a detection
/// here only costs the per-rebuild diagnostic precision of the loop in
/// `future_blocks_rebuild_migrations_must_preserve_authoritative_state_606`.
fn sql_drops_blocks_table(sql: &str) -> bool {
    let stripped = sql
        .lines()
        .map(|l| l.split("--").next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase();
    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let collapsed = collapsed.replace("DROP TABLE IF EXISTS ", "DROP TABLE ");
    let needle = "DROP TABLE BLOCKS";
    let mut rest = collapsed.as_str();
    while let Some((_, after)) = rest.split_once(needle) {
        match after.bytes().next() {
            None => return true,
            Some(c) if !c.is_ascii_alphanumeric() && c != b'_' => return true,
            _ => rest = after,
        }
    }
    false
}

#[test]
fn sql_drops_blocks_table_skips_a_longer_name_to_find_the_real_drop() {
    let sql = "INSERT INTO t VALUES ('日本é'); DROP TABLE blocks_old; DROP TABLE blocks;";
    assert!(sql_drops_blocks_table(sql));
    assert!(!sql_drops_blocks_table(
        "UPDATE t SET v = 'é'; DROP TABLE blocks_old; -- DROP TABLE blocks"
    ));
}

/// Sorted versions of every UP migration, and the subset whose SQL drops
/// the `blocks` table (i.e. rebuild-style migrations).
fn up_migration_versions() -> (Vec<i64>, Vec<i64>) {
    let migrator = sqlx::migrate!("./migrations");
    let mut all: Vec<(i64, bool)> = migrator
        .iter()
        .filter(|m| m.migration_type.is_up_migration())
        .map(|m| (m.version, sql_drops_blocks_table(m.sql.as_str())))
        .collect();
    all.sort_by_key(|(version, _)| *version);
    let versions: Vec<i64> = all.iter().map(|(v, _)| *v).collect();
    let rebuilds: Vec<i64> = all
        .iter()
        .filter(|(_, drops)| *drops)
        .map(|(v, _)| *v)
        .collect();
    (versions, rebuilds)
}

/// Seed one page block plus the two authoritative satellites: a
/// page_aliases row and a block_drafts row. Valid for any schema version
/// of 0084 or newer (post-0082, block_drafts.updated_at is INTEGER ms;
/// post-0073, the page_id_self_for_pages CHECK requires page_id = id for
/// pages).
async fn seed_legacy_page_with_alias_and_draft(pool: &SqlitePool, block_id: &str, alias: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES (?, 'page', 'seeded page 606', ?)",
    )
    .bind(block_id)
    .bind(block_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
        .bind(block_id)
        .bind(alias)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO block_drafts (block_id, content, updated_at) \
             VALUES (?, 'draft content 606', 1755259200000)",
    )
    .bind(block_id)
    .execute(pool)
    .await
    .unwrap();
}

/// Count the seeded alias / draft rows for `block_id` after migrating.
async fn legacy_satellite_counts(pool: &SqlitePool, block_id: &str) -> (i64, i64) {
    let aliases: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM page_aliases WHERE page_id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap();
    let drafts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_drafts WHERE block_id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap();
    (aliases, drafts)
}

/// Seed the complete authoritative-state fixture. Its registry and membership
/// halves are available from 0089, but the fixture as a whole requires **0092**:
/// it binds `block_drafts.draft_anchor_seq`/`draft_anchor_device`, which 0092
/// adds (#3438 — this said "available after 0089", which is the wrong boundary).
/// Register through the canonical `is_space` property trigger and assert the
/// precondition before stamping the member. It also gives the member one row
/// in every other child the rebuild must restore (attachments, page_opens,
/// sync_deferred_purges, block_tags) — `child_rows_606` reads them back.
async fn seed_registered_space_with_member_and_satellites(
    pool: &SqlitePool,
    space_id: &str,
    member_id: &str,
    alias: &str,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES (?, 'page', 'space owner 606', ?)",
    )
    .bind(space_id)
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES (?, 'is_space', 'true')",
    )
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    let registered: Vec<String> = sqlx::query_scalar("SELECT id FROM spaces ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap();
    assert_eq!(
        registered,
        vec![space_id.to_string()],
        "fixture precondition: is_space trigger must create exactly the owner registry row"
    );
    let property: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties \
             WHERE block_id = ? AND key = 'is_space' AND value_text = 'true'",
    )
    .bind(space_id)
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        property, 1,
        "fixture precondition: canonical is_space property"
    );
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?, 'page', 'space member 606', ?, ?)",
    )
    .bind(member_id)
    .bind(member_id)
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
        .bind(member_id)
        .bind(alias)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        // NON-DEFAULT anchor values on purpose (#3271). `draft_anchor_seq`
        // defaults to 0 and `draft_anchor_device` to NULL, so seeding the
        // defaults would let a rebuild that snapshots or restores only
        // (block_id, content, updated_at) reproduce them by accident and pass.
        // With 4242/'DEV606ANCHOR' seeded, any column-dropping snapshot OR
        // restore reddens this test as well as the source guard.
        "INSERT INTO block_drafts \
             (block_id, content, updated_at, draft_anchor_seq, draft_anchor_device) \
             VALUES (?, 'draft content 606', 1755259200000, 4242, 'DEV606ANCHOR')",
    )
    .bind(member_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO attachments \
             (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES ('ATT606', ?, 'text/plain', 'a.txt', 1, 'attachments/ATT606.txt', 1755259200000)",
    )
    .bind(member_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_opens (page_id, opened_ms) VALUES (?, 1755259200000)")
        .bind(member_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO sync_deferred_purges (block_id) VALUES (?)")
        .bind(member_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(member_id)
        .bind(space_id)
        .execute(pool)
        .await
        .unwrap();
}

/// The seeded rows of the children a post-0089 rebuild restores, in the order
/// is_space property, attachment, page open, deferred purge, tag.
async fn child_rows_606(pool: &SqlitePool, space_id: &str, member_id: &str) -> [i64; 5] {
    let (property, attachment, open, purge, tag): (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT \
             (SELECT COUNT(*) FROM block_properties \
               WHERE block_id = ?1 AND key = 'is_space' AND value_text = 'true'), \
             (SELECT COUNT(*) FROM attachments \
               WHERE block_id = ?2 AND fs_path = 'attachments/ATT606.txt'), \
             (SELECT COUNT(*) FROM page_opens \
               WHERE page_id = ?2 AND opened_ms = 1755259200000), \
             (SELECT COUNT(*) FROM sync_deferred_purges WHERE block_id = ?2), \
             (SELECT COUNT(*) FROM block_tags WHERE block_id = ?2 AND tag_id = ?1)",
    )
    .bind(space_id)
    .bind(member_id)
    .fetch_one(pool)
    .await
    .unwrap();
    [property, attachment, open, purge, tag]
}

/// Assert exact registry ownership, member linkage, and satellite payload.
async fn assert_registered_space_state(
    pool: &SqlitePool,
    space_id: &str,
    member_id: &str,
    alias: &str,
    stage: &str,
) {
    let registered: Vec<String> = sqlx::query_scalar("SELECT id FROM spaces ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap();
    assert_eq!(
        registered,
        vec![space_id.to_string()],
        "{stage}: the registry must contain exactly the seeded owner"
    );

    let owner_membership: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
            .bind(space_id)
            .fetch_one(pool)
            .await
            .unwrap();
    assert_eq!(
        owner_membership, None,
        "{stage}: the membership repair must not stamp the owner block"
    );

    let membership: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(member_id)
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(
        membership.as_deref(),
        Some(space_id),
        "{stage}: the exact member → owner space_id must survive"
    );

    let preserved_alias: Option<String> =
        sqlx::query_scalar("SELECT alias FROM page_aliases WHERE page_id = ?")
            .bind(member_id)
            .fetch_optional(pool)
            .await
            .unwrap();
    assert_eq!(
        preserved_alias.as_deref(),
        Some(alias),
        "{stage}: the exact page alias must survive"
    );

    // The anchor columns (0092) are read back too: a rebuild whose scratch
    // snapshot or whose restore projection drops them silently resets every
    // draft to seq 0 / device NULL, which recovery reads as "no local op
    // preceded this draft" — the #3271 loss class, invisible if this only
    // asserted (content, updated_at).
    let draft: Option<(String, i64, i64, Option<String>)> = sqlx::query_as(
        "SELECT content, updated_at, draft_anchor_seq, draft_anchor_device \
             FROM block_drafts WHERE block_id = ?",
    )
    .bind(member_id)
    .fetch_optional(pool)
    .await
    .unwrap();
    assert_eq!(
        draft,
        Some((
            "draft content 606".to_string(),
            1755259200000,
            4242,
            Some("DEV606ANCHOR".to_string())
        )),
        "{stage}: the exact draft payload, anchor seq, and anchor device must survive"
    );

    assert_eq!(
        child_rows_606(pool, space_id, member_id).await,
        [1, 1, 1, 1, 1],
        "{stage}: the is_space property, attachment, page open, deferred purge and tag must survive"
    );
}

/// Tripwire pinning what actually shipped: rows seeded just before the
/// 0085 blocks rebuild are cascade-wiped by its `DROP TABLE blocks`
/// (contradicting 0085's own safety header), while the parent block
/// survives via the bulk copy. The damage class is permanent — neither
/// table re-materializes from the op log.
#[tokio::test]
async fn blocks_0085_rebuild_cascade_wipes_page_aliases_and_drafts_606() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0084 is the last migration before the 0085 blocks rebuild.
    apply_migrations_through(&pool, 0, 84).await;
    seed_legacy_page_with_alias_and_draft(&pool, "BLK606A", "alias-606-a").await;

    apply_migrations_to_head(&pool, 84).await;

    let (aliases, drafts) = legacy_satellite_counts(&pool, "BLK606A").await;
    assert_eq!(
        (aliases, drafts),
        (0, 0),
        "the 0085 blocks rebuild's DROP TABLE cascade-wipes page_aliases and \
             block_drafts (the shipped #606 data loss; 0085's safety header is false). \
             If either count is now 1, the rebuild's FK behaviour changed — update \
             migrations/AGENTS.md §Table-rebuild and this tripwire together"
    );

    let blk: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'BLK606A'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blk, 1, "the parent block survives the rebuild's bulk copy");
}

/// End-to-end forward pin: page_aliases + block_drafts rows seeded right
/// AFTER the last wiping rebuild (0085) must survive every remaining
/// migration to head. Any future migration that loses them — rebuild or
/// otherwise — fails here.
#[tokio::test]
async fn page_aliases_and_block_drafts_survive_migrations_after_0085_606() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, LAST_WIPING_BLOCKS_REBUILD).await;
    seed_legacy_page_with_alias_and_draft(&pool, "BLK606B", "alias-606-b").await;

    apply_migrations_to_head(&pool, LAST_WIPING_BLOCKS_REBUILD).await;

    let (aliases, drafts) = legacy_satellite_counts(&pool, "BLK606B").await;
    assert_eq!(
        (aliases, drafts),
        (1, 1),
        "page_aliases and block_drafts are AUTHORITATIVE (no boot recovery; \
             #606) and must survive every migration after 0085. A future blocks \
             rebuild must copy them aside before DROP TABLE blocks and restore them \
             after the rename — see migrations/AGENTS.md §Table-rebuild"
    );
    let draft_content: String =
        sqlx::query_scalar("SELECT content FROM block_drafts WHERE block_id = 'BLK606B'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(draft_content, "draft content 606");
}

/// Drift guard over the migration SOURCE: detect every rebuild-style
/// migration (a `DROP TABLE blocks` statement), pin the known-wiping set
/// and the 0089 registry introduction, then run every post-0089 rebuild
/// against a canonical registry/member fixture. State is asserted immediately
/// after that rebuild and again at head so later migrations cannot mask it.
#[tokio::test]
async fn future_blocks_rebuild_migrations_must_preserve_authoritative_state_606() {
    let (versions, rebuilds) = up_migration_versions();

    // Detector meta-check: the shipped wiping rebuilds must be found
    // exactly. If this fails, the detector regressed (false negatives
    // would silently void the loop below).
    let known: Vec<i64> = rebuilds
        .iter()
        .copied()
        .filter(|v| *v <= LAST_WIPING_BLOCKS_REBUILD)
        .collect();
    assert_eq!(
        known,
        KNOWN_WIPING_BLOCKS_REBUILDS.to_vec(),
        "rebuild detector drifted: it must find exactly the shipped blocks \
             rebuilds 0073/0080/0085 (and never miss one)"
    );
    assert!(
        rebuilds.contains(&SPACES_REGISTRY_BLOCKS_REBUILD),
        "rebuild detector must include 0089, whose dedicated 0088→0089 test \
             pins the initial spaces backfill and membership preservation"
    );

    // Every post-0089 rebuild must preserve all authoritative state. Its
    // restore of the canonical property re-fires the is_space trigger, which
    // would heal a missing registry restore here; `migrations-rebuild-cascade`
    // is what rejects that omission.
    for rebuild in rebuilds
        .iter()
        .copied()
        .filter(|v| *v > SPACES_REGISTRY_BLOCKS_REBUILD)
    {
        let before = versions
            .iter()
            .copied()
            .filter(|v| *v < rebuild)
            .max()
            .expect("a rebuild migration always has a predecessor");
        let (pool, _dir) = unmigrated_pool().await;
        apply_migrations_through(&pool, 0, before).await;
        seed_registered_space_with_member_and_satellites(
            &pool,
            "SPACE606C",
            "BLK606C",
            "alias-606-c",
        )
        .await;
        assert_registered_space_state(
            &pool,
            "SPACE606C",
            "BLK606C",
            "alias-606-c",
            &format!("before blocks rebuild {rebuild}"),
        )
        .await;

        apply_migrations_through(&pool, before, rebuild).await;
        assert_registered_space_state(
            &pool,
            "SPACE606C",
            "BLK606C",
            "alias-606-c",
            &format!("immediately after blocks rebuild {rebuild}"),
        )
        .await;

        apply_migrations_to_head(&pool, rebuild).await;
        assert_registered_space_state(
            &pool,
            "SPACE606C",
            "BLK606C",
            "alias-606-c",
            &format!("at head after blocks rebuild {rebuild}"),
        )
        .await;
    }
}

/// Running the production migrator a second time against an
/// already-at-head database must be a clean no-op: a repeated init
/// (a second boot, a reconnect, a redundant `run_migrations` call) must
/// not re-apply migrations or duplicate `_sqlx_migrations` rows. sqlx
/// tracks applied versions in `_sqlx_migrations` and skips them, so the
/// second `.run()` returns `Ok` and the row count is unchanged.
#[tokio::test]
async fn migrator_run_twice_is_idempotent_noop() {
    let (pool, _dir) = unmigrated_pool().await;

    sqlx::migrate!("./migrations").run(&pool).await.unwrap();

    let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    let expected =
        i64::try_from(up_migration_versions().0.len()).expect("migration count fits in i64");
    assert_eq!(
        applied, expected,
        "every up-migration must record exactly one _sqlx_migrations row"
    );

    // Second run against the head database: must succeed and change nothing.
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();

    let applied_again: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        applied_again, applied,
        "re-running the migrator at head must be a no-op: it must not \
             re-apply migrations or duplicate _sqlx_migrations rows"
    );
}

/// Version-numbering guard over the migration source: the up-migration
/// versions must be strictly increasing (proving uniqueness) and
/// contiguous from 1..=N (no gaps, no duplicates, no misnumbering). This
/// fails CI fast the moment someone adds a migration with a duplicate,
/// gapped, or out-of-order version number.
#[tokio::test]
async fn migration_versions_are_contiguous_and_unique() {
    let (versions, _) = up_migration_versions();

    // Strictly increasing => unique and sorted.
    for pair in versions.windows(2) {
        assert!(
            pair[1] > pair[0],
            "migration versions must be strictly increasing (unique), \
                 found {} not greater than {}",
            pair[1],
            pair[0]
        );
    }

    // Contiguous 1..=N: no gaps or misnumbered versions.
    let n = i64::try_from(versions.len()).expect("migration count fits in i64");
    let expected: Vec<i64> = (1..=n).collect();
    assert_eq!(
        versions, expected,
        "migration versions must be contiguous 1..=N with no gaps; if an \
             intentional gap is introduced, update this guard and document the \
             deliberate gap"
    );
}

/// Executable pin of migrations/AGENTS.md §Table-rebuild: run the full
/// copy-aside / empty-registry / swap / restore SQL as a synthetic future
/// rebuild against HEAD, inside one transaction exactly as sqlx wraps a
/// migration. The post-0089 drift loop above currently has no real rebuild
/// to exercise, so this test keeps the documented recipe executable.
#[tokio::test]
async fn agents_md_table_rebuild_recipe_preserves_authoritative_state_606() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_to_head(&pool, 0).await;
    seed_registered_space_with_member_and_satellites(&pool, "SPACE606D", "BLK606D", "alias-606-d")
        .await;
    assert_registered_space_state(
        &pool,
        "SPACE606D",
        "BLK606D",
        "alias-606-d",
        "before the documented synthetic rebuild",
    )
    .await;

    // Recreate `blocks` verbatim from whatever schema HEAD currently has
    // (so this test never drifts from the real schema), then run the
    // recipe. The DDL must be FULLY redirected to `_new_blocks` — table
    // name AND self-FKs — mirroring 0085's `REFERENCES _new_blocks(id)`
    // pattern: a self-FK left pointing at the OLD `blocks` makes the
    // later `DROP TABLE blocks` abort with `FOREIGN KEY constraint
    // failed` (the copied rows still reference it; the implicit-DELETE
    // check lands at the end of the DROP statement, tx or not). The
    // stored DDL mixes quoted self-FKs (`REFERENCES "blocks"(id)`,
    // rewritten by 0085's RENAME) and unquoted ones (0086's
    // `ADD COLUMN space_id TEXT REFERENCES blocks(id)`).
    let create_blocks: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'blocks'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let create_new_blocks = create_blocks
        .replace("\"blocks\"", "_new_blocks")
        .replace("REFERENCES blocks(", "REFERENCES _new_blocks(")
        .replace("CREATE TABLE blocks", "CREATE TABLE _new_blocks");
    assert!(
        create_new_blocks.starts_with("CREATE TABLE _new_blocks"),
        "blocks DDL rewrite drifted; stored DDL was: {create_blocks}"
    );
    assert!(
        !create_new_blocks.contains("REFERENCES blocks")
            && !create_new_blocks.contains("REFERENCES \"blocks\""),
        "a self-FK still points at the old blocks table — the synthetic \
             rebuild's DROP would abort. Stored DDL was: {create_blocks}"
    );

    let recipe = format!(
        "PRAGMA defer_foreign_keys = ON;\n\
             -- 1. Snapshot every authoritative row and membership.\n\
             CREATE TEMP TABLE _keep_page_aliases AS SELECT * FROM page_aliases;\n\
             CREATE TEMP TABLE _keep_block_drafts AS SELECT * FROM block_drafts;\n\
             CREATE TEMP TABLE _keep_attachments AS SELECT * FROM attachments;\n\
             CREATE TEMP TABLE _keep_page_opens AS SELECT * FROM page_opens;\n\
             CREATE TEMP TABLE _keep_sync_deferred_purges AS SELECT * FROM sync_deferred_purges;\n\
             CREATE TEMP TABLE _keep_block_properties AS SELECT * FROM block_properties;\n\
             CREATE TEMP TABLE _keep_block_tags AS SELECT * FROM block_tags;\n\
             CREATE TEMP TABLE _keep_spaces AS SELECT * FROM spaces;\n\
             CREATE TEMP TABLE _keep_block_spaces AS\n\
                 SELECT id AS block_id, space_id FROM blocks WHERE space_id IS NOT NULL;\n\
             -- 2. Empty the registry first. SET NULL fires immediately, but\n\
             --    the member map above retains every assignment.\n\
             DELETE FROM spaces;\n\
             -- 3. Copy the now-space-less rows and swap the table while the\n\
             --    live registry remains empty.\n\
             {create_new_blocks};\n\
             INSERT INTO _new_blocks SELECT * FROM blocks;\n\
             DROP TABLE blocks;\n\
             ALTER TABLE _new_blocks RENAME TO blocks;\n\
             -- 4. Restore owners before member FKs, then the CASCADE children.\n\
             INSERT INTO spaces SELECT * FROM _keep_spaces;\n\
             UPDATE blocks\n\
                SET space_id = (SELECT space_id FROM _keep_block_spaces\n\
                                 WHERE block_id = blocks.id)\n\
              WHERE id IN (SELECT block_id FROM _keep_block_spaces);\n\
             INSERT INTO page_aliases SELECT * FROM _keep_page_aliases;\n\
             INSERT INTO block_drafts SELECT * FROM _keep_block_drafts;\n\
             INSERT INTO attachments SELECT * FROM _keep_attachments;\n\
             INSERT INTO page_opens SELECT * FROM _keep_page_opens;\n\
             INSERT INTO sync_deferred_purges SELECT * FROM _keep_sync_deferred_purges;\n\
             INSERT INTO block_properties SELECT * FROM _keep_block_properties;\n\
             INSERT INTO block_tags SELECT * FROM _keep_block_tags;\n\
             DROP TABLE _keep_page_aliases;\n\
             DROP TABLE _keep_block_drafts;\n\
             DROP TABLE _keep_attachments;\n\
             DROP TABLE _keep_page_opens;\n\
             DROP TABLE _keep_sync_deferred_purges;\n\
             DROP TABLE _keep_block_properties;\n\
             DROP TABLE _keep_block_tags;\n\
             DROP TABLE _keep_spaces;\n\
             DROP TABLE _keep_block_spaces;"
    );
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(recipe))
        .execute(&mut *tx)
        .await
        .expect("the AGENTS.md §Table-rebuild recipe must apply cleanly in one tx");
    tx.commit().await.unwrap();

    assert_registered_space_state(
        &pool,
        "SPACE606D",
        "BLK606D",
        "alias-606-d",
        "after the documented synthetic rebuild",
    )
    .await;
    let scratch: i64 =
        // `ESCAPE '\'` so the leading `_` is a literal underscore, not a
        // LIKE single-character wildcard (matching the 0089 scratch check).
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_temp_master WHERE name LIKE '\\_keep\\_%' ESCAPE '\\'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(scratch, 0, "the recipe must remove every scratch table");
    let foreign_key_violations: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        foreign_key_violations, 0,
        "the recipe must leave every foreign key valid"
    );
}

// ----------------------------------------------------------------------
// #3226 — migration 0106 against a POPULATED `loro_sync_inbox`.
//
// Every other test in this file reaches 0106 through `sqlx::migrate!` on an
// EMPTY database, which only proves the DDL parses. The claim 0106 actually
// makes is about existing data: `ADD COLUMN unresolved_boots INTEGER NOT NULL
// DEFAULT 0` must backfill a live write-ahead slot as "never yet retried"
// (the conservative direction — an already-stuck slot gets the FULL boot
// budget from here, it does not start part-way through one), and it must not
// disturb the blob bytes that are, by #535, that slot's only durable copy.
// Uses the seed-then-migrate harness so the REAL migration SQL runs.
// ----------------------------------------------------------------------

/// #3226 / #535: a `loro_sync_inbox` row seeded before 0106 survives the
/// migration byte-for-byte and backfills to `unresolved_boots = 0`.
#[tokio::test]
async fn loro_sync_inbox_rows_survive_0106_with_a_full_boot_budget_3226() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0105 is the last migration before the quarantine schema (0106).
    apply_migrations_through(&pool, 0, 105).await;

    // A payload with structure, so a truncating/re-encoding migration bug
    // would show rather than passing a mere length check.
    let payload: Vec<u8> = (0u8..=255).cycle().take(3_000).collect();
    let created_at: i64 = 1_700_000_000_000;
    sqlx::query(
        "INSERT INTO loro_sync_inbox (space_id, bytes, purged_ids, created_at) \
         VALUES ('01HZ00000000000000000000SP', ?, ?, ?)",
    )
    .bind(&payload[..])
    .bind(Option::<String>::None)
    .bind(created_at)
    .execute(&pool)
    .await
    .expect("seed a pre-0106 write-ahead slot");

    apply_migrations_to_head(&pool, 105).await;

    let boots: i64 = sqlx::query_scalar(
        "SELECT unresolved_boots FROM loro_sync_inbox \
         WHERE space_id = '01HZ00000000000000000000SP'",
    )
    .fetch_one(&pool)
    .await
    .expect("the seeded slot must survive 0106");
    let admitted: i64 = sqlx::query_scalar(
        "SELECT created_at FROM loro_sync_inbox \
         WHERE space_id = '01HZ00000000000000000000SP'",
    )
    .fetch_one(&pool)
    .await
    .expect("created_at");
    assert_eq!(
        boots, 0,
        "#3226: a pre-existing slot must backfill as 'never yet retried' (0), \
         so it gets the FULL boot budget rather than starting part-way through it"
    );
    assert_eq!(
        admitted, created_at,
        "0106 must not disturb the slot's admission timestamp — it is copied \
         verbatim into `loro_sync_quarantine.first_seen_at_ms` on a move"
    );

    let bytes: Vec<u8> = sqlx::query_scalar(
        "SELECT bytes FROM loro_sync_inbox WHERE space_id = '01HZ00000000000000000000SP'",
    )
    .fetch_one(&pool)
    .await
    .expect("bytes");
    assert_eq!(
        bytes, payload,
        "#535: the slot's blob is its only durable copy — an ADD COLUMN must \
         not touch a byte of it"
    );

    // …and the new side table exists and is empty: 0106 quarantines nothing on
    // its own, it only creates the storage a later boot walk may use.
    let quarantined: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_quarantine")
        .fetch_one(&pool)
        .await
        .expect("loro_sync_quarantine must exist after 0106");
    assert_eq!(
        quarantined, 0,
        "0106 must not migrate any existing slot into quarantine"
    );
}

// ----------------------------------------------------------------------
// 0107 — peer_refs.endpoint_id (#3464 stage 1)
// ----------------------------------------------------------------------

/// The `endpoint_id` add is append-only-safe: a database that already holds
/// `peer_refs` rows keeps every one of them, byte for byte, and the new column
/// reads NULL rather than being invented.
///
/// This also pins the two columns plan #3464 says *lose their meaning* but which no
/// migration may remove. Their readers are gone as of the cutover — `cert_hash` was
/// pinned by `sync_net::connect_to_peer`, which QUIC's handshake replaces, and
/// `last_address` fed the sequential multi-address dial, which iroh's path racing
/// replaces — so what this now pins is the stronger claim: **a column losing its last
/// reader is not a reason to drop it.** Migrations here are append-only, an existing
/// install's rows are the only record of what was paired before the upgrade, and the
/// `cert_hash` value is what a downgrade would need. Reading them back after 0107 is
/// what makes "do not drop them" a test rather than a comment.
#[tokio::test]
async fn peer_refs_0107_endpoint_id_add_preserves_existing_rows_3464() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0106 is the last migration before endpoint_id arrives.
    apply_migrations_through(&pool, 0, 106).await;

    let vv: Vec<u8> = vec![0x00, 0xff, 0x10, 0x42];
    // The device name is single-quoted with a doubled apostrophe, not
    // `"Javier's Phone"`. A double-quoted token is an *identifier* in SQL;
    // SQLite only falls back to reading it as a string literal when no such
    // column exists (the DQS misfeature, off by default in newer builds and in
    // any build compiled with `SQLITE_DQS=0`). Relying on that fallback means a
    // seed row whose meaning depends on the schema not growing a column of that
    // name — see the note on this in PR #4197.
    sqlx::query(
        "INSERT INTO peer_refs \
             (peer_id, last_hash, last_sent_hash, synced_at, reset_count, \
              last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes) \
             VALUES ('PEER3464A', 'h-recv', 'h-sent', 1700000000000, 3, \
                     1700000001000, ?, 'Javier''s Phone', '192.168.1.9:7777', ?)",
    )
    .bind("a".repeat(64))
    .bind(&vv)
    .execute(&pool)
    .await
    .expect("seed a fully-populated pre-0107 peer row");

    // A second, sparsely-populated row: the NULL-everywhere shape is the one an
    // ADD COLUMN is most likely to get wrong by supplying a default.
    sqlx::query("INSERT INTO peer_refs (peer_id) VALUES ('PEER3464B')")
        .execute(&pool)
        .await
        .expect("seed a bare pre-0107 peer row");

    apply_migrations_to_head(&pool, 106).await;

    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM peer_refs WHERE peer_id LIKE 'PEER3464%'")
            .fetch_one(&pool)
            .await
            .expect("count peer_refs after 0107");
    assert_eq!(
        surviving, 2,
        "0107 is an ADD COLUMN — every pre-existing peer_refs row must survive it"
    );

    #[allow(clippy::type_complexity)]
    let row: (
        Option<String>,
        Option<String>,
        Option<i64>,
        i64,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Vec<u8>>,
        Option<String>,
    ) = sqlx::query_as(
        "SELECT last_hash, last_sent_hash, synced_at, reset_count, last_reset_at, \
                cert_hash, device_name, last_address, loro_vv_bytes, endpoint_id \
           FROM peer_refs WHERE peer_id = 'PEER3464A'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the populated peer row back after 0107");

    assert_eq!(
        row.0.as_deref(),
        Some("h-recv"),
        "last_hash must survive 0107"
    );
    assert_eq!(
        row.1.as_deref(),
        Some("h-sent"),
        "last_sent_hash must survive 0107"
    );
    assert_eq!(
        row.2,
        Some(1_700_000_000_000),
        "synced_at must survive 0107"
    );
    assert_eq!(row.3, 3, "reset_count must survive 0107");
    assert_eq!(
        row.4,
        Some(1_700_000_001_000),
        "last_reset_at must survive 0107"
    );
    assert_eq!(
        row.5.as_deref(),
        Some("a".repeat(64).as_str()),
        "#3464: cert_hash has no readers after the cutover, which is not a licence \
         to drop it — migrations here are append-only and an existing row is the \
         only record of what this install had paired"
    );
    assert_eq!(
        row.6.as_deref(),
        Some("Javier's Phone"),
        "device_name must survive 0107"
    );
    assert_eq!(
        row.7.as_deref(),
        Some("192.168.1.9:7777"),
        "#3464: last_address stopped being written at the cutover (iroh races \
         candidate paths and keeps its own per-endpoint state), which is not a \
         licence to drop the column"
    );
    assert_eq!(row.8, Some(vv), "loro_vv_bytes must survive 0107 verbatim");
    assert_eq!(
        row.9, None,
        "0107 must NOT backfill endpoint_id — a peer paired over the old \
         transport has no iroh identity, and inventing one would forge the \
         only thing the column exists to make unforgeable"
    );

    let bare_endpoint_id: Option<String> =
        sqlx::query_scalar("SELECT endpoint_id FROM peer_refs WHERE peer_id = 'PEER3464B'")
            .fetch_one(&pool)
            .await
            .expect("read the bare peer row back after 0107");
    assert_eq!(
        bare_endpoint_id, None,
        "0107 adds endpoint_id with no DEFAULT — it must read NULL, not ''"
    );
}

/// The column-level CHECK is the only validation this stage can offer (there
/// is no Rust write path yet), so it is worth pinning: the canonical
/// 64-char lowercase-hex `EndpointId::Display` form is accepted, and the three
/// near-misses the iroh API invites are rejected.
#[tokio::test]
async fn peer_refs_0107_endpoint_id_check_rejects_non_canonical_encodings_3464() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_to_head(&pool, 0).await;

    sqlx::query("INSERT INTO peer_refs (peer_id) VALUES ('PEER3464C')")
        .execute(&pool)
        .await
        .expect("seed peer");

    // Canonical form: 64 lowercase hex characters, exactly what
    // `EndpointId`'s Display (data_encoding::HEXLOWER over as_bytes()) emits.
    let canonical = "0123456789abcdef".repeat(4);
    assert_eq!(canonical.len(), 64);
    sqlx::query("UPDATE peer_refs SET endpoint_id = ? WHERE peer_id = 'PEER3464C'")
        .bind(&canonical)
        .execute(&pool)
        .await
        .expect("the canonical Display encoding must be accepted");

    // NULL is the expected absent state and must stay writable.
    sqlx::query("UPDATE peer_refs SET endpoint_id = NULL WHERE peer_id = 'PEER3464C'")
        .execute(&pool)
        .await
        .expect("NULL must be accepted — absence is a real state, not an error");

    for (bad, why) in [
        (
            "0123456789".to_string(),
            "EndpointId::fmt_short() — 5 bytes, 10 hex chars — is the convenient \
             thing to reach for when logging, and must not reach the column",
        ),
        (
            "0123456789ABCDEF".repeat(4),
            "uppercase hex is a second string for the same key, which would break \
             equality comparison",
        ),
        (
            "a".repeat(52),
            "the 52-char base32 form FromStr also accepts is likewise a second \
             string for the same key",
        ),
    ] {
        let err = sqlx::query("UPDATE peer_refs SET endpoint_id = ? WHERE peer_id = 'PEER3464C'")
            .bind(&bad)
            .execute(&pool)
            .await
            .expect_err(why);
        assert!(
            err.to_string().contains("CHECK constraint failed"),
            "expected a CHECK constraint failure for {bad:?} ({why}), got: {err}"
        );
    }
}

// ----------------------------------------------------------------------
// 0108 — attachments.fs_path shape triggers (#3370)
// ----------------------------------------------------------------------

/// The triggers are the backstop for a writer that skips
/// `AttachmentFsPath::parse`. They must refuse exactly the shapes the parser
/// refuses — an unconfined path (the database file is a sibling of
/// `attachments/`) and a non-canonical spelling (which the orphan GC's
/// walk-derived membership test misses, so it destroys bytes a live row
/// references).
///
/// `GLOB` rather than `LIKE` is load-bearing: SQLite's `LIKE` is
/// case-insensitive for ASCII, so a `LIKE 'attachments/%'` rule would admit
/// `Attachments/photo.png` — a different directory on any case-sensitive
/// filesystem. `Attachments/…` is in the table below for that reason.
#[tokio::test]
async fn attachments_0108_fs_path_shape_triggers_refuse_unsafe_writes_3370() {
    let (pool, _dir) = test_pool().await;
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK3370', 'content', '')")
        .execute(&pool)
        .await
        .expect("seed the owning block");

    let insert = |id: &'static str, fs_path: String| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO attachments \
                     (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
                 VALUES (?, 'BLK3370', 'image/png', 'f.png', 1, ?, 1735689600000)",
            )
            .bind(id)
            .bind(fs_path)
            .execute(&pool)
            .await
        }
    };

    // Canonical shapes the writers actually mint must pass, or the backstop
    // would refuse what the canonicalizer just produced.
    insert(
        "ATT3370OK1",
        "attachments/01J0000000000000000000000A".into(),
    )
    .await
    .expect("a canonical ingest path must be accepted");
    insert("ATT3370OK2", "attachments/sub/photo.png".into())
        .await
        .expect("a nested canonical path must be accepted");
    // A legal file name that merely looks alarming must still be accepted —
    // the triggers police path shape, not name aesthetics.
    insert("ATT3370OK3", "attachments/.._.._evil".into())
        .await
        .expect("a dotted single component is a legal file name");
    // The digest fallback `for_storage_id` mints when the id is not a
    // component `parse` accepts verbatim — hex, so it cannot be refused
    // (#3370 review).
    insert(
        "ATT3370OK4",
        format!("attachments/id-{}", blake3::hash(b"C:X").to_hex()),
    )
    .await
    .expect("the digest fallback must be accepted");

    for (i, bad) in [
        // Unconfined: `app_data_dir` holds the database and its WAL.
        "notes.db",
        "notes.db-wal",
        "attachments",
        // `LIKE` would admit this one; `GLOB` does not.
        "Attachments/photo.png",
        // Non-canonical spellings the GC's membership test cannot match.
        "attachments/./photo.png",
        "attachments//photo.png",
        "attachments/photo.png/",
        "attachments/sub/../photo.png",
        "attachments/sub/..",
        "attachments/sub/.",
        // #3370 review / migration 0109: Windows folds a trailing dot or space
        // away at create time, so these spell the same file as the bare name
        // and the GC's walk-derived string cannot match them.
        "attachments/photo.png.",
        "attachments/photo.png ",
        "attachments/photo.png..",
        "attachments/sub./photo.png",
        "attachments/sub /photo.png",
        // Separator and drive/stream forms.
        "attachments\\photo.png",
        "attachments/C:photo.png",
        "/attachments/photo.png",
        "../../etc/passwd",
    ]
    .into_iter()
    .enumerate()
    {
        let err = insert("ATT3370BAD", bad.to_owned())
            .await
            .expect_err(bad)
            .to_string();
        assert!(
            err.contains("canonical path under attachments/"),
            "case {i} ({bad:?}) must fail the 0108 trigger, got: {err}"
        );
    }

    // The UPDATE trigger closes the same door for a repoint (the blob-dedup
    // link and the boot backfills both `UPDATE attachments SET fs_path = ?`).
    let err = sqlx::query("UPDATE attachments SET fs_path = 'notes.db' WHERE id = 'ATT3370OK1'")
        .execute(&pool)
        .await
        .expect_err("repointing a row out of the attachments root must abort")
        .to_string();
    assert!(
        err.contains("canonical path under attachments/"),
        "the UPDATE trigger must fire too, got: {err}"
    );
}

// ----------------------------------------------------------------------
// #3839 — migration 0110: the one-shot `page_link_cache` backfill.
//
// A vault upgrading past 0065 holds `block_links` rows the roll-up never
// saw, and nothing rebuilds `page_link_cache` on read: 0110 is what brings
// those edges into the graph. These two tests pin it.
// ----------------------------------------------------------------------

/// Seed an upgrading vault at v109 (the last migration before 0110): page A
/// holds a content block whose `block_links` row points at page B, and
/// `page_link_cache` is empty because migration 0065 shipped without a
/// backfill.
async fn seed_pre_0110_vault(pool: &SqlitePool, page_a: &str, page_b: &str, child: &str) {
    for (id, title) in [(page_a, "A"), (page_b, "B")] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', ?, ?)",
        )
        .bind(id)
        .bind(title)
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position) \
         VALUES (?, 'content', 'see B', ?, ?, 1)",
    )
    .bind(child)
    .bind(page_a)
    .bind(page_a)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(child)
        .bind(page_b)
        .execute(pool)
        .await
        .unwrap();
}

/// Migration 0110 must populate `page_link_cache` from the vault's existing
/// `block_links` rows at upgrade time, with the #2070 denormalised flags set
/// the same way a full `rebuild_page_link_cache` sets them.
#[tokio::test]
async fn page_link_cache_backfill_populates_upgrading_vault_3839() {
    let page_a = "PA000000000000000000000000";
    let page_b = "PB000000000000000000000000";
    let child = "C0000000000000000000000001";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 109).await;
    seed_pre_0110_vault(&pool, page_a, page_b, child).await;

    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM page_link_cache")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        before, 0,
        "seed: 0065 creates page_link_cache with no backfill, so an upgrading \
         vault reaches 0110 with a populated block_links and an empty rollup"
    );

    apply_migrations_through(&pool, 109, 110).await;

    let rows: Vec<(String, String, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT source_page_id, target_page_id, edge_count, src_deleted, tgt_deleted, \
                tgt_is_page \
         FROM page_link_cache",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![(page_a.to_string(), page_b.to_string(), 1, 0, 0, 1)],
        "migration 0110 must roll the pre-existing block_links edge up to its \
         owning page, with the #2070 predicate flags materialised"
    );
}

/// The graph read of an upgraded vault holds the edge the vault had before
/// the upgrade: migration 0110 rolled it up.
#[tokio::test]
async fn upgraded_vault_page_links_reach_the_graph_read_3839() {
    let page_a = "PA000000000000000000000000";
    let page_b = "PB000000000000000000000000";
    let child = "C0000000000000000000000001";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 109).await;
    seed_pre_0110_vault(&pool, page_a, page_b, child).await;
    // The vault's pages carry their space before the upgrade (0086), which is
    // what 0122 copies into the rolled-up edge for the scoped read.
    // Stamped raw: the shared helper also writes `pages_cache.space_id`,
    // which only exists from 0124, whose backfill fills it on the upgrade.
    let space = crate::commands::tests::common::TEST_SPACE_ID;
    crate::commands::tests::common::ensure_test_space(&pool).await;
    for page in [page_a, page_b] {
        sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
            .bind(space)
            .bind(page)
            .bind(page)
            .execute(&pool)
            .await
            .unwrap();
    }
    apply_migrations_to_head(&pool, 109).await;

    let response = crate::commands::pages::links::list_page_links_inner(
        &pool,
        &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(space)),
        None,
    )
    .await
    .unwrap();
    let edges: Vec<(String, String)> = response
        .edges
        .iter()
        .map(|e| {
            (
                e.source_id.as_str().to_owned(),
                e.target_id.as_str().to_owned(),
            )
        })
        .collect();
    assert!(
        edges.contains(&(page_a.to_string(), page_b.to_string())),
        "the pre-upgrade edge must reach the graph (migration 0110 is the \
         backfill); got {edges:?}"
    );
}

/// #3894 — migration 0110 must not be able to ABORT on a dirty vault.
///
/// `page_link_cache.source_page_id` / `target_page_id` are `NOT NULL
/// REFERENCES blocks(id)` (0065) and foreign keys are ON for every connection
/// (`base_connect_options`, which `unmigrated_pool` uses), migrations
/// included. An FK violation raised from inside a migration is not a logged
/// background error — it is an unrecoverable BOOT failure on a user's vault,
/// and `INSERT OR IGNORE` does not absorb it (the SQLite ON CONFLICT algorithm
/// does not apply to FOREIGN KEY constraints).
///
/// The exposure is the SOURCE side only, and it is not covered by the `sb`
/// join: `source_page_id` is the derived key `COALESCE(sb.page_id,
/// sb.parent_id, bl.source_id)`, so `sb` can join perfectly while the KEY
/// names a row that no longer exists. Migrations 0073 and 0085 NULL out
/// exactly this historical dangling `parent_id` / `page_id` state before their
/// table rebuilds, which is the evidence that vaults in the wild carry it.
///
/// This test plants both dangling COALESCE terms with `foreign_keys = OFF`
/// (manufacturing the historical FK-off-window state the guard exists for),
/// then requires 0110 to COMMIT, to skip only the offending groups, and to
/// leave a clean edge in the same vault untouched.
#[tokio::test]
async fn page_link_cache_backfill_skips_dangling_rollup_keys_3894() {
    let page_a = "PA000000000000000000000000";
    let page_b = "PB000000000000000000000000";
    let child = "C0000000000000000000000001";
    // Ids that are deliberately NOT inserted into `blocks`.
    let ghost_page = "GHOSTPAGE0000000000000000A";
    let ghost_parent = "GHOSTPARENT00000000000000A";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 109).await;
    seed_pre_0110_vault(&pool, page_a, page_b, child).await;

    // Plant the historical dangling state. `PRAGMA foreign_keys = OFF` is what
    // makes this reachable at all — it is how the state got into real vaults,
    // and the pool is `max_connections(1)` so the pragma lands on the same
    // connection the inserts use.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();
    // Dangling `page_id`: COALESCE term 1 resolves to a missing page.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id, position) \
         VALUES ('DANGLEPAGEID00000000000001', 'content', 'see B', ?, 2)",
    )
    .bind(ghost_page)
    .execute(&pool)
    .await
    .unwrap();
    // Dangling `parent_id` with a NULL `page_id`: COALESCE falls through to
    // term 2, which is also missing.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES ('DANGLEPARENT000000000000001', 'content', 'see B', ?, 3)",
    )
    .bind(ghost_parent)
    .execute(&pool)
    .await
    .unwrap();
    for src in ["DANGLEPAGEID00000000000001", "DANGLEPARENT000000000000001"] {
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(src)
            .bind(page_b)
            .execute(&pool)
            .await
            .unwrap();
    }
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&pool)
        .await
        .unwrap();

    let fk_on: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fk_on, 1,
        "the migration must run with foreign keys ENFORCED or this test proves \
         nothing about the abort it is guarding"
    );

    // The assertion: this call panics on any migration error, so reaching the
    // next line at all is the "0110 did not abort the upgrade" claim.
    apply_migrations_through(&pool, 109, 110).await;

    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT source_page_id, target_page_id, edge_count FROM page_link_cache \
         ORDER BY source_page_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![(page_a.to_string(), page_b.to_string(), 1)],
        "0110 must skip only the groups whose rollup key names no `blocks` row \
         and leave the clean edge in the same vault intact"
    );
}

/// #3894 — the TARGET side needs no guard, and this pins WHY.
///
/// `target_page_id` is `bl.target_id`, which the `JOIN blocks tb ON tb.id =
/// bl.target_id` INNER join already constrains to a live `blocks` row, so a
/// `block_links` row pointing at a purged target contributes no output row
/// rather than an FK violation. If someone ever weakens that join to a LEFT
/// join to "keep more edges", this test is what fails.
#[tokio::test]
async fn page_link_cache_backfill_drops_edges_with_a_purged_target_3894() {
    let page_a = "PA000000000000000000000000";
    let page_b = "PB000000000000000000000000";
    let child = "C0000000000000000000000001";
    let ghost_target = "GHOSTTARGET00000000000000A";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 109).await;
    seed_pre_0110_vault(&pool, page_a, page_b, child).await;

    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(child)
        .bind(ghost_target)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&pool)
        .await
        .unwrap();

    apply_migrations_through(&pool, 109, 110).await;

    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT source_page_id, target_page_id, edge_count FROM page_link_cache \
         ORDER BY source_page_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![(page_a.to_string(), page_b.to_string(), 1)],
        "an edge whose target is gone must be dropped by the `tb` inner join, \
         not inserted as a dangling `target_page_id`"
    );
}

/// #3894 — the INCREMENTAL upsert must carry the same FK guard as the three
/// rebuild sites, or guarding the rebuilds only moves the abort somewhere
/// worse.
///
/// `recompute_rows_for_rollup_key` writes the same `NOT NULL REFERENCES
/// blocks(id)` `source_page_id` from the same derived roll-up key, so it has
/// always been exposed for a block's CURRENT key. #3842 widened the exposure:
/// the sweep now runs the recompute for the block's STALE keys (`parent_id`,
/// its own id) on EVERY reindex, so a dangling `blocks.parent_id` anywhere in
/// the neighbourhood becomes a roll-up key here even when the reindexed block
/// itself is perfectly clean.
///
/// Unguarded, that is strictly worse than the migration case this issue
/// started from: 0110 skips the bad group silently, and then every single
/// `ReindexBlockLinks` raises `FOREIGN KEY constraint failed` for the same
/// key — logged and retried forever, a permanent background error loop rather
/// than one boot failure.
///
/// The dangling `parent_id` is planted with `foreign_keys = OFF` (exactly the
/// historical FK-off-window state migrations 0073 / 0085 exist to clean up);
/// the reindex itself then runs with foreign keys ENFORCED, which is what
/// makes the assertion say anything.
#[tokio::test]
async fn page_link_cache_incremental_skips_dangling_rollup_keys_3894() {
    let page_a = "PA000000000000000000000000";
    let page_b = "PB000000000000000000000000";
    let child = "C0000000000000000000000001";
    // A block that still rolls up to the dangling key, so the stale-key sweep
    // finds real work to do under it.
    let orphan = "ORPHAN00000000000000000001";
    // Deliberately NOT inserted into `blocks`.
    let ghost_parent = "GHOSTPARENT00000000000000A";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 110).await;
    seed_pre_0110_vault(&pool, page_a, page_b, child).await;
    // The reindex below is today's writer, so it needs today's schema.
    apply_migrations_to_head(&pool, 110).await;

    // `max_connections(1)`, so the pragma lands on the connection the writes
    // below use.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();
    // The reindexed block is CLEAN under its current key (`page_id = page_a`)
    // and dangles only under the STALE key #3842 added to the sweep.
    sqlx::query("UPDATE blocks SET parent_id = ? WHERE id = ?")
        .bind(ghost_parent)
        .bind(child)
        .execute(&pool)
        .await
        .unwrap();
    // `page_id` NULL, so this block's OWN roll-up key is the dangling
    // `parent_id` — that is what makes the sweep's recompute for `ghost_parent`
    // produce a group to insert instead of finding nothing.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', 'see B', ?, 2)",
    )
    .bind(orphan)
    .bind(ghost_parent)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&pool)
        .await
        .unwrap();

    // Both endpoints are live blocks, so this needs no FK-off window.
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(orphan)
        .bind(page_b)
        .execute(&pool)
        .await
        .unwrap();

    let fk_on: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fk_on, 1,
        "the reindex must run with foreign keys ENFORCED or this test proves \
         nothing about the violation it is guarding"
    );

    // The assertion: unguarded, this returns `FOREIGN KEY constraint failed`
    // from the stale-key recompute for `ghost_parent`.
    agaric_store::cache::reindex_page_link_cache_for_block(&pool, child)
        .await
        .expect("a dangling stale roll-up key must SKIP its group, not raise");

    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT source_page_id, target_page_id, edge_count FROM page_link_cache \
         ORDER BY source_page_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![(page_a.to_string(), page_b.to_string(), 1)],
        "the incremental path must skip only the group whose roll-up key names \
         no `blocks` row and still write the clean page-keyed row"
    );
}

// ----------------------------------------------------------------------
// 0111 — peer_refs.streamed_at (#4084)
// ----------------------------------------------------------------------

/// The sibling of `peer_refs_0107_endpoint_id_add_preserves_existing_rows_3464`,
/// one column later: `streamed_at` is a nullable `ADD COLUMN` on the same table,
/// so the same claim has to hold — a database that already holds `peer_refs`
/// rows keeps every one of them, byte for byte, and the new column reads NULL
/// rather than being invented.
///
/// Low risk is not the same as no risk, and the two things worth pinning here
/// are the ones a well-meaning follow-up would get wrong:
///
/// * **No backfill.** `loro_vv_bytes` proves a stream happened, so it is
///   tempting to seed `streamed_at` from *something* for those rows. There is
///   nothing to seed it from — the version vector carries no timestamp — and a
///   fabricated one would go straight into the device list as
///   `MAX(synced_at, streamed_at)`, i.e. the UI would report a stream at a time
///   it cannot know. NULL is the true state.
/// * **No DEFAULT.** The column must read NULL, not 0. `0` is a real epoch-ms
///   instant (1970-01-01), which is why the TS fold is null-safe rather than
///   truthy; a `DEFAULT 0` would make every pre-existing peer claim it streamed
///   at the epoch and sort ahead of the peers that genuinely never did.
#[tokio::test]
async fn peer_refs_0111_streamed_at_add_preserves_existing_rows_4084() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0110 is the last migration before streamed_at arrives.
    apply_migrations_through(&pool, 0, 110).await;

    let vv: Vec<u8> = vec![0x00, 0xff, 0x10, 0x42];
    let endpoint_id = "b".repeat(64);
    // The device name is single-quoted with a doubled apostrophe, not
    // `"Javier's Phone"`. A double-quoted token is an *identifier* in SQL;
    // SQLite only falls back to reading it as a string literal when no such
    // column exists (the DQS misfeature, off by default in newer builds and in
    // any build compiled with `SQLITE_DQS=0`). Relying on that fallback means a
    // seed row whose meaning depends on the schema not growing a column of that
    // name — see the note on this in PR #4197.
    sqlx::query(
        "INSERT INTO peer_refs \
             (peer_id, last_hash, last_sent_hash, synced_at, reset_count, \
              last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes, \
              endpoint_id) \
             VALUES ('PEER4084A', 'h-recv', 'h-sent', 1700000000000, 3, \
                     1700000001000, ?, 'Javier''s Phone', '192.168.1.9:7777', ?, ?)",
    )
    .bind("a".repeat(64))
    .bind(&vv)
    .bind(&endpoint_id)
    .execute(&pool)
    .await
    .expect("seed a fully-populated pre-0111 peer row");

    // The row shape #4084 is actually about: a responder-only device, whose
    // ONLY populated columns are `endpoint_id` and `loro_vv_bytes`. It is also
    // the NULL-everywhere-else shape an ADD COLUMN is most likely to get wrong
    // by supplying a default.
    sqlx::query("INSERT INTO peer_refs (peer_id, loro_vv_bytes) VALUES ('PEER4084B', ?)")
        .bind(&vv)
        .execute(&pool)
        .await
        .expect("seed a responder-only pre-0111 peer row");

    apply_migrations_to_head(&pool, 110).await;

    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM peer_refs WHERE peer_id LIKE 'PEER4084%'")
            .fetch_one(&pool)
            .await
            .expect("count peer_refs after 0111");
    assert_eq!(
        surviving, 2,
        "0111 is an ADD COLUMN — every pre-existing peer_refs row must survive it"
    );

    #[allow(clippy::type_complexity)]
    let row: (
        Option<String>,
        Option<String>,
        Option<i64>,
        i64,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Vec<u8>>,
        Option<String>,
        Option<i64>,
    ) = sqlx::query_as(
        "SELECT last_hash, last_sent_hash, synced_at, reset_count, last_reset_at, \
                cert_hash, device_name, last_address, loro_vv_bytes, endpoint_id, \
                streamed_at \
           FROM peer_refs WHERE peer_id = 'PEER4084A'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the populated peer row back after 0111");

    assert_eq!(
        row.0.as_deref(),
        Some("h-recv"),
        "last_hash must survive 0111"
    );
    assert_eq!(
        row.1.as_deref(),
        Some("h-sent"),
        "last_sent_hash must survive 0111"
    );
    assert_eq!(
        row.2,
        Some(1_700_000_000_000),
        "synced_at must survive 0111 — the column 0111 exists NOT to disturb"
    );
    assert_eq!(row.3, 3, "reset_count must survive 0111");
    assert_eq!(
        row.4,
        Some(1_700_000_001_000),
        "last_reset_at must survive 0111"
    );
    assert_eq!(
        row.5.as_deref(),
        Some("a".repeat(64).as_str()),
        "cert_hash must survive 0111 (#3464: a column losing its last reader is \
         still not a reason to drop or disturb it)"
    );
    assert_eq!(
        row.6.as_deref(),
        Some("Javier's Phone"),
        "device_name must survive 0111"
    );
    assert_eq!(
        row.7.as_deref(),
        Some("192.168.1.9:7777"),
        "last_address must survive 0111"
    );
    assert_eq!(
        row.8,
        Some(vv.clone()),
        "loro_vv_bytes must survive 0111 verbatim"
    );
    assert_eq!(
        row.9.as_deref(),
        Some(endpoint_id.as_str()),
        "endpoint_id must survive 0111"
    );
    assert_eq!(
        row.10, None,
        "0111 must NOT backfill streamed_at — nothing in an existing row records \
         WHEN we last streamed, and a fabricated timestamp would be rendered to \
         the user as MAX(synced_at, streamed_at)"
    );

    // The responder-only row: the one whose reading #4084 is about.
    let (streamed, vv_back, synced): (Option<i64>, Option<Vec<u8>>, Option<i64>) = sqlx::query_as(
        "SELECT streamed_at, loro_vv_bytes, synced_at FROM peer_refs WHERE peer_id = 'PEER4084B'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the responder-only peer row back after 0111");
    assert_eq!(
        streamed, None,
        "0111 adds streamed_at with no DEFAULT — it must read NULL, not 0. `0` is \
         a real epoch-ms instant, so a defaulted row would claim it streamed at \
         1970-01-01 and sort ahead of the peers that genuinely never streamed"
    );
    assert_eq!(
        vv_back,
        Some(vv),
        "loro_vv_bytes — the authoritative frontier, and the only evidence a \
         responder-only device has ever synced at all — must survive 0111 verbatim"
    );
    assert_eq!(
        synced, None,
        "0111 must not invent a synced_at either; #610 reserves that column for \
         the puller and the scheduler measures staleness from it"
    );
}

/// #4118 / migration 0112 — the two schema decisions `block_links_unresolved`
/// rests on, pinned so a future rebuild of the table cannot quietly reverse
/// either.
///
/// The table records link tokens a reindex parsed out of `blocks.content` but
/// could not turn into a `block_links` edge, keyed for lookup BY TARGET so the
/// referrers can be re-linked when the target becomes linkable.
///
/// 1. **`target_id` carries NO foreign key.** This is the whole point: a row
///    exists precisely because the target may not be in `blocks` yet (created
///    after the referrer, routinely so on an out-of-order remote replay). An
///    FK here — the obvious thing to copy from `block_links`, whose
///    `target_id` DOES reference `blocks(id)` — would make the table unable to
///    hold the only rows it is for, and #4118 would silently regress to
///    "nothing is ever recorded".
/// 2. **`source_id` DOES cascade.** A purged source owes nothing, and leaving
///    its rows behind would keep re-driving a repair for a block that no
///    longer exists.
#[tokio::test]
async fn block_links_unresolved_0112_target_has_no_fk_and_source_cascades_4118() {
    let (pool, _dir) = test_pool().await;

    let source = "01HZ0000000000000000000SRC";
    let absent_target = "01HZ0000000000000000000GHO";
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'src')")
        .bind(source)
        .execute(&pool)
        .await
        .unwrap();

    // (1) A row whose target is not in `blocks` must be storable.
    sqlx::query("INSERT INTO block_links_unresolved (source_id, target_id) VALUES (?, ?)")
        .bind(source)
        .bind(absent_target)
        .execute(&pool)
        .await
        .expect(
            "0112's target_id must carry NO foreign key — a row exists exactly because \
             the target is not in `blocks` yet, so an FK would reject every row the \
             table is for and #4118's repair would have nothing to drive it",
        );

    // The same pair through `block_links` must be REJECTED, which is what makes
    // the missing FK a deliberate asymmetry rather than an oversight.
    let via_block_links =
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(source)
            .bind(absent_target)
            .execute(&pool)
            .await;
    assert!(
        via_block_links.is_err(),
        "`block_links.target_id` must still reference `blocks(id)` — that FK is why the \
         dropped edge needs a separate home in the first place"
    );

    // (2) Purging the source cascades its unresolved rows away.
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(source)
        .execute(&pool)
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_links_unresolved")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        left, 0,
        "0112's source_id must cascade on hard delete — a purged source owes no link \
         repair, and a surviving row would keep re-driving one for a block that is gone"
    );
}

/// #4297 / migration 0113 — `peer_refs.unpaired_by_peer_at_ms` is a nullable
/// `ADD COLUMN` that must leave every existing peer row exactly as it found it,
/// and must read NULL rather than being invented.
///
/// The column records that a peer has told us, on the wire, that it holds no
/// pairing with this device — the only evidence the abandoned side of a
/// one-sided unpair ever gets. The UI treats non-NULL as "this pairing is dead,
/// pair again" and *replaces* the last-synced line with it, which is what makes
/// the two things below worth pinning rather than assuming:
///
/// * **No backfill, and nothing to backfill from.** A row's existing columns
///   say when we last synced, never whether the peer still knows us. Seeding
///   this from, say, a stale `synced_at` would put "Pairing lost — pair again"
///   on every device that merely went quiet over a weekend.
/// * **No DEFAULT.** It must read NULL, not 0. `0` is a real epoch-ms instant,
///   and the frontend's test is `!= null`, so a `DEFAULT 0` would declare every
///   pre-existing pairing in the vault dead on the next launch.
#[tokio::test]
async fn peer_refs_0113_unpaired_by_peer_at_add_preserves_existing_rows_4297() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0112 is the last migration before this column arrives.
    apply_migrations_through(&pool, 0, 112).await;

    let vv: Vec<u8> = vec![0x01, 0x02, 0xfe, 0xff];
    let endpoint_id = "d".repeat(64);
    // Single-quoted with a doubled apostrophe: a double-quoted token is an
    // *identifier* in SQL, and relying on SQLite's DQS fallback makes the seed
    // depend on the schema never growing a column of that name (see #4197).
    sqlx::query(
        "INSERT INTO peer_refs \
             (peer_id, last_hash, last_sent_hash, synced_at, streamed_at, reset_count, \
              last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes, \
              endpoint_id) \
             VALUES ('PEER4297A', 'h-recv', 'h-sent', 1700000000000, 1700000002000, 3, \
                     1700000001000, ?, 'Javier''s Phone', '192.168.1.9:7777', ?, ?)",
    )
    .bind("a".repeat(64))
    .bind(&vv)
    .bind(&endpoint_id)
    .execute(&pool)
    .await
    .expect("seed a fully-populated pre-0113 peer row");

    // The NULL-everywhere shape an ADD COLUMN is most likely to get wrong by
    // supplying a default.
    sqlx::query("INSERT INTO peer_refs (peer_id) VALUES ('PEER4297B')")
        .execute(&pool)
        .await
        .expect("seed a bare pre-0113 peer row");

    apply_migrations_to_head(&pool, 112).await;

    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM peer_refs WHERE peer_id LIKE 'PEER4297%'")
            .fetch_one(&pool)
            .await
            .expect("count peer_refs after 0113");
    assert_eq!(
        surviving, 2,
        "0113 is an ADD COLUMN — every pre-existing peer_refs row must survive it"
    );

    #[allow(clippy::type_complexity)]
    let row: (
        Option<String>,
        Option<String>,
        Option<i64>,
        Option<i64>,
        i64,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Vec<u8>>,
        Option<String>,
        Option<i64>,
    ) = sqlx::query_as(
        "SELECT last_hash, last_sent_hash, synced_at, streamed_at, reset_count, \
                last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes, \
                endpoint_id, unpaired_by_peer_at_ms \
           FROM peer_refs WHERE peer_id = 'PEER4297A'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the populated peer row back after 0113");

    assert_eq!(
        row.0.as_deref(),
        Some("h-recv"),
        "last_hash must survive 0113"
    );
    assert_eq!(
        row.1.as_deref(),
        Some("h-sent"),
        "last_sent_hash must survive 0113"
    );
    assert_eq!(
        row.2,
        Some(1_700_000_000_000),
        "synced_at must survive 0113"
    );
    assert_eq!(
        row.3,
        Some(1_700_000_002_000),
        "streamed_at must survive 0113 — 0111's column is the other half of the \
         display fold this one overrides, not something it replaces"
    );
    assert_eq!(row.4, 3, "reset_count must survive 0113");
    assert_eq!(
        row.5,
        Some(1_700_000_001_000),
        "last_reset_at must survive 0113"
    );
    assert_eq!(
        row.6.as_deref(),
        Some("a".repeat(64).as_str()),
        "cert_hash must survive 0113"
    );
    assert_eq!(
        row.7.as_deref(),
        Some("Javier's Phone"),
        "device_name must survive 0113"
    );
    assert_eq!(
        row.8.as_deref(),
        Some("192.168.1.9:7777"),
        "last_address must survive 0113"
    );
    assert_eq!(row.9, Some(vv), "loro_vv_bytes must survive 0113 verbatim");
    assert_eq!(
        row.10.as_deref(),
        Some(endpoint_id.as_str()),
        "endpoint_id must survive 0113"
    );
    assert_eq!(
        row.11, None,
        "0113 must NOT backfill unpaired_by_peer_at_ms — no existing column says \
         whether the peer still knows us, and a fabricated value renders as \
         'Pairing lost — pair again' on a device that is syncing fine"
    );

    let bare: Option<i64> = sqlx::query_scalar(
        "SELECT unpaired_by_peer_at_ms FROM peer_refs WHERE peer_id = 'PEER4297B'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the bare peer row back after 0113");
    assert_eq!(
        bare, None,
        "0113 adds the column with no DEFAULT — it must read NULL, not 0. `0` is a \
         real epoch-ms instant and the UI's test is `!= null`, so a defaulted row \
         would declare every pre-existing pairing in the vault dead"
    );

    // The CHECK is the only guard the schema can offer against a caller passing
    // something that is not an epoch-ms instant.
    let negative =
        sqlx::query("UPDATE peer_refs SET unpaired_by_peer_at_ms = -1 WHERE peer_id = 'PEER4297B'")
            .execute(&pool)
            .await;
    assert!(
        negative.is_err(),
        "0113's CHECK must reject a pre-epoch value, matching the shape 0075/0111 \
         established for the sibling nullable timestamps"
    );
}

/// #4298 / migration 0114 — `peer_refs.remote_device_name` is a nullable
/// `ADD COLUMN` that must leave every existing peer row exactly as it found it.
///
/// The column holds what a peer told us, on the wire, that it is called. Two
/// things about it are worth pinning rather than assuming:
///
/// * **It is a SECOND column, not a rewrite of the first.** `device_name` is
///   the user's local override and the migration must not touch it — a rename
///   the user performed before upgrading has to survive, because the whole
///   reason for two columns is that a peer's claim may never overwrite it.
/// * **No backfill and no DEFAULT.** Nothing in an existing row says what the
///   peer calls itself; there has never been a wire field to learn it from. A
///   `DEFAULT ''` would be worse than NULL, because the display precedence
///   tests for a *non-empty* name and an empty string would render a peer as a
///   blank row rather than falling through to its truncated id.
#[tokio::test]
async fn peer_refs_0114_remote_device_name_add_preserves_existing_rows_4298() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0113 is the last migration before this column arrives.
    apply_migrations_through(&pool, 0, 113).await;

    let vv: Vec<u8> = vec![0x0a, 0x0b, 0x0c];
    let endpoint_id = "e".repeat(64);
    // Single-quoted with a doubled apostrophe: a double-quoted token is an
    // *identifier* in SQL, and relying on SQLite's DQS fallback makes the seed
    // depend on the schema never growing a column of that name (see #4197).
    sqlx::query(
        "INSERT INTO peer_refs \
             (peer_id, last_hash, last_sent_hash, synced_at, streamed_at, reset_count, \
              last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes, \
              endpoint_id, unpaired_by_peer_at_ms) \
             VALUES ('PEER4298A', 'h-recv', 'h-sent', 1700000000000, 1700000002000, 2, \
                     1700000001000, ?, 'Javier''s Phone', '192.168.1.9:7777', ?, ?, \
                     1700000003000)",
    )
    .bind("b".repeat(64))
    .bind(&vv)
    .bind(&endpoint_id)
    .execute(&pool)
    .await
    .expect("seed a fully-populated pre-0114 peer row");

    // The NULL-everywhere shape an ADD COLUMN is most likely to get wrong by
    // supplying a default.
    sqlx::query("INSERT INTO peer_refs (peer_id) VALUES ('PEER4298B')")
        .execute(&pool)
        .await
        .expect("seed a bare pre-0114 peer row");

    apply_migrations_to_head(&pool, 113).await;

    let surviving: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM peer_refs WHERE peer_id LIKE 'PEER4298%'")
            .fetch_one(&pool)
            .await
            .expect("count peer_refs after 0114");
    assert_eq!(
        surviving, 2,
        "0114 is an ADD COLUMN — every pre-existing peer_refs row must survive it"
    );

    #[allow(clippy::type_complexity)]
    let row: (
        Option<String>,
        Option<String>,
        Option<i64>,
        Option<i64>,
        i64,
        Option<i64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Vec<u8>>,
        Option<String>,
        Option<i64>,
        Option<String>,
    ) = sqlx::query_as(
        "SELECT last_hash, last_sent_hash, synced_at, streamed_at, reset_count, \
                last_reset_at, cert_hash, device_name, last_address, loro_vv_bytes, \
                endpoint_id, unpaired_by_peer_at_ms, remote_device_name \
           FROM peer_refs WHERE peer_id = 'PEER4298A'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the populated peer row back after 0114");

    assert_eq!(
        row.0.as_deref(),
        Some("h-recv"),
        "last_hash must survive 0114"
    );
    assert_eq!(
        row.1.as_deref(),
        Some("h-sent"),
        "last_sent_hash must survive 0114"
    );
    assert_eq!(
        row.2,
        Some(1_700_000_000_000),
        "synced_at must survive 0114"
    );
    assert_eq!(
        row.3,
        Some(1_700_000_002_000),
        "streamed_at must survive 0114"
    );
    assert_eq!(row.4, 2, "reset_count must survive 0114");
    assert_eq!(
        row.5,
        Some(1_700_000_001_000),
        "last_reset_at must survive 0114"
    );
    assert_eq!(
        row.6.as_deref(),
        Some("b".repeat(64).as_str()),
        "cert_hash must survive 0114"
    );
    assert_eq!(
        row.7.as_deref(),
        Some("Javier's Phone"),
        "the USER'S override must survive 0114 untouched — 0114 adds the peer-supplied \
         name beside it, and a rename performed before the upgrade outranks anything a \
         peer later claims"
    );
    assert_eq!(
        row.8.as_deref(),
        Some("192.168.1.9:7777"),
        "last_address must survive 0114"
    );
    assert_eq!(row.9, Some(vv), "loro_vv_bytes must survive 0114 verbatim");
    assert_eq!(
        row.10.as_deref(),
        Some(endpoint_id.as_str()),
        "endpoint_id must survive 0114"
    );
    assert_eq!(
        row.11,
        Some(1_700_000_003_000),
        "0113's unpaired_by_peer_at_ms must survive 0114"
    );
    assert_eq!(
        row.12, None,
        "0114 must NOT backfill remote_device_name — no existing column says what the \
         peer calls itself, and there has never been a wire field to learn it from"
    );

    let bare: Option<String> =
        sqlx::query_scalar("SELECT remote_device_name FROM peer_refs WHERE peer_id = 'PEER4298B'")
            .fetch_one(&pool)
            .await
            .expect("read the bare peer row back after 0114");
    assert_eq!(
        bare, None,
        "0114 adds the column with no DEFAULT — it must read NULL, not ''. The display \
         precedence tests for a non-empty name, so a defaulted empty string would render \
         every pre-existing peer as a blank row instead of falling through to its \
         truncated id"
    );
}

/// #3270 / migration 0115 — `idx_agenda_cache_block` exists and is what a
/// `block_id` lookup actually uses.
///
/// The index is the whole migration, so "does it exist" is only half the
/// subject: `agenda_cache`'s `PRIMARY KEY (date, block_id)` also mentions
/// `block_id`, and a reader could reasonably assume it already serves this.
/// It cannot — SQLite range-scans a leading-column prefix only — which is why
/// the purge `DELETE FROM agenda_cache WHERE block_id IN (…)` and the
/// `blocks` FK cascade both scanned the table before this. The plan assertion
/// is what distinguishes the fixed schema from the pre-fix one; the row
/// read-back is the representative-data half.
#[tokio::test]
async fn agenda_cache_0115_block_id_index_serves_block_id_lookup_3270() {
    let (pool, _dir) = test_pool().await;

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master \
         WHERE type = 'index' AND name = 'idx_agenda_cache_block'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "migration 0115 must create idx_agenda_cache_block exactly once"
    );

    let block = "01HZ0000000000000000003270";
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'agenda')")
        .bind(block)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, 'scheduled')")
        .bind("2026-03-01")
        .bind(block)
        .execute(&pool)
        .await
        .unwrap();

    let date: String = sqlx::query_scalar("SELECT date FROM agenda_cache WHERE block_id = ?")
        .bind(block)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        date, "2026-03-01",
        "the seeded row must read back by block_id"
    );

    let plan: Vec<(i64, i64, i64, String)> =
        sqlx::query_as("EXPLAIN QUERY PLAN SELECT date FROM agenda_cache WHERE block_id = ?")
            .bind(block)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(
        plan.iter()
            .any(|(_, _, _, d)| d.contains("idx_agenda_cache_block")),
        "a lookup keyed on block_id alone must use idx_agenda_cache_block — the \
         (date, block_id) PRIMARY KEY cannot serve it, which is the whole reason \
         0115 exists; plan was {plan:?}"
    );
}

// ----------------------------------------------------------------------
// Migration 0116 — `log_snapshots` blob → `compaction_watermark` row (#4699)
// ----------------------------------------------------------------------

/// **The carry-forward.** Nothing has read or written the table since #6518,
/// but 0116 still runs on every pre-0116 vault, so its data movement stays
/// pinned: the newest complete snapshot's frontier is carried into one row.
///
/// Seeds `log_snapshots` at the pre-0116 schema with two `complete` rows and
/// one `pending` leftover, migrates, and asserts the watermark carries the
/// NEWEST complete row's frontier — `log_snapshots.id` is a ULID, so newest is
/// `MAX(id)` lexically, and picking the wrong row would record a frontier the
/// purge overshot.
#[tokio::test]
async fn compaction_watermark_0116_carries_the_newest_complete_snapshot_frontier_4699() {
    let (pool, _dir) = unmigrated_pool().await;
    // 0115 is the last migration before `log_snapshots` is dropped.
    apply_migrations_through(&pool, 0, 115).await;

    // ULIDs, so `ORDER BY id DESC` is newest-first. `01J...` sorts above
    // `01H...`, which is what makes the "newest" choice observable.
    for (id, status, hash, seqs) in [
        (
            "01H0000000000000000000OLD1",
            "complete",
            "hash-old",
            r#"{"dev-A":7}"#,
        ),
        (
            "01J0000000000000000000NEW1",
            "complete",
            "hash-new",
            r#"{"dev-A":9,"dev-B":4}"#,
        ),
        (
            "01K0000000000000000PENDING",
            "pending",
            "hash-pend",
            r#"{"dev-A":11}"#,
        ),
    ] {
        sqlx::query(
            "INSERT INTO log_snapshots (id, status, up_to_hash, up_to_seqs, data) \
             VALUES (?, ?, ?, ?, X'00')",
        )
        .bind(id)
        .bind(status)
        .bind(hash)
        .bind(seqs)
        .execute(&pool)
        .await
        .expect("seed a pre-0116 log_snapshots row");
    }

    apply_migrations_to_head(&pool, 115).await;

    let (up_to_seqs, up_to_hash, compacted_at_ms): (String, String, i64) =
        sqlx::query_as("SELECT up_to_seqs, up_to_hash, compacted_at_ms FROM compaction_watermark")
            .fetch_one(&pool)
            .await
            .expect("#4699: a vault that already compacted must carry its frontier forward");
    assert_eq!(
        up_to_hash, "hash-new",
        "the NEWEST complete snapshot's frontier is the one that survives"
    );
    assert_eq!(
        up_to_seqs, r#"{"dev-A":9,"dev-B":4}"#,
        "up_to_seqs must carry through verbatim — it is the record of how far the \
         last purge reached"
    );
    assert!(
        compacted_at_ms > 0,
        "compacted_at_ms carries a CHECK for >= 0 and is backfilled from the clock, got {compacted_at_ms}"
    );

    // Exactly one row, and it is the id=1 singleton.
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM compaction_watermark")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec![1],
        "the watermark is a single row keyed at id = 1, not one row per old snapshot"
    );

    // The blob is gone.
    let leftover: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name = 'log_snapshots'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(leftover, 0, "0116 must drop the log_snapshots table");
}

/// The other half: a vault that never compacted must come out of 0116 with NO
/// watermark row.
#[tokio::test]
async fn compaction_watermark_0116_leaves_a_never_compacted_vault_empty_4699() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 115).await;

    // A crash-leftover pending row is NOT evidence of a completed compaction:
    // pre-0116 it meant a snapshot write that never reached 'complete'.
    sqlx::query(
        "INSERT INTO log_snapshots (id, status, up_to_hash, up_to_seqs, data) \
         VALUES ('01K0000000000000000PENDING', 'pending', 'h', '{\"dev-A\":3}', X'00')",
    )
    .execute(&pool)
    .await
    .unwrap();

    apply_migrations_to_head(&pool, 115).await;

    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM compaction_watermark")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        rows, 0,
        "#4699: with no COMPLETE snapshot there is no evidence the log was ever \
         trimmed, so 0116 must not seed a row"
    );
}

/// #4770 / migration 0117 — `idx_agenda_cache_date_source` exists and is what
/// the journal calendar's by-source count actually uses.
///
/// The index is the whole migration, so existence is only half the subject.
/// `agenda_cache`'s `PRIMARY KEY (date, block_id)` already leads on `date`, so
/// the query runs either way; what it cannot do is carry `source`, and that
/// costs a table lookup per matching row plus a `USE TEMP B-TREE FOR GROUP BY`
/// because the rows no longer arrive grouped. Those two plan properties are
/// what distinguish the fixed schema from the pre-fix one; the counts are the
/// representative-data half.
#[tokio::test]
async fn agenda_cache_0117_date_source_index_covers_the_by_source_count_4770() {
    let (pool, _dir) = test_pool().await;

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master \
         WHERE type = 'index' AND name = 'idx_agenda_cache_date_source'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "migration 0117 must create idx_agenda_cache_date_source exactly once"
    );

    // Two dates, two sources, so a plan that grouped wrongly would not survive
    // the count assertions either.
    let seeded = [
        ("2026-04-01", "scheduled"),
        ("2026-04-01", "scheduled"),
        ("2026-04-01", "deadline"),
        ("2026-04-02", "scheduled"),
    ];
    for (i, (date, source)) in seeded.iter().enumerate() {
        let block = format!("01HZ000000000000000004770{i}");
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'agenda')")
            .bind(&block)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, ?)")
            .bind(date)
            .bind(&block)
            .bind(source)
            .execute(&pool)
            .await
            .unwrap();
    }

    // The shape `count_agenda_batch_by_source_inner` issues (commands/agenda.rs),
    // with the space filter unscoped. A macro, not a `const`, so the plan
    // query below is one `concat!` of literals rather than a runtime `format!`
    // sqlx 0.9 would reject as dynamic SQL.
    macro_rules! by_source {
        () => {
            "SELECT ac.date, ac.source, COUNT(*) AS cnt \
             FROM agenda_cache ac \
             JOIN blocks b ON b.id = ac.block_id \
             WHERE ac.date IN (SELECT value FROM json_each(?1)) \
               AND b.deleted_at IS NULL \
               AND (?2 IS NULL OR b.space_id = ?2) \
             GROUP BY ac.date, ac.source"
        };
    }
    let dates = r#"["2026-04-01","2026-04-02"]"#;

    let mut rows: Vec<(String, String, i64)> = sqlx::query_as(by_source!())
        .bind(dates)
        .bind(Option::<String>::None)
        .fetch_all(&pool)
        .await
        .expect("the by-source count must read the seeded rows back");
    rows.sort();
    assert_eq!(
        rows,
        vec![
            ("2026-04-01".to_string(), "deadline".to_string(), 1),
            ("2026-04-01".to_string(), "scheduled".to_string(), 2),
            ("2026-04-02".to_string(), "scheduled".to_string(), 1),
        ],
        "each (date, source) pair must count its own rows"
    );

    let plan: Vec<(i64, i64, i64, String)> =
        sqlx::query_as(concat!("EXPLAIN QUERY PLAN ", by_source!()))
            .bind(dates)
            .bind(Option::<String>::None)
            .fetch_all(&pool)
            .await
            .unwrap();
    let detail = plan
        .iter()
        .map(|(_, _, _, d)| d.as_str())
        .collect::<Vec<_>>()
        .join(" | ");
    assert!(
        detail.contains("COVERING INDEX idx_agenda_cache_date_source"),
        "the by-source count must be answered from the index alone — the \
         (date, block_id) PRIMARY KEY does not carry `source`, which is the \
         whole reason 0117 exists; plan was {detail}"
    );
    assert!(
        !detail.contains("TEMP B-TREE"),
        "grouping by (date, source) must come out in index order, not through a \
         sort SQLite pays per calendar repaint; plan was {detail}"
    );
}

// ----------------------------------------------------------------------
// #4904 — migration 0118: sweep the `fts_blocks` rows whose block can no
// longer be indexed.
//
// #4733 stopped a delete from leaving a descendant's row behind, but nothing
// ever went back for the rows earlier deletes had already stranded. The one
// thing that would sweep them, `RebuildFtsIndex`, was then enqueued at boot
// only when `fts_blocks` was ENTIRELY empty — and a vault carrying residue is
// not.
// ----------------------------------------------------------------------

/// Migration 0118 must delete exactly the rows a from-base rebuild would not
/// produce — a soft-deleted block's, a purged block's, a content-NULL block's
/// — and leave every live indexed row alone.
///
/// Both arms matter. A sweep that took the live rows too would empty a real
/// vault's search index, and it would still pass an assertion that only
/// counted what went away.
#[tokio::test]
async fn migration_0118_sweeps_only_the_unindexable_fts_rows_4904() {
    let page = "PA000000000000000000000000";
    let live = "L0000000000000000000000001";
    let tombstoned = "D0000000000000000000000001";
    let content_null = "N0000000000000000000000001";
    let purged = "X0000000000000000000000001";

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 117).await;

    sqlx::query("INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'A', ?)")
        .bind(page)
        .bind(page)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position) \
         VALUES (?, 'content', 'still here', ?, ?, 1)",
    )
    .bind(live)
    .bind(page)
    .bind(page)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position, deleted_at) \
         VALUES (?, 'content', 'deleted before #4733', ?, ?, 2, 1600000000000)",
    )
    .bind(tombstoned)
    .bind(page)
    .bind(page)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position) \
         VALUES (?, 'content', NULL, ?, ?, 3)",
    )
    .bind(content_null)
    .bind(page)
    .bind(page)
    .execute(&pool)
    .await
    .unwrap();

    // `purged` deliberately gets no `blocks` row: the oracle's EXTRA arm
    // reports a row whose block is "tombstoned, gone from `blocks`, or its
    // content is NULL", and all three shapes are residue.
    for id in [page, live, tombstoned, content_null, purged] {
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, 'x')")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
    }

    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        before, 5,
        "seed: an upgrading vault reaches 0118 carrying a row for every id it \
         ever indexed, live or not"
    );

    apply_migrations_through(&pool, 117, 118).await;

    let mut kept: Vec<String> = sqlx::query_scalar("SELECT block_id FROM fts_blocks")
        .fetch_all(&pool)
        .await
        .unwrap();
    kept.sort();
    assert_eq!(
        kept,
        vec![live.to_owned(), page.to_owned()],
        "0118 must keep the row of every live block with content and drop the \
         soft-deleted, purged and content-NULL ones"
    );
}

/// #4551 / migration 0119 — `block_links.kind` is derived from the token in
/// the source's content for every pre-existing row, under the one rule the
/// reindexer and the mock share: `block_ref` iff the content carries the exact
/// `((target))` token. The four shapes below are the ones that tell the rule
/// apart from its plausible neighbours: `[[X]]` only, `((X))` only, both forms
/// on one pair (`block_ref` wins — the key holds one row), and the
/// mixed-delimiter `[[X))` that `ULID_LINK_RE` tolerates (`page_link`).
#[tokio::test]
async fn block_links_0119_kind_derives_from_content_4551() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 118).await;

    let target = "01HZ000000000000000000TGT1";
    let sources = [
        (
            "01HZ000000000000000000SRC1",
            "see [[01HZ000000000000000000TGT1]]",
        ),
        (
            "01HZ000000000000000000SRC2",
            "quote ((01HZ000000000000000000TGT1))",
        ),
        (
            "01HZ000000000000000000SRC3",
            "both [[01HZ000000000000000000TGT1]] and ((01HZ000000000000000000TGT1))",
        ),
        (
            "01HZ000000000000000000SRC4",
            "mixed [[01HZ000000000000000000TGT1))",
        ),
    ];
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'target')")
        .bind(target)
        .execute(&pool)
        .await
        .unwrap();
    for (id, content) in sources {
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', ?)")
            .bind(id)
            .bind(content)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(id)
            .bind(target)
            .execute(&pool)
            .await
            .expect("pre-0119 block_links has no kind column to fill");
    }

    apply_migrations_to_head(&pool, 118).await;

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT source_id, kind FROM block_links ORDER BY source_id")
            .fetch_all(&pool)
            .await
            .expect("read block_links.kind back after 0119");
    assert_eq!(
        rows,
        vec![
            (
                "01HZ000000000000000000SRC1".to_owned(),
                "page_link".to_owned()
            ),
            (
                "01HZ000000000000000000SRC2".to_owned(),
                "block_ref".to_owned()
            ),
            (
                "01HZ000000000000000000SRC3".to_owned(),
                "block_ref".to_owned()
            ),
            (
                "01HZ000000000000000000SRC4".to_owned(),
                "page_link".to_owned()
            ),
        ],
        "0119 keeps every pre-existing pair and derives its kind from the token: \
         `((X))` present → block_ref (also when `[[X]]` is present too), otherwise page_link"
    );
}

/// #4710 — 0120 recreates `property_definitions` to widen the `value_type`
/// CHECK. Every pre-existing declaration survives the copy, the table stays
/// STRICT, `url` becomes insertable, and the set stays closed.
#[tokio::test]
async fn property_definitions_0120_allow_url_preserves_rows_and_admits_url_4710() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 119).await;

    sqlx::query(
        "INSERT INTO property_definitions (key, value_type, options, created_at) VALUES \
             ('k4710_text', 'text', NULL, '2026-01-01T00:00:00Z'), \
             ('k4710_select', 'select', '[\"a\",\"b\"]', '2026-01-01T00:00:00Z'), \
             ('k4710_bool', 'boolean', NULL, '2026-01-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("seed pre-0120 declarations");
    sqlx::query(
        "INSERT INTO property_definitions (key, value_type, options, created_at) \
         VALUES ('k4710_early', 'url', NULL, '2026-01-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect_err("pre-0120 the CHECK must refuse 'url'");
    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM property_definitions")
        .fetch_one(&pool)
        .await
        .unwrap();

    // Through 0120 only: 0128 deletes the built-in rows this count includes.
    apply_migrations_through(&pool, 119, 120).await;

    let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM property_definitions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(after, before, "0120 copies every row, seeds included");
    let seeded: Vec<(String, String, Option<String>, String)> = sqlx::query_as(
        "SELECT key, value_type, options, created_at FROM property_definitions \
         WHERE key LIKE 'k4710_%' ORDER BY key",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        seeded,
        vec![
            (
                "k4710_bool".to_owned(),
                "boolean".to_owned(),
                None,
                "2026-01-01T00:00:00Z".to_owned()
            ),
            (
                "k4710_select".to_owned(),
                "select".to_owned(),
                Some("[\"a\",\"b\"]".to_owned()),
                "2026-01-01T00:00:00Z".to_owned()
            ),
            (
                "k4710_text".to_owned(),
                "text".to_owned(),
                None,
                "2026-01-01T00:00:00Z".to_owned()
            ),
        ],
        "every column survives 0120 verbatim"
    );
    let strict: i64 = sqlx::query_scalar(
        "SELECT strict FROM pragma_table_list WHERE name = 'property_definitions'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(strict, 1, "0120 keeps property_definitions STRICT (0043)");

    sqlx::query(
        "INSERT INTO property_definitions (key, value_type, options, created_at) \
         VALUES ('k4710_url', 'url', NULL, '2026-01-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("0120 admits 'url'");
    sqlx::query(
        "INSERT INTO property_definitions (key, value_type, options, created_at) \
         VALUES ('k4710_colour', 'colour', NULL, '2026-01-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect_err("0120 keeps the value_type set closed");
}

/// #5237 — 0121 rebuilds `tags_cache` as `UNIQUE (space_id, name)` and
/// recomputes it from the live blocks: the same name in two spaces is two rows
/// (the old vault-wide UNIQUE could hold only one), a byte-identical same-space
/// duplicate keeps the smallest id, `usage_count` counts live holders, the
/// table stays STRICT and the NOCASE prefix index survives the rebuild.
#[tokio::test]
async fn tags_cache_0121_unique_per_space_recomputes_rows_5237() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 120).await;

    let work = "01HZ00000000000000000SPWRK";
    let home = "01HZ00000000000000000SPHOM";
    for space in [work, home] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'space', ?)",
        )
        .bind(space)
        .bind(space)
        .execute(&pool)
        .await
        .expect("seed space page");
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(space)
            .execute(&pool)
            .await
            .expect("register space");
    }
    let todo_work = "01HZ0000000000000000TODOW1";
    let todo_home = "01HZ0000000000000000TODOH1";
    let todo_home_dup = "01HZ0000000000000000TODOH2";
    let todo_home_dead = "01HZ0000000000000000TODOHD";
    for (id, space, deleted_at) in [
        (todo_work, work, None),
        (todo_home, home, None),
        (todo_home_dup, home, None),
        (todo_home_dead, home, Some(1_i64)),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, space_id, deleted_at) \
             VALUES (?, 'tag', 'todo', ?, ?)",
        )
        .bind(id)
        .bind(space)
        .bind(deleted_at)
        .execute(&pool)
        .await
        .expect("seed tag");
    }
    // One live holder of Home's `todo`, one tombstoned holder of Work's.
    let holder = "01HZ0000000000000000HOLDER";
    let dead_holder = "01HZ0000000000000000HOLDRD";
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'note')")
        .bind(holder)
        .execute(&pool)
        .await
        .expect("seed holder");
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, deleted_at) VALUES (?, 'content', 'x', 1)",
    )
    .bind(dead_holder)
    .execute(&pool)
    .await
    .expect("seed dead holder");
    for (block, tag) in [(holder, todo_home), (dead_holder, todo_work)] {
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(block)
            .bind(tag)
            .execute(&pool)
            .await
            .expect("seed block_tags");
    }
    // The pre-0121 cache: the vault-wide UNIQUE admits one `todo`, so the
    // winner is cached and Home's own `todo` cannot be.
    sqlx::query(
        "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) \
         VALUES (?, 'todo', 0, '2026-01-01T00:00:00Z')",
    )
    .bind(todo_work)
    .execute(&pool)
    .await
    .expect("seed pre-0121 cache row");
    sqlx::query(
        "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) \
         VALUES (?, 'todo', 0, '2026-01-01T00:00:00Z')",
    )
    .bind(todo_home)
    .execute(&pool)
    .await
    .expect_err("pre-0121 `name` is UNIQUE across spaces — the #5237 premise");

    apply_migrations_to_head(&pool, 120).await;

    let rows: Vec<(String, Option<String>, String, i64)> = sqlx::query_as(
        "SELECT tag_id, space_id, name, usage_count FROM tags_cache ORDER BY tag_id",
    )
    .fetch_all(&pool)
    .await
    .expect("read tags_cache after 0121");
    assert_eq!(
        rows,
        vec![
            (
                todo_home.to_owned(),
                Some(home.to_owned()),
                "todo".to_owned(),
                1
            ),
            (
                todo_work.to_owned(),
                Some(work.to_owned()),
                "todo".to_owned(),
                0
            ),
        ],
        "0121 caches one `todo` per space with its live-holder count; the same-space \
         duplicate (larger id) and the deleted tag get no row"
    );
    let stamped: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tags_cache \
         WHERE updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        stamped, 2,
        "updated_at is in now_rfc3339()'s millisecond `Z` form"
    );
    let strict: i64 =
        sqlx::query_scalar("SELECT strict FROM pragma_table_list WHERE name = 'tags_cache'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(strict, 1, "0121 keeps tags_cache STRICT (0061)");
    let nocase_index: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master \
         WHERE type = 'index' AND name = 'idx_tags_cache_name_nocase'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(nocase_index, 1, "0121 recreates the 0050 prefix index");

    sqlx::query(
        "INSERT INTO tags_cache (tag_id, space_id, name, usage_count, updated_at) \
         VALUES (?, ?, 'todo', 0, '2026-01-01T00:00:00Z')",
    )
    .bind(todo_home_dup)
    .bind(home)
    .execute(&pool)
    .await
    .expect_err("0121 keeps a name unique WITHIN a space");
}

/// #5371 — 0123 adds the two Pages sort keys unfilled, and the page-row
/// rebuild (scheduled at boot while a row is unfilled) is their backfill:
/// SQLite cannot compute the NFKD `title_sort_key`. `last_edited_ms` is the
/// newest op on any block of the page, the child's here.
#[tokio::test]
async fn pages_cache_0123_sort_keys_fill_from_the_page_row_rebuild_5371() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 122).await;

    let page = "01J00000000000000000PAGE5A";
    let child = "01J00000000000000000CHDX5A";
    sqlx::query("INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', ?, ?)")
        .bind(page)
        .bind("Émile")
        .bind(page)
        .execute(&pool)
        .await
        .expect("seed page");
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id) \
         VALUES (?, 'content', 'body', ?, ?)",
    )
    .bind(child)
    .bind(page)
    .bind(page)
    .execute(&pool)
    .await
    .expect("seed child");
    for (seq, block_id, created_at) in [(1_i64, page, 1_000_i64), (2, child, 5_000)] {
        sqlx::query(
            "INSERT INTO op_log (seq, device_id, op_type, payload, created_at, hash, block_id) \
             VALUES (?, 'dev', 'edit_block', '{}', ?, 'h', ?)",
        )
        .bind(seq)
        .bind(created_at)
        .bind(block_id)
        .execute(&pool)
        .await
        .expect("seed op");
    }
    sqlx::query("INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Émile', 7)")
        .bind(page)
        .execute(&pool)
        .await
        .expect("seed pre-0123 row");

    apply_migrations_to_head(&pool, 122).await;

    let read = || {
        sqlx::query_as::<_, (String, i64, i64)>(
            "SELECT title_sort_key, last_edited_ms, updated_at FROM pages_cache WHERE page_id = ?",
        )
        .bind(page)
        .fetch_one(&pool)
    };
    assert_eq!(
        read().await.unwrap(),
        (String::new(), 0, 7),
        "0123 leaves both keys at their unfilled defaults"
    );

    agaric_store::cache::rebuild_pages_cache(&pool)
        .await
        .expect("page-row rebuild");
    assert_eq!(
        read().await.unwrap(),
        ("emile".to_owned(), 5_000, 7),
        "the rebuild fills the NFKD key and the child's newest op, and keeps the \
         unchanged title's updated_at"
    );
}

/// #5371 — `page_opens` is STRICT, rejects a negative stamp, and goes with
/// its page on a hard delete.
#[tokio::test]
async fn page_opens_0123_is_strict_checked_and_cascades_5371() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 122).await;
    let page = "01J00000000000000000PAGE5B";
    sqlx::query("INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'P', ?)")
        .bind(page)
        .bind(page)
        .execute(&pool)
        .await
        .expect("seed page");
    apply_migrations_to_head(&pool, 122).await;

    let strict: i64 =
        sqlx::query_scalar("SELECT strict FROM pragma_table_list WHERE name = 'page_opens'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(strict, 1, "page_opens is STRICT");
    sqlx::query("INSERT INTO page_opens (page_id, opened_ms) VALUES (?, -1)")
        .bind(page)
        .execute(&pool)
        .await
        .expect_err("opened_ms >= 0");
    sqlx::query("INSERT INTO page_opens (page_id, opened_ms) VALUES (?, 42)")
        .bind(page)
        .execute(&pool)
        .await
        .expect("record an open");
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(page)
        .execute(&pool)
        .await
        .expect("hard-delete the page");
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM page_opens")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0, "the open goes with its page (ON DELETE CASCADE)");
}
/// #5426 — 0122 adds `page_link_cache.space_id` and backfills it on an
/// upgrading vault's rows with the writers' rule: the space both pages share,
/// NULL for an edge between spaces, an edge with a space-less end, or an end
/// that is not a page (a tag source, a content target). Edge counts survive,
/// the scoped read's index replaces the unscoped one, and the read itself
/// finds the same-space edge.
#[tokio::test]
async fn page_link_cache_0122_space_id_backfills_the_shared_space_5426() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 121).await;

    let space_a = "01HZ00000000000000000SPA0A";
    let space_b = "01HZ00000000000000000SPA0B";
    for space in [space_a, space_b] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'space', ?)",
        )
        .bind(space)
        .bind(space)
        .execute(&pool)
        .await
        .expect("seed space page");
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(space)
            .execute(&pool)
            .await
            .expect("register space");
    }
    let a1 = "01HZ0000000000000000PAGEA1";
    let a2 = "01HZ0000000000000000PAGEA2";
    let b1 = "01HZ0000000000000000PAGEB1";
    let spaceless = "01HZ0000000000000000PAGENS";
    for (page, space) in [
        (a1, Some(space_a)),
        (a2, Some(space_a)),
        (b1, Some(space_b)),
        (spaceless, None),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?, 'page', 'page', ?, ?)",
        )
        .bind(page)
        .bind(page)
        .bind(space)
        .execute(&pool)
        .await
        .expect("seed page");
    }
    let tag = "01HZ0000000000000000TAGSRC";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, space_id) VALUES (?, 'tag', 'tag', ?)",
    )
    .bind(tag)
    .bind(space_a)
    .execute(&pool)
    .await
    .expect("seed tag");
    let note = "01HZ0000000000000000NOTEA2";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id) \
         VALUES (?, 'content', 'note', ?, ?, ?)",
    )
    .bind(note)
    .bind(a2)
    .bind(a2)
    .bind(space_a)
    .execute(&pool)
    .await
    .expect("seed content target");
    for (source, target, edge_count, tgt_is_page) in [
        (a1, a2, 2_i64, 1_i64),
        (a1, b1, 1, 1),
        (b1, a1, 1, 1),
        (a1, spaceless, 1, 1),
        (spaceless, a1, 1, 1),
        (tag, a2, 1, 1),
        (a1, note, 1, 0),
    ] {
        sqlx::query(
            "INSERT INTO page_link_cache \
                 (source_page_id, target_page_id, edge_count, src_deleted, tgt_deleted, \
                  tgt_is_page) \
             VALUES (?, ?, ?, 0, 0, ?)",
        )
        .bind(source)
        .bind(target)
        .bind(edge_count)
        .bind(tgt_is_page)
        .execute(&pool)
        .await
        .expect("seed pre-0122 cache row");
    }

    apply_migrations_through(&pool, 121, 122).await;

    let rows: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT source_page_id, target_page_id, edge_count, space_id \
         FROM page_link_cache ORDER BY source_page_id, target_page_id",
    )
    .fetch_all(&pool)
    .await
    .expect("read backfilled rows");
    let row = |source: &str, target: &str, edge_count: i64, space: Option<&str>| {
        (
            source.to_owned(),
            target.to_owned(),
            edge_count,
            space.map(str::to_owned),
        )
    };
    assert_eq!(
        rows,
        vec![
            row(a1, note, 1, None),
            row(a1, a2, 2, Some(space_a)),
            row(a1, b1, 1, None),
            row(a1, spaceless, 1, None),
            row(b1, a1, 1, None),
            row(spaceless, a1, 1, None),
            row(tag, a2, 1, None),
        ],
        "only the page-to-page edge inside one space carries that space"
    );

    let indexes: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master \
         WHERE type = 'index' AND tbl_name = 'page_link_cache' AND name LIKE 'idx_%' \
         ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .expect("list page_link_cache indexes");
    assert_eq!(
        indexes,
        vec![
            "idx_page_link_cache_space".to_owned(),
            "idx_page_link_cache_target".to_owned()
        ],
        "0122 adds the space index and drops the unscoped read's"
    );

    apply_migrations_to_head(&pool, 122).await;
    let response = crate::commands::pages::links::list_page_links_inner(
        &pool,
        &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
            space_a,
        )),
        None,
    )
    .await
    .expect("scoped read after the upgrade");
    let edges: Vec<(String, String, i64)> = response
        .edges
        .iter()
        .map(|e| {
            (
                e.source_id.as_str().to_owned(),
                e.target_id.as_str().to_owned(),
                e.ref_count,
            )
        })
        .collect();
    assert_eq!(
        edges,
        vec![(a1.to_owned(), a2.to_owned(), 2)],
        "the scoped read must find the backfilled same-space edge and nothing else"
    );
}

/// #5371 — 0124 adds `pages_cache.space_id` and backfills it from each row's
/// page (NULL for a space-less page), adds the per-sort indexes, and the
/// Pages list, which now reads the space from the cache row, lists each
/// upgraded page in its own space.
#[tokio::test]
async fn pages_cache_0124_space_id_backfills_from_the_page_5371() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 123).await;

    let space_a = "01HZ00000000000000000SPA4A";
    let space_b = "01HZ00000000000000000SPA4B";
    for space in [space_a, space_b] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'space', ?)",
        )
        .bind(space)
        .bind(space)
        .execute(&pool)
        .await
        .expect("seed space page");
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(space)
            .execute(&pool)
            .await
            .expect("register space");
    }
    let in_a = "01HZ0000000000000000PAGE4A";
    let in_b = "01HZ0000000000000000PAGE4B";
    let spaceless = "01HZ0000000000000000PAGE4N";
    for (page, space) in [
        (in_a, Some(space_a)),
        (in_b, Some(space_b)),
        (spaceless, None),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?, 'page', ?, ?, ?)",
        )
        .bind(page)
        .bind(page)
        .bind(page)
        .bind(space)
        .execute(&pool)
        .await
        .expect("seed page");
        sqlx::query(
            "INSERT INTO pages_cache (page_id, title, title_sort_key, last_edited_ms, updated_at) \
             VALUES (?, ?, ?, 1, 1)",
        )
        .bind(page)
        .bind(page)
        .bind(page.to_lowercase())
        .execute(&pool)
        .await
        .expect("seed pre-0124 cache row");
    }

    apply_migrations_through(&pool, 123, 124).await;

    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT page_id, space_id FROM pages_cache ORDER BY page_id")
            .fetch_all(&pool)
            .await
            .expect("read backfilled rows");
    assert_eq!(
        rows,
        vec![
            (in_a.to_owned(), Some(space_a.to_owned())),
            (in_b.to_owned(), Some(space_b.to_owned())),
            (spaceless.to_owned(), None),
        ],
        "each row carries its page's space"
    );

    let indexes: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master \
         WHERE type = 'index' AND tbl_name IN ('pages_cache', 'page_opens') \
           AND name LIKE 'idx_%' \
         ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .expect("list indexes");
    assert_eq!(
        indexes,
        [
            "idx_page_opens_opened",
            "idx_pages_cache_space_content",
            "idx_pages_cache_space_created",
            "idx_pages_cache_space_edited",
            "idx_pages_cache_space_linked",
            "idx_pages_cache_space_title",
            "idx_pages_cache_title_nocase",
        ],
        "0124 adds one index per sort"
    );

    apply_migrations_to_head(&pool, 124).await;
    for (space, page) in [(space_a, in_a), (space_b, in_b)] {
        let response = crate::commands::pages::list_pages_with_metadata_inner(
            &pool,
            crate::commands::pages::ListPagesWithMetadataFilter {
                sort: crate::commands::pages::PageSort::Alphabetical,
                space_id: space.to_owned(),
                filters: Vec::new(),
            },
            None,
            Some(50),
        )
        .await
        .expect("list after the upgrade");
        let ids: Vec<&str> = response.items.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, [page], "space {space} lists its upgraded page");
    }
}

/// #5667 — `mcp_agents` is STRICT and round-trips an agent; a name another
/// agent holds in a different letter case, a token another agent holds, a
/// mode outside the two, a space list that is not a JSON array and a negative
/// stamp are refused.
#[tokio::test]
async fn mcp_agents_0125_round_trips_an_agent_5667() {
    let (pool, _dir) = test_pool().await;
    let strict: i64 =
        sqlx::query_scalar("SELECT strict FROM pragma_table_list WHERE name = 'mcp_agents'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(strict, 1, "mcp_agents is STRICT");

    let insert = "INSERT INTO mcp_agents (id, name, mode, space_ids, token, created_at_ms) \
                  VALUES (?, ?, ?, ?, ?, 7)";
    sqlx::query(insert)
        .bind("01J0000000000000000AGENT01")
        .bind("Planner")
        .bind("read_write")
        .bind(r#"["01J0000000000000000SPACE1"]"#)
        .bind("agt_one")
        .execute(&pool)
        .await
        .expect("insert an agent");
    let row: (String, String, Option<String>, String, i64, Option<i64>) = sqlx::query_as(
        "SELECT name, mode, space_ids, token, created_at_ms, last_used_ms FROM mcp_agents",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        row,
        (
            "Planner".to_owned(),
            "read_write".to_owned(),
            Some(r#"["01J0000000000000000SPACE1"]"#.to_owned()),
            "agt_one".to_owned(),
            7,
            None,
        ),
        "the agent reads back as written"
    );

    for (id, name, mode, spaces, token, what) in [
        (
            "A2",
            "planner",
            "read_only",
            None,
            "agt_two",
            "a case-variant name",
        ),
        ("A3", "Reader", "admin", None, "agt_three", "mode 'admin'"),
        (
            "A4",
            "Reader",
            "read_only",
            Some(r#""x""#),
            "agt_four",
            "a non-array space list",
        ),
    ] {
        sqlx::query(insert)
            .bind(id)
            .bind(name)
            .bind(mode)
            .bind(spaces)
            .bind(token)
            .execute(&pool)
            .await
            .expect_err(what);
    }
    // Each row is valid but for the one constraint it names.
    for (sql, what) in [
        (
            "INSERT INTO mcp_agents (id, name, mode, token, created_at_ms) \
             VALUES ('A5', 'Twin', 'read_only', 'agt_one', 7)",
            "a token another agent holds",
        ),
        (
            "INSERT INTO mcp_agents (id, name, mode, token, created_at_ms) \
             VALUES ('A6', 'Early', 'read_only', 'agt_six', -1)",
            "a negative created_at_ms",
        ),
        (
            "INSERT INTO mcp_agents (id, name, mode, token, created_at_ms, last_used_ms) \
             VALUES ('A7', 'Used', 'read_only', 'agt_seven', 7, -1)",
            "a negative last_used_ms",
        ),
    ] {
        sqlx::query(sql).execute(&pool).await.expect_err(what);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mcp_agents")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1, "only the first agent was stored");
}

/// #5712 — `sync_deferred_purges` is STRICT, takes only an id `blocks` holds,
/// and goes with its block on a hard delete.
#[tokio::test]
async fn sync_deferred_purges_0126_is_strict_and_cascades_with_its_block_5712() {
    let (pool, _dir) = test_pool().await;
    let strict: i64 = sqlx::query_scalar(
        "SELECT strict FROM pragma_table_list WHERE name = 'sync_deferred_purges'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(strict, 1, "sync_deferred_purges is STRICT");
    let block = "01J00000000000000000BK5712";
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'x')")
        .bind(block)
        .execute(&pool)
        .await
        .expect("seed block");
    sqlx::query(
        "INSERT INTO sync_deferred_purges (block_id) VALUES ('01J0000000000000000NOBLOCK')",
    )
    .execute(&pool)
    .await
    .expect_err("an id blocks does not hold is refused");
    sqlx::query("INSERT INTO sync_deferred_purges (block_id) VALUES (?)")
        .bind(block)
        .execute(&pool)
        .await
        .expect("defer the block");
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(block)
        .execute(&pool)
        .await
        .expect("hard-delete the block");
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sync_deferred_purges")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0, "the row goes with its block (ON DELETE CASCADE)");
}

/// #5371 — 0127 raises each `pages_cache.last_edited_ms` below its page's
/// newest op to that op, whichever block of the page it is on. A row already
/// above it keeps its value, since the column only ever rises, and a row still
/// at 0123's unfilled 0 stays there for the boot-scheduled rebuild to fill.
#[tokio::test]
async fn pages_cache_0127_last_edited_rises_to_the_newest_op_on_the_page_5371() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 126).await;

    let stamped = "01J00000000000000000PAGE8S";
    let child_of = "01J00000000000000000PAGE8C";
    let child = "01J00000000000000000CHLD8C";
    let ahead = "01J00000000000000000PAGE8A";
    let unfilled = "01J00000000000000000PAGE8U";
    for page in [stamped, child_of, ahead, unfilled] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', ?, ?)",
        )
        .bind(page)
        .bind(page)
        .bind(page)
        .execute(&pool)
        .await
        .expect("seed page");
    }
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id) \
         VALUES (?, 'content', 'body', ?, ?)",
    )
    .bind(child)
    .bind(child_of)
    .bind(child_of)
    .execute(&pool)
    .await
    .expect("seed child");
    let ops = [
        (stamped, 1_000_i64),
        (stamped, 1_002),
        (child_of, 2_000),
        (child, 5_000),
        (ahead, 3_000),
        (unfilled, 4_000),
    ];
    for (seq, (block_id, created_at)) in (1_i64..).zip(ops) {
        sqlx::query(
            "INSERT INTO op_log (seq, device_id, op_type, payload, created_at, hash, block_id) \
             VALUES (?, 'dev', 'edit_block', '{}', ?, 'h', ?)",
        )
        .bind(seq)
        .bind(created_at)
        .bind(block_id)
        .execute(&pool)
        .await
        .expect("seed op");
    }
    for (page, last_edited) in [
        (stamped, 1_000_i64),
        (child_of, 2_000),
        (ahead, 9_000),
        (unfilled, 0),
    ] {
        sqlx::query(
            "INSERT INTO pages_cache (page_id, title, title_sort_key, last_edited_ms, updated_at) \
             VALUES (?, ?, ?, ?, 1)",
        )
        .bind(page)
        .bind(page)
        .bind(page.to_lowercase())
        .bind(last_edited)
        .execute(&pool)
        .await
        .expect("seed pre-0127 row");
    }

    apply_migrations_through(&pool, 126, 127).await;

    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT page_id, last_edited_ms FROM pages_cache ORDER BY page_id")
            .fetch_all(&pool)
            .await
            .expect("read healed rows");
    assert_eq!(
        rows,
        vec![
            (ahead.to_owned(), 9_000),
            (child_of.to_owned(), 5_000),
            (stamped.to_owned(), 1_002),
            (unfilled.to_owned(), 0),
        ],
        "a row below its page's newest op rises to it, its own op or a child's; \
         a row above it, or still unfilled, keeps its value"
    );
}

/// #5841 — 0128 deletes every built-in definition row and the seeded `due`.
/// A vault that customised `priority` keeps the level a block holds, the
/// fixed options then refuse writing it again, and a value held under `due`
/// stays as an undeclared property.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn property_definitions_0128_drops_builtin_rows_and_keeps_their_values_5841() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 127).await;

    sqlx::query(
        "UPDATE property_definitions SET options = '[\"P0\",\"1\",\"2\",\"3\"]' \
         WHERE key = 'priority'",
    )
    .execute(&pool)
    .await
    .expect("customise the priority levels");
    let block = "01J00000000000000000BK5841";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, priority) \
         VALUES (?, 'content', 'urgent', 'P0')",
    )
    .bind(block)
    .execute(&pool)
    .await
    .expect("seed a block at the custom level");
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_date) VALUES (?, 'due', '2026-05-01')",
    )
    .bind(block)
    .execute(&pool)
    .await
    .expect("seed a value under `due`");

    apply_migrations_through(&pool, 127, 128).await;

    let keys: Vec<String> = sqlx::query_scalar("SELECT key FROM property_definitions ORDER BY key")
        .fetch_all(&pool)
        .await
        .expect("read the remaining definitions");
    assert_eq!(
        keys,
        ["assignee", "effort", "location", "status", "url"],
        "only the user-editable seeds are left as rows"
    );
    let priority: Option<String> = sqlx::query_scalar("SELECT priority FROM blocks WHERE id = ?")
        .bind(block)
        .fetch_one(&pool)
        .await
        .expect("read the block's priority");
    assert_eq!(priority.as_deref(), Some("P0"), "the stored level survives");
    let due: Option<String> = sqlx::query_scalar(
        "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'due'",
    )
    .bind(block)
    .fetch_one(&pool)
    .await
    .expect("the `due` value survives");
    assert_eq!(
        due.as_deref(),
        Some("2026-05-01"),
        "the `due` value is untouched"
    );

    let materializer = crate::materializer::Materializer::new(pool.clone());
    let err = crate::commands::set_priority_inner(
        &pool,
        "dev-5841",
        &materializer,
        agaric_core::ulid::ActiveBlockId::from(block.to_owned()),
        Some("P0".to_owned()),
    )
    .await
    .expect_err("the fixed levels refuse P0");
    assert!(
        matches!(err, agaric_core::error::AppError::Validation { .. })
            && err.to_string().contains("allowed options"),
        "refused by the options check, got {err:?}"
    );
    let priority: Option<String> = sqlx::query_scalar("SELECT priority FROM blocks WHERE id = ?")
        .bind(block)
        .fetch_one(&pool)
        .await
        .expect("re-read the block's priority");
    assert_eq!(
        priority.as_deref(),
        Some("P0"),
        "the refusal leaves the stored level"
    );
}

/// #5841 S0.5 — 0129 keys `property_definitions` by `(space_id, key)` and
/// copies every definition into every registered space, a trashed one
/// included, keeping each row's type, options and creation time. The table
/// stays STRICT, and a key may be declared differently per space.
#[tokio::test]
async fn property_definitions_0129_copies_every_row_into_every_space_5841() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 128).await;

    const LIVE_A: &str = "01J000000000000000000SPCA1";
    const LIVE_B: &str = "01J000000000000000000SPCB2";
    const TRASHED: &str = "01J000000000000000000SPCT3";
    for (space, deleted_at) in [(LIVE_A, None), (LIVE_B, None), (TRASHED, Some(1_000_i64))] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, deleted_at) \
             VALUES (?, 'page', 'space', ?, ?)",
        )
        .bind(space)
        .bind(space)
        .bind(deleted_at)
        .execute(&pool)
        .await
        .expect("seed a space block");
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(space)
            .execute(&pool)
            .await
            .expect("register the space");
    }
    sqlx::query(
        "INSERT INTO property_definitions (key, value_type, options, created_at) \
         VALUES ('estimate', 'number', NULL, '2026-02-01T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("seed a user definition");
    let before: Vec<(String, String, Option<String>, String)> = sqlx::query_as(
        "SELECT key, value_type, options, created_at FROM property_definitions ORDER BY key",
    )
    .fetch_all(&pool)
    .await
    .expect("read the definitions before");
    assert_eq!(
        before.len(),
        6,
        "the five seeds 0128 kept, and the user's own"
    );

    apply_migrations_through(&pool, 128, 129).await;

    let after: Vec<(String, String, String, Option<String>, String)> = sqlx::query_as(
        "SELECT space_id, key, value_type, options, created_at FROM property_definitions \
         ORDER BY space_id, key",
    )
    .fetch_all(&pool)
    .await
    .expect("read the definitions after");
    let expected: Vec<(String, String, String, Option<String>, String)> = [LIVE_A, LIVE_B, TRASHED]
        .iter()
        .flat_map(|space| {
            before
                .iter()
                .map(move |(key, value_type, options, created_at)| {
                    (
                        (*space).to_owned(),
                        key.clone(),
                        value_type.clone(),
                        options.clone(),
                        created_at.clone(),
                    )
                })
        })
        .collect();
    assert_eq!(
        after, expected,
        "every definition is copied into every space, the trashed one included"
    );

    let strict: i64 = sqlx::query_scalar(
        "SELECT strict FROM pragma_table_list WHERE name = 'property_definitions'",
    )
    .fetch_one(&pool)
    .await
    .expect("read the STRICT flag");
    assert_eq!(strict, 1, "0129 keeps property_definitions STRICT");
    sqlx::query(
        "UPDATE property_definitions SET value_type = 'text' \
         WHERE space_id = ? AND key = 'estimate'",
    )
    .bind(LIVE_B)
    .execute(&pool)
    .await
    .expect("one space may retype a key");
    let types: Vec<String> = sqlx::query_scalar(
        "SELECT value_type FROM property_definitions WHERE key = 'estimate' ORDER BY space_id",
    )
    .fetch_all(&pool)
    .await
    .expect("read `estimate` per space");
    assert_eq!(
        types,
        ["number", "text", "number"],
        "each space holds its own row for the key"
    );
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, 'estimate', 'number', 'x')",
    )
    .bind(LIVE_A)
    .execute(&pool)
    .await
    .expect_err("(space_id, key) is the key");
}

/// #6522 — 0130 drops `idx_op_log_block_id`, a prefix of
/// `idx_op_log_block_created`, and `idx_loro_doc_state_updated_at`, which no
/// query reads. Every row stays, and a block's ops are still found by
/// `block_id`.
#[tokio::test]
async fn op_log_0130_drops_redundant_indexes_and_keeps_rows_6522() {
    const DROPPED: &str = "SELECT name FROM sqlite_master WHERE type = 'index' \
         AND name IN ('idx_op_log_block_id', 'idx_loro_doc_state_updated_at') ORDER BY name";
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 129).await;
    let before: Vec<String> = sqlx::query_scalar(DROPPED).fetch_all(&pool).await.unwrap();
    assert_eq!(
        before,
        ["idx_loro_doc_state_updated_at", "idx_op_log_block_id"],
        "both indexes exist before 0130"
    );
    for (seq, block_id) in [(1_i64, "BLK_A"), (2, "BLK_B"), (3, "BLK_A")] {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
             VALUES ('dev', ?, 'h', 'edit_block', '{}', ?, ?)",
        )
        .bind(seq)
        .bind(1_000 + seq)
        .bind(block_id)
        .execute(&pool)
        .await
        .expect("seed op");
    }
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
         VALUES ('SPACE_A', x'00', 5, 2)",
    )
    .execute(&pool)
    .await
    .expect("seed snapshot");

    apply_migrations_through(&pool, 129, 130).await;

    let after: Vec<String> = sqlx::query_scalar(DROPPED).fetch_all(&pool).await.unwrap();
    assert!(after.is_empty(), "0130 drops both indexes, left {after:?}");
    let seqs: Vec<i64> =
        sqlx::query_scalar("SELECT seq FROM op_log WHERE block_id = 'BLK_A' ORDER BY seq")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(seqs, [1, 3], "a block's ops are still found by block_id");
    let snapshot: (String, i64, i64) =
        sqlx::query_as("SELECT space_id, updated_at, op_count FROM loro_doc_state")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        snapshot,
        ("SPACE_A".to_owned(), 5, 2),
        "the snapshot row stays"
    );
}

/// #6534 — 0131 indexes the block-id column of the search index's shadow
/// table in place: an upgrading vault keeps every row, a duplicate included
/// (nothing in the schema forbids one, so the index cannot be unique), and
/// search still finds them. Removing one block then takes that block's rows
/// and no other.
#[tokio::test]
async fn fts_blocks_0131_block_id_index_keeps_existing_rows_6534() {
    const ROWS: [(&str, &str); 4] = [
        ("B0000000000000000000000001", "first block"),
        ("B0000000000000000000000002", "second block"),
        ("B0000000000000000000000002", "second block again"),
        ("B0000000000000000000000003", "会議室の予約"),
    ];
    let rows = |pool: SqlitePool| async move {
        sqlx::query_as::<_, (String, String)>(
            "SELECT block_id, stripped FROM fts_blocks ORDER BY block_id, stripped",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let seeded: Vec<(String, String)> = ROWS
        .iter()
        .map(|(id, text)| ((*id).to_owned(), (*text).to_owned()))
        .collect();

    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 130).await;
    for (id, stripped) in ROWS {
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
            .bind(id)
            .bind(stripped)
            .execute(&pool)
            .await
            .unwrap();
    }

    apply_migrations_through(&pool, 130, 131).await;

    assert_eq!(rows(pool.clone()).await, seeded);
    let indexed_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_index_info('idx_fts_blocks_content_block')")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(indexed_columns, ["c0"]);
    let hits: Vec<String> =
        sqlx::query_scalar("SELECT block_id FROM fts_blocks WHERE fts_blocks MATCH '\"会議室\"'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(hits, ["B0000000000000000000000003"]);

    agaric_store::fts::remove_fts_for_block(&pool, "B0000000000000000000000002")
        .await
        .unwrap();
    assert_eq!(
        rows(pool.clone()).await,
        [seeded[0].clone(), seeded[3].clone()]
    );
}

/// #6521 — `loro_doc_delta` is STRICT, reads its rows back in the order they
/// were saved, and never hands a deleted id out again: a snapshot pass names
/// the rows it covers as "every id up to the one I read", so a reused id would
/// let it delete a row saved after it read.
#[tokio::test]
async fn loro_doc_delta_0132_keeps_save_order_and_never_reuses_an_id_6521() {
    let (pool, _dir) = test_pool().await;
    let strict: i64 =
        sqlx::query_scalar("SELECT strict FROM pragma_table_list WHERE name = 'loro_doc_delta'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(strict, 1, "loro_doc_delta is STRICT");

    let save = "INSERT INTO loro_doc_delta (space_id, bytes) VALUES (?, ?) RETURNING id";
    let mut ids = Vec::new();
    for (space, bytes) in [
        ("SPACE_A", b"one"),
        ("SPACE_B", b"two"),
        ("SPACE_A", b"six"),
    ] {
        let id: i64 = sqlx::query_scalar(save)
            .bind(space)
            .bind(bytes.as_slice())
            .fetch_one(&pool)
            .await
            .expect("save a delta");
        ids.push(id);
    }
    let rows: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT space_id, bytes FROM loro_doc_delta ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        [
            ("SPACE_A".to_owned(), b"one".to_vec()),
            ("SPACE_B".to_owned(), b"two".to_vec()),
            ("SPACE_A".to_owned(), b"six".to_vec()),
        ],
        "the rows read back as saved, in the order they were saved"
    );

    sqlx::query("DELETE FROM loro_doc_delta")
        .execute(&pool)
        .await
        .unwrap();
    let after_a_pass: i64 = sqlx::query_scalar(save)
        .bind("SPACE_A")
        .bind(b"new".as_slice())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        after_a_pass,
        ids[2] + 1,
        "a row saved after every earlier one was deleted takes the next id"
    );
}

/// The `block_properties` rows as `(block_id, key, text, num, date, ref,
/// bool)`, in primary-key order.
type PropertyRows = Vec<(
    String,
    String,
    Option<String>,
    Option<f64>,
    Option<String>,
    Option<String>,
    Option<i64>,
)>;

async fn property_rows_6741(pool: &SqlitePool) -> PropertyRows {
    sqlx::query_as(
        "SELECT block_id, key, value_text, value_num, value_date, value_ref, value_bool \
         FROM block_properties ORDER BY block_id, key",
    )
    .fetch_all(pool)
    .await
    .expect("read block_properties")
}

/// `block_properties`' indexes as `(name, sql)` and its foreign keys as
/// `(from, table, to, on_delete)`.
async fn property_table_shape_6741(
    pool: &SqlitePool,
) -> (Vec<(String, String)>, Vec<(String, String, String, String)>) {
    let indexes = sqlx::query_as(
        "SELECT name, sql FROM sqlite_master \
         WHERE type = 'index' AND tbl_name = 'block_properties' AND sql IS NOT NULL \
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .expect("read the indexes");
    let foreign_keys = sqlx::query_as(
        "SELECT \"from\", \"table\", \"to\", on_delete \
         FROM pragma_foreign_key_list('block_properties') ORDER BY \"from\"",
    )
    .fetch_all(pool)
    .await
    .expect("read the foreign keys");
    (indexes, foreign_keys)
}

/// #6741 — 0133 rebuilds `block_properties` to add `value_list`. Over a
/// populated vault every row, index and foreign key survives, 0089's
/// `spaces_register_is_space` trigger (which the DROP removes) registers a
/// new space again, and the new column holds only a non-empty JSON array that
/// counts as the row's one value. Existing definitions read `multiple = 0`.
#[tokio::test]
async fn block_properties_0133_value_list_preserves_rows_and_is_space_trigger_6741() {
    const SPACE: &str = "01J0000000000000000SPC6741";
    const HOLDER: &str = "01J0000000000000000HLD6741";
    const TARGET: &str = "01J0000000000000000TGT6741";
    const LATER: &str = "01J0000000000000000NEW6741";
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 132).await;

    for (id, block_type) in [(SPACE, "page"), (HOLDER, "content"), (TARGET, "page")] {
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, 'seed')")
            .bind(id)
            .bind(block_type)
            .execute(&pool)
            .await
            .expect("seed a block");
    }
    for sql in [
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?1, 'is_space', 'true')",
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?2, 'author', 'Le Guin')",
        "INSERT INTO block_properties (block_id, key, value_num) VALUES (?2, 'pages', 387.5)",
        "INSERT INTO block_properties (block_id, key, value_date) VALUES (?2, 'read', '2026-10-31')",
        "INSERT INTO block_properties (block_id, key, value_ref) VALUES (?2, 'related', ?3)",
        "INSERT INTO block_properties (block_id, key, value_bool) VALUES (?2, 'owned', 0)",
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at) \
         VALUES (?1, 'stage', 'select', '[\"draft\"]', '2026-01-01T00:00:00.000Z')",
    ] {
        sqlx::query(sql)
            .bind(SPACE)
            .bind(HOLDER)
            .bind(TARGET)
            .execute(&pool)
            .await
            .expect("seed a pre-0133 row");
    }
    let rows_before = property_rows_6741(&pool).await;
    assert_eq!(
        rows_before.len(),
        6,
        "one row per value column, and is_space"
    );
    let shape_before = property_table_shape_6741(&pool).await;
    assert_eq!(shape_before.0.len(), 6, "the six indexes 0088 left");

    apply_migrations_through(&pool, 132, 133).await;

    assert_eq!(
        property_rows_6741(&pool).await,
        rows_before,
        "every row survives the rebuild, value for value"
    );
    assert_eq!(
        property_table_shape_6741(&pool).await,
        shape_before,
        "the indexes and foreign keys are the ones the table had"
    );
    let lists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE value_list IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(lists, 0, "no copied row holds a list");
    let violations: Vec<(String,)> =
        sqlx::query_as("SELECT \"table\" FROM pragma_foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(
        violations.is_empty(),
        "no dangling reference: {violations:?}"
    );
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(integrity, "ok");
    let (strict, multiple): (i64, i64) = (
        sqlx::query_scalar("SELECT strict FROM pragma_table_list WHERE name = 'block_properties'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        sqlx::query_scalar("SELECT multiple FROM property_definitions WHERE key = 'stage'")
            .fetch_one(&pool)
            .await
            .unwrap(),
    );
    assert_eq!(
        (strict, multiple),
        (1, 0),
        "still STRICT; a definition holds one value"
    );

    // The trigger the DROP removed: a new `is_space` row registers its block.
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'page', 'Later')")
        .bind(LATER)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'is_space', 'true')",
    )
    .bind(LATER)
    .execute(&pool)
    .await
    .unwrap();
    let spaces: Vec<String> = sqlx::query_scalar("SELECT id FROM spaces ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(spaces, [LATER, SPACE], "the old space and the new one");

    // `value_list` takes a non-empty JSON array, alone in its row.
    let insert = "INSERT INTO block_properties (block_id, key, value_text, value_list) \
                  VALUES (?, ?, ?, ?)";
    sqlx::query(insert)
        .bind(HOLDER)
        .bind("authors")
        .bind(None::<&str>)
        .bind(r#"["Smith, John",2]"#)
        .execute(&pool)
        .await
        .expect("a list of strings and numbers is stored");
    for (key, text, list) in [
        ("l1", None, "not json"),
        ("l2", None, r#"{"a":1}"#),
        ("l3", None, "[]"),
        ("l4", None, "3"),
        ("l5", Some("text"), r#"["a"]"#),
    ] {
        let refused = sqlx::query(insert)
            .bind(HOLDER)
            .bind(key)
            .bind(text)
            .bind(list)
            .execute(&pool)
            .await;
        assert!(
            refused.is_err_and(|e| e.to_string().contains("CHECK constraint failed")),
            "{list:?} beside {text:?} is refused by a CHECK"
        );
    }
    let bad_flag = sqlx::query("UPDATE property_definitions SET multiple = 2 WHERE key = 'stage'")
        .execute(&pool)
        .await;
    assert!(bad_flag.is_err(), "multiple is 0 or 1");

    // The foreign keys still cascade: a purged target takes its `value_ref`
    // row, a purged holder every row it owns.
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(TARGET)
        .execute(&pool)
        .await
        .unwrap();
    let related: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE key = 'related'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(related, 0, "value_ref cascades");
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(HOLDER)
        .execute(&pool)
        .await
        .unwrap();
    let held: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE block_id = ?")
        .bind(HOLDER)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(held, 0, "block_id cascades");
}

/// #6758 — 0134 recreates `property_definitions` to widen the `value_type`
/// CHECK. Every definition survives column for column (`multiple` among
/// them), the table stays STRICT with its `(space_id, key)` key, `datetime`
/// becomes insertable, and the set stays closed.
#[tokio::test]
async fn property_definitions_0134_allow_datetime_preserves_rows_and_admits_datetime_6758() {
    type DefRow = (String, String, String, Option<String>, String, i64);
    const ROWS: &str = "SELECT space_id, key, value_type, options, created_at, multiple \
                        FROM property_definitions ORDER BY space_id, key";
    let insert = |space: &'static str, key: &'static str, value_type: &'static str| {
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, options, created_at, multiple) \
             VALUES (?, ?, ?, NULL, '2026-01-01T00:00:00.000Z', 0)",
        )
        .bind(space)
        .bind(key)
        .bind(value_type)
    };
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 133).await;

    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at, multiple) VALUES \
             ('SPACE_A', 'stage', 'select', '[\"a\",\"b\"]', '2026-01-01T00:00:00.000Z', 0), \
             ('SPACE_A', 'tags2', 'text', NULL, '2026-01-02T00:00:00.000Z', 1), \
             ('SPACE_B', 'stage', 'url', NULL, '2026-01-03T00:00:00.000Z', 0)",
    )
    .execute(&pool)
    .await
    .expect("seed pre-0134 definitions");
    insert("SPACE_A", "early", "datetime")
        .execute(&pool)
        .await
        .expect_err("pre-0134 the CHECK must refuse 'datetime'");
    let before: Vec<DefRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();
    assert_eq!(before.len(), 3);

    apply_migrations_through(&pool, 133, 134).await;

    let after: Vec<DefRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();
    assert_eq!(after, before, "0134 copies every row, column for column");
    let strict: i64 = sqlx::query_scalar(
        "SELECT strict FROM pragma_table_list WHERE name = 'property_definitions'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(strict, 1, "still STRICT");
    insert("SPACE_A", "starts", "datetime")
        .execute(&pool)
        .await
        .expect("post-0134 the CHECK admits 'datetime'");
    insert("SPACE_B", "starts", "datetime")
        .execute(&pool)
        .await
        .expect("the key is per space");
    insert("SPACE_A", "starts", "date")
        .execute(&pool)
        .await
        .expect_err("(space_id, key) is still the primary key");
    insert("SPACE_A", "bogus", "timestamp")
        .execute(&pool)
        .await
        .expect_err("the value_type set stays closed");
    sqlx::query("UPDATE property_definitions SET multiple = 2 WHERE key = 'starts'")
        .execute(&pool)
        .await
        .expect_err("multiple is still 0 or 1");
}

/// #4335 — 0135 indexes the attachment ops an upgrading vault already holds:
/// the lookup a page-scoped query makes for the `delete_attachment` and
/// `rename_attachment` rows it cannot find by `block_id` goes through the new
/// index and finds the existing ones.
#[tokio::test]
async fn op_log_0135_attachment_ops_index_finds_existing_attachment_rows_4335() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 134).await;
    for (seq, op_type, block_id) in [
        (1_i64, "add_attachment", Some("BLK_A")),
        (2, "rename_attachment", None),
        (3, "edit_block", Some("BLK_A")),
        (4, "delete_attachment", None),
    ] {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
             VALUES ('dev', ?, 'h', ?, '{}', ?, ?)",
        )
        .bind(seq)
        .bind(op_type)
        .bind(1_000 + seq)
        .bind(block_id)
        .execute(&pool)
        .await
        .expect("seed op");
    }

    apply_migrations_through(&pool, 134, 135).await;

    let indexed: Vec<i64> = sqlx::query_scalar(
        "SELECT seq FROM op_log INDEXED BY idx_op_log_attachment_ops \
         WHERE op_type IN ('delete_attachment', 'rename_attachment') ORDER BY seq",
    )
    .fetch_all(&pool)
    .await
    .expect("the attachment-op lookup can use the index");
    assert_eq!(indexed, [2, 4]);
}

/// #7343 — 0138 indexes the purge ops an upgrading vault already holds: the
/// lookup the History view makes for them goes through the new index and
/// finds the existing ones.
#[tokio::test]
async fn op_log_0138_purge_ops_index_finds_existing_purge_rows_7343() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 137).await;
    for (seq, op_type) in [
        (1_i64, "delete_block"),
        (2, "purge_block"),
        (3, "edit_block"),
        (4, "purge_block"),
    ] {
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
             VALUES ('dev', ?, 'h', ?, '{}', ?, 'BLK_A')",
        )
        .bind(seq)
        .bind(op_type)
        .bind(1_000 + seq)
        .execute(&pool)
        .await
        .expect("seed op");
    }

    apply_migrations_through(&pool, 137, 138).await;

    let indexed: Vec<i64> = sqlx::query_scalar(
        "SELECT seq FROM op_log INDEXED BY idx_op_log_purge_ops \
         WHERE op_type = 'purge_block' ORDER BY seq",
    )
    .fetch_all(&pool)
    .await
    .expect("the purge-op lookup can use the index");
    assert_eq!(indexed, [2, 4]);
}

/// 0136 gives `property_definitions` a nullable `description`: every existing
/// definition survives column for column with no description, and a new row
/// can carry one.
#[tokio::test]
async fn property_definitions_0136_description_add_preserves_existing_rows() {
    type DefRow = (String, String, String, Option<String>, String, i64);
    const ROWS: &str = "SELECT space_id, key, value_type, options, created_at, multiple \
                        FROM property_definitions ORDER BY space_id, key";
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 135).await;
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at, multiple) VALUES \
             ('SPACE_A', 'stage', 'select', '[\"a\",\"b\"]', '2026-01-01T00:00:00.000Z', 0), \
             ('SPACE_A', 'authors', 'text', NULL, '2026-01-02T00:00:00.000Z', 1)",
    )
    .execute(&pool)
    .await
    .expect("seed pre-0136 definitions");
    let before: Vec<DefRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();

    apply_migrations_through(&pool, 135, 136).await;

    let after: Vec<DefRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();
    assert_eq!(after, before, "0136 keeps every row, column for column");
    let described: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM property_definitions WHERE description IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(described, 2, "an existing definition has no description");
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at, description) \
         VALUES ('SPACE_A', 'effort', 'number', '2026-01-03T00:00:00.000Z', 'Hours it takes')",
    )
    .execute(&pool)
    .await
    .expect("post-0136 a row takes a description");
    let read: Option<String> = sqlx::query_scalar(
        "SELECT description FROM property_definitions WHERE space_id = 'SPACE_A' AND key = 'effort'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(read.as_deref(), Some("Hours it takes"));
}

/// 0137 adds the issue-status columns to `link_metadata`: a row cached before
/// it keeps its page metadata and reads as "status never looked up", and the
/// new `issue_state` takes only the ten states.
#[tokio::test]
async fn link_metadata_0137_issue_status_columns_keep_existing_rows() {
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 136).await;
    sqlx::query(
        "INSERT INTO link_metadata \
             (url, title, favicon_url, description, fetched_at, auth_required, not_found) \
         VALUES ('https://github.com/o/r/issues/1', 'T', 'F', 'D', 1700000000000, 1, 0)",
    )
    .execute(&pool)
    .await
    .expect("seed a pre-0137 row");

    apply_migrations_to_head(&pool, 136).await;

    let row: (
        String,
        String,
        i64,
        i64,
        Option<String>,
        Option<String>,
        i64,
    ) = sqlx::query_as(
        "SELECT title, favicon_url, fetched_at, auth_required, \
                issue_state, issue_title, issue_state_fetched_at_ms \
         FROM link_metadata WHERE url = 'https://github.com/o/r/issues/1'",
    )
    .fetch_one(&pool)
    .await
    .expect("the row survives 0137");
    assert_eq!(
        row,
        ("T".into(), "F".into(), 1_700_000_000_000, 1, None, None, 0),
        "page metadata kept, status never looked up"
    );

    let set_state = |state: &'static str| {
        sqlx::query("UPDATE link_metadata SET issue_state = ?")
            .bind(state)
            .execute(&pool)
    };
    for state in [
        "issue_open",
        "issue_in_progress",
        "issue_completed",
        "issue_not_planned",
        "issue_duplicate",
        "issue_closed",
        "pr_draft",
        "pr_open",
        "pr_merged",
        "pr_closed",
    ] {
        set_state(state)
            .await
            .unwrap_or_else(|e| panic!("{state} is a state: {e}"));
    }
    assert!(
        set_state("merged").await.is_err(),
        "a string that is no state is refused"
    );
    assert!(
        sqlx::query("UPDATE link_metadata SET issue_state_fetched_at_ms = -1")
            .execute(&pool)
            .await
            .is_err(),
        "a negative fetch time is refused"
    );
}

/// #7457 — 0139 drops `attachments.deleted_at`, which nothing wrote: every
/// existing row survives column for column and the column is gone.
#[tokio::test]
async fn attachments_0139_drop_deleted_at_keeps_rows_7457() {
    type AttRow = (
        String,
        String,
        String,
        String,
        i64,
        String,
        i64,
        Option<String>,
    );
    const ROWS: &str = "SELECT id, block_id, mime_type, filename, size_bytes, fs_path, \
                        created_at, content_hash FROM attachments ORDER BY id";
    let (pool, _dir) = unmigrated_pool().await;
    apply_migrations_through(&pool, 0, 138).await;
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('BLK_7457', 'content', 'x')")
        .execute(&pool)
        .await
        .expect("seed a block");
    sqlx::query(
        "INSERT INTO attachments \
             (id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash) \
         VALUES ('ATT_A', 'BLK_7457', 'image/png', 'a.png', 10, 'attachments/a.png', 1000, 'h1'), \
                ('ATT_B', 'BLK_7457', 'text/plain', 'b.txt', 20, 'attachments/b.txt', 2000, NULL)",
    )
    .execute(&pool)
    .await
    .expect("seed pre-0139 attachments");
    let before: Vec<AttRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();

    apply_migrations_through(&pool, 138, 139).await;

    let after: Vec<AttRow> = sqlx::query_as(ROWS).fetch_all(&pool).await.unwrap();
    assert_eq!(after, before, "0139 keeps every row, column for column");
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('attachments') ORDER BY cid")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        columns,
        [
            "id",
            "block_id",
            "mime_type",
            "filename",
            "size_bytes",
            "fs_path",
            "created_at",
            "content_hash"
        ],
        "deleted_at is gone"
    );
}
