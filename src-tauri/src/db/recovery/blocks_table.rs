//! The `blocks`-table rebuild: recreate a lost `blocks` in the era-correct
//! shape before migrations run, and replay the op log into it.

use sqlx::SqlitePool;

use super::op_log_replay::{
    DERIVED_RECOVERY_PENDING_KEY, ReplayDiagnostics, recover_blocks_from_op_log,
};
use crate::db::now_ms;

// ======================================================================
// Recovery helpers for corrupted databases (missing blocks table)
// ======================================================================

/// #3269: the HEAD shape of `blocks`, mirroring the rebuild in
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

/// #3269: the head index set for `blocks`, verbatim from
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

/// #3269: the lowest `_sqlx_migrations` stamp for which [`HEAD_BLOCKS_TABLE_DDL`]
/// is the correct table to create.
///
/// 0089 is the migration that produced the head shape, and it is also the LAST
/// migration that does any DDL on `blocks` — nothing in 0090..head `CREATE`s,
/// `DROP`s or `ALTER`s the table, and nothing adds or drops a `blocks` index.
/// (Only 0096 and 0110 mention `blocks` at all, both as read-only subqueries /
/// joins.) Two consequences, and the whole predicate rests on them:
///
///  * At or above this stamp the head DDL IS the era-correct shape, so creating
///    it is not "getting ahead of the migrations" — it is reproducing exactly
///    what the vault should already have had.
///  * No pending migration will rebuild `blocks` afterwards, so whatever this
///    recovery creates is PERMANENT for the rest of the vault's life. That is
///    why a constraint-free scaffold must not be left behind here: it is not
///    temporary, it is forever.
///
/// Below this stamp the scaffold is both correct and necessary — a pre-0080 era
/// cannot express `STRICT` + INTEGER `deleted_at`, `space_id` does not exist
/// before 0086, the `spaces` FK target does not exist before 0089, and a
/// pending rebuild migration WILL re-create the table with the era's real
/// constraints.
///
/// **If a future migration touches `blocks`, revisit this constant.** The moment
/// migration N does DDL on the table, stamps in `[89, N)` stop being at-head
/// shapes and this bound must move to N.
/// `recovered_blocks_schema_matches_migrated_head_3269` is the tripwire: it
/// compares the recovered table against the freshly-migrated one, so a changed
/// head shape fails there rather than silently shipping the wrong DDL to
/// mid-range vaults.
const HEAD_BLOCKS_SHAPE_MIN_MIGRATION: i64 = 89;

/// This bound is also load-bearing for the SCAFFOLD FALLBACK, which is not
/// obvious from either site. `rebuild_blocks_table` issues the fallback with
/// `head_indexes: head_shape_applies`, and [`HEAD_BLOCKS_INDEXES`] contains
/// `idx_blocks_space_type ON blocks(space_id, …)` — a column the scaffold only
/// creates when `has_space_id_column` (stamp >= 86) is true. The fallback is
/// therefore safe only because `head_shape_applies` implies a stamp at or above
/// this constant, which implies the 0086 era. Lowering the constant below 86
/// would silently make the head index set reference a column the fallback table
/// does not have — a `CREATE INDEX` failure on the recovery path that only
/// fires for a mid-range vault whose constrained rebuild was also rejected.
const _: () = assert!(
    HEAD_BLOCKS_SHAPE_MIN_MIGRATION >= 86,
    "HEAD_BLOCKS_INDEXES indexes blocks(space_id), which exists only from \
     migration 0086; the scaffold fallback issues those indexes whenever \
     head_shape_applies, so this floor must stay at or above 86"
);

