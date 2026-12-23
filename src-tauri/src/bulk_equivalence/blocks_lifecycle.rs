//! Batch-vs-fold equivalence for the block lifecycle bulk paths.
//!
//! * [`delete_blocks_by_ids_inner`] vs a loop of [`delete_block_inner`]: a
//!   genuine fork. The bulk path stamps the UNION of its per-root cohorts in
//!   one `write_cohort_deleted_at_json` call instead of routing each root
//!   through the apply projection, a documented, permanent exception.
//! * [`restore_blocks_by_ids_inner`] and [`purge_blocks_by_ids_inner`] vs a
//!   loop of their single-id siblings, which are the same body run with one
//!   id. These pin that N roots in one transaction leave what N one-root runs
//!   leave, across two delete cohorts.
//!
//! The tests after the scenarios are not oracles. The #3834/#3856 pair asserts
//! an ABSOLUTE invariant (the per-space Loro engine agrees with SQL about the
//! whole restored subtree — ancestor chain, seed and descendant cohort — after
//! a local restore): that divergence lives in the LoroDoc, and this harness
//! snapshots SQL + op_log. They live here for the fixture, which is the one
//! that seeds every block into the engine.

use std::sync::Arc;

use agaric_core::error::AppError;
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_engine::loro::shared::LoroState;
use agaric_store::op::{PropertyList, PropertyListItem, PropertyValueFields};
use agaric_store::space::SpaceId;
use sqlx::SqlitePool;

use super::{ARM_DEVICE, ArmEnv, Normalisation, assert_batch_equals_fold};
use crate::commands::blocks::crud::{
    delete_block_inner, delete_blocks_by_ids_inner, edit_block_inner, purge_block_inner,
    purge_blocks_by_ids_inner, restore_block_inner, restore_blocks_by_ids_inner,
};
use crate::commands::set_property_list_inner;

// ---------------------------------------------------------------------------
// Fixture ids
// ---------------------------------------------------------------------------

/// Expand a short label into a 26-char `[0-9A-Z]` id (the ULID shape the
/// `BlockId` contract and the `[[link]]` tokeniser expect), by left-padding
/// with `'0'`. Same trick the conformance runner uses for its seed labels.
pub(super) fn id(label: &str) -> String {
    format!("{label:0>26}")
}

const SPACE: &str = "SPACE";
pub(super) const PAGE: &str = "PAGE";
/// Roots handed to the bulk call. `R1` is a 3-level subtree, `R2` a 2-level
/// one — different depths so a cascade that truncates at one depth is visible.
const R1: &str = "R1";
const R1C1: &str = "R1C1";
const R1C1G1: &str = "R1C1G1";
const R1C2: &str = "R1C2";
const R2: &str = "R2";
const R2C1: &str = "R2C1";
/// Never named in any call — a CONTROL. If the bulk path over-reaches (a
/// cascade seeded too broadly), this row moves and the oracle says so.
const R3: &str = "R3";

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

/// Register the test space (`blocks` row + `spaces` registry row).
///
/// The space block carries `space_id = NULL` — membership is itself, and a
/// self-referencing `space_id` would violate the FK at insert time. The
/// `blocks` row must precede the `spaces` row (`spaces.id REFERENCES
/// blocks(id)`).
pub(super) async fn seed_space_row(pool: &SqlitePool) {
    let space = id(SPACE);
    // dynamic-sql: test-only oracle fixture seed (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', 'TestSpace', NULL, 1, ?)",
    )
    .bind(&space)
    .bind(&space)
    .execute(pool)
    .await
    .expect("seed space block");
    // dynamic-sql: test-only oracle fixture seed (not a production query path)
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(&space)
        .execute(pool)
        .await
        .expect("register space");
}

