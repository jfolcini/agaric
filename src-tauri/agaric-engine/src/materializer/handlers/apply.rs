//! Apply-pipeline handlers: the per-op apply transaction, the apply
//! cursor, the Restore/Delete cascade fan-out the kernel runs in that
//! transaction, and the descendant-cohort collectors.

use super::*;

// The apply kernel lives in `crate::apply::kernel`. These re-exports let the
// app-side coordinator / queue / command sites (`apply_op` below,
// `task_handlers`, `domain::block_ops`, the batch import path) call it through
// `crate::materializer::handlers::…`.
pub use crate::apply::kernel::{
    ApplyEffects, ApplyMode, ChunkAccumulator, advance_apply_cursor, apply_op_projected,
    apply_op_projected_with_mode, apply_op_tx_with_mode,
};
// The batch arm applies with an explicit mode, so the `Normal`-mode
// wrapper now has only test callers in this module tree.
#[cfg(test)]
pub use crate::apply::kernel::apply_op_tx;

/// RAII timer that records the elapsed wall-clock of one [`apply_op`] to the
/// `agaric.materializer.op_apply.duration` histogram on drop — so every exit
/// path (success AND the `?`-propagated errors) is captured without threading a
/// record call through each early return. PII-free (an opaque duration only).
/// When observability is off the record is a no-op (global no-op meter), so the
/// guard costs an `Instant` + a no-op call.
struct OpApplyTimer {
    started: std::time::Instant,
}

impl OpApplyTimer {
    fn start() -> Self {
        Self {
            started: std::time::Instant::now(),
        }
    }
}

impl Drop for OpApplyTimer {
    fn drop(&mut self) {
        agaric_observability::record_op_apply_duration(
            self.started.elapsed().as_secs_f64() * 1000.0,
        );
    }
}

/// Takes `&Arc<OpRecord>` so callers (the `MaterializeTask::ApplyOp` arm)
/// that already hold the record as `Arc<OpRecord>` thread the borrow
/// through without a deep clone.
pub async fn apply_op(
    pool: &SqlitePool,
    record: &Arc<OpRecord>,
    state: &crate::loro::shared::LoroState,
) -> Result<(), AppError> {
    // Live / remote single-op apply reprojects inline. Only the
    // boot-replay path reaches `apply_op_with_mode` with
    // `ApplyMode::ReplaySuppressed`.
    apply_op_with_mode(pool, record, ApplyMode::Normal, state).await
}

