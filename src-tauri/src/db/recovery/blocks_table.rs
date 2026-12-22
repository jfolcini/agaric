//! The `blocks`-table rebuild: recreate a lost `blocks` in its head shape
//! before migrations run, for the engine reprojection to fill.

use sqlx::SqlitePool;

use super::engine::{
    ENGINE_REPROJECT_PENDING_KEY, delta_rows_boot_reads, persisted_engine_snapshot_count,
};
use crate::db::now_ms;

/// The HEAD shape of `blocks`, mirroring the rebuild in
/// `migrations/0089_spaces_registry.sql` (`_new_blocks`, renamed to `blocks` by
/// that migration). 0089 is the last migration that touches this table: nothing
/// in 0090..head `ALTER`s `blocks` or adds/removes a `blocks` index, so 0089's
/// output IS the head schema.
///
/// WHY A RUST COPY RATHER THAN A DERIVATION. The authoritative object is the
/// `blocks` table itself, and this constant is only ever used when that table is
/// GONE — there is nothing left on the damaged vault to derive from. The two
/// derivations that would work both trade a pinned copy for a worse failure
/// mode:
///
///   * Re-running 0089 is impossible. It is a *rebuild* (it copies out of an
///     existing `blocks`), it is already recorded in `_sqlx_migrations` on the
///     at-head vault this branch targets so `sqlx::migrate!` will never re-run
///     it, and migrations are immutable.
///   * Materialising a scratch database, migrating it to head, and reading the
///     DDL back out of its `sqlite_master` would derive the shape exactly — at
///     the cost of a second, unsupervised ~110-migration run (temp-file
///     placement, disk, its own failure modes) on the one code path that
///     already means "this vault is damaged". Adding a new boot-time failure
///     mode to a disaster path is a bad trade.
///
/// So the copy stays and DRIFT IS MADE LOUD INSTEAD OF SILENT:
/// `recovered_blocks_schema_matches_migrated_head_3269` boots a normally
/// migrated database, reads `blocks` and every `blocks` index straight out of
/// `sqlite_master`, then drops the table, runs this recovery, and asserts the
/// two schemas are normalisation-identical. Any future migration that changes
/// the table or its index set turns that test red instead of letting recovered
/// vaults quietly diverge from healthy ones.
pub(super) const HEAD_BLOCKS_TABLE_DDL: &str = "CREATE TABLE blocks (
    id             TEXT NOT NULL PRIMARY KEY,
    block_type     TEXT NOT NULL DEFAULT 'content',
    content        TEXT,
    parent_id      TEXT REFERENCES blocks(id),
    position       INTEGER,
    deleted_at     INTEGER CHECK (deleted_at IS NULL OR deleted_at >= 0),
    todo_state     TEXT,
    priority       TEXT,
    due_date       TEXT,
    scheduled_date TEXT,
    page_id        TEXT REFERENCES blocks(id),
    space_id       TEXT REFERENCES spaces(id) ON DELETE SET NULL,
    CONSTRAINT page_id_self_for_pages CHECK (
        block_type != 'page' OR page_id = id
    ),
    CONSTRAINT block_type_valid CHECK (
        block_type IN ('content', 'tag', 'page')
    )
) STRICT";

/// The head index set for `blocks`, verbatim from
/// `migrations/0089_spaces_registry.sql`. Same single-source-of-truth argument
/// (and the same drift-detecting test) as [`HEAD_BLOCKS_TABLE_DDL`].
///
/// `IF NOT EXISTS` throughout: these are re-issued on a table that may already
/// carry them (a later rebuild migration re-creates them too), so the statements
/// must be idempotent.
pub(super) const HEAD_BLOCKS_INDEXES: &[&str] = &[
    "CREATE INDEX IF NOT EXISTS idx_blocks_deleted
    ON blocks(deleted_at, id) WHERE deleted_at IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_blocks_todo
    ON blocks(todo_state) WHERE todo_state IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_blocks_due
    ON blocks(due_date) WHERE due_date IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_blocks_scheduled
    ON blocks(scheduled_date) WHERE scheduled_date IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_blocks_page_alive
    ON blocks(id) WHERE block_type = 'page' AND deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_blocks_parent_covering
    ON blocks(parent_id, deleted_at, position, id)",
    "CREATE INDEX IF NOT EXISTS idx_blocks_page_id
    ON blocks(page_id)",
    "CREATE INDEX IF NOT EXISTS idx_blocks_journal_date
    ON blocks(content) WHERE block_type = 'page' AND content LIKE '____-__-__'",
    "CREATE INDEX IF NOT EXISTS idx_blocks_type
    ON blocks(block_type, deleted_at, id)",
    "CREATE INDEX IF NOT EXISTS idx_blocks_space_type
    ON blocks(space_id, block_type, deleted_at, id)",
];