/// Insert one block into BOTH SQL and the arm's per-space Loro engine.
///
/// Seeding the engine is load-bearing, not decoration: `apply_delete_block`
/// and `apply_restore_block` route through the engine only when the target
/// block EXISTS in the resolved space's tree. A SQL-only fixture would make
/// every op record an `EngineMissingTarget` fallback, and the harness's
/// zero-fallback guard would (correctly) fail the scenario as false-green.
pub(super) async fn seed_block(
    pool: &SqlitePool,
    state: &LoroState,
    label: &str,
    block_type: &str,
    parent: Option<&str>,
    position: i64,
) {
    let block_id = id(label);
    let parent_id = parent.map(id);
    let space = SpaceId::from_trusted(&id(SPACE));
    {
        let mut guard = state
            .registry
            .for_space(&space, ARM_DEVICE)
            .expect("for_space (fixture seed)");
        guard
            .engine_mut()
            .apply_create_block(&block_id, block_type, label, parent_id.as_deref(), position)
            .expect("seed block into engine");
    }
    // `page_id` points at PAGE for every content block (PAGE itself pages to
    // itself) and `space_id` at SPACE, so `resolve_block_space` succeeds
    // in-line without waiting on the deferred `SetBlockPageId` background task.
    let page_id = if block_type == "page" {
        block_id.clone()
    } else {
        id(PAGE)
    };
    let space_id = id(SPACE);
    // dynamic-sql: test-only oracle fixture seed (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&block_id)
    .bind(block_type)
    .bind(label)
    .bind(&parent_id)
    .bind(position)
    .bind(&page_id)
    .bind(&space_id)
    .execute(pool)
    .await
    .expect("seed block row");
}

/// The shared tree both arms start from:
///
/// ```text
/// PAGE
///  ├─ R1 ─ R1C1 ─ R1C1G1
///  │    └─ R1C2
///  ├─ R2 ─ R2C1
///  └─ R3                (control — never named in any call)
/// ```
///
/// Links: `R1C1` → `R3`, `R2C1` → `R1C2` as a block ref, `R3` → `R1` and
/// `PAGE`. List values: on `R1C1` and `R3`. Each kind sits both under a root
/// the scenarios name and on the control.
async fn seed_tree(env: Arc<ArmEnv>) {
    let state = env.materializer.loro_state();
    seed_space_row(&env.pool).await;
    seed_block(&env.pool, state, PAGE, "page", None, 1).await;
    seed_block(&env.pool, state, R1, "content", Some(PAGE), 1).await;
    seed_block(&env.pool, state, R1C1, "content", Some(R1), 1).await;
    seed_block(&env.pool, state, R1C1G1, "content", Some(R1C1), 1).await;
    seed_block(&env.pool, state, R1C2, "content", Some(R1), 2).await;
    seed_block(&env.pool, state, R2, "content", Some(PAGE), 2).await;
    seed_block(&env.pool, state, R2C1, "content", Some(R2), 1).await;
    seed_block(&env.pool, state, R3, "content", Some(PAGE), 3).await;

    // Through the commands, so `block_links` and `value_list` hold what
    // production writes for them.
    for (label, content) in [
        (R1C1, format!("see [[{}]]", id(R3))),
        (R2C1, format!("see (({}))", id(R1C2))),
        (R3, format!("see [[{}]] and [[{}]]", id(R1), id(PAGE))),
    ] {
        edit_block_inner(
            &env.pool,
            ARM_DEVICE,
            &env.materializer,
            BlockId::from_trusted(&id(label)),
            content,
        )
        .await
        .expect("seed a link");
    }
    for (label, items) in [(R1C1, ["a", "b"]), (R3, ["c", "d"])] {
        let list = PropertyList(
            items
                .map(|item| PropertyListItem::Text(item.into()))
                .to_vec(),
        );
        set_property_list_inner(
            &env.pool,
            ARM_DEVICE,
            &env.materializer,
            ActiveBlockId::from(id(label)),
            "cssclasses".into(),
            PropertyValueFields {
                value_list: Some(list),
                ..Default::default()
            },
        )
        .await
        .expect("seed a list value");
    }
    env.settle().await;

    // An oracle over link tables the seed left empty compares nothing.
    // dynamic-sql: test-only oracle readback (not a production query path)
    let links: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT source_id, target_id, kind FROM block_links ORDER BY source_id, target_id",
    )
    .fetch_all(&env.pool)
    .await
    .expect("read the seeded links");
    let mut expected = [
        (R1C1, R3, "page_link"),
        (R2C1, R1C2, "block_ref"),
        (R3, R1, "page_link"),
        (R3, PAGE, "page_link"),
    ]
    .map(|(source, target, kind)| (id(source), id(target), kind.to_owned()));
    expected.sort();
    assert_eq!(links, expected, "the seed's links, as indexed");
}

