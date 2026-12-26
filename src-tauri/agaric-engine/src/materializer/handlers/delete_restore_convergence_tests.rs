//! `DeleteBlock` and `RestoreBlock` on a parent of a multi-level subtree,
//! through `apply_op_tx` and the engine: the delete takes the whole cohort
//! under one `deleted_at`, the restore brings the same cohort back.
//!
//! Each arm also asserts that `sql_only_fallback::count()` did not move, so a
//! block that missed the engine cannot pass for one that reached it. That
//! counter is process-global: see `crate::loro::shared`'s module docs (#3983).

use crate::loro::doc_key::doc_of;
use agaric_core::ulid::BlockId;
use agaric_store::op::{CreateBlockPayload, DeleteBlockPayload, OpPayload, RestoreBlockPayload};
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const SPACE_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const PAGE_ID: &str = "01HZ0000000000000000DELP01";
const PARENT_ID: &str = "01HZ0000000000000000DELPAR";
const CHILD_ID: &str = "01HZ0000000000000000DELCHD";
const TAG_ID: &str = "01HZ0000000000000000DELTAG";
const GRANDCHILD_ID: &str = "01HZ0000000000000000DELGCH";
const DEVICE_ID: &str = "device-delete-restore-convergence";

/// Structural soft-delete snapshot: `(block_id, deleted_at IS NULL)` for the
/// three subtree blocks, ordered by id for a stable, arm-to-arm comparable
/// shape. We compare the NULL-ness (tombstoned vs live), not the raw
/// `deleted_at` integer, since the two arms stamp different timestamps.
type DeleteShapeRow = (String, bool);

async fn snapshot_delete_shape(pool: &SqlitePool) -> Vec<DeleteShapeRow> {
    sqlx::query_as(
        "SELECT id, deleted_at IS NULL FROM blocks \
         WHERE id IN (?, ?, ?) ORDER BY id",
    )
    .bind(PARENT_ID)
    .bind(CHILD_ID)
    .bind(GRANDCHILD_ID)
    .fetch_all(pool)
    .await
    .expect("snapshot delete shape")
}

/// Distinct non-null `deleted_at` values across the three subtree blocks.
/// Used to assert cohort identity WITHIN an arm: after a cascade delete all
/// three share ONE timestamp; after restore the set is empty (all NULL).
async fn distinct_deleted_at(pool: &SqlitePool) -> Vec<i64> {
    sqlx::query_scalar(
        "SELECT DISTINCT deleted_at FROM blocks \
         WHERE id IN (?, ?, ?) AND deleted_at IS NOT NULL ORDER BY deleted_at",
    )
    .bind(PARENT_ID)
    .bind(CHILD_ID)
    .bind(GRANDCHILD_ID)
    .fetch_all(pool)
    .await
    .expect("distinct deleted_at")
}

/// Drive a CreateBlock op through the real `apply_op_tx` pipeline so the
/// Loro engine has the node (precondition for the engine-arm DeleteBlock /
/// RestoreBlock to resolve a space and route through `apply_*_via_loro`).
/// #2250 test helper: seed a block directly into the engine tree for
/// `space_id`, bypassing the op/create pipeline — used to place a page that
/// cannot engine-apply through a create op (no space at create time) so its
/// descendants' creates/deletes/restores take the engine path.
fn seed_block_into_engine(
    state: &crate::loro::shared::LoroState,
    space_id: &str,
    block_id: &str,
    block_type: &str,
    parent: Option<&str>,
    position: i64,
) {
    let space = agaric_store::space::SpaceId::from_trusted(space_id);
    let mut guard = state
        .registry
        .for_doc(&doc_of(&space), DEVICE_ID)
        .expect("for_doc (seed into engine)");
    guard
        .engine_mut()
        .apply_create_block(block_id, block_type, "", parent, position)
        .expect("seed apply_create_block into engine");
    drop(guard);
}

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

