//! What boot leaves running: the one-off cache work, the sweepers, and the
//! maintenance daemon with its jobs.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use crate::cache_gating::boot_cache_gating;
use crate::{change_feed, commands, db, maintenance, materializer, recovery, reminders};

/// Boot-phase 6 — best-effort boot maintenance moved off the synchronous
/// critical path, plus the post-draft-recovery cache refresh.
///
/// The off-critical-path spawn (link-metadata GC, FTS / `block_tag_refs`
/// gating) is created first, then caches for recovered drafts are refreshed
/// synchronously. The vault-wide `page_id` backstop and the orphan-attachment
/// sweep are not boot work: their maintenance jobs run them
/// ([`page_ids_backstop_job`], [`cleanup_orphaned_attachments_tick_job`]).
pub(crate) fn spawn_boot_maintenance(
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
    report: &recovery::RecoveryReport,
) {
    // Move the best-effort boot items off the synchronous critical path. These don't gate
    // any user IPC — link-metadata GC is purely cleanup and the
    // FTS / `block_tag_refs` gating is a one-shot "schedule the
    // rebuild if the table is empty" check (the rebuild itself
    // is already a background materializer task), and the derivation
    // version check queues rebuilds the same way. Releasing the
    // foreground queue earlier means the first user action (a
    // `list_blocks` for the journal) doesn't compete with these
    // maintenance reads. Nothing here depends on `bootstrap_spaces`.
    tauri::async_runtime::spawn(boot_cache_gating(
        pools.write.clone(),
        pools.read.clone(),
        materializer.clone(),
    ));

    // When drafts were recovered before the materializer was
    // created, the targeted FTS / block_links / tags / pages caches
    // are stale for those block_ids. Refresh them now and block until
    // the background queue drains so UI queries after setup never see
    // pre-recovery state.
    if !report.drafts_recovered.is_empty()
        && let Err(e) =
            tauri::async_runtime::block_on(recovery::refresh_caches_for_recovered_drafts(
                &pools.read,
                materializer,
                &report.drafts_recovered,
            ))
    {
        tracing::warn!(
            error = %e,
            drafts = report.drafts_recovered.len(),
            "failed to refresh caches after draft recovery",
        );
    }
}

/// The `wal_checkpoint_truncate` job; its predicate is the
/// canonical pattern described at [`spawn_background_tasks`].
fn wal_checkpoint_truncate_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_wal = lifecycle.clone();
    let wal_write_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "wal_checkpoint_truncate",
        interval: std::time::Duration::from_secs(3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_wal
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = wal_write_pool.clone();
            Box::pin(async move { maintenance::wal_checkpoint_truncate(&pool).await })
        }),
    }
}

/// Issue #157 sub-item C — periodic op-log compaction
/// (24 h, idle predicate, 90-day retention).
fn op_log_compact_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_compact = lifecycle.clone();
    let compact_write_pool = pools.write.clone();
    let materializer_for_compact = materializer.clone();
    maintenance::MaintenanceJob {
        name: "op_log_compact",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: Some(maintenance::IDLE_JOB_GRACE),
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_compact
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = compact_write_pool.clone();
            let mat = materializer_for_compact.clone();
            Box::pin(async move { maintenance::op_log_compact(&pool, &mat).await })
        }),
    }
}

/// Issue #157 sub-item G — periodic PRAGMA optimize. Boot runs none of its
/// own: `last_run: None` makes the daemon's first tick, a minute
/// after boot, the post-migration planner-stats refresh.
fn pragma_optimize_tick_job(pools: &db::DbPools) -> maintenance::MaintenanceJob {
    let optimize_write_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "pragma_optimize_tick",
        interval: std::time::Duration::from_secs(4 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let pool = optimize_write_pool.clone();
            Box::pin(async move { maintenance::pragma_optimize(&pool).await })
        }),
    }
}

/// The daily vault snapshot: each hour, a snapshot if the local day
/// has none yet and none was tried, so the first one is taken a tick after the
/// day's first launch and a session left open over midnight still gets the
/// next day's.
fn daily_snapshot_job(
    db_path: &std::path::Path,
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let db_path = db_path.to_path_buf();
    let pool = pools.write.clone();
    let materializer = materializer.clone();
    let last_attempt_day = Arc::new(std::sync::atomic::AtomicI32::new(0));
    maintenance::MaintenanceJob {
        name: "daily_snapshot",
        interval: std::time::Duration::from_secs(3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let db_path = db_path.clone();
            let pool = pool.clone();
            let materializer = materializer.clone();
            let last_attempt_day = last_attempt_day.clone();
            Box::pin(async move {
                db::daily_snapshot::save_engines_and_snapshot(
                    &db_path,
                    &pool,
                    &materializer,
                    &last_attempt_day,
                )
                .await;
                Ok(())
            })
        }),
    }
}