/// Read a block's current `deleted_at` (the `deleted_at_ref` the single-row
/// restore path demands as its optimistic-concurrency guard).
async fn deleted_at_of(pool: &SqlitePool, label: &str) -> i64 {
    // dynamic-sql: test-only oracle readback (not a production query path)
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(id(label))
        .fetch_one(pool)
        .await
        .expect("read deleted_at")
        .expect("block must be soft-deleted at this point")
}

fn block_ids(labels: &[&str]) -> Vec<BlockId> {
    labels
        .iter()
        .map(|l| BlockId::from_trusted(&id(l)))
        .collect()
}

// ---------------------------------------------------------------------------
// Scenario 1 — delete
// ---------------------------------------------------------------------------

/// **Fork #1.** `delete_blocks_by_ids_inner([R1, R2])` must leave exactly the
/// state `delete_block_inner(R1); delete_block_inner(R2)` leaves.
///
/// The bulk path builds ONE combined cascade over the union of both roots'
/// pre-captured cohorts; the fold runs the shared `project_delete_block_to_sql`
/// projection twice. The #2325/#2250 comment says the two are equivalent —
/// this is the test that makes that claim falsifiable.
#[tokio::test]
async fn delete_blocks_by_ids_matches_per_block_fold() {
    let roots = [R1, R2];
    assert_batch_equals_fold(
        "delete_blocks_by_ids",
        &Normalisation::default(),
        |env| Box::pin(seed_tree(env)),
        move |env| {
            Box::pin(async move {
                let n = delete_blocks_by_ids_inner(
                    &env.pool,
                    ARM_DEVICE,
                    &env.materializer,
                    block_ids(&roots),
                )
                .await
                .expect("bulk delete")
                .deleted_count;
                vec![format!("rows_soft_deleted={n}")]
            })
        },
        move |env| {
            Box::pin(async move {
                let mut total: u64 = 0;
                for root in roots {
                    total += delete_block_inner(
                        &env.pool,
                        ARM_DEVICE,
                        &env.materializer,
                        BlockId::from_trusted(&id(root)),
                    )
                    .await
                    .expect("single delete")
                    .descendants_affected;
                }
                // The bulk path returns the number of `blocks` rows whose
                // `deleted_at` flipped; the fold's per-call
                // `descendants_affected` counts the same rows (the cohort
                // INCLUDES the seed). Summing is the honest comparison, and it
                // is a real assertion: a bulk cascade that stopped short would
                // report a smaller total than the fold.
                vec![format!("rows_soft_deleted={total}")]
            })
        },
    )
    .await;
}

// ---------------------------------------------------------------------------
// Scenario 2 — restore
// ---------------------------------------------------------------------------

/// Seed the tree, then soft-delete R1 and R2 as two SEPARATE delete operations
/// (two distinct `next_delete_ms` cohorts) so the restore under test has to get
/// per-root cohort identity right rather than trivially clearing everything.
async fn seed_tree_with_two_delete_cohorts(env: Arc<ArmEnv>) {
    seed_tree(Arc::clone(&env)).await;
    for root in [R1, R2] {
        delete_block_inner(
            &env.pool,
            ARM_DEVICE,
            &env.materializer,
            BlockId::from_trusted(&id(root)),
        )
        .await
        .expect("fixture soft-delete");
    }
    env.settle().await;
}