/// [`apply_op`] with an EXPLICIT [`ApplyMode`]. The per-op boot-replay
/// foreground task (`MaterializeTask::ReplayApplyOp`, what a failed
/// `ReplayApplyOps` chunk falls back to) routes through here so
/// each replayed op defers its inline reprojection into the replay-owned
/// [`ReplayDirtyParents`] sink, or, retried from the retry queue, applies in
/// [`ApplyMode::ReplayRouted`]; the [`apply_op`] wrapper passes
/// [`ApplyMode::Normal`]. The mode is stated per dispatch, so a concurrent
/// non-replay applier can never inherit replay suppression.
#[tracing::instrument(skip(pool, record, state, mode), fields(seq = record.seq), err)]
pub(super) async fn apply_op_with_mode(
    pool: &SqlitePool,
    record: &Arc<OpRecord>,
    mode: ApplyMode,
    state: &crate::loro::shared::LoroState,
) -> Result<(), AppError> {
    // Time the whole per-op apply and record it to the
    // `agaric.materializer.op_apply.duration` histogram on EVERY exit (the
    // `?`-propagated error paths included), via an RAII guard. The record helper
    // is unconditional + free when observability is off (the global meter is a
    // no-op), so this adds an `Instant::now()` + a no-op record on the hot path.
    let _apply_timer = OpApplyTimer::start();

    // Route through `begin_immediate_logged` so
    // sync-burst contention surfaces as upfront serialised wait (with
    // a `warn!` if slow) instead of mid-tx `busy_timeout` stalls
    // under SQLite's default DEFERRED isolation.
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "materializer_apply_op").await?;
    // Arm the engine-rollback scope for this single-op apply. The
    // `apply_op_projected` call below mutates the canonical engine IN
    // PLACE (outside the SQL tx's atomicity); each mutation handler's
    // `for_doc_recording` captures the touched space's pre-op checkpoint into
    // the armed log. If the projection or the commit fails, the engine is
    // rewound to that checkpoint so it never stays ahead of the rolled-back SQL
    // (a REMOTE-path divergence, which — unlike the LOCAL path — does not
    // self-heal via boot replay).
    let revert = crate::loro::revert::RevertScope::arm(state);
    // The single-op REMOTE path and the LOCAL command path
    // share ONE projection function, [`apply_op_projected`]. The only
    // variation is the `advance_cursor` flag: `true` here (the REMOTE /
    // single-op path advances the global apply cursor in the same tx), `false`
    // on the LOCAL command sites (they rely on boot-replay idempotency and must
    // NOT move the cursor). The single-device `debug_assert!` guard and
    // the `advance_apply_cursor` call live in that function's
    // `advance_cursor` branch.
    let apply_result = apply_op_projected_with_mode(&mut tx, record, state, true, mode).await;
    // Lift the recorded checkpoints out of the shared log WHILE the
    // `BEGIN IMMEDIATE` write lock is still held (the `commit()`/rollback below
    // releases it). This keeps the log armed only under that lock, so no
    // concurrent writer can ever record into another tx's log.
    let pending = revert.detach();
    // BOTH failure modes rewind the engine: a `?` out of `apply_op_projected`
    // (engine already mutated, SQL projection failed → tx rolls back on drop)
    // and a failing save or commit. On success the op stays, and its delta is
    // committed with it.
    let effects = match apply_result {
        Ok(effects) => {
            crate::loro::delta::commit_with_deltas(tx, &state.registry, pending).await?;
            effects
        }
        Err(e) => {
            // Rewound before `tx` drops and releases the write lock, so the
            // next writer never meets an engine ahead of SQL.
            pending.revert();
            drop(tx);
            return Err(e);
        }
    };

    // The engine took the op, and all that went to the Trash or came back with
    // it, inside the tx. Re-applying it here through the legacy position path
    // would converge sibling order toward ULID order on every boot replay.
    //
    // What is left is derived SQL, for every block the op reached: the tasks
    // the dispatch table enqueues reach the one it names, and none does for a
    // move.
    reindex_restored_cohort_links(pool, &effects.restored_cohort).await;
    remove_deleted_cohort_fts(pool, &effects.deleted_cohort).await;
    reindex_restored_cohort_fts(pool, &effects.restored_cohort).await;
    reindex_restored_cohort_fts(pool, &effects.move_fts_cohort).await;
    reindex_purge_referrers_fts(pool, &effects.purge_fts_referrers).await;

    Ok(())
}

/// Persist the link and search repair a restore owes every block it
/// un-deleted, in the restore's transaction.
///
/// The repair runs after the commit ([`reindex_restored_cohort_links`],
/// [`reindex_restored_cohort_fts`]) and clears these rows once it has
/// succeeded. Killed before that, or failed, the rows are what the sweeper
/// runs: boot fans out again for the seed alone. The blocks that mention a
/// restored page or tag are not seeded: their text waits for their next edit
/// or the next full rebuild.
///
/// # Errors
/// Returns [`AppError`] if the insert fails.
pub async fn seed_restored_cohort_repairs_tx(
    conn: &mut sqlx::SqliteConnection,
    cohort: &[String],
) -> Result<(), AppError> {
    use crate::materializer::retry_queue::RetryKind;
    let rows: Vec<(RetryKind, String)> = cohort
        .iter()
        .flat_map(|id| {
            [
                (RetryKind::ReindexBlockLinks, id.clone()),
                (RetryKind::UpdateFtsBlock, id.clone()),
            ]
        })
        .collect();
    crate::materializer::retry_queue::seed_obligations_tx(
        conn,
        &rows,
        crate::materializer::retry_queue::SEED_RESTORED_COHORT_LAST_ERROR,
    )
    .await?;
    Ok(())
}

