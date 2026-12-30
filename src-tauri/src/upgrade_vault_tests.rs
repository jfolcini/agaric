//! Head's boot over a vault a released build wrote.
//!
//! Every other database the suite opens was written by the code under test.
//! `tests/fixtures/release-vault/<tag>/` was written by the tag's own boot
//! path and command layer (`scripts/gen-release-vault.sh`; what it holds is in
//! the README beside it), so this is the one place head's migrations, engine
//! rehydrate, crash recovery and version-triggered cache rebuilds run over
//! rows and snapshots head did not produce.
//!
//! `tests/fixtures/spaces-vault/` is the vault 1.1.0 wrote, the last release
//! with a document for each space, and what 1.1.1 made of it. It stays as long
//! as head converts one (#7901) and deletes what the conversion kept (#7967).
//!
//! Not covered: the tag's UI.

use crate::commands::pages::{
    ListPagesWithMetadataFilter, PageSort, list_pages_with_metadata_inner,
};
use crate::commands::{
    count_agenda_batch_by_source_inner, count_trash_inner, edit_block_inner,
    export_page_markdown_inner, get_properties_inner, list_all_tags_in_space_inner,
    list_attachments_inner, list_peer_refs_inner, read_attachment_inner,
    resolve_page_by_alias_inner, search_blocks_inner,
};
use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use agaric_core::ulid::BlockId;
use agaric_store::search_types::SearchFilter;
use agaric_store::space::{SpaceId, SpaceScope};
use std::path::PathBuf;

/// A file of the one vault under `tests/fixtures/release-vault/`: the newest
/// release's, which `scripts/release.sh` writes in place of the one before.
fn fixture(name: &str) -> PathBuf {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/release-vault");
    let mut vaults = std::fs::read_dir(&root)
        .expect("the release-vault fixtures")
        .map(|entry| entry.expect("a fixture entry").path())
        .filter(|path| path.is_dir());
    let vault = vaults.next().expect("a release vault");
    assert!(
        vaults.next().is_none(),
        "one release vault, the newest release's"
    );
    vault.join(name)
}

/// A line of `counts.txt`, the release's own count when it closed the vault.
fn release_count(name: &str) -> i64 {
    std::fs::read_to_string(fixture("counts.txt"))
        .expect("the vault's counts")
        .lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix(' ')?.parse().ok())
        .unwrap_or_else(|| panic!("counts.txt has no {name}"))
}

pub(crate) struct Booted {
    pub(crate) dir: tempfile::TempDir,
    pub(crate) pools: crate::db::DbPools,
    pub(crate) materializer: crate::materializer::Materializer,
    pub(crate) device_id: String,
}

/// Unpack a database into `dir` as its `notes.db`.
fn unpack_database(packed: &std::path::Path, dir: &std::path::Path) {
    let packed = std::fs::File::open(packed).expect("the committed vault");
    std::io::copy(
        &mut flate2::read::GzDecoder::new(packed),
        &mut std::fs::File::create(dir.join("notes.db")).expect("create notes.db"),
    )
    .expect("unpack the vault");
}

/// Unpack the released vault into `dir` as the app's data folder: `notes.db`
/// and `attachments/`. Answers the device its ops belong to.
pub(crate) fn unpack_released_vault(dir: &std::path::Path) -> String {
    unpack_database(&fixture("notes.db.gz"), dir);
    copy_attachments(&fixture("attachments"), dir);
    read_device_id(&fixture("device-id"))
}

fn copy_attachments(from: &std::path::Path, dir: &std::path::Path) {
    std::fs::create_dir(dir.join("attachments")).expect("create attachments/");
    for file in std::fs::read_dir(from).expect("the vault's attachments") {
        let file = file.expect("an attachment").path();
        std::fs::copy(
            &file,
            dir.join("attachments")
                .join(file.file_name().expect("its name")),
        )
        .expect("copy the attachment");
    }
}

/// A file of `tests/fixtures/spaces-vault/`.
fn spaces_fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/spaces-vault")
        .join(name)
}

/// Unpack the vault with a document for each space into `dir`. Answers the
/// device its ops belong to.
fn unpack_spaces_vault(dir: &std::path::Path) -> String {
    unpack_spaces_database("notes.db.gz", dir)
}

/// Unpack one of that vault's databases into `dir`, with its attachment.
/// Answers the device the ops of `notes.db.gz` belong to.
fn unpack_spaces_database(packed: &str, dir: &std::path::Path) -> String {
    unpack_database(&spaces_fixture(packed), dir);
    copy_attachments(&spaces_fixture("attachments"), dir);
    read_device_id(&spaces_fixture("device-id"))
}

fn read_device_id(file: &std::path::Path) -> String {
    std::fs::read_to_string(file)
        .expect("the vault's device id")
        .trim()
        .to_owned()
}

