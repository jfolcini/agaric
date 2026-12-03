use super::retry_queue::BackoffClass;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug)]
pub struct QueueMetrics {
    pub fg_processed: AtomicU64,
    pub bg_processed: AtomicU64,
    pub bg_deduped: AtomicU64,
    pub fts_edits_since_optimize: AtomicU64,
    pub fts_last_optimize_ms: AtomicU64,
    pub cached_block_count: AtomicU64,
    /// #385: rate-limited cache of `SELECT COUNT(*) FROM op_log`, surfaced
    /// as `StatusInfo::total_ops_in_log`.
    ///
    /// `status_with_sync` is polled every ~5s while the Status view is
    /// open; the underlying COUNT is an O(rows) index scan that grows with
    /// the (append-only, compaction-trimmed) op log. Rather than thread a
    /// live counter through every op_log INSERT/DELETE site across the
    /// command / sync / recovery / snapshot layers (none of which hold a
    /// `Materializer` reference), we mirror `cached_block_count`'s
    /// stale-tolerant cache shape: recompute the COUNT at most once per
    /// `super::coordinator::OP_LOG_COUNT_CACHE_TTL_MS` and serve the
    /// cached value on every poll in between. `total_ops_in_log` is pure
    /// observability, so bounded staleness is acceptable. The companion
    /// timestamp lives in [`Self::cached_op_log_count_at_ms`].
    ///
    /// Sentinel: `u64::MAX` means "never computed" (no valid COUNT yet);
    /// status treats it as a forced recompute. A real COUNT can never be
    /// `u64::MAX` in practice (op_log row counts fit comfortably in i64).
    pub cached_op_log_count: AtomicU64,
    /// #385: epoch-ms timestamp of the last successful refresh of
    /// [`Self::cached_op_log_count`]. `0` means "never refreshed".
    pub cached_op_log_count_at_ms: AtomicU64,
    /// High-water mark of the foreground queue depth observed since the
    /// last metrics-snapshot dump. Reset to 0 every 5 minutes (or every
    /// dump tick) by `metrics_snapshot_task`, so this is a *windowed*
    /// peak — not an all-time peak. Surface it via `StatusInfo`
    /// understanding that consumers see the peak within the current
    /// snapshot window only.
    pub fg_high_water: AtomicU64,
    /// High-water mark of the background queue depth observed since the
    /// last metrics-snapshot dump. Same windowed-reset semantics as
    /// `fg_high_water`.
    pub bg_high_water: AtomicU64,
    /// Foreground tasks that exhausted their in-memory retry budget
    /// without succeeding — including the ones that failed by panicking.
    ///
    /// #3382: there is deliberately NO `fg_panics` companion. `[profile.release]`
    /// sets `panic = "abort"`, so a handler panic tears the process down before
    /// any counter can be written; a dedicated panic counter could only ever
    /// read zero in a shipped build, and an operator auditing panic rates would
    /// read that zero as health. The unwind arm still exists for debug/test
    /// builds (`panic = "unwind"`), and a panic there is counted here, as the
    /// failure it is. #3295 settled the follow-on question: the spawn-per-
    /// attempt machinery stays — it carries the #665 cancellation contract
    /// and does isolate panics wherever the build unwinds — but nothing in
    /// the release surface advertises a panic signal, and the vestigial
    /// `RetryOutcome::panicked` flag went with the counters. See
    /// `consumer.rs` and the `panic` key's rationale in the workspace-root
    /// `Cargo.toml`.
    pub fg_errors: AtomicU64,
    /// Background twin of [`Self::fg_errors`] — see there for why panics are
    /// folded in rather than counted separately.
    pub bg_errors: AtomicU64,
    /// Foreground `ApplyOp` / `BatchApplyOps` tasks dropped after the
    /// 100ms in-memory retry exhausted (C-2a).
    ///
    /// The foreground queue intentionally retries failing apply tasks
    /// only once before dropping them — the assumption is that a
    /// transient WAL contention will clear within 100ms and any
    /// persistent error indicates materializer divergence that the
    /// background reconciler / restart-time replay will eventually fix.
    /// Without an explicit counter the drop is invisible (only
    /// `fg_errors` gets bumped, and that lumps in non-Apply failures
    /// too), so a divergence between the op log and the materialized
    /// `blocks` table cannot be detected from the status endpoint.
    /// A non-zero value is the single observability signal that an
    /// apply-op task was silently discarded — pair with the
    /// `kind=ApplyOp` / `kind=BatchApplyOps` warn lines in the log
    /// (which include `seq` / `device_id` / `op_type`) for triage.
    /// Each `BatchApplyOps` drop is counted once regardless of batch
    /// size; the rest of the batch is implicitly dropped together.
    pub fg_apply_dropped: AtomicU64,
    /// Subset of [`Self::fg_apply_dropped`] whose retry
    /// row was successfully written to `materializer_retry_queue` so
    /// the boot-time / periodic sweeper can re-enqueue the op.
    /// `BatchApplyOps` drops fan out into one persisted row per
    /// record, so this counter increments per-record rather than
    /// per-batch (in contrast to `fg_apply_dropped`, which is a
    /// per-drop-event counter). A divergence between
    /// `fg_apply_dropped` and `fg_apply_dropped_persisted` (after
    /// accounting for batch fan-out) indicates that the persistence
    /// path itself is failing — pair with
    /// [`Self::retry_queue_persist_errors`] for triage.
    pub fg_apply_dropped_persisted: AtomicU64,
    /// Background tasks that exhausted all in-memory retries (per-block
    /// Tasks persisted to `materializer_retry_queue`, **and as of
    /// global cache rebuilds also persisted to that queue under the
    /// `'__GLOBAL__'` sentinel** — see), **and** tasks
    /// that `try_enqueue_background` had to shed under backpressure
    /// Because the bounded channel was full. Both
    /// drop-classes are aggregated here so a non-zero value is the
    /// single observability signal that the materializer is silently
    /// degrading cache freshness.
    pub bg_dropped: AtomicU64,
    /// Subset of [`Self::bg_dropped`] attributable to global
    /// cache rebuild tasks (`RebuildTagsCache`, `RebuildPagesCache`,
    /// `RebuildAgendaCache`, `RebuildProjectedAgendaCache`,
    /// `RebuildTagInheritanceCache`, `RebuildPageIds`,
    /// `RebuildBlockTagRefsCache`). Lets operators distinguish a
    /// per-block reindex backlog (large `bg_dropped`, small
    /// `bg_dropped_global`) from a global-cache freshness gap (the two
    /// counters move together). Bumped both when a global task is shed
    /// at queue-full time and when one fails handler-side and is
    /// persisted via [`super::retry_queue::record_failure`].
    pub bg_dropped_global: AtomicU64,
    /// Number of times `enqueue_foreground` had to await on a full
    /// channel. A non-zero value indicates foreground backpressure.
    /// See.
    pub fg_full_waits: AtomicU64,
    /// Number of times `enqueue_background` (the blocking enqueue path)
    /// had to await on a full channel. Mirrors [`Self::fg_full_waits`]
    /// for the background queue: `enqueue_background` `try_send`s first
    /// and only bumps this counter on the `Full` arm, so a non-zero
    /// value indicates real background backpressure on the blocking
    /// enqueue path (distinct from `try_enqueue_background`, which sheds
    /// to `bg_dropped` instead of awaiting).
    pub bg_full_waits: AtomicU64,
    /// Count of failed
    /// [`super::retry_queue::record_failure`] calls — i.e. the number
    /// of times the retry-queue persistence write itself returned an
    /// error.
    ///
    /// Each call into `super::consumer::record_failure_with_retry`
    /// makes up to two `record_failure` attempts (separated by a
    /// 100 ms backoff); both first-attempt and retry-attempt failures
    /// bump this counter. So a single dropped task whose persistence
    /// fails twice contributes `+2`. A non-zero value indicates that
    /// the retry queue write path itself is degraded — operators see
    /// `bg_dropped` / `fg_apply_dropped` continue to climb but the
    /// task may not be in `materializer_retry_queue`, so the boot-time
    /// sweeper cannot recover it.
    pub retry_queue_persist_errors: AtomicU64,
    /// Issue #157 sub-item D — count of retry-queue rows that the
    /// sweeper gave up on because they hit one of the give-up triggers:
    /// `attempts >= MAX_ATTEMPTS` (a permanently failing task) or
    /// `created_at < now - GIVE_UP_AGE_DAYS` (a stale row that's been
    /// sitting in the queue beyond the keep-trying window). Each give-up
    /// is logged with the trigger reason at warn level and the row is
    /// deleted (no further retries). A non-zero value here is the
    /// observability signal that the materializer permanently dropped
    /// at least one persisted task on this run — pair with the
    /// `give_up_reason=…` warn lines in the log for triage.
    pub retry_queue_giveup_total: AtomicU64,
    /// Milliseconds since Unix epoch of the most recent successfully
    /// processed materializer batch (foreground or background). Used to
    /// detect stalled consumers. 0 means the materializer has not yet
    /// processed any batch.
    pub last_materialize_ms: AtomicU64,
    /// #2187: approximate count of rows currently sitting in
    /// `materializer_retry_queue`. Used purely as a fast-path gate so the
    /// per-success `clear_on_success` DELETE can be SKIPPED when there is
    /// provably nothing to clear (the common case — most tasks never fail).
    ///
    /// Correctness bias: this gauge is only ever consulted to SKIP work, so
    /// bounded inaccuracy is safe by construction. A stale-HIGH value costs
    /// at most one idempotent (0-row) DELETE. Every sweeper tick, boot's
    /// included, recounts it from a real `COUNT(*)`; between ticks it is
    /// maintained incrementally by `note_retry_row_inserted` /
    /// `note_retry_rows_inserted` / `note_retry_rows_deleted`.
    ///
    /// A stale-LOW value is reachable: `reindex_restored_cohort_links` seeds
    /// rows with `metrics: None` (`handlers/apply.rs`), and an inbound sync's
    /// projection seeds rows that only its caller's fan-out counts. A durable
    /// success is cleared solely by the gauge-gated `clear_on_success`, so
    /// such a row waits for the tick that recounts the gauge and then sweeps
    /// it. Cost is that one redundant idempotent re-run. Never a lost task.
    pub pending_retry_rows: AtomicU64,
    /// #2509: count of persistent-enqueue events (calls to
    /// [`super::retry_queue::record_failure`] that landed a row) whose task
    /// was the `ApplyOp` **correctness** class — a failed primary-state
    /// application, keyed by `(device_id, seq)`. Bumped on every reach of
    /// the persistent queue for this class (fresh INSERT *and* every
    /// escalating UPSERT), so it measures churn, not distinct ops.
    ///
    /// This is the counter that answers issue #2509's measure-item 1 for
    /// the class the investigation found is *not* disposable: if this rises
    /// with boots (as `recovery/replay.rs` re-enqueues un-cursor-advanced
    /// local ops) while [`Self::retry_persist_cache`] stays ~0, the durable
    /// tier is earning its keep for correctness, not staleness.
    pub retry_persist_apply_op: AtomicU64,
    /// #2509: count of persistent-enqueue events whose task was a
    /// **cache-rebuild** class (per-block `UpdateFtsBlock` /
    /// `ReindexBlockLinks` / `ReindexBlockTagRefs` / `RefreshTagUsageCount`,
    /// or any global `Rebuild*`/`RebuildPageIds`/`SetBlockPageId`). These
    /// are the idempotent, boot-reconcilable caches the issue proposes
    /// could move to a "mark dirty, rebuild on next boot/idle tick" shape.
    /// A near-zero value in the field is the evidence that would sanction
    /// retiring the persistent tier for this class; a nonzero value bounds
    /// what a simpler shape would have to keep covering.
    pub retry_persist_cache: AtomicU64,
    /// #2509: subset of [`Self::retry_persist_cache`] attributable to
    /// **global** cache rebuilds (persisted under the `'__GLOBAL__'`
    /// sentinel). Separated because global rebuilds are the most expensive
    /// to re-run; a per-block reindex backlog (large `retry_persist_cache`,
    /// small `retry_persist_cache_global`) is a different signal from a
    /// global-cache freshness gap (the two move together).
    pub retry_persist_cache_global: AtomicU64,
    /// #2509: count of persistent-enqueue events that reached the **1h
    /// backoff cap** (`attempts >= 4` on the failure ladder, see
    /// `super::retry_queue::backoff_delay_for`). A shed row's 5 min cap
    /// (#4208) is not counted: it is not the rung the question below asks
    /// about. This is the counter for issue #2509's measure-item 2 — "is
    /// the 1h-max-backoff path ever the thing that saves a user, vs. the
    /// next boot doing it anyway?" If this stays ~0 in the field, nothing
    /// ever escalates past the first couple of short retries, and the deep
    /// backoff schedule is machinery no failure mode actually exercises.
    pub retry_persist_capped: AtomicU64,
}