/// #3269: which shape [`rebuild_blocks_table`] should give the replacement
/// `blocks` table's columns and constraints.
#[derive(Clone, Copy)]
enum BlocksTableShape {
    /// The real head shape: [`HEAD_BLOCKS_TABLE_DDL`] verbatim (STRICT + FKs +
    /// CHECK constraints). Carries no era switches: it is only ever chosen at a stamp
    /// ≥ [`HEAD_BLOCKS_SHAPE_MIN_MIGRATION`], which already implies
    /// `deleted_at` is INTEGER epoch-ms (0080) and `space_id` exists (0086).
    Head,
    /// The era-correct constraint-free scaffold — used below
    /// [`HEAD_BLOCKS_SHAPE_MIN_MIGRATION`], and as the fallback when the head
    /// shape refuses the recovered data.
    Scaffold {
        /// `deleted_at` is INTEGER epoch-ms (post-0080) rather than rfc3339 TEXT.
        deleted_at_is_ms: bool,
        /// The era's `blocks` carries `space_id` (post-0086).
        has_space_id_column: bool,
    },
}

impl BlocksTableShape {
    /// The `deleted_at` encoding the op-log replay must write. Head implies
    /// epoch-ms (its stamp floor is above 0080), so the era switch only ever
    /// varies on the scaffold.
    fn deleted_at_is_ms(self) -> bool {
        match self {
            Self::Head => true,
            Self::Scaffold {
                deleted_at_is_ms, ..
            } => deleted_at_is_ms,
        }
    }
}

/// #3269: the full instruction for one [`rebuild_blocks_table`] attempt.
#[derive(Clone, Copy)]
struct RecoveredBlocksShape {
    table: BlocksTableShape,
    /// Issue [`HEAD_BLOCKS_INDEXES`] after the replay.
    head_indexes: bool,
}

/// [`ensure_blocks_table_exists`]'s constrained attempt (#3269): rebuild
/// `blocks` in the head shape when its FK target table is still there.
/// `Ok(true)` iff that attempt committed and emitted its diagnostics;
/// `Ok(false)` sends the caller to the constraint-free scaffold.
async fn try_head_shape_rebuild(pool: &SqlitePool) -> Result<bool, agaric_core::error::AppError> {
    // Pre-flight the one FK target the head DDL names outside `blocks`
    // itself. The known-reachable failure mode is external damage broad
    // enough to have taken `spaces` too; SQLite resolves FK targets at DML
    // time, not DDL time, so the `CREATE TABLE` succeeds and the whole
    // replay then aborts on the first insert with "no such table:
    // main.spaces". Checking first turns that case into ONE replay instead
    // of two (see the retry note in `ensure_blocks_table_exists`) — the attempt is only worth making
    // when it can plausibly succeed.
    let spaces_exists: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'spaces'"
    )
    .fetch_one(pool)
    .await?;
    if spaces_exists > 0 {
        let head_shape = RecoveredBlocksShape {
            table: BlocksTableShape::Head,
            head_indexes: true,
        };
        match rebuild_blocks_table(pool, head_shape).await {
            Ok(diagnostics) => {
                // #3269 R5: emitted HERE, by the attempt that actually
                // committed. The replay used to log from inside itself, so
                // the retry below double-reported the `DISASTER RECOVERY
                // DATA LOSS (#2504)` error and every per-op warning — a
                // post-mortem reading the log would double-count the damage.
                diagnostics.emit();
                return Ok(true);
            }
            Err(err) => {
                tracing::error!(
                    error = %err,
                    "constrained `blocks` rebuild failed — falling back to the constraint-free \
                     recovery scaffold (#3269). The recovered table gets the head indexes but \
                     NOT the STRICT / FK / CHECK constraints; run a rebuild or re-sync to \
                     restore the full schema."
                );
            }
        }
    } else {
        tracing::error!(
            "the `spaces` table is missing too — skipping the constrained `blocks` rebuild \
             (its `space_id REFERENCES spaces(id)` could not be created) and recovering into \
             the constraint-free scaffold instead (#3269)."
        );
    }
    Ok(false)
}

