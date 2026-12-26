//! Apply-pipeline handlers: the per-op apply transaction, the apply
//! cursor, the Restore/Delete cascade fan-out the kernel runs in that
//! transaction, and the descendant-cohort collectors.

use super::*;
use crate::loro::doc_key::DocKey;

// The apply kernel lives in `crate::apply::kernel`. These re-exports let the
// app-side coordinator / queue / command sites (`apply_op` below,
// `task_handlers`, `domain::block_ops`, the batch import path) call it through
// `crate::materializer::handlers::…`.
pub use crate::apply::kernel::{
    ApplyEffects, ApplyMode, ChunkAccumulator, UnsweptBlock, advance_apply_cursor,
    apply_op_projected, apply_op_projected_with_mode, apply_op_tx_with_mode, collect_delete_cohort,
    collect_restore_cohort,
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
    // `apply_op_projected` call below mutates the canonical per-space engine IN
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

    // The op was engine-applied INSIDE the tx above (`apply_op_tx` →
    // `apply_*_via_loro`, routed on `index`/`new_index`), and so was the
    // cohort its SQL cascade reached ([`dispatch_cohorts`]). There is
    // deliberately NO per-op post-commit engine re-dispatch: re-applying every
    // op through the legacy position path would converge engine sibling order
    // toward ULID order on every boot replay.
    //
    // What is left for after the commit is derived SQL. This repairs
    // the LINK edges of the restored cohort, not just the seed.
    reindex_restored_cohort_links(pool, &effects.restored_cohort, &effects.restored_ancestors)
        .await;
    // And the `fts_blocks` rows of both cohorts, for the same reason —
    // the `RemoveFtsBlock` / `UpdateFtsBlock` the dispatch table enqueues
    // reach the seed alone.
    remove_deleted_cohort_fts(pool, &effects.deleted_cohort).await;
    let restored: Vec<&str> = effects
        .restored_cohort
        .iter()
        .chain(effects.restored_ancestors.iter())
        .map(String::as_str)
        .collect();
    reindex_restored_cohort_fts(pool, &restored).await;
    // The `MoveBlock` tail is the THIRD cascade, and the only one whose
    // op type enqueues no FTS task at all. One pass in either direction — see
    // `ApplyEffects::move_fts_cohort`.
    reindex_restored_cohort_fts(pool, &effects.move_fts_cohort).await;
    reindex_purge_referrers_fts(pool, &effects.purge_fts_referrers).await;

    Ok(())
}