/// Issue #157 sub-item F — enqueue
/// `CleanupOrphanedAttachments` every 24 h.
fn cleanup_orphaned_attachments_tick_job(
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let materializer_for_cleanup = materializer.clone();
    maintenance::MaintenanceJob {
        name: "cleanup_orphaned_attachments_tick",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = materializer_for_cleanup.clone();
            Box::pin(async move { maintenance::enqueue_cleanup_orphaned_attachments(&mat).await })
        }),
    }
}

/// Issue #157 sub-item J — enqueue `FtsOptimize` every
/// 24 h, gated on `fts_edits_since_optimize > 0`.
fn fts_idle_optimize_job(materializer: &materializer::Materializer) -> maintenance::MaintenanceJob {
    let materializer_for_fts = materializer.clone();
    let materializer_for_fts_predicate = materializer.clone();
    maintenance::MaintenanceJob {
        name: "fts_idle_optimize",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(move || {
            materializer_for_fts_predicate
                .metrics()
                .fts_edits_since_optimize
                .load(std::sync::atomic::Ordering::Acquire)
                > 0
        }),
        run: Box::new(move || {
            let mat = materializer_for_fts.clone();
            Box::pin(async move { maintenance::enqueue_fts_idle_optimize(&mat).await })
        }),
    }
}

/// Issue #157 sub-item E — periodic tombstone purge
/// (24 h cadence, idle predicate, 90-day retention).
fn tombstone_purge_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_tombstone = lifecycle.clone();
    let tombstone_write_pool = pools.write.clone();
    let tombstone_device_id = device_id.to_owned();
    let tombstone_materializer = materializer.clone();
    maintenance::MaintenanceJob {
        name: "tombstone_purge",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: Some(maintenance::IDLE_JOB_GRACE),
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_tombstone
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = tombstone_write_pool.clone();
            let device_id = tombstone_device_id.clone();
            let mat = tombstone_materializer.clone();
            Box::pin(async move { maintenance::tombstone_purge(&pool, &device_id, &mat).await })
        }),
    }
}

/// The vault-wide `page_id` / `space_id` re-derivation (`RebuildPageIds`):
/// the daemon's first tick, about a minute after boot, then daily.
/// Local writes derive both in their own transaction, and every purge and
/// every non-empty inbound sync enqueues this task itself, so what is left
/// for a backstop is a fan-out lost to process death (an inbound sync's is
/// debounced in memory): it need not run in the boot burst, but it must run
/// every session.
fn page_ids_backstop_job(materializer: &materializer::Materializer) -> maintenance::MaintenanceJob {
    let materializer = materializer.clone();
    maintenance::MaintenanceJob {
        name: "page_ids_backstop",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = materializer.clone();
            Box::pin(async move { maintenance::enqueue_rebuild_page_ids(&mat) })
        }),
    }
}

/// Issue #157 sub-item H — projected-agenda midnight
/// refresh (60 s outer tick + always-on predicate;
/// body gates on a local-day-number atomic so the
/// rebuild fires at most once per calendar day).
fn projected_agenda_midnight_job(
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let projected_agenda_materializer = materializer.clone();
    // Boot enqueues its own `RebuildProjectedAgendaCache`, so the first tick
    // waits for the next local day instead of rebuilding a second time.
    let projected_agenda_last_day = Arc::new(std::sync::atomic::AtomicI32::new(
        maintenance::local_day_number(),
    ));
    maintenance::MaintenanceJob {
        name: "projected_agenda_midnight",
        interval: std::time::Duration::from_secs(60),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = projected_agenda_materializer.clone();
            let last_day = projected_agenda_last_day.clone();
            Box::pin(
                async move { maintenance::projected_agenda_midnight_tick(&mat, &last_day).await },
            )
        }),
    }
}

