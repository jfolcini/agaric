//! `loro_doc_delta`: the save paths in [`super::delta`], and the
//! oracle the rest of the suite leans on.

use sqlx::SqlitePool;

use super::delta::{
    boots_from_saved_rows, commit_with_deltas, insert_delta, insert_held_delta, save_held_delta,
    saved_engine_divergences, set_boots_from_saved_rows, write_engines,
};
use super::revert::{RevertLog, RevertScope};
use super::shared::LoroState;
use agaric_core::error::AppError;
use agaric_store::space::SpaceId;

const SPACE_A: &str = "01DELTATESTSPACE0000000001";
const SPACE_B: &str = "01DELTATESTSPACE0000000002";
const DEVICE: &str = "delta-test-device";

fn space(id: &str) -> SpaceId {
    SpaceId::from_trusted(id)
}

async fn delta_rows(pool: &SqlitePool, space_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta WHERE space_id = ?")
        .bind(space_id)
        .fetch_one(pool)
        .await
        .expect("count the space's deltas")
}

/// Create `block` in `space_id`'s engine under the write lock, with its
/// delta. Returns whether the delta was saved.
async fn create_saved(
    pool: &SqlitePool,
    state: &LoroState,
    space_id: &str,
    block: &str,
) -> Result<(), AppError> {
    let log = RevertLog::new();
    write_engines(pool, &state.registry, &log, "test_write", || {
        state
            .registry
            .for_space_recording(&space(space_id), DEVICE, &log)
            .expect("engine")
            .engine_mut()
            .apply_create_block(block, "content", block, None, 0)
            .expect("create");
    })
    .await
    .1
}

/// Create `block` in `space_id`'s engine and save nothing.
fn create_unsaved(state: &LoroState, space_id: &str, block: &str) {
    state
        .registry
        .for_space(&space(space_id), DEVICE)
        .expect("engine")
        .engine_mut()
        .apply_create_block(block, "content", block, None, 0)
        .expect("create");
}

fn holds(state: &LoroState, space_id: &str, block: &str) -> bool {
    state
        .registry
        .for_space(&space(space_id), DEVICE)
        .expect("engine")
        .engine_mut()
        .read_block(block)
        .expect("read")
        .is_some()
}

#[tokio::test]
async fn an_engine_write_is_saved_as_one_delta_per_space_it_wrote_6521() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();

    create_saved(&pool, &state, SPACE_A, "BLOCK1")
        .await
        .unwrap();
    create_saved(&pool, &state, SPACE_A, "BLOCK2")
        .await
        .unwrap();
    let log = RevertLog::new();
    write_engines(&pool, &state.registry, &log, "test_read", || {
        // A space the transaction reads and does not write saves nothing.
        let mut guard = state
            .registry
            .for_space_recording(&space(SPACE_B), DEVICE, &log)
            .expect("engine");
        assert!(guard.engine_mut().read_block("BLOCK1").unwrap().is_none());
    })
    .await
    .1
    .expect("a read commits");

    assert_eq!(delta_rows(&pool, SPACE_A).await, 2, "one row per write");
    assert_eq!(delta_rows(&pool, SPACE_B).await, 0, "a read saves no row");
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the two rows rebuild the engine"
    );
}

#[tokio::test]
async fn the_oracle_names_the_space_whose_engine_write_saved_no_delta_6521() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    create_saved(&pool, &state, SPACE_A, "BLOCK1")
        .await
        .unwrap();
    create_saved(&pool, &state, SPACE_B, "BLOCK1")
        .await
        .unwrap();

    create_unsaved(&state, SPACE_A, "BLOCK2");

    let divergences = saved_engine_divergences(&pool, &state.registry)
        .await
        .unwrap();
    assert_eq!(
        divergences.len(),
        1,
        "only space A diverges: {divergences:?}"
    );
    assert!(
        divergences[0].starts_with(&format!("space {SPACE_A}:"))
            && divergences[0].contains("pending: []"),
        "the divergence names space A, whose saved rows all import: {divergences:?}"
    );

    // A later write that is saved does not close the gap: its row depends on
    // the op no row holds.
    create_saved(&pool, &state, SPACE_A, "BLOCK3")
        .await
        .unwrap();
    let divergences = saved_engine_divergences(&pool, &state.registry)
        .await
        .unwrap();
    assert_eq!(divergences.len(), 1, "the gap stays: {divergences:?}");
    assert!(
        !divergences[0].contains("pending: []"),
        "the later row is left pending on the unsaved op: {divergences:?}"
    );
}