/// `restore_blocks_by_ids_inner([R1, R2])` vs
/// `restore_block_inner(R1, ref1); restore_block_inner(R2, ref2)`. The two
/// roots were trashed in two DIFFERENT delete operations, so a batch that keyed
/// a root's restore on the other root's timestamp diverges here.
#[tokio::test]
async fn restore_blocks_by_ids_matches_per_block_fold() {
    let roots = [R1, R2];
    assert_batch_equals_fold(
        "restore_blocks_by_ids",
        &Normalisation::default(),
        |env| Box::pin(seed_tree_with_two_delete_cohorts(env)),
        move |env| {
            Box::pin(async move {
                let resp = restore_blocks_by_ids_inner(
                    &env.pool,
                    ARM_DEVICE,
                    &env.materializer,
                    block_ids(&roots),
                )
                .await
                .expect("bulk restore");
                vec![format!("rows_restored={}", resp.affected_count)]
            })
        },
        move |env| {
            Box::pin(async move {
                let mut total: u64 = 0;
                for root in roots {
                    let deleted_at_ref = deleted_at_of(&env.pool, root).await;
                    total += restore_block_inner(
                        &env.pool,
                        ARM_DEVICE,
                        &env.materializer,
                        BlockId::from_trusted(&id(root)),
                        deleted_at_ref,
                    )
                    .await
                    .expect("single restore")
                    .restored_count;
                }
                vec![format!("rows_restored={total}")]
            })
        },
    )
    .await;
}

// ---------------------------------------------------------------------------
// Scenario 3 — purge
// ---------------------------------------------------------------------------

/// Render a purge outcome into the compared surface, a refusal included, so
/// a refusal on one arm against a success on the other shows as a divergence.
fn purge_outcome(count: Result<u64, AppError>) -> String {
    match count {
        Ok(n) => format!("rows_purged={n}"),
        Err(e) => format!("rows_purged=ERR({:?})", e.kind()),
    }
}

/// `purge_blocks_by_ids_inner([R1, R2])` vs
/// `purge_block_inner(R1); purge_block_inner(R2)`: one multi-root cascade must
/// erase what two single-root cascades erase. The two roots are trashed in two
/// SEPARATE delete operations, so the fixture does not reward a batch that
/// assumed one cohort.
#[tokio::test]
async fn purge_blocks_by_ids_matches_per_block_fold() {
    let roots = [R1, R2];
    assert_batch_equals_fold(
        "purge_blocks_by_ids",
        &Normalisation::default(),
        |env| Box::pin(seed_tree_with_two_delete_cohorts(env)),
        move |env| {
            Box::pin(async move {
                vec![purge_outcome(
                    purge_blocks_by_ids_inner(
                        &env.pool,
                        ARM_DEVICE,
                        &env.materializer,
                        block_ids(&roots),
                    )
                    .await
                    .map(|r| r.affected_count),
                )]
            })
        },
        move |env| {
            Box::pin(async move {
                let mut total: u64 = 0;
                for root in roots {
                    match purge_block_inner(
                        &env.pool,
                        ARM_DEVICE,
                        &env.materializer,
                        BlockId::from_trusted(&id(root)),
                    )
                    .await
                    {
                        Ok(r) => total += r.purged_count,
                        Err(e) => return vec![purge_outcome(Err(e))],
                    }
                }
                vec![purge_outcome(Ok(total))]
            })
        },
    )
    .await;
}

/// Root of the pathological chain used by the depth-cap scenario below.
const DEEP: &str = "DEEP";
/// Chain length under [`DEEP`]. The recursive arm is bounded by
/// `d.depth < 100`, so a 105-link chain saturates it with room to spare —
/// same shape `block_descendants::cascade_depth_saturated_fires_on_pathological_chain`
/// uses.
const DEEP_CHAIN: usize = 105;

