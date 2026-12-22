use sqlx::SqlitePool;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use agaric_core::error::AppError;
use agaric_engine::draft::{delete_draft, get_all_drafts};
use agaric_engine::materializer::Materializer;
use agaric_store::db::MAX_SQL_PARAMS;

use super::RecoveryReport;
use super::draft_recovery::recover_single_draft;
use super::replay::{
    REPROJECT_DEGRADED_PREFIX, fan_out_ops_past_the_cursor, heal_orphaned_apply_cursor,
    replay_unmaterialized_ops,
};

// ---------------------------------------------------------------------------
// Once-only guard
// ---------------------------------------------------------------------------

/// Once-only flag. The module docs (`recovery/mod.rs`) state that
/// `recover_at_boot` MUST be called exactly once at application start-up,
/// before any user operations are allowed, and is **not safe** to run
/// concurrently with normal user operations. Today every caller honours
/// the contract — but a future Tauri command "force re-run recovery" or
/// a sloppy refactor could corrupt state by interleaving synthetic
/// edit_block ops with real ops.
///
/// This `AtomicBool` enforces the invariant in code rather than relying
/// on convention. The first call flips the flag from `false` to `true`
/// via `compare_exchange`; subsequent calls observe the flag already
/// set and return [`AppError::InvalidOperation`] BEFORE touching the
/// pool. Returning rather than panicking lets the caller decide whether
/// the second call is recoverable (it should not be — but propagating
/// an error preserves the caller's ability to log + telemetry).
///
/// In tests the guard is reset to `false` via [`reset_recovery_guard`]
/// (also `pub(crate)` and `#[cfg(test)]`-gated) so multiple `tokio::test`
/// fixtures can each run their own `recover_at_boot` against a fresh
/// `test_pool()`.
static RECOVERY_DONE: AtomicBool = AtomicBool::new(false);