/// The app's boot phases over the vault in `dir`: pools (the pre-migration
/// backup and the migrations), the materializer, engine rehydrate with crash
/// recovery and the space bootstrap, then the cache gating that rebuilds what
/// a changed derivation rule left behind.
pub(crate) fn boot(dir: tempfile::TempDir, device_id: String) -> Booted {
    let pools = tauri::async_runtime::block_on(crate::db::init_pools(&dir.path().join("notes.db")))
        .expect("head opens and migrates the vault");
    let (_lifecycle, materializer) = super::build_materializer(&pools, dir.path());
    let report = super::recover_and_bootstrap(&pools, &device_id, &materializer)
        .expect("head boots the vault");
    assert!(
        !report.replay_failed(),
        "boot replay failed: {:?}",
        report.replay_errors
    );
    tauri::async_runtime::block_on(async {
        crate::cache_gating::boot_cache_gating(
            pools.write.clone(),
            pools.read.clone(),
            materializer.clone(),
        )
        .await;
        materializer.flush().await.expect("drain the boot rebuilds");
    });
    Booted {
        dir,
        pools,
        materializer,
        device_id,
    }
}

fn boot_released_vault() -> Booted {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_released_vault(dir.path());
    boot(dir, device_id)
}

async fn count(pool: &sqlx::SqlitePool, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

async fn block_id(pool: &sqlx::SqlitePool, content: &str) -> BlockId {
    let id: String = sqlx::query_scalar("SELECT id FROM blocks WHERE content = ?")
        .bind(content)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|e| panic!("the vault's block {content:?}: {e}"));
    BlockId::from_trusted(&id)
}

async fn search_hits(pool: &sqlx::SqlitePool, word: &str) -> usize {
    let filter: SearchFilter = serde_json::from_value(serde_json::json!({
        "scope": { "kind": "spaces", "space_ids": [SPACE_PERSONAL_ULID] },
    }))
    .unwrap();
    search_blocks_inner(pool, word.into(), None, Some(50), filter, None)
        .await
        .unwrap()
        .items
        .len()
}

pub(crate) async fn reconciliation(
    vault: &Booted,
) -> crate::commands::reconciliation::ReconciliationReport {
    crate::commands::reconciliation::settled_reconciliation_report(
        &vault.pools.read,
        &vault.materializer,
        Some(vault.dir.path()),
        chrono::Local::now().date_naive(),
    )
    .await
    .unwrap()
}

async fn assert_no_divergences(vault: &Booted, when: &str) {
    let report = reconciliation(vault).await;
    assert_eq!(
        report.total_divergences, 0,
        "{when}, the op log, the engine and the derived views must agree: {:?}",
        report.artefacts
    );
}

/// The page titles of `space` with their `(inbound_link_count,
/// child_block_count)`, as the Pages list reads them.
async fn pages_list(pool: &sqlx::SqlitePool, space: &str) -> Vec<(String, i64, i64)> {
    list_pages_with_metadata_inner(
        pool,
        ListPagesWithMetadataFilter {
            sort: PageSort::Alphabetical,
            space_id: space.into(),
            filters: Vec::new(),
        },
        None,
        Some(50),
    )
    .await
    .unwrap()
    .items
    .into_iter()
    .map(|page| {
        (
            page.content.unwrap_or_default(),
            page.inbound_link_count,
            page.child_block_count,
        )
    })
    .collect()
}

