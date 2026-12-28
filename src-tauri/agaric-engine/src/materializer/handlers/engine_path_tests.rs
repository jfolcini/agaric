use crate::loro::doc_key::{DocKey, doc_of};
use agaric_core::ulid::BlockId;
use agaric_store::op::{
    AddTagPayload, CreateBlockPayload, DeleteBlockPayload, DeletePropertyPayload, EditBlockPayload,
    MoveBlockPayload, OpPayload, PurgeBlockPayload, RemoveTagPayload, RestoreBlockPayload,
    SetPropertyPayload,
};
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const SPACE_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const PAGE_ID: &str = "01HZ00000000000000000000P5";
const BLOCK_ID: &str = "01HZ00000000000000000000B6";
const DEVICE_ID: &str = "device-engine-path";

async fn fresh_pool_with_page() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let db_path = dir.path().join("engine_path.db");
    let pool = init_pool(&db_path).await.expect("init_pool");

    // Seed a page with `blocks.space_id = SPACE_ID` so that
    // resolve_block_space succeeds for CreateBlock with parent
    // = PAGE_ID.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();
    // Register in the `spaces` table — `blocks.space_id`
    // REFERENCES spaces(id) since migration 0089.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'page-content', NULL, 0, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .execute(&pool)
    .await
    .unwrap();
    // Phase 2: space membership is read from `blocks.space_id`.
    // Set the denormalized column on the page and every block paged to it.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(SPACE_ID)
        .bind(PAGE_ID)
        .bind(PAGE_ID)
        .execute(&pool)
        .await
        .unwrap();
    (pool, dir)
}

/// `apply_op_tx` for a CreateBlock op routes through the engine
/// plus projection helpers and produces the expected SQL row
/// shape. Load-bearing invariant: the engine path produces stable
/// SQL output for single-author ops.
#[tokio::test]
async fn apply_op_tx_create_block_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    // Engine state is an ordinary per-test value, threaded into
    // `apply_op_tx` as `&state` below — there is no global to install.
    let state = crate::loro::shared::LoroState::new();
    // Phase 3: the parent page must exist in the engine tree.
    seed_page_via_loro(&pool, &state).await;

    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(7),
        index: None,
        content: "loro-path content".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append op");

    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL row matches what reading from the engine projected.
    let row: (String, String, Option<String>, i64) =
        sqlx::query_as("SELECT content, block_type, parent_id, position FROM blocks WHERE id = ?")
            .bind(BLOCK_ID)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
    assert_eq!(row.0, "loro-path content");
    assert_eq!(row.1, "content");
    assert_eq!(row.2, Some(PAGE_ID.into()));
    // The engine projects the authoritative DENSE 1-based rank from
    // the fractional sibling order, not the legacy sparse `position`. This
    // is the only child of PAGE_ID, so its dense rank is 1 (was 7).
    assert_eq!(row.3, 1);

    // Engine actually saw the apply (proves the loro path ran).
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine_snap = guard
        .engine_mut()
        .read_block(BLOCK_ID)
        .expect("read")
        .expect("engine state has the block");
    drop(guard);
    assert_eq!(engine_snap.content, "loro-path content");
    // The engine's projected position is the dense 1-based rank from
    // the fractional sibling order; sole child of PAGE_ID ⇒ rank 1.
    assert_eq!(engine_snap.position, 1);

    // Nothing to tear down for the benefit of other tests in this binary:
    // `state` is this test's own `LoroState`, dropped here with the rest of
    // the scope, and `apply_op_tx` took it by reference (`&state`, above).
    // #2249 deleted the process-global registry, and with it the routing
    // flag this comment used to reset.
}

/// EditBlock loro path: seed the page and the block into this test's own
/// `LoroState` (so the edit genuinely resolves in the engine tree rather
/// than falling back), run an EditBlock op through `apply_op_tx` with that
/// `&state`, and verify the SQL `content` column matches the engine's
/// post-edit content (which is also the payload's `to_text` for a
/// single-author op).
#[tokio::test]
async fn apply_op_tx_edit_block_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    // Seed PAGE_ID into the engine first (#2250: a child create whose parent
    // is absent from the engine now falls back to SQL-only rather than
    // dropping the child to the engine root, so the parent page must genuinely
    // be in the engine for the create/edit below to take the engine path).
    seed_page_via_loro(&pool, &state).await;

    // First create the block via the loro path (so the engine has
    // it).  This also exercises the create branch's
    // happy-path twice, which is intentional — the create's apply
    // is a precondition for the edit's apply to make sense.
    let create_payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(0),
        index: None,
        content: "before-edit".into(),
        space_id: None,
    });
    let create_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_payload)
        .await
        .expect("append create");
    let mut tx = pool.begin().await.expect("begin1");
    super::apply_op_tx(&mut tx, &create_record, None, &state)
        .await
        .expect("apply create");
    tx.commit().await.expect("commit1");

    // Production sets `blocks.page_id` / `blocks.space_id` via background
    // rebuild (`cache::rebuild_page_ids` + `rebuild_space_ids`) or
    // per-command updaters; the projection helper does not. Phase 2:
    // `resolve_block_space` reads `blocks.space_id` directly, so
    // without it the EditBlock engine path falls back to the SQL-only
    // fallback and the engine never sees the edit. Mirror the rebuild's
    // effect inline so the EditBlock path resolves to SPACE_ID cleanly.
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(BLOCK_ID)
        .execute(&pool)
        .await
        .expect("set page_id");

    // Sanity: SQL row from create exists with the create's content.
    let pre_edit: (String,) = sqlx::query_as("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch row pre-edit");
    assert_eq!(pre_edit.0, "before-edit", "create projection wrote row");

    // Now edit through the loro path.
    let edit_payload = OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        to_text: "after-edit-content".into(),
        prev_edit: None,
        prior_text: None,
    });
    let edit_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, edit_payload)
        .await
        .expect("append edit");
    let mut tx = pool.begin().await.expect("begin2");
    super::apply_op_tx(&mut tx, &edit_record, None, &state)
        .await
        .expect("apply edit");
    tx.commit().await.expect("commit2");

    let row: (String,) = sqlx::query_as("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch row");
    assert_eq!(row.0, "after-edit-content");

    // Engine state matches.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine_snap = guard
        .engine_mut()
        .read_block(BLOCK_ID)
        .expect("read")
        .expect("engine has block");
    drop(guard);
    assert_eq!(engine_snap.content, "after-edit-content");
}

