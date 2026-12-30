//! Head's boot over vaults at the schema older releases left them at.
//!
//! No build of those releases runs here, so an old vault is made from the
//! one released vault the suite has (`tests/fixtures/release-vault/`): its
//! rows are copied, column by column, into a database migrated only as far as
//! the old release went. Head then migrates the rest of the way over rows a
//! real boot and command layer wrote. What that leaves out: the old release's
//! own op payloads and engine snapshot bytes, which are the newest release's.
//! So the engine knows a property definition of a type the old schema had no
//! place for, and the walk expects that one disagreement by name.
//!
//! A vault below 0089 is refused instead, and holds one page with one
//! property: enough to tell an untouched file from a changed one.

use crate::db::upgrade_tests::{backups, open, seed_backups, vault_at};
use crate::upgrade_vault_tests::{boot, reconciliation, unpack_released_vault};
use std::collections::BTreeMap;
use std::path::Path;

/// Each schema a release ended at that head still meets, with the releases
/// that ended there, and the two a 0.5.0 upgrade that stopped part way can
/// leave. `true` when head upgrades it.
const LEVELS: [(i64, &str, bool); 9] = [
    (47, "0.1.18 and 0.1.19", false),
    (61, "0.1.20 to 0.1.22", false),
    (71, "0.2.0 and 0.2.1", false),
    (82, "0.3.0 to 0.4.0", false),
    (85, "0.5.0, stopped after its first migrations", false),
    (88, "0.5.0, stopped before its last migration", false),
    (89, "0.5.0", true),
    (102, "0.8.0 to 0.9.2", true),
    (121, "0.15.0 to 0.16.0", true),
];

/// The tables whose rows are the user's notes, not derived from them.
pub(crate) const USER_TABLES: [&str; 9] = [
    "blocks",
    "block_properties",
    "block_tags",
    "attachments",
    "page_aliases",
    "block_drafts",
    "spaces",
    "peer_refs",
    "op_log",
];

/// Not copied: the migration records, which are the old schema's own; the
/// markers and stamps head's boot keeps in `app_settings`, which an old vault
/// lacks; and `spaces`, which its trigger fills as the `is_space` properties
/// land.
const NOT_COPIED: [&str; 3] = ["_sqlx_migrations", "app_settings", "spaces"];

pub(crate) type Rows = BTreeMap<String, Vec<String>>;

/// A vault at an old schema holding the released vault's rows.
struct OldVault {
    /// The device its ops belong to.
    device_id: String,
    /// Each user table's columns at the old schema.
    columns: BTreeMap<String, Vec<String>>,
    /// Each user table's rows, in those columns.
    rows: Rows,
    /// Its property definitions, which the old schema keys by name alone.
    definitions: Vec<String>,
    /// The released vault's definitions the old schema has a place for, and
    /// those it has none for.
    definitions_kept: usize,
    definitions_left_behind: usize,
}

const DEFINITION: &str = "json_array(key, value_type, options)";

pub(crate) async fn columns(
    conn: &mut sqlx::SqliteConnection,
    schema: &str,
    table: &str,
) -> Vec<String> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT name FROM pragma_table_info('{table}', '{schema}') ORDER BY cid"
    )))
    .fetch_all(conn)
    .await
    .unwrap()
}

async fn strings(conn: &mut sqlx::SqliteConnection, sql: String) -> Vec<String> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .fetch_all(conn)
        .await
        .unwrap()
}

/// Every row of `table`, each as a JSON array of `columns`, sorted.
async fn rows(conn: &mut sqlx::SqliteConnection, table: &str, columns: &[String]) -> Vec<String> {
    let listed = columns
        .iter()
        .map(|c| {
            // A blob is not JSON; its hex is.
            format!("CASE typeof({c}) WHEN 'blob' THEN hex({c}) ELSE {c} END")
        })
        .collect::<Vec<_>>()
        .join(", ");
    strings(
        conn,
        format!("SELECT json_array({listed}) AS row FROM {table} ORDER BY row"),
    )
    .await
}

pub(crate) async fn user_rows(
    conn: &mut sqlx::SqliteConnection,
    user_columns: &BTreeMap<String, Vec<String>>,
) -> Rows {
    let mut all = Rows::new();
    for (table, columns) in user_columns {
        all.insert(table.clone(), rows(conn, table, columns).await);
    }
    all
}

