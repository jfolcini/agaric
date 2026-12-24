use sqlx::SqlitePool;
use sqlx::sqlite::SqlitePoolOptions;
use std::path::Path;

use super::recovery::{
    engine_reproject_pending, ensure_blocks_table_exists, reproject_blocks_from_engine,
};
// The pure pool primitives (`DbPools`, `base_connect_options`, the acquire/begin
// helpers, the pragma consts, `now_ms` / `next_delete_ms`) live in
// `agaric-store` and are re-exported by `crate::db`. The app-only wiring below
// (`WriteCtx`, `init_pools`, `init_pool`, `clear_leaked_bypass_sentinel`)
// couples to `recovery` / `device` / `materializer`, so it lives here and
// reaches the primitives via `crate::db::`.
use crate::db::{DbPools, base_connect_options};

/// Bundled write-path context for the IPC arg ceiling.
///
/// Threading the same three Tauri `State` args —
/// `pool: State<'_, WritePool>` + `device_id: State<'_, DeviceId>` +
/// `materializer: State<'_, Materializer>` — through every write command burns 3 of
/// tauri-specta's hard 10-argument IPC ceiling (see
/// `commands/AGENTS.md` §`tauri-specta` 10-argument ceiling). Bundling the
/// triple into one managed `WriteCtx` collapses those 3 slots to 1, raising
/// the usable user-arg budget from 7 to ~9 and letting the
/// `#[allow(clippy::too_many_arguments)]` attributed to the base params be
/// removed.
///
/// Every field is cheaply cloneable (the pool and
/// [`Materializer`](crate::materializer::Materializer) are `Arc`-backed;
/// [`DeviceId`](agaric_sync::device::DeviceId) wraps a small `String`), so `WriteCtx` is
/// constructed once at boot from the same values that back the standalone
/// `WritePool` / `DeviceId` / `Materializer` managed states (which are kept
/// for the read-only / partial-triple consumers — e.g. `get_device_id`,
/// `sync_cmds`, `link_metadata`).
///
/// The accessors return exactly the borrow shapes the `*_inner` cores expect
/// (`&SqlitePool`, `&str`, `&Materializer`), so wrappers forward
/// `ctx.pool()` / `ctx.device_id()` / `ctx.materializer()` with no behaviour
/// change.
pub struct WriteCtx {
    write: SqlitePool,
    device_id: agaric_sync::device::DeviceId,
    materializer: crate::materializer::Materializer,
}

impl WriteCtx {
    /// Construct from the same values backing the standalone managed states.
    pub fn new(
        write: SqlitePool,
        device_id: agaric_sync::device::DeviceId,
        materializer: crate::materializer::Materializer,
    ) -> Self {
        Self {
            write,
            device_id,
            materializer,
        }
    }

    /// The write-capable pool (matches the `&SqlitePool` an `*_inner` takes).
    pub fn pool(&self) -> &SqlitePool {
        &self.write
    }

    /// The device UUID string (matches the `&str` an `*_inner` takes).
    pub fn device_id(&self) -> &str {
        self.device_id.as_str()
    }

    /// The materializer handle (matches the `&Materializer` an `*_inner` takes).
    pub fn materializer(&self) -> &crate::materializer::Materializer {
        &self.materializer
    }
}

/// Clear any leaked op-log bypass sentinel at write-pool boot.
///
/// `_op_log_mutation_allowed` is a shared (non-temp) table and the op_log
/// immutability triggers (migration 0036) gate on a global
/// `WHEN NOT EXISTS (SELECT 1 FROM _op_log_mutation_allowed)` predicate.
/// Isolation relies entirely on the transactional discipline in
/// `op_log::bypass` always removing the sentinel before the bypass
/// transaction commits. If any caller ever commits with the sentinel still
/// present (e.g. a crash mid-bypass, or a future bug), append-only
/// enforcement is silently and permanently OFF for the whole database.
///
/// As a defense-in-depth backstop, delete any sentinel rows at boot after
/// migrations run and before the pool serves traffic. Finding a row here
/// means a latent bug leaked the sentinel, so surface it with a `warn`.
async fn clear_leaked_bypass_sentinel(
    write_pool: &SqlitePool,
) -> Result<(), agaric_core::error::AppError> {
    let cleared = sqlx::query!("DELETE FROM _op_log_mutation_allowed")
        .execute(write_pool)
        .await?
        .rows_affected();
    if cleared > 0 {
        tracing::warn!(
            rows = cleared,
            "cleared leaked op-log bypass sentinel at boot: a prior bypass \
             transaction committed (or crashed) without removing the sentinel \
             row, which had silently disabled op_log append-only enforcement \
             DB-wide until now"
        );
    }
    Ok(())
}

/// The vault database's file name inside the app data folder.
pub const VAULT_DB_FILE: &str = "notes.db";

/// The embedded migration set: what [`init_pools`] runs, and what the checks
/// before it compare a vault against.
static MIGRATIONS: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// The newest embedded migration: the schema a boot of this build leaves.
fn head_schema() -> i64 {
    MIGRATIONS
        .iter()
        .filter(|m| !m.migration_type.is_down_migration())
        .map(|m| m.version)
        .max()
        .unwrap_or(0)
}

/// The oldest schema this build upgrades. Migrations 0073, 0080, 0085 and
/// 0089 each `DROP TABLE blocks` with foreign keys on, which empties
/// `block_properties`, `block_tags` and `attachments` (0089 keeps aside only
/// aliases and drafts), and no later migration or boot step refills them:
/// Agaric 0.5.0, whose head is 0089, replays them from the op log after its
/// migrations, and this build does not.
const OLDEST_UPGRADABLE_SCHEMA: i64 = 89;