/// Test helper: seed a block under PAGE_ID via the loro path so the
/// engine has it (precondition for SetProperty / DeleteBlock /
/// MoveBlock loro-path tests), then set `page_id` so subsequent
/// `resolve_block_space` calls walk to the page's space property.
/// Mirrors the inline pattern used in the EditBlock test.
/// Create the PAGE_ID node in the Loro engine (not just SQL).
/// Phase 3: the block hierarchy is a LoroTree, so a child's parent must
/// exist in the engine for `read_block` to derive its `parent_id`.
/// Production always creates pages through the op-log → engine; the
/// `fresh_pool_with_page` SQL-only shortcut does not, so the
/// engine-path tests seed the page node here. Idempotent in SQL
/// (`INSERT OR IGNORE` — the row already exists).
async fn seed_page_via_loro(pool: &SqlitePool, state: &crate::loro::shared::LoroState) {
    let create_page = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(PAGE_ID),
        block_type: "page".into(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: "page-content".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(pool, DEVICE_ID, create_page)
        .await
        .expect("append create page");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, state)
        .await
        .expect("apply create page");
    tx.commit().await.expect("commit");
}

async fn seed_block_via_loro(pool: &SqlitePool, state: &crate::loro::shared::LoroState) {
    seed_page_via_loro(pool, state).await;
    let create_payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(0),
        index: None,
        content: "seed".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(pool, DEVICE_ID, create_payload)
        .await
        .expect("append create");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, state)
        .await
        .expect("apply create");
    tx.commit().await.expect("commit");

    sqlx::query("UPDATE blocks SET page_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(BLOCK_ID)
        .execute(pool)
        .await
        .expect("set page_id");
    // Phase 2: a fresh block inherits its parent page's space via
    // the post-commit `SetBlockPageId` materialize task, which this
    // op-log-only seed does not run. Set `blocks.space_id` directly so
    // `resolve_block_space(BLOCK_ID)` routes subsequent ops to SPACE_ID's
    // engine (the seed previously relied on the now-removed
    // `block_properties` `key='space'` read).
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
        .bind(SPACE_ID)
        .bind(BLOCK_ID)
        .execute(pool)
        .await
        .expect("set space_id");
}

/// A sync import writes the doc before the `blocks` row. An edit diffed against
/// the row in between would take the peer's text out again.
#[tokio::test]
async fn an_edit_is_diffed_against_the_docs_text_not_the_rows() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_block_via_loro(&pool, &state).await;
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    state
        .registry
        .with_engine(&doc_of(&space), DEVICE_ID, |engine| {
            engine.apply_edit_via_diff_splice(BLOCK_ID, "seed, and a peer's words")
        })
        .expect("engine")
        .expect("import");

    let text = crate::apply::loro_apply::engine_block_content(
        &state,
        DEVICE_ID,
        &BlockId::from_trusted(BLOCK_ID),
    )
    .expect("read");

    assert_eq!(text.as_deref(), Some("seed, and a peer's words"));
}

// -----------------------------------------------------------------
// SetProperty
// -----------------------------------------------------------------

#[tokio::test]
async fn apply_op_tx_set_property_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    let payload = OpPayload::SetProperty(SetPropertyPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        key: "effort".into(),
        value_text: None,
        value_num: Some(3.5),
        value_date: None,
        value_ref: None,
        value_bool: None,
        prior: None,
        value_list: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL row written by the projection.
    let prop: (Option<f64>,) =
        sqlx::query_as("SELECT value_num FROM block_properties WHERE block_id = ? AND key = ?")
            .bind(BLOCK_ID)
            .bind("effort")
            .fetch_one(&pool)
            .await
            .expect("fetch prop");
    assert_eq!(prop.0, Some(3.5));

    // Engine has the property (proves the loro path ran).
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let prop_opt = guard
        .engine_mut()
        .read_property_typed(BLOCK_ID, "effort")
        .expect("read_property_typed");
    drop(guard);
    assert!(prop_opt.is_some(), "engine must see the property");
}

// -----------------------------------------------------------------
// DeleteBlock
// -----------------------------------------------------------------

#[tokio::test]
async fn apply_op_tx_delete_block_engine_path() {
    // Verifies BOTH (a) the engine path runs (engine `read_deleted`
    // returns true for the seed) AND (b) the projection's
    // CTE-driven cascade fires — seed + two children are all
    // soft-deleted in SQL after a single DeleteBlock op against
    // the seed. The engine path only sees the seed apply; the
    // descendant cohort fans out to the engine after it.
    const CHILD_1: &str = "01HZ00000000000000000000C1";
    const CHILD_2: &str = "01HZ00000000000000000000C2";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Add two children parented on BLOCK_ID via the loro path so
    // the SQL `parent_id` chain is correct for the cascade CTE.
    for child_id in [CHILD_1, CHILD_2] {
        let create_child = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(child_id),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(BLOCK_ID)),
            position: Some(0),
            index: None,
            content: "child".into(),
            space_id: None,
        });
        let rec = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_child)
            .await
            .expect("append child");
        let mut tx = pool.begin().await.expect("begin child");
        super::apply_op_tx(&mut tx, &rec, None, &state)
            .await
            .expect("apply child create");
        tx.commit().await.expect("commit child");
    }

    let payload = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let record_created_at = record.created_at;
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL: seed + both children all carry the projection's
    // `deleted_at = record.created_at` — the CTE-driven cascade
    // mirrors `apply_delete_block_tx`.
    for id in [BLOCK_ID, CHILD_1, CHILD_2] {
        let row: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
        assert_eq!(
            row.0,
            Some(record_created_at),
            "cascade must soft-delete {id}",
        );
    }

    // Engine sees the seed delete (engine fanout is deferred).
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let deleted = guard
        .engine_mut()
        .read_deleted(BLOCK_ID)
        .expect("read_deleted");
    drop(guard);
    assert!(deleted, "engine must see the seed delete");
}

// -----------------------------------------------------------------
// MoveBlock
// -----------------------------------------------------------------

#[tokio::test]
async fn apply_op_tx_move_block_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Move to (parent=PAGE_ID, position=42).
    let payload = OpPayload::MoveBlock(MoveBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        new_position: 42,
        new_index: None,
        prior: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    let row: (Option<String>, i64) =
        sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
            .bind(BLOCK_ID)
            .fetch_one(&pool)
            .await
            .expect("fetch row");
    assert_eq!(row.0.as_deref(), Some(PAGE_ID));
    // The engine projects the authoritative DENSE 1-based rank from
    // the fractional sibling order, not the legacy sparse `new_position`.
    // The moved block is the only child of PAGE_ID ⇒ dense rank 1 (was 42).
    assert_eq!(row.1, 1);

    // Engine sees the move.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine_snap = guard
        .engine_mut()
        .read_block(BLOCK_ID)
        .expect("read")
        .expect("engine has block");
    drop(guard);
    assert_eq!(engine_snap.parent_id.as_deref(), Some(PAGE_ID));
    // The engine's projected position is the dense 1-based rank from
    // the fractional sibling order; sole child of PAGE_ID ⇒ rank 1.
    assert_eq!(engine_snap.position, 1);
}