/// Seed the ordinary tree plus a `DEEP_CHAIN`-deep chain, then soft-delete the
/// chain's root so it is purgeable.
async fn seed_tree_with_a_saturating_chain(env: Arc<ArmEnv>) {
    seed_tree(Arc::clone(&env)).await;
    let state = env.materializer.loro_state();
    seed_block(&env.pool, state, DEEP, "content", Some(PAGE), 4).await;
    let mut parent = DEEP.to_owned();
    for i in 1..=DEEP_CHAIN {
        let label = format!("D{i}");
        seed_block(
            &env.pool,
            state,
            &label,
            "content",
            Some(parent.as_str()),
            1,
        )
        .await;
        parent = label;
    }
    delete_block_inner(
        &env.pool,
        ARM_DEVICE,
        &env.materializer,
        BlockId::from_trusted(&id(DEEP)),
    )
    .await
    .expect("fixture soft-delete of the deep chain");
    env.settle().await;
}

/// A hard delete is all-or-nothing: a subtree past the depth cap is refused
/// with `Validation`, before anything is written, instead of reaching the
/// cascade and dying on the deferred FK check as an unactionable `Database`
/// error.
#[tokio::test]
async fn purge_refuses_a_subtree_past_the_depth_cap() {
    let env = Arc::new(ArmEnv::new().await);
    seed_tree_with_a_saturating_chain(Arc::clone(&env)).await;

    let err = purge_block_inner(
        &env.pool,
        ARM_DEVICE,
        &env.materializer,
        BlockId::from_trusted(&id(DEEP)),
    )
    .await
    .expect_err("a saturating subtree must be refused");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "the depth refusal must be a Validation error, got {err:?}"
    );
    assert!(
        sql_deleted_at(&env.pool, DEEP).await.is_some(),
        "the refused purge must leave the trashed root in place"
    );
}

// ---------------------------------------------------------------------------
// The restored ancestor chain must reach the ENGINE, not just SQL
// ---------------------------------------------------------------------------
//
// These two are NOT batch-vs-fold scenarios, and deliberately so. The oracle
// cannot see this defect: both arms were EQUALLY wrong, so `batch ≡ fold` held
// while the CRDT diverged from SQL on both. What is asserted instead is an
// absolute invariant — after a LOCAL restore, the per-space Loro engine and
// SQL agree about the restored ancestor chain — driven once through each
// restore path. They live here rather than in `tests/command_integration/`
// because this module's fixture is the one that seeds every block into the
// per-space engine (see `seed_block`); a SQL-only fixture would make the
// engine assertions vacuous.

/// Both arms of the live-orphan shape #1884 fixed: delete the CHILD first,
/// THEN the PARENT (whose cascade skips the already-tombstoned child, so the
/// child becomes its own trash root under a still-tombstoned parent).
/// Restoring the child then has to walk UP and restore the parent chain.
async fn seed_tree_with_a_tombstoned_ancestor(env: Arc<ArmEnv>) {
    seed_tree(Arc::clone(&env)).await;
    for label in [R1C1, R1] {
        delete_block_inner(
            &env.pool,
            ARM_DEVICE,
            &env.materializer,
            BlockId::from_trusted(&id(label)),
        )
        .await
        .expect("fixture soft-delete");
    }
    env.settle().await;
}

/// This arm's per-space Loro engine's view of `label`: whether it is
/// tombstoned, and the raw `deleted_at` marker a reproject would be driven
/// from.
fn engine_deleted_state(env: &ArmEnv, label: &str) -> (bool, Option<String>) {
    let space = SpaceId::from_trusted(&id(SPACE));
    let state = env.materializer.loro_state();
    let mut guard = state
        .registry
        .for_space(&space, ARM_DEVICE)
        .expect("for_space (engine readback)");
    let engine = guard.engine_mut();
    let block_id = id(label);
    (
        engine.read_deleted(&block_id).expect("read_deleted"),
        engine.read_deleted_at(&block_id).expect("read_deleted_at"),
    )
}

/// SQL's view of `label`'s tombstone.
async fn sql_deleted_at(pool: &SqlitePool, label: &str) -> Option<i64> {
    // dynamic-sql: test-only oracle readback (not a production query path)
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(id(label))
        .fetch_one(pool)
        .await
        .expect("read deleted_at")
}

