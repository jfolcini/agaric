//! What a sync session imported, and what this device wrote,
//! survives the process being killed at any point after the write committed:
//! each write's delta commits with it, and nothing is saved when a session
//! ends ([`SpacePlacementSink`]).
//!
//! Device A authors and device B pulls, one `apply_remote` per pull. B ends a
//! session through its sink, as the daemon does. A kill drops B's materializer
//! and engines without the exit check; boot builds new ones from their saved
//! rows, or, as the fallback for rows that cannot be used, from the snapshots
//! with B's own ops replayed past them.
//!
//! One test reads the process-global `sql_only_fallback_count()` before and
//! after its writes; nextest runs each test in its own process.

use agaric_engine::loro::doc_key::doc_of;
use std::sync::Arc;

use sqlx::SqlitePool;
use tempfile::TempDir;

use agaric_core::ulid::BlockId;
use agaric_engine::loro::engine::{LoroEngine, PropertyValue};
use agaric_store::space::SpaceId;
use agaric_sync::sync_events::{RecordingEventSink, SyncEvent, SyncEventSink};
use agaric_sync::sync_protocol::loro_sync::{ApplyOutcome, apply_remote, prepare_outgoing};
use agaric_sync::sync_protocol::{collect_ops_for_peer, get_local_heads, insert_replicated_op};

use super::SpacePlacementSink;
use crate::commands::{
    BlockEdit, create_block_inner, create_page_in_space_inner, create_space_inner,
    delete_block_inner, edit_block_inner, edit_block_inner_with_base, edit_blocks_batch_inner,
    restore_block_inner, set_property_inner, set_todo_state_inner,
};
use crate::materializer::Materializer;
use crate::mcp::view_notify::RecordingViewChangeEmitter;

const DEV_A: &str = "device-A";
const DEV_B: &str = "device-B";

/// How a device's process starts over its database.
#[derive(Clone, Copy)]
enum Boot {
    /// As the app does: each engine from its saved rows.
    SavedRows,
    /// As every build before #6521 did, and as boot still does when the saved
    /// rows cannot be used: the snapshots, then the op log replayed past them.
    Replay,
}

/// One test of `$scenario` under each [`Boot`].
macro_rules! under_both_boots {
    ($scenario:ident) => {
        mod $scenario {
            use super::Boot;

            #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
            async fn from_saved_rows() {
                super::$scenario(Boot::SavedRows).await;
            }

            #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
            async fn replaying_the_op_log() {
                super::$scenario(Boot::Replay).await;
            }
        }
    };
}

/// One test of `$scenario` under [`Boot::SavedRows`] alone: it keeps a
/// peer's import across a kill, which the replay boot loses until the next
/// sync when no compaction ran since
/// (`the_boot_from_saved_rows_keeps_a_peers_import_the_replay_boot_loses_6521`).
macro_rules! under_the_saved_rows_boot {
    ($scenario:ident) => {
        mod $scenario {
            use super::Boot;

            #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
            async fn from_saved_rows() {
                super::$scenario(Boot::SavedRows).await;
            }
        }
    };
}

struct Device {
    pool: SqlitePool,
    mat: Materializer,
    id: &'static str,
    boot: Boot,
    _dir: TempDir,
}

impl Device {
    async fn new(id: &'static str, boot: Boot) -> Self {
        let dir = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        let mat = Self::boot(&pool, id).await;
        super::bootstrap::bootstrap_spaces(&pool, id, &mat)
            .await
            .unwrap();
        Self {
            pool,
            mat,
            id,
            boot,
            _dir: dir,
        }
    }

    /// The app's boot over `pool`: a new process's materializer, its engines
    /// rehydrated, boot recovery run.
    async fn boot(pool: &SqlitePool, id: &str) -> Materializer {
        let mat = Materializer::new(pool.clone());
        let registry = &mat.loro_state().registry;
        agaric_engine::loro::snapshot::rehydrate_registry(pool, registry, id)
            .await
            .unwrap();
        agaric_sync::recovery::reset_recovery_guard();
        agaric_sync::recovery::recover_at_boot(pool, id, &mat, registry)
            .await
            .unwrap();
        mat
    }

    /// Import what `from` holds of `space` and this device's engine lacks,
    /// with the fan-out a session runs. Returns how many blocks it changed.
    async fn pull(&self, from: &Device, space: &SpaceId) -> usize {
        from.mat.flush_background().await.unwrap();
        let vv = self.mat.loro_state().registry.loro_vv(&doc_of(space));
        let msg = prepare_outgoing(
            &from.pool,
            &from.mat.loro_state().registry,
            &doc_of(space),
            from.id,
            vv.as_deref(),
        )
        .await
        .unwrap();
        let outcome = apply_remote(&self.pool, &self.mat.loro_state().registry, self.id, msg)
            .await
            .unwrap();
        let ApplyOutcome::Imported { changed_blocks, .. } = outcome else {
            panic!("the doc imports, got {outcome:?}");
        };
        self.mat
            .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
            .await
            .unwrap();
        from.mat.assert_saved_engines_match_live().await;
        self.mat.assert_saved_engines_match_live().await;
        changed_blocks.len()
    }

    /// What `from`'s engine holds of `space` reaches this device's engine and
    /// not its rows: a sync import before it takes the writer lock to project.
    fn import_without_projecting(&self, from: &Device, space: &SpaceId) {
        let (_, export) = from
            .mat
            .loro_state()
            .registry
            .snapshot_all_engines()
            .into_iter()
            .find(|(doc_key, _)| *doc_key == doc_of(space))
            .unwrap();
        self.mat
            .loro_state()
            .registry
            .with_engine(&doc_of(space), self.id, |engine| {
                engine.import(&export.unwrap())
            })
            .unwrap()
            .unwrap();
    }

    /// Store `from`'s op log as audit rows, as a session does beside the doc.
    async fn receive_op_log(&self, from: &Device) {
        let heads = get_local_heads(&self.pool).await.unwrap();
        for op in collect_ops_for_peer(&from.pool, &heads).await.unwrap() {
            insert_replicated_op(&self.pool, &op).await.unwrap();
        }
    }

    /// The sink the app wires in front of the daemon's events.
    fn sink(&self) -> SpacePlacementSink {
        SpacePlacementSink::new(
            Arc::new(RecordingEventSink(std::sync::Mutex::new(Vec::new()))),
            self.pool.clone(),
            self.pool.clone(),
            self.id.to_owned(),
            self.mat.clone(),
            Arc::new(RecordingViewChangeEmitter::new()),
        )
    }

    /// The daemon reports the session's end through the sink the app wires,
    /// and the task it spawns, if any, runs to its end.
    async fn end_session(&self, event: SyncEvent) {
        let sink = self.sink();
        sink.on_sync_event(event);
        let task = sink.last_task.lock().unwrap().take();
        if let Some(task) = task {
            task.await.unwrap();
        }
        self.mat.assert_saved_engines_match_live().await;
    }

    /// A compaction: every dirty engine saved, the cursor moved.
    async fn save(&self) {
        agaric_engine::loro::snapshot::save_engines_and_advance_cursor(&self.pool, &self.mat).await;
        self.mat.assert_saved_engines_match_live().await;
    }

    /// The OS kills the process, and the app boots again over its database.
    async fn kill_and_boot(&mut self) {
        self.mat.flush_background().await.unwrap();
        self.mat.shutdown();
        if matches!(self.boot, Boot::Replay) {
            agaric_engine::loro::delta::set_boots_from_saved_rows(&self.pool, false)
                .await
                .unwrap();
        }
        self.mat = Self::boot(&self.pool, self.id).await;
        self.mat.flush_background().await.unwrap();
        self.mat.assert_saved_engines_match_live().await;
    }