/// The versions `_sqlx_migrations` records for the vault at `db_path`, read
/// over a read-only connection that is closed before this returns, so the
/// probe cannot change the vault. `None` when they cannot be read: no file,
/// not a database, or a database no migration has run on.
async fn applied_migrations(db_path: &Path) -> Option<std::collections::HashSet<i64>> {
    use sqlx::sqlite::SqliteConnectOptions;
    use sqlx::{ConnectOptions, Connection};

    let mut conn = SqliteConnectOptions::new()
        .filename(db_path)
        .read_only(true)
        .create_if_missing(false)
        .connect()
        .await
        .ok()?;
    let versions = sqlx::query_scalar::<_, i64>("SELECT version FROM _sqlx_migrations")
        .fetch_all(&mut conn)
        .await;
    let _ = conn.close().await;
    Some(versions.ok()?.into_iter().collect())
}

/// Refuse a vault below [`OLDEST_UPGRADABLE_SCHEMA`], before the backup, the
/// pool or a migration touches it: the migrations would run and boot would
/// then file every page under Personal, as ops that sync, over the emptied
/// tables.
async fn refuse_vault_too_old_to_upgrade(
    db_path: &Path,
) -> Result<(), agaric_core::error::AppError> {
    let Some(schema) = applied_migrations(db_path)
        .await
        .and_then(|applied| applied.into_iter().max())
    else {
        return Ok(());
    };
    if schema >= OLDEST_UPGRADABLE_SCHEMA {
        return Ok(());
    }
    Err(agaric_core::error::AppError::InvalidOperation(
        vault_too_old_refusal(schema, cfg!(mobile)),
    ))
}

/// What [`refuse_vault_too_old_to_upgrade`] tells the person. On a phone the
/// desktop's fix cannot be followed: Android installs no older version over a
/// newer one, and removing the app deletes the vault.
fn vault_too_old_refusal(schema: i64, on_a_phone: bool) -> String {
    let what_to_do = if on_a_phone {
        "A phone cannot go back to Agaric 0.5.0 to upgrade it. If this phone is paired with \
         another device that has your notes, uninstall Agaric, install it again and pair the \
         two again: the notes come back from the other device, without what this phone had \
         not synced. If this phone was never paired, do not uninstall Agaric or clear its \
         storage: either deletes your notes."
    } else {
        "Open the vault once with Agaric 0.5.0, then update again."
    };
    format!(
        "This vault's database is at version {schema}: it was last opened by Agaric 0.4.0 or \
         older, or by an update to 0.5.0 that did not finish. This version of Agaric cannot \
         upgrade it without losing its properties, tags and attachments. {what_to_do} The \
         vault was not changed."
    )
}

/// Pre-migration backups kept beside the vault: the first one of the update
/// in progress and the newest of the rest ([`prune_old_backups`]).
const MAX_KEPT_BACKUPS: usize = 3;

/// `<db file name>.pre-migration-`, the prefix of every pre-migration
/// backup's file name.
fn backup_prefix(db_path: &Path) -> String {
    let db_name = db_path.file_name().unwrap_or_default().to_string_lossy();
    format!("{db_name}.pre-migration-")
}