/// Reset the once-only guard. **Test-only.** Production callers
/// must never reset the flag — the contract is "exactly once per
/// process".
#[cfg(any(test, feature = "test-util"))]
pub fn reset_recovery_guard() {
    RECOVERY_DONE.store(false, Ordering::Release);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Log and record a draft-recovery error. Extracted so the defensive error
/// paths (which require injecting DB failures into individual draft rows) are
/// isolated in one place without hiding the surrounding logic.
fn log_draft_error(draft_errors: &mut Vec<String>, block_id: &str, e: &AppError, context: &str) {
    tracing::error!(block_id, context, error = %e, "draft recovery failed");
    if context == "deleting" {
        draft_errors.push(format!("{block_id} (delete): {e}"));
    } else {
        draft_errors.push(format!("{block_id}: {e}"));
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Run crash-recovery checks. Must be called **before** any user-visible UI.
///
/// See module-level docs for the full sequence and contract.
///
/// # Coverage note
///
/// The per-draft error handling paths (draft recovery failure, draft
/// deletion failure) require database-level failures to trigger and are
/// not exercised in unit tests. These are intentionally defensive and
/// account for a few of the remaining uncovered lines in coverage reports.
#[tracing::instrument(skip_all, err)]
pub async fn recover_at_boot(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    registry: &agaric_engine::loro::registry::LoroEngineRegistry,
) -> Result<RecoveryReport, AppError> {
    // Enforce the once-per-process contract. `compare_exchange`
    // atomically flips `false -> true` on the first call; subsequent
    // calls see `true` and return `InvalidOperation` BEFORE touching
    // the pool. The guard is reset in tests via `reset_recovery_guard`.
    if RECOVERY_DONE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(AppError::InvalidOperation(
            "recover_at_boot called more than once per process — \
             must be called exactly once at start-up before any user \
             operations"
                .to_string(),
        ));
    }

    let start = Instant::now();

    // With the marker set, `rehydrate_registry` built every engine
    // from its saved rows, which hold every op in the log, so no op is applied
    // and the cursor needs no heal. Without it, the engines are the snapshots
    // alone and steps 1 and 1.5 replay the op log past them.
    let mut saved_rows_hold_every_op =
        agaric_engine::loro::delta::boots_from_saved_rows(pool).await?;
    let replay_report = if saved_rows_hold_every_op {
        fan_out_ops_past_the_cursor(pool, materializer).await
    } else {
        heal_and_replay(pool, materializer).await
    };
    // Whether every local op is now in an engine, and so in a saved row.
    let mut every_op_applied = !replay_report
        .replay_errors
        .iter()
        .any(|e| !e.starts_with(REPROJECT_DEGRADED_PREFIX));

    // -----------------------------------------------------------------
    // Step 1.6: replay leftover write-ahead Loro-sync inbox slots.
    //
    // `apply_remote` durably writes each inbound message's raw bytes to
    // `loro_sync_inbox` before importing them, and clears the slot in the
    // SAME tx as the SQL projection. A crash in that window leaves the
    // engine (and the periodically-persisted snapshot) ahead of SQL, but
    // `op_log` never carries remote Loro-only data — so the op-log replay
    // above cannot reconstruct it. Re-running the import+project for each
    // leftover slot reconciles SQL and clears the slot. Placed AFTER the
    // op-log replay and BEFORE the draft loop. The replay also fires
    // the inbound cache/FTS rebuild fan-out for everything it imported,
    // mirroring the live sync path (hence the `materializer` argument).
    //
    // Failures are non-fatal: `replay_sync_inbox` logs + continues per row
    // and a hard error here is swallowed so boot still completes (same
    // "log + continue" philosophy as the op-log replay above).
    // -----------------------------------------------------------------
    let sync_inbox =
        replay_sync_inbox_with_quarantine_census(pool, registry, device_id, materializer).await;

    // -----------------------------------------------------------------
    // Step 2: Walk block_drafts and recover unflushed drafts
    // -----------------------------------------------------------------
    // A draft's op commits before its engine apply, so while one is written
    // back the saved rows do not hold every op: a kill in between must boot
    // through the replay.
    let drafts = get_all_drafts(pool).await?;
    if saved_rows_hold_every_op && !drafts.is_empty() {
        agaric_engine::loro::delta::set_boots_from_saved_rows(pool, false).await?;
        saved_rows_hold_every_op = false;
    }
    let drafts = recover_drafts(pool, device_id, materializer, drafts).await?;
    every_op_applied &= drafts.applied;

    // -----------------------------------------------------------------
    // Step 3: backfill blake3 content_hash for attachment
    // rows that pre-date migration 0093 (or were materialized from a remote
    // AddAttachment op that predates the hash in its payload).
    // Idempotent (only `content_hash IS NULL` rows are touched) and tolerant
    // of a missing file (leaves NULL). Best-effort: a failure is logged and
    // boot continues — the persisted hash is an availability optimization,
    // not a correctness invariant. `app_data_dir` comes from the
    // Materializer, which `lib.rs` sets before boot recovery runs; if it is
    // somehow unset (test harnesses, an early boot path) the backfill is
    // skipped.
    // -----------------------------------------------------------------
    run_attachment_backfills(pool, materializer).await;

    // An op the replay or a draft write-back left out has no other record,
    // so this session's snapshot passes must not record coverage past it. A
    // parked op has its retry-queue row.
    if !every_op_applied {
        registry.boot_left_ops_out();
    }
    // From here on boot may build the engines from their saved rows,
    // unless an op is in the log and in no engine: the replay or a draft
    // write-back did not finish, or an op that exhausted its retries is parked.
    every_op_applied = every_op_applied
        && !agaric_engine::materializer::retry_queue::has_parked_apply_ops(pool).await?;
    if every_op_applied != saved_rows_hold_every_op {
        agaric_engine::loro::delta::set_boots_from_saved_rows(pool, every_op_applied).await?;
    }

    // Elapsed millis for boot recovery won't exceed u64; saturate on overflow.
    let duration_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX);

    tracing::info!(
        duration_ms,
        drafts_recovered = drafts.recovered.len(),
        already_flushed = drafts.already_flushed,
        errors = drafts.errors.len(),
        ops_replayed = replay_report.ops_replayed,
        replay_errors = replay_report.replay_errors.len(),
        "recovery completed"
    );

    Ok(RecoveryReport {
        drafts_recovered: drafts.recovered,
        drafts_already_flushed: drafts.already_flushed,
        duration_ms,
        draft_errors: drafts.errors,
        ops_replayed: replay_report.ops_replayed,
        ops_skipped_idempotent: replay_report.ops_skipped_idempotent,
        replay_errors: replay_report.replay_errors,
        sync_inbox_replayed: sync_inbox.replayed,
        sync_inbox_quarantined: sync_inbox.quarantined,
        sync_inbox_quarantine_pending: sync_inbox.quarantine_pending,
    })
}

/// The boot of a vault whose engines are its snapshots alone: heal the apply
/// cursor, then replay the op log past it into the engines.
async fn heal_and_replay(pool: &SqlitePool, materializer: &Materializer) -> super::ReplayReport {
    // -----------------------------------------------------------------
    // Step 1: self-heal an orphaned apply cursor BEFORE the replay
    // walk. If the persisted Loro snapshot (`loro_doc_state`) is empty
    // while the cursor is non-zero, the engine just rehydrated to empty
    // and the `seq > cursor` walk would replay nothing — leaving every
    // edit/move to fail "block not found". Resetting the cursor to 0
    // makes the replay below rebuild the engine from the full op-log.
    // Non-fatal: a failure here is logged and boot continues (the replay
    // step still runs from whatever cursor survives). That replay may start
    // past ops no engine holds, so the failure is a replay error: the boot
    // is reported degraded and the next one replays again.
    // -----------------------------------------------------------------
    // Silent on success: the heal announces its own rewind, with the readings
    // this call site lacks.
    let heal_error = heal_orphaned_apply_cursor(pool).await.err().map(|e| {
        tracing::warn!(error = %e, "recovery: cursor self-heal failed — continuing");
        format!("cursor heal failed: {e}")
    });

    // -----------------------------------------------------------------
    // Step 1.5: replay unmaterialized ops before draft recovery.
    //
    // Drafts emit synthetic edit_block ops; running drafts before
    // replay would interleave the synthetic ops with the unmaterialized
    // real ops, breaking the sequential apply order. The replay function
    // drains the foreground queue via a Barrier before returning, so
    // step 2's draft path observes a fully-applied state.
    //
    // Replay failures (e.g. a corrupted `op_log` or a stuck foreground
    // queue) are captured into `replay_errors` rather than aborting
    // boot — the same "log + continue" philosophy that the draft loop
    // uses for individual-draft errors. Boot must succeed so the user
    // can at least open the app and recover via UI.
    //
    // The two failure shapes are distinguishable in the report.
    // A WHOLESALE failure lands here in the `Err` arm and is recorded as
    // a single "replay aborted: …" entry. Per-group failures in the
    // end-of-replay dense reproject do NOT abort the replay any more —
    // they arrive inside `Ok(report)` as "reproject degraded (…)" entries
    // (ops applied, cursor advanced, only that group's positions stale).
    // -----------------------------------------------------------------
    let mut report = match replay_unmaterialized_ops(pool, materializer).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = %e, "op-log replay failed — continuing with draft recovery");
            super::ReplayReport {
                ops_replayed: 0,
                ops_skipped_idempotent: 0,
                replay_errors: vec![format!("replay aborted: {e}")],
            }
        }
    };
    report.replay_errors.splice(0..0, heal_error);
    report
}