    /// The OS kills the process, and the database is booted twice: this
    /// device over it as the app boots, from the saved rows; the returned
    /// device over a copy of it by replaying the op log, the boot this one
    /// replaced, kept as its oracle.
    async fn kill_and_boot_both_ways(&mut self) -> Device {
        self.mat.flush_background().await.unwrap();
        self.mat.shutdown();
        let dir = TempDir::new().unwrap();
        let copy = dir.path().join("test.db");
        sqlx::query("VACUUM INTO ?")
            .bind(copy.to_str().unwrap())
            .execute(&self.pool)
            .await
            .unwrap();
        let pool = crate::db::init_pool(&copy).await.unwrap();
        agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, false)
            .await
            .unwrap();
        let replayed = Device {
            mat: Self::boot(&pool, self.id).await,
            pool,
            id: self.id,
            boot: Boot::Replay,
            _dir: dir,
        };
        assert!(
            agaric_engine::loro::delta::boots_from_saved_rows(&self.pool)
                .await
                .unwrap(),
            "the fixture: this device boots from its saved rows"
        );
        self.mat = Self::boot(&self.pool, self.id).await;
        for device in [&*self, &replayed] {
            device.mat.flush_background().await.unwrap();
            device.mat.assert_saved_engines_match_live().await;
        }
        replayed
    }

    /// What this device's engines hold: by space, every block in the tree
    /// with its text, place, tombstone, tags and properties.
    fn engine_state(&self) -> EngineState {
        let registry = &self.mat.loro_state().registry;
        registry
            .doc_keys()
            .into_iter()
            .map(|space| {
                let blocks = registry
                    .with_engine(&space, self.id, |engine| {
                        engine
                            .live_blocks_preorder()
                            .iter()
                            .map(|block| {
                                let id = block.as_str();
                                format!(
                                    "{:?}",
                                    (
                                        engine.read_block(id).unwrap(),
                                        engine.read_deleted_at(id).unwrap(),
                                        engine.read_tags(id).unwrap(),
                                        engine.read_all_properties_typed(id).unwrap(),
                                    )
                                )
                            })
                            .collect()
                    })
                    .unwrap();
                (space.as_str().to_owned(), blocks)
            })
            .collect()
    }

    /// The rows SQL projects from the engines, each block with its rank among
    /// its siblings or, without `ranks`, with none.
    async fn sql_state(&self, ranks: bool) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT 'block ' || id || ' ' || COALESCE(parent_id, '') || ' ' \
                    || CASE WHEN ?1 THEN position ELSE '' END || ' ' \
                    || block_type || ' ' || (deleted_at IS NOT NULL) || ' ' || content \
               FROM blocks \
             UNION ALL \
             SELECT 'property ' || block_id || ' ' || key || ' ' || COALESCE(value_text, '') \
                    || COALESCE(value_num, '') || COALESCE(value_date, '') || COALESCE(value_ref, '') \
               FROM block_properties \
             UNION ALL \
             SELECT 'tag ' || block_id || ' ' || tag_id FROM block_tags \
             ORDER BY 1",
        )
        .bind(ranks)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    fn engine_content(&self, space: &SpaceId, block: &BlockId) -> Option<String> {
        let mut guard = self
            .mat
            .loro_state()
            .registry
            .for_doc(&doc_of(space), self.id)
            .unwrap();
        guard
            .engine_mut()
            .read_block(block.as_str())
            .unwrap()
            .map(|b| b.content)
    }

    async fn sql_content(&self, block: &BlockId) -> String {
        sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// The boot repairs, on a vault that ran the hydration in an
    /// earlier release, as every vault in use has.
    async fn boot_repairs_after_the_first_hydration(&self) {
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_at) \
             VALUES ('repair.engine_missing_live_blocks.v1', '0', 0)",
        )
        .execute(&self.pool)
        .await
        .unwrap();
        crate::repair::repair_unreachable_content_at_boot(
            &self.pool, &self.pool, self.id, &self.mat,
        )
        .await;
        self.mat.flush_background().await.unwrap();
    }

    /// The live nodes carrying `block`'s id in what this device's engine
    /// exports for `space`.
    fn live_nodes(&self, space: &SpaceId, block: &BlockId) -> usize {
        let (_, export) = self
            .mat
            .loro_state()
            .registry
            .snapshot_all_engines()
            .into_iter()
            .find(|(doc_key, _)| *doc_key == doc_of(space))
            .unwrap();
        let mut exported = LoroEngine::new();
        exported.import(&export.unwrap()).unwrap();
        exported
            .live_blocks_preorder()
            .iter()
            .filter(|b| *b == block)
            .count()
    }

    /// The reconciliation oracle's `engine.*` divergences on this device, as
    /// `(artefact, key)`.
    async fn engine_divergences(&self) -> Vec<(String, String)> {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 11, 13).unwrap();
        crate::reconciliation_oracle::reconcile_all(&self.pool, self.mat.loro_state(), None, today)
            .await
            .unwrap()
            .into_iter()
            .filter(|d| d.artefact.starts_with("engine."))
            .map(|d| (d.artefact.to_owned(), d.key))
            .collect()
    }

    fn shutdown(&self) {
        self.mat.shutdown();
    }
}

fn complete(changed_blocks: usize) -> SyncEvent {
    SyncEvent::Complete {
        remote_device_id: DEV_A.into(),
        ops_received: 1,
        ops_sent: 0,
        changed_page_ids: Vec::new(),
        changed_blocks: Some(changed_blocks),
        pulled: true,
    }
}

/// A's space holding page `P` with block `X` ("abc"), which B pulled and the
/// periodic pass saved. Returns `(a, b, space, page, x)`.
async fn paired(boot: Boot) -> (Device, Device, SpaceId, BlockId, BlockId) {
    let a = Device::new(DEV_A, boot).await;
    let b = Device::new(DEV_B, boot).await;
    let space = create_space_inner(&a.pool, DEV_A, &a.mat, "Shared".into(), None)
        .await
        .unwrap();
    let page = create_page_in_space_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        None,
        "P".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    let x = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "abc".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    let space = SpaceId::from_trusted(space.as_str());
    b.pull(&a, &space).await;
    b.save().await;
    (a, b, space, page, x)
}

/// A edits X to "abcX" and creates page Y; B pulls that and ends the session.
/// Returns Y.
async fn session_bringing_an_edit_and_a_page(
    a: &Device,
    b: &Device,
    space: &SpaceId,
    x: &BlockId,
) -> BlockId {
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "abcX".into())
        .await
        .unwrap();
    let y = create_page_in_space_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        None,
        "Y".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    let changed = b.pull(a, space).await;
    b.end_session(complete(changed)).await;
    y
}

/// A session's import is in B's engine after a kill that follows the
/// session's end: X's new text and the page A created.
async fn a_sessions_import_survives_a_kill_after_the_session_ends_6525(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    let y = session_bringing_an_edit_and_a_page(&a, &b, &space, &x).await;

    b.kill_and_boot().await;

    assert_eq!(
        b.engine_content(&space, &x).as_deref(),
        Some("abcX"),
        "X's new text"
    );
    assert_eq!(
        b.engine_content(&space, &y).as_deref(),
        Some("Y"),
        "A's new page"
    );
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_sessions_import_survives_a_kill_after_the_session_ends_6525);

/// After the kill B writes over what the session brought: it edits X,
/// and creates a child under A's new page. Both reach B's engine (no SQL-only
/// fallback), and when A delivers again its insertion is in X once.
async fn local_writes_after_a_kill_build_on_what_the_session_imported_6525(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    let y = session_bringing_an_edit_and_a_page(&a, &b, &space, &x).await;
    b.kill_and_boot().await;

    let fallbacks = crate::materializer::sql_only_fallback_count();
    edit_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), "abcXZ".into())
        .await
        .unwrap();
    let child = create_block_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        "content".into(),
        "under Y".into(),
        Some(y),
        None,
    )
    .await
    .unwrap()
    .id;
    b.mat.flush_background().await.unwrap();
    assert_eq!(
        crate::materializer::sql_only_fallback_count(),
        fallbacks,
        "both writes took the engine path"
    );
    assert_eq!(b.engine_content(&space, &child).as_deref(), Some("under Y"));

    b.pull(&a, &space).await;
    b.mat.flush_background().await.unwrap();

    assert_eq!(b.sql_content(&x).await, "abcXZ", "A's X is in X once");
    assert_eq!(b.engine_content(&space, &x).as_deref(), Some("abcXZ"));
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(local_writes_after_a_kill_build_on_what_the_session_imported_6525);

/// B ticks a task the session brought, is killed, boots and pulls
/// again: the tick is still in SQL, and in what B's engine exports.
async fn a_tick_on_an_imported_task_survives_a_kill_and_the_next_pull_6525(boot: Boot) {
    let (a, mut b, space, page, _x) = paired(boot).await;
    let task = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "a task".into(),
        Some(page),
        None,
    )
    .await
    .unwrap()
    .id;
    set_todo_state_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        task.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    set_todo_state_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        task.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();

    b.kill_and_boot().await;
    b.pull(&a, &space).await;
    b.mat.flush_background().await.unwrap();

    let sql: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(task.as_str())
        .fetch_one(&b.pool)
        .await
        .unwrap();
    assert_eq!(sql.as_deref(), Some("DONE"), "the tick is in SQL");
    let (_, export) = b
        .mat
        .loro_state()
        .registry
        .snapshot_all_engines()
        .into_iter()
        .find(|(s, _)| *s == doc_of(&space))
        .unwrap();
    let mut exported = LoroEngine::new();
    exported.import(&export.unwrap()).unwrap();
    assert!(
        exported
            .read_all_properties_typed(task.as_str())
            .unwrap()
            .contains(&("todo_state".to_owned(), PropertyValue::Str("DONE".into()))),
        "the tick is in the engine's export"
    );
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_tick_on_an_imported_task_survives_a_kill_and_the_next_pull_6525);

/// A session that fails after one space's import committed keeps
/// that import across a kill: the next space's doc does not import, and the
/// daemon reports an error, while the import's delta committed with it.
async fn a_session_that_fails_after_an_import_still_saves_it_6525(boot: Boot) {
    use agaric_sync::sync_protocol::loro_sync_types::{
        LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage,
    };
    let (a, mut b, space, _page, x) = paired(boot).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "abcX".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;
    let unreadable = LoroSyncMessage::Snapshot {
        protocol_version: LORO_SYNC_PROTOCOL_VERSION,
        space_id: doc_of(&SpaceId::from_trusted(super::SPACE_WORK_ULID)),
        bytes: b"not a doc".to_vec(),
    };
    apply_remote(&b.pool, &b.mat.loro_state().registry, DEV_B, unreadable)
        .await
        .expect_err("the second space's doc does not import");
    b.end_session(SyncEvent::Error {
        message: "the second space's doc does not import".into(),
        remote_device_id: DEV_A.into(),
        code: None,
        peer_is_older: None,
    })
    .await;

    b.kill_and_boot().await;

    assert_eq!(b.engine_content(&space, &x).as_deref(), Some("abcX"));
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_session_that_fails_after_an_import_still_saves_it_6525);

/// A session that fails before importing anything, such as a peer that is
/// unreachable on every retry, leaves no engine dirty and spawns no save pass.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_that_fails_without_an_import_spawns_no_save() {
    let (a, b, _space, _page, _x) = paired(Boot::SavedRows).await;
    assert_eq!(b.mat.loro_state().registry.dirty_count(), 0);
    let sink = b.sink();
    sink.on_sync_event(SyncEvent::Error {
        message: "peer unreachable".into(),
        remote_device_id: DEV_A.into(),
        code: None,
        peer_is_older: None,
    });
    assert!(sink.last_task.lock().unwrap().is_none());
    a.shutdown();
    b.shutdown();
}

