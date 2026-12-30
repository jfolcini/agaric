//! Boot's vault phases: open it, recover it, give every page a space, and say
//! what was lost.

use crate::logging::{build_commit, log_build_each_day};
use crate::{db, main_thread, materializer, recovery, repair, soft_delete, spaces};

/// Boot-phase 3 — swap in a daily snapshot whose restore is pending,
/// open the read/write SQLite pools and resolve the persistent device UUID +
/// sync endpoint identity.
///
/// Returns the owned `(pools, device_id, endpoint_secret)`, which the caller
/// threads (by reference, via cheap `Arc` clones) through the rest of boot
/// and finally moves into managed state, and the restore it gave up, if any,
/// for [`surface_recovery_status`].
#[allow(clippy::type_complexity)]
pub(crate) fn init_persistence(
    db_path: &std::path::Path,
    app_data_dir: &std::path::Path,
) -> Result<
    (
        db::DbPools,
        String,
        agaric_sync::transport::SecretKey,
        Option<recovery::RestoreGivenUp>,
    ),
    Box<dyn std::error::Error>,
> {
    // Before anything opens the vault: the pools, the engines and the
    // materializer then only ever see the restored one.
    let restore_given_up =
        tauri::async_runtime::block_on(db::snapshot_restore::restore_pending(db_path))?;

    // Initialize separated read/write pools
    let pools = tauri::async_runtime::block_on(db::init_pools(db_path))?;

    // Read or generate a persistent device UUID
    let device_id_path = app_data_dir.join("device-id");
    let device_id = agaric_sync::device::get_or_create_device_id(&device_id_path)?;

    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        commit = build_commit(),
        platform = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        device_id = %device_id,
        "app started"
    );
    tauri::async_runtime::spawn(log_build_each_day());

    // This device's iroh identity. Loaded rather than generated: it is what
    // `peer_refs.endpoint_id` pins, so a key that changed at boot would make every
    // paired peer stop recognising this device.
    let endpoint_key_path = app_data_dir.join("sync-endpoint.key");
    let endpoint_secret =
        agaric_sync::transport::get_or_create_endpoint_secret(&endpoint_key_path)?;
    tracing::info!(endpoint_id = %endpoint_secret.public(), "sync endpoint identity loaded");

    Ok((pools, device_id, endpoint_secret, restore_given_up))
}

/// Boot-phase 4 — construct the lifecycle hooks + materializer and bind the
/// `app_data_dir` it needs for the orphan-attachment GC.
///
/// The materializer is constructed BEFORE `recover_at_boot` so the
/// boot-time op-log replay path can drive `ApplyOp` tasks through the
/// foreground queue.
pub(crate) fn build_materializer(
    pools: &db::DbPools,
    app_data_dir: &std::path::Path,
) -> (
    agaric_sync::foreground::LifecycleHooks,
    materializer::Materializer,
) {
    use agaric_sync::foreground::LifecycleHooks;
    use materializer::Materializer;

    // Construct the process-wide Loro engine state FIRST and hand
    // it to the materializer as a constructor argument. Engine state
    // therefore exists before the materializer can apply its first op —
    // and before recovery replay (which receives the materializer) — by
    // construction, replacing the old hand-sequenced
    // `shared::init()`-before-recovery comment.
    let loro_state = std::sync::Arc::new(agaric_engine::loro::shared::LoroState::new());

    // Create materializer — bg cache rebuilds read from read pool, write to write pool
    //
    // Wire up the app-lifecycle hooks so the metrics-
    // snapshot task stops emitting debug-level log lines while
    // the app is backgrounded. The sync daemon below gets them
    // through `sync_daemon_lifecycle`.
    let lifecycle = LifecycleHooks::new();
    // `setup` runs outside any tokio runtime, so the materializer
    // binds its startup tasks to Tauri's stored handle.
    let materializer = Materializer::with_read_pool_and_lifecycle(
        pools.write.clone(),
        pools.read.clone(),
        lifecycle.clone(),
        loro_state,
        tauri::async_runtime::handle().inner().clone(),
    );
    // Register `app_data_dir` so the
    // `CleanupOrphanedAttachments` background task can locate
    // the `attachments/` subtree.
    //
    // `MaterializeTask::CleanupOrphanedAttachments` is the only entry point,
    // and every enqueue of it needs this dir, or the sweep silently stops
    // running:
    //   * the 24 h `cleanup_orphaned_attachments_tick` maintenance job, whose
    //     first tick (`last_run: None`) runs about a minute after boot,
    //   * after any `compact_op_log_cmd` that actually purged ops
    //     (`commands::compaction`),
    //   * after a purge (`commands::blocks::crud`).
    // The routine sweep is also what makes #3706 an ordinary outcome rather
    // than a race: a deleted attachment's bytes are normally already
    // reclaimed by the time an undo arrives.
    materializer.set_app_data_dir(app_data_dir.to_path_buf());

    (lifecycle, materializer)
}