/// The boot sync-inbox replay, bracketed by the quarantine census.
///
/// Returns the three figures [`RecoveryReport`] carries for this step; a
/// hard failure of the walk itself is swallowed (logged, reported as 0) so
/// boot still completes.
async fn replay_sync_inbox_with_quarantine_census(
    pool: &SqlitePool,
    registry: &agaric_engine::loro::registry::LoroEngineRegistry,
    device_id: &str,
    materializer: &Materializer,
) -> SyncInboxOutcome {
    // Bracket the walk with the quarantine census so the report can say
    // BOTH "n slots gave up this boot" and "n blobs are stuck right now".
    // Boot recovery holds exclusive write access (see the module contract), so
    // nothing else can move rows in or out between these two reads and the
    // delta is exactly what this walk quarantined. A failed census is not worth
    // failing boot over — but it must not INVENT a delta either: a failed
    // "before" read defaulting to 0 would make every pre-existing quarantined
    // blob look like it was quarantined by THIS boot. So the failure is kept as
    // `None` and the delta is reported as 0 (unknown), while the walk's own
    // per-move `tracing::error!` still carries the signal.
    let quarantined_before =
        crate::sync_protocol::loro_sync_quarantine::count_quarantined_slots(pool)
            .await
            .ok();

    let sync_inbox_replayed =
        match super::sync_inbox::replay_sync_inbox(pool, registry, device_id, materializer).await {
            Ok(n) => n,
            Err(e) => {
                tracing::warn!(error = %e, "#535 sync-inbox replay failed — continuing boot");
                0
            }
        };

    let sync_inbox_quarantine_pending =
        crate::sync_protocol::loro_sync_quarantine::count_quarantined_slots(pool)
            .await
            .unwrap_or(quarantined_before.unwrap_or(0));
    let sync_inbox_quarantined = match quarantined_before {
        Some(before) => sync_inbox_quarantine_pending.saturating_sub(before),
        // The "before" census failed, so no honest delta exists. Report 0
        // rather than attributing the whole standing backlog to this boot.
        None => 0,
    };
    if sync_inbox_quarantine_pending > 0 {
        // Mentioned once per boot, because a blob that stopped being retried
        // must not also stop being mentioned — but at a level that matches what
        // happened. Quarantine exists to end "an error every boot forever";
        // emitting an ERROR for an unchanged, already-reported backlog would
        // reinstate exactly that at a coarser grain and train the reader to
        // ignore it.
        // So: ERROR on the boot that MOVED something (a state change, and the
        // moment a human could still act on it), WARN for the standing backlog
        // afterwards. The per-slot move is separately logged at ERROR by
        // `replay_inbox_batch::account_unresolved_slot`.
        if sync_inbox_quarantined > 0 {
            tracing::error!(
                quarantined_this_boot = sync_inbox_quarantined,
                pending = sync_inbox_quarantine_pending,
                "#3226: inbound sync blobs were MOVED to durable quarantine this \
                 boot — their bytes are preserved (#535) but their content never \
                 reached the projection and they are no longer retried; inspect \
                 with loro_sync_quarantine::list_quarantined_slots"
            );
        } else {
            tracing::warn!(
                pending = sync_inbox_quarantine_pending,
                "#3226: inbound sync blobs remain in durable quarantine — their \
                 bytes are preserved (#535) but their content never reached the \
                 projection and they are no longer retried; inspect with \
                 loro_sync_quarantine::list_quarantined_slots"
            );
        }
    }

    SyncInboxOutcome {
        replayed: sync_inbox_replayed,
        quarantined: sync_inbox_quarantined,
        quarantine_pending: sync_inbox_quarantine_pending,
    }
}