/// The boot-replay divergence through the sync path. B imports A's
/// edit of X, edits X on top of it, ships that to A and is killed. B's rows
/// hold both edits, so boot applies nothing and the two converge. A replay
/// onto a snapshot without A's edit would diverge under equal version vectors
/// (`loro::tests::boot_replay_onto_a_snapshot_without_the_peers_edit_diverges_6525`).
async fn a_replayed_edit_converges_with_the_peer_it_was_shipped_to_6525(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "abcX".into())
        .await
        .unwrap();
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    edit_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), "abcXY".into())
        .await
        .unwrap();
    a.pull(&b, &space).await;

    b.kill_and_boot().await;
    b.pull(&a, &space).await;
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();
    b.mat.flush_background().await.unwrap();

    assert_eq!(
        (
            a.engine_content(&space, &x).as_deref(),
            b.engine_content(&space, &x).as_deref(),
        ),
        (Some("abcXY"), Some("abcXY")),
        "both engines hold B's edit once"
    );
    assert_eq!(
        (a.sql_content(&x).await, b.sql_content(&x).await),
        ("abcXY".to_owned(), "abcXY".to_owned()),
        "and both SQL rows"
    );
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_replayed_edit_converges_with_the_peer_it_was_shipped_to_6525);

/// A session that imports only a property definition changes no
/// block, and the definition is in B's engine after a kill all the same.
async fn a_session_that_imports_only_a_property_definition_saves_it_6525(boot: Boot) {
    let (a, mut b, space, _page, _x) = paired(boot).await;
    crate::commands::create_property_def_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        space.as_str(),
        "effort_6525".into(),
        "text".into(),
        None,
    )
    .await
    .unwrap();
    let changed = b.pull(&a, &space).await;
    assert_eq!(changed, 0, "a definition changes no block");
    b.end_session(complete(changed)).await;

    b.kill_and_boot().await;

    let def = b
        .mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV_B)
        .unwrap()
        .engine_mut()
        .read_property_def(space.as_str(), "effort_6525")
        .unwrap();
    assert!(
        def.is_some(),
        "the definition is in B's engine after the kill"
    );
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_session_that_imports_only_a_property_definition_saves_it_6525);

/// What a kill before any save of an import left behind, on a build that
/// replayed the op log at boot: A creates page Y, B pulls it and is killed
/// with no save, so B boots with Y in SQL and in no engine, and the child B
/// then creates under Y lands in SQL only. Returns `(a, b, space, x, y, child)`.
async fn a_child_stranded_under_a_peers_page()
-> (Device, Device, SpaceId, BlockId, BlockId, BlockId) {
    // The build that left a vault this way replayed the op log at boot, and
    // so lost from its engine an import no pass had saved.
    let (a, mut b, space, _page, x) = paired(Boot::Replay).await;
    let y = create_page_in_space_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        None,
        "Y".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    b.pull(&a, &space).await;
    b.receive_op_log(&a).await;
    b.kill_and_boot().await;
    let child = create_block_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        "content".into(),
        "under Y".into(),
        Some(y.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    b.mat.flush_background().await.unwrap();
    assert_eq!(
        (
            b.engine_content(&space, &y),
            b.engine_content(&space, &child)
        ),
        (None, None),
        "the fixture: neither is in B's engine"
    );
    (a, b, space, x, y, child)
}

/// The block this device created under a peer's page while its engine
/// lacked the page is in SQL only, through later saves, sessions and boots.
/// The one-time hydration puts it in the engine under that page, with its
/// task state, and the peer then receives it once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_hydration_brings_a_stranded_local_block_to_the_engine_and_the_peer_6525() {
    let (a, mut b, space, _x, y, child) = a_child_stranded_under_a_peers_page().await;
    set_todo_state_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        child.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    b.save().await;
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    // A compaction, so the replay boot below keeps what A delivered.
    b.save().await;
    b.kill_and_boot().await;
    assert_eq!(
        (
            b.engine_content(&space, &y).as_deref(),
            b.engine_content(&space, &child)
        ),
        (Some("Y"), None),
        "the fixture: A delivered Y again, and nothing brought the child"
    );

    b.boot_repairs_after_the_first_hydration().await;

    assert_eq!(b.engine_content(&space, &child).as_deref(), Some("under Y"));
    assert_eq!(b.live_nodes(&space, &child), 1);
    assert_eq!(
        b.engine_divergences().await,
        Vec::<(String, String)>::new(),
        "B's engine and SQL agree"
    );
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();
    let (parent, todo_state): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT parent_id, todo_state FROM blocks WHERE id = ?")
            .bind(child.as_str())
            .fetch_one(&a.pool)
            .await
            .unwrap();
    assert_eq!(
        (parent.as_deref(), todo_state.as_deref()),
        (Some(y.as_str()), Some("TODO")),
        "A has it under Y, as a task"
    );
    assert_eq!(a.sql_content(&child).await, "under Y");
    assert_eq!(a.live_nodes(&space, &child), 1, "once");
    assert_eq!(
        a.engine_divergences().await,
        Vec::<(String, String)>::new(),
        "A's engine and SQL agree"
    );
    a.shutdown();
    b.shutdown();
}

/// The hydration leaves a peer's block the engine lacks to sync:
/// seeded from SQL it would be a second node under this device's peer id
/// beside the one A delivers. The local child under it stays out of the doc
/// rather than enter it with no parent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_hydration_does_not_twin_a_peers_block_the_engine_lacks_6525() {
    let (a, b, space, _x, y, child) = a_child_stranded_under_a_peers_page().await;

    b.boot_repairs_after_the_first_hydration().await;
    b.pull(&a, &space).await;

    assert_eq!(b.live_nodes(&space, &y), 1, "B holds Y once");
    assert_eq!(
        b.engine_content(&space, &child),
        None,
        "the child was not seeded"
    );
    a.pull(&b, &space).await;
    assert_eq!(a.live_nodes(&space, &y), 1, "and so does A");
    a.shutdown();
    b.shutdown();
}

/// A device holding one block, every op of which is past the retention
/// window and none of which a save has covered: what compaction would purge.
async fn device_with_one_unsaved_aged_block(boot: Boot) -> (Device, SpaceId, BlockId) {
    let a = Device::new(DEV_A, boot).await;
    let space = create_space_inner(&a.pool, DEV_A, &a.mat, "Mine".into(), None)
        .await
        .unwrap();
    let page = create_page_in_space_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        None,
        "P".into(),
        space.as_str().to_owned(),
    )
    .await
    .unwrap();
    let x = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "abc".into(),
        Some(page),
        None,
    )
    .await
    .unwrap()
    .id;
    let space = SpaceId::from_trusted(space.as_str());
    a.mat.flush_background().await.unwrap();
    let mut tx = a.pool.begin().await.unwrap();
    sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("UPDATE op_log SET created_at = created_at - ?")
        .bind(91_i64 * 24 * 3600 * 1000)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM _op_log_mutation_allowed")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    (a, space, x)
}

async fn op_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The daily compaction can purge ops no save has covered yet (the
/// periodic save runs every five minutes), so it saves the engines first: a
/// kill after it boots with the purged ops' blocks still in the engine.
async fn a_compaction_before_any_save_keeps_its_blocks_after_a_kill_6518(boot: Boot) {
    let (mut a, space, x) = device_with_one_unsaved_aged_block(boot).await;

    crate::maintenance::op_log_compact(&a.pool, &a.mat)
        .await
        .unwrap();
    assert_eq!(op_count(&a.pool).await, 0, "every aged op is purged");
    a.kill_and_boot().await;

    assert_eq!(a.engine_content(&space, &x).as_deref(), Some("abc"));
    a.shutdown();
}
under_both_boots!(a_compaction_before_any_save_keeps_its_blocks_after_a_kill_6518);

/// When that save leaves a dirty engine unwritten, the ops are all
/// that boot can restore it from, so neither the History card nor the daily
/// job purges any.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_compaction_whose_save_failed_purges_nothing_6518() {
    use agaric_core::error::AppError;
    use tauri::Manager as _;

    let (a, _space, _block) = device_with_one_unsaved_aged_block(Boot::SavedRows).await;
    let ops_before = op_count(&a.pool).await;
    sqlx::query(
        "CREATE TRIGGER the_disk_refuses_the_snapshot BEFORE INSERT ON loro_doc_state \
         BEGIN SELECT RAISE(ABORT, 'simulated persist failure'); END",
    )
    .execute(&a.pool)
    .await
    .unwrap();
    let app = tauri::test::mock_app();
    app.manage(crate::db::WriteCtx::new(
        a.pool.clone(),
        agaric_sync::device::DeviceId::new(DEV_A.into()),
        a.mat.clone(),
    ));

    let card = crate::commands::compaction::compact_op_log_cmd(app.state(), 90).await;
    assert_eq!(
        op_count(&a.pool).await,
        ops_before,
        "the card purges no op while an engine that holds it is unsaved"
    );
    let job = crate::maintenance::op_log_compact(&a.pool, &a.mat).await;
    assert_eq!(
        op_count(&a.pool).await,
        ops_before,
        "the job purges no op while an engine that holds it is unsaved"
    );

    assert!(
        matches!(card, Err(AppError::Internal(_))),
        "the card is told, with the cause in the log: {card:?}"
    );
    assert!(
        matches!(job, Err(AppError::Snapshot(_))),
        "the job reports the refusal, so it stays due: {job:?}"
    );
    a.shutdown();
}