/// #2509: classification of a persistent retry-queue enqueue, so the
/// telemetry can distinguish the two structurally different payload
/// classes the queue carries (see `docs/architecture/data-and-events.md`
/// § "Durable retry: correctness vs. staleness (#2509)").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryPersistClass {
    /// A failed primary-state application (`ApplyOp`) — the correctness
    /// backstop class, exercised on every boot's replay of un-cursor-advanced
    /// local ops. Loss silently drops a user's write, not a cache entry.
    ApplyOp,
    /// A per-block idempotent cache rebuild (`UpdateFtsBlock`, etc.).
    CachePerBlock,
    /// A global cache rebuild (`RebuildTagsCache`, etc.) persisted under
    /// the `'__GLOBAL__'` sentinel.
    CacheGlobal,
}

impl QueueMetrics {
    /// #2509: record one persistent-enqueue event on the class + backoff-tier
    /// counters. Called from [`super::retry_queue::record_failure`] after the
    /// row is durably written with the UPSERT's post-increment `attempts`.
    /// `retry_persist_capped` counts only the failure ladder's `attempts >= 4`
    /// rung (the 1 h cap), so measure-item 2 keeps asking about that rung;
    /// a shed row never ran (#4208).
    pub(crate) fn note_persistent_enqueue(
        &self,
        class: RetryPersistClass,
        attempts: i64,
        backoff: BackoffClass,
    ) {
        match class {
            RetryPersistClass::ApplyOp => {
                self.retry_persist_apply_op.fetch_add(1, Ordering::Relaxed);
            }
            RetryPersistClass::CachePerBlock => {
                self.retry_persist_cache.fetch_add(1, Ordering::Relaxed);
            }
            RetryPersistClass::CacheGlobal => {
                self.retry_persist_cache.fetch_add(1, Ordering::Relaxed);
                self.retry_persist_cache_global
                    .fetch_add(1, Ordering::Relaxed);
            }
        }
        if backoff == BackoffClass::Failure && attempts >= 4 {
            self.retry_persist_capped.fetch_add(1, Ordering::Relaxed);
        }
    }
}