/// Needs a process of its own (nextest): boot recovery runs once per process,
/// and the test reads the process-global `sql_only_fallback_count` delta.
#[test]
fn head_boots_the_vault_the_last_release_wrote_6567() {
    let vault = boot_released_vault();
    let pool = &vault.pools.read;
    let personal = SpaceScope::Active(SpaceId::from_trusted(SPACE_PERSONAL_ULID));
    tauri::async_runtime::block_on(async {
        assert_no_divergences(&vault, "after boot").await;

        assert_eq!(
            (
                count(pool, "SELECT COUNT(*) FROM blocks").await,
                count(pool, "SELECT COUNT(*) FROM op_log").await,
            ),
            (release_count("blocks"), release_count("ops")),
            "boot keeps every block and op the release wrote, and appends none"
        );
        assert_eq!(
            pages_list(pool, SPACE_PERSONAL_ULID).await,
            [("Projects".to_owned(), 0, 4), ("Reading".to_owned(), 1, 2)],
            "Personal's live pages, with their link and child counts"
        );
        assert_eq!(
            pages_list(pool, SPACE_WORK_ULID).await,
            [("Meetings".to_owned(), 0, 1)],
            "Work's page"
        );
        assert_eq!(
            count_trash_inner(pool, SPACE_PERSONAL_ULID).await.unwrap(),
            2,
            "the trashed page and its child are still in the trash"
        );

        let projects = block_id(pool, "Projects").await;
        let reading = block_id(pool, "Reading").await;
        assert_eq!(
            export_page_markdown_inner(pool, projects.as_str())
                .await
                .unwrap(),
            std::fs::read_to_string(fixture("export-projects.txt")).unwrap(),
            "head exports the page as the release exported it"
        );
        assert_eq!(
            resolve_page_by_alias_inner(pool, "Books", &personal)
                .await
                .unwrap(),
            Some((reading.as_str().to_owned(), Some("Reading".to_owned()))),
            "the alias still names its page"
        );
        let tags: Vec<_> = list_all_tags_in_space_inner(pool, SPACE_PERSONAL_ULID)
            .await
            .unwrap()
            .into_iter()
            .map(|tag| (tag.name, tag.usage_count))
            .collect();
        assert_eq!(
            tags,
            [("fixture-tag".to_owned(), 1)],
            "the tag and its one use"
        );
        assert_eq!(
            count_agenda_batch_by_source_inner(pool, vec!["2031-03-04".into()], &personal)
                .await
                .unwrap()["2031-03-04"],
            [("column:due_date".to_owned(), 1)].into(),
            "the task is on the agenda on its due date"
        );

        let mut properties: Vec<_> =
            get_properties_inner(pool, block_id(pool, "The Dispossessed").await)
                .await
                .unwrap()
                .into_iter()
                .map(|p| {
                    let value = p
                        .value_text
                        .or(p.value_date)
                        .or(p.value_ref)
                        .or(p.value_num.map(|n| n.to_string()))
                        .or(p.value_bool.map(|b| b.to_string()));
                    (p.key, value.unwrap_or_default())
                })
                .collect();
        properties.sort();
        let expected = [
            ("author", "Ursula K. Le Guin"),
            ("finished", "2026-10-31"),
            ("owned", "1"),
            ("pages", "387"),
            ("related", projects.as_str()),
            ("source", "https://example.com/dispossessed"),
            ("status", "done"),
        ]
        .map(|(key, value)| (key.to_owned(), value.to_owned()));
        assert_eq!(properties, expected, "one property of each value type");

        let attached = list_attachments_inner(pool, block_id(pool, "The Dispossessed").await)
            .await
            .unwrap();
        assert_eq!(
            attached
                .iter()
                .map(|a| (a.filename.as_str(), a.mime_type.as_str()))
                .collect::<Vec<_>>(),
            [("margin-notes.txt", "text/plain")],
            "the block's attachment"
        );
        assert_eq!(
            read_attachment_inner(pool, vault.dir.path(), attached[0].id.clone())
                .await
                .unwrap(),
            b"Bytes the release wrote to disk.\n",
            "the attachment's bytes are readable where the release put them"
        );

        let peers: Vec<_> = list_peer_refs_inner(pool)
            .await
            .unwrap()
            .into_iter()
            .map(|p| (p.peer_id, p.device_name, p.last_address, p.endpoint_id))
            .collect();
        assert_eq!(
            peers,
            [(
                "0f6b2c1e-8d43-4a57-9c1e-2b7a5d9e4f10".to_owned(),
                Some("Phone".to_owned()),
                Some("192.168.1.20:4433".to_owned()),
                Some("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a".to_owned()),
            )],
            "the paired device: its name, its address and the key pairing pinned"
        );

        // A write after the upgrade goes through the engine the release's
        // snapshot rehydrated, and the views follow it.
        assert_eq!(
            search_hits(pool, "zebrafish").await,
            1,
            "search finds the old text"
        );
        let fallbacks = crate::materializer::sql_only_fallback_count();
        edit_block_inner(
            &vault.pools.write,
            &vault.device_id,
            &vault.materializer,
            block_id(pool, &format!("Notes live in [[{reading}]] zebrafish")).await,
            "axolotl".into(),
        )
        .await
        .unwrap();
        vault.materializer.flush().await.unwrap();
        assert_eq!(
            crate::materializer::sql_only_fallback_count(),
            fallbacks,
            "the edit must take the engine path, not the SQL-only fallback"
        );
        assert_eq!(
            (
                search_hits(pool, "axolotl").await,
                search_hits(pool, "zebrafish").await
            ),
            (1, 0),
            "search follows the edit"
        );
        assert_eq!(
            pages_list(pool, SPACE_PERSONAL_ULID).await[1],
            ("Reading".to_owned(), 0, 2),
            "the edit removed the only link to Reading"
        );
        assert_no_divergences(&vault, "after a write").await;
    });
}

/// The first boot after migration 0143 fills the search index again: a note the
/// release indexed is found without its accents. The release's vault holds no accented word, so the
/// test adds a block to it, with the index row and the strip record a release
/// leaves.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn the_released_vault_finds_an_accented_word_without_its_accent() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_released_vault(dir.path());
    tauri::async_runtime::block_on(async {
        use sqlx::Connection as _;
        let path = dir.path().join("notes.db");
        let mut conn = sqlx::SqliteConnection::connect(path.to_str().unwrap())
            .await
            .unwrap();
        for sql in [
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             SELECT '01MAD4MB000000000000000ACC', block_type, 'Un café con leche', parent_id, 99, \
                    page_id, space_id \
               FROM blocks WHERE content = 'Water the plants'",
            "INSERT INTO fts_blocks (block_id, stripped) \
             VALUES ('01MAD4MB000000000000000ACC', 'Un café con leche')",
            "INSERT INTO app_settings (key, value, updated_at) \
             VALUES ('derivation.fts_strip', '1', 0)",
        ] {
            assert_eq!(
                sqlx::query(sql)
                    .execute(&mut conn)
                    .await
                    .unwrap()
                    .rows_affected(),
                1
            );
        }
        conn.close().await.unwrap();
    });

    let vault = boot(dir, device_id);
    let pool = &vault.pools.read;
    tauri::async_runtime::block_on(async {
        for word in ["cafe", "café", "zebrafish"] {
            assert_eq!(search_hits(pool, word).await, 1, "{word}");
        }
    });
}