/// A sync import reaches the engine before it takes the writer lock
/// to project. An editor's save that wins the lock in between is rebased on
/// the engine's text, which holds the peer's edit the row does not hold yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_between_a_sync_import_and_its_projection_keeps_the_peers_edit_6533() {
    let (a, b, space, _page, x) = paired(Boot::SavedRows).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "Xabc".into())
        .await
        .unwrap();
    b.import_without_projecting(&a, &space);
    assert_eq!(
        (
            b.engine_content(&space, &x).as_deref(),
            b.sql_content(&x).await.as_str()
        ),
        (Some("Xabc"), "abc"),
        "the fixture: imported, not yet projected"
    );

    let saved = edit_block_inner_with_base(
        &b.pool,
        DEV_B,
        &b.mat,
        x.clone(),
        "abcY".into(),
        Some("abc".into()),
    )
    .await
    .unwrap();

    assert_eq!(saved.content.as_deref(), Some("XabcY"));
    assert_eq!(
        (
            b.engine_content(&space, &x).as_deref(),
            b.sql_content(&x).await.as_str()
        ),
        (Some("XabcY"), "XabcY")
    );
    a.shutdown();
    b.shutdown();
}

/// The same gap under `edit_blocks_batch`: the row still holds what
/// the search returned, the engine holds a peer's edit the write would be
/// diffed over, so the block is left alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_edit_between_a_sync_import_and_its_projection_leaves_the_block_alone_6608() {
    let (a, b, space, _page, x) = paired(Boot::SavedRows).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "Xabc".into())
        .await
        .unwrap();
    b.import_without_projecting(&a, &space);

    let edit = BlockEdit {
        block_id: x.clone(),
        expected: "abc".into(),
        to_text: "abZ".into(),
    };
    let reply = edit_blocks_batch_inner(&b.pool, DEV_B, &b.mat, vec![edit])
        .await
        .unwrap();

    assert_eq!(reply.skipped, vec![x.clone()]);
    assert_eq!(
        (
            b.engine_content(&space, &x).as_deref(),
            b.sql_content(&x).await.as_str()
        ),
        (Some("Xabc"), "abc")
    );
    a.shutdown();
    b.shutdown();
}

/// X holds "one two" on both devices. B's editor, opened on that text, types
/// " three" and autosaves the draft; A's "ONE two" then reaches B, before the
/// editor saves. `base` is the text the draft row says the editor started
/// from. Returns `(a, b, space, x)`.
async fn a_draft_typed_before_a_peers_edit_arrived(
    base: Option<&str>,
) -> (Device, Device, SpaceId, BlockId) {
    let (a, b, space, _page, x) = paired(Boot::SavedRows).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "one two".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;
    agaric_engine::draft::save_draft(&b.pool, DEV_B, x.as_str(), "one two three", base)
        .await
        .unwrap();
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "ONE two".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;
    // The peer's ops, as a session stores them.
    b.receive_op_log(&a).await;
    assert_eq!(b.sql_content(&x).await, "ONE two", "the fixture");
    let past_the_anchor: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log, block_drafts d \
          WHERE op_log.block_id = d.block_id AND op_type = 'edit_block' \
            AND device_id = ? AND seq > d.draft_anchor_seq",
    )
    .bind(DEV_A)
    .fetch_one(&b.pool)
    .await
    .unwrap();
    assert_eq!(
        past_the_anchor, 2,
        "the fixture: A's edits of X sit past the seq B's draft is anchored at, in A's log"
    );
    (a, b, space, x)
}

/// What B's engine and row hold of X, and how many drafts B still stores.
async fn text_and_drafts(
    b: &Device,
    space: &SpaceId,
    x: &BlockId,
) -> (Option<String>, String, i64) {
    (
        b.engine_content(space, x),
        b.sql_content(x).await,
        agaric_engine::draft::draft_count(&b.pool).await.unwrap(),
    )
}

fn both_edits() -> (Option<String>, String, i64) {
    (Some("ONE two three".into()), "ONE two three".into(), 0)
}

/// The window is hidden, or the app boots over the row: every draft is
/// flushed, and the one typed before a peer's edit arrived keeps that edit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flushing_every_draft_keeps_a_peers_edit_the_draft_never_saw() {
    let (a, b, space, x) = a_draft_typed_before_a_peers_edit_arrived(Some("one two")).await;

    let flushed = crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();

    assert_eq!(flushed.flushed, 1);
    assert_eq!(text_and_drafts(&b, &space, &x).await, both_edits());
    a.shutdown();
    b.shutdown();
}

/// The editor unmounts on the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flushing_one_draft_keeps_a_peers_edit_the_draft_never_saw() {
    let (a, b, space, x) = a_draft_typed_before_a_peers_edit_arrived(Some("one two")).await;

    crate::commands::flush_draft_inner(&b.pool, DEV_B, x.clone(), &b.mat)
        .await
        .unwrap();

    assert_eq!(text_and_drafts(&b, &space, &x).await, both_edits());
    a.shutdown();
    b.shutdown();
}

/// The app is killed with the draft unflushed, and boot writes it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn boot_recovery_of_a_draft_keeps_a_peers_edit_the_draft_never_saw() {
    let (a, mut b, space, x) = a_draft_typed_before_a_peers_edit_arrived(Some("one two")).await;

    b.kill_and_boot().await;

    assert_eq!(text_and_drafts(&b, &space, &x).await, both_edits());
    a.shutdown();
    b.shutdown();
}

/// A row saved before migration 0141 names no starting text, and is written
/// back whole, as every draft was.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_saved_before_the_upgrade_is_written_back_whole() {
    let (a, b, space, x) = a_draft_typed_before_a_peers_edit_arrived(None).await;

    crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();

    assert_eq!(
        text_and_drafts(&b, &space, &x).await,
        (Some("one two three".into()), "one two three".into(), 0)
    );
    a.shutdown();
    b.shutdown();
}

/// A sync import reaches the engine before it takes the writer lock to
/// project. A draft flushed in between is replayed on the engine's text, which
/// holds the peer's edit the row does not hold yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_flushed_between_a_sync_import_and_its_projection_keeps_the_peers_edit() {
    let (a, b, space, _page, x) = paired(Boot::SavedRows).await;
    agaric_engine::draft::save_draft(&b.pool, DEV_B, x.as_str(), "abcY", Some("abc"))
        .await
        .unwrap();
    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "Xabc".into())
        .await
        .unwrap();
    b.import_without_projecting(&a, &space);

    crate::commands::flush_draft_inner(&b.pool, DEV_B, x.clone(), &b.mat)
        .await
        .unwrap();

    assert_eq!(
        text_and_drafts(&b, &space, &x).await,
        (Some("XabcY".into()), "XabcY".into(), 0)
    );
    a.shutdown();
    b.shutdown();
}

/// A makes a block that reads "from A", and B, which has synced with A
/// before, pulls it. Returns `(a, b, space, block)`.
async fn a_block_a_peer_made() -> (Device, Device, SpaceId, BlockId) {
    let (a, b, space, page, _x) = paired(Boot::Replay).await;
    agaric_store::peer_refs::upsert_peer_ref(&b.pool, DEV_A)
        .await
        .unwrap();
    let block = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "from A".into(),
        Some(page),
        None,
    )
    .await
    .unwrap()
    .id;
    b.pull(&a, &space).await;
    (a, b, space, block)
}

/// B's editor on the block autosaves ", typed on B" after A's words.
async fn type_on_b(b: &Device, block: &BlockId) {
    agaric_engine::draft::save_draft(
        &b.pool,
        DEV_B,
        block.as_str(),
        "from A, typed on B",
        Some("from A"),
    )
    .await
    .unwrap();
}

/// B's editor leaves the block, which discards its draft.
async fn leave_the_block(b: &Device, block: &BlockId) {
    agaric_engine::draft::discard_draft(&b.pool, b.mat.loro_state(), DEV_B, block)
        .await
        .unwrap();
}

/// B is killed and boots by replaying, so its engine no longer holds the
/// block A made, and its row does.
async fn replay_boot_that_loses_the_block(b: &mut Device, space: &SpaceId, block: &BlockId) {
    b.kill_and_boot().await;
    assert_eq!(b.engine_content(space, block), None, "the fixture");
}

/// How many edits of `block` B wrote to its op log.
async fn edits_written(b: &Device, block: &BlockId) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log \
          WHERE block_id = ? AND op_type = 'edit_block' AND device_id = ?",
    )
    .bind(block.as_str())
    .bind(DEV_B)
    .fetch_one(&b.pool)
    .await
    .unwrap()
}

/// The typed words in the row, none in the engine, and the draft kept.
fn shown_and_kept() -> (Option<String>, String, i64) {
    (None, "from A, typed on B".into(), 1)
}

/// The typed words in the engine and the row, and no draft left.
fn written(text: &str) -> (Option<String>, String, i64) {
    (Some(text.into()), text.into(), 0)
}

/// B types in A's block and is killed before the save. The replay boot shows
/// the words and keeps the draft, a second boot writes nothing more, and the
/// sync that brings the block writes the words where A gets them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_recovered_while_the_engine_lacks_its_block_is_written_by_the_sync_that_brings_it()
{
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    type_on_b(&b, &block).await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());

    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());

    b.pull(&a, &space).await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, typed on B")
    );
    assert_eq!(edits_written(&b, &block).await, 1, "one edit for two boots");
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();
    assert_eq!(a.sql_content(&block).await, "from A, typed on B");
    a.shutdown();
    b.shutdown();
}