/// If the `blocks` table is missing (e.g. from a partial migration-73
/// DROP TABLE that was not rolled back), create a temporary table and
/// replay block-level ops from `op_log` to reconstruct it.
///
/// Dependent tables (block_properties, block_tags, …) are recovered
/// *after* migrations run via [`recover_derived_state_from_op_log`]
/// because migration 73's DROP TABLE blocks would CASCADE-delete them.
///
/// #616: returns `true` iff block recovery actually fired this boot (the
/// temp table was created and ops replayed). The caller threads this
/// positive corruption signal into [`recover_derived_state_from_op_log`],
/// which no longer infers corruption from empty derived tables alone (a
/// reserved-key-only vault legitimately keeps `block_properties` and
/// `block_tags` empty forever post-0088). For crash-retry coverage the
/// same signal is also persisted as the [`DERIVED_RECOVERY_PENDING_KEY`]
/// marker row, when the `app_settings` table (migration 0053) exists.
pub(crate) async fn ensure_blocks_table_exists(
    pool: &SqlitePool,
) -> Result<bool, agaric_core::error::AppError> {
    // R4 (#347): propagate probe errors with `?` rather than masking a
    // transient failure as `0`/false. A swallowed error here would skip
    // recovery entirely and let migrations run against a missing `blocks`
    // table — far worse than surfacing the boot error.
    let exists = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'blocks'"
    )
    .fetch_one(pool)
    .await?
        > 0;

    if exists {
        return Ok(false);
    }

    // Only recover if this is a corrupted database (migrations have already
    // run at least once). Fresh databases have no _sqlx_migrations yet.
    let migrations_table_exists: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'"
    )
    .fetch_one(pool)
    .await?;

    if migrations_table_exists == 0 {
        return Ok(false);
    }

    // #618: the highest applied migration version determines the era-correct
    // temp-table schema and `deleted_at` encoding below. `IFNULL(MAX(…), 0)`
    // doubles as the fresh-DB gate: 0 rows ⇒ no migration ever ran ⇒ this is
    // a fresh database, not a corrupted one — skip recovery.
    let max_applied_migration =
        sqlx::query_scalar!(r#"SELECT IFNULL(MAX(version), 0) AS "v!: i64" FROM _sqlx_migrations"#)
            .fetch_one(pool)
            .await?;

    if max_applied_migration == 0 {
        return Ok(false);
    }

    // #618: era switches — `ensure_blocks_table_exists` fires for ANY
    // missing-blocks state (every rebuild migration DROPs `blocks`, and
    // external corruption can hit a fully-migrated DB), so the temp schema
    // must match what the migrations still pending a (re-)run expect:
    //
    // * `deleted_at` flipped TEXT rfc3339 → INTEGER epoch-ms in 0080. Only
    //   0080 julianday()-converts; the later rebuilds (0085, 0089) copy the
    //   column RAW into a `STRICT` INTEGER column, and a DB with no pending
    //   `blocks` rebuild keeps the table created here as the live `blocks`,
    //   where every reader decodes i64.
    //   Writing rfc3339 TEXT on a ≥0080 DB therefore wedges boot permanently:
    //   this recovery tx commits before migrations run, so the next boot
    //   finds `blocks` present, skips recovery, and fails the same rebuild
    //   again (SQLITE_CONSTRAINT_DATATYPE).
    // * `space_id` (#605) exists iff 0086 is recorded. With 0086 applied no
    //   later migration re-adds the column, and the post-migration
    //   `set_property(space)` replay needs it ("no such column" otherwise);
    //   WITHOUT 0086 recorded, `ALTER TABLE blocks ADD COLUMN space_id`
    //   re-runs at boot and would abort with "duplicate column name" if the
    //   temp table already carried it (the exactly-0085-era sibling wedge).
    let deleted_at_is_ms = max_applied_migration >= 80;
    let has_space_id_column = max_applied_migration >= 86;

    // #3269: will any PENDING migration rebuild `blocks` after this recovery?
    // That, not "is this vault exactly at head", is what decides whether the
    // table created here is temporary or permanent.
    //
    // The predicate is a RANGE, `[HEAD_BLOCKS_SHAPE_MIN_MIGRATION, embedded
    // head]`:
    //
    //  * Lower bound (0089 — see `HEAD_BLOCKS_SHAPE_MIN_MIGRATION`): 0089 is
    //    both the migration that produced the head shape and the last one that
    //    does DDL on `blocks`. So from 0089 upward the head DDL is already the
    //    era-correct shape AND nothing pending will rebuild the table — the
    //    scaffold would be permanent. A strict `== head` here was the #3269 bug
    //    in its most likely form: a vault damaged while running an older app
    //    and upgraded afterwards is stamped somewhere in 0090..head, and got a
    //    constraint-free, zero-index table that nothing ever repairs.
    //  * Upper bound (`<=`): a vault stamped by a NEWER app version may have a
    //    `blocks` shape this binary does not know, and this binary's head DDL
    //    would be wrong for it. Fall back to the scaffold, which claims nothing
    //    about the schema. (This half of the old `==` predicate was right, and
    //    is kept.)
    let embedded_head_version = sqlx::migrate!("./migrations")
        .iter()
        .filter(|m| !m.migration_type.is_down_migration())
        .map(|m| m.version)
        .max()
        .unwrap_or(0);
    let head_shape_applies = max_applied_migration >= HEAD_BLOCKS_SHAPE_MIN_MIGRATION
        && max_applied_migration <= embedded_head_version;

    tracing::warn!(
        max_applied_migration,
        embedded_head_version,
        head_shape_applies,
        "blocks table missing — likely from a partial blocks-rebuild migration run. \
         Creating replacement table and recovering from op_log."
    );

    // #3269: when the head shape applies, TRY it first — but only try. This
    // table is fed straight from raw op-log payloads, and the pre-fix behaviour
    // (a constraint-free table) is guaranteed to accept them; the constrained
    // one is not (a STRICT type mismatch, or a deferred FK whose target table
    // was destroyed by the same external damage that took `blocks`, aborts at
    // COMMIT). Wedging boot on the disaster path would be strictly worse than
    // today's degraded-but-live table, so any failure logs loudly and falls back
    // to exactly the pre-#3269 scaffold. The head index set is issued on BOTH
    // paths: it is pure DDL that cannot reject data, so a fallback vault is
    // still index-complete even when it is constraint-incomplete.
    if head_shape_applies && try_head_shape_rebuild(pool).await? {
        return Ok(true);
    }

    // #3269 R5 (residual, documented rather than fixed): reaching here after a
    // FAILED constrained attempt replays the op_log a second time. It is not
    // avoidable without giving up the attempt itself — whether the head shape
    // accepts this vault's rows is only knowable by inserting them, and the
    // failed attempt's transaction (data included) is gone by the time we find
    // out. The cost is bounded: it is one extra O(op_count) pass on a path that
    // has already established the vault is damaged AND that the preferred
    // rebuild failed, and `try_head_shape_rebuild`'s pre-flight removes the one failure mode
    // known to be reachable. The DIAGNOSTICS, which is what a post-mortem
    // reads, are no longer duplicated: the replay reports rather than logs, and
    // only the attempt that commits emits.
    let diagnostics = rebuild_blocks_table(
        pool,
        RecoveredBlocksShape {
            table: BlocksTableShape::Scaffold {
                deleted_at_is_ms,
                has_space_id_column,
            },
            head_indexes: head_shape_applies,
        },
    )
    .await?;
    diagnostics.emit();
    Ok(true)
}

