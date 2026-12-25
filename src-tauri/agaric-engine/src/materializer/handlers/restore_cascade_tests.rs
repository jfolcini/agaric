// ---------------------------------------------------------------------------
// A restore reaches every block of the deletion, in the engine and in SQL, and
// owes each of them its search and link repair.
// ---------------------------------------------------------------------------
use super::*;
use crate::loro::doc_key::doc_of;
use crate::loro::shared::LoroState;
use agaric_core::ulid::BlockId;
use agaric_store::op::OpPayload;
use agaric_store::space::SpaceId;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const PAGE_ID: &str = "01HZ00000000000000000000PA";
const CHILD_1: &str = "01HZ00000000000000000000C1";
const CHILD_2: &str = "01HZ00000000000000000000C2";
const CHILD_3: &str = "01HZ00000000000000000000C3";
const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const DEVICE_ID: &str = "device-restore-cascade";
const DELETED_AT: i64 = 1_735_689_600_000;

async fn fresh_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let db_path = dir.path().join("restore_cascade.db");
    let pool = init_pool(&db_path).await.expect("init_pool");
    (pool, dir)
}

/// Build a tree: page (PAGE_ID) → child (CHILD_1) → grandchild
/// (CHILD_2) → great-grandchild (CHILD_3). Each block gets
/// `deleted_at = DELETED_AT` so the restore CTE will sweep all four.
/// The page also gets `blocks.space_id = SPACE` so space membership
/// resolves to SPACE.
async fn seed_deleted_subtree(pool: &SqlitePool) {
    // Space block (referenced by `block_properties.value_ref` →
    // FK → `blocks(id)`).  Spaces are stored as 'tag' blocks today
    // — see `commands::spaces::create_space`; for the test the
    // block_type just needs to satisfy the schema's CHECK
    // constraint (`content | tag | page`).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE)
    .execute(pool)
    .await
    .unwrap();
    // Register in the `spaces` table — `blocks.space_id`
    // REFERENCES spaces(id) since migration 0089.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(pool)
        .await
        .unwrap();
    // Page (no parent, page_id = self).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                 deleted_at) \
             VALUES (?, 'page', 'P', NULL, 0, ?, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(DELETED_AT)
    .execute(pool)
    .await
    .unwrap();
    // Three nested children.
    for (id, parent, pos) in [
        (CHILD_1, PAGE_ID, 0_i64),
        (CHILD_2, CHILD_1, 0),
        (CHILD_3, CHILD_2, 0),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                                     deleted_at) \
                 VALUES (?, 'content', 'C', ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(parent)
        .bind(pos)
        .bind(PAGE_ID)
        .bind(DELETED_AT)
        .execute(pool)
        .await
        .unwrap();
    }
    // Phase 2: space membership is read from `blocks.space_id`.
    // Set the denormalized column on the page and every block paged to it.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(SPACE)
        .bind(PAGE_ID)
        .bind(PAGE_ID)
        .execute(pool)
        .await
        .unwrap();
}

fn fresh_loro_state() -> LoroState {
    // Per-test isolated state (no process global).
    LoroState::new()
}

/// Pre-populate the engine with the four blocks (alive), then mark
/// each deleted via `apply_delete_block`.  This sets up an engine
/// state that mirrors the SQL "all four deleted at the same ref"
/// shape so the `apply_restore_block` calls have something to
/// restore.
fn seed_engine_with_deleted_subtree(state: &LoroState) {
    let space = SpaceId::from_trusted(SPACE);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine = guard.engine_mut();
    // Seed four alive blocks with the same parent shape as SQL.
    engine
        .apply_create_block(PAGE_ID, "page", "P", None, 0)
        .unwrap();
    engine
        .apply_create_block(CHILD_1, "content", "C", Some(PAGE_ID), 0)
        .unwrap();
    engine
        .apply_create_block(CHILD_2, "content", "C", Some(CHILD_1), 0)
        .unwrap();
    engine
        .apply_create_block(CHILD_3, "content", "C", Some(CHILD_2), 0)
        .unwrap();
    // Soft-delete all four at the same cohort timestamp (mirrors the
    // SQL "all four deleted at the same ref" shape).
    for id in [PAGE_ID, CHILD_1, CHILD_2, CHILD_3] {
        engine
            .apply_delete_block(id, &DELETED_AT.to_string())
            .unwrap();
    }
}

/// Read the engine's `deleted_at` flag for `block_id`.  Returns
/// `Some(true)` if the engine reports the block as deleted,
/// `Some(false)` if alive, `None` if the block is absent in the
/// engine.
fn engine_block_deleted(state: &LoroState, block_id: &str) -> Option<bool> {
    let space = SpaceId::from_trusted(SPACE);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine = guard.engine_mut();
    let snap = engine.read_block(block_id).expect("read_block");
    snap.as_ref()?;
    // `read_deleted` returns Ok(false) when `deleted_at` is missing
    // (engine never marked it deleted) or LoroValue::Null (engine
    // explicitly cleared the flag — i.e. the block is alive).
    Some(engine.read_deleted(block_id).expect("read_deleted"))
}

/// A restore of a deleted page brings back the page and what lies below it.
#[tokio::test]
async fn a_restore_brings_the_whole_deletion_back_in_the_engine() {
    let (pool, _dir) = fresh_pool().await;
    seed_deleted_subtree(&pool).await;
    let state = fresh_loro_state();
    seed_engine_with_deleted_subtree(&state);

    // Sanity: every block is currently deleted in the engine.
    for id in [PAGE_ID, CHILD_1, CHILD_2, CHILD_3] {
        assert_eq!(
            engine_block_deleted(&state, id),
            Some(true),
            "{id} must start deleted",
        );
    }

    // Build a RestoreBlock op record by appending it to op_log so
    // the rest of the apply path sees a real OpRecord.  The seed
    // block is the page; the cascade walks every descendant
    // matching `deleted_at = DELETED_AT`.
    let payload = OpPayload::RestoreBlock(agaric_store::op::RestoreBlockPayload {
        block_id: BlockId::from_trusted(PAGE_ID),
        deleted_at_ref: DELETED_AT,
    });
    let record = std::sync::Arc::new(
        agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
            .await
            .expect("append op_log"),
    );

    super::apply_op(&pool, &record, &state)
        .await
        .expect("apply_op");

    for id in [PAGE_ID, CHILD_1, CHILD_2, CHILD_3] {
        assert_eq!(
            engine_block_deleted(&state, id),
            Some(false),
            "{id} is live again",
        );
    }
}

/// The search and link repair a restore owes each block it un-deleted, as
/// `(block_id, task_kind)` rows of the retry queue.
async fn owed_repairs(pool: &SqlitePool) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT block_id, task_kind FROM materializer_retry_queue ORDER BY block_id, task_kind",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn append_restore_of_the_page(pool: &SqlitePool) -> std::sync::Arc<OpRecord> {
    append_restore_of(pool, PAGE_ID).await
}