/// What A wrote to the block in the meantime is kept beside the draft's
/// words, and a boot after the sync leaves both as they are.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_that_waited_for_its_block_keeps_what_the_peer_wrote_since() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    type_on_b(&b, &block).await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "From A".into())
        .await
        .unwrap();

    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    b.save().await;
    b.kill_and_boot().await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("From A, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// B types in A's block after the replay boot and moves to another block,
/// which flushes the draft: it is shown and kept in the same way, however
/// often it is flushed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_flushed_while_the_engine_lacks_its_block_is_written_by_the_sync_that_brings_it() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    type_on_b(&b, &block).await;

    crate::commands::flush_draft_inner(&b.pool, DEV_B, block.clone(), &b.mat)
        .await
        .unwrap();
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());
    let flushed = crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();
    assert_eq!(flushed.flushed, 0, "nothing left to write");
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());
    assert_eq!(
        edits_written(&b, &block).await,
        1,
        "one edit for two flushes"
    );

    b.pull(&a, &space).await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// A's edit reached B's row while B typed, so the draft is merged with it when
/// the replay boot writes it. The flush every start runs, and the next boot,
/// find that text in the row and write nothing more, and the sync that brings
/// the block, which A has changed again, adds only what B typed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_draft_merged_with_a_peers_edit_is_written_once() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    type_on_b(&b, &block).await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "From A".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;
    let merged_and_kept = (None, "From A, typed on B".to_owned(), 1);

    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    let flushed = crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();
    assert_eq!(flushed.flushed, 0, "nothing left to write");
    assert_eq!(text_and_drafts(&b, &space, &block).await, merged_and_kept);
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, merged_and_kept);
    assert_eq!(edits_written(&b, &block).await, 1, "one edit for it all");

    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "Now From A".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;
    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("Now From A, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// A draft that names no text it was typed from is written whole. Once it
/// has waited it is the change from the row it was written over, so what A
/// wrote since is kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_draft_with_no_base_keeps_what_the_peer_wrote_since() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    agaric_engine::draft::save_draft(&b.pool, DEV_B, block.as_str(), "from A, typed on B", None)
        .await
        .unwrap();
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());
    let a_went_on = "from A, and A went on";
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), a_went_on.into())
        .await
        .unwrap();

    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, and A went on, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// The editor discards the draft of every block it leaves. One that waits
/// for its block is kept, and one whose block the engine holds is not,
/// whatever it reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_that_waits_for_its_block_outlives_the_editor_leaving_the_block() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    type_on_b(&b, &block).await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;

    leave_the_block(&b, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());

    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    agaric_engine::draft::save_draft(&b.pool, DEV_B, block.as_str(), "from A", Some("from A"))
        .await
        .unwrap();
    leave_the_block(&b, &block).await;
    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// B's editor, opened on `base`, saves `text` in the block.
async fn save_on_b(b: &Device, block: &BlockId, base: &str, text: &str) {
    edit_block_inner_with_base(
        &b.pool,
        DEV_B,
        &b.mat,
        block.clone(),
        text.into(),
        Some(base.into()),
    )
    .await
    .unwrap();
}

/// What the block reads on A once A has pulled from B.
async fn text_on_a(a: &Device, b: &Device, space: &SpaceId, block: &BlockId) -> String {
    a.pull(b, space).await;
    a.sql_content(block).await
}

/// B's replay boot lost A's block from the engine, B saves " world" in it, and
/// the sync brings the block: the words are in the row, the engine and on A,
/// written by the one edit the user made.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_saved_while_the_engine_lacks_its_block_is_written_when_a_sync_brings_it() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    save_on_b(&b, &block, "from A", "from A, typed on B").await;
    leave_the_block(&b, &block).await;

    b.pull(&a, &space).await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, typed on B")
    );
    assert_eq!(edits_written(&b, &block).await, 1);
    assert_eq!(
        text_on_a(&a, &b, &space, &block).await,
        "from A, typed on B"
    );
    a.shutdown();
    b.shutdown();
}

/// A changed the block since: B's saves are merged with that against the text
/// both had, however many they were. Where both changed the same words, both
/// are there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_saved_while_the_engine_lacks_its_block_keeps_what_the_peer_wrote_since() {
    for (on_a, on_b, both) in [
        (
            "From A",
            ["from A, typed", "from A, typed on B"],
            "From A, typed on B",
        ),
        (
            "from A!",
            ["from A, typed", "from A, typed on B"],
            "from A!, typed on B",
        ),
        (
            "from the phone",
            ["from B", "from B now"],
            "from the phone B now",
        ),
    ] {
        let (a, mut b, space, block) = a_block_a_peer_made().await;
        replay_boot_that_loses_the_block(&mut b, &space, &block).await;
        save_on_b(&b, &block, "from A", on_b[0]).await;
        save_on_b(&b, &block, on_b[0], on_b[1]).await;
        edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), on_a.into())
            .await
            .unwrap();

        b.pull(&a, &space).await;

        assert_eq!(text_and_drafts(&b, &space, &block).await, written(both));
        assert_eq!(text_on_a(&a, &b, &space, &block).await, both);
        a.shutdown();
        b.shutdown();
    }
}

/// Once the block has arrived an edit reaches the engine as any does, and a
/// later sync finds nothing kept of the earlier one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_made_after_the_sync_brought_the_block_is_an_ordinary_one() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    save_on_b(&b, &block, "from A", "from A, typed on B").await;
    b.pull(&a, &space).await;

    save_on_b(&b, &block, "from A, typed on B", "from A").await;
    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A"),
        "nothing is kept of an edit the engine took"
    );
    assert_eq!(text_on_a(&a, &b, &space, &block).await, "from A");
    b.pull(&a, &space).await;

    assert_eq!(text_and_drafts(&b, &space, &block).await, written("from A"));
    a.shutdown();
    b.shutdown();
}

/// B's editor, opened on `base`, autosaves `text`.
async fn autosave_on_b(b: &Device, block: &BlockId, base: &str, text: &str) {
    let state = b.mat.loro_state();
    agaric_engine::draft::autosave_draft(&b.pool, state, DEV_B, block, text, Some(base))
        .await
        .unwrap();
}

/// B saved ", typed" in the block its engine lacks, its editor has since
/// typed " on B" that only the autosave holds, and A has made it "From A".
async fn typed_on_after_a_save_the_engine_did_not_take() -> (Device, Device, SpaceId, BlockId) {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    save_on_b(&b, &block, "from A", "from A, typed").await;
    autosave_on_b(&b, &block, "from A, typed", "from A, typed on B").await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "From A".into())
        .await
        .unwrap();
    (a, b, space, block)
}

/// The sync brings the block under the open editor: what was saved is merged,
/// and what was not is still the editor's to save.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typing_over_a_kept_edit_is_saved_after_the_sync_that_brings_the_block() {
    let (a, b, space, block) = typed_on_after_a_save_the_engine_did_not_take().await;

    b.pull(&a, &space).await;
    let saved = "From A, typed";
    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        (Some(saved.into()), saved.into(), 1)
    );
    crate::commands::flush_draft_inner(&b.pool, DEV_B, block.clone(), &b.mat)
        .await
        .unwrap();

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("From A, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// The editor goes away with the typing unsaved, before the sync: it is
/// flushed, or left to the next start. The row has it once and so has the
/// block the sync brings.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typing_over_a_kept_edit_is_flushed_once_before_the_sync() {
    for killed in [false, true] {
        let (a, mut b, space, block) = typed_on_after_a_save_the_engine_did_not_take().await;
        if killed {
            replay_boot_that_loses_the_block(&mut b, &space, &block).await;
        } else {
            crate::commands::flush_draft_inner(&b.pool, DEV_B, block.clone(), &b.mat)
                .await
                .unwrap();
        }
        assert_eq!(text_and_drafts(&b, &space, &block).await, shown_and_kept());

        b.pull(&a, &space).await;

        assert_eq!(
            text_and_drafts(&b, &space, &block).await,
            written("From A, typed on B"),
            "killed: {killed}"
        );
        a.shutdown();
        b.shutdown();
    }
}

/// The editor takes the typing back and leaves: what was saved before it is
/// still kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typing_over_a_kept_edit_that_is_taken_back_leaves_the_kept_edit() {
    let (a, b, space, block) = typed_on_after_a_save_the_engine_did_not_take().await;

    leave_the_block(&b, &block).await;
    b.pull(&a, &space).await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("From A, typed")
    );
    a.shutdown();
    b.shutdown();
}

/// B has no peer left to bring the block, so the typing after a save is
/// written on the text it was typed on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typing_after_a_save_is_written_once_on_a_device_with_no_peer() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    sqlx::query("DELETE FROM peer_refs")
        .execute(&b.pool)
        .await
        .unwrap();
    autosave_on_b(&b, &block, "from A", "from A, ty").await;
    save_on_b(&b, &block, "from A", "from A, typed").await;
    autosave_on_b(&b, &block, "from A, typed", "from A, typed on B").await;

    crate::commands::flush_draft_inner(&b.pool, DEV_B, block.clone(), &b.mat)
        .await
        .unwrap();

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        (None, "from A, typed on B".into(), 0)
    );
    a.shutdown();
    b.shutdown();
}

async fn move_to_another_space_on_b(b: &Device, page: &str) {
    let other = create_space_inner(&b.pool, DEV_B, &b.mat, "Other".into(), None)
        .await
        .unwrap();
    set_property_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        page.into(),
        "space".into(),
        None,
        None,
        None,
        Some(other.as_str().into()),
        None,
        None,
    )
    .await
    .unwrap();
}