/// Boot-phase 5 — synchronous Loro init + rehydrate, crash recovery, and
/// per-space bootstrap. Returns the [`recovery::RecoveryReport`] so the caller
/// can refresh caches for recovered drafts later.
///
/// The peer-epoch load, the snapshot rehydrate, `recover_at_boot` and
/// `bootstrap_spaces` (the "every page belongs to a space" invariant cannot be
/// honoured without it) are boot-fatal; every other step here is best-effort
/// and logs on failure.
pub(crate) fn recover_and_bootstrap(
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> Result<recovery::RecoveryReport, Box<dyn std::error::Error>> {
    use materializer::MaterializeTask;

    // Boot ordering: the `LoroEngine` registry MUST be
    // populated before the materializer dispatches its first op.
    // Recovery (`recover_at_boot` below) replays unmaterialised ops
    // through the materializer, so any op it replays would race a
    // deferred rehydrate and land in an empty engine. #2249: the state
    // itself was constructed BEFORE the materializer (a
    // `Materializer::with_read_pool_and_lifecycle` constructor
    // argument, see `build_materializer`), so "engine state exists
    // pre-recovery" holds by construction; only the epoch load +
    // rehydrate below still run synchronously (via `block_on`) before
    // recovery. The boot-latency cost is one `loro_doc_state` table
    // scan — single-digit ms at typical workspace scales. The periodic
    // flush task is spawned separately (it's a long-running background
    // task; blocking on it would pin boot).
    let loro_state = materializer.loro_state();
    // Install the persisted peer-id epoch BEFORE any engine is
    // constructed (rehydrate below + every lazy `for_doc`). A vault
    // that went through a snapshot RESET or a restore from a daily
    // snapshot carries its own epoch in
    // `app_settings`; deriving the Loro PeerID from it keeps this
    // device off its retired pre-reset peer id, whose (peer, counter)
    // ranges peers still hold. Absent row == epoch 0 == the legacy
    // mapping, so never-reset vaults are byte-for-byte unaffected.
    {
        // `load_peer_epoch` now distinguishes "row absent" (epoch
        // 0, the legitimate never-reset state) from a genuine read
        // FAILURE. A read failure is propagated (after a bounded retry)
        // rather than coerced to 0 — boot fails CLOSED instead of
        // minting every engine under this device's retired pre-reset
        // PeerID and re-forking the (peer, counter) space. A
        // transient single blip is absorbed by the retry inside
        // `load_peer_epoch`; a persistent DB read failure here is
        // correctly boot-fatal (the same DB is unusable for recovery
        // and rehydrate immediately below regardless).
        let peer_epoch = tauri::async_runtime::block_on(
            agaric_engine::loro::peer_epoch::load_peer_epoch(&pools.write),
        )?;
        loro_state.registry.set_peer_epoch(peer_epoch);
        if peer_epoch > 0 {
            tracing::info!(
                peer_epoch,
                "loro: peer-id epoch loaded (#792); engine PeerIDs are \
                 epoch-salted (this vault went through a snapshot RESET or a \
                 restore)",
            );
        }
    }
    // Boot-fatal too: it leaves the vault as it was and says what is wrong.
    let converted = tauri::async_runtime::block_on(
        agaric_engine::loro::snapshot::convert::convert_saved_docs(
            &pools.write,
            &loro_state.registry,
            device_id,
        ),
    )?;
    let started = std::time::Instant::now();
    // Boot-fatal, like the epoch load above. Going on without the vault's
    // document would let the first save overwrite the snapshot this build cannot
    // read, and the periodic save is spawned only after this returns.
    let rehydrated =
        tauri::async_runtime::block_on(agaric_engine::loro::snapshot::rehydrate_registry(
            &pools.write,
            &loro_state.registry,
            device_id,
        ))?;
    tracing::info!(
        rehydrated,
        elapsed_ms = started.elapsed().as_millis(),
        "loro: rehydrated the document from loro_doc_state (pre-recovery)",
    );

    // Run crash recovery before anything else
    // Recovery needs write access
    let report = tauri::async_runtime::block_on(recovery::recover_at_boot(
        &pools.write,
        device_id,
        materializer,
        &loro_state.registry,
    ))?;
    if !report.drafts_recovered.is_empty() {
        tracing::info!(
            count = report.drafts_recovered.len(),
            "recovered unflushed drafts"
        );
    }
    if report.replay_failed() {
        // A wholesale replay failure (corrupted op_log / stuck
        // foreground queue / #412 multi-device abort) means an unbounded
        // set of unmaterialized ops was skipped — the materialized view is
        // stale. This is NOT a routine info: log at error so the degraded
        // boot is greppable, and `surface_recovery_status` (in setup) emits
        // the user-visible signal.
        tracing::error!(
            ops_replayed = report.ops_replayed,
            replay_errors = report.replay_errors.len(),
            errors = ?report.replay_errors,
            "boot op-log replay FAILED — materialized view may be \
             incomplete/stale; user signalled via recovery:degraded (#1255)"
        );
    } else if report.ops_replayed > 0 {
        tracing::info!(
            ops_replayed = report.ops_replayed,
            "replayed unmaterialized ops at boot"
        );
    }

    // Populate projected agenda cache at boot so the first query
    // hits the cache rather than falling back to on-the-fly computation.
    if let Err(e) =
        materializer.try_enqueue_background(MaterializeTask::RebuildProjectedAgendaCache)
    {
        tracing::warn!(error = %e, "failed to enqueue projected agenda cache rebuild at boot");
    }

    bootstrap_spaces_and_sweep(pools, device_id, materializer)?;

    delete_space_docs(pools, converted);

    Ok(report)
}

/// Delete the documents the spaces had, unless this start `converted` them:
/// they are the only other copy until a start has opened the vault from its
/// own document. Best-effort: the next start tries again.
fn delete_space_docs(pools: &db::DbPools, converted: bool) {
    if converted {
        return;
    }
    match tauri::async_runtime::block_on(agaric_engine::loro::snapshot::convert::delete_space_docs(
        &pools.write,
    )) {
        Ok(0) => {}
        Ok(rows) => tracing::info!(rows, "loro: deleted the documents the spaces had (#7967)"),
        Err(e) => {
            tracing::warn!(error = %e, "loro: the documents the spaces had are not deleted");
        }
    }
}

/// Boot-phase 5b — the per-space bootstrap (boot-fatal), then the two
/// best-effort passes that run right after it: the empty-block sweep and
/// the unreachable-content repairs. Split out of [`recover_and_bootstrap`]
/// when the sweep landed.
fn bootstrap_spaces_and_sweep(
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> Result<(), Box<dyn std::error::Error>> {
    let started = std::time::Instant::now();
    // Seed the two default spaces (Personal + Work) in a vault that holds no
    // space, and place every page that has none. Failure is boot-fatal:
    // the app's "every page belongs to a space" invariant cannot be
    // honoured without this step completing.
    if let Err(e) = tauri::async_runtime::block_on(spaces::bootstrap_spaces(
        &pools.write,
        device_id,
        materializer,
    )) {
        tracing::error!(error = %e, "failed to bootstrap spaces — aborting boot");
        return Err(Box::new(e));
    }

    // Soft-delete leaked empty blocks. Best-effort, in a
    // transaction of its own: a cleanup must never keep the app from
    // starting, and it is load-bearing for no invariant. After
    // `bootstrap_spaces` so every candidate's page already has its space.
    tauri::async_runtime::block_on(soft_delete::sweep_leaked_empty_blocks_at_boot(
        &pools.write,
        device_id,
        materializer,
    ));

    // Re-home orphaned content, merge duplicate journal
    // pages. Same contract as the sweep: best-effort, one transaction per
    // repair, never boot-fatal. After the sweep so the bare orphans it
    // deletes are already gone when the orphan repair selects what is left.
    tauri::async_runtime::block_on(repair::repair_unreachable_content_at_boot(
        &pools.write,
        &pools.read,
        device_id,
        materializer,
    ));

    // `block_links` has only ever been maintained incrementally, so every
    // link token written before its block was last re-saved is missing from
    // the graph — and `page_link_cache` / `pages_cache.inbound_link_count`
    // roll up from it, so the user sees it as missing backlinks. One-shot,
    // marker-gated, best-effort like its neighbours. Last, because the
    // repairs above can rehome content and a link's eligibility depends on
    // the source's resolved space.
    match tauri::async_runtime::block_on(agaric_store::cache::backfill_block_links(&pools.write)) {
        Ok(true) => {
            tracing::info!("link-graph backfill ran");
            // The two rollups that read `block_links`. Through the queue, not
            // awaited here: a failed rebuild then persists for retry instead
            // of leaving the backfill's marker set and the rollups stale.
            for task in [
                materializer::MaterializeTask::RebuildPageLinkCache,
                materializer::MaterializeTask::RebuildPagesCacheCounts,
            ] {
                if let Err(e) = materializer.try_enqueue_background(task) {
                    tracing::error!(error = %e, "could not queue a post-backfill rollup rebuild");
                }
            }
        }
        Ok(false) => {}
        Err(e) => tracing::error!(
            error = %e,
            "link-graph backfill failed — boot continues; the next boot retries it"
        ),
    }
    // `_desktop-build.yml` waits for this line before a build is uploaded or signed (BOOT_LINE).
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: space bootstrap, sweep and repairs done"
    );
    Ok(())
}

/// Surface a degraded boot to the user.
///
/// Computes the [`RecoveryStatus`](recovery::RecoveryStatus) from the boot
/// report and the restore boot gave up, stores it in managed state (so the
/// `get_recovery_status` command can backfill a frontend that mounts after
/// boot), and — when the boot-time
/// op-log replay failed wholesale — emits the durable
/// [`EVENT_RECOVERY_DEGRADED`](recovery::EVENT_RECOVERY_DEGRADED) event so
/// the frontend can show a persistent "data may be incomplete" banner.
///
/// This replaces the old silent `tracing::warn!`-and-continue: the app
/// still boots (the `op_log` is canonical, nothing is lost), but the
/// degraded materialized state is now observable instead of invisible.
pub(crate) fn surface_recovery_status<R: tauri::Runtime>(
    app: &tauri::App<R>,
    report: &recovery::RecoveryReport,
    restore_given_up: Option<recovery::RestoreGivenUp>,
) {
    use recovery::{EVENT_RECOVERY_DEGRADED, RecoveryStatusState};
    use tauri::Manager;

    let status = recovery::RecoveryStatus {
        restore_given_up,
        ..report.to_status()
    };

    // Always register the status so `get_recovery_status` resolves managed
    // state even on a healthy boot (returns `degraded = false`).
    app.manage(RecoveryStatusState(std::sync::Mutex::new(status.clone())));

    if !status.degraded {
        return;
    }

    // Emit the durable signal. A late-registering frontend listener that
    // misses this event backfills the same status via `get_recovery_status`
    // on mount (the `useDeepLinkRouter`-style emit + query-on-mount shape).
    main_thread::emit_with(app.handle(), EVENT_RECOVERY_DEGRADED, status, |e| {
        tracing::error!(
            error = %e,
            event = EVENT_RECOVERY_DEGRADED,
            "failed to emit recovery-degraded event — frontend will still \
             backfill via get_recovery_status on mount (#1255)"
        );
    });
}

#[cfg(test)]
mod boot_path_tests {
    /// `(snapshot, updated_at, op_count, applied_through_seq)`.
    type SnapshotRow = (Vec<u8>, i64, i64, i64);

    async fn snapshot_row(pool: &sqlx::SqlitePool) -> SnapshotRow {
        sqlx::query_as(
            "SELECT snapshot, updated_at, op_count, applied_through_seq \
             FROM loro_doc_state WHERE space_id = ?",
        )
        .bind("VAULT")
        .fetch_one(pool)
        .await
        .expect("the seeded loro_doc_state row")
    }

    /// Boot phases 4 and 5 over a vault whose one `loro_doc_state` row holds
    /// `snapshot`: the dialog body a failed boot shows (`None` when boot went
    /// on), and the row before and after.
    fn boot_over_snapshot(snapshot: Vec<u8>) -> (Option<String>, SnapshotRow, SnapshotRow) {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let pools =
            tauri::async_runtime::block_on(crate::db::init_pools(&dir.path().join("notes.db")))
                .expect("migrated pools");
        let before = tauri::async_runtime::block_on(async {
            sqlx::query(
                "INSERT INTO loro_doc_state \
                 (space_id, snapshot, updated_at, op_count, applied_through_seq) \
                 VALUES (?, ?, 1767225600000, 0, 41)",
            )
            .bind("VAULT")
            .bind(snapshot)
            .execute(&pools.write)
            .await
            .expect("seed the row");
            snapshot_row(&pools.write).await
        });
        let (_lifecycle, materializer) = super::build_materializer(&pools, dir.path());
        let failure = super::recover_and_bootstrap(&pools, "dev-6525", &materializer)
            .err()
            .map(|e| crate::boot_failure::boot_failure_dialog_body(&e, None));
        let after = tauri::async_runtime::block_on(snapshot_row(&pools.write));
        (failure, before, after)
    }

    /// An older build that opened this vault used to skip the snapshot it
    /// cannot read, and its next save replaced it with a near-empty one.
    /// Boot stops instead, names the fix, and leaves the row alone.
    #[test]
    fn boot_stops_on_a_snapshot_from_a_newer_build_and_keeps_it_6525() {
        use agaric_engine::loro::engine::{ENGINE_FORMAT_VERSION, LoroEngine};
        let mut engine = LoroEngine::with_peer_id("dev-6525").expect("engine");
        engine
            .apply_create_block("BLOCK_6525", "content", "written by a newer build", None, 0)
            .expect("create");
        let newer = engine
            .export_snapshot_as_format(i64::from(ENGINE_FORMAT_VERSION) + 1)
            .expect("export");

        let (failure, before, after) = boot_over_snapshot(newer);

        let dialog = failure.expect("boot must fail on a snapshot from a newer build");
        assert!(
            dialog.contains("This vault was last opened by a newer version of Agaric")
                && dialog.contains("Install that newer version to open it."),
            "the dialog names the cause and the fix: {dialog}"
        );
        assert_eq!(
            after, before,
            "the refused snapshot row is left byte-identical"
        );
    }

    /// The other arm: bytes that are no snapshot at all also stop boot
    /// (decided on #6525: no rebuild from the op log).
    #[test]
    fn boot_stops_on_an_unreadable_snapshot_and_keeps_it_6525() {
        let (failure, before, after) = boot_over_snapshot(b"not a loro snapshot".to_vec());

        let dialog = failure.expect("boot must fail on an unreadable snapshot");
        assert!(
            dialog.contains("The saved state of this vault cannot be read"),
            "the dialog says what is unreadable: {dialog}"
        );
        assert_eq!(
            after, before,
            "the unreadable snapshot row is left byte-identical"
        );
    }

    /// The restore boot gave up reaches the status the frontend asks for.
    #[test]
    fn the_restore_boot_gave_up_is_in_the_recovery_status() {
        use tauri::Manager;
        let given_up = crate::recovery::RestoreGivenUp {
            reason: "IO error: no room".to_owned(),
            snapshot: "/data/notes.db.daily-2026-03-01".to_owned(),
        };
        let report = crate::recovery::RecoveryReport {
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
        };
        let app = tauri::test::mock_app();
        super::surface_recovery_status(&app, &report, Some(given_up.clone()));
        let status = app.state::<crate::recovery::RecoveryStatusState>();
        assert_eq!(status.0.lock().unwrap().restore_given_up, Some(given_up));
    }

    /// Boot's first phase hands on the restore it gave up: the marker names
    /// a day with no snapshot.
    #[test]
    fn opening_the_vault_reports_the_restore_it_gave_up() {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let db_path = dir.path().join("notes.db");
        std::fs::write(
            dir.path().join("notes.db.restore-pending"),
            "2026-03-03 100\n",
        )
        .expect("a pending restore's marker");

        let (pools, _device_id, _secret, given_up) =
            super::init_persistence(&db_path, dir.path()).expect("the vault opens");

        assert_eq!(
            given_up.map(|given_up| given_up.snapshot),
            Some(
                dir.path()
                    .join("notes.db.daily-2026-03-03")
                    .display()
                    .to_string()
            )
        );
        tauri::async_runtime::block_on(async {
            pools.write.close().await;
            pools.read.close().await;
        });
    }
}