async fn append_restore_of(pool: &SqlitePool, block_id: &str) -> std::sync::Arc<OpRecord> {
    let payload = OpPayload::RestoreBlock(agaric_store::op::RestoreBlockPayload {
        block_id: BlockId::from_trusted(block_id),
        deleted_at_ref: DELETED_AT,
    });
    std::sync::Arc::new(
        agaric_store::op_log::append_local_op(pool, DEVICE_ID, payload)
            .await
            .unwrap(),
    )
}

/// The repair of the cohort runs after the restore commits. A kill between
/// the two leaves what this test commits, and the sweeper has only the retry
/// queue to go on: boot fans out again for the seed alone.
#[tokio::test]
async fn a_committed_restore_owes_every_restored_block_its_search_and_link_repair() {
    let (pool, _dir) = fresh_pool().await;
    seed_deleted_subtree(&pool).await;
    let state = fresh_loro_state();
    seed_engine_with_deleted_subtree(&state);
    let record = append_restore_of_the_page(&pool).await;

    let mut tx = agaric_store::db::begin_immediate_logged(&pool, "test_restore")
        .await
        .unwrap();
    crate::materializer::apply_op_projected(&mut tx, &record, &state, true)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let owed: Vec<(String, String)> = [CHILD_1, CHILD_2, CHILD_3, PAGE_ID]
        .iter()
        .flat_map(|id| {
            ["ReindexBlockLinks", "UpdateFtsBlock"].map(|kind| ((*id).to_owned(), kind.to_owned()))
        })
        .collect();
    assert_eq!(owed_repairs(&pool).await, owed);
}