/// Equal versions do not make equal engines: an engine that lost its saved
/// state and wrote again reuses the op ids its saved rows hold.
#[tokio::test]
async fn the_oracle_names_a_space_whose_saved_rows_hold_other_ops_under_the_same_ids_6521() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    create_saved(&pool, &state, SPACE_A, "FIRST").await.unwrap();

    state.registry.clear();
    create_unsaved(&state, SPACE_A, "OTHER");

    let divergences = saved_engine_divergences(&pool, &state.registry)
        .await
        .unwrap();
    assert_eq!(divergences.len(), 1, "{divergences:?}");
    assert!(
        divergences[0].contains("another state"),
        "the versions agree and the states do not: {divergences:?}"
    );
}

/// What a fixture seeds is no production write that forgot its delta.
#[tokio::test]
async fn the_oracle_counts_a_fixtures_seed_as_saved() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    state
        .registry
        .seed(&space(SPACE_A), DEVICE, |engine| {
            engine.apply_create_block("SEEDED", "content", "seeded", None, 0)
        })
        .expect("create");

    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new()
    );
}

async fn refuse_deltas(pool: &SqlitePool) {
    sqlx::query(
        "CREATE TRIGGER refuse_deltas BEFORE INSERT ON loro_doc_delta \
         BEGIN SELECT RAISE(ABORT, 'no deltas today'); END",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_transaction_whose_delta_cannot_be_saved_rolls_back_and_rewinds_6521() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    create_saved(&pool, &state, SPACE_A, "KEPT").await.unwrap();
    refuse_deltas(&pool).await;

    let mut tx = agaric_store::db::begin_immediate_logged(&pool, "test_refused_row")
        .await
        .unwrap();
    let scope = RevertScope::arm(&state);
    sqlx::query(
        "INSERT INTO app_settings (key, value, updated_at) VALUES ('written_with_the_op', '1', 0)",
    )
    .execute(&mut **tx)
    .await
    .unwrap();
    for (space_id, block) in [(SPACE_A, "LOST"), (SPACE_A, "LOST2"), (SPACE_B, "LOST")] {
        state
            .registry
            .for_space_recording(&space(space_id), DEVICE, &state.revert)
            .expect("engine")
            .engine_mut()
            .apply_create_block(block, "content", "lost", None, 1)
            .expect("create");
    }
    let committed = commit_with_deltas(tx, &state.registry, scope.detach()).await;

    assert!(committed.is_err(), "the refused row fails the commit");
    let written: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = 'written_with_the_op'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(written, 0, "the transaction's SQL write is rolled back");
    assert!(
        holds(&state, SPACE_A, "KEPT"),
        "the earlier write stays in the engine"
    );
    for (space_id, block) in [(SPACE_A, "LOST"), (SPACE_A, "LOST2"), (SPACE_B, "LOST")] {
        assert!(
            !holds(&state, space_id, block),
            "every write of the refused transaction is rewound: {space_id} {block}"
        );
    }
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the engine still equals its saved rows"
    );
}

/// A handler that panics between its engine write and the commit never
/// reaches the commit or the rollback. Its scope still rewinds the engine, so
/// the block SQL never got does not reach a peer.
#[tokio::test]
async fn a_panic_before_the_commit_rewinds_the_engine() {
    let state = LoroState::new();
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _scope = RevertScope::arm(&state);
        state
            .registry
            .for_space_recording(&space(SPACE_A), DEVICE, &state.revert)
            .expect("engine")
            .engine_mut()
            .apply_create_block("LOST", "content", "lost", None, 0)
            .expect("create");
        panic!("the handler fails");
    }));

    assert!(panicked.is_err());
    assert!(!holds(&state, SPACE_A, "LOST"));
}

#[tokio::test]
async fn the_oracle_counts_an_inbound_blob_its_projection_has_not_cleared_6521() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    let peer = LoroState::new();
    create_unsaved(&peer, SPACE_A, "FROM_PEER");
    let blob = peer
        .registry
        .with_engine(&space(SPACE_A), "peer-device", |engine| {
            engine.export_snapshot()
        })
        .unwrap()
        .unwrap();

    // The import reached the engine, and its projection has not committed:
    // the blob is in the inbox, and no delta is saved yet.
    sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
        .bind(SPACE_A)
        .bind(blob.as_slice())
        .execute(&pool)
        .await
        .unwrap();
    let (imported, delta) = state
        .registry
        .with_engine(&space(SPACE_A), DEVICE, |engine| {
            engine.capturing_delta(|engine| engine.import(&blob))
        })
        .unwrap()
        .unwrap();
    imported.expect("the blob imports");
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the inbox row stands for the import until the projection commits"
    );

    // The projection commits: the slot goes and the delta is saved.
    let mut tx = pool.begin().await.unwrap();
    insert_delta(
        &mut tx,
        &space(SPACE_A),
        &delta.expect("the import added ops"),
    )
    .await
    .unwrap();
    sqlx::query("DELETE FROM loro_sync_inbox")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the delta alone rebuilds what the import added"
    );
}