impl QueueMetrics {
    /// #2187: seed the pending-retry gauge from an authoritative `COUNT(*)`
    /// (e.g. at sweeper boot). Negative counts are clamped to 0.
    pub fn seed_pending_retry_rows(&self, count: i64) {
        let value = u64::try_from(count).unwrap_or(0);
        self.pending_retry_rows.store(value, Ordering::Relaxed);
    }

    /// #2187: record that a fresh retry-queue row was INSERTed (not an
    /// UPSERT bump of an existing row).
    pub fn note_retry_row_inserted(&self) {
        self.note_retry_rows_inserted(1);
    }

    /// [`Self::note_retry_row_inserted`] for `inserted` rows.
    pub fn note_retry_rows_inserted(&self, inserted: u64) {
        self.pending_retry_rows
            .fetch_add(inserted, Ordering::Relaxed);
    }

    /// #2187: record that `deleted` retry-queue rows were removed. Floors at
    /// 0 (a stale-low gauge must never wrap around under u64), and is a
    /// no-op when `deleted == 0`.
    pub fn note_retry_rows_deleted(&self, deleted: u64) {
        if deleted == 0 {
            return;
        }
        let mut current = self.pending_retry_rows.load(Ordering::Relaxed);
        loop {
            let next = current.saturating_sub(deleted);
            match self.pending_retry_rows.compare_exchange_weak(
                current,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(observed) => current = observed,
            }
        }
    }