/// The file names of the copies of the vault beside `db_path` that can be put
/// back in its place: its pre-migration backups and its daily snapshots,
/// sorted by name.
///
/// # Errors
///
/// The vault's folder cannot be read.
pub fn vault_copy_names(db_path: &Path) -> std::io::Result<Vec<String>> {
    let prefixes = [
        backup_prefix(db_path),
        super::daily_snapshot::name_prefix(db_path),
    ];
    let mut names = Vec::new();
    for entry in std::fs::read_dir(db_path.parent().unwrap_or(Path::new("")))? {
        let name = entry?.file_name().to_string_lossy().into_owned();
        if prefixes.iter().any(|prefix| name.starts_with(prefix)) {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// Where the backup taken at `taken_secs` before an update to schema
/// `target` goes: `<db>.pre-migration-<taken_secs>-to-<target>`.
fn backup_file(db_path: &Path, taken_secs: u64, target: i64) -> std::path::PathBuf {
    let name = format!("{}{taken_secs}-to-{target}", backup_prefix(db_path));
    db_path.with_file_name(name)
}

/// Where a backup is written before it takes its name. One fixed name, which
/// is not a backup's, so the copy a killed launch left is replaced by the
/// next one and is never kept or counted as a backup.
fn backup_partial_file(db_path: &Path) -> std::path::PathBuf {
    let db_name = db_path.file_name().unwrap_or_default().to_string_lossy();
    db_path.with_file_name(format!("{db_name}.pre-migration.partial"))
}

/// Back the vault up before a pending migration runs, then prune the
/// backups. A migration that fails part way, or an older build opening the
/// vault afterwards, would otherwise leave no copy the build before the
/// update can open.
///
/// Called by [`init_pools`] before the pool connects, so the file on disk is
/// the vault as the last run left it: `create_if_missing` and the WAL header
/// would otherwise make a fresh vault look like one with data.
///
/// Never an error: a vault with nothing to protect (no file, an empty file,
/// no migration pending) takes no backup, and a backup that cannot be taken
/// (no room, an unwritable folder) is logged and boot goes on. Nothing is
/// pruned then, so a failed backup cannot push out a good one. A vault whose
/// migration state cannot be read counts as pending.
async fn backup_db_before_migration(db_path: &Path) {
    backup_given_free_space(db_path, || free_bytes_beside(db_path)).await;
}

/// [`backup_db_before_migration`] on a disk whose free space `free_bytes`
/// reads.
async fn backup_given_free_space(db_path: &Path, free_bytes: impl FnOnce() -> u64) {
    // What a launch killed during its backup left. It is the size of the
    // vault, so it goes before the disk is measured.
    let _ = std::fs::remove_file(backup_partial_file(db_path));
    let Ok(meta) = std::fs::metadata(db_path) else {
        return;
    };
    if !meta.is_file() || meta.len() == 0 {
        return;
    }
    let target = head_schema();
    if has_pending_migration(db_path).await {
        let taken_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        match take_backup(db_path, taken_secs, target, free_bytes()).await {
            Ok(true) => {}
            Ok(false) => return,
            Err(e) => {
                tracing::warn!(
                    error = %e,
                    db = %db_path.display(),
                    "pre-migration DB backup failed; proceeding with migration anyway"
                );
                return;
            }
        }
    }
    prune_old_backups(db_path, target);
}

/// Write the backup of [`backup_file`] unless the disk has less free space
/// than the vault. Answers whether it was written.
///
/// The copy is [`snapshot_vault`]'s. A vault SQLite will not open is copied
/// byte for byte instead, which is all such a file admits.
async fn take_backup(
    db_path: &Path,
    taken_secs: u64,
    target: i64,
    free_bytes: u64,
) -> Result<bool, agaric_core::error::AppError> {
    if !has_room_for_a_copy(db_path, free_bytes)? {
        return Ok(false);
    }
    let backup = backup_file(db_path, taken_secs, target);
    write_whole_or_nothing(&backup_partial_file(db_path), &backup, async |partial| {
        let Err(e) = snapshot_vault(db_path, partial).await else {
            return Ok(());
        };
        tracing::warn!(error = %e, "pre-migration snapshot failed; keeping a raw copy instead");
        std::fs::copy(db_path, partial)?;
        Ok(())
    })
    .await?;
    tracing::info!(backup = %backup.display(), "pre-migration DB backup created");
    Ok(true)
}

/// The free space of the disk that holds `db_path`. A figure that cannot be
/// read does not cost the vault its copy.
pub(super) fn free_bytes_beside(db_path: &Path) -> u64 {
    fs4::available_space(db_path.parent().unwrap_or(Path::new(""))).unwrap_or(u64::MAX)
}

/// Whether `free_bytes` holds a copy of the vault. The copy is at most the
/// vault's size, and `VACUUM INTO` writes most of it before it fails for lack
/// of room.
pub(super) fn has_room_for_a_copy(db_path: &Path, free_bytes: u64) -> std::io::Result<bool> {
    let vault_bytes = std::fs::metadata(db_path)?.len();
    Ok(if free_bytes >= vault_bytes {
        true
    } else {
        tracing::warn!(
            free_bytes,
            vault_bytes,
            "vault copy skipped: the disk has less free space than the vault"
        );
        false
    })
}

/// Fill `partial` with `write`, flush it, and rename it to `dest`, so a
/// crash or a failure part way leaves no file under `dest`'s name. A failure
/// removes `partial`: half a copy only takes room on a disk that may be full.
/// The flush has no test: none can cut the power.
pub(super) async fn write_whole_or_nothing(
    partial: &Path,
    dest: &Path,
    write: impl AsyncFnOnce(&Path) -> Result<(), agaric_core::error::AppError>,
) -> Result<(), agaric_core::error::AppError> {
    // One a crash left: `VACUUM INTO` refuses an existing file. If it cannot
    // go, the write below fails on it.
    let _ = std::fs::remove_file(partial);
    let written = async {
        write(partial).await?;
        // Windows flushes only through a handle opened for writing.
        std::fs::File::options()
            .write(true)
            .open(partial)?
            .sync_all()?;
        std::fs::rename(partial, dest)?;
        Ok(())
    }
    .await;
    if written.is_err() {
        let _ = std::fs::remove_file(partial);
    }
    written
}

/// Snapshot the vault at `db_path` into the new file `backup` with
/// `VACUUM INTO`.
///
/// A raw `std::fs::copy` of the `.db` only captured the state as of the last
/// autocheckpoint: nothing checkpoints the WAL at shutdown, so a session's
/// last commits lived only in the `-wal` and were missing from the backup.
/// `VACUUM INTO` reads through the WAL, so the snapshot holds every committed
/// transaction, and it is self-contained: restoring it needs no `-wal`.
///
/// The source connection is read-only and short-lived: the snapshot is a read
/// transaction, so the vault is untouched and no connection outlives the
/// migration that follows.
pub(crate) async fn snapshot_vault(db_path: &Path, backup: &Path) -> Result<(), sqlx::Error> {
    use sqlx::sqlite::SqliteConnectOptions;
    use sqlx::{ConnectOptions, Connection};

    let mut conn = SqliteConnectOptions::new()
        .filename(db_path)
        .read_only(true)
        .create_if_missing(false)
        .connect()
        .await?;
    // dynamic-sql: VACUUM INTO has no result schema for the compile-checked
    // macro form to validate against.
    let vacuumed = sqlx::query("VACUUM INTO ?")
        .bind(backup.to_string_lossy().into_owned())
        .execute(&mut conn)
        .await;
    let _ = conn.close().await;
    vacuumed.map(|_| ())
}

/// Whether an embedded migration is not yet applied to the vault. A vault
/// whose applied set cannot be read counts as pending, so a backup is never
/// skipped when a migration might run.
async fn has_pending_migration(db_path: &Path) -> bool {
    let Some(applied) = applied_migrations(db_path).await else {
        return true;
    };
    MIGRATIONS
        .iter()
        .filter(|m| !m.migration_type.is_down_migration())
        .any(|m| !applied.contains(&m.version))
}

/// Delete all but [`MAX_KEPT_BACKUPS`] of the pre-migration backups beside
/// `db_path`: the oldest one taken for an update to `target`, and the newest
/// of the rest.
///
/// A launch whose migration fails part way leaves the vault where only this
/// build can open it, and every launch after it backs that state up again.
/// The first backup of the update is the one the build before it can still
/// open, so it is kept while newer ones rotate past it. The update is known
/// by its target alone: a newer build's update to a later target rotates an
/// unfinished update's first backup out like any other.
///
/// A backup is `<db>.pre-migration-<unix secs>-to-<target>`; one taken before
/// the name carried a target is `<db>.pre-migration-<unix secs>`, and belongs
/// to no update. Any other suffix is ordered by the file's modified time.
///
/// A delete that fails is logged: pruning never fails boot.
fn prune_old_backups(db_path: &Path, target: i64) {
    let prefix = backup_prefix(db_path);
    let Ok(entries) = std::fs::read_dir(db_path.parent().unwrap_or(Path::new(""))) else {
        return;
    };
    // (taken, target, path)
    let mut backups: Vec<(u64, Option<i64>, std::path::PathBuf)> = entries
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let suffix = name.strip_prefix(&prefix)?;
            let (taken, to) = match suffix.split_once("-to-") {
                Some((taken, to)) => (taken, to.parse().ok()),
                None => (suffix, None),
            };
            let taken = taken.parse::<u64>().unwrap_or_else(|_| {
                entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_secs())
            });
            Some((taken, to, entry.path()))
        })
        .collect();
    // Newest first, with the first backup of this update moved to the front.
    backups.sort_by_key(|(taken, _, _)| std::cmp::Reverse(*taken));
    if let Some(first_of_update) = backups.iter().rposition(|(_, to, _)| *to == Some(target)) {
        let first = backups.remove(first_of_update);
        backups.insert(0, first);
    }
    for (_, _, path) in backups.into_iter().skip(MAX_KEPT_BACKUPS) {
        if let Err(e) = std::fs::remove_file(&path) {
            tracing::warn!(
                error = %e,
                backup = %path.display(),
                "failed to prune old pre-migration DB backup; continuing"
            );
        }
    }
}