/// **The assertion #3834 / #3856 are about**, applied to ONE block of the
/// restored subtree.
///
/// `path` names the caller and `role` the block's position in the restore
/// (ancestor / seed / descendant) so a failure says which path regressed and
/// where.
///
/// Note what is NOT the point: the block being live in SQL. SQL was always
/// right — the cohort UPDATE and `restore_deleted_ancestor_chain` cleared it
/// in-tx, before and after either fix — so a test that stopped there would be
/// vacuous. It is asserted only as the precondition that makes the engine
/// assertions meaningful (with no SQL restore there would be no divergence to
/// detect).
async fn assert_member_converged(env: &ArmEnv, path: &str, role: &str, label: &str) {
    assert_eq!(
        sql_deleted_at(&env.pool, label).await,
        None,
        "precondition ({path}): the restore must clear {label} ({role}) in SQL",
    );

    // (a) THE CORE: the block is alive IN THE ENGINE, not just in SQL.
    //
    // #3834 (ancestor): nothing in either local command reached the engine for
    // the chain — the `apply_op` → `dispatch_restore_ancestors` arm the code
    // cited runs for a locally authored op only if boot replays it (the
    // snapshot pass moves the cursor past LOCAL ops), and by then the
    // chain is already live in SQL and the projection returns an empty chain).
    //
    // #3856 (seed + descendant cohort): `restore_block_inner` and
    // `restore_all_deleted_inner` performed NO engine work of their own at all —
    // they never route through `apply_op_projected` the way `delete_block_inner`
    // does — so after #3834 the ancestor came back in the CRDT while the seed
    // and its descendants stayed tombstoned: a tombstoned CHILD under a live
    // PARENT, the inverse of the live-orphan.
    let (engine_deleted, engine_deleted_at) = engine_deleted_state(env, label);
    assert!(
        !engine_deleted,
        "#3834/#3856 ({path}): restoring R1C1 must leave {label} ({role}) alive \
         IN THE ENGINE — a SQL-only restore leaves the block live in SQL and \
         tombstoned in the per-space CRDT",
    );
    assert!(
        engine_deleted_at.is_none(),
        "#3834/#3856 ({path}): the engine must report {label} ({role}) alive \
         (deleted_at None); got {engine_deleted_at:?}",
    );

    // (b) DEMONSTRATION, not independent evidence — labelled so because it
    // reads like a second check and is not one. A reproject driven by the
    // ENGINE's view must not re-delete the block in SQL; with a stale engine
    // tombstone this call re-stamps `deleted_at` on every reproject, which is
    // the self-perpetuating divergence and the user-visible symptom (a restored
    // subtree that silently reverts to deleted).
    //
    // But it CANNOT fail once (a) passes: it feeds (a)'s already-asserted
    // `None` back in, and `reproject_block_deleted_at_from_engine` only
    // re-deletes inside `if let Some(ts)`. (a) is strictly stronger. This is
    // kept because it spells out the consequence the assertion above is
    // guarding against, in the one place a reader will look for it — not
    // because it adds coverage. Do not count it as a second assertion, and do
    // not "strengthen" it by re-reading the engine: a fresh read of a value (a)
    // just proved is `None` is equally tautological.
    {
        let mut tx = env.pool.begin().await.expect("begin reproject");
        agaric_engine::loro::projection::reproject_block_deleted_at_from_engine(
            &mut tx,
            &BlockId::from_trusted(&id(label)),
            engine_deleted_at.as_deref(),
        )
        .await
        .expect("reproject from the engine");
        tx.commit().await.expect("commit reproject");
    }
    assert_eq!(
        sql_deleted_at(&env.pool, label).await,
        None,
        "#3834/#3856 GUARD ({path}): reprojecting {label} ({role}) from the \
         engine must NOT re-delete the restored block in SQL",
    );
}