/// Moving the page to another space puts B's rows in the engine, the saved edit
/// with them: no flush after the next sync makes that edit again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_kept_edit_is_done_once_a_space_move_puts_its_block_in_the_engine() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    save_on_b(&b, &block, "from A", "from A, typed on B").await;
    let page: String = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(block.as_str())
        .fetch_one(&b.pool)
        .await
        .unwrap();
    move_to_another_space_on_b(&b, &page).await;
    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A, typed on B")
    );
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "from A!".into())
        .await
        .unwrap();

    b.pull(&a, &space).await;
    crate::commands::flush_all_drafts_inner(&b.pool, DEV_B, &b.mat)
        .await
        .unwrap();

    let text = b.sql_content(&block).await;
    assert_eq!(text.matches(", typed on B").count(), 1, "{text}");
    a.shutdown();
    b.shutdown();
}

/// The replay boot puts a page B had moved back in the engine from its rows,
/// before it writes what B was typing: that is still written beside the edit of
/// A that reached the row meanwhile, not over it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replayed_space_move_leaves_the_typing_a_change_from_its_own_base() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    let page: String = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(block.as_str())
        .fetch_one(&b.pool)
        .await
        .unwrap();
    move_to_another_space_on_b(&b, &page).await;
    autosave_on_b(&b, &block, "from A", "from A, typed on B").await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "FROM A".into())
        .await
        .unwrap();
    b.pull(&a, &space).await;

    b.kill_and_boot().await;
    b.pull(&a, &space).await;

    assert_eq!(b.sql_content(&block).await, "FROM A, typed on B");
    a.shutdown();
    b.shutdown();
}

/// The draft of a block the engine holds is the editor's: a sync that brings
/// the peer's edit of the block does not write B's saved words a second time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_left_by_a_save_is_not_merged_into_a_block_the_engine_holds() {
    let (a, b, space, block) = a_block_a_peer_made().await;
    autosave_on_b(&b, &block, "from A", "from A, ty").await;
    save_on_b(&b, &block, "from A", "from A, typed").await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "From A".into())
        .await
        .unwrap();

    b.pull(&a, &space).await;

    assert_eq!(b.sql_content(&block).await, "From A, typed");
    a.shutdown();
    b.shutdown();
}

/// B takes back its last edit of the block while its engine lacks it, one it
/// made since the start that lost the block or one from before, which A never
/// got: nothing is left to write, and no later flush makes the edit again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undo_while_the_engine_lacks_its_block_leaves_nothing_to_write() {
    for before_the_boot in [true, false] {
        let (a, mut b, space, block) = a_block_a_peer_made().await;
        if before_the_boot {
            save_on_b(&b, &block, "from A", "from A, typed on B").await;
        }
        replay_boot_that_loses_the_block(&mut b, &space, &block).await;
        if !before_the_boot {
            save_on_b(&b, &block, "from A", "from A, typed on B").await;
        }
        let seq =
            sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE block_id = ? AND device_id = ?")
                .bind(block.as_str())
                .bind(DEV_B)
                .fetch_one(&b.pool)
                .await
                .unwrap();
        let op = agaric_store::op::OpRef {
            device_id: DEV_B.into(),
            seq,
        };
        crate::commands::undo_op_inner(&b.pool, DEV_B, &b.mat, op)
            .await
            .unwrap();
        assert_eq!(b.sql_content(&block).await, "from A", "the fixture");

        b.pull(&a, &space).await;

        assert_eq!(
            text_and_drafts(&b, &space, &block).await,
            written("from A"),
            "edited before the boot: {before_the_boot}"
        );
        assert_eq!(text_on_a(&a, &b, &space, &block).await, "from A");
        a.shutdown();
        b.shutdown();
    }
}

/// The import that brings the block merges the kept edit and cannot write its
/// rows. The edit is in what it saved of the engine, so nothing makes it a
/// second time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_kept_edit_is_written_once_when_the_import_that_merged_it_fails() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    save_on_b(&b, &block, "from A", "from A, typed on B").await;
    edit_block_inner(&a.pool, DEV_A, &a.mat, block.clone(), "from A!".into())
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER no_rows BEFORE DELETE ON loro_sync_inbox \
         BEGIN SELECT RAISE(ABORT, 'no rows today'); END",
    )
    .execute(&b.pool)
    .await
    .unwrap();
    let vv = b.mat.loro_state().registry.loro_vv(&doc_of(&space));
    let from = &a.mat.loro_state().registry;
    let news = prepare_outgoing(&a.pool, from, &doc_of(&space), DEV_A, vv.as_deref())
        .await
        .unwrap();
    apply_remote(&b.pool, &b.mat.loro_state().registry, DEV_B, news)
        .await
        .expect_err("the projection fails");
    sqlx::query("DROP TRIGGER no_rows")
        .execute(&b.pool)
        .await
        .unwrap();

    b.boot = Boot::SavedRows;
    b.kill_and_boot().await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        written("from A!, typed on B")
    );
    a.shutdown();
    b.shutdown();
}

/// Text typed in such a block and taken out again before the editor leaves
/// is a draft of text the row does not hold: it is discarded, or the next
/// write-back would put the text back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_of_text_taken_back_is_discarded_though_the_engine_lacks_its_block() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    replay_boot_that_loses_the_block(&mut b, &space, &block).await;
    agaric_engine::draft::save_draft(
        &b.pool,
        DEV_B,
        block.as_str(),
        "from A #oops",
        Some("from A"),
    )
    .await
    .unwrap();

    leave_the_block(&b, &block).await;

    assert_eq!(
        text_and_drafts(&b, &space, &block).await,
        (None, "from A".into(), 0)
    );
    a.shutdown();
    b.shutdown();
}

/// On a device with no peer nothing can bring the block: the draft is done
/// once its words are in the row, and one typed later is discarded when the
/// editor leaves the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_draft_does_not_wait_for_its_block_on_a_device_with_no_peer() {
    let (a, mut b, space, block) = a_block_a_peer_made().await;
    agaric_store::peer_refs::delete_peer_ref(&b.pool, DEV_A)
        .await
        .unwrap();
    type_on_b(&b, &block).await;

    replay_boot_that_loses_the_block(&mut b, &space, &block).await;

    let done = (None, "from A, typed on B".to_owned(), 0);
    assert_eq!(text_and_drafts(&b, &space, &block).await, done);
    type_on_b(&b, &block).await;
    leave_the_block(&b, &block).await;
    assert_eq!(text_and_drafts(&b, &space, &block).await, done);
    a.shutdown();
    b.shutdown();
}

/// B's last own op edits X; A then rewrites X and B's session brings
/// that in. A restart of B must leave A's text alone.
async fn a_restart_keeps_a_peers_edit_made_after_this_devices_last_op_6521(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    edit_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), "abcB".into())
        .await
        .unwrap();
    b.save().await;
    a.pull(&b, &space).await;
    edit_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        x.clone(),
        "abcB, and A went on".into(),
    )
    .await
    .unwrap();
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    assert_eq!(
        b.sql_content(&x).await,
        "abcB, and A went on",
        "the fixture"
    );

    b.kill_and_boot().await;

    assert_eq!(
        (
            b.engine_content(&space, &x).as_deref(),
            b.sql_content(&x).await.as_str()
        ),
        (Some("abcB, and A went on"), "abcB, and A went on"),
        "B still holds A's text after the restart"
    );
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();
    assert_eq!(
        a.sql_content(&x).await,
        "abcB, and A went on",
        "and B's restart sent A nothing that undoes it"
    );
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_restart_keeps_a_peers_edit_made_after_this_devices_last_op_6521);

/// The same when B's rows were saved and its cursor did not move, as
/// a direct `save_all_engines` leaves them and as a kill between a pass's rows
/// and its cursor move does. B's edit of X
/// is then after the cursor and in the rows, next to A's later edit.
async fn a_restart_with_rows_saved_and_the_cursor_behind_keeps_a_peers_edit_6521(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    edit_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), "abcB".into())
        .await
        .unwrap();
    a.pull(&b, &space).await;
    edit_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        x.clone(),
        "abcB, and A went on".into(),
    )
    .await
    .unwrap();
    b.pull(&a, &space).await;
    agaric_engine::loro::snapshot::save_all_engines(&b.pool, &b.mat.loro_state().registry).await;
    assert_eq!(
        b.sql_content(&x).await,
        "abcB, and A went on",
        "the fixture"
    );

    b.kill_and_boot().await;

    assert_eq!(
        (
            b.engine_content(&space, &x).as_deref(),
            b.sql_content(&x).await.as_str()
        ),
        (Some("abcB, and A went on"), "abcB, and A went on"),
        "B still holds A's text after the restart"
    );
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();
    assert_eq!(
        a.sql_content(&x).await,
        "abcB, and A went on",
        "and B's restart sent A nothing that undoes it"
    );
    a.shutdown();
    b.shutdown();
}
under_both_boots!(a_restart_with_rows_saved_and_the_cursor_behind_keeps_a_peers_edit_6521);