// -----------------------------------------------------------------
// RestoreBlock / PurgeBlock / AddTag / RemoveTag / DeleteProperty
// engine-path tests.
// -----------------------------------------------------------------

/// RestoreBlock engine-path: seed via engine, soft-delete, then
/// restore. Verifies SQL `deleted_at` is cleared for the seed AND
/// that the engine's `read_deleted` returns `false`.
#[tokio::test]
async fn apply_op_tx_restore_block_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Soft-delete via the loro path so the engine sees it.
    let delete_payload = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
    });
    let delete_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, delete_payload)
        .await
        .expect("append delete");
    let deleted_at_ref = delete_record.created_at;
    let mut tx = pool.begin().await.expect("begin1");
    super::apply_op_tx(&mut tx, &delete_record, None, &state)
        .await
        .expect("apply delete");
    tx.commit().await.expect("commit1");

    // Sanity: SQL has deleted_at set, engine `read_deleted` is true.
    let pre: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch pre");
    assert!(pre.0.is_some(), "delete must have run");

    // Now restore.
    let restore_payload = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        deleted_at_ref,
    });
    let restore_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, restore_payload)
        .await
        .expect("append restore");
    let mut tx = pool.begin().await.expect("begin2");
    super::apply_op_tx(&mut tx, &restore_record, None, &state)
        .await
        .expect("apply restore");
    tx.commit().await.expect("commit2");

    // SQL: deleted_at cleared.
    let post: (Option<i64>,) = sqlx::query_as("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch post");
    assert_eq!(post.0, None, "restore must clear deleted_at");

    // Engine: seed is no longer marked deleted.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let deleted = guard
        .engine_mut()
        .read_deleted(BLOCK_ID)
        .expect("read_deleted");
    drop(guard);
    assert!(!deleted, "engine must see the seed restore");
}

/// PurgeBlock loro-path: seed via loro, then purge.  Verifies SQL
/// row is gone (cascade ran) AND the engine's `read_block` returns
/// `None` for the purged block.
#[tokio::test]
async fn apply_op_tx_purge_block_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;
    sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, 'seed')")
        .bind(BLOCK_ID)
        .execute(&pool)
        .await
        .expect("index the block");

    let payload = OpPayload::PurgeBlock(PurgeBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        space_id: None,
        descendants: Vec::new(),
        page_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL: row is gone.
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch count");
    assert_eq!(count.0, 0, "purge must remove the row");
    let indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
        .fetch_one(&pool)
        .await
        .expect("fetch fts count");
    assert_eq!(indexed, 0, "the purged text leaves the search index");

    // Engine: block is gone.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine_snap = guard.engine_mut().read_block(BLOCK_ID).expect("read_block");
    drop(guard);
    assert!(
        engine_snap.is_none(),
        "engine must drop the block on purge; got {engine_snap:?}",
    );
}

/// #2868: a `PurgeBlock` replayed through `apply_op_tx` clears the engine's
/// tombstone, not only the SQL rows. Every purge names a block that is already
/// soft-deleted, which `apply_op_tx_purge_block_engine_path` does not cover.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_op_tx_remote_purge_of_soft_deleted_block_clears_engine_tombstone_2868() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // A purge requires the block to be soft-deleted first.
    let delete_payload = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
    });
    let delete_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, delete_payload)
        .await
        .expect("append delete");
    let mut tx = pool.begin().await.expect("begin delete");
    super::apply_op_tx(&mut tx, &delete_record, None, &state)
        .await
        .expect("apply delete");
    tx.commit().await.expect("commit delete");

    // Sanity: the engine tombstone EXISTS pre-purge (soft-deleted node is
    // still present in the tree, just marked deleted). Without this the
    // post-purge `is_none()` assertion would be vacuous.
    {
        let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEVICE_ID)
            .expect("for_doc");
        let pre = guard.engine_mut().read_block(BLOCK_ID).expect("read pre");
        let deleted = guard
            .engine_mut()
            .read_deleted(BLOCK_ID)
            .expect("read_deleted pre");
        drop(guard);
        assert!(
            pre.is_some(),
            "engine must still hold the soft-deleted node"
        );
        assert!(deleted, "engine node must be marked soft-deleted pre-purge");
    }

    // Snapshot the SQL-only fallback counter: the fixed remote purge must
    // NOT advance it (mirrors `tag_convergence_tests`). Under nextest's
    // process-per-test isolation this process-global counter is not shared
    // with concurrent tests, so a zero delta is a sound signal that the
    // engine arm actually ran.
    let fallback_before = super::sql_only_fallback::count();

    // REMOTE purge: replay the inbound `PurgeBlock` op through the shared
    // apply kernel (the materializer's inbound path). The LOCAL command
    // path does NOT route purge through `apply_op_tx`, so this exercises the
    // remote path exclusively.
    let purge_payload = OpPayload::PurgeBlock(PurgeBlockPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        space_id: None,
        descendants: Vec::new(),
        page_id: None,
    });
    let purge_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, purge_payload)
        .await
        .expect("append purge");
    let mut tx = pool.begin().await.expect("begin purge");
    super::apply_op_tx(&mut tx, &purge_record, None, &state)
        .await
        .expect("apply purge");
    tx.commit().await.expect("commit purge");

    // SQL: the cascade still ran (row is gone) — existing behavior preserved.
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BLOCK_ID)
        .fetch_one(&pool)
        .await
        .expect("fetch count");
    assert_eq!(count.0, 0, "purge must remove the SQL row");

    // ENGINE (the fix): the tombstone is CLEARED — the block is fully
    // gone from the engine, not left soft-deleted to
    // resurrect on a snapshot-syncing peer.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let engine_snap = guard.engine_mut().read_block(BLOCK_ID).expect("read_block");
    let residual_deleted_at = guard
        .engine_mut()
        .read_deleted_at(BLOCK_ID)
        .expect("read_deleted_at");
    drop(guard);
    assert!(
        engine_snap.is_none(),
        "REMOTE purge must clear the engine tombstone; block still present as {engine_snap:?}",
    );
    assert!(
        residual_deleted_at.is_none(),
        "no residual soft-delete marker may linger for the purged block",
    );

    // The fixed remote purge must NOT have taken the SQL-only fallback.
    let fallback_after = super::sql_only_fallback::count();
    assert_eq!(
        fallback_after - fallback_before,
        0,
        "remote purge of a soft-deleted block must resolve its space and run \
         the engine arm — a nonzero sql_only_fallback delta means it degraded \
         to SQL-only and left the engine tombstone (#2868)",
    );
}