/// `rows` of `blocks` with the position of each top-level block counted within
/// its space. One document ranks those of all spaces together.
fn ranked_in_their_space(columns: &[String], rows: &[String]) -> Vec<Vec<serde_json::Value>> {
    let column = |name: &str| columns.iter().position(|c| c == name).unwrap();
    let (id, parent) = (column("id"), column("parent_id"));
    let (position, space) = (column("position"), column("space_id"));
    let mut rows: Vec<Vec<serde_json::Value>> = rows
        .iter()
        .map(|row| serde_json::from_str(row).unwrap())
        .collect();
    rows.sort_by_key(|row| (row[position].as_i64(), row[id].to_string()));
    let mut ranks = BTreeMap::new();
    for row in rows.iter_mut().filter(|row| row[parent].is_null()) {
        let rank = ranks.entry(row[space].to_string()).or_insert(0);
        *rank += 1;
        row[position] = (*rank).into();
    }
    rows.sort_by_key(|row| row[id].to_string());
    rows
}

/// Make `dir` the data folder of a vault at schema `level` holding the
/// released vault's rows.
async fn released_vault_at(dir: &Path, level: i64) -> OldVault {
    let device_id = unpack_released_vault(dir);
    let released = dir.join("released.db");
    std::fs::rename(dir.join("notes.db"), &released).unwrap();

    let pool = open(&dir.join("notes.db")).await;
    sqlx::migrate!("./migrations")
        .run_to(level, &pool)
        .await
        .unwrap_or_else(|e| panic!("migrate to {level}: {e}"));
    let mut conn = pool.acquire().await.unwrap();
    sqlx::query("ATTACH DATABASE ? AS released")
        .bind(released.to_string_lossy().into_owned())
        .execute(&mut *conn)
        .await
        .unwrap();
    let tables = strings(
        &mut conn,
        "SELECT name FROM main.sqlite_master \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'fts_%' \
           AND name IN (SELECT name FROM released.sqlite_master WHERE type = 'table')"
            .into(),
    )
    .await;

    // One transaction with the foreign keys checked at its end: `blocks`
    // points at itself and at `spaces`, which points back.
    sqlx::query("BEGIN").execute(&mut *conn).await.unwrap();
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *conn)
        .await
        .unwrap();
    let mut user_columns = BTreeMap::new();
    for table in tables.iter().filter(|t| !NOT_COPIED.contains(&t.as_str())) {
        let theirs = columns(&mut conn, "released", table).await;
        let shared: Vec<String> = columns(&mut conn, "main", table)
            .await
            .into_iter()
            .filter(|c| theirs.contains(c))
            .collect();
        let listed = shared.join(", ");
        // The migrations' seeded rows go, so the apply cursor is the vault's.
        // OR IGNORE: a row the old schema has no place for is left behind, as
        // a definition of a type it did not know, or one it keys by name
        // alone and already holds from another space.
        for copy in [
            format!("DELETE FROM main.{table}"),
            format!(
                "INSERT OR IGNORE INTO main.{table} ({listed}) \
                 SELECT {listed} FROM released.{table}"
            ),
        ] {
            sqlx::query(sqlx::AssertSqlSafe(copy))
                .execute(&mut *conn)
                .await
                .unwrap_or_else(|e| panic!("copy {table} into a vault at {level}: {e}"));
        }
        if USER_TABLES.contains(&table.as_str()) {
            user_columns.insert(table.clone(), shared);
        }
    }
    user_columns.insert("spaces".into(), vec!["id".into()]);
    sqlx::query("COMMIT").execute(&mut *conn).await.unwrap();

    let held = "key IN (SELECT key FROM main.property_definitions)";
    let definitions_kept = strings(
        &mut conn,
        format!("SELECT key FROM released.property_definitions WHERE {held}"),
    )
    .await
    .len();
    let definitions_left_behind = strings(
        &mut conn,
        format!("SELECT key FROM released.property_definitions WHERE NOT {held}"),
    )
    .await
    .len();
    sqlx::query("DETACH DATABASE released")
        .execute(&mut *conn)
        .await
        .unwrap();
    let vault = OldVault {
        device_id,
        rows: user_rows(&mut conn, &user_columns).await,
        columns: user_columns,
        definitions: strings(
            &mut conn,
            format!("SELECT {DEFINITION} AS def FROM property_definitions ORDER BY def"),
        )
        .await,
        definitions_kept,
        definitions_left_behind,
    };
    drop(conn);
    pool.close().await;
    std::fs::remove_file(released).unwrap();
    vault
}