/// The same for a property, where the replayed write would win as the
/// newer one: B's last own op sets a value, A changes it afterwards, and B's
/// session saves that.
async fn a_restart_keeps_a_peers_property_write_made_after_this_devices_last_op_6521(boot: Boot) {
    let (a, mut b, space, _page, x) = paired(boot).await;
    let set_effort = async |device: &Device, value: &str| {
        set_property_inner(
            &device.pool,
            device.id,
            &device.mat,
            x.to_string().into(),
            "effort".into(),
            Some(value.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
    };
    set_effort(&b, "1h").await;
    b.save().await;
    a.pull(&b, &space).await;
    set_effort(&a, "2h").await;
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;

    b.kill_and_boot().await;
    a.pull(&b, &space).await;
    a.mat.flush_background().await.unwrap();

    let effort = async |device: &Device| -> Option<String> {
        sqlx::query_scalar(
            "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'effort'",
        )
        .bind(x.as_str())
        .fetch_one(&device.pool)
        .await
        .unwrap()
    };
    assert_eq!(
        (effort(&b).await.as_deref(), effort(&a).await.as_deref()),
        (Some("2h"), Some("2h")),
        "A's value stands on B and on A"
    );
    a.shutdown();
    b.shutdown();
}
under_both_boots!(a_restart_keeps_a_peers_property_write_made_after_this_devices_last_op_6521);

/// A trashes D, then Y beside it, then their parent X. A then restores D: X
/// comes back with it, and Y, which was deleted on its own, stays in the
/// Trash, on B as well, which imported the deletes before the restore.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_imported_restore_leaves_a_sibling_deleted_on_its_own_in_the_trash() {
    let (a, b, space, _page, x) = paired(Boot::SavedRows).await;
    let pull = async || {
        b.pull(&a, &space).await;
        b.mat.flush_inbound_rebuilds().await.unwrap();
    };
    let child = async |text: &str| {
        create_block_inner(
            &a.pool,
            DEV_A,
            &a.mat,
            "content".into(),
            text.into(),
            Some(x.clone()),
            None,
        )
        .await
        .unwrap()
        .id
    };
    let d = child("d").await;
    let y = child("y").await;
    let deleted_at = async |device: &Device, id: &BlockId| -> Option<i64> {
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(id.as_str())
            .fetch_one(&device.pool)
            .await
            .unwrap()
    };

    delete_block_inner(&a.pool, DEV_A, &a.mat, d.clone())
        .await
        .unwrap();
    let d_deleted_at = deleted_at(&a, &d).await.unwrap();
    delete_block_inner(&a.pool, DEV_A, &a.mat, y.clone())
        .await
        .unwrap();
    delete_block_inner(&a.pool, DEV_A, &a.mat, x.clone())
        .await
        .unwrap();
    pull().await;
    restore_block_inner(&a.pool, DEV_A, &a.mat, d.clone(), d_deleted_at)
        .await
        .unwrap();
    pull().await;

    let y_on_a = deleted_at(&a, &y).await;
    assert!(y_on_a.is_some(), "seed: Y stays in A's Trash");
    assert_eq!(
        [
            deleted_at(&b, &x).await,
            deleted_at(&b, &d).await,
            deleted_at(&b, &y).await
        ],
        [None, None, y_on_a],
        "X and D are back on B, and Y is in its Trash as on A"
    );
    a.shutdown();
    b.shutdown();
}

/// Which of `blocks` search finds by their text.
async fn searchable(device: &Device, blocks: [&BlockId; 2]) -> [bool; 2] {
    let mut found = [false; 2];
    for (found, block) in found.iter_mut().zip(blocks) {
        *found = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM fts_blocks WHERE block_id = ?)")
            .bind(block.as_str())
            .fetch_one(&device.pool)
            .await
            .unwrap();
    }
    found
}

/// B deletes X, then its page, and restores X, which brings the page back. A
/// kill follows before the cursor has moved past the deletes, and boot
/// repeats their index work: the page keeps its search row.
async fn a_page_its_block_s_restore_brought_back_is_found_after_a_kill(boot: Boot) {
    let (a, mut b, _space, page, x) = paired(boot).await;
    let delete = async |block: &BlockId| {
        delete_block_inner(&b.pool, DEV_B, &b.mat, block.clone())
            .await
            .unwrap()
            .deleted_at
    };
    let x_deleted_at = delete(&x).await;
    delete(&page).await;
    restore_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), x_deleted_at)
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    assert_eq!(
        searchable(&b, [&page, &x]).await,
        [true, true],
        "the fixture: both are found before the kill"
    );

    b.kill_and_boot().await;

    assert_eq!(searchable(&b, [&page, &x]).await, [true, true]);
    a.shutdown();
    b.shutdown();
}
under_both_boots!(a_page_its_block_s_restore_brought_back_is_found_after_a_kill);

/// B deletes the page and A, which has pulled that, restores it. B pulls the
/// restore and is killed: B's own delete is the last op it repeats, and the
/// page is not in the Trash.
async fn a_page_the_other_device_restored_is_found_after_a_kill(boot: Boot) {
    let (a, mut b, space, page, x) = paired(boot).await;
    let deleted_at = delete_block_inner(&b.pool, DEV_B, &b.mat, page.clone())
        .await
        .unwrap()
        .deleted_at;
    a.pull(&b, &space).await;
    restore_block_inner(&a.pool, DEV_A, &a.mat, page.clone(), deleted_at)
        .await
        .unwrap();
    b.pull(&a, &space).await;
    b.mat.flush_background().await.unwrap();
    assert_eq!(
        searchable(&b, [&page, &x]).await,
        [true, true],
        "the fixture: both are found before the kill"
    );

    b.kill_and_boot().await;

    assert_eq!(searchable(&b, [&page, &x]).await, [true, true]);
    a.shutdown();
    b.shutdown();
}
under_the_saved_rows_boot!(a_page_the_other_device_restored_is_found_after_a_kill);

// ---------------------------------------------------------------------------
// The boot from saved rows against the boot it replaced
// ---------------------------------------------------------------------------

type EngineState = std::collections::BTreeMap<String, Vec<String>>;

/// The blocks one of two engine states holds and the other does not, each
/// under its space and the side that holds it.
fn engine_differences(booted: &EngineState, held: &EngineState) -> Vec<String> {
    let mut differences = Vec::new();
    for (side, here, there) in [("booted", booted, held), ("held", held, booted)] {
        for (space, blocks) in here {
            let other = there.get(space);
            if other.is_none() {
                differences.push(format!("{side} only: space {space}"));
            }
            let other = other.map_or_default(Vec::as_slice);
            for block in blocks.iter().filter(|block| !other.contains(block)) {
                differences.push(format!("{side} only, in {space}: {block}"));
            }
        }
    }
    differences
}

/// Boot `b`'s database both ways after a kill, and check the boot from saved
/// rows against what the dead process held and against the replay boot.
async fn assert_both_boots_restore(b: &mut Device, what: &str) -> Device {
    let held = b.engine_state();
    let sql = b.sql_state(true).await;
    let unranked = b.sql_state(false).await;
    let replayed = b.kill_and_boot_both_ways().await;
    assert_eq!(
        engine_differences(&b.engine_state(), &held),
        Vec::<String>::new(),
        "{what}: the boot from saved rows builds the engines the dead process held"
    );
    assert_eq!(
        engine_differences(&replayed.engine_state(), &held),
        Vec::<String>::new(),
        "{what}: and so does the replay boot"
    );
    assert_eq!(b.sql_state(true).await, sql, "{what}: SQL is as it was");
    // Without the ranks: the replay ends by ranking again every sibling group
    // it touched, which closes the gap a purge leaves in a session's ranks.
    assert_eq!(
        replayed.sql_state(false).await,
        unranked,
        "{what}: after the replay boot too"
    );
    replayed
}