/// Re-derive the LINK edges of every block a restore un-deleted, not
/// just the seed.
///
/// # Why the seed's reindex is not enough
///
/// `RestoreBlock`'s `invalidations_for_op` arm enqueues a per-block
/// `ReindexBlockLinks`, because a restore is the third way a block becomes
/// LINKABLE. But that function is a pure
/// function of an `OpRecord` — no pool, no [`ApplyEffects`] — so it sees only
/// `record.block_id`, while a `RestoreBlock` un-deletes a whole COHORT: the
/// descendant subtree plus the contiguous ancestor chain. Every non-seed
/// member becomes linkable with nothing enqueued for it.
///
/// # Both directions
///
/// * INBOUND — a referrer that named the descendant while it was tombstoned
///   was declined by `reindex_block_links_conn`'s `deleted_at IS NULL` guard
///   and its debt recorded in `block_links_unresolved`. The debt is discharged
///   from the TARGET's reindex (`resolve_referrers_of`), which the descendant
///   never got, so the row survived with nothing left to trigger it.
/// * OUTBOUND — a reindex that ran while the block was soft-deleted read its
///   content as `WHERE … deleted_at IS NULL`, saw a content-less block, and
///   diffed its whole edge set away while correctly recording NO unresolved
///   row (only a live source owes a target). Nothing on the target side
///   can ever repair that; only a reindex of the block itself.
///
/// `run_reindex_block_links_batch` runs every member's own reindex and then
/// its `resolve_referrers_of`, so one call over the cohort covers both.
///
/// # Why this runs INLINE rather than enqueueing a task
///
/// The seed's repair is a background `ReindexBlockLinks`, but that queue is
/// reachable only from `CommandTx::commit_and_dispatch`. This helper has to
/// serve the REMOTE / replay path too (`apply_op`, the `BatchApplyOps` arm),
/// which holds a pool and a cohort and no queue handle — and on that path the
/// seed does not reach `invalidations_for_op` either, so an inline call is
/// what makes the remote restore work at all. Running the code the
/// `ReindexBlockLinksBatch` task runs keeps one definition of the repair.
///
/// Cost is O(cohort) plus one `page_link_cache` roll-up per distinct page the
/// cohort touches. The common member, a block with no link tokens and no
/// waiting referrers, costs a handful of index seeks and an empty diff; the
/// roll-up reads its whole page, which is why it runs once per page and not
/// once per member. The seed is included and therefore repeated on the local
/// path — idempotent, and the alternative (special-casing which path enqueued
/// what) is worth less than the uniformity.
///
/// # Scope
///
/// A target made linkable by a PEER's non-restore op reaches the push half
/// through `enqueue_inbound_sync_rebuilds`, which enqueues one
/// `ReindexBlockLinks` per changed block. Restores are covered twice
/// on the remote path: that task, and `apply_op` calling this.
///
/// Infallible / log-only, mirroring the engine fan-outs' call shape: the SQL
/// restore has already committed and a failed repair must not fail the op.
/// When any member's repair errors, every member keeps the row the restore
/// seeded ([`seed_restored_cohort_repairs_tx`]), so the retry-queue sweeper
/// repeats them.
///
/// No `QueueMetrics` handle is threaded in: two of the four call sites
/// (`apply_op`, the `BatchApplyOps` arm) do not hold one, and the only thing
/// it feeds is the `pending_retry_rows` GAUGE. Passing `None` keeps the seed
/// and the clear symmetric — both are skipped — so the gauge can only run
/// stale-LOW, which `note_retry_rows_deleted` already saturates at 0 by
/// design. It is never made inconsistent with the table.
///
pub async fn reindex_restored_cohort_links(pool: &SqlitePool, cohort: &[String]) {
    // The seed sits in the descendant cohort AND (for a
    // `restore_all_deleted_inner` style call) can repeat across groups; the
    // reindex is idempotent but not free, so dedupe rather than repeat.
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let members: Vec<&str> = cohort
        .iter()
        .map(String::as_str)
        .filter(|id| seen.insert(id))
        .collect();
    let repaired = async {
        super::task_handlers::run_reindex_block_links_batch(pool, None, &members, None).await?;
        crate::materializer::retry_queue::clear_obligations(
            pool,
            &crate::materializer::retry_queue::RetryKind::ReindexBlockLinks,
            &members,
        )
        .await
    };
    if let Err(e) = repaired.await {
        tracing::warn!(
            members = members.len(),
            error = %e,
            "#4285: link reindex for a restored cohort failed for at least one member \
             (each is logged), or its retry rows could not be cleared; the sweeper runs them"
        );
    }
}