/// A purge evicts its space's engine before it commits. When the commit then
/// fails, the rollback puts the engine back: the rows the purge deleted are
/// back too, and nothing else would rebuild the engine before the next boot.
#[tokio::test]
async fn a_rolled_back_purge_puts_the_evicted_engine_back_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    create_saved(&pool, &state, SPACE_A, "KEPT").await.unwrap();
    let generation = state.registry.generation();

    let scope = RevertScope::arm(&state);
    state
        .registry
        .for_space_recording(&space(SPACE_A), DEVICE, &state.revert)
        .expect("engine")
        .engine_mut()
        .apply_create_block("ROLLED_BACK", "content", "lost", None, 1)
        .expect("create");
    state.registry.evict_space(&space(SPACE_A), &state.revert);
    assert!(
        state.registry.loro_vv(&space(SPACE_A)).is_none(),
        "the purge evicts the engine"
    );
    scope.detach().revert();

    assert!(
        state.registry.loro_vv(&space(SPACE_A)).is_some(),
        "the rollback puts the evicted engine back"
    );
    assert!(holds(&state, SPACE_A, "KEPT"), "with what it held");
    assert!(
        !holds(&state, SPACE_A, "ROLLED_BACK"),
        "and without the transaction's own write"
    );
    assert_eq!(
        state.registry.generation(),
        generation + 1,
        "a pass that collected the engine while it was evicted still aborts"
    );
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the engine equals its saved rows again"
    );
}

/// Import a peer's block into `space_id`'s engine outside any transaction, as
/// a sync import does, and return the delta its projection has yet to save.
fn import_unsaved(state: &LoroState, space_id: &str) -> Vec<u8> {
    let blob = LoroState::new()
        .registry
        .with_engine(&space(space_id), "peer-device", |engine| {
            engine
                .apply_create_block("FROM_PEER", "content", "peer", None, 0)
                .expect("create");
            engine.export_snapshot()
        })
        .unwrap()
        .unwrap();
    let (imported, delta) = state
        .registry
        .with_engine(&space(space_id), DEVICE, |engine| {
            engine.capturing_delta(|engine| engine.import(&blob))
        })
        .unwrap()
        .unwrap();
    imported.expect("the blob imports");
    delta.expect("the import added ops")
}

#[tokio::test]
async fn a_delta_captured_outside_the_lock_is_saved_while_its_engine_holds_it_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    let delta = import_unsaved(&state, SPACE_A);

    let saved = save_held_delta(&pool, &state.registry, &space(SPACE_A), &delta)
        .await
        .unwrap();

    assert!(saved, "the engine holds the import");
    assert_eq!(delta_rows(&pool, SPACE_A).await, 1);
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "the row rebuilds the engine"
    );
    assert!(
        state.registry.full_pass_owed().is_none(),
        "a saved delta owes no pass"
    );
}

/// A purge that commits while an import waits for the write lock evicts the
/// engine the import wrote. Its delta is built on ops no saved row holds any
/// more, so it is not saved.
#[tokio::test]
async fn a_delta_whose_engine_a_purge_evicted_is_not_saved_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    create_saved(&pool, &state, SPACE_A, "BASE").await.unwrap();
    // An update built on `BASE`, not a snapshot: the row would depend on it.
    let delta = {
        let mut guard = state.registry.for_space(&space(SPACE_A), DEVICE).unwrap();
        let (created, delta) = guard
            .engine_mut()
            .capturing_delta(|engine| engine.apply_create_block("ON_TOP", "content", "x", None, 1))
            .unwrap();
        created.unwrap();
        delta.expect("the write added ops")
    };
    state
        .registry
        .evict_space(&space(SPACE_A), &RevertLog::new());
    sqlx::query("DELETE FROM loro_doc_delta")
        .execute(&pool)
        .await
        .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    let saved = insert_held_delta(&mut conn, &state.registry, &space(SPACE_A), &delta)
        .await
        .unwrap();

    assert!(!saved, "no engine holds the write");
    assert_eq!(delta_rows(&pool, SPACE_A).await, 0);
}