/// What the boot sync-inbox step produced, straight into [`RecoveryReport`].
struct SyncInboxOutcome {
    replayed: u64,
    quarantined: u64,
    quarantine_pending: u64,
}

/// Walk `block_drafts` and recover every unflushed draft, deleting only the
/// rows whose recovery succeeded.
async fn recover_drafts(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    drafts: Vec<agaric_engine::draft::Draft>,
) -> Result<DraftRecoveryOutcome, AppError> {
    let mut drafts_recovered: Vec<String> = Vec::new();
    let mut drafts_already_flushed: u64 = 0;
    let mut draft_errors: Vec<String> = Vec::new();
    let mut applied = true;

    let existing_block_ids = live_draft_block_ids(pool, &drafts).await?;

    for draft in &drafts {
        let recovered =
            match recover_single_draft(pool, device_id, materializer, draft, &existing_block_ids)
                .await
            {
                Ok(true) => {
                    drafts_recovered.push(draft.block_id.to_string());
                    true
                }
                Ok(false) => {
                    drafts_already_flushed += 1;
                    true
                }
                Err(e) => {
                    // The one failure that comes after the draft's op has
                    // committed: its engine apply could not be enqueued.
                    applied &= !matches!(e, AppError::Channel(_));
                    log_draft_error(&mut draft_errors, draft.block_id.as_str(), &e, "recovering");
                    false
                }
            };

        // Only delete the draft row when recovery SUCCEEDED.
        //
        // `recover_single_draft` can return `Err` BEFORE its `tx.commit()`
        // (the `parent_valid` SELECT, the supersession COUNT, `find_prev_edit`,
        // or `BEGIN IMMEDIATE` hitting transient WAL-lock contention) — in
        // which case NO synthetic edit op was appended and `blocks.content` was
        // NOT updated, yet the `block_drafts` row is the ONLY surviving copy of
        // the user's unflushed text. Deleting it there converts a recoverable
        // transient DB error into permanent, silent data loss and the next boot
        // has no source row to retry from. Retain the row on `Err` so a later
        // boot (after `reset_recovery_guard`/process restart) retries it.
        //
        // Retention is idempotent in both `Ok` arms and both error positions:
        // - `Ok(true)` — recovered: the synthetic op is committed and
        //   `blocks.content` updated; the draft is stale, delete it.
        // - `Ok(false)` — already flushed / orphan / superseded: no unflushed
        //   text is at risk, delete it.
        // - Post-commit `Err` (enqueue failure): the synthetic op is
        //   already committed, so next boot's seq-anchored supersession check
        //   (draft_recovery.rs) sees `matching_ops > 0` and returns `Ok(false)`
        //   — the retained row is deleted then, no double-apply.
        // - Pre-commit `Err`: nothing was written; retrying next boot is the
        //   whole point.
        //
        // Delete in a separate statement (not in the same tx as the synthetic
        // op). This is safe: `recover_single_draft` timestamps the synthetic op
        // with `now_ms()` and anchors supersession on the op-log seq, so a
        // retried delete is idempotent. (The production `flush_draft` path
        // deletes in-tx; the divergence here is intentional and documented.)
        if recovered && let Err(e) = delete_draft(pool, draft.block_id.as_str()).await {
            log_draft_error(&mut draft_errors, draft.block_id.as_str(), &e, "deleting");
        }
    }

    // Drain the foreground queue so the synthetic ApplyOps enqueued by
    // `recover_single_draft` are fully applied (engine + cursor) before the
    // caller proceeds — `refresh_caches_for_recovered_drafts` and the first
    // user ops must observe a settled state. Non-fatal, same "log +
    // continue" philosophy as the replay step.
    if !drafts_recovered.is_empty()
        && let Err(e) = materializer.flush_foreground().await
    {
        applied = false;
        tracing::warn!(
            error = %e,
            "recovery: failed to drain foreground queue after draft recovery — continuing"
        );
    }

    Ok(DraftRecoveryOutcome {
        recovered: drafts_recovered,
        already_flushed: drafts_already_flushed,
        errors: draft_errors,
        applied,
    })
}