/// Engine arm: install the Loro engine, seed the subtree through the real
/// pipeline, drive DeleteBlock(parent) then RestoreBlock(parent), snapshot
/// the soft-delete shape after each. Returns
/// `(after_delete_shape, after_delete_distinct, after_restore_shape,
/// after_restore_distinct)`.
///
/// Asserts `sql_only_fallback::count()` did NOT move across the two ops —
/// proving the engine path actually ran.
async fn run_engine_arm() -> (Vec<DeleteShapeRow>, Vec<i64>, Vec<DeleteShapeRow>, Vec<i64>) {
    let dir = TempDir::new().expect("tempdir");
    let pool = init_pool(&dir.path().join("engine_arm.db"))
        .await
        .expect("init_pool");

    // The `space` block + its `spaces` registry row must exist before
    // `blocks.space_id` (FK → spaces(id)) can be stamped below.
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
    // Seed the whole subtree through the engine so every block resolves to
    // SPACE_ID and the Delete / Restore ops take the via_loro arm.
    //
    // `resolve_block_space` resolves a content block's space via its OWN
    // `space_id`, falling back to its owning page's `space_id` through
    // `blocks.page_id`. The create projection does NOT stamp these
    // (production does it post-commit via the deferred SetBlockPageId /
    // space-propagation tasks, which this op-log-only seed skips), so each
    // CreateBlock would resolve `None` and silently route through the
    // sql_only fallback — leaving the block ABSENT from the engine tree and
    // making the later engine DeleteBlock fail with "block not found".
    // We therefore stamp `page_id` + `space_id` on each block immediately
    // after its create so the NEXT child's create (and the eventual
    // Delete/Restore) resolve a space and take the via_loro arm.
    create_via_loro(&pool, &state, PAGE_ID, "page", None, 0).await;
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(PAGE_ID)
        .execute(&pool)
        .await
        .expect("stamp page space");
    // The brand-new page create above legitimately fell back to
    // SQL-only (no space at create time), so the page is ABSENT from the
    // engine. Seed it directly so the child creates and the Delete/Restore
    // ops below genuinely take the engine path (a parent-absent create/delete
    // now falls back rather than corrupting the engine tree).
    seed_block_into_engine(&state, SPACE_ID, PAGE_ID, "page", None, 0);

    for (id, parent) in [
        (PARENT_ID, PAGE_ID),
        (CHILD_ID, PARENT_ID),
        (GRANDCHILD_ID, CHILD_ID),
    ] {
        create_via_loro(&pool, &state, id, "content", Some(parent), 0).await;
        // The op-log-only create seed leaves `blocks.parent_id` NULL (the
        // engine tracks parentage in its Loro tree; the SQL `parent_id`
        // column is reconciled post-commit). Both the cascade CTE and the
        // restore-via-loro space resolver (which reads `parent_id` to find
        // a non-tombstoned anchor) need the SQL chain, so stamp it here
        // alongside page_id/space_id.
        sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ?, space_id = ? WHERE id = ?")
            .bind(parent)
            .bind(PAGE_ID)
            .bind(SPACE_ID)
            .bind(id)
            .execute(&pool)
            .await
            .expect("stamp child parent/space");
    }

    // Count fallbacks BEFORE the two ops; assert no delta after.
    let fallback_before = super::sql_only_fallback::count();

    // --- DeleteBlock(parent) through the real pipeline ---
    let delete = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(PARENT_ID),
    });
    let delete_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, delete)
        .await
        .expect("append delete");
    let mut tx = pool.begin().await.expect("begin delete");
    super::apply_op_tx(&mut tx, &delete_record, None, &state)
        .await
        .expect("apply delete");
    tx.commit().await.expect("commit delete");

    let after_delete_shape = snapshot_delete_shape(&pool).await;
    let after_delete_distinct = distinct_deleted_at(&pool).await;
    // Localize the no-fallback invariant to the DELETE op specifically,
    // so a future regression points at the right arm rather than the
    // aggregate count at the end.
    let fallback_mid = super::sql_only_fallback::count();
    assert_eq!(
        fallback_mid - fallback_before,
        0,
        "DELETE arm must NOT take the sql_only fallback (count delta must be 0); \
         it silently degraded to apply_delete_block_sql_only"
    );

    // --- RestoreBlock(parent) through the real pipeline ---
    // `deleted_at_ref` is sourced from the delete op's `created_at` — the
    // exact value the cascade stamped (mirrors production wiring, where the
    // restore op carries the originating delete's timestamp).
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(PARENT_ID),
        deleted_at_ref: delete_record.created_at,
    });
    let restore_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, restore)
        .await
        .expect("append restore");
    let mut tx = pool.begin().await.expect("begin restore");
    super::apply_op_tx(&mut tx, &restore_record, None, &state)
        .await
        .expect("apply restore");
    tx.commit().await.expect("commit restore");

    let after_restore_shape = snapshot_delete_shape(&pool).await;
    let after_restore_distinct = distinct_deleted_at(&pool).await;

    // The engine path must have run for BOTH ops — no SQL-only
    // fallback. If this delta is nonzero, the engine arm silently degraded to
    // the fallback and the conformance comparison below would be vacuously
    // "identical" (both arms ran the same fallback).
    let fallback_after = super::sql_only_fallback::count();
    assert_eq!(
        fallback_after - fallback_before,
        0,
        "engine arm must NOT take the sql_only fallback (count delta must be 0); \
         Delete/Restore silently degraded to the fallback path"
    );

    (
        after_delete_shape,
        after_delete_distinct,
        after_restore_shape,
        after_restore_distinct,
    )
}