/// AddTag loro-path: seed two blocks (a target + a tag), apply
/// AddTag, verify SQL row + engine `read_tags` both reflect the
/// association.
#[tokio::test]
async fn apply_op_tx_add_tag_engine_path() {
    const TAG_ID: &str = "01HZ00000000000000000000T7";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Create the tag block under the page, also via the loro path,
    // so its `parent_id` resolves to a space.
    let create_tag = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(TAG_ID),
        block_type: "tag".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "tag-Y".into(),
        space_id: None,
    });
    let rec = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_tag)
        .await
        .expect("append create tag");
    let mut tx = pool.begin().await.expect("begin tag");
    super::apply_op_tx(&mut tx, &rec, None, &state)
        .await
        .expect("apply create tag");
    tx.commit().await.expect("commit tag");

    // Now add the tag.
    let payload = OpPayload::AddTag(AddTagPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        tag_id: BlockId::from_trusted(TAG_ID),
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL: row exists.
    let count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(BLOCK_ID)
            .bind(TAG_ID)
            .fetch_one(&pool)
            .await
            .expect("fetch count");
    assert_eq!(count.0, 1, "block_tags row must be inserted");

    // Engine: tag is associated.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let tags = guard.engine_mut().read_tags(BLOCK_ID).expect("read_tags");
    drop(guard);
    assert!(
        tags.iter().any(|t| t == TAG_ID),
        "engine must see the tag association; got {tags:?}",
    );
}

/// RemoveTag loro-path: seed + tag-association, then remove.  SQL
/// row gone, engine `read_tags` no longer returns the tag.
#[tokio::test]
async fn apply_op_tx_remove_tag_engine_path() {
    const TAG_ID: &str = "01HZ00000000000000000000T8";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Create the tag + add it via loro.
    let create_tag = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(TAG_ID),
        block_type: "tag".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "tag-Z".into(),
        space_id: None,
    });
    let rec = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_tag)
        .await
        .expect("append create tag");
    let mut tx = pool.begin().await.expect("begin tag");
    super::apply_op_tx(&mut tx, &rec, None, &state)
        .await
        .expect("apply create tag");
    tx.commit().await.expect("commit tag");

    let add = OpPayload::AddTag(AddTagPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        tag_id: BlockId::from_trusted(TAG_ID),
    });
    let rec = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, add)
        .await
        .expect("append add");
    let mut tx = pool.begin().await.expect("begin add");
    super::apply_op_tx(&mut tx, &rec, None, &state)
        .await
        .expect("apply add");
    tx.commit().await.expect("commit add");

    // Now remove.
    let payload = OpPayload::RemoveTag(RemoveTagPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        tag_id: BlockId::from_trusted(TAG_ID),
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL: row gone.
    let count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(BLOCK_ID)
            .bind(TAG_ID)
            .fetch_one(&pool)
            .await
            .expect("fetch count");
    assert_eq!(count.0, 0, "block_tags row must be deleted");

    // Engine: tag association is gone.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let tags = guard.engine_mut().read_tags(BLOCK_ID).expect("read_tags");
    drop(guard);
    assert!(
        !tags.iter().any(|t| t == TAG_ID),
        "engine must drop the tag association; got {tags:?}",
    );
}

/// DeleteProperty loro-path: seed a non-reserved property, delete
/// it.  Verifies SQL row gone + engine `read_property` returns None.
#[tokio::test]
async fn apply_op_tx_delete_property_engine_path() {
    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    seed_block_via_loro(&pool, &state).await;

    // Set a non-reserved property via the loro path so the engine
    // has it.
    let set = OpPayload::SetProperty(SetPropertyPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        key: "effort".into(),
        value_text: None,
        value_num: Some(4.0),
        value_date: None,
        value_ref: None,
        value_bool: None,
        prior: None,
        value_list: None,
    });
    let rec = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, set)
        .await
        .expect("append set");
    let mut tx = pool.begin().await.expect("begin set");
    super::apply_op_tx(&mut tx, &rec, None, &state)
        .await
        .expect("apply set");
    tx.commit().await.expect("commit set");

    // Sanity precondition: SQL has the row.
    let pre: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'effort'",
    )
    .bind(BLOCK_ID)
    .fetch_one(&pool)
    .await
    .expect("fetch pre");
    assert_eq!(pre.0, 1, "set property must have written the row");

    // Now delete.
    let payload = OpPayload::DeleteProperty(DeletePropertyPayload {
        block_id: BlockId::from_trusted(BLOCK_ID),
        key: "effort".into(),
        prior: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");

    // SQL: row gone.
    let count: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'effort'",
    )
    .bind(BLOCK_ID)
    .fetch_one(&pool)
    .await
    .expect("fetch count");
    assert_eq!(count.0, 0, "delete property must remove the row");

    // Engine: property gone.
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc");
    let prop = guard
        .engine_mut()
        .read_property_typed(BLOCK_ID, "effort")
        .expect("read_property_typed");
    drop(guard);
    assert!(
        prop.is_none(),
        "engine must drop the property; got {prop:?}",
    );
}

// -----------------------------------------------------------------
// RestoreBlock upward ANCESTOR-chain engine fan-out
// -----------------------------------------------------------------

