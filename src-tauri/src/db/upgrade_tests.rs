//! [`init_pools`] over vaults other builds left: one too old to upgrade, one
//! from a newer build, and one whose upgrade stops part way.
//!
//! The vaults are seeded at a schema level by running the embedded
//! migrations up to it, so `_sqlx_migrations` is what sqlx wrote. Each schema
//! a release left is walked in `crate::upgrade_walk_tests`.

use super::{base_connect_options, init_pools};
use sqlx::SqlitePool;
use sqlx::sqlite::SqlitePoolOptions;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

/// A vault at schema `level` holding one page with one property, closed so
/// that the file on disk is all of it.
pub(crate) async fn vault_at(dir: &Path, level: i64) -> PathBuf {
    let db_path = dir.join("notes.db");
    let pool = open(&db_path).await;
    sqlx::migrate!("./migrations")
        .run_to(level, &pool)
        .await
        .unwrap_or_else(|e| panic!("migrate to {level}: {e}"));
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('PAGE', 'page', 'A page')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES ('PAGE', 'author', 'Le Guin')")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    db_path
}

pub(crate) async fn open(db_path: &Path) -> SqlitePool {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(base_connect_options(db_path))
        .await
        .unwrap()
}

async fn newest_applied(db_path: &Path) -> i64 {
    let pool = open(db_path).await;
    let newest = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    pool.close().await;
    newest
}

fn head() -> i64 {
    sqlx::migrate!("./migrations")
        .iter()
        .map(|m| m.version)
        .max()
        .unwrap()
}

/// The names of the vault's pre-migration backups, sorted.
pub(crate) fn backups(db_path: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(db_path.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.contains(".pre-migration"))
        .collect();
    names.sort();
    names
}

pub(crate) fn seed_backups(db_path: &Path, names: &[&str]) {
    for name in names {
        std::fs::write(db_path.with_file_name(name), b"an older backup").unwrap();
    }
}

/// 89 is 0.5.0's head: the oldest vault this build upgrades.
#[tokio::test]
async fn a_vault_at_0089_is_upgraded_to_head() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), 89).await;

    let pools = init_pools(&db_path).await.expect("a vault at 0089 opens");
    pools.write.close().await;
    pools.read.close().await;

    assert_eq!(newest_applied(&db_path).await, head());
}

#[tokio::test]
async fn a_vault_from_a_newer_build_is_refused_and_left_unchanged() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), head()).await;
    let pool = open(&db_path).await;
    sqlx::query(
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) \
         VALUES (9999, 'from a newer build', 1, x'00', 0)",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
    let before = std::fs::read(&db_path).unwrap();

    let refusal = init_pools(&db_path)
        .await
        .err()
        .map(|e| e.to_string())
        .expect("a vault a newer build migrated must be refused");

    assert_eq!(
        refusal,
        "Migration error: migration 9999 was previously applied but is missing in the resolved migrations"
    );
    assert!(
        std::fs::read(&db_path).unwrap() == before,
        "the newer build's vault is byte for byte what it was"
    );
    assert_eq!(
        backups(&db_path),
        [] as [&str; 0],
        "and it is not backed up"
    );
}

/// sqlx commits each migration with its `_sqlx_migrations` row, so a launch
/// that fails at one keeps the ones before it and the next launch resumes.
#[tokio::test]
async fn a_migration_that_fails_keeps_the_earlier_ones_and_the_next_launch_finishes() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), 136).await;
    // 0138 creates this index, so the launch applies 0137 and fails at 0138.
    let pool = open(&db_path).await;
    sqlx::query("CREATE INDEX idx_op_log_purge_ops ON op_log (seq)")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let failure = init_pools(&db_path)
        .await
        .err()
        .map(|e| e.to_string())
        .expect("the launch fails at 0138");

    assert!(
        failure.contains("while executing migration 138"),
        "{failure}"
    );
    assert_eq!(
        newest_applied(&db_path).await,
        137,
        "0137 stays applied when 0138 fails"
    );

    let pool = open(&db_path).await;
    sqlx::query("DROP INDEX idx_op_log_purge_ops")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    let pools = init_pools(&db_path)
        .await
        .expect("the next launch finishes");
    pools.write.close().await;
    pools.read.close().await;
    assert_eq!(newest_applied(&db_path).await, head());
}

/// Pins `init_pools`' backup step: a pending migration is backed up before
/// it runs, and the backup holds the vault as it was.
#[tokio::test]
async fn init_pools_backs_the_vault_up_before_a_pending_migration() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), head() - 1).await;

    let pools = init_pools(&db_path).await.unwrap();
    pools.write.close().await;
    pools.read.close().await;

    let taken = backups(&db_path);
    assert_eq!(taken.len(), 1, "one backup of the update: {taken:?}");
    assert_eq!(
        newest_applied(&db_path.with_file_name(&taken[0])).await,
        head() - 1,
        "the backup is the vault before the migration ran"
    );
}

/// Pins `init_pools`' prune step on a launch with nothing to migrate.
#[tokio::test]
async fn init_pools_prunes_old_backups_when_nothing_is_pending() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), head()).await;
    seed_backups(
        &db_path,
        &[
            "notes.db.pre-migration-100",
            "notes.db.pre-migration-200",
            "notes.db.pre-migration-300",
            "notes.db.pre-migration-400",
            "notes.db.pre-migration-500",
        ],
    );

    let pools = init_pools(&db_path).await.unwrap();
    pools.write.close().await;
    pools.read.close().await;

    assert_eq!(
        backups(&db_path),
        [
            "notes.db.pre-migration-300",
            "notes.db.pre-migration-400",
            "notes.db.pre-migration-500",
        ]
    );
}

/// A backup that cannot be written must not cost the vault its good ones.
/// The write fails here on a directory where each of the next seconds'
/// backups would be renamed to.
#[tokio::test]
async fn a_backup_that_cannot_be_written_prunes_none() {
    let dir = TempDir::new().unwrap();
    let db_path = vault_at(dir.path(), head() - 1).await;
    let good = [
        "notes.db.pre-migration-100",
        "notes.db.pre-migration-200",
        "notes.db.pre-migration-300",
    ];
    seed_backups(&db_path, &good);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    for taken in now..now + 60 {
        let in_the_way = format!("notes.db.pre-migration-{taken}-to-{}", head());
        std::fs::create_dir(db_path.with_file_name(in_the_way)).unwrap();
    }

    let pools = init_pools(&db_path)
        .await
        .expect("boot goes on without a backup");
    pools.write.close().await;
    pools.read.close().await;

    let files: Vec<String> = backups(&db_path)
        .into_iter()
        .filter(|name| db_path.with_file_name(name).is_file())
        .collect();
    assert_eq!(files, good, "no backup was written and none was pruned");
}