/// #3269: create the replacement `blocks` table in the requested shape, replay
/// the op_log into it, and (at head) issue the head index set — all in ONE
/// transaction, so a failed attempt leaves no half-built table behind and the
/// caller can retry with a laxer shape.
///
/// Returns the replay's [`ReplayDiagnostics`] rather than logging them: this
/// function may run TWICE (constrained attempt, then scaffold fallback) and only
/// the attempt that commits should be reported. The caller emits.
async fn rebuild_blocks_table(
    pool: &SqlitePool,
    shape: RecoveredBlocksShape,
) -> Result<ReplayDiagnostics, agaric_core::error::AppError> {
    let mut tx = pool.begin().await?;

    if matches!(shape.table, BlocksTableShape::Head) {
        // The head table self-references (`parent_id` / `page_id REFERENCES
        // blocks(id)`) and the replay below cannot satisfy those row by row: it
        // NULLs dangling cross-device parents and derives `page_id` only AFTER
        // the replay loop, and it replays in `created_at` order, which is not a
        // topological order. Defer FK *checks* to COMMIT — the same mechanism
        // migration 0089 itself uses for its rebuild — so the intermediate
        // states are legal and only the final one is validated. The pragma
        // auto-resets at COMMIT/ROLLBACK.
        // dynamic-sql: a PRAGMA, which the `query!` macros cannot describe —
        // it returns no rows and is not a preparable statement they can check.
        sqlx::query("PRAGMA defer_foreign_keys = ON")
            .execute(&mut *tx)
            .await?;
        // dynamic-sql: DDL. `query!` validates a statement against the CURRENT
        // schema; this one CREATES the table being validated against, and it is
        // deliberately a `const` shared with the drift test
        // (`recovered_blocks_schema_matches_migrated_head_3269`) rather than a
        // literal at the call site.
        sqlx::query(HEAD_BLOCKS_TABLE_DDL).execute(&mut *tx).await?;
    } else {
        // Pre-#3269 scaffold: no STRICT, no FK constraints, no CHECK. Below
        // `HEAD_BLOCKS_SHAPE_MIN_MIGRATION` the pending re-run of the rebuild
        // migration that lost the table restores the proper constraints; at or
        // above it this is the fallback the constrained attempt degrades to.
        let BlocksTableShape::Scaffold {
            deleted_at_is_ms,
            has_space_id_column,
        } = shape.table
        else {
            unreachable!("the Head arm is handled above")
        };
        let deleted_at_type = if deleted_at_is_ms { "INTEGER" } else { "TEXT" };
        let space_id_column = if has_space_id_column {
            ",\n            space_id       TEXT"
        } else {
            ""
        };
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TABLE blocks (
            id             TEXT NOT NULL PRIMARY KEY,
            block_type     TEXT NOT NULL DEFAULT 'content',
            content        TEXT,
            parent_id      TEXT,
            position       INTEGER,
            deleted_at     {deleted_at_type},
            todo_state     TEXT,
            priority       TEXT,
            due_date       TEXT,
            scheduled_date TEXT,
            page_id        TEXT{space_id_column}
        )"
        )))
        .execute(&mut *tx)
        .await?;
    }

    // Replay create / edit / move / delete / restore / purge ops into blocks.
    let diagnostics = recover_blocks_from_op_log(&mut tx, shape.table.deleted_at_is_ms()).await?;

    // #3269: restore the head index set. Without this a recovered vault whose
    // stamp is at or above `HEAD_BLOCKS_SHAPE_MIN_MIGRATION` — i.e. one no
    // pending migration will rebuild — full-scans `blocks` on every paginated
    // read (`page_id`, `parent_id`, date ranges, the journal-date lookup) for
    // the rest of its life, with no diagnostic. Issued AFTER the replay so the
    // bulk insert is not paying index maintenance per row.
    if shape.head_indexes {
        for stmt in HEAD_BLOCKS_INDEXES {
            // dynamic-sql: DDL iterated from the `HEAD_BLOCKS_INDEXES` table of
            // index statements. The macro forms take a string LITERAL and
            // cannot be driven from a slice; splitting ten `CREATE INDEX`
            // macros out of the shared constant would break the single source
            // of truth the drift test compares against `sqlite_master`.
            sqlx::query(*stmt).execute(&mut *tx).await?;
        }
    }

    // #616: persist the "derived recovery still pending" marker in the SAME
    // tx, so a crash between this commit and the post-migration derived-state
    // replay leaves a durable retry signal (the next boot sees `blocks`
    // present and would otherwise never re-run the derived recovery).
    // `app_settings` exists iff migration 0053 has run — true for every
    // rebuild-migration corruption era this recovery targets (0073+); on an
    // ancient pre-0053 DB the marker is skipped and the same-boot in-memory
    // flag alone gates the derived replay.
    let app_settings_exists: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'"
    )
    .fetch_one(&mut *tx)
    .await?;
    if app_settings_exists > 0 {
        let now = now_ms();
        sqlx::query(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)",
        )
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(diagnostics)
}