/// 0089 produced the head shape of `blocks` and is the last migration that
/// touches the table, so from 0089 on [`HEAD_BLOCKS_TABLE_DDL`] is the shape
/// the vault expects.
const HEAD_BLOCKS_SHAPE_MIN_MIGRATION: i64 = 89;

/// If `blocks` is gone from a vault that has run migrations (a rebuild
/// migration's `DROP TABLE` that was not rolled back, or outside damage),
/// recreate it empty in its head shape and arm
/// [`ENGINE_REPROJECT_PENDING_KEY`] in the same transaction, so the engine
/// reprojection after the migrations fills it, on this boot or a later one.
///
/// Returns `true` iff it recreated the table.
///
/// # Errors
///
/// A vault older than 0089, or one with no engine snapshot and no delta row
/// boot reads to reproject, is refused: nothing this build holds can rebuild it. Opening it once with
/// Agaric 1.0.10, which replays the op log, does.
pub(crate) async fn ensure_blocks_table_exists(
    pool: &SqlitePool,
) -> Result<bool, agaric_core::error::AppError> {
    let exists = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'blocks'"
    )
    .fetch_one(pool)
    .await?
        > 0;
    if exists {
        return Ok(false);
    }
    // A fresh database has run no migration yet.
    let migrations_table_exists: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'"
    )
    .fetch_one(pool)
    .await?;
    if migrations_table_exists == 0 {
        return Ok(false);
    }
    let max_applied_migration =
        sqlx::query_scalar!(r#"SELECT IFNULL(MAX(version), 0) AS "v!: i64" FROM _sqlx_migrations"#)
            .fetch_one(pool)
            .await?;
    if max_applied_migration == 0 {
        return Ok(false);
    }

    let delta_rows = delta_rows_boot_reads(pool).await?;
    let mut tx = pool.begin().await?;
    let snapshots = persisted_engine_snapshot_count(&mut tx).await?;
    tracing::warn!(
        max_applied_migration,
        snapshots,
        delta_rows,
        "blocks table missing; recreating it for the engine reprojection"
    );
    if max_applied_migration < HEAD_BLOCKS_SHAPE_MIN_MIGRATION
        || (snapshots == 0 && delta_rows == 0)
    {
        return Err(agaric_core::error::AppError::Internal(format!(
            "the vault's blocks table is missing and this build cannot rebuild it \
             (migration {max_applied_migration}, {snapshots} engine snapshots, {delta_rows} \
             engine delta rows): open the vault once with Agaric 1.0.10, which rebuilds it from \
             the op log"
        )));
    }
    // `spaces` may be gone with the table, so the table's FK targets are
    // checked at COMMIT, as migration 0089's own rebuild does.
    // dynamic-sql: a PRAGMA, which the `query!` macros cannot describe.
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *tx)
        .await?;
    // dynamic-sql: DDL creating the table `query!` would validate against; a
    // `const` shared with the drift test
    // (`recovered_blocks_schema_matches_migrated_head_3269`).
    sqlx::query(HEAD_BLOCKS_TABLE_DDL).execute(&mut *tx).await?;
    for stmt in HEAD_BLOCKS_INDEXES {
        // dynamic-sql: DDL iterated from the `HEAD_BLOCKS_INDEXES` table the
        // drift test compares against `sqlite_master`.
        sqlx::query(*stmt).execute(&mut *tx).await?;
    }
    sqlx::query!(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)",
        ENGINE_REPROJECT_PENDING_KEY,
        now_ms(),
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}