/// The boot recovery chain on the write pool, shared by [`init_pools`] and
/// the [`init_pool`] test fixture so tests boot the way the app does:
/// recreate a lost `blocks` table, migrate, reproject from the engine, clear
/// a leaked sentinel.
async fn run_boot_recovery(pool: &SqlitePool) -> Result<(), agaric_core::error::AppError> {
    // A lost `blocks` comes back empty, so the migrations have their table.
    let blocks_recovered = ensure_blocks_table_exists(pool).await?;

    // Run migrations on the write pool (needs write access)
    tracing::info!("running database migrations");
    let started = std::time::Instant::now();
    MIGRATIONS.run(pool).await?;
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "database migrations complete"
    );
    let started = std::time::Instant::now();

    // Fill it from the per-space Loro snapshots. The marker also catches a
    // recovery a crash or a skipped space left unfinished on an earlier boot,
    // when `blocks` is present again.
    if blocks_recovered || engine_reproject_pending(pool).await? {
        reproject_blocks_from_engine(pool).await?;
    }

    // Defense-in-depth — clear any leaked op-log bypass sentinel that
    // a prior bypass transaction may have committed without removing. Must
    // run after migrations (the table exists) and before serving traffic.
    clear_leaked_bypass_sentinel(pool).await?;
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: post-migration recovery checks done"
    );
    Ok(())
}

/// Initialize separated read/write SQLite pools with WAL mode.
///
/// The write pool runs migrations on creation.  The read pool sets
/// `PRAGMA query_only = ON` so any accidental write through a read
/// connection is rejected by SQLite.
///
/// Enables `PRAGMA foreign_keys = ON` on every connection in both pools —
/// SQLite does NOT enforce FK constraints by default, so this is mandatory.
pub async fn init_pools(db_path: &Path) -> Result<DbPools, agaric_core::error::AppError> {
    // First, so a refused vault is not backed up and its backups not pruned.
    refuse_vault_too_old_to_upgrade(db_path).await?;
    let started = std::time::Instant::now();
    backup_db_before_migration(db_path).await;
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: pre-migration backup check done"
    );

    // --- Write pool: 2 connections — SQLite serialises at engine level ---
    let started = std::time::Instant::now();
    let write_opts = base_connect_options(db_path);
    let write_pool = SqlitePoolOptions::new()
        .max_connections(2)
        // Cap pool-acquire wait at 10s. sqlx defaults acquire_timeout
        // to 30s, but busy_timeout is 5s; a saturated pool would otherwise
        // freeze the UI for 30s before surfacing an error. 10s gives the
        // pool enough time to recover from a momentary write-heavy burst
        // while still returning an error well within the UI response budget.
        .acquire_timeout(std::time::Duration::from_secs(10))
        .connect_with(write_opts)
        .await?;

    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: write pool open"
    );
    run_boot_recovery(&write_pool).await?;

    // --- Read pool: 4 concurrent readers, query_only enforced ---
    let started = std::time::Instant::now();
    let read_pool = open_read_pool(db_path).await?;
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: read pool open"
    );

    Ok(DbPools {
        write: write_pool,
        read: read_pool,
    })
}