/// The first boot under head ends with the saved rows holding every engine
/// write. An edit after that is in a `loro_doc_delta` row, and the next boot
/// builds the engine with it from the rows and applies no op.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn the_released_vault_replays_on_its_first_boot_and_not_on_its_second_6521() {
    let vault = boot_released_vault();
    let registry_versions = |materializer: &crate::materializer::Materializer| {
        let registry = &materializer.loro_state().registry;
        let mut versions: Vec<_> = registry
            .doc_keys()
            .into_iter()
            .map(|space| (space.as_str().to_owned(), registry.loro_vv(&space)))
            .collect();
        versions.sort();
        versions
    };
    let held = tauri::async_runtime::block_on(async {
        assert!(
            agaric_engine::loro::delta::boots_from_saved_rows(&vault.pools.write)
                .await
                .unwrap(),
            "the first boot ends with the saved rows holding every engine write"
        );
        let reading = block_id(&vault.pools.read, "Reading").await;
        edit_block_inner(
            &vault.pools.write,
            &vault.device_id,
            &vault.materializer,
            block_id(
                &vault.pools.read,
                &format!("Notes live in [[{reading}]] zebrafish"),
            )
            .await,
            "axolotl".into(),
        )
        .await
        .unwrap();
        vault.materializer.flush().await.unwrap();
        registry_versions(&vault.materializer)
    });
    vault.materializer.shutdown();

    let (_lifecycle, second) = super::build_materializer(&vault.pools, vault.dir.path());
    agaric_sync::recovery::reset_recovery_guard();
    let report = super::recover_and_bootstrap(&vault.pools, &vault.device_id, &second)
        .expect("head boots the vault a second time");

    assert_eq!(
        report.ops_replayed, 0,
        "the edit is in a saved row, so the second boot applies no op"
    );
    assert_eq!(
        registry_versions(&second),
        held,
        "every engine is at the version the first process left it at"
    );
    second.shutdown();
}

/// The app killed: no engine is saved. Answers the folder and the device for
/// the next start.
fn kill(vault: Booted) -> (tempfile::TempDir, String) {
    vault.materializer.shutdown();
    tauri::async_runtime::block_on(async {
        vault.pools.read.close().await;
        vault.pools.write.close().await;
    });
    // Recovery runs once per process, and each start stands for its own.
    agaric_sync::recovery::reset_recovery_guard();
    (vault.dir, vault.device_id)
}

fn start_again(vault: Booted) -> Booted {
    let (dir, device_id) = kill(vault);
    boot(dir, device_id)
}

/// One session in which `to` calls `from` and takes what it lacks.
async fn pull(to: &Booted, from: &Booted) {
    use agaric_sync::sync_protocol::{SyncOrchestrator, SyncState};
    let make = |me: &Booted, other: &Booted| {
        SyncOrchestrator::new(
            me.pools.write.clone(),
            me.device_id.clone(),
            std::sync::Arc::new(me.materializer.clone()),
        )
        .with_expected_remote_id(other.device_id.clone())
    };
    let (mut caller, mut answerer) = (make(to, from), make(from, to));
    let mut asked = vec![caller.start().await.unwrap()];
    while !asked.is_empty() {
        let mut answers = Vec::new();
        for message in asked.drain(..) {
            answers.extend(answerer.handle_message(message).await.unwrap());
            answers.extend(std::iter::from_fn(|| answerer.next_message()));
        }
        for message in answers {
            asked.extend(caller.handle_message(message).await.unwrap());
            asked.extend(std::iter::from_fn(|| caller.next_message()));
        }
    }
    assert_eq!(caller.session().state, SyncState::Complete);
    to.materializer.flush_inbound_rebuilds().await.unwrap();
    to.materializer.flush().await.unwrap();
}

/// What a user sees of every block: its text, place, dates, properties and
/// files, and whether it is in the Trash.
async fn all_blocks(vault: &Booted) -> Vec<String> {
    let mut conn = vault.pools.read.acquire().await.unwrap();
    all_blocks_in(&mut conn).await
}

async fn all_blocks_in(conn: &mut sqlx::SqliteConnection) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT json_array(b.id, b.content, b.parent_id, b.position, b.space_id, b.due_date, \
                b.todo_state, b.priority, b.scheduled_date, b.deleted_at IS NOT NULL, \
                (SELECT json_group_array(p.key || '=' || coalesce(p.value_text, p.value_num, \
                        p.value_date, p.value_ref, p.value_bool) ORDER BY p.key) \
                   FROM block_properties p WHERE p.block_id = b.id), \
                (SELECT json_group_array(a.filename ORDER BY a.id) \
                   FROM attachments a WHERE a.block_id = b.id)) \
           FROM blocks b ORDER BY b.id",
    )
    .fetch_all(conn)
    .await
    .unwrap()
}

