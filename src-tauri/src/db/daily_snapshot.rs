//! A daily local snapshot of the vault.
//!
//! Once per local calendar day the maintenance daemon copies the database to
//! `<db>.daily-<YYYY-MM-DD>` beside it and keeps the newest
//! `MAX_KEPT_DAILY_SNAPSHOTS`; a day when the disk has less free space than
//! the database takes none. The copy is `snapshot_vault`'s `VACUUM INTO`
//! on a read-only connection: a consistent image of every committed
//! transaction, the ones still in the `-wal` included, taken under a read
//! transaction, so it never holds the write lock. The pre-migration backups
//! beside it (`<db>.pre-migration-<ts>`) are a different set, pruned on their
//! own. [`super::snapshot_restore`] puts one back.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};

use agaric_core::error::AppError;
use chrono::{Datelike, NaiveDate};

use super::pool::snapshot_vault;

/// Daily snapshots kept beside the vault; fewer on a phone's storage. The
/// Android value runs in no test: the suite does not build for Android.
const MAX_KEPT_DAILY_SNAPSHOTS: usize = if cfg!(target_os = "android") { 3 } else { 7 };

const DATE_FORMAT: &str = "%Y-%m-%d";

/// A daily snapshot, as Settings › Data lists it for a restore.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct DailySnapshot {
    /// The day it was taken, `YYYY-MM-DD`: what names it in a restore.
    pub day: String,
    /// When it was written, in Unix milliseconds.
    pub taken_ms: i64,
}

/// `<db file name>.daily-`, the prefix of every daily snapshot's file name.
fn name_prefix(db_path: &Path) -> String {
    let db_name = db_path.file_name().unwrap_or_default().to_string_lossy();
    format!("{db_name}.daily-")
}

/// Where `day`'s snapshot of the vault at `db_path` is, taken or not.
pub(super) fn snapshot_file(db_path: &Path, day: NaiveDate) -> PathBuf {
    let name = format!("{}{}", name_prefix(db_path), day.format(DATE_FORMAT));
    db_path.with_file_name(name)
}

/// The daily snapshots beside `db_path`, oldest first. A sibling whose name
/// does not end in a date is not one, so nothing else is ever pruned.
fn daily_snapshots(db_path: &Path) -> std::io::Result<Vec<(NaiveDate, PathBuf)>> {
    let prefix = name_prefix(db_path);
    let mut snapshots = Vec::new();
    for entry in std::fs::read_dir(db_path.parent().unwrap_or(Path::new("")))? {
        let entry = entry?;
        let name = entry.file_name();
        let day = name
            .to_str()
            .and_then(|name| name.strip_prefix(&prefix))
            .and_then(|date| NaiveDate::parse_from_str(date, DATE_FORMAT).ok());
        if let Some(day) = day {
            snapshots.push((day, entry.path()));
        }
    }
    snapshots.sort();
    Ok(snapshots)
}

/// Take `day`'s snapshot of the vault at `db_path` unless it exists or the
/// disk has less free space than the vault, then delete all but the newest
/// `MAX_KEPT_DAILY_SNAPSHOTS`. Answers whether a snapshot was taken.
///
/// # Errors
///
/// The snapshot could not be written, and then no file is left for it and
/// nothing is pruned; or the snapshots could not be listed for pruning.
pub async fn take_daily_snapshot(db_path: &Path, day: NaiveDate) -> Result<bool, AppError> {
    let folder = db_path.parent().unwrap_or(Path::new(""));
    // A free-space figure that cannot be read does not cost the day its snapshot.
    let free_bytes = fs4::available_space(folder).unwrap_or(u64::MAX);
    snapshot_given_free_space(db_path, day, free_bytes).await
}