/// [`init_pools`]'s read pool: 4 concurrent readers, `query_only` enforced
/// and asserted.
async fn open_read_pool(db_path: &Path) -> Result<SqlitePool, agaric_core::error::AppError> {
    let read_opts = base_connect_options(db_path).pragma("query_only", "ON");
    let read_pool = SqlitePoolOptions::new()
        .max_connections(4)
        // See write pool: align acquire_timeout with the UX freeze budget
        // instead of sqlx's 30s default.
        .acquire_timeout(std::time::Duration::from_secs(10))
        .connect_with(read_opts)
        .await?;

    // R2: assert the read pool actually came up `query_only`. The
    // `.pragma("query_only", "ON")` above is the structural guard against
    // an accidental write through a read connection, but a
    // mis-wired connect-options builder or a future sqlx change could
    // silently drop the pragma. Acquire one read connection and confirm
    // `PRAGMA query_only == 1` at boot rather than discovering it on the
    // first errant write at runtime.
    let query_only: i64 = sqlx::query_scalar("PRAGMA query_only")
        .fetch_one(&read_pool)
        .await?;
    if query_only != 1 {
        // This is a read-pool *configuration* failure, not a snapshot
        // failure — surface it in the database domain so logs and the IPC
        // `kind` attribute the failure correctly. Route through
        // `sqlx::Error::Configuration` → `From<sqlx::Error>` so we honour the
        // "never construct `AppError::Database` directly" invariant on the
        // enum and the failure lands as `kind: "database"`.
        return Err(agaric_core::error::AppError::from(sqlx::Error::Configuration(
            format!(
                "read pool failed query_only assertion at boot: PRAGMA query_only = {query_only} \
                 (expected 1); the read pool is not write-protected"
            )
            .into(),
        )));
    }
    Ok(read_pool)
}