/// #2017 regression — the live-orphan ancestor restore must reach the
/// ENGINE, not just SQL, or a subsequent reproject re-deletes the ancestor
/// (self-perpetuating CRDT divergence).
///
/// Topology under PAGE_ID:  PAGE_ID → B1 (intermediate) → B2 (grandchild).
///
/// Scenario reproducing the live-orphan setup:
///   1. Delete B2  → B2 tombstoned at T1 (engine + SQL).
///   2. Delete B1  → B1 tombstoned at T2. The descendant cascade SKIPS the
///      already-deleted B2 (it has a different `deleted_at`), so B2 becomes
///      a trash root sitting under the tombstoned B1.
///   3. Restore B2 → the SQL restore clears B2's cohort AND walks UPWARD,
///      un-deleting the contiguous tombstoned ancestor chain (B1) — the
///      #1884 fix.
///
/// Before #2017 the upward restore was SQL-only: B1 was alive in SQL but
/// still tombstoned in the engine. This test drives the restore
/// through the FULL `apply_op` path and asserts:
///   (a) B1 is alive IN THE ENGINE (`read_deleted` false),
///   (b) feeding the engine's `read_deleted_at(B1)` back through
///       `project_deleted_at` does NOT re-delete B1 in
///       SQL (the self-perpetuating-divergence guard — the crux of #2017),
///   (c) PAGE_ID's `pages_cache.child_block_count` counts B1 + B2 again.
#[tokio::test]
async fn apply_op_restore_fans_ancestor_chain_out_to_engine_no_reproject_redelete() {
    const B1: &str = "01HZ0000000000000000000AN1";
    const B2: &str = "01HZ0000000000000000000AN2";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();

    // Seed PAGE_ID + the B1 → B2 chain through the engine path.
    seed_page_via_loro(&pool, &state).await;

    let create_b1 = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(B1),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(0),
        index: None,
        content: "intermediate".into(),
        space_id: None,
    });
    let rec_b1 = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_b1)
        .await
        .expect("append create b1");
    super::apply_op(&pool, &std::sync::Arc::new(rec_b1), &state)
        .await
        .expect("apply create b1");
    // Production stamps page_id/space_id via background rebuild; mirror it
    // inline (BEFORE creating B2) so B2's create resolves B1's space and
    // routes to SPACE_ID's engine rather than the SQL-only fallback.
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(B1)
        .execute(&pool)
        .await
        .expect("stamp b1 page/space");

    let create_b2 = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(B2),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(B1)),
        position: Some(0),
        index: None,
        content: "grandchild".into(),
        space_id: None,
    });
    let rec_b2 = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, create_b2)
        .await
        .expect("append create b2");
    super::apply_op(&pool, &std::sync::Arc::new(rec_b2), &state)
        .await
        .expect("apply create b2");

    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(B2)
        .execute(&pool)
        .await
        .expect("stamp b2 page/space");

    // (1) Delete B2 first (becomes a trash root at its own timestamp).
    let del_b2 = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(B2),
    });
    let rec_del_b2 = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, del_b2)
        .await
        .expect("append delete b2");
    super::apply_op(&pool, &std::sync::Arc::new(rec_del_b2), &state)
        .await
        .expect("apply delete b2");

    // (2) Delete B1 — its cascade SKIPS the already-deleted B2.
    let del_b1 = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(B1),
    });
    let rec_del_b1 = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, del_b1)
        .await
        .expect("append delete b1");
    super::apply_op(&pool, &std::sync::Arc::new(rec_del_b1), &state)
        .await
        .expect("apply delete b1");

    // Sanity: both B1 and B2 are tombstoned in SQL and the engine.
    let b2_deleted_at: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(B2)
            .fetch_one(&pool)
            .await
            .expect("fetch b2 deleted_at");
    let b2_ref = b2_deleted_at.expect("b2 must be soft-deleted");
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    {
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEVICE_ID)
            .expect("for_doc");
        assert!(
            guard
                .engine_mut()
                .read_deleted(B1)
                .expect("read_deleted b1"),
            "precondition: B1 tombstoned in engine after delete",
        );
    }

    // (3) Restore B2 through the FULL apply path (post-commit ancestor
    // fan-out runs here). This un-deletes B2's cohort AND the B1 ancestor
    // chain in SQL, and — with #2017 — fans the B1 restore onto the engine.
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(B2),
        deleted_at_ref: b2_ref,
    });
    let rec_restore = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, restore)
        .await
        .expect("append restore");
    super::apply_op(&pool, &std::sync::Arc::new(rec_restore), &state)
        .await
        .expect("apply restore");

    // SQL: both B1 (ancestor) and B2 (seed) are alive again.
    let b1_sql: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(B1)
        .fetch_one(&pool)
        .await
        .expect("fetch b1 post-restore");
    assert_eq!(b1_sql, None, "SQL must restore the B1 ancestor");

    // (a) #2017 CORE: B1 is alive IN THE ENGINE, not just SQL.
    let engine_b1_deleted_at: Option<String> = {
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEVICE_ID)
            .expect("for_doc");
        assert!(
            !guard
                .engine_mut()
                .read_deleted(B1)
                .expect("read_deleted b1"),
            "#2017: restoring B2 must restore the B1 ancestor IN THE ENGINE \
             (was SQL-only → permanent CRDT divergence)",
        );
        guard
            .engine_mut()
            .read_deleted_at(B1)
            .expect("read_deleted_at b1")
    };
    assert!(
        engine_b1_deleted_at.is_none(),
        "#2017: engine must report B1 alive (deleted_at None); got {engine_b1_deleted_at:?}",
    );

    // (b) THE GUARD: a reproject driven by the engine's view of B1 must NOT
    // re-delete it in SQL. Pre-#2017 the engine still said "deleted", so
    // this call would stamp `deleted_at` back onto B1 → self-perpetuating
    // divergence on every reproject.
    {
        let mut tx = pool.begin().await.expect("begin reproject");
        let engine_b1 = engine_b1_deleted_at.map(|_| b2_ref);
        crate::loro::projection::project_deleted_at(&mut tx, &[(B1.to_owned(), engine_b1)])
            .await
            .expect("reproject b1");
        tx.commit().await.expect("commit reproject");
    }
    let b1_after_reproject: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(B1)
            .fetch_one(&pool)
            .await
            .expect("fetch b1 after reproject");
    assert_eq!(
        b1_after_reproject, None,
        "#2017 GUARD: reproject must NOT re-delete the restored ancestor B1 \
         (a stale engine tombstone would re-stamp deleted_at every reproject)",
    );

    // (c) pages_cache child_block_count counts both restored blocks again.
    // RestoreBlock defers the page-wide count recompute to the background
    // `RebuildPagesCacheCounts` task (no longer synchronous in the apply tx), so
    // drive that recompute here before asserting the settled count.
    agaric_store::cache::rebuild_pages_cache_counts(&pool)
        .await
        .expect("rebuild pages_cache counts");
    let child_count: i64 =
        sqlx::query_scalar("SELECT child_block_count FROM pages_cache WHERE page_id = ?")
            .bind(PAGE_ID)
            .fetch_one(&pool)
            .await
            .expect("fetch child_block_count");
    assert_eq!(
        child_count, 2,
        "#2017: restored ancestor B1 + seed B2 must be reflected in \
         PAGE_ID.child_block_count (was left stale)",
    );
}