/// A rollback that rewound the engine past an import dropped the import's ops:
/// the delta saved afterwards would give a boot ops the engine does not hold.
#[tokio::test]
async fn a_delta_whose_engine_was_rewound_past_it_is_not_saved_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    let scope = RevertScope::arm(&state);
    state
        .registry
        .for_space_recording(&space(SPACE_A), DEVICE, &state.revert)
        .expect("engine")
        .engine_mut()
        .apply_create_block("ROLLED_BACK", "content", "lost", None, 0)
        .expect("create");
    let delta = import_unsaved(&state, SPACE_A);
    scope.detach().revert();

    let saved = save_held_delta(&pool, &state.registry, &space(SPACE_A), &delta)
        .await
        .unwrap();

    assert!(!saved, "the rewind dropped the import");
    assert_eq!(delta_rows(&pool, SPACE_A).await, 0);
    assert_eq!(
        saved_engine_divergences(&pool, &state.registry)
            .await
            .unwrap(),
        Vec::<String>::new(),
        "no row holds ops the engine lost"
    );
}

#[tokio::test]
async fn a_delta_that_cannot_be_saved_owes_a_full_pass_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    let delta = import_unsaved(&state, SPACE_A);
    refuse_deltas(&pool).await;

    let saved = save_held_delta(&pool, &state.registry, &space(SPACE_A), &delta).await;

    assert!(saved.is_err(), "the caller learns no row holds the write");
    assert!(
        state.registry.full_pass_owed().is_some(),
        "the next check saves the engine whole"
    );
}

/// Commit a transaction that wrote `block` to `space_id`'s engine.
async fn create_in_a_transaction(
    pool: &SqlitePool,
    state: &LoroState,
    space_id: &str,
    block: &str,
) -> Result<(), AppError> {
    let tx = agaric_store::db::begin_immediate_logged(pool, "test_create")
        .await
        .unwrap();
    let scope = RevertScope::arm(state);
    state
        .registry
        .for_space_recording(&space(space_id), DEVICE, &state.revert)
        .expect("engine")
        .engine_mut()
        .apply_create_block(block, "content", block, None, 0)
        .expect("create");
    commit_with_deltas(tx, &state.registry, scope.detach()).await
}

/// The commit that follows a rewind past an import clears the marker. When
/// that commit fails, the marker stays and the next commit clears it.
#[tokio::test]
async fn a_failed_commit_leaves_the_marker_for_the_next_commit_to_clear_6525() {
    let (pool, _dir) = agaric_store::test_support::test_pool().await;
    let state = LoroState::new();
    set_boots_from_saved_rows(&pool, true).await.unwrap();
    let scope = RevertScope::arm(&state);
    state
        .registry
        .for_space_recording(&space(SPACE_A), DEVICE, &state.revert)
        .expect("engine")
        .engine_mut()
        .apply_create_block("ROLLED_BACK", "content", "lost", None, 0)
        .expect("create");
    import_unsaved(&state, SPACE_A);
    scope.detach().revert();
    sqlx::query(
        "CREATE TRIGGER keep_settings BEFORE DELETE ON app_settings \
         BEGIN SELECT RAISE(ABORT, 'no deletes today'); END",
    )
    .execute(&pool)
    .await
    .unwrap();

    let failed = create_in_a_transaction(&pool, &state, SPACE_B, "NEVER_COMMITTED").await;
    assert!(failed.is_err(), "the marker cannot be cleared");
    assert!(
        !holds(&state, SPACE_B, "NEVER_COMMITTED"),
        "the failed commit rewound its engine write"
    );
    assert!(
        boots_from_saved_rows(&pool).await.unwrap(),
        "the failed commit left the marker"
    );
    assert!(
        state.registry.full_pass_owed().is_none(),
        "a commit that cleared nothing owes no pass"
    );

    sqlx::query("DROP TRIGGER keep_settings")
        .execute(&pool)
        .await
        .unwrap();
    create_in_a_transaction(&pool, &state, SPACE_B, "COMMITTED")
        .await
        .expect("the next commit");
    assert!(
        !boots_from_saved_rows(&pool).await.unwrap(),
        "the next commit clears the marker the rewind owed"
    );
    assert!(
        state.registry.full_pass_owed().is_some(),
        "and owes the pass that restores it"
    );

    create_in_a_transaction(&pool, &state, SPACE_B, "LATER")
        .await
        .expect("a later commit");
    assert!(
        state.registry.take_marker_cleared(),
        "the commit that cleared the marker recorded it"
    );
}