/// Two devices of the release were killed with work they had not saved or
/// synced. Each is upgraded, killed at once and started again, and they sync:
/// both hold all of it.
///
/// Needs a process of its own (nextest): it resets boot recovery's
/// once-per-process guard.
#[test]
fn two_upgraded_devices_keep_the_work_the_last_release_had_not_saved() {
    let boot_twice = |packed: &str, device_id: String| {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        unpack_database(&fixture(packed), dir.path());
        agaric_sync::recovery::reset_recovery_guard();
        start_again(boot(dir, device_id))
    };
    let here = boot_twice("late/notes.db.gz", read_device_id(&fixture("device-id")));
    let there = boot_twice("late/peer.db.gz", LATE_PEER.to_owned());

    tauri::async_runtime::block_on(both_hold_the_late_work(&here, &there));
}

/// The device `late/peer.db.gz` is the vault of.
const LATE_PEER: &str = "0f6b2c1e-8d43-4a57-9c1e-2b7a5d9e4f10";

/// The two devices of `late/` sync, and both hold what each had not saved or
/// synced when it was killed.
async fn both_hold_the_late_work(here: &Booted, there: &Booted) {
    pull(there, here).await;
    pull(here, there).await;

    assert_eq!(all_blocks(here).await, all_blocks(there).await);
    for vault in [here, there] {
        assert_no_divergences(vault, "after the sync").await;
        let pool = &vault.pools.read;
        let mut shared: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT content, due_date FROM blocks WHERE parent_id = \
             (SELECT id FROM blocks WHERE content = 'Shared')",
        )
        .fetch_all(pool)
        .await
        .unwrap();
        shared.sort();
        assert_eq!(
            shared,
            [
                ("a task", Some("2031-05-06")),
                ("being typed when the app was killed", None),
                ("new here", None),
                ("new there", None),
                ("there, typed on both, here", None),
            ]
            .map(|(text, due)| (text.to_owned(), due.map(str::to_owned)))
        );
        let both = block_id(pool, "there, typed on both, here").await;
        let author = get_properties_inner(pool, both.clone()).await.unwrap();
        assert_eq!(
            author
                .iter()
                .map(|p| (p.key.as_str(), p.value_text.as_deref()))
                .collect::<Vec<_>>(),
            [("author", Some("here"))]
        );
        let files = list_attachments_inner(pool, both).await.unwrap();
        assert_eq!(files[0].filename, "late.txt");
        assert_eq!(
            count_trash_inner(pool, SPACE_PERSONAL_ULID).await.unwrap(),
            4,
            "the page the release trashed last and its child, beside the older two"
        );
    }
}

/// At its first boot the vault's spaces become one document (#7901), and each
/// block of it is what its row in `blocks` said before. The rows were written by
/// the release, so they are no output of the code under test.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_vault_with_a_document_for_each_space_becomes_one_document_7901() {
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::engine::LoroEngine;

    #[derive(sqlx::FromRow, Debug, PartialEq)]
    struct Row {
        id: String,
        block_type: String,
        content: String,
        parent_id: Option<String>,
        deleted: bool,
    }

    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_spaces_vault(dir.path());
    let rows: Vec<Row> = tauri::async_runtime::block_on(async {
        let pools = crate::db::init_pools(&dir.path().join("notes.db"))
            .await
            .expect("head opens and migrates the vault");
        let rows = sqlx::query_as(
            "SELECT id, block_type, COALESCE(content, '') AS content, parent_id, \
             deleted_at IS NOT NULL AS deleted FROM blocks ORDER BY id",
        )
        .fetch_all(&pools.read)
        .await
        .unwrap();
        pools.read.close().await;
        pools.write.close().await;
        rows
    });
    assert!(!rows.is_empty(), "the vault has blocks");

    let vault = boot(dir, device_id);

    let saved: Vec<u8> = tauri::async_runtime::block_on(
        sqlx::query_scalar("SELECT snapshot FROM loro_doc_state WHERE space_id = ?")
            .bind(DocKey::vault().as_str())
            .fetch_one(&vault.pools.read),
    )
    .expect("the document of the vault");
    let mut engine = LoroEngine::new();
    engine.import(&saved).expect("it opens");
    let mut held: Vec<Row> = engine
        .live_blocks_preorder()
        .iter()
        .map(|id| {
            let block = engine.read_block(id.as_str()).unwrap().unwrap();
            Row {
                deleted: engine.read_deleted_at(id.as_str()).unwrap().is_some(),
                id: block.block_id,
                block_type: block.block_type,
                content: block.content,
                parent_id: block.parent_id,
            }
        })
        .collect();
    held.sort_by(|a, b| a.id.cmp(&b.id));
    let mut without_node = rows;
    without_node.retain(|row| !held.contains(row));
    assert_eq!(without_node, [], "a row the document does not hold");
}