async fn snapshot_given_free_space(
    db_path: &Path,
    day: NaiveDate,
    free_bytes: u64,
) -> Result<bool, AppError> {
    let snapshot = snapshot_file(db_path, day);
    if snapshot.try_exists()? {
        return Ok(false);
    }
    // The copy is at most the vault's size, and `VACUUM INTO` writes most of
    // it before it fails for lack of room.
    let vault_bytes = std::fs::metadata(db_path)?.len();
    if free_bytes < vault_bytes {
        tracing::warn!(
            free_bytes,
            vault_bytes,
            "daily vault snapshot skipped: the disk has less free space than the vault"
        );
        return Ok(false);
    }
    // `VACUUM INTO` refuses an existing file, and a crash part way must not
    // leave half a database under the day's name: write beside it, flush,
    // then rename.
    let partial = snapshot.with_added_extension("partial");
    // One left by a crash; if it cannot go, the snapshot below fails on it.
    let _ = std::fs::remove_file(&partial);
    let written = async {
        snapshot_vault(db_path, &partial).await?;
        // Windows flushes only through a handle opened for writing.
        std::fs::File::options()
            .write(true)
            .open(&partial)?
            .sync_all()?;
        std::fs::rename(&partial, &snapshot)?;
        Ok::<_, AppError>(())
    }
    .await;
    if let Err(e) = written {
        // Half a copy only takes room on a disk that may be full.
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }

    let snapshots = daily_snapshots(db_path)?;
    let excess = snapshots.len().saturating_sub(MAX_KEPT_DAILY_SNAPSHOTS);
    for (_, old) in snapshots.into_iter().take(excess) {
        if let Err(e) = std::fs::remove_file(&old) {
            tracing::warn!(error = %e, snapshot = %old.display(), "could not delete an old daily snapshot");
        }
    }
    Ok(true)
}

/// The maintenance job's body: today's snapshot, if the day has none yet,
/// tried once per local day per run of the app (`last_attempt_day`, a
/// `num_days_from_ce`). A copy that fails is not tried again every tick; the
/// failure is logged and the next day or the next launch tries again. The
/// vaults a restore replaced are pruned by the same attempt
/// ([`super::snapshot_restore::prune_replaced_vaults`]).
pub async fn daily_snapshot_tick(db_path: &Path, last_attempt_day: &AtomicI32) {
    daily_snapshot_tick_at(db_path, last_attempt_day, chrono::Local::now()).await;
}

async fn daily_snapshot_tick_at(
    db_path: &Path,
    last_attempt_day: &AtomicI32,
    now: chrono::DateTime<chrono::Local>,
) {
    let today = now.date_naive();
    let day_number = today.num_days_from_ce();
    if last_attempt_day.swap(day_number, Ordering::Relaxed) == day_number {
        return;
    }
    let now_secs = u64::try_from(now.timestamp()).unwrap_or(0);
    if let Err(e) = super::snapshot_restore::prune_replaced_vaults(db_path, now_secs) {
        tracing::warn!(error = %e, "could not delete a vault a restore replaced");
    }
    match take_daily_snapshot(db_path, today).await {
        Ok(true) => tracing::info!(day = %today, "daily vault snapshot taken"),
        Ok(false) => {}
        Err(e) => tracing::error!(error = %e, "daily vault snapshot failed"),
    }
}

/// What the maintenance job runs: [`daily_snapshot_tick`], after the engines'
/// compaction check.
///
/// A vault whose saved-rows marker is absent boots by replaying the op log
/// past its engine snapshots, and a restored vault does so under a new peer
/// id. An op a snapshot lacks would then be written a second time, beside the
/// one the peers hold. A commit that cleared the marker owes the pass that
/// saves every engine and sets it again; the check runs that pass
/// (`compact_when_due`), so the copy is not taken in between.
///
/// Still copied without the marker: a vault whose boot left it absent, one
/// whose owed pass wrote nothing (a rollback or a purge during it), and one
/// whose marker a commit cleared between the pass and the copy.
pub async fn save_engines_and_snapshot(
    db_path: &Path,
    pool: &sqlx::SqlitePool,
    materializer: &agaric_engine::materializer::Materializer,
    last_attempt_day: &AtomicI32,
) {
    agaric_engine::loro::snapshot::compact_when_due(pool, materializer).await;
    daily_snapshot_tick(db_path, last_attempt_day).await;
}