/// Initialize a single combined pool — **test/bench-only fixture**.
///
/// ## When to use which
///
/// | Use case | API |
/// |----------|-----|
/// | Production app startup (`lib.rs::setup`) | [`init_pools`] |
/// | Anything that needs the production split-pool semantics — `query_only = ON` reader, dedicated writer | [`init_pools`] |
/// | Unit tests / benches that just need a working migrated DB and don't care about reader/writer separation | `init_pool` (this fn) |
///
/// This creates one pool with `max_connections(5)` — the legacy
/// pre-pool-split behaviour, retained because the vast majority of
/// tests and benches don't need a `query_only` reader pool to
/// exercise their unit under test.  Tests that *do* need to verify
/// behaviour under split-pool wiring (e.g. pool-mismatch
/// regressions, MCP read-only tooling) must call [`init_pools`]
/// instead — see the `tools_ro::split_pool_tests` module for a worked
/// example.
///
/// **Do not use `init_pool` from production code paths.**  All
/// non-test/bench callers should use [`init_pools`] so the
/// `query_only` pragma rejects accidental writes through the read
/// pool at the SQLite engine level.
pub async fn init_pool(db_path: &Path) -> Result<SqlitePool, agaric_core::error::AppError> {
    #[cfg(any(test, feature = "test-util"))]
    agaric_store::test_support::seed_from_migrated_template(db_path).await;

    let connect_options = base_connect_options(db_path);

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(connect_options)
        .await?;

    run_boot_recovery(&pool).await?;
    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
        (pool, dir)
    }

    /// The boot cleanup helper deletes a leaked bypass sentinel so
    /// op_log append-only enforcement is restored. Revert-sensitive: if the
    /// `DELETE FROM _op_log_mutation_allowed` is removed, the row survives and
    /// this assertion fails.
    #[tokio::test]
    async fn clear_leaked_bypass_sentinel_deletes_leaked_row() {
        let (pool, _dir) = test_pool().await;

        // Simulate a leaked sentinel: a prior bypass transaction committed
        // (or crashed) without removing its row, disabling enforcement DB-wide.
        sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
            .execute(&pool)
            .await
            .unwrap();
        let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _op_log_mutation_allowed")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(before, 1, "sentinel row should be present before cleanup");

        clear_leaked_bypass_sentinel(&pool).await.unwrap();

        let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _op_log_mutation_allowed")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(after, 0, "boot cleanup must clear the leaked sentinel");
    }

    /// No-op when there is nothing to clear — the common (healthy) case must
    /// not error and must leave the table empty.
    #[tokio::test]
    async fn clear_leaked_bypass_sentinel_is_noop_when_absent() {
        let (pool, _dir) = test_pool().await;

        clear_leaked_bypass_sentinel(&pool).await.unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _op_log_mutation_allowed")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    /// The test fixture boots through the same recovery chain as the app, so
    /// a sentinel leaked before a reopen is gone after it, as it is in
    /// production.
    #[tokio::test]
    async fn init_pool_clears_a_leaked_bypass_sentinel_on_reopen() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let pool = init_pool(&db_path).await.unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _op_log_mutation_allowed")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "init_pool must clear the leaked sentinel at boot");
    }

    /// The `<db_name>.pre-migration-*` siblings in `dir`.
    fn pre_migration_backups(dir: &Path, db_name: &str) -> Vec<std::path::PathBuf> {
        let prefix = format!("{db_name}.pre-migration-");
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(std::result::Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(&prefix))
            })
            .collect()
    }

    fn count_pre_migration_backups(dir: &Path, db_name: &str) -> usize {
        pre_migration_backups(dir, db_name).len()
    }

    /// Remove the newest `_sqlx_migrations` record from a migrated `pool` so
    /// the embedded migrator has exactly one version that is no longer applied —
    /// i.e. a genuinely pending migration. Deliberately no checkpoint: the
    /// deletion may sit in the `-wal`, and the backup must see it there.
    async fn make_migration_pending(pool: &SqlitePool) {
        let deleted = sqlx::query(
            "DELETE FROM _sqlx_migrations \
             WHERE version = (SELECT MAX(version) FROM _sqlx_migrations)",
        )
        .execute(pool)
        .await
        .unwrap()
        .rows_affected();
        assert_eq!(deleted, 1, "expected to un-apply exactly one migration");
    }

    /// The single `<db_name>.pre-migration-*` sibling in `dir`.
    fn single_pre_migration_backup(dir: &Path, db_name: &str) -> std::path::PathBuf {
        let backups = pre_migration_backups(dir, db_name);
        assert_eq!(
            backups.len(),
            1,
            "exactly one pre-migration backup expected"
        );
        backups.into_iter().next().unwrap()
    }

    /// Fetch one `i64` from the SQLite file at `path` over a fresh connection,
    /// so the assertion reads the backup the way a restore would.
    async fn scalar_from_file(path: &Path, sql: &'static str) -> i64 {
        use sqlx::ConnectOptions;
        let mut conn = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(false)
            .connect()
            .await
            .unwrap();
        sqlx::query_scalar(sql).fetch_one(&mut conn).await.unwrap()
    }

    /// When a migration is genuinely pending, a timestamped backup of
    /// the pre-migration vault is created and opens as a SQLite file holding the
    /// vault's content. Not a byte comparison: `VACUUM INTO` rebuilds pages, so
    /// the backup is a logical snapshot, not a copy of the file.
    /// Revert-sensitive: removing the `backup_db_before_migration` snapshot fails.
    #[tokio::test]
    async fn backup_created_with_vault_content_when_migration_pending() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        let pool = init_pool(&db_path).await.unwrap();
        make_migration_pending(&pool).await;
        let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
            .fetch_one(&pool)
            .await
            .unwrap();
        drop(pool);

        backup_db_before_migration(&db_path).await;

        let backup = single_pre_migration_backup(dir.path(), "notes.db");
        let backed_up = scalar_from_file(&backup, "SELECT COUNT(*) FROM _sqlx_migrations").await;
        assert_eq!(
            backed_up, applied,
            "backup must hold the vault's applied-migration records"
        );
    }

    /// The backup must hold commits that are still only in the `-wal`.
    /// The app never closes its pools, so a killed process leaves the session's
    /// last commits uncheckpointed; a raw copy of the `.db` lost them.
    /// Revert-sensitive: replacing `VACUUM INTO` with `std::fs::copy` fails.
    ///
    /// The pool is leaked, not dropped, so the writer and the `-shm` are still
    /// live when the snapshot runs: this pins the read-through-WAL path. A
    /// killed process's cold `-wal` recovery would need a subprocess and is
    /// not covered.
    #[tokio::test]
    async fn backup_includes_rows_still_in_hot_wal() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        let pool = init_pool(&db_path).await.unwrap();
        make_migration_pending(&pool).await;
        sqlx::query("CREATE TABLE wal_probe (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO wal_probe (id) VALUES (1), (2), (3)")
            .execute(&pool)
            .await
            .unwrap();
        // Leak, don't drop: a clean close checkpoints and deletes the WAL,
        // which is exactly what a killed process never does.
        std::mem::forget(pool);

        backup_db_before_migration(&db_path).await;

        let backup = single_pre_migration_backup(dir.path(), "notes.db");
        let rows = scalar_from_file(&backup, "SELECT COUNT(*) FROM wal_probe").await;
        assert_eq!(
            rows, 3,
            "backup must include the rows committed only to the -wal"
        );
    }

    /// The core fix: a fully-migrated DB has nothing pending, so NO
    /// backup is created (this is what stopped the per-boot accumulation).
    #[tokio::test]
    async fn backup_skipped_when_no_migration_pending() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        // Fully migrated: every embedded version is recorded in `_sqlx_migrations`.
        let pool = init_pool(&db_path).await.unwrap();
        drop(pool);

        backup_db_before_migration(&db_path).await;

        assert_eq!(
            count_pre_migration_backups(dir.path(), "notes.db"),
            0,
            "a fully-migrated DB must NOT produce a pre-migration backup"
        );
    }

    /// Fail-safe: if the pending state can't be determined (a non-empty
    /// file whose `_sqlx_migrations` table can't be read), the backup MUST still
    /// happen. Never skip when a migration might run.
    #[tokio::test]
    async fn backup_created_when_pending_state_undeterminable() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        // Non-empty, but not a readable sqlx-migrated SQLite DB.
        std::fs::write(&db_path, b"this is not a valid sqlite database file").unwrap();

        backup_db_before_migration(&db_path).await;

        assert_eq!(
            std::fs::read(single_pre_migration_backup(dir.path(), "notes.db")).unwrap(),
            b"this is not a valid sqlite database file",
            "fail-safe: an undeterminable vault must still be backed up, byte for byte"
        );
        assert!(
            !dir.path().join("notes.db.pre-migration.partial").exists(),
            "the copy was renamed into place"
        );
    }

    #[test]
    fn a_phone_is_told_what_a_phone_can_do_with_a_vault_too_old() {
        let phone = vault_too_old_refusal(47, true);
        assert!(phone.contains("database is at version 47"), "{phone}");
        assert!(
            phone.contains("uninstall Agaric, install it again and pair the two again"),
            "{phone}"
        );
        assert!(
            phone.contains(
                "If this phone was never paired, do not uninstall Agaric or clear its storage: \
                 either deletes your notes."
            ),
            "{phone}"
        );
        assert!(
            !phone.contains("Open the vault once with Agaric 0.5.0"),
            "a phone cannot install an older version: {phone}"
        );

        let desktop = vault_too_old_refusal(47, false);
        assert!(
            desktop.contains("Open the vault once with Agaric 0.5.0, then update again."),
            "{desktop}"
        );
        assert!(!desktop.contains("uninstall"), "{desktop}");
    }

    #[test]
    fn the_copies_of_a_vault_are_its_backups_and_daily_snapshots_by_name() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        for name in [
            "notes.db",
            "notes.db-wal",
            "notes.db.pre-migration.partial",
            "notes.db.pre-restore-1766400000",
            "notes.db.pre-migration-1766400000-to-141",
            "notes.db.daily-2026-12-21",
            "notes.db.daily-2026-12-20",
            "other.db.daily-2026-12-21",
        ] {
            std::fs::write(dir.path().join(name), b"").unwrap();
        }

        assert_eq!(
            vault_copy_names(&db_path).unwrap(),
            [
                "notes.db.daily-2026-12-20",
                "notes.db.daily-2026-12-21",
                "notes.db.pre-migration-1766400000-to-141",
            ]
        );
        assert!(
            vault_copy_names(&dir.path().join("no-such-folder/notes.db")).is_err(),
            "a folder that cannot be read is an error, not an empty list"
        );
    }

    /// The names of the pre-migration siblings of `notes.db` in `dir`, sorted.
    fn backup_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.starts_with("notes.db.pre-migration"))
            .collect();
        names.sort();
        names
    }

    /// What pruning for an update to schema 140 leaves of `names`.
    fn pruned(names: &[&str]) -> Vec<String> {
        let dir = TempDir::new().unwrap();
        for name in names {
            std::fs::write(dir.path().join(name), b"backup").unwrap();
        }
        prune_old_backups(&dir.path().join("notes.db"), 140);
        backup_names(dir.path())
    }

    /// Backups whose names carry no target belong to no update: the newest
    /// three are kept, as before the name carried one.
    #[test]
    fn prune_old_backups_keeps_newest_three() {
        assert_eq!(
            pruned(&[
                "notes.db.pre-migration-100",
                "notes.db.pre-migration-200",
                "notes.db.pre-migration-300",
                "notes.db.pre-migration-400",
                "notes.db.pre-migration-500",
                "notes.db.pre-migration-600",
            ]),
            [
                "notes.db.pre-migration-400",
                "notes.db.pre-migration-500",
                "notes.db.pre-migration-600",
            ]
        );
    }

    /// Five launches of one update that each failed: the first backup is the
    /// vault the previous version can open, so it outlives the rotation.
    #[test]
    fn prune_keeps_the_first_backup_of_the_update_and_the_newest_two() {
        assert_eq!(
            pruned(&[
                "notes.db.pre-migration-100-to-140",
                "notes.db.pre-migration-200-to-140",
                "notes.db.pre-migration-300-to-140",
                "notes.db.pre-migration-400-to-140",
                "notes.db.pre-migration-500-to-140",
            ]),
            [
                "notes.db.pre-migration-100-to-140",
                "notes.db.pre-migration-400-to-140",
                "notes.db.pre-migration-500-to-140",
            ]
        );
    }

    /// Only this update's backups compete for the kept first slot: an older
    /// update's, and one with no target in its name, rotate out by age.
    #[test]
    fn prune_takes_the_first_backup_from_this_update_only() {
        assert_eq!(
            pruned(&[
                "notes.db.pre-migration-50",
                "notes.db.pre-migration-100-to-139",
                "notes.db.pre-migration-200-to-140",
                "notes.db.pre-migration-300-to-140",
                "notes.db.pre-migration-400-to-140",
                "notes.db.pre-migration-500-to-140",
            ]),
            [
                "notes.db.pre-migration-200-to-140",
                "notes.db.pre-migration-400-to-140",
                "notes.db.pre-migration-500-to-140",
            ]
        );
    }

    /// The first launch of an update: its one backup is also the newest, and
    /// three are still kept.
    #[test]
    fn prune_keeps_three_when_the_updates_first_backup_is_the_newest() {
        assert_eq!(
            pruned(&[
                "notes.db.pre-migration-100",
                "notes.db.pre-migration-200-to-139",
                "notes.db.pre-migration-300-to-139",
                "notes.db.pre-migration-400-to-140",
            ]),
            [
                "notes.db.pre-migration-200-to-139",
                "notes.db.pre-migration-300-to-139",
                "notes.db.pre-migration-400-to-140",
            ]
        );
    }

    /// A migrated vault with one migration un-applied, closed.
    async fn pending_vault(dir: &Path) -> std::path::PathBuf {
        let db_path = dir.join("notes.db");
        let pool = init_pool(&db_path).await.unwrap();
        make_migration_pending(&pool).await;
        pool.close().await;
        db_path
    }

    /// The backup's name says which update it was taken for, which is what
    /// pruning keeps the first of.
    #[tokio::test]
    async fn the_backup_is_named_for_the_schema_the_update_leads_to() {
        let dir = TempDir::new().unwrap();
        let db_path = pending_vault(dir.path()).await;

        assert!(take_backup(&db_path, 1234, 140, u64::MAX).await.unwrap());

        assert_eq!(
            backup_names(dir.path()),
            ["notes.db.pre-migration-1234-to-140"]
        );
    }

    #[tokio::test]
    async fn a_disk_with_less_room_than_the_vault_takes_no_backup_and_prunes_none() {
        let dir = TempDir::new().unwrap();
        let db_path = pending_vault(dir.path()).await;
        let vault_bytes = std::fs::metadata(&db_path).unwrap().len();
        let older = [
            "notes.db.pre-migration-100",
            "notes.db.pre-migration-200",
            "notes.db.pre-migration-300",
            "notes.db.pre-migration-400",
        ];
        for name in older {
            std::fs::write(dir.path().join(name), b"backup").unwrap();
        }

        backup_given_free_space(&db_path, || vault_bytes - 1).await;

        assert_eq!(
            backup_names(dir.path()),
            older,
            "one byte short of the vault's size is no room: none taken, none pruned"
        );
        assert!(
            take_backup(&db_path, 1234, 140, vault_bytes).await.unwrap(),
            "room for exactly the vault is room"
        );
    }

    /// A copy that fails leaves nothing under the backup's name and nothing
    /// half written beside it. It fails here on a directory in the way of
    /// the rename.
    #[tokio::test]
    async fn a_backup_that_fails_leaves_no_file() {
        let dir = TempDir::new().unwrap();
        let db_path = pending_vault(dir.path()).await;
        let in_the_way = dir.path().join("notes.db.pre-migration-1234-to-140");
        std::fs::create_dir(&in_the_way).unwrap();

        take_backup(&db_path, 1234, 140, u64::MAX)
            .await
            .expect_err("a file cannot be renamed over a directory");

        assert_eq!(
            backup_names(dir.path()),
            ["notes.db.pre-migration-1234-to-140"],
            "only the directory that was in the way"
        );
        assert!(in_the_way.is_dir());
    }

    /// A launch killed during its backup leaves half a copy under the
    /// partial name. The next launch's backup replaces it, and it is never
    /// one of the backups. The backup is still the snapshot that reads
    /// through the `-wal`: `VACUUM INTO` refuses a file that exists, and the
    /// raw copy taken in its place would lack the table.
    #[tokio::test]
    async fn a_partial_backup_left_by_a_killed_launch_is_replaced() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        let pool = init_pool(&db_path).await.unwrap();
        make_migration_pending(&pool).await;
        sqlx::query("CREATE TABLE wal_probe (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        // Leaked, as in `backup_includes_rows_still_in_hot_wal`.
        std::mem::forget(pool);
        let partial = dir.path().join("notes.db.pre-migration.partial");
        std::fs::write(&partial, b"half a database").unwrap();

        backup_db_before_migration(&db_path).await;

        let backup = single_pre_migration_backup(dir.path(), "notes.db");
        assert_eq!(
            scalar_from_file(
                &backup,
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'wal_probe'"
            )
            .await,
            1,
            "the backup is the snapshot, with what is only in the -wal"
        );
        assert!(!partial.exists(), "the half copy is gone");
    }

    /// The half copy is the size of the vault, so on a disk with room for one
    /// copy it is what would leave no room for the backup.
    #[tokio::test]
    async fn a_partial_backup_left_by_a_killed_launch_does_not_cost_the_next_backup_its_room() {
        let dir = TempDir::new().unwrap();
        let db_path = pending_vault(dir.path()).await;
        let vault_bytes = std::fs::metadata(&db_path).unwrap().len();
        let partial = dir.path().join("notes.db.pre-migration.partial");
        std::fs::write(&partial, b"half a database").unwrap();

        backup_given_free_space(&db_path, || {
            if partial.exists() {
                vault_bytes - 1
            } else {
                vault_bytes
            }
        })
        .await;

        single_pre_migration_backup(dir.path(), "notes.db");
    }

    /// With nothing to migrate no backup is written, and the half copy still
    /// goes: it is the size of the vault.
    #[tokio::test]
    async fn a_partial_backup_is_removed_when_nothing_is_pending() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("notes.db");
        init_pool(&db_path).await.unwrap().close().await;
        let partial = dir.path().join("notes.db.pre-migration.partial");
        std::fs::write(&partial, b"half a database").unwrap();

        backup_db_before_migration(&db_path).await;

        assert_eq!(backup_names(dir.path()), [] as [&str; 0]);
    }

    /// The backup is a safe no-op for the cases that must NOT produce a
    /// copy and must NOT error: a missing file (fresh vault), the `:memory:`
    /// sentinel, and a zero-byte shell. These return before the pending probe.
    #[tokio::test]
    async fn backup_db_before_migration_skips_missing_and_in_memory() {
        let dir = TempDir::new().unwrap();

        // Missing file (fresh vault): no backup, no panic.
        let missing = dir.path().join("does-not-exist.db");
        backup_db_before_migration(&missing).await;
        assert!(
            std::fs::read_dir(dir.path()).unwrap().next().is_none(),
            "a missing file must not produce any backup"
        );

        // In-memory sentinel path: no backup, no panic.
        backup_db_before_migration(Path::new(":memory:")).await;

        // Zero-byte shell: no backup.
        let empty = dir.path().join("empty.db");
        std::fs::File::create(&empty).unwrap();
        backup_db_before_migration(&empty).await;
        let has_backup = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(std::result::Result::ok)
            .any(|e| e.file_name().to_string_lossy().contains("pre-migration"));
        assert!(!has_backup, "a zero-byte file must not be backed up");
    }
}