/// Once the repair has run, nothing is owed: a row left behind would have the
/// sweeper index the whole cohort a second time. Restoring a child brings its
/// page back with it, as an ancestor rather than a cohort member.
#[tokio::test]
async fn a_restore_whose_repair_ran_owes_nothing() {
    for restored in [PAGE_ID, CHILD_1] {
        let (pool, _dir) = fresh_pool().await;
        seed_deleted_subtree(&pool).await;
        let state = fresh_loro_state();
        seed_engine_with_deleted_subtree(&state);
        let record = append_restore_of(&pool, restored).await;

        super::apply_op(&pool, &record, &state).await.unwrap();

        assert_eq!(owed_repairs(&pool).await, Vec::new(), "{restored}");
        let indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(indexed, 4, "{restored}");
    }
}

/// A repair that fails keeps what it owes, for the sweeper: each half its
/// own, with the table only that half writes gone.
#[tokio::test]
async fn a_restore_whose_repair_failed_still_owes_it() {
    for (table, kind) in [
        ("fts_blocks", "UpdateFtsBlock"),
        ("page_link_cache", "ReindexBlockLinks"),
    ] {
        let (pool, _dir) = fresh_pool().await;
        seed_deleted_subtree(&pool).await;
        let state = fresh_loro_state();
        seed_engine_with_deleted_subtree(&state);
        let record = append_restore_of_the_page(&pool).await;
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP TABLE {table}")))
            .execute(&pool)
            .await
            .unwrap();

        super::apply_op(&pool, &record, &state).await.unwrap();

        let owed: Vec<(String, String)> = [CHILD_1, CHILD_2, CHILD_3, PAGE_ID]
            .iter()
            .map(|id| ((*id).to_owned(), kind.to_owned()))
            .collect();
        assert_eq!(owed_repairs(&pool).await, owed, "without {table}");
    }
}

/// A note's search text spells out the page it mentions. It loses the name
/// with the deleted page and gets it back with the restored one.
#[tokio::test]
async fn a_deleted_and_restored_page_leaves_and_rejoins_the_text_that_mentions_it() {
    const TARGET: &str = "01HZ0000000000000000000TGT";
    const NOTE: &str = "01HZ000000000000000000NTE1";
    let (pool, _dir) = fresh_pool().await;
    for (id, block_type, content) in [
        (TARGET, "page", "Roadmap".to_owned()),
        (NOTE, "content", format!("see [[{TARGET}]]")),
    ] {
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)")
            .bind(id)
            .bind(block_type)
            .bind(content)
            .execute(&pool)
            .await
            .unwrap();
    }
    agaric_store::cache::reindex_block_links(&pool, NOTE)
        .await
        .unwrap();
    agaric_store::fts::rebuild_fts_index(&pool).await.unwrap();
    let set_deleted_at = async |deleted_at: Option<i64>| {
        sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = ?")
            .bind(deleted_at)
            .bind(TARGET)
            .execute(&pool)
            .await
            .unwrap();
    };
    let note_text = async || {
        sqlx::query_scalar::<_, String>("SELECT stripped FROM fts_blocks WHERE block_id = ?")
            .bind(NOTE)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    assert_eq!(note_text().await, "see Roadmap", "seed");

    set_deleted_at(Some(1)).await;
    super::apply::remove_deleted_cohort_fts(&pool, &[TARGET]).await;
    assert_eq!(note_text().await, "see ");

    set_deleted_at(None).await;
    super::apply::reindex_restored_cohort_fts(&pool, &[TARGET]).await;
    assert_eq!(note_text().await, "see Roadmap");
}