/// The rows are rebuilt before the conversion runs, so from the documents of
/// the spaces.
#[tokio::test]
async fn a_released_vault_that_lost_its_blocks_opens_with_them_7901() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    unpack_spaces_vault(dir.path());
    let path = dir.path().join("notes.db");
    let ids = "SELECT id FROM blocks ORDER BY id";
    let pools = crate::db::init_pools(&path).await.expect("it opens");
    let before: Vec<String> = sqlx::query_scalar(ids)
        .fetch_all(&pools.read)
        .await
        .unwrap();
    assert!(!before.is_empty(), "the vault has blocks");
    sqlx::query("DROP TABLE blocks")
        .execute(&pools.write)
        .await
        .unwrap();
    drop(pools);

    let pools = crate::db::init_pools(&path).await.expect("it opens again");

    let after: Vec<String> = sqlx::query_scalar(ids)
        .fetch_all(&pools.read)
        .await
        .unwrap();
    assert_eq!(after, before);
}

const VAULT: &str = "VAULT";

/// The documents a converted vault has saved until a later start deletes those
/// of its spaces.
const WITH_SPACES: [&str; 3] = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, VAULT];

async fn saved_docs_in(conn: &mut sqlx::SqliteConnection) -> Vec<String> {
    sqlx::query_scalar("SELECT space_id FROM loro_doc_state ORDER BY space_id")
        .fetch_all(conn)
        .await
        .unwrap()
}

/// The keys of the documents the vault has saved.
async fn saved_docs(vault: &Booted) -> Vec<String> {
    let mut conn = vault.pools.read.acquire().await.unwrap();
    saved_docs_in(&mut conn).await
}

/// The database in `dir`, which no start has open.
async fn closed_database(dir: &std::path::Path) -> sqlx::SqliteConnection {
    use sqlx::Connection as _;
    let path = dir.join("notes.db");
    sqlx::SqliteConnection::connect(path.to_str().unwrap())
        .await
        .unwrap()
}

/// Every row of the tables that hold the user's notes, their files and their
/// history.
async fn notes(vault: &Booted) -> crate::upgrade_walk_tests::Rows {
    use crate::upgrade_walk_tests::{USER_TABLES, columns, user_rows};
    let mut conn = vault.pools.read.acquire().await.unwrap();
    let mut listed = std::collections::BTreeMap::new();
    for table in USER_TABLES.into_iter().chain(["property_definitions"]) {
        listed.insert(table.to_owned(), columns(&mut conn, "main", table).await);
    }
    user_rows(&mut conn, &listed).await
}

/// An edit that must take the engine path, not the SQL-only fallback.
async fn edit_through_the_engine(vault: &Booted, from: &str, to: &str) {
    let fallbacks = crate::materializer::sql_only_fallback_count();
    edit_block_inner(
        &vault.pools.write,
        &vault.device_id,
        &vault.materializer,
        block_id(&vault.pools.read, from).await,
        to.into(),
    )
    .await
    .unwrap();
    vault.materializer.flush().await.unwrap();
    assert_eq!(crate::materializer::sql_only_fallback_count(), fallbacks);
}

/// A vault 1.1.0 wrote goes straight to head. The start that converts it keeps
/// the documents of its spaces. The next one deletes them, and the vault holds
/// what it held: what 1.1.1 made of the same vault.
///
/// Needs a process of its own (nextest): it runs boot recovery, and reads the
/// process-global `sql_only_fallback_count` delta.
#[test]
fn a_vault_of_1_1_0_loses_the_documents_of_its_spaces_at_its_second_start_7967() {
    let by_1_1_1 = tauri::async_runtime::block_on(async {
        use sqlx::Connection as _;
        let dir = tempfile::tempdir().unwrap();
        unpack_spaces_database("converted-by-1.1.1/notes.db.gz", dir.path());
        let mut conn = closed_database(dir.path()).await;
        let blocks = all_blocks_in(&mut conn).await;
        conn.close().await.unwrap();
        blocks
    });
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_spaces_vault(dir.path());

    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(async {
        assert_eq!(
            saved_docs(&first).await,
            WITH_SPACES,
            "the start that converts keeps them"
        );
        notes(&first).await
    });

    let second = start_again(first);
    let edited = tauri::async_runtime::block_on(async {
        let pool = &second.pools.read;
        assert_eq!(saved_docs(&second).await, [VAULT]);
        assert_eq!(notes(&second).await, held);
        assert_eq!(all_blocks(&second).await, by_1_1_1);
        assert_no_divergences(&second, "after the delete").await;
        let files = list_attachments_inner(pool, block_id(pool, "The Dispossessed").await)
            .await
            .unwrap();
        assert_eq!(
            read_attachment_inner(pool, second.dir.path(), files[0].id.clone())
                .await
                .unwrap(),
            b"Bytes the release wrote to disk.\n"
        );
        edit_through_the_engine(&second, "Water the plants", "Water the ferns").await;
        assert_no_divergences(&second, "after a write").await;
        notes(&second).await
    });

    let third = start_again(second);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&third).await, [VAULT]);
        assert_eq!(notes(&third).await, edited, "with the edit, from its row");
        assert_no_divergences(&third, "after a third start").await;
    });
}