/// #2896 for the MOVE arm, which threads the same sink as the create arm.
///
/// `apply_op_tx_normal_mode_ignores_active_replay_sink_2896` below pins the
/// mechanism on `CreateBlock` only. `MoveBlock` passes `replay_dirty` into
/// `apply_move_block_via_loro` the same way, and nothing pinned that: drop the
/// argument at the call site and the rest of the estate stays green. Half of a
/// symmetric pair covered is the shape AGENTS.md names.
#[tokio::test]
async fn apply_op_tx_move_records_into_the_replay_sink_2896() {
    use crate::apply::kernel::{ApplyMode, ReplayDirtyParents, apply_op_tx_with_mode};

    const MOVED: &str = "01HZ0000000000000000000MV1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &state).await;

    // A block to move, created in NORMAL mode so nothing has touched a sink
    // before the move under test.
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(MOVED),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "to move".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append create");
    let mut tx = pool.begin().await.expect("begin");
    apply_op_tx_with_mode(&mut tx, &record, None, &state, ApplyMode::Normal)
        .await
        .expect("apply create");
    tx.commit().await.expect("commit");

    // The move, in ReplaySuppressed mode: its touched sibling group must land
    // in the sink instead of reprojecting inline.
    let sink = ReplayDirtyParents::new();
    let payload = OpPayload::MoveBlock(MoveBlockPayload {
        block_id: BlockId::from_trusted(MOVED),
        new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        new_position: 2,
        new_index: Some(1),
        prior: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append move");
    let mut tx = pool.begin().await.expect("begin");
    apply_op_tx_with_mode(
        &mut tx,
        &record,
        None,
        &state,
        ApplyMode::ReplaySuppressed(sink.clone()),
    )
    .await
    .expect("apply move");
    tx.commit().await.expect("commit");

    let recorded = sink.drain();
    assert_eq!(
        recorded,
        vec![(DocKey::vault(), Some(PAGE_ID.to_string()))],
        "a replay-suppressed MOVE must record its touched group into the sink"
    );
}

/// The chunk arm threads the replay sink: a create inside a
/// `ReplayApplyOps` chunk records its sibling group into the sink, the same
/// deferral a `ReplayApplyOp` makes, and the chunk advances the cursor. Pinned
/// here because the driver's end-of-replay reproject makes a chunk applied in
/// `Normal` mode indistinguishable from the final `blocks` rows.
#[tokio::test]
async fn replay_apply_ops_chunk_records_into_the_replay_sink_5418() {
    use crate::apply::kernel::ReplayDirtyParents;
    use crate::materializer::MaterializeTask;

    const CHUNKED: &str = "01HZ00000000000000005418C1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &state).await;

    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(CHUNKED),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "chunked".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append create");
    let seq = record.seq;

    let sink = ReplayDirtyParents::new();
    let task = MaterializeTask::ReplayApplyOps(std::sync::Arc::new(vec![record]), sink.clone());
    super::handle_foreground_task(&pool, &task, &state)
        .await
        .expect("apply chunk");

    assert_eq!(
        sink.drain(),
        vec![(DocKey::vault(), Some(PAGE_ID.to_string()))],
        "a replay chunk's create must record its touched group into the sink"
    );
    let cursor: i64 = sqlx::query_scalar(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .expect("cursor");
    assert_eq!(cursor, seq, "the chunk advances the cursor to its last seq");
}

/// A chunk is one transaction: when its second op fails, the first
/// op's row, its engine node and the cursor advance all roll back with it, so
/// the per-op fallback starts from the pre-chunk state.
#[tokio::test]
async fn failed_replay_chunk_rolls_back_every_op_5418() {
    use crate::apply::kernel::ReplayDirtyParents;
    use crate::materializer::MaterializeTask;

    const GOOD: &str = "01HZ00000000000000005418G1";
    const BAD: &str = "01HZ00000000000000005418B1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &state).await;
    sqlx::query(
        "CREATE TRIGGER reject_5418 BEFORE INSERT ON blocks \
         WHEN NEW.id = '01HZ00000000000000005418B1' \
         BEGIN SELECT RAISE(ABORT, 'injected #5418'); END",
    )
    .execute(&pool)
    .await
    .expect("trigger");

    let mut records = Vec::new();
    for (id, position) in [(GOOD, 1), (BAD, 2)] {
        let payload = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(id),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: Some(position),
            index: None,
            content: id.into(),
            space_id: None,
        });
        let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
            .await
            .expect("append create");
        records.push(record);
    }

    let task =
        MaterializeTask::ReplayApplyOps(std::sync::Arc::new(records), ReplayDirtyParents::new());
    super::handle_foreground_task(&pool, &task, &state)
        .await
        .expect_err("the injected op fails the chunk");

    let good_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(GOOD)
        .fetch_one(&pool)
        .await
        .expect("count");
    assert_eq!(good_rows, 0, "the good op's row rolls back with the chunk");
    let cursor: i64 = sqlx::query_scalar(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .expect("cursor");
    assert_eq!(cursor, 0, "the cursor does not move past a failed chunk");
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("engine");
    assert!(
        !guard.engine_mut().contains_block(GOOD),
        "the engine rewinds with the SQL"
    );
}

/// The single-op twin of the failed chunk above: an `ApplyOp` whose SQL
/// projection fails leaves neither its row nor its engine node.
#[tokio::test]
async fn failed_single_apply_op_rewinds_the_engine_6525() {
    use crate::materializer::MaterializeTask;

    const REJECTED: &str = "01HZ00000000000000006525B1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &state).await;
    sqlx::query(
        "CREATE TRIGGER reject_6525 BEFORE INSERT ON blocks \
         WHEN NEW.id = '01HZ00000000000000006525B1' \
         BEGIN SELECT RAISE(ABORT, 'injected #6525'); END",
    )
    .execute(&pool)
    .await
    .expect("trigger");
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(REJECTED),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "rejected".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append create");

    let task = MaterializeTask::ApplyOp(std::sync::Arc::new(record));
    super::handle_foreground_task(&pool, &task, &state)
        .await
        .expect_err("the injected failure fails the op");

    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(REJECTED)
        .fetch_one(&pool)
        .await
        .expect("count");
    assert_eq!(rows, 0, "the op's row rolls back");
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("engine");
    assert!(
        !guard.engine_mut().contains_block(REJECTED),
        "the engine rewinds with the SQL"
    );
}

/// A chunk that applies clears each op's retry row left by the
/// previous boot; a surviving row would make the sweeper re-apply the op after
/// every op that followed it. The row is in the plain `ApplyOp` spelling an
/// older binary wrote for a replayed op.
#[tokio::test]
async fn successful_replay_chunk_clears_its_ops_retry_rows_5418() {
    use crate::apply::kernel::ReplayDirtyParents;
    use crate::materializer::MaterializeTask;
    use std::sync::Arc;

    const CHUNKED: &str = "01HZ00000000000000005418R1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = Arc::new(crate::loro::shared::LoroState::new());
    seed_page_via_loro(&pool, &state).await;

    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(CHUNKED),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(1),
        index: None,
        content: "chunked".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append create");

    let metrics = Arc::new(crate::materializer::QueueMetrics::default());
    let dirty = ReplayDirtyParents::new();
    let failed = MaterializeTask::ApplyOp(Arc::new(record.clone()));
    crate::materializer::retry_queue::record_failure(&pool, &failed, "previous boot", &metrics)
        .await
        .expect("seed retry row");

    let task = MaterializeTask::ReplayApplyOps(Arc::new(vec![record]), dirty);
    crate::materializer::consumer::process_single_foreground_task(&pool, task, &metrics, &state)
        .await;

    let blocks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(CHUNKED)
        .fetch_one(&pool)
        .await
        .expect("count blocks");
    assert_eq!(blocks, 1, "the chunk applies");
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM materializer_retry_queue")
        .fetch_one(&pool)
        .await
        .expect("count retry rows");
    assert_eq!(rows, 0, "a chunk that applies clears its ops' retry rows");
}

/// Soundness by construction: the reprojection-suppression decision now
/// travels per-op as an explicit `ApplyMode`, never as ambient shared state.
///
/// This pins the exact bug class the retired boot-replay suppression global on
/// `LoroState` allowed: a NORMAL-mode apply that runs while a boot-replay sink is
/// LIVE (a concurrent applier during the replay window) must reproject INLINE
/// and must NEVER defer into the replay sink. The old global made that
/// impossible to guarantee (a concurrent applier read the shared flag and
/// wrongly suppressed); the explicit mode makes it impossible to violate (a
/// normal op carries no sink by construction).
#[tokio::test]
async fn apply_op_tx_normal_mode_ignores_active_replay_sink_2896() {
    use crate::apply::kernel::{ApplyMode, ReplayDirtyParents, apply_op_tx_with_mode};

    // Distinct 26-char block ids for this test's creates.
    const NORMAL_B1: &str = "01HZ0000000000000000000NB1";
    const NORMAL_B2: &str = "01HZ0000000000000000000NB2";
    const SUPPRESSED_A1: &str = "01HZ0000000000000000000SA1";

    let (pool, _dir) = fresh_pool_with_page().await;
    let state = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &state).await;

    // A live boot-replay sink — the "in-progress replay context". Under the old
    // design this window was represented by a process-wide flag that ANY applier
    // observed; here it is a local capability the replay driver owns.
    let sink = ReplayDirtyParents::new();

    // Two NORMAL-mode creates under PAGE_ID while the sink is live. These stand
    // in for a concurrent live/remote applier running during the replay window.
    for (bid, pos) in [(NORMAL_B1, 5_i64), (NORMAL_B2, 9_i64)] {
        let payload = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(bid),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            position: Some(pos),
            index: None,
            content: "normal".into(),
            space_id: None,
        });
        let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
            .await
            .expect("append normal op");
        let mut tx = pool.begin().await.expect("begin");
        apply_op_tx_with_mode(&mut tx, &record, None, &state, ApplyMode::Normal)
            .await
            .expect("apply normal op");
        tx.commit().await.expect("commit");
    }

    // The normal-mode creates reprojected INLINE (authoritative dense 1-based
    // ranks), proving their reprojection was NOT suppressed by the live sink.
    let positions: Vec<i64> =
        sqlx::query_scalar("SELECT position FROM blocks WHERE parent_id = ? ORDER BY position")
            .bind(PAGE_ID)
            .fetch_all(&pool)
            .await
            .expect("fetch normal-group positions");
    assert_eq!(
        positions,
        vec![1, 2],
        "normal-mode creates must be densely reprojected inline, even while a replay sink is live"
    );
    // Critically: the sink is STILL EMPTY. A normal-mode apply carries no sink,
    // so it can never defer into replay's set — the soundness guarantee.
    let leaked = sink.drain();
    assert!(
        leaked.is_empty(),
        "normal-mode apply must NOT record into an active replay sink; leaked {leaked:?}"
    );

    // Contrast: the SAME pipeline in ReplaySuppressed mode DOES record its
    // touched `(space_id, parent)` group into that exact sink — the only way to
    // reach suppression is to pass the mode explicitly.
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(SUPPRESSED_A1),
        block_type: "content".into(),
        parent_id: Some(BlockId::from_trusted(PAGE_ID)),
        position: Some(3),
        index: None,
        content: "replayed".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, payload)
        .await
        .expect("append suppressed op");
    let mut tx = pool.begin().await.expect("begin");
    apply_op_tx_with_mode(
        &mut tx,
        &record,
        None,
        &state,
        ApplyMode::ReplaySuppressed(sink.clone()),
    )
    .await
    .expect("apply suppressed op");
    tx.commit().await.expect("commit");
    let recorded = sink.drain();
    assert_eq!(
        recorded,
        vec![(DocKey::vault(), Some(PAGE_ID.to_string()))],
        "replay-suppressed apply must record its touched group into the explicit sink"
    );
}