/// When the file at `path` was written, in Unix milliseconds.
fn written_ms(path: &Path) -> std::io::Result<i64> {
    let written = std::fs::metadata(path)?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    Ok(i64::try_from(written.as_millis()).unwrap_or(i64::MAX))
}

/// When the newest daily snapshot beside `db_path` was written, in Unix
/// milliseconds; `None` when there is none.
///
/// # Errors
///
/// The vault's folder or the snapshot's metadata could not be read.
pub fn last_daily_snapshot_ms(db_path: &Path) -> Result<Option<i64>, AppError> {
    let Some((_, newest)) = daily_snapshots(db_path)?.pop() else {
        return Ok(None);
    };
    Ok(Some(written_ms(&newest)?))
}

/// The daily snapshots beside `db_path`, newest first.
///
/// # Errors
///
/// The vault's folder or a snapshot's metadata could not be read.
pub fn list_daily_snapshots(db_path: &Path) -> Result<Vec<DailySnapshot>, AppError> {
    daily_snapshots(db_path)?
        .into_iter()
        .rev()
        .map(|(day, file)| {
            Ok(DailySnapshot {
                day: day.to_string(),
                taken_ms: written_ms(&file)?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_pool;
    use tempfile::TempDir;

    fn day(d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 3, d).unwrap()
    }

    /// A migrated vault whose `app_settings` holds one marker row.
    async fn vault() -> (TempDir, PathBuf) {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        let pool = init_pool(&db_path).await.unwrap();
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_at) VALUES ('snapshot-test', 'marker', 0)",
        )
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        (dir, db_path)
    }

    fn sibling_names(db_path: &Path, infix: &str) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(db_path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.contains(infix))
            .collect();
        names.sort();
        names
    }

    async fn marker_in(path: &Path) -> String {
        use sqlx::ConnectOptions;
        let mut conn = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .connect()
            .await
            .unwrap();
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'snapshot-test'")
            .fetch_one(&mut conn)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn the_first_run_of_a_day_snapshots_the_vault_and_a_second_takes_none() {
        let (dir, db_path) = vault().await;

        assert!(take_daily_snapshot(&db_path, day(1)).await.unwrap());
        assert_eq!(
            sibling_names(&db_path, ".daily-"),
            ["notes.db.daily-2026-03-01"]
        );
        assert_eq!(
            marker_in(&dir.path().join("notes.db.daily-2026-03-01")).await,
            "marker"
        );

        assert!(!take_daily_snapshot(&db_path, day(1)).await.unwrap());
        assert_eq!(
            sibling_names(&db_path, ".daily-"),
            ["notes.db.daily-2026-03-01"]
        );
    }

    #[tokio::test]
    async fn the_next_day_takes_another_snapshot() {
        let (_dir, db_path) = vault().await;
        assert!(take_daily_snapshot(&db_path, day(1)).await.unwrap());
        assert!(take_daily_snapshot(&db_path, day(2)).await.unwrap());
        assert_eq!(
            sibling_names(&db_path, ".daily-"),
            ["notes.db.daily-2026-03-01", "notes.db.daily-2026-03-02"]
        );
    }

    #[tokio::test]
    async fn pruning_keeps_the_newest_snapshots_and_every_other_backup() {
        let (dir, db_path) = vault().await;
        let others = [
            "notes.db.pre-migration-100",
            "notes.db.pre-migration-200",
            "notes.db.pre-migration-300",
            "notes.db.pre-migration-400",
            "notes.db.daily-notes",
        ];
        for name in others {
            std::fs::write(dir.path().join(name), b"kept").unwrap();
        }
        for d in 1..=9 {
            take_daily_snapshot(&db_path, day(d)).await.unwrap();
        }

        let mut expected: Vec<String> = (3..=9)
            .map(|d| format!("notes.db.daily-2026-03-{d:02}"))
            .collect();
        assert_eq!(expected.len(), MAX_KEPT_DAILY_SNAPSHOTS);
        expected.push("notes.db.daily-notes".into());
        assert_eq!(sibling_names(&db_path, ".daily-"), expected);
        assert_eq!(sibling_names(&db_path, ".pre-migration-"), others[..4]);
    }

    #[tokio::test]
    async fn a_partial_file_left_by_a_crash_is_replaced() {
        let (dir, db_path) = vault().await;
        let partial = dir.path().join("notes.db.daily-2026-03-01.partial");
        std::fs::write(&partial, b"half a database").unwrap();

        assert!(take_daily_snapshot(&db_path, day(1)).await.unwrap());
        assert_eq!(
            sibling_names(&db_path, ".daily-"),
            ["notes.db.daily-2026-03-01"]
        );
        assert_eq!(
            marker_in(&dir.path().join("notes.db.daily-2026-03-01")).await,
            "marker"
        );
    }

    #[tokio::test]
    async fn a_disk_with_less_room_than_the_vault_takes_no_snapshot() {
        let (_dir, db_path) = vault().await;
        let vault_bytes = std::fs::metadata(&db_path).unwrap().len();

        let taken = snapshot_given_free_space(&db_path, day(1), vault_bytes - 1).await;
        assert!(!taken.unwrap());
        assert_eq!(sibling_names(&db_path, ".daily-"), [""; 0]);

        let taken = snapshot_given_free_space(&db_path, day(1), vault_bytes).await;
        assert!(taken.unwrap());
        assert_eq!(
            sibling_names(&db_path, ".daily-"),
            ["notes.db.daily-2026-03-01"]
        );
    }

    /// The copy fails part way: the last pages of a vault larger than
    /// SQLite's page cache are garbage, so the copy is already on disk when
    /// it reaches them.
    #[tokio::test]
    async fn a_snapshot_that_fails_part_way_leaves_no_file() {
        let (_dir, db_path) = vault().await;
        let pool = init_pool(&db_path).await.unwrap();
        sqlx::query(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000) \
             INSERT INTO app_settings (key, value, updated_at) \
             SELECT 'filler-' || i, hex(randomblob(2000)), 0 FROM n",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        let mut bytes = std::fs::read(&db_path).unwrap();
        let tail = bytes.len() - 16 * 4096;
        bytes[tail..].fill(0xFF);
        std::fs::write(&db_path, bytes).unwrap();

        assert!(take_daily_snapshot(&db_path, day(1)).await.is_err());
        assert_eq!(sibling_names(&db_path, ".daily-"), [""; 0]);
    }

    /// The snapshot cannot be written: a directory sits where it would be.
    #[tokio::test]
    async fn a_failed_snapshot_is_logged_by_the_tick_and_not_tried_again_that_day() {
        let (dir, db_path) = vault().await;
        let now = chrono::Local::now();
        let today = now.date_naive();
        let blocked = |day: NaiveDate| {
            dir.path().join(format!(
                "notes.db.daily-{}.partial",
                day.format(DATE_FORMAT)
            ))
        };
        std::fs::create_dir(blocked(day(1))).unwrap();
        std::fs::create_dir(blocked(today)).unwrap();
        assert!(take_daily_snapshot(&db_path, day(1)).await.is_err());

        let this_launch = AtomicI32::new(0);
        daily_snapshot_tick_at(&db_path, &this_launch, now).await;
        assert_eq!(last_daily_snapshot_ms(&db_path).unwrap(), None);

        // The way is clear again, but the day's one attempt is spent.
        std::fs::remove_dir(blocked(today)).unwrap();
        daily_snapshot_tick_at(&db_path, &this_launch, now).await;
        assert_eq!(last_daily_snapshot_ms(&db_path).unwrap(), None);

        let next_launch = AtomicI32::new(0);
        daily_snapshot_tick_at(&db_path, &next_launch, now).await;
        assert!(last_daily_snapshot_ms(&db_path).unwrap().is_some());
    }

    /// While a full pass is owed the saved rows do not rebuild the engines,
    /// and a vault restored from a copy taken then replays ops under a new
    /// peer id. The pass runs before the copy, which therefore holds every
    /// engine saved at the op-log head.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_that_owes_a_full_pass_is_copied_after_it_6525() {
        use agaric_store::space::SpaceId;

        let (_dir, db_path) = vault().await;
        let pool = init_pool(&db_path).await.unwrap();
        let materializer = agaric_engine::materializer::Materializer::new(pool.clone());
        let space = SpaceId::from_trusted("01ARZ3NDEKTSV4RRFFQ69G5FAV");
        let delta = {
            let mut guard = materializer
                .loro_state()
                .registry
                .for_space(&space, "device-6525")
                .unwrap();
            let (created, delta) = guard
                .engine_mut()
                .capturing_delta(|engine| {
                    engine.apply_create_block("BLOCK6525", "content", "typed", None, 0)
                })
                .unwrap();
            created.unwrap();
            delta.unwrap()
        };
        let mut conn = pool.acquire().await.unwrap();
        agaric_engine::loro::delta::insert_delta(&mut conn, &space, &delta)
            .await
            .unwrap();
        drop(conn);
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('device-6525', 3, NULL, 'hash-3', 'create_block', '{}', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        materializer.loro_state().registry.owe_full_pass();

        save_engines_and_snapshot(&db_path, &pool, &materializer, &AtomicI32::new(0)).await;

        let (_, copy) = daily_snapshots(&db_path).unwrap().pop().unwrap();
        let copy = init_pool(&copy).await.unwrap();
        let stamps: Vec<i64> = sqlx::query_scalar("SELECT applied_through_seq FROM loro_doc_state")
            .fetch_all(&copy)
            .await
            .unwrap();
        assert_eq!(
            stamps,
            [3],
            "the copy holds the engine, saved at the op-log head"
        );
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta")
            .fetch_one(&copy)
            .await
            .unwrap();
        assert_eq!(rows, 0, "and no row a replay boot would discard");
        materializer.shutdown();
    }

    #[tokio::test]
    async fn the_tick_deletes_a_vault_a_restore_replaced_once_it_was_kept_long_enough() {
        let (dir, db_path) = vault().await;
        let long_ago = dir.path().join("notes.db.pre-restore-1000");
        let now = chrono::Local::now().timestamp();
        let just_now = dir.path().join(format!("notes.db.pre-restore-{now}"));
        std::fs::write(&long_ago, b"kept").unwrap();
        std::fs::write(&just_now, b"kept").unwrap();

        daily_snapshot_tick(&db_path, &AtomicI32::new(0)).await;

        assert!(!long_ago.exists());
        assert!(just_now.exists());
    }

    #[tokio::test]
    async fn the_last_snapshot_time_is_the_newest_snapshots() {
        let (dir, db_path) = vault().await;
        assert_eq!(last_daily_snapshot_ms(&db_path).unwrap(), None);

        take_daily_snapshot(&db_path, day(1)).await.unwrap();
        take_daily_snapshot(&db_path, day(2)).await.unwrap();
        let at = |ms: u64| std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms);
        for (name, ms) in [
            ("notes.db.daily-2026-03-01", 9_000),
            ("notes.db.daily-2026-03-02", 5_000),
        ] {
            let file = std::fs::File::options()
                .write(true)
                .open(dir.path().join(name))
                .unwrap();
            file.set_modified(at(ms)).unwrap();
        }

        assert_eq!(last_daily_snapshot_ms(&db_path).unwrap(), Some(5_000));
    }
}