/// Drop the `fts_blocks` rows of every block a delete tombstoned.
///
/// The `DeleteBlock` arm of `invalidations_for_op` enqueues `RemoveFtsBlock`
/// for the seed and cannot name anything else (it never sees the cohort), so
/// every descendant of a deleted subtree kept its row until the next full
/// rebuild — unreachable through search, which filters `deleted_at IS NULL`,
/// but paying trigram index size and skewing bm25 statistics. `cohort` is the
/// list the cascade consumed (`ApplyEffects::deleted_cohort`), seed included,
/// which makes the seed's `RemoveFtsBlock` redundant here. The task still has
/// to stay: it covers the SEED on the inbound-sync apply path, which runs no
/// fan-out of its own.
///
/// Same call sites, call shape and infallible / log-only contract as
/// [`reindex_restored_cohort_links`]: the delete has committed, and a leftover
/// row is what the next rebuild reconciles.
///
/// The blocks that mention a page or tag in the cohort are re-stripped
/// too, so a deleted target's name leaves their index text.
pub async fn remove_deleted_cohort_fts<S: AsRef<str>>(pool: &SqlitePool, cohort: &[S]) {
    if let Err(e) = agaric_store::fts::remove_fts_for_blocks(pool, cohort).await {
        tracing::warn!(
            cohort_len = cohort.len(),
            error = %e,
            "#4733: FTS removal for a deleted cohort failed; the rows stay until the next rebuild"
        );
    }
    let referrers = cohort_referrers(pool, cohort).await;
    if let Err(e) = agaric_store::fts::reindex_fts_for_ids(pool, &referrers).await {
        tracing::warn!(
            referrers = referrers.len(),
            error = %e,
            "#6243: FTS reindex of a deleted cohort's mentions failed; they keep the deleted \
             names until the next rebuild"
        );
    }
}

/// The blocks that mention a page or tag in `cohort`; empty, and
/// logged, if the lookup fails (the callers are log-only).
async fn cohort_referrers<S: AsRef<str>>(pool: &SqlitePool, cohort: &[S]) -> Vec<String> {
    agaric_store::fts::page_and_tag_referrers(pool, cohort)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!(
                cohort_len = cohort.len(),
                error = %e,
                "#6243: looking up a cohort's mentions failed; they keep stale names until the \
                 next rebuild"
            );
            Vec::new()
        })
}

/// Re-index the `fts_blocks` rows of every id whose membership a
/// cascade changed: a restore's descendant cohort and ancestor chain, or
/// the subtree a `MoveBlock` took into the Trash or out of it. The task the dispatch table
/// enqueues reaches the seed alone, and for `MoveBlock` there is no task at
/// all.
///
/// One direction is not assumed: `reindex_fts_for_ids`
/// re-derives membership per id, so a live id gains a fresh row and a
/// tombstoned one loses the row it had, which is what lets both directions
/// share a call. The blocks that mention a page or tag in the
/// cohort join the pass, so a restored target's name comes back to
/// them. One pass, so the tag/page reference maps are loaded once rather than
/// per member. Infallible / log-only, like its link counterpart, and like it
/// clears the rows a restore seeded for `cohort` once the pass has succeeded. A
/// move seeds none: it clears a row an earlier change left owed, which the pass
/// has just repaired.
pub async fn reindex_restored_cohort_fts<S: AsRef<str>>(pool: &SqlitePool, cohort: &[S]) {
    let referrers = cohort_referrers(pool, cohort).await;
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let ids: Vec<String> = cohort
        .iter()
        .map(|id| id.as_ref().to_owned())
        .chain(referrers)
        .filter(|id| seen.insert(id.clone()))
        .collect();
    let repaired = async {
        agaric_store::fts::reindex_fts_for_ids(pool, &ids).await?;
        crate::materializer::retry_queue::clear_obligations(
            pool,
            &crate::materializer::retry_queue::RetryKind::UpdateFtsBlock,
            cohort,
        )
        .await
    };
    if let Err(e) = repaired.await {
        tracing::warn!(
            cohort_len = ids.len(),
            error = %e,
            "#4733: FTS reindex for a cohort failed, or its retry rows could not be cleared; \
             the sweeper runs a restore's rows, and a move's members wait for the next rebuild"
        );
    }
}

/// Re-strip the blocks that `((ref))` a purged subtree: a ref to a
/// purged block strips to `""`. Their own mentions did not change, so unlike
/// [`reindex_restored_cohort_fts`] no referrer lookup runs. Log-only.
pub async fn reindex_purge_referrers_fts(pool: &SqlitePool, referrers: &[String]) {
    if let Err(e) = agaric_store::fts::reindex_fts_for_ids(pool, referrers).await {
        tracing::warn!(
            referrers = referrers.len(),
            error = %e,
            "#6843: FTS reindex of a purge's referrers failed; they show the purged \
             text until the next rebuild"
        );
    }
}