/// The same vault as 1.1.1 converted and closed it: converted already, so its
/// first start with head deletes the documents of its spaces.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_vault_1_1_1_converted_loses_the_documents_of_its_spaces_at_its_first_start_7967() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_spaces_database("converted-by-1.1.1/notes.db.gz", dir.path());
    let before = tauri::async_runtime::block_on(async {
        use sqlx::Connection as _;
        let mut conn = closed_database(dir.path()).await;
        assert_eq!(
            saved_docs_in(&mut conn).await,
            WITH_SPACES,
            "1.1.1 kept them"
        );
        let blocks = all_blocks_in(&mut conn).await;
        conn.close().await.unwrap();
        blocks
    });

    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&first).await, [VAULT]);
        assert_eq!(all_blocks(&first).await, before, "as 1.1.1 left it");
        assert_no_divergences(&first, "after the delete").await;
        edit_through_the_engine(&first, "Water the plants", "Water the ferns").await;
        notes(&first).await
    });

    let second = start_again(first);
    tauri::async_runtime::block_on(async {
        assert_eq!(notes(&second).await, held);
        assert_no_divergences(&second, "after a second start").await;
    });
}

/// The newest release's vault was one document from its first start. Its own
/// document is all it has saved, and it stays.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_vault_that_never_had_a_document_for_each_space_keeps_its_own_7967() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_released_vault(dir.path());
    tauri::async_runtime::block_on(async {
        use sqlx::Connection as _;
        let mut conn = closed_database(dir.path()).await;
        assert_eq!(saved_docs_in(&mut conn).await, [VAULT]);
        conn.close().await.unwrap();
    });

    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&first).await, [VAULT]);
        notes(&first).await
    });

    let second = start_again(first);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&second).await, [VAULT]);
        assert_eq!(notes(&second).await, held);
        assert_no_divergences(&second, "after a second start").await;
    });
}

/// 1.1.0's vault with work it had not saved, killed again right after the
/// conversion's commit: the start that converted it never opened it. The next
/// start opens it from its one document, whole, and deletes the others.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_start_killed_after_the_conversion_leaves_the_delete_to_the_next_7967() {
    let unpacked = || {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let device_id = unpack_spaces_database("late/notes.db.gz", dir.path());
        (dir, device_id)
    };
    let (dir, device_id) = unpacked();
    let never_killed = boot(dir, device_id);
    let whole = tauri::async_runtime::block_on(all_blocks(&never_killed));
    kill(never_killed);

    let (dir, device_id) = unpacked();
    let pools = tauri::async_runtime::block_on(crate::db::init_pools(&dir.path().join("notes.db")))
        .expect("head opens and migrates the vault");
    let (_lifecycle, materializer) = super::build_materializer(&pools, dir.path());
    let converted =
        tauri::async_runtime::block_on(agaric_engine::loro::snapshot::convert::convert_saved_docs(
            &pools.write,
            &materializer.loro_state().registry,
            &device_id,
        ));
    assert!(converted.unwrap(), "converted, and killed");
    let (dir, device_id) = kill(Booted {
        dir,
        pools,
        materializer,
        device_id,
    });

    let next = boot(dir, device_id);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&next).await, [VAULT]);
        assert_eq!(all_blocks(&next).await, whole);
        assert_no_divergences(&next, "after the delete").await;
    });
}

/// The delete breaks off at the second document, as in a kill: both are still
/// there, the vault opens, and the next start deletes them.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_delete_broken_off_leaves_every_document_to_the_next_start_7967() {
    let run = |dir: &std::path::Path, sql: &'static str| {
        tauri::async_runtime::block_on(async {
            use sqlx::Connection as _;
            let mut conn = closed_database(dir).await;
            sqlx::query(sql).execute(&mut conn).await.unwrap();
            conn.close().await.unwrap();
        });
    };
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_spaces_database("late/notes.db.gz", dir.path());
    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(notes(&first));
    let (dir, device_id) = kill(first);
    run(
        dir.path(),
        "CREATE TRIGGER broken BEFORE DELETE ON loro_doc_state \
         WHEN (SELECT COUNT(*) FROM loro_doc_state) = 2 \
         BEGIN SELECT RAISE(ABORT, 'broken off'); END",
    );

    let second = boot(dir, device_id);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&second).await, WITH_SPACES);
        assert_eq!(notes(&second).await, held);
    });
    let (dir, device_id) = kill(second);
    run(dir.path(), "DROP TRIGGER broken");

    let third = boot(dir, device_id);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&third).await, [VAULT]);
        assert_eq!(notes(&third).await, held);
        assert_no_divergences(&third, "after the delete").await;
    });
}