async fn refused_unchanged(level: i64, releases: &str) {
    let dir = tempfile::tempdir().unwrap();
    let db_path = vault_at(dir.path(), level).await;
    let older = [
        "notes.db.pre-migration-100",
        "notes.db.pre-migration-200",
        "notes.db.pre-migration-300",
        "notes.db.pre-migration-400",
    ];
    seed_backups(&db_path, &older);
    let before = std::fs::read(&db_path).unwrap();

    let refusal = crate::db::init_pools(&db_path)
        .await
        .err()
        .unwrap_or_else(|| panic!("a vault at {level} ({releases}) must be refused"))
        .to_string();

    assert!(
        refusal.contains("Open the vault once with Agaric 0.5.0")
            && refusal.contains(&format!("version {level}")),
        "the refusal of a vault at {level} names its schema and the fix: {refusal}"
    );
    assert!(
        std::fs::read(&db_path).unwrap() == before,
        "a refused vault at {level} is byte for byte what it was"
    );
    assert_eq!(
        backups(&db_path),
        older,
        "a refused launch at {level} takes no backup and prunes none"
    );
}

fn upgraded_with_every_row(level: i64, releases: &str) {
    let dir = tempfile::tempdir().unwrap();
    let old = tauri::async_runtime::block_on(released_vault_at(dir.path(), level));
    assert!(
        old.rows["blocks"].len() > 10
            && old.rows["block_properties"].len() > 5
            && old.definitions.len() > 5,
        "the fixture: a populated vault"
    );

    agaric_sync::recovery::reset_recovery_guard();
    let vault = boot(dir, old.device_id);

    tauri::async_runtime::block_on(async {
        let mut conn = vault.pools.read.acquire().await.unwrap();
        let after = user_rows(&mut conn, &old.columns).await;
        let when = format!("after head upgraded a vault at {level} ({releases})");
        for (table, rows) in &old.rows {
            let columns = &old.columns[table];
            if table == "blocks" {
                let ranked = |rows| ranked_in_their_space(columns, rows);
                assert_eq!(ranked(&after[table]), ranked(rows), "{table} {when}");
            } else if table != "op_log" {
                assert_eq!(&after[table], rows, "{table} {when}");
            }
        }

        // 0129 gave every space each definition the vault had.
        let spaces = after["spaces"].len();
        assert_eq!(spaces, 2, "the fixture: two spaces");
        let definitions = strings(
            &mut conn,
            format!("SELECT {DEFINITION} AS def FROM property_definitions ORDER BY def"),
        )
        .await;
        let in_every_space: Vec<String> = old
            .definitions
            .iter()
            .flat_map(|d| std::iter::repeat_n(d.clone(), spaces))
            .collect();
        assert_eq!(definitions, in_every_space, "property definitions {when}");

        // The op log keeps every op, and gains one for each definition the
        // engine did not know (`repair::property_definitions`).
        let ops = &old.rows["op_log"];
        assert!(
            ops.iter().all(|op| after["op_log"].contains(op)),
            "every op {when}"
        );
        let appended = strings(
            &mut conn,
            format!(
                "SELECT op_type || ' by ' || origin FROM op_log ORDER BY seq LIMIT -1 OFFSET {}",
                ops.len()
            ),
        )
        .await;
        assert_eq!(
            appended,
            vec!["set_property_def by housekeeping"; definitions.len() - old.definitions_kept],
            "the ops boot appended {when}"
        );

        let disagreements: Vec<(String, i64)> = reconciliation(&vault)
            .await
            .artefacts
            .into_iter()
            .map(|a| (a.artefact, a.count))
            .collect();
        let expected: Vec<(String, i64)> = (old.definitions_left_behind > 0)
            .then(|| ("engine.property_definitions.row".to_owned(), 1))
            .into_iter()
            .collect();
        assert_eq!(disagreements, expected, "the engine and the rows {when}");
    });
    vault.materializer.shutdown();
}

/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn head_upgrades_every_schema_a_release_left_or_refuses_it() {
    for (level, releases, upgraded) in LEVELS {
        if upgraded {
            upgraded_with_every_row(level, releases);
        } else {
            tauri::async_runtime::block_on(refused_unchanged(level, releases));
        }
    }
}