#[tokio::test]
async fn a_delete_takes_the_whole_subtree_and_a_restore_brings_it_back() {
    let (eng_del_shape, eng_del_distinct, eng_res_shape, eng_res_distinct) = run_engine_arm().await;

    let all_deleted: Vec<DeleteShapeRow> = vec![
        (CHILD_ID.to_string(), false),
        (PARENT_ID.to_string(), false),
        (GRANDCHILD_ID.to_string(), false),
    ];
    // (ids sort lexicographically: ...DELCHD < ...DELGCH < ...DELPAR)
    let mut expected_deleted = all_deleted;
    expected_deleted.sort();
    assert_eq!(
        eng_del_shape, expected_deleted,
        "DeleteBlock(parent) must cascade-soft-delete the entire subtree; \
         got {eng_del_shape:?}"
    );

    assert_eq!(
        eng_del_distinct.len(),
        1,
        "engine cascade must stamp ONE uniform deleted_at across the cohort; \
         got {eng_del_distinct:?}"
    );
    let mut expected_restored: Vec<DeleteShapeRow> = vec![
        (CHILD_ID.to_string(), true),
        (GRANDCHILD_ID.to_string(), true),
        (PARENT_ID.to_string(), true),
    ];
    expected_restored.sort();
    assert_eq!(
        eng_res_shape, expected_restored,
        "RestoreBlock(parent) must clear the soft-delete across the entire cohort; \
         got {eng_res_shape:?}"
    );
    assert!(
        eng_res_distinct.is_empty(),
        "RestoreBlock must leave NO non-null deleted_at in the subtree; \
         got {eng_res_distinct:?}"
    );
}

// ---------------------------------------------------------------------------
// Live-orphan regression: delete child → delete parent → restore child.
//
// The reachable bug: deleting the CHILD first makes it a trash root; the later
// DeleteBlock(parent) cascade SKIPS the already-deleted child (it only stamps
// rows that are still live). Restoring the CHILD then cleared `deleted_at`
// downward only, leaving the child LIVE under a still-tombstoned, invisible
// PARENT — absent from both the tree (`list_children` filters
// `deleted_at IS NULL`) and trash. The fix restores the contiguous soft-deleted
// ancestor chain UPWARD, so the child reattaches to a LIVE parent.
// ---------------------------------------------------------------------------

/// `(block_id, deleted_at IS NULL)` for parent + child, ordered by id. Used by
/// the orphan scenario to assert both reconnect as LIVE after restore.
async fn snapshot_parent_child_shape(pool: &SqlitePool) -> Vec<DeleteShapeRow> {
    sqlx::query_as(
        "SELECT id, deleted_at IS NULL FROM blocks \
         WHERE id IN (?, ?) ORDER BY id",
    )
    .bind(PARENT_ID)
    .bind(CHILD_ID)
    .fetch_all(pool)
    .await
    .expect("snapshot parent/child shape")
}