/// SQL holds the restore after a replayed delete, and with it the tags the
/// restored blocks inherit. The restore's own replay finds its rows live and
/// would not write them again.
#[tokio::test]
async fn a_replayed_delete_leaves_the_inherited_tags_of_a_later_restore_7901() {
    use crate::apply::kernel::ReplayDirtyParents;
    use crate::materializer::MaterializeTask;
    use agaric_store::op::AddTagPayload;
    use std::sync::Arc;

    const TAG: &str = "01HZ00000000000000000RPLYT";
    const A: &str = "01HZ00000000000000000RPLYA";
    const B: &str = "01HZ00000000000000000RPLYB";

    let (pool, _dir) = fresh_pool_with_page().await;
    let live = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &live).await;
    let apply_at = async |op: OpPayload, at: i64| {
        let record = agaric_store::op_log::append_local_op_at(&pool, DEVICE_ID, op, at)
            .await
            .expect("append");
        super::apply_op(&pool, &Arc::new(record.clone()), &live)
            .await
            .expect("apply");
        record
    };
    for (id, kind, parent) in [
        (TAG, "tag", None),
        (A, "content", Some(PAGE_ID)),
        (B, "content", Some(A)),
    ] {
        let create = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(id),
            block_type: kind.into(),
            parent_id: parent.map(BlockId::from_trusted),
            position: Some(0),
            index: None,
            content: id.into(),
            space_id: None,
        });
        apply_at(create, 1).await;
    }
    let add_tag = OpPayload::AddTag(AddTagPayload {
        block_id: BlockId::from_trusted(A),
        tag_id: BlockId::from_trusted(TAG),
    });
    apply_at(add_tag, 2).await;
    let saved = live
        .registry
        .with_engine(&DocKey::vault(), DEVICE_ID, |engine| {
            engine.export_snapshot()
        })
        .expect("engine")
        .expect("export");
    let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(A),
    });
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(A),
        deleted_at_ref: 10,
    });
    let ops = vec![apply_at(delete, 10).await, apply_at(restore, 20).await];
    let inherited = async || {
        sqlx::query_scalar::<_, String>("SELECT block_id FROM block_tag_inherited")
            .fetch_all(&pool)
            .await
            .expect("inherited")
    };
    assert_eq!(inherited().await, [B]);

    let booted = crate::loro::shared::LoroState::new();
    booted
        .registry
        .with_engine(&DocKey::vault(), DEVICE_ID, |engine| engine.import(&saved))
        .expect("engine")
        .expect("import");
    // One at a time: a restore that writes them again hides a delete that took them.
    for op in ops {
        let task = MaterializeTask::ReplayApplyOps(Arc::new(vec![op]), ReplayDirtyParents::new());
        super::handle_foreground_task(&pool, &task, &booted)
            .await
            .expect("replay");
        assert_eq!(inherited().await, [B]);
    }
}