/// The engine half of the cascade an applied op ran in SQL: a restore's
/// cohort and its ancestor chain, a delete's cohort, and the cohort a
/// `MoveBlock`'s tail un-swept.
///
/// The kernel runs it in the op's transaction, after the SQL
/// projection: the writes record into the rollback log that transaction
/// armed, so its `loro_doc_delta` row holds the cascade with the op and a
/// rollback rewinds both. Written after the commit, a kill between the two
/// left SQL with the cascade and the engine without it for good, since boot
/// builds an engine from its saved rows and replays no op.
pub(crate) fn dispatch_cohorts(
    record: &OpRecord,
    effects: &ApplyEffects,
    state: &crate::loro::shared::LoroState,
) {
    dispatch_restored(
        record,
        &effects.restored_cohort,
        &effects.restored_ancestors,
        state,
    );
    dispatch_delete_descendants(record, &effects.deleted_cohort, state);
    dispatch_unswept_cohort(record, &effects.unswept_cohort, state);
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
    ancestors: &[String],
) -> Result<(), AppError> {
    use crate::materializer::retry_queue::RetryKind;
    let rows: Vec<(RetryKind, String)> = cohort
        .iter()
        .chain(ancestors)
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
/// Takes the two id sets as separate plain slices rather than a slice OF
/// slices: a `&[&[String]]` parameter makes the returned future's auto-trait
/// leakage higher-ranked over the inner lifetime, and every caller up the
/// `handle_foreground_task` chain then fails to prove `Send`.
pub async fn reindex_restored_cohort_links(
    pool: &SqlitePool,
    cohort: &[String],
    ancestors: &[String],
) {
    // The seed sits in the descendant cohort AND (for a
    // `restore_all_deleted_inner` style call) can repeat across groups; the
    // reindex is idempotent but not free, so dedupe rather than repeat.
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let members: Vec<&str> = cohort
        .iter()
        .chain(ancestors.iter())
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
/// a `MoveBlock` tail's swept / un-swept subtree. The task the dispatch table
/// enqueues reaches the seed alone, and for `MoveBlock` there is no task at
/// all.
///
/// ONE list, not the two [`reindex_restored_cohort_links`] takes: that helper
/// dispatches its two groups differently, this one concatenates them on its
/// first line. And one direction is not assumed — `reindex_fts_for_ids`
/// re-derives membership per id, so a live id gains a fresh row and a
/// tombstoned one loses the row it had, which is what lets the sweep and the
/// un-sweep share a call. The blocks that mention a page or tag in the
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

/// Un-delete in the engine every block a restore un-deleted in SQL: `cohort`,
/// the seed and its descendants, then `ancestors`, the contiguous tombstoned
/// chain above it.
///
/// The engine's `apply_restore_block` is per block, and the op's own engine
/// apply (`apply_restore_block_via_loro`) reaches the seed at most. A block
/// left out is live in SQL and tombstoned in the engine, and the next
/// `reproject_block_deleted_at_from_engine` deletes it in SQL again. The seed
/// is in `cohort` because the op's apply can fall back to SQL alone, and the
/// engine's restore of a live block is a no-op.
///
/// The fan-out-dropped metric counts an unparseable payload. Errors inside
/// `engine_apply` are absorbed there.
pub fn dispatch_restored(
    root_record: &OpRecord,
    cohort: &[String],
    ancestors: &[String],
    state: &crate::loro::shared::LoroState,
) {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{OpPayload, RestoreBlockPayload};

    if cohort.is_empty() && ancestors.is_empty() {
        return;
    }

    // Parse the root's payload once to extract `deleted_at_ref`. The payload is
    // the raw inner-only JSON (per `serialize_inner_payload` in `op_log.rs`),
    // not the tagged `OpPayload` form, so we go through the inner struct.
    let root_payload: RestoreBlockPayload = match serde_json::from_str(&root_record.payload) {
        Ok(p) => p,
        Err(e) => {
            // SQL holds the restore but we cannot fan out to the engine
            // — it stays divergent. Meter the skip so it is observable.
            super::descendant_fanout_dropped::record();
            tracing::warn!(
                seq = root_record.seq,
                error = %e,
                "restore fanout: failed to parse root RestoreBlockPayload; skipping",
            );
            return;
        }
    };

    for id in cohort.iter().chain(ancestors) {
        // The engine's `apply_restore_block` only clears the deleted marker, so
        // the root's `deleted_at_ref` serves every block.
        let payload = OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::from_trusted(id),
            deleted_at_ref: root_payload.deleted_at_ref,
        });

        let op_id = format!(
            "{}/{}#cohort/{}",
            root_record.device_id, root_record.seq, id,
        );
        crate::merge::engine_apply(
            &op_id,
            &payload,
            &root_record.device_id,
            &root_record.created_at.to_string(),
            state,
        );
    }
}

/// Which of `block_ids` the engine lacks.
///
/// `engine_apply` would report each of them as drift, though the block never
/// entered the engine; the callers skip and count them
/// ([`record_absent_from_engine_skip`]). A node that is there but malformed is
/// not in the set, so it still raises. Read under one guard for the whole
/// cohort. When the guard cannot be had the set is empty, and `engine_apply`
/// reports why.
fn known_absent_from_engine<'a>(
    state: &crate::loro::shared::LoroState,
    root_record: &OpRecord,
    block_ids: impl Iterator<Item = &'a str>,
) -> std::collections::HashSet<&'a str> {
    let mut absent: std::collections::HashSet<&'a str> = std::collections::HashSet::new();
    let Ok(mut guard) = state
        .registry
        .for_doc(&DocKey::vault(), &root_record.device_id)
    else {
        return absent;
    };
    let engine = guard.engine_mut();
    for block_id in block_ids {
        if !engine.contains_block(block_id) {
            absent.insert(block_id);
        }
    }
    drop(guard);
    absent
}

/// Meter one fan-out member that [`known_absent_from_engine`] found absent and
/// the caller is therefore skipping.
///
/// Both fan-out guards call THIS, so the suppressed population is counted the
/// same way from both — and it is recorded at the point of the actual skip, not
/// at the probe, so a guard that stops skipping stops counting.
fn record_absent_from_engine_skip(root_record: &OpRecord, op: &'static str, block_id: &str) {
    super::sql_only_fallback::record(op);
    tracing::trace!(
        seq = root_record.seq,
        block_id = %block_id,
        op,
        "fanout: block absent from the engine; skipping the mirror (#4468/#4472)",
    );
}

