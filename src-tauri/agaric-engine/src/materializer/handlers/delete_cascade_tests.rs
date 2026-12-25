use crate::loro::doc_key::doc_of;
use crate::loro::shared::LoroState;
use agaric_core::ulid::BlockId;
use agaric_store::op::OpPayload;
use agaric_store::space::SpaceId;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

// Distinct ULIDs from `restore_cascade_tests` so cross-test bleed
// through the process-local Loro state is impossible.
const PAGE_ID: &str = "01HZ00000000000000000000PD";
const CHILD_1: &str = "01HZ00000000000000000000D1";
const CHILD_2: &str = "01HZ00000000000000000000D2";
const SPACE: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
const DEVICE_ID: &str = "device-delete-cascade";

async fn fresh_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let db_path = dir.path().join("delete_cascade.db");
    let pool = init_pool(&db_path).await.expect("init_pool");
    (pool, dir)
}

/// Build a tree: page (PAGE_ID) -> child (CHILD_1) -> grandchild
/// (CHILD_2).  All ALIVE (deleted_at NULL) so the
/// `descendants_cte_active!()` filter in `apply_delete_block_tx`
/// matches all three.  The page also gets `blocks.space_id = SPACE`
/// so space membership resolves to SPACE.
async fn seed_alive_subtree(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE)
    .execute(pool)
    .await
    .expect("seed space block");
    // Register in the `spaces` table — `blocks.space_id`
    // REFERENCES spaces(id) since migration 0089.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(pool)
        .await
        .expect("register space (#708)");
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'P', NULL, 0, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .execute(pool)
    .await
    .expect("seed page");
    for (id, parent, pos) in [(CHILD_1, PAGE_ID, 0_i64), (CHILD_2, CHILD_1, 0)] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'content', 'C', ?, ?, ?)",
        )
        .bind(id)
        .bind(parent)
        .bind(pos)
        .bind(PAGE_ID)
        .execute(pool)
        .await
        .expect("seed child");
    }
    // Phase 2: space membership is read from `blocks.space_id`.
    // Set the denormalized column on the page and every block paged to it.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(SPACE)
        .bind(PAGE_ID)
        .bind(PAGE_ID)
        .execute(pool)
        .await
        .expect("seed denormalized space_id");
}

fn fresh_loro_state() -> LoroState {
    // Per-test isolated state (no process global).
    LoroState::new()
}

/// Pre-populate the engine with the three blocks ALIVE.  Mirrors the
/// SQL "active subtree" shape.
fn seed_engine_with_alive_subtree(state: &LoroState) {
    let space = SpaceId::from_trusted(SPACE);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine = guard.engine_mut();
    engine
        .apply_create_block(PAGE_ID, "page", "P", None, 0)
        .expect("create page");
    engine
        .apply_create_block(CHILD_1, "content", "C", Some(PAGE_ID), 0)
        .expect("create child 1");
    engine
        .apply_create_block(CHILD_2, "content", "C", Some(CHILD_1), 0)
        .expect("create child 2");
}

fn engine_block_deleted(state: &LoroState, block_id: &str) -> Option<bool> {
    let space = SpaceId::from_trusted(SPACE);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine = guard.engine_mut();
    let snap = engine.read_block(block_id).expect("read_block");
    snap.as_ref()?;
    Some(engine.read_deleted(block_id).expect("read_deleted"))
}

/// The delete marks the page alone, and everything below it is deleted with it.
#[tokio::test]
async fn a_delete_takes_everything_below_it_with_one_mark() {
    let (pool, _dir) = fresh_pool().await;
    seed_alive_subtree(&pool).await;
    let state = fresh_loro_state();
    seed_engine_with_alive_subtree(&state);

    // Sanity: every block is currently alive in the engine.
    for id in [PAGE_ID, CHILD_1, CHILD_2] {
        assert_eq!(
            engine_block_deleted(&state, id),
            Some(false),
            "{id} must start alive",
        );
    }

    let payload = OpPayload::DeleteBlock(agaric_store::op::DeleteBlockPayload {
        block_id: BlockId::from_trusted(PAGE_ID),
    });
    let record = std::sync::Arc::new(
        agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
            .await
            .expect("append op_log"),
    );

    super::apply_op(&pool, &record, &state)
        .await
        .expect("apply_op");

    for id in [PAGE_ID, CHILD_1, CHILD_2] {
        assert_eq!(
            engine_block_deleted(&state, id),
            Some(true),
            "{id} is deleted",
        );
    }
    let restored = state
        .registry
        .with_engine(
            &doc_of(&SpaceId::from_trusted(SPACE)),
            DEVICE_ID,
            |engine| {
                engine.apply_restore_block(PAGE_ID)?;
                engine.live_block_ids()
            },
        )
        .expect("with_engine")
        .expect("restore the page in the engine");
    assert_eq!(
        restored.len(),
        3,
        "the page's mark was the only one: {restored:?}"
    );
}