/// Engine arm for the orphan scenario. Seeds parent → child through the
/// real pipeline, then drives DeleteBlock(child), DeleteBlock(parent),
/// RestoreBlock(child) through the FOREGROUND `apply_op_tx` engine path.
/// Returns the parent/child soft-delete shape after the final restore + asserts
/// the engine path ran (no sql_only fallback delta).
async fn run_orphan_engine_arm() -> Vec<DeleteShapeRow> {
    let dir = TempDir::new().expect("tempdir");
    let pool = init_pool(&dir.path().join("orphan_engine.db"))
        .await
        .expect("init_pool");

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

    create_via_loro(&pool, &state, PAGE_ID, "page", None, 0).await;
    sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(SPACE_ID)
        .bind(PAGE_ID)
        .execute(&pool)
        .await
        .expect("stamp page space");
    // The tag of the page is swept off the deleted parent, and has to come
    // back with it: the re-inherit starts at the restored ancestor.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'tag', 'page-tag', NULL, 0, NULL, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("seed tag block");
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(PAGE_ID)
        .bind(TAG_ID)
        .execute(&pool)
        .await
        .expect("tag the page");

    for (id, parent) in [(PARENT_ID, PAGE_ID), (CHILD_ID, PARENT_ID)] {
        create_via_loro(&pool, &state, id, "content", Some(parent), 0).await;
        sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ?, space_id = ? WHERE id = ?")
            .bind(parent)
            .bind(PAGE_ID)
            .bind(SPACE_ID)
            .bind(id)
            .execute(&pool)
            .await
            .expect("stamp child parent/space");
    }

    let fallback_before = super::sql_only_fallback::count();

    // 1) DeleteBlock(child) — child becomes a trash root.
    let del_child = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(CHILD_ID),
    });
    let del_child_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, del_child)
        .await
        .expect("append delete child");
    let mut tx = pool.begin().await.expect("begin delete child");
    super::apply_op_tx(&mut tx, &del_child_record, None, &state)
        .await
        .expect("apply delete child");
    tx.commit().await.expect("commit delete child");

    // 2) DeleteBlock(parent) — cascade SKIPS the already-deleted child, so the
    //    child keeps its OWN earlier `deleted_at` (a separate cohort) and the
    //    parent gets a new one.
    let del_parent = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(PARENT_ID),
    });
    let del_parent_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, del_parent)
        .await
        .expect("append delete parent");
    let mut tx = pool.begin().await.expect("begin delete parent");
    super::apply_op_tx(&mut tx, &del_parent_record, None, &state)
        .await
        .expect("apply delete parent");
    tx.commit().await.expect("commit delete parent");

    // Both DELETE ops must run the engine path (no fallback).
    let fallback_after_deletes = super::sql_only_fallback::count();
    assert_eq!(
        fallback_after_deletes - fallback_before,
        0,
        "both DeleteBlock ops must run the engine path (no sql_only fallback); \
         delete silently degraded to apply_delete_block_sql_only"
    );

    // 3) RestoreBlock(child) — must restore the child AND its tombstoned
    //    ancestor chain (the parent) so the child reattaches to a LIVE parent.
    //    `deleted_at_ref` carries the CHILD's own delete cohort timestamp.
    let restore = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(CHILD_ID),
        deleted_at_ref: del_child_record.created_at,
    });
    let restore_record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, restore)
        .await
        .expect("append restore child");
    let mut tx = pool.begin().await.expect("begin restore child");
    super::apply_op_tx(&mut tx, &restore_record, None, &state)
        .await
        .expect("apply restore child");
    tx.commit().await.expect("commit restore child");

    assert_eq!(
        super::sql_only_fallback::count(),
        fallback_before,
        "the restore must run the engine path too"
    );
    let inherited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?",
    )
    .bind(PARENT_ID)
    .bind(TAG_ID)
    .fetch_one(&pool)
    .await
    .expect("count inherited");
    assert_eq!(
        inherited, 1,
        "the restored parent inherits the page's tag again"
    );

    snapshot_parent_child_shape(&pool).await
}

/// Restoring a child whose parent was deleted AFTER it must reconnect
/// the child to a LIVE parent — restoring the soft-deleted ancestor chain
/// upward. Without the upward restore
/// the child becomes a live orphan under a tombstoned parent, absent from both
/// the tree and trash.
#[tokio::test]
async fn restore_child_under_deleted_parent_restores_ancestor_chain() {
    let engine_shape = run_orphan_engine_arm().await;

    // ids sort lexicographically: ...DELCHD < ...DELPAR.
    let expected: Vec<DeleteShapeRow> = vec![
        (CHILD_ID.to_string(), true),  // child LIVE
        (PARENT_ID.to_string(), true), // parent LIVE (ancestor chain restored)
    ];

    assert_eq!(
        engine_shape, expected,
        "engine arm: restoring the child must restore its deleted PARENT too \
         (no live orphan); got {engine_shape:?}"
    );
}
