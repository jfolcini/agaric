//! `AddTag` then `RemoveTag` on a parent, through `apply_op_tx` and the engine:
//! the parent's `block_tags` row, and the row its child inherits, come and go.
//!
//! The arm also asserts that `sql_only_fallback::count()` did not move, so a
//! block that missed the engine cannot pass for one that reached it. That
//! counter is process-global: see `crate::loro::shared`'s module docs (#3983).

use agaric_core::ulid::BlockId;
use agaric_store::op::{AddTagPayload, CreateBlockPayload, OpPayload, RemoveTagPayload};
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const SPACE_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const PAGE_ID: &str = "01HZ0000000000000000TAGP01";
const PARENT_ID: &str = "01HZ0000000000000000TAGPAR";
const CHILD_ID: &str = "01HZ0000000000000000TAGCHD";
const TAG_ID: &str = "01HZ0000000000000000TAGTAG";
const DEVICE_ID: &str = "device-tag-convergence";

/// One row of `block_tags`. Ordered SELECT → `Vec` for a stable,
/// arm-to-arm comparable snapshot.
type TagRow = (String, String);
/// One row of `block_tag_inherited` (block_id, tag_id, inherited_from).
type InheritedRow = (String, String, String);

async fn snapshot_block_tags(pool: &SqlitePool) -> Vec<TagRow> {
    sqlx::query_as("SELECT block_id, tag_id FROM block_tags ORDER BY block_id, tag_id")
        .fetch_all(pool)
        .await
        .expect("snapshot block_tags")
}

async fn snapshot_inherited(pool: &SqlitePool) -> Vec<InheritedRow> {
    sqlx::query_as(
        "SELECT block_id, tag_id, inherited_from FROM block_tag_inherited \
         ORDER BY block_id, tag_id, inherited_from",
    )
    .fetch_all(pool)
    .await
    .expect("snapshot block_tag_inherited")
}

/// Drive a CreateBlock op through the real `apply_op_tx` pipeline so the
/// Loro engine has the node (precondition for the engine-arm AddTag /
/// RemoveTag to resolve a space and route through `apply_*_via_loro`).
async fn create_via_loro(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
    block_id: &str,
    block_type: &str,
    parent: Option<&str>,
    position: i64,
) {
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(block_id),
        block_type: block_type.into(),
        parent_id: parent.map(BlockId::from_trusted),
        position: Some(position),
        index: None,
        content: "seed".into(),
        space_id: None,
    });
    let record = agaric_store::op_log::append_local_op(pool, DEVICE_ID, payload)
        .await
        .expect("append create");
    let mut tx = pool.begin().await.expect("begin create");
    super::apply_op_tx(&mut tx, &record, None, state)
        .await
        .expect("apply create");
    tx.commit().await.expect("commit create");
}