/// Due-today task reminders. Always-on predicate: unlike the
/// WAL and op-log jobs it must NOT gate on `is_foreground`, because a
/// minimised window is exactly when a reminder is useful.
fn reminders_tick_job(pools: &db::DbPools, app: tauri::AppHandle) -> maintenance::MaintenanceJob {
    let reminders_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "reminders_tick",
        interval: maintenance::tick_interval(),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let pool = reminders_pool.clone();
            let app = app.clone();
            Box::pin(async move {
                let notify = commands::notifier::reminder_notifier(app);
                reminders::reminders_tick(&pool, &*notify).await
            })
        }),
    }
}

/// [`spawn_background_tasks`]'s maintenance-daemon job vector, in the order
/// the daemon ticks them.
fn build_maintenance_jobs(
    app: tauri::AppHandle,
    db_path: &std::path::Path,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> Vec<maintenance::MaintenanceJob> {
    vec![
        wal_checkpoint_truncate_job(lifecycle, pools),
        op_log_compact_job(lifecycle, pools, materializer),
        pragma_optimize_tick_job(pools),
        cleanup_orphaned_attachments_tick_job(materializer),
        fts_idle_optimize_job(materializer),
        tombstone_purge_job(lifecycle, pools, device_id, materializer),
        page_ids_backstop_job(materializer),
        projected_agenda_midnight_job(materializer),
        reminders_tick_job(pools, app),
        daily_snapshot_job(db_path, pools, materializer),
    ]
}

/// Boot-phase 8/9/10 — spawn the long-running background tasks: the
/// retry-queue + orphan-drafts sweepers, the maintenance daemon (its job
/// vector built here), and the periodic Loro-snapshot task.
///
/// Each task receives an `Arc<AtomicBool>` shutdown flag that is never set
/// — the flags exist only to keep the spawn signatures stable.
pub(crate) fn spawn_background_tasks(
    app: tauri::AppHandle,
    db_path: &std::path::Path,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) {
    // Spawn the retry-queue sweeper so any per-block tasks
    // persisted by a previous session (or accumulated during this
    // one) get drained on a 60-second cadence. The sweeper uses
    // its own shutdown flag; it dies when this flag is set and
    // re-enqueues rows that have reached their `next_attempt_at`.
    // The flag is never set (no exit handler signals it), so
    // the sweeper observes a constant `false`; it remains a
    // parameter only to keep the spawn signature stable.
    let retry_shutdown = Arc::new(AtomicBool::new(false));
    materializer::retry_queue::spawn_sweeper(
        pools.read.clone(),
        pools.write.clone(),
        materializer.clone(),
        retry_shutdown,
    );

    // Spawn the orphan-drafts sweeper. Drafts whose
    // Parent block has been *soft-deleted* survive the FK
    // (which references the row, not its `deleted_at` column),
    // so without this periodic sweep they would accumulate and
    // surface as phantom drafts in the UI on next boot. The
    // task runs once at boot and then every hour for the
    // process lifetime; cancellation is via the managed
    // shutdown flag, mirroring the retry-queue sweeper above.
    // Flag never set; sweeper observes constant `false`.
    let orphan_drafts_shutdown = Arc::new(AtomicBool::new(false));
    agaric_engine::draft::spawn_orphan_drafts_sweeper(
        pools.write.clone(),
        agaric_engine::draft::ORPHAN_DRAFTS_SWEEP_INTERVAL,
        orphan_drafts_shutdown,
        // `draft` is tauri-free, so the app injects Tauri's
        // runtime spawner (mirrors `agaric_engine::loro::snapshot::spawn_periodic_compaction`).
        |fut| {
            tauri::async_runtime::spawn(fut);
        },
    );

    // One `blocks:changed` per burst of local commits, after their
    // background rebuilds.
    change_feed::spawn(&app, pools.read.clone(), materializer.clone());
    commands::pages::emit_left_out_values(&app, materializer);

    // MaintenanceDaemon, wired with its full job
    // vector (wal_checkpoint_truncate, op_log_compact,
    // pragma_optimize_tick, cleanup_orphaned_attachments_tick,
    // fts_idle_optimize, tombstone_purge,
    // page_ids_backstop, projected_agenda_midnight, reminders_tick,
    // daily_snapshot). New jobs are added by extending
    // this vector without re-wiring the daemon.
    //
    // `wal_checkpoint_truncate_job` illustrates the
    // canonical predicate pattern.
    //
    // The predicate gates on the lifecycle.is_foreground flag —
    // the TRUNCATE checkpoint may briefly block other writers
    // while it compacts the WAL, and the cost is invisible when
    // the app is backgrounded but a noticeable pause if it
    // fires while the user is actively editing. Conservative
    // default: only run while NOT in the foreground. (The
    // PRAGMA itself also returns `busy != 0` when a concurrent
    // writer holds the WAL, so the gating is double-belted.)
    let maintenance_shutdown = Arc::new(AtomicBool::new(false));
    let jobs = build_maintenance_jobs(app, db_path, pools, device_id, materializer, lifecycle);
    // Flag never set; daemon observes constant `false`.
    maintenance::spawn_daemon(jobs, maintenance_shutdown);

    // The engines' delta rows are folded into snapshots once they reach the
    // compaction threshold, and the apply cursor follows the index work.
    // Cancellation is via the managed flag, mirroring the sweepers
    // above.
    // Flag never set; the task observes constant `false`.
    let snapshot_shutdown = Arc::new(AtomicBool::new(false));
    agaric_engine::loro::snapshot::spawn_periodic_compaction(
        pools.write.clone(),
        snapshot_shutdown,
        agaric_engine::loro::snapshot::COMPACTION_CHECK_INTERVAL_SECS,
        materializer.clone(),
        // `agaric-engine` stays tauri-free: the app injects the
        // Tauri async runtime as the executor here.
        |fut| {
            tauri::async_runtime::spawn(fut);
        },
    );
}

#[cfg(test)]
mod page_ids_backstop_tests {
    use super::{db, maintenance, materializer, page_ids_backstop_job, recovery};

    const PAGE: &str = "0000000000000000000PAG5420";
    const CHILD: &str = "0000000000000000000CHL5420";

    async fn page_id_of(pool: &sqlx::SqlitePool, id: &str) -> Option<String> {
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    fn healthy_report() -> recovery::RecoveryReport {
        recovery::RecoveryReport {
            drafts_recovered: Vec::new(),
            drafts_already_flushed: 0,
            duration_ms: 0,
            draft_errors: Vec::new(),
            ops_replayed: 0,
            ops_skipped_idempotent: 0,
            replay_errors: Vec::new(),
            sync_inbox_replayed: 0,
            sync_inbox_quarantined: 0,
            sync_inbox_quarantine_pending: 0,
        }
    }

    /// Boot leaves a stale `page_id` alone; the maintenance job's
    /// first tick re-derives it, with nothing gating it on the app's
    /// foreground state.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_page_id_backstop_runs_on_the_first_tick_not_at_boot_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        for (id, block_type, parent_id, page_id) in [
            (PAGE, "page", None, Some(PAGE)),
            (CHILD, "content", Some(PAGE), None),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, parent_id, page_id) VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(block_type)
            .bind(parent_id)
            .bind(page_id)
            .execute(&pools.write)
            .await
            .unwrap();
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        super::spawn_boot_maintenance(&pools, &mat, &healthy_report());
        mat.flush_background()
            .await
            .expect("drain anything boot queued");
        assert_eq!(
            page_id_of(&pools.read, CHILD).await,
            None,
            "boot must not run the vault-wide page_id rebuild"
        );

        let mut jobs = vec![page_ids_backstop_job(&mat)];
        maintenance::run_tick_at(&mut jobs, tokio::time::Instant::now()).await;
        mat.flush_background().await.expect("drain the first tick");
        assert_eq!(
            page_id_of(&pools.read, CHILD).await.as_deref(),
            Some(PAGE),
            "the daemon's first tick must re-derive the stale page_id"
        );
        mat.shutdown();
    }
}

#[cfg(test)]
mod projected_agenda_midnight_job_tests {
    use super::{maintenance, materializer, projected_agenda_midnight_job};

    /// Boot enqueues its own projected-agenda rebuild, so the job's
    /// first tick, about a minute later, must not enqueue a second. Counted
    /// via `bg_processed` minus the flush barrier.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_first_midnight_tick_after_boot_enqueues_no_rebuild_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        let mat = materializer::Materializer::new(pool);
        let mut jobs = vec![projected_agenda_midnight_job(&mat)];
        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        mat.flush_background()
            .await
            .expect("drain the materializer's startup work");

        let before = load();
        maintenance::run_tick_at(&mut jobs, tokio::time::Instant::now()).await;
        mat.flush_background().await.expect("drain the first tick");
        assert_eq!(
            load() - before,
            1,
            "the first tick must enqueue no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }
}