/// Two devices of 1.1.0, each killed with work it had not saved or synced. Each
/// converts at its first start with head and deletes the documents of its
/// spaces at its second, before they meet. They sync, and go on syncing.
///
/// Needs a process of its own (nextest): it resets boot recovery's
/// once-per-process guard.
#[test]
fn two_devices_of_1_1_0_sync_without_the_documents_of_their_spaces_7967() {
    // What 1.1.0 had saved since its snapshots: rows of a space's document.
    let since = "SELECT COUNT(*) FROM loro_doc_delta WHERE space_id != 'VAULT'";
    let start_twice = |packed: &str, device_id: String, rows: i64| {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        unpack_database(&spaces_fixture(packed), dir.path());
        tauri::async_runtime::block_on(async {
            use sqlx::Connection as _;
            let mut conn = closed_database(dir.path()).await;
            let saved: i64 = sqlx::query_scalar(since)
                .fetch_one(&mut conn)
                .await
                .unwrap();
            assert_eq!(saved, rows, "{packed}, as 1.1.0 left it");
            conn.close().await.unwrap();
        });
        agaric_sync::recovery::reset_recovery_guard();
        let first = boot(dir, device_id);
        tauri::async_runtime::block_on(async {
            let saved = saved_docs(&first).await;
            assert_eq!(saved, WITH_SPACES, "{packed}, at its first start");
            let left = count(&first.pools.read, since).await;
            assert_eq!(left, 0, "{packed}: each folded into its document");
        });
        start_again(first)
    };
    let here = start_twice(
        "late/notes.db.gz",
        read_device_id(&spaces_fixture("device-id")),
        13,
    );
    let there = start_twice("late/peer.db.gz", LATE_PEER.to_owned(), 7);

    tauri::async_runtime::block_on(async {
        for vault in [&here, &there] {
            assert_eq!(saved_docs(vault).await, [VAULT]);
        }
        both_hold_the_late_work(&here, &there).await;

        edit_through_the_engine(&there, "new here", "new here, read there").await;
        pull(&here, &there).await;
        assert_eq!(all_blocks(&here).await, all_blocks(&there).await);
        block_id(&here.pools.read, "new here, read there").await;
        assert_no_divergences(&here, "after a second sync").await;
    });
}

/// The day of the daily snapshot these tests restore.
fn snapshot_day() -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(2026, 12, 1).unwrap()
}

/// Kill the app and start it again on that day's snapshot.
fn restore(vault: Booted) -> Booted {
    let (dir, device_id) = kill(vault);
    let db = dir.path().join("notes.db");
    crate::db::snapshot_restore::request_restore(&db, snapshot_day()).unwrap();
    let given_up =
        tauri::async_runtime::block_on(crate::db::snapshot_restore::restore_pending(&db)).unwrap();
    assert!(given_up.is_none(), "the snapshot is the vault now");
    boot(dir, device_id)
}

/// A daily snapshot taken after the conversion and before the delete holds the
/// documents of the spaces. Restored over a vault that has deleted them, it is
/// a converted vault: its first start deletes them again, and the notes are
/// those of the day of the snapshot.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_snapshot_from_before_the_delete_is_restored_without_them_7967() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let db = dir.path().join("notes.db");
    let device_id = unpack_spaces_vault(dir.path());
    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(async {
        // What the app's daily job runs before it copies the vault.
        agaric_engine::loro::snapshot::compact_when_due(&first.pools.write, &first.materializer)
            .await;
        let taken = crate::db::daily_snapshot::take_daily_snapshot(&db, snapshot_day()).await;
        assert!(taken.unwrap(), "the snapshot is taken");
        all_blocks(&first).await
    });
    let second = start_again(first);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&second).await, [VAULT]);
        edit_through_the_engine(&second, "Water the plants", "Written after the snapshot").await;
    });

    let restored = restore(second);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&restored).await, [VAULT]);
        assert_eq!(all_blocks(&restored).await, held);
        assert_no_divergences(&restored, "after the restore").await;
    });
}

/// A daily snapshot 1.1.0 took is a vault that is not converted. Restored over
/// one that has deleted the documents of its spaces, it is converted at that
/// start, which keeps them, and the next start deletes them.
///
/// Needs a process of its own (nextest): it runs boot recovery.
#[test]
fn a_snapshot_1_1_0_took_is_converted_when_it_is_restored_7967() {
    let dir = tempfile::tempdir().expect("throwaway app-data dir");
    let device_id = unpack_spaces_vault(dir.path());
    // 1.1.0's own file, under the name its daily job gives a snapshot.
    let snapshot = dir
        .path()
        .join(format!("notes.db.daily-{}", snapshot_day()));
    std::fs::copy(dir.path().join("notes.db"), snapshot).unwrap();
    let first = boot(dir, device_id);
    let held = tauri::async_runtime::block_on(all_blocks(&first));
    let second = start_again(first);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&second).await, [VAULT]);
        edit_through_the_engine(&second, "Water the plants", "Written after the snapshot").await;
    });

    let restored = restore(second);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&restored).await, WITH_SPACES);
        assert_eq!(all_blocks(&restored).await, held);
    });
    let next = start_again(restored);
    tauri::async_runtime::block_on(async {
        assert_eq!(saved_docs(&next).await, [VAULT]);
        assert_eq!(all_blocks(&next).await, held);
        assert_no_divergences(&next, "after the delete").await;
    });
}