/// Engine arm: install the Loro engine, seed the hierarchy through the
/// real pipeline, drive AddTag(parent) then RemoveTag(parent), snapshot
/// `block_tags` + `block_tag_inherited` after each. Returns
/// `(after_add_tags, after_add_inherited, after_remove_tags,
/// after_remove_inherited)`.
///
/// Asserts `sql_only_fallback::count()` did NOT move across the two tag
/// ops — proving the engine path actually ran.
async fn run_engine_arm() -> (
    Vec<TagRow>,
    Vec<InheritedRow>,
    Vec<TagRow>,
    Vec<InheritedRow>,
) {
    let dir = TempDir::new().expect("tempdir");
    let pool = init_pool(&dir.path().join("engine_arm.db"))
        .await
        .expect("init_pool");

    // The `space` block + its `spaces` registry row must exist
    // before `blocks.space_id` (FK → spaces(id)) can be stamped below.
    // Seed it in SQL only — mirrors `engine_path_tests::fresh_pool_with_page`.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("seed space block");
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE_ID)
        .execute(&pool)
        .await
        .expect("register space");

    let state = crate::loro::shared::LoroState::new();
    // Seed the whole hierarchy through the engine so every block resolves
    // to SPACE_ID and the AddTag / RemoveTag ops take the via_loro arm.
    create_via_loro(&pool, &state, PAGE_ID, "page", None, 0).await;
    create_via_loro(&pool, &state, PARENT_ID, "content", Some(PAGE_ID), 0).await;
    create_via_loro(&pool, &state, CHILD_ID, "content", Some(PARENT_ID), 0).await;
    create_via_loro(&pool, &state, TAG_ID, "tag", Some(PAGE_ID), 1).await;

    // Production fills `blocks.page_id` / `space_id` via background rebuild /
    // the deferred SetBlockPageId task, which this op-log-only seed skips.
    // `resolve_block_space` reads `blocks.space_id` directly, so set
    // it inline for every seeded block; without it AddTag falls back.
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id IN (?, ?, ?)")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(PARENT_ID)
        .bind(CHILD_ID)
        .bind(TAG_ID)
        .execute(&pool)
        .await
        .expect("set page_id/space_id");

    // Count fallbacks BEFORE the two tag ops; assert no delta after.
    let fallback_before = super::sql_only_fallback::count();

    // --- AddTag(parent) through the real pipeline ---
    let add = OpPayload::AddTag(AddTagPayload {
        block_id: BlockId::from_trusted(PARENT_ID),
        tag_id: BlockId::from_trusted(TAG_ID),
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, add)
        .await
        .expect("append add");
    let mut tx = pool.begin().await.expect("begin add");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply add");
    tx.commit().await.expect("commit add");

    let after_add_tags = snapshot_block_tags(&pool).await;
    let after_add_inherited = snapshot_inherited(&pool).await;

    // --- RemoveTag(parent) through the real pipeline ---
    let remove = OpPayload::RemoveTag(RemoveTagPayload {
        block_id: BlockId::from_trusted(PARENT_ID),
        tag_id: BlockId::from_trusted(TAG_ID),
    });
    let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, remove)
        .await
        .expect("append remove");
    let mut tx = pool.begin().await.expect("begin remove");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply remove");
    tx.commit().await.expect("commit remove");

    let after_remove_tags = snapshot_block_tags(&pool).await;
    let after_remove_inherited = snapshot_inherited(&pool).await;

    // The engine path must have run for BOTH tag ops — no SQL-only
    // fallback. If this delta is nonzero, the engine arm silently degraded
    // to the fallback and the conformance comparison below would be
    // vacuously "identical" (both arms ran the same fallback).
    let fallback_after = super::sql_only_fallback::count();
    assert_eq!(
        fallback_after - fallback_before,
        0,
        "engine arm must NOT take the sql_only fallback (count delta must be 0); \
         AddTag/RemoveTag silently degraded to the fallback path"
    );

    (
        after_add_tags,
        after_add_inherited,
        after_remove_tags,
        after_remove_inherited,
    )
}

#[tokio::test]
async fn a_tag_on_a_parent_reaches_its_child_and_leaves_with_it() {
    let (eng_add_tags, eng_add_inh, eng_rm_tags, eng_rm_inh) = run_engine_arm().await;

    assert_eq!(
        eng_add_tags,
        vec![(PARENT_ID.to_string(), TAG_ID.to_string())],
        "engine arm must hold exactly the direct parent tag after AddTag"
    );
    assert_eq!(
        eng_add_inh,
        vec![(
            CHILD_ID.to_string(),
            TAG_ID.to_string(),
            PARENT_ID.to_string()
        )],
        "AddTag(parent) must propagate an inherited row to the child"
    );

    assert!(
        eng_rm_tags.is_empty() && eng_rm_inh.is_empty(),
        "RemoveTag must clear both the direct and inherited rows; \
         tags={eng_rm_tags:?} inherited={eng_rm_inh:?}"
    );
}