    /// #2187: true when the gauge believes at least one retry-queue row may
    /// exist. Only consulted to SKIP work — see field docs for the bias.
    pub fn has_pending_retry_rows(&self) -> bool {
        self.pending_retry_rows.load(Ordering::Relaxed) > 0
    }
}

impl Default for QueueMetrics {
    fn default() -> Self {
        // Millis since epoch fits in u64 for millions of years; saturate on overflow.
        let now_ms = u64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
        )
        .unwrap_or(u64::MAX);
        Self {
            fg_processed: AtomicU64::new(0),
            bg_processed: AtomicU64::new(0),
            bg_deduped: AtomicU64::new(0),
            fts_edits_since_optimize: AtomicU64::new(0),
            fts_last_optimize_ms: AtomicU64::new(now_ms),
            cached_block_count: AtomicU64::new(0),
            // #385: u64::MAX sentinel = "never computed"; 0 timestamp =
            // "never refreshed". The first status poll forces a recompute.
            cached_op_log_count: AtomicU64::new(u64::MAX),
            cached_op_log_count_at_ms: AtomicU64::new(0),
            fg_high_water: AtomicU64::new(0),
            bg_high_water: AtomicU64::new(0),
            fg_errors: AtomicU64::new(0),
            bg_errors: AtomicU64::new(0),
            fg_apply_dropped: AtomicU64::new(0),
            fg_apply_dropped_persisted: AtomicU64::new(0),
            bg_dropped: AtomicU64::new(0),
            bg_dropped_global: AtomicU64::new(0),
            fg_full_waits: AtomicU64::new(0),
            bg_full_waits: AtomicU64::new(0),
            retry_queue_persist_errors: AtomicU64::new(0),
            retry_queue_giveup_total: AtomicU64::new(0),
            last_materialize_ms: AtomicU64::new(0),
            pending_retry_rows: AtomicU64::new(0),
            retry_persist_apply_op: AtomicU64::new(0),
            retry_persist_cache: AtomicU64::new(0),
            retry_persist_cache_global: AtomicU64::new(0),
            retry_persist_capped: AtomicU64::new(0),
        }
    }
}