/// What the boot draft-recovery step produced, straight into [`RecoveryReport`].
struct DraftRecoveryOutcome {
    recovered: Vec<String>,
    already_flushed: u64,
    errors: Vec<String>,
    /// Every draft's op that committed has had its engine apply: each was
    /// enqueued, and the foreground queue drained.
    applied: bool,
}

/// The draft block_ids that still exist and are not soft-deleted.
async fn live_draft_block_ids(
    pool: &SqlitePool,
    drafts: &[agaric_engine::draft::Draft],
) -> Result<HashSet<String>, AppError> {
    // Batch-check which draft block_ids still exist (not soft-deleted) in the
    // blocks table. This replaces per-draft SELECT COUNT(*) queries (N+1)
    // with a single IN-clause query.
    //
    // NOTE: sqlx compile-time macros (query!, query_scalar!) don't support
    // dynamic IN clauses, so we use runtime sqlx::query() here. This is
    // acceptable — the query is straightforward and only runs once at boot.
    //
    // SQLite caps bind parameters at `MAX_SQL_PARAMS` (999) per query.
    // A multi-thousand-block paste crash can leave > 999 rows in
    // `block_drafts`; building one giant IN clause would fail with "too many
    // SQL variables". Chunk the IN clause and accumulate the result set
    // across chunks. `MAX_SQL_PARAMS - 1` leaves headroom for any future
    // non-IN bind on this query.
    if drafts.is_empty() {
        return Ok(HashSet::new());
    }
    const CHUNK: usize = MAX_SQL_PARAMS - 1;
    let mut acc: HashSet<String> = HashSet::new();
    for chunk in drafts.chunks(CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql =
            format!("SELECT id FROM blocks WHERE id IN ({placeholders}) AND deleted_at IS NULL");
        let mut q = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql.as_str()));
        for draft in chunk {
            q = q.bind(&draft.block_id);
        }
        acc.extend(q.fetch_all(pool).await?);
    }
    Ok(acc)
}

/// The best-effort attachment backfills boot runs once the drafts are in.
/// Every failure is logged and swallowed: the hash and the blob store are
/// availability optimizations, not correctness invariants.
async fn run_attachment_backfills(pool: &SqlitePool, materializer: &Materializer) {
    match materializer.app_data_dir() {
        Some(dir) => {
            if let Err(e) =
                super::attachment_hash_backfill::backfill_attachment_content_hashes(pool, &dir)
                    .await
            {
                tracing::warn!(
                    error = %e,
                    "#1453 attachment content_hash backfill failed — continuing boot"
                );
            }

            // Build the content-addressed `attachment_blobs`
            // store from the (now-hashed) `attachments` rows and repoint
            // duplicate rows at one canonical file per distinct hash. Runs
            // AFTER the hash backfill above so as many rows as possible carry a
            // `content_hash` to group on. Idempotent + best-effort: a failure
            // is logged and boot continues (the blob store is a dedup
            // optimization, the per-row `fs_path` still resolves bytes).
            if let Err(e) =
                super::attachment_blob_backfill::backfill_attachment_blobs(pool, &dir).await
            {
                tracing::warn!(
                    error = %e,
                    "#1993 attachment blob backfill failed — continuing boot"
                );
            }
        }
        None => {
            tracing::debug!(
                "#1453 attachment content_hash backfill skipped — app_data_dir not set on Materializer"
            );
        }
    }
}