/// B's own writes on what it pulled from A: an edit of X, a new block under
/// the page with a property, and a block it then deletes.
async fn local_writes(b: &Device, page: &BlockId, x: &BlockId, text: &str) -> BlockId {
    edit_block_inner(&b.pool, b.id, &b.mat, x.clone(), text.into())
        .await
        .unwrap();
    let block = |content: &str| {
        create_block_inner(
            &b.pool,
            b.id,
            &b.mat,
            "content".into(),
            content.into(),
            Some(page.clone()),
            None,
        )
    };
    let kept = block("kept").await.unwrap().id;
    set_todo_state_inner(
        &b.pool,
        b.id,
        &b.mat,
        kept.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    let deleted = block("deleted").await.unwrap().id;
    crate::commands::delete_block_inner(&b.pool, b.id, &b.mat, deleted)
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    kept
}

/// A clean shutdown: the exit pass saved every engine and moved the
/// cursor. Both boots restore the same engines.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_boots_agree_after_a_clean_shutdown_6521() {
    let (a, mut b, _space, page, x) = paired(Boot::SavedRows).await;
    local_writes(&b, &page, &x, "abc, saved at exit").await;
    b.save().await;

    let replayed = assert_both_boots_restore(&mut b, "clean shutdown").await;

    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// A kill between writes and the next pass: the writes are in
/// `loro_doc_delta` rows and, for the replay boot, in the op log.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_boots_agree_after_a_kill_between_a_write_and_the_next_pass_6521() {
    let (a, mut b, _space, page, x) = paired(Boot::SavedRows).await;
    local_writes(&b, &page, &x, "abc, not yet in a snapshot").await;

    let replayed = assert_both_boots_restore(&mut b, "kill before the pass").await;

    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// A kill part-way through a pass: its rows are committed, with the
/// deltas they cover deleted, and the cursor has not moved. More writes
/// followed before the kill.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_boots_agree_after_a_kill_between_a_passes_rows_and_its_cursor_move_6521() {
    let (a, mut b, _space, page, x) = paired(Boot::SavedRows).await;
    local_writes(&b, &page, &x, "abc, in the pass's rows").await;
    agaric_engine::loro::snapshot::save_all_engines(&b.pool, &b.mat.loro_state().registry).await;
    local_writes(&b, &page, &x, "abc, after the pass").await;

    let replayed = assert_both_boots_restore(&mut b, "kill mid-pass").await;

    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// A command that wrote the engine and rolled back, then one that
/// committed: the second reuses the first's op ids. Neither boot holds the
/// rolled-back text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_boots_agree_after_a_rolled_back_command_and_a_committed_one_6521() {
    let (a, mut b, space, _page, x) = paired(Boot::SavedRows).await;
    let state = b.mat.loro_state();
    let mut tx = crate::db::CommandTx::begin_immediate(&b.pool, "test_rolled_back_6521")
        .await
        .unwrap();
    tx.arm_engine_rollback(state);
    crate::commands::blocks::crud::edit_block_in_tx(
        &mut tx,
        state,
        b.id,
        x.as_str().to_owned(),
        "abc, rolled back".into(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        b.engine_content(&space, &x).as_deref(),
        Some("abc, rolled back"),
        "the fixture: the engine held the write before the rollback"
    );
    tx.rollback().await.unwrap();
    edit_block_inner(&b.pool, b.id, &b.mat, x.clone(), "abc, committed".into())
        .await
        .unwrap();

    let replayed = assert_both_boots_restore(&mut b, "rollback then commit").await;

    assert_eq!(
        b.engine_content(&space, &x).as_deref(),
        Some("abc, committed")
    );
    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// A purge: the block is deleted, then purged with the block under
/// it, and is in neither boot's engine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_boots_agree_after_a_purge_6521() {
    let (a, mut b, space, page, x) = paired(Boot::SavedRows).await;
    let purged = local_writes(&b, &page, &x, "abc, beside a purge").await;
    let under_it = create_block_inner(
        &b.pool,
        b.id,
        &b.mat,
        "content".into(),
        "purged with its parent".into(),
        Some(purged.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    crate::commands::delete_block_inner(&b.pool, b.id, &b.mat, purged.clone())
        .await
        .unwrap();
    crate::commands::purge_block_inner(&b.pool, b.id, &b.mat, purged.clone())
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();

    let replayed = assert_both_boots_restore(&mut b, "purge").await;

    for device in [&b, &replayed] {
        assert_eq!(
            (
                device.engine_content(&space, &purged),
                device.engine_content(&space, &under_it)
            ),
            (None, None),
            "the purged blocks are in no engine"
        );
    }
    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// An import from a peer, a local edit on top, then a kill before
/// any pass. The boot from saved rows holds the peer's text: the import's
/// delta committed with its projection. The replay boot does not: it builds
/// from a snapshot without the import and replays the local edit over it, so
/// its engine and SQL disagree until the peer delivers again (the loss the
/// saved rows close; #6525 narrowed it to the length of one pass).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_boot_from_saved_rows_keeps_a_peers_import_the_replay_boot_loses_6521() {
    let (a, mut b, space, page, x) = paired(Boot::SavedRows).await;
    let from_a = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "from A".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    b.pull(&a, &space).await;
    edit_block_inner(&b.pool, b.id, &b.mat, x.clone(), "abc, B went on".into())
        .await
        .unwrap();
    let held = b.engine_state();

    let replayed = b.kill_and_boot_both_ways().await;

    assert_eq!(
        engine_differences(&b.engine_state(), &held),
        Vec::<String>::new(),
        "the boot from saved rows builds the engines the dead process held"
    );
    assert_eq!(b.engine_content(&space, &from_a).as_deref(), Some("from A"));
    assert_eq!(
        b.engine_divergences().await,
        Vec::<(String, String)>::new(),
        "its engines and SQL agree"
    );
    assert_eq!(
        replayed.engine_content(&space, &from_a),
        None,
        "the replay boot's engine lacks what the peer sent after the last pass"
    );
    assert_eq!(
        replayed.sql_content(&from_a).await,
        "from A",
        "while its SQL has it"
    );
    for device in [a, b, replayed] {
        device.shutdown();
    }
}

/// The first boot after the update. The vault's last process was a
/// build whose boot replayed the op log and kept no rows across it: whatever
/// rows it left are deleted, its ops past the snapshot are replayed once, and
/// the boot after that builds from the rows the replay and the session saved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_first_boot_after_the_update_replays_once_6521() {
    let (a, mut b, _space, page, x) = paired(Boot::Replay).await;
    local_writes(&b, &page, &x, "abc, written by the older build").await;
    let held = b.engine_state();
    let rows = async |pool: &SqlitePool| -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta")
            .fetch_one(pool)
            .await
            .unwrap()
    };
    assert!(rows(&b.pool).await > 0, "the fixture: it left rows");

    b.kill_and_boot().await;

    assert_eq!(b.engine_state(), held, "the replay restores its engines");
    assert!(
        agaric_engine::loro::delta::boots_from_saved_rows(&b.pool)
            .await
            .unwrap(),
        "and from here the saved rows hold every engine write"
    );
    b.boot = Boot::SavedRows;
    local_writes(&b, &page, &x, "abc, written by this build").await;
    let held = b.engine_state();
    let saved = rows(&b.pool).await;

    b.kill_and_boot().await;

    assert_eq!(b.engine_state(), held, "the next boot builds from the rows");
    assert_eq!(
        rows(&b.pool).await,
        saved,
        "and keeps them: nothing was replayed, so nothing replaced them"
    );
    a.shutdown();
    b.shutdown();
}

/// Every engine's snapshot row, by space.
async fn snapshot_rows(pool: &SqlitePool) -> Vec<(String, Vec<u8>)> {
    sqlx::query_as("SELECT space_id, snapshot FROM loro_doc_state ORDER BY space_id")
        .fetch_all(pool)
        .await
        .unwrap()
}

/// A kill after any commit loses nothing, with no snapshot pass after
/// the fixture's: after each of B's imports and writes, B is killed and boots
/// with the engines and SQL it held. A session's end writes no snapshot.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_kill_after_any_commit_loses_nothing_6521() {
    let (a, mut b, space, page, x) = paired(Boot::SavedRows).await;
    let snapshots = snapshot_rows(&b.pool).await;
    let kill_and_compare = async |b: &mut Device, step: &str| {
        b.mat.flush_background().await.unwrap();
        let held = (b.engine_state(), b.sql_state(true).await);
        b.kill_and_boot().await;
        assert_eq!(
            engine_differences(&b.engine_state(), &held.0),
            Vec::<String>::new(),
            "after {step}: the engines the dead process held"
        );
        assert_eq!(b.sql_state(true).await, held.1, "after {step}: its SQL");
        assert_eq!(
            snapshot_rows(&b.pool).await,
            snapshots,
            "after {step}: no snapshot was written"
        );
    };

    edit_block_inner(&a.pool, DEV_A, &a.mat, x.clone(), "abcA".into())
        .await
        .unwrap();
    let from_a = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "from A".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    let changed = b.pull(&a, &space).await;
    b.end_session(complete(changed)).await;
    kill_and_compare(&mut b, "an import and the session's end").await;

    edit_block_inner(&b.pool, DEV_B, &b.mat, x.clone(), "abcA, then B".into())
        .await
        .unwrap();
    kill_and_compare(&mut b, "an edit").await;

    let child = create_block_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        "content".into(),
        "B's child".into(),
        Some(from_a.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    set_todo_state_inner(
        &b.pool,
        DEV_B,
        &b.mat,
        child.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    kill_and_compare(&mut b, "a create and a property").await;

    let deleted = delete_block_inner(&b.pool, DEV_B, &b.mat, from_a.clone())
        .await
        .unwrap();
    kill_and_compare(&mut b, "a delete over a cohort").await;

    restore_block_inner(&b.pool, DEV_B, &b.mat, from_a.clone(), deleted.deleted_at)
        .await
        .unwrap();
    kill_and_compare(&mut b, "a restore").await;

    crate::commands::move_block_inner(&b.pool, DEV_B, &b.mat, child.clone(), Some(page), 0)
        .await
        .unwrap();
    kill_and_compare(&mut b, "a move").await;

    edit_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        from_a.clone(),
        "from A, again".into(),
    )
    .await
    .unwrap();
    b.pull(&a, &space).await;
    kill_and_compare(&mut b, "an import on top of B's writes").await;

    assert_eq!(b.sql_content(&from_a).await, "from A, again");
    assert_eq!(
        b.engine_content(&space, &child).as_deref(),
        Some("B's child")
    );
    a.shutdown();
    b.shutdown();
}

/// Why boot still replays the sync inbox. A sync import reaches the
/// engine after its write-ahead inbox slot and before its projection commits;
/// a compaction in between saves the import in the snapshot, and a kill before
/// the projection boots with the import in the engine and not in SQL. The peer
/// will not send it again (B's version vector holds it), so only the slot's
/// replay at boot projects it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_compaction_between_an_import_and_its_projection_is_healed_by_the_inbox_6521() {
    let (a, mut b, space, page, _x) = paired(Boot::SavedRows).await;
    let from_a = create_block_inner(
        &a.pool,
        DEV_A,
        &a.mat,
        "content".into(),
        "from A".into(),
        Some(page),
        None,
    )
    .await
    .unwrap()
    .id;
    let (_, export) = a
        .mat
        .loro_state()
        .registry
        .snapshot_all_engines()
        .into_iter()
        .find(|(s, _)| *s == doc_of(&space))
        .unwrap();
    sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
        .bind(doc_of(&space).as_str())
        .bind(export.unwrap())
        .execute(&b.pool)
        .await
        .unwrap();
    b.import_without_projecting(&a, &space);
    b.save().await;

    b.kill_and_boot().await;

    assert_eq!(b.engine_content(&space, &from_a).as_deref(), Some("from A"));
    let projected: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(from_a.as_str())
        .fetch_optional(&b.pool)
        .await
        .unwrap();
    assert_eq!(
        projected.as_deref(),
        Some("from A"),
        "the inbox replay projected it"
    );
    a.shutdown();
    b.shutdown();
}