/// The whole restored subtree must converge — asserted as ONE unit on every
/// restore path, deliberately.
///
/// The three roles failed independently and were fixed in separate changes
/// (`R1` the upward ancestor chain, #3834; `R1C1` the seed and `R1C1G1` its
/// descendant cohort), by two different mechanisms (an upward fan-out
/// vs a downward one). Asserting them together is what makes a fix that
/// converges one while regressing another visible: the probe found
/// exactly that shape, `R1` converged and `R1C1`/`R1C1G1` not.
async fn assert_restored_subtree_converged(env: &ArmEnv, path: &str) {
    // The contiguous soft-deleted ANCESTOR chain the upward walk
    // un-deletes in SQL.
    assert_member_converged(env, path, "ancestor", R1).await;
    // The SEED the caller actually named.
    assert_member_converged(env, path, "seed", R1C1).await;
    // One DESCENDANT from the seed's delete cohort. The seed alone
    // would not catch a fan-out driven with a one-element list.
    assert_member_converged(env, path, "descendant", R1C1G1).await;
}

/// Assert every block the restore is about to un-delete starts TOMBSTONED in
/// the engine — otherwise there is no divergence for the restore to close and
/// every convergence assertion downstream is vacuous.
fn assert_subtree_tombstoned_in_engine(env: &ArmEnv) {
    for (role, label) in [("ancestor", R1), ("seed", R1C1), ("descendant", R1C1G1)] {
        let (deleted_before, _) = engine_deleted_state(env, label);
        assert!(
            deleted_before,
            "precondition: {label} ({role}) must be tombstoned in the engine \
             after the fixture delete",
        );
    }
}

/// #3834 + #3856, the by-ids restore and its single-id wrapper. The restore
/// once kept `restore_deleted_ancestor_chain`'s `chain` off the engine
/// and, on the single path, did no engine work at all, so the seed and its
/// descendant cohort stayed tombstoned in the CRDT.
///
/// Run with: `cargo nextest run -E 'test(restore_block_inner_fans_the_restored_subtree)'`
#[tokio::test]
async fn restore_block_inner_fans_the_restored_subtree_to_the_engine() {
    let env = Arc::new(ArmEnv::new().await);
    seed_tree_with_a_tombstoned_ancestor(Arc::clone(&env)).await;
    assert_subtree_tombstoned_in_engine(&env);

    let deleted_at_ref = deleted_at_of(&env.pool, R1C1).await;
    restore_block_inner(
        &env.pool,
        ARM_DEVICE,
        &env.materializer,
        BlockId::from_trusted(&id(R1C1)),
        deleted_at_ref,
    )
    .await
    .expect("single restore");
    env.settle().await;

    assert_restored_subtree_converged(&env, "restore_block_inner").await;
}

/// #3856, restore-ALL path. `restore_all_deleted_inner` had the TOTAL gap: no
/// engine apply and no engine fan-out, so every block it un-deleted
/// — the whole trash — stayed tombstoned in the per-space CRDT. Measured on the
/// #3856 probe as `engine_deleted=true` for all three roles, the ancestor
/// included (the other two paths at least converged R1 via #3834's upward
/// fan-out; this one restores everything downward and had nothing at all).
///
/// It takes no arguments, so the assertion is driven through the same fixture
/// and the same helper: "empty the trash" must converge the identical subtree.
///
/// Run with: `cargo nextest run -E 'test(restore_all_deleted_inner_fans_the_restored_subtree)'`
#[tokio::test]
async fn restore_all_deleted_inner_fans_the_restored_subtree_to_the_engine() {
    let env = Arc::new(ArmEnv::new().await);
    seed_tree_with_a_tombstoned_ancestor(Arc::clone(&env)).await;
    assert_subtree_tombstoned_in_engine(&env);

    let restored = crate::commands::blocks::crud::restore_all_deleted_inner(
        &env.pool,
        ARM_DEVICE,
        &env.materializer,
    )
    .await
    .expect("restore all")
    .affected_count;
    // R1, R1C2, R1C1, R1C1G1 — the two delete cohorts the fixture leaves in the
    // trash. Pins that the call under test actually restored the subtree the
    // engine assertions below then read, rather than finding nothing to do.
    assert_eq!(restored, 4, "restore_all must clear all four tombstones");
    env.settle().await;

    assert_restored_subtree_converged(&env, "restore_all_deleted_inner").await;
}