/// What the sync layer contributes to [`StatusInfo`]. The app's `get_status`
/// command builds it from `agaric_sync` and passes it to
/// `Materializer::status_with_sync`, so the materializer never reads the sync
/// crate (#4502). `Default` is the no-sync case: tests, and no scheduler.
#[derive(Debug, Clone, Default)]
pub struct SyncStatus {
    pub peer_failure_counts: Vec<(String, u32)>,
    pub snapshot_fallback_count: u64,
    pub snapshot_fallback_last: Option<agaric_core::sync_status::SnapshotFallbackLast>,
    pub audit_ingest_deferred: u64,
    pub audit_ingest_stalls: u64,
    pub audit_ingest_out_of_order: u64,
    pub audit_ingest_last_stall: Option<agaric_core::sync_status::AuditIngestStall>,
}

/// Snapshot of materializer + sync observability fields exposed to the
/// frontend via `get_status`. Fields are added additively so existing
/// specta-derived TS bindings keep compiling.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct StatusInfo {
    pub foreground_queue_depth: usize,
    pub background_queue_depth: usize,
    pub total_ops_dispatched: u64,
    pub total_background_dispatched: u64,
    /// Peak foreground queue depth observed in the current 5-minute
    /// metrics-snapshot window. Resets every dump tick (see
    /// `metrics_snapshot_task` in `coordinator.rs`); not an all-time peak.
    pub fg_high_water: u64,
    /// Peak background queue depth observed in the current 5-minute
    /// metrics-snapshot window. Same windowed-reset semantics as
    /// `fg_high_water`.
    pub bg_high_water: u64,
    /// Foreground tasks that exhausted their in-memory retry budget without
    /// succeeding. #3382 folded the former `fg_panics` field in here: under
    /// `panic = "abort"` a handler panic aborts the process, so a separate
    /// panic counter reads zero in every shipped build regardless of what
    /// happened.
    pub fg_errors: u64,
    /// Background twin of `fg_errors`, likewise inclusive of the panic arm
    /// that only debug/test builds can reach.
    pub bg_errors: u64,
    /// Foreground `ApplyOp` / `BatchApplyOps` tasks dropped after the
    /// 100ms in-memory retry exhausted (C-2a). Surfaces
    /// silent materializer divergence: a non-zero value means an
    /// apply-op landed in the op log but never reached the
    /// materialized `blocks` table on this run. Pair with the
    /// `kind=ApplyOp` / `kind=BatchApplyOps` warn lines in the log
    /// (which carry `seq` / `device_id` / `op_type`) for triage.
    /// Each `BatchApplyOps` drop counts once regardless of batch size.
    pub fg_apply_dropped: u64,
    /// Subset of `fg_apply_dropped` whose retry row was
    /// successfully persisted to `materializer_retry_queue`. The
    /// boot-time / periodic sweeper re-enqueues these onto the
    /// foreground queue so the apply-op is eventually retried. A
    /// large gap between `fg_apply_dropped` and
    /// `fg_apply_dropped_persisted` (after `BatchApplyOps` fan-out)
    /// indicates the persistence write path is failing — pair with
    /// `retry_queue_persist_errors` for triage.
    pub fg_apply_dropped_persisted: u64,
    // --- additions ---
    /// Number of background tasks that were either persisted to the retry
    /// queue or silently dropped after exhausting retries.
    pub bg_dropped: u64,
    /// Subset of `bg_dropped` attributable to global cache
    /// rebuilds (`RebuildTagsCache`, `RebuildPagesCache`,
    /// `RebuildAgendaCache`, `RebuildProjectedAgendaCache`,
    /// `RebuildTagInheritanceCache`, `RebuildPageIds`,
    /// `RebuildBlockTagRefsCache`). A non-zero value means at least
    /// one global cache rebuild was shed or persisted on this run.
    /// Worst-case staleness is bounded by the persistent-retry-queue
    /// backoff cap (1h) because every dropped global task is also
    /// recorded under the `'__GLOBAL__'` sentinel for sweeper-driven
    /// re-enqueue.
    pub bg_dropped_global: u64,
    /// Running count of background tasks deduped in the batch drain (was
    /// already tracked atomically; now surfaced).
    pub bg_deduped: u64,
    /// Number of times the foreground `enqueue_foreground` path awaited on
    /// a full channel. Non-zero indicates backpressure.
    pub fg_full_waits: u64,
    /// Number of times the blocking `enqueue_background` path awaited on a
    /// full channel. Non-zero indicates background backpressure on the
    /// blocking enqueue path (the shed path `try_enqueue_background`
    /// surfaces saturation via `bg_dropped` instead).
    pub bg_full_waits: u64,
    /// Count of failed `record_failure` calls (i.e. retry
    /// queue persistence writes that returned an error). Each
    /// dropped task that fails persistence twice contributes `+2`
    /// (first attempt + retry attempt). A non-zero value means the
    /// retry-queue write path itself is degraded; pair with
    /// `bg_dropped` and `fg_apply_dropped_persisted` to confirm
    /// whether tasks are being lost to persist failures.
    pub retry_queue_persist_errors: u64,
    /// Issue #157 sub-item D — number of retry-queue rows the sweeper
    /// has permanently given up on (hit `attempts >= MAX_ATTEMPTS` or
    /// `created_at < now - GIVE_UP_AGE_DAYS`). A non-zero value means
    /// at least one persisted task was permanently dropped on this
    /// run; pair with the `give_up_reason=…` warn lines for triage.
    pub retry_queue_giveup_total: u64,
    /// RFC 3339 timestamp of the most recent successful batch, if any.
    pub last_materialize_at: Option<String>,
    /// Seconds elapsed since `last_materialize_at`. None when no batch has
    /// completed yet.
    pub time_since_last_materialize_secs: Option<u64>,
    /// Row count of `op_log` at status-request time. `None` if the query
    /// failed for any reason (the status call never fails because of it).
    pub total_ops_in_log: Option<i64>,
    /// `(peer_id, consecutive_failure_count)` pairs for every peer the
    /// `SyncScheduler` has seen fail at least once. Empty when the
    /// scheduler is not injected (tests, legacy callers).
    pub sync_peer_failure_counts: Vec<(String, u32)>,
    /// Number of rows currently queued in `materializer_retry_queue` —
    /// per-block tasks waiting for their next retry window.
    pub retry_queue_pending: Option<i64>,
    /// #2509: persistent-enqueue events of the `ApplyOp` **correctness**
    /// class since process start (fresh INSERT + every escalating UPSERT).
    /// The signal that the durable tier is protecting a real primary-state
    /// write, not just cache freshness — expected to track boots with a
    /// nonempty prior session. Pair with `retry_persist_cache` to answer
    /// "is the persistent retry queue earning its keep?" (#2509 measure-item
    /// 1): correctness churn here vs. cache churn there.
    pub retry_persist_apply_op: u64,
    /// #2509: persistent-enqueue events of the idempotent **cache-rebuild**
    /// class (per-block + global) since process start. This is the class
    /// #2509 proposes could move to "mark dirty, rebuild on next boot/idle
    /// tick"; a near-zero field value is the evidence that would sanction
    /// retiring the persistent tier for caches.
    pub retry_persist_cache: u64,
    /// #2509: subset of `retry_persist_cache` attributable to **global**
    /// cache rebuilds (`'__GLOBAL__'` sentinel).
    pub retry_persist_cache_global: u64,
    /// #2509: persistent-enqueue events that reached the **1h backoff-cap**
    /// tier (`attempts >= 4` on the failure ladder; a shed row's 5 min cap
    /// is not counted). #2509 measure-item 2: if this stays ~0 in the
    /// field, no failure mode ever exercises the deep backoff schedule and
    /// the next boot's reconcile would have covered the same ground.
    pub retry_persist_capped: u64,
    /// #1326 / #1057: process-global count of SQL-only fallback DECISIONS,
    /// keyed by `SqlOnlyFallbackReason` (`SpaceUnresolved` /
    /// `EngineMissingTarget`). TWO recorder classes, not one: the
    /// in-transaction `apply_*_via_loro` handlers that fall back to the
    /// SQL-only projection, and — since #4472 — the post-commit engine
    /// fan-outs (`dispatch_delete_descendants` / `dispatch_unswept_cohort`)
    /// that skip a cohort member absent from the target space's engine. Both
    /// mean "this block is not represented in that space's engine", which
    /// is why they share a counter; the two are
    /// still separable at triage by the `op` field — the in-tx recorders
    /// carry the op's own name (`delete_block`, `move_block`, …), and each
    /// fan-out carries a name unique to its site (`delete_block_cohort` for
    /// `dispatch_delete_descendants`, `move_block_unswept` for
    /// `dispatch_unswept_cohort`). It counts DECISIONS, not distinct blocks,
    /// and the two classes are not disjoint per block: a `DeleteBlock` whose
    /// SEED is absent records once in-tx and once again from the fan-out,
    /// whose cohort deliberately includes the seed — two increments, one
    /// transaction apart, for one block's one decision. Read it as "how often
    /// did we take this route", never as a population of blocks. Monotonic,
    /// never reset. **In production every arm is unreachable on a
    /// well-formed, fully-reconciled op log**, so a non-zero value signals an
    /// unexpected space-resolution or engine-membership miss that warrants
    /// investigation — pair with the `sql_only_fallback` warn lines (which
    /// carry `op` + `reason`) for triage. Sourced from
    /// [`super::handlers::sql_only_fallback::count`].
    pub sql_only_fallback_count: u64,
    /// #2031: process-global count of descendant fan-out
    /// skips that left the Loro engine potentially divergent from SQL.
    /// Bumped whenever `super::handlers::apply::dispatch_restore_descendants`,
    /// `super::handlers::apply::dispatch_delete_descendants` or — since
    /// #4390 — `super::handlers::apply::dispatch_unswept_cohort` aborts at a
    /// divergence-leaving early-return: a malformed root payload, a
    /// `resolve_block_space` error, or a missing space (for the un-sweep
    /// fan-out, a `resolve_soft_deleted_block_space` that answered `None`).
    /// Monotonic, never reset. Mirrors `fg_apply_dropped`'s "silent
    /// divergence" signal for the fan-out paths, which otherwise heal only
    /// on full boot replay. A non-zero value means SQL
    /// deleted/restored/re-derived a cohort the engine did not mirror on
    /// this run — pair with the `restore-cascade fanout` / `delete-cascade
    /// fanout` / `un-sweep fanout` warn/trace lines for triage. Sourced from
    /// [`super::handlers::descendant_fanout_dropped::count`].
    pub descendant_fanout_dropped: u64,
    /// #1319: process-global, cross-session count of sync snapshot-fallbacks
    /// taken because a peer advertised a `from_vv` unreachable from our local
    /// `oplog_vv()`. Monotonic, never reset. A steadily rising
    /// value means sync keeps falling back to snapshot catch-up instead of
    /// applying incremental updates — pair with `snapshot_fallback_last` (and
    /// the `target=sync_protocol::snapshot_fallback` debug lines) to see the
    /// offending peer / reason. Sourced from
    /// `sync_protocol::snapshot_fallback_metrics::count`.
    pub snapshot_fallback_count: u64,
    /// #1319: the most recent sync snapshot-fallback occurrence (peer id,
    /// space id, diagnostic reason, monotonic occurrence ordinal), or `None`
    /// if none has happened in this process. Lets an operator correlate a
    /// recurring fallback pattern without scraping per-session log lines.
    /// Sourced from
    /// `sync_protocol::snapshot_fallback_metrics::last`.
    pub snapshot_fallback_last: Option<agaric_core::sync_status::SnapshotFallbackLast>,
    /// #3727: process-global count of replicated audit op records left for the
    /// peer to re-ship because a transient DB failure hit their device's chain
    /// (`BatchIngestOutcome::deferred`, summed over every pull session).
    /// Monotonic, never reset. A few is an ordinary busy writer; a total that
    /// keeps climbing session after session is the permanent-stall condition —
    /// the same device's tail being re-downloaded and discarded forever because
    /// a failure classified as transient (`AppError::Database`) is actually a
    /// full disk, a read-only mount or a corrupt `op_log` page. Pair with
    /// `audit_ingest_last_stall`. Sourced from
    /// `sync_protocol::audit_ingest_metrics::deferred_records`.
    pub audit_ingest_deferred: u64,
    /// #3727: process-global count of *stall events* — one per device whose
    /// chain was deferred in a batch, as opposed to `audit_ingest_deferred`,
    /// which counts the records that cost. Monotonic, never reset. Sourced from
    /// `sync_protocol::audit_ingest_metrics::stalls`.
    pub audit_ingest_stalls: u64,
    /// #3726: process-global count of replicated audit records presented out of
    /// ascending-`seq` order for their device. Monotonic, never reset, and
    /// **expected to stay zero** — `collect_ops_for_peer` emits
    /// `ORDER BY device_id ASC, seq ASC` and the ingest buffer preserves it. A
    /// non-zero value means something reordered or parallelised the batch
    /// between those two points, and that the ingest defer policy has therefore
    /// been able to advertise a frontier stepping over a record we do not hold
    /// — a permanent hole in that device's replicated history. Sourced from
    /// `sync_protocol::audit_ingest_metrics::out_of_order_records`.
    pub audit_ingest_out_of_order: u64,
    /// #3727: the most recent audit-ingest stall (peer, op device, faulting
    /// seq, consecutive-batch run, rendered error), or `None` if none has
    /// happened in this process. `consecutive` is the field that separates a
    /// passing busy writer from a device whose audit history is frozen.
    /// Sourced from `sync_protocol::audit_ingest_metrics::last`.
    pub audit_ingest_last_stall: Option<agaric_core::sync_status::AuditIngestStall>,
}