/// Symmetric companion to [`dispatch_restored`] for the
/// `DeleteBlock` cascade.
///
/// The SQL `apply_delete_block_tx` walks `descendants_cte_active!()`
/// and stamps `deleted_at` on every active descendant. The Loro
/// engine's `apply_delete_block` is per-block-id only, so without this
/// fanout a 10-descendant subtree delete would leave 9 blocks alive in
/// the engine while SQL reports them deleted. The materializer owns
/// the fan-out so the engine API stays per-block-id and SQL remains
/// the source of truth for the descendant cohort.
///
/// ## Why the cohort INCLUDES the seed
///
/// Same idempotent-seed rationale as `dispatch_restored`:
/// the op's own engine apply (`apply_delete_block_via_loro`) already
/// targets the seed, so including the seed here yields one extra
/// idempotent engine call per `DeleteBlock` (engine
/// `apply_delete_block` is a no-op on an already-deleted block — sets
/// `deleted_at` to the same marker). Including the seed makes this
/// helper the canonical cohort-delete function regardless of whether
/// that apply reached the engine for any specific op record.
///
/// ## Implementation note
///
/// We synthesise a per-cohort `OpPayload::DeleteBlock` and call
/// `engine_apply` directly (no JSON round-trip through a stored
/// payload).  Errors inside `engine_apply`
/// are absorbed (warn + skip) so this helper has nothing to propagate.
/// Per-call cost is bounded by the per-space engine lock + the engine's
/// per-block-id mutation (single-digit microseconds).
///
/// Members the engine lacks are skipped and counted, one by one: the seed may
/// be missing where a descendant is not.
pub fn dispatch_delete_descendants(
    root_record: &OpRecord,
    cohort: &[String],
    state: &crate::loro::shared::LoroState,
) {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::OpPayload;

    if cohort.is_empty() {
        return;
    }

    let absent = known_absent_from_engine(state, root_record, cohort.iter().map(String::as_str));

    for cohort_id in cohort {
        if absent.contains(cohort_id.as_str()) {
            record_absent_from_engine_skip(root_record, "delete_block_cohort", cohort_id);
            continue;
        }
        // Build the typed payload directly (no JSON round-trip).
        let payload = OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::from_trusted(cohort_id),
        });

        let op_id = format!(
            "{}/{}#cohort/{}",
            root_record.device_id, root_record.seq, cohort_id,
        );
        crate::merge::engine_apply(
            &op_id,
            &payload,
            &root_record.device_id,
            &root_record.created_at.to_string(),
            state,
        );
    }
}

/// Mirror the cohort a move brought out of the Trash into the engine.
///
/// The tail of a move clears a tombstone the subject had only from its old
/// parent, then stamps what the new position implies. [`UnsweptBlock`] carries
/// the value each row settled on: `None` restores the engine's node, `Some(ts)`
/// deletes it at that time. Left out, the next import would read the old mark
/// and put the subtree back in the Trash. Members the engine lacks are skipped
/// and counted; errors inside `engine_apply` are absorbed there.
pub(crate) fn dispatch_unswept_cohort(
    root_record: &OpRecord,
    unswept: &[UnsweptBlock],
    state: &crate::loro::shared::LoroState,
) {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{OpPayload, RestoreBlockPayload};

    if unswept.is_empty() {
        return;
    }

    let absent = known_absent_from_engine(
        state,
        root_record,
        unswept.iter().map(|b| b.block_id.as_str()),
    );

    for block in unswept {
        if absent.contains(block.block_id.as_str()) {
            record_absent_from_engine_skip(root_record, "move_block_unswept", &block.block_id);
            continue;
        }
        let payload = match block.deleted_at {
            // The new position implies no cohort — the block is live in
            // SQL, so the engine must agree or the next import undoes it.
            None => OpPayload::RestoreBlock(RestoreBlockPayload {
                block_id: BlockId::from_trusted(&block.block_id),
                // Per-block-id on the engine; `apply_restore_block` clears the
                // marker regardless of the SQL timestamp, exactly as
                // `dispatch_restored` documents for its own synthesised value.
                deleted_at_ref: root_record.created_at,
            }),
            // The sweep re-stamped it at the new ancestor's cohort.
            // Mirror THAT timestamp, not the op's `created_at` — the engine
            // marker is the cohort identity a later import reads back.
            Some(_) => OpPayload::DeleteBlock(DeleteBlockPayload {
                block_id: BlockId::from_trusted(&block.block_id),
            }),
        };

        let op_id = format!(
            "{}/{}#unswept/{}",
            root_record.device_id, root_record.seq, block.block_id,
        );
        // `engine_apply`'s `DeleteBlock` arm writes `op_created_at` as the
        // engine's `deleted_at` marker, so the settled cohort ts is threaded
        // through that parameter. The `RestoreBlock` arm ignores it.
        let marker = block
            .deleted_at
            .unwrap_or(root_record.created_at)
            .to_string();
        crate::merge::engine_apply(&op_id, &payload, &root_record.device_id, &marker, state);
    }
}