/// Boot replays the ops above the last saved engine over SQL that already
/// holds them and every op after them, so no row still shows what a delete or
/// a restore reached. The replay finds it all the same: each engine node ends
/// where the live apply left it. A block missed here is live on one device
/// and in the Trash on its peers.
#[tokio::test]
async fn a_replayed_delete_and_restore_reach_every_block_the_live_apply_reached() {
    use crate::apply::kernel::ReplayDirtyParents;
    use crate::materializer::MaterializeTask;
    use std::sync::Arc;

    // PAGE > A > B > C, and B > D.
    const A: &str = "01HZ00000000000000000RPLYA";
    const B: &str = "01HZ00000000000000000RPLYB";
    const C: &str = "01HZ00000000000000000RPLYC";
    const D: &str = "01HZ00000000000000000RPLYD";

    let (pool, _dir) = fresh_pool_with_page().await;
    let live = crate::loro::shared::LoroState::new();
    seed_page_via_loro(&pool, &live).await;
    let space = agaric_store::space::SpaceId::from_trusted(SPACE_ID);

    let apply_at = async |op: OpPayload, at: i64| {
        let record = agaric_store::op_log::append_local_op_at(&pool, DEVICE_ID, op, at)
            .await
            .expect("append");
        super::apply_op(&pool, &Arc::new(record.clone()), &live)
            .await
            .expect("apply");
        record
    };
    for (id, parent) in [(A, PAGE_ID), (B, A), (C, B), (D, B)] {
        let create = OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(id),
            block_type: "content".into(),
            parent_id: Some(BlockId::from_trusted(parent)),
            position: Some(0),
            index: None,
            content: id.into(),
            space_id: None,
        });
        apply_at(create, 1).await;
        sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
            .bind(PAGE_ID)
            .bind(SPACE_ID)
            .bind(id)
            .execute(&pool)
            .await
            .expect("stamp page and space");
    }
    let delete = |id: &str| {
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::from_trusted(id),
        })
    };
    // Three separate deletes, so D is not in the cohort B's restore names.
    apply_at(delete(D), 10).await;
    apply_at(delete(B), 20).await;
    apply_at(delete(A), 30).await;

    let saved = live
        .registry
        .with_engine(&doc_of(&space), DEVICE_ID, |engine| {
            engine.export_snapshot()
        })
        .expect("engine")
        .expect("export");
    let tombstones = |state: &crate::loro::shared::LoroState| {
        [A, B, C, D].map(|id| {
            state
                .registry
                .with_engine(&doc_of(&space), DEVICE_ID, |engine| {
                    engine.read_deleted_at(id)
                })
                .expect("engine")
                .expect("read")
        })
    };
    let at = |ms: &str| Some(ms.to_owned());

    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(B),
        deleted_at_ref: 20,
    });
    let restored = apply_at(restore, 40).await;
    assert_eq!(tombstones(&live), [None, None, None, at("10")]);
    let deleted_again = apply_at(delete(A), 50).await;
    assert_eq!(tombstones(&live), [at("50"), at("50"), at("50"), at("10")]);

    let booted = crate::loro::shared::LoroState::new();
    booted
        .registry
        .with_engine(&doc_of(&space), DEVICE_ID, |engine| engine.import(&saved))
        .expect("engine")
        .expect("import");
    let replay = async |record| {
        let task =
            MaterializeTask::ReplayApplyOps(Arc::new(vec![record]), ReplayDirtyParents::new());
        super::handle_foreground_task(&pool, &task, &booted)
            .await
            .expect("replay");
    };

    let sql_tombstones = async || {
        sqlx::query_scalar::<_, Option<i64>>(
            "SELECT deleted_at FROM blocks WHERE id LIKE '01HZ00000000000000000RPLY%' ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .expect("tombstones")
    };

    replay(restored).await;
    assert_eq!(
        tombstones(&booted),
        [None, None, None, at("10")],
        "the restore reaches B, its descendant C and its ancestor A, and leaves D"
    );
    assert_eq!(sql_tombstones().await, [None, None, None, Some(10)]);
    replay(deleted_again).await;
    assert_eq!(
        tombstones(&booted),
        [at("50"), at("50"), at("50"), at("10")],
        "the delete reaches A's subtree"
    );
    assert_eq!(
        sql_tombstones().await,
        [Some(50), Some(50), Some(50), Some(10)]
    );

    let purge = OpPayload::PurgeBlock(PurgeBlockPayload {
        block_id: BlockId::from_trusted(A),
        space_id: None,
        descendants: Vec::new(),
        page_id: None,
    });
    let purged = apply_at(purge, 60).await;
    replay(purged).await;
    assert_eq!(
        [A, B, C, D].map(|id| booted.registry.holds_block(id)),
        [false; 4],
        "no row names a space any more, and the purge still reaches the doc"
    );
}
