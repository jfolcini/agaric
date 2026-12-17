//! Consumer loops for the materializer foreground and background queues.
//!
//! ## Two-tier retry semantics
//!
//! Both consumers run failed tasks through the shared [`retry_with_backoff`]
//! helper; the **schedule** and **observability contract** differ:
//!
//! - **Foreground** ([`process_single_foreground_task`]): `ApplyOp`,
//!   `BatchApplyOps`, `Barrier`. One retry after a constant 100 ms. On
//!   exhaustion it bumps `fg_errors` (and, for apply tasks, `fg_apply_dropped`
//!   plus a divergence warn carrying op coords), then **persists** the failure
//!   to `materializer_retry_queue` (one `ApplyOp` row per record; batches fan
//!   out) for the sweeper's minute-to-hour schedule. Persisted `ApplyOp` rows
//!   are exempt from the give-up triggers: the cursor's MAX-semantics advance
//!   has already leapt past the dropped seq, so the row is the only remaining
//!   recovery net. The sweeper retires one only when its op_log row is gone or
//!   a later `purge_block` supersedes it (re-applying out of order would
//!   resurrect purged data).
//! - **Background** ([`run_background`]): cache rebuilds, FTS reindex,
//!   attachment cleanup. Two retries, exponential 150 ms / 300 ms. A schedule
//!   that ends on a busy writer (`AppError::is_write_contention`) runs again
//!   and is not an exhaustion. Otherwise it bumps `bg_errors` and persists
//!   retryable tasks to `materializer_retry_queue`: idempotent per-block tasks
//!   (`UpdateFtsBlock`, `ReindexBlockLinks`, `ReindexBlockTagRefs`) and global
//!   cache rebuilds under the `'__GLOBAL__'` sentinel, so a failure or
//!   saturation drop does not leave caches stale until the next user mutation.
//!   Truly non-retryable tasks (`RebuildFtsIndex`, `FtsOptimize`,
//!   `CleanupOrphanedAttachments`, …) are counted on `bg_dropped` without
//!   persistence.
//!
//! The in-memory backoffs handle transient WAL-lock contention; the persistent
//! retry queue handles harder failures (corrupt snapshot, missing block) that
//! need operator-scale recovery time. The two schedules are independent; see
//! [`retry_with_backoff`] and `INITIAL_BACKOFF_MS` in [`run_background`].

use sqlx::SqlitePool;
use std::mem;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use tokio::sync::mpsc;
use tracing::{Instrument, instrument};

use super::FOREGROUND_CAPACITY;
use super::MaterializeTask;
use super::dedup::dedup_tasks;
use super::handlers::{handle_background_task_metered, handle_foreground_task};
use super::metrics::QueueMetrics;

pub(super) fn log_consumer_result(
    label: &str,
    result: &Result<Result<(), agaric_core::error::AppError>, tokio::task::JoinError>,
    level: tracing::Level,
) {
    // Callers parameterise the failure level so transient (about-to-be-retried)
    // failures emit at `debug` and only operator-actionable failures (panics,
    // retry exhaustion) emit at `error`; otherwise every transient WAL-lock
    // contention would reach bug-report log captures even when the retry
    // succeeded.
    // Local macro: expands the five-arm `Level` dispatch once. `$err` is the
    // bound error; `$msg` the static message.
    macro_rules! log_at_level {
        ($err:expr, $msg:literal) => {
            match level {
                tracing::Level::ERROR => tracing::error!(label, error = %$err, $msg),
                tracing::Level::WARN => tracing::warn!(label, error = %$err, $msg),
                tracing::Level::INFO => tracing::info!(label, error = %$err, $msg),
                tracing::Level::DEBUG => tracing::debug!(label, error = %$err, $msg),
                tracing::Level::TRACE => tracing::trace!(label, error = %$err, $msg),
            }
        };
    }
    match result {
        Ok(Ok(())) => {}
        Ok(Err(e)) => log_at_level!(e, "error processing materializer task"),
        Err(e) => log_at_level!(e, "materializer task panicked"),
    }
}

/// An abort-on-drop wrapper around a [`tokio::task::JoinHandle`].
///
/// Each `retry_with_backoff` attempt runs inside its own `tokio::task::spawn`.
/// That spawn isolates a panicking handler from the consumer loop **only in a
/// build that unwinds**: debug/test, and every test binary (Cargo ignores a
/// profile's `panic` key for test targets). The shipped binary sets
/// `panic = "abort"` in the workspace root's `[profile.release]`, where a
/// handler panic aborts the process before any join result exists. What the
/// spawn buys in every profile is the cancellation contract this guard
/// implements: the consumer loop runs as a Task on the
/// [`JoinSet`](super::coordinator::Materializer) and `shutdown()`'s
/// `abort_all()` cancels it at its next `.await`, which is the `.await` on the
/// attempt's `JoinHandle`. A bare `tokio::task::spawn` is **detached**:
/// aborting the awaiting consumer drops the handle but the attempt keeps
/// running against the (closing) writer pool.
///
/// `Drop` calls [`JoinHandle::abort`], so a cancelled consumer cancels its
/// in-flight attempt. Normal completion is unaffected: the guard polls the
/// inner handle as a [`Future`], and the post-completion `abort()` is a no-op
/// on a finished task.
struct AbortOnDrop<T> {
    handle: tokio::task::JoinHandle<T>,
}

impl<T> AbortOnDrop<T> {
    fn new(handle: tokio::task::JoinHandle<T>) -> Self {
        Self { handle }
    }
}

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        // No-op if the task has already finished; otherwise signals
        // cancellation, observed at the attempt's next `.await` point.
        self.handle.abort();
    }
}

impl<T> std::future::Future for AbortOnDrop<T> {
    type Output = Result<T, tokio::task::JoinError>;

    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Self::Output> {
        // `JoinHandle` is `Unpin`, so it is safe to poll it through a
        // mutable reference without structural pinning.
        std::pin::Pin::new(&mut self.handle).poll(cx)
    }
}

/// Spawn a `retry_with_backoff` attempt and immediately wrap its handle in
/// [`AbortOnDrop`] so cancelling the awaiting consumer loop also cancels the
/// in-flight attempt. Returns the awaited `Result`, the same shape as
/// `tokio::task::spawn(fut).await`.
///
/// The `Err(JoinError)` half is an unwind-only signal: it carries a handler
/// panic in debug/test builds and cannot be produced in a `panic = "abort"`
/// release build, where the process is already gone. Read its absence as "no
/// panic was *observable*", never as "nothing panicked".
async fn run_attempt_cancellable<F>(fut: F) -> Result<F::Output, tokio::task::JoinError>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    AbortOnDrop::new(tokio::task::spawn(fut)).await
}

/// Outcome of a [`retry_with_backoff`] loop.
///
/// Captures enough state for the caller to bump the right metric counters and
/// emit retry-exhaustion warnings without re-running the task:
/// * `succeeded = true` ⇒ `last_error_msg = None`
/// * `succeeded = false` ⇒ `last_error_msg = Some(_)`, carrying a
///   `"panic: …"` prefix when the attempt panicked in an unwinding build
///
/// There is deliberately no `panicked` flag: it could only be set from the
/// unwind-only `Err(JoinError)` arm, so in the shipped (`panic = "abort"`)
/// binary it would be structurally `false`, a false-health signal. A panicked
/// attempt is a failed attempt, counted on `fg_errors` / `bg_errors`; the
/// distinction survives in `last_error_msg`'s `"panic: "` prefix and the
/// `error`-level "materializer task panicked" log line, both of which exist
/// only when the build unwound.
#[derive(Debug)]
pub(super) struct RetryOutcome {
    pub succeeded: bool,
    pub last_error_msg: Option<String>,
    /// The last attempt failed because another writer held the database
    /// ([`agaric_core::error::AppError::is_write_contention`]).
    pub contended: bool,
}

/// Run an async task, retrying up to `max_retries` times on failure with the
/// backoff returned by `backoff_for(attempt)`. Each invocation runs inside a
/// freshly spawned `tokio::task`, so in an unwinding build (debug/test) a panic
/// in the handler surfaces here as `Err(JoinError)` and does not crash the
/// consumer loop. The shipped binary is built with `panic = "abort"`, where the
/// same panic takes the process down: the isolation is a debug/test property,
/// not a release guarantee (see the `panic` key's rationale in the workspace
/// root `Cargo.toml`).
///
/// Shared by [`process_single_foreground_task`] (single retry, 100 ms constant
/// backoff) and [`run_background`] (2 retries, exponential 150 ms / 300 ms);
/// the schedule is the only difference and is parameterised via `backoff_for`.
///
/// This in-memory backoff covers transient WAL-lock contention at ms scale;
/// the persistent retry-queue schedule for *exhausted* background tasks is
/// separate and lives in [`super::retry_queue::backoff_delay_for`].
pub(super) async fn retry_with_backoff<S, Fut>(
    label: &str,
    max_retries: u32,
    backoff_for: impl Fn(u32) -> std::time::Duration,
    mut spawn_attempt: S,
) -> RetryOutcome
where
    S: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<(), agaric_core::error::AppError>> + Send + 'static,
{
    let mut outcome = RetryOutcome {
        succeeded: false,
        last_error_msg: None,
        contended: false,
    };

    let first = run_attempt_cancellable(spawn_attempt()).await;
    match &first {
        Ok(Ok(())) => {
            outcome.succeeded = true;
            return outcome;
        }
        Ok(Err(e)) => {
            outcome.last_error_msg = Some(format!("{e:?}"));
            outcome.contended = e.is_write_contention();
            // Demote a first-attempt non-panic failure to `debug`: the loop
            // below emits a `warn!("retrying failed materializer task …")`, and
            // if the retry succeeds the operator should NOT see an `error`
            // line. Final escalation lives below the loop. Panics keep their
            // `error` level: they break the consumer's invariants.
            log_consumer_result(label, &first, tracing::Level::DEBUG);
        }
        // Unwind-only arm: a `JoinError` reaches us only when the attempt
        // panicked *and* the build unwound; under `panic = "abort"` the process
        // dies inside the attempt. Kept for the debug/test isolation it
        // provides (and `JoinHandle`'s cancellation variant), not as a
        // production recovery path. A panic is never retried: re-running a
        // handler that violated its own invariants just re-runs the bug.
        Err(e) => {
            outcome.last_error_msg = Some(format!("panic: {e:?}"));
            log_consumer_result(label, &first, tracing::Level::ERROR);
            return outcome;
        }
    }

    for attempt in 1..=max_retries {
        let backoff = backoff_for(attempt);
        let backoff_ms = u64::try_from(backoff.as_millis()).unwrap_or(u64::MAX);
        tracing::warn!(
            label,
            retry = attempt,
            backoff_ms,
            "retrying failed materializer task after {backoff_ms}ms backoff"
        );
        tokio::time::sleep(backoff).await;
        let retry = run_attempt_cancellable(spawn_attempt()).await;
        let retry_label = format!("{label}-retry-{attempt}");
        match &retry {
            Ok(Ok(())) => {
                // Pairs with the demoted `debug` first-attempt failure so an
                // operator chasing a transient WAL-lock can confirm the task
                // completed. `fg_errors` / `bg_errors` are NOT bumped here.
                tracing::info!(
                    label,
                    retry = attempt,
                    "materializer task succeeded after retry"
                );
                outcome.succeeded = true;
                outcome.last_error_msg = None;
                outcome.contended = false;
                return outcome;
            }
            Ok(Err(e)) => {
                outcome.last_error_msg = Some(format!("{e:?}"));
                outcome.contended = e.is_write_contention();
                // Same as the first-attempt arm: these intermediate failures are
                // about to be retried again (or escalated below), so `debug`.
                log_consumer_result(&retry_label, &retry, tracing::Level::DEBUG);
            }
            // Unwind-only, exactly as the first-attempt arm above (#3295).
            Err(e) => {
                outcome.last_error_msg = Some(format!("panic: {e:?}"));
                outcome.contended = false;
                log_consumer_result(&retry_label, &retry, tracing::Level::ERROR);
                return outcome;
            }
        }
    }

    log_exhausted_schedule(label, &outcome);
    outcome
}

/// [`retry_with_backoff`]'s closing log line, for a schedule that did not
/// succeed.
fn log_exhausted_schedule(label: &str, outcome: &RetryOutcome) {
    // Retries exhausted: surface a single operator-facing `error` line so the
    // demoted intermediate failures don't leave the logs silent. Panicking
    // attempts never reach here: both `Err(JoinError)` arms `return` after
    // logging at `error` themselves.
    //
    // A schedule that ends on a busy writer is not an error in the task: the
    // background consumer runs it again, and an `error` line per pass would
    // fill a bug report with tasks that then succeeded.
    if outcome.contended {
        tracing::warn!(
            label,
            "writer busy through every attempt of a materializer task"
        );
    } else if !outcome.succeeded
        && let Some(msg) = outcome.last_error_msg.as_deref()
    {
        tracing::error!(label, error = msg, "error processing materializer task");
    }
}

// The foreground consumer loop is the async core's hardest path to debug from
// logs alone (queues, barriers, batch-apply), so a long-lived span gives every
// task processed inside it parent context. `skip_all`: the `MaterializeTask`s
// draining through here carry op payloads / note content, so never record args.
#[instrument(
    name = "materializer.run_foreground",
    skip_all,
    fields(queue = "foreground")
)]
pub(super) async fn run_foreground(
    pool: SqlitePool,
    mut rx: mpsc::Receiver<MaterializeTask>,
    shutdown_flag: Arc<AtomicBool>,
    metrics: Arc<QueueMetrics>,
    loro: Arc<crate::loro::shared::LoroState>,
) {
    loop {
        let Some(first_task) = rx.recv().await else {
            break;
        };
        let mut batch = vec![first_task];
        while let Ok(task) = rx.try_recv() {
            batch.push(task);
            if batch.len() >= FOREGROUND_CAPACITY {
                break;
            }
        }
        // A `mat_batch` span for this drained batch gives every log line
        // emitted during processing the shared prefix
        // (`mat_batch{kind="fg",size=N}`).
        let batch_size = batch.len();
        let batch_span = tracing::info_span!("mat_batch", kind = "fg", size = batch_size);
        async {
            let mut segment: Vec<MaterializeTask> = Vec::new();
            for task in batch {
                if matches!(task, MaterializeTask::Barrier(_)) {
                    if !segment.is_empty() {
                        process_foreground_segment(&pool, mem::take(&mut segment), &metrics, &loro)
                            .await;
                    }
                    process_single_foreground_task(&pool, task, &metrics, &loro).await;
                } else {
                    segment.push(task);
                }
            }
            if !segment.is_empty() {
                process_foreground_segment(&pool, segment, &metrics, &loro).await;
            }
            // Record "we just finished a batch" timestamp so status
            // consumers can detect stalled materializers.
            record_last_materialize(&metrics);
        }
        .instrument(batch_span)
        .await;
        if shutdown_flag.load(Ordering::Acquire) {
            break;
        }
    }
    tracing::info!("foreground queue closed");
}

/// Stamp the current wall-clock millisecond on `metrics.last_materialize_ms`
/// after a successful batch (read via `load(Relaxed)` in `StatusInfo`
/// rendering). Monotonicity is not required: it records the most recent
/// successful batch time.
fn record_last_materialize(metrics: &QueueMetrics) {
    // Millis since epoch fits in u64 for millions of years; saturate on overflow.
    let now_ms = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or(u64::MAX);
    metrics.last_materialize_ms.store(now_ms, Ordering::Relaxed);
}

/// Bounded persist-retry budget for [`record_failure_with_retry`]: total number
/// of `record_failure` attempts. The first is immediate; each later attempt
/// waits [`PERSIST_RETRY_BACKOFF`] first.
///
/// A single retry left a real loss window: if both the first attempt and the
/// retry hit transient WAL-lock contention, the op stayed unmaterialized (the
/// foreground apply already failed, so the op never advances the cursor and
/// boot replay does not cover it). A few more bounded attempts turn the common
/// transient-contention case from "lost" into "persisted to the retry queue"
/// without unbounded blocking of the consumer. Kept small deliberately: this is
/// defense in depth, not the snapshot-rebuild fallback.
const PERSIST_RETRY_ATTEMPTS: u32 = 4;

/// Constant backoff between persist attempts. Short because the only expected
/// failure is brief WAL-lock contention; worst-case added latency is
/// `(PERSIST_RETRY_ATTEMPTS - 1) * PERSIST_RETRY_BACKOFF`.
const PERSIST_RETRY_BACKOFF: std::time::Duration = std::time::Duration::from_millis(100);

/// Persist a failed task to `materializer_retry_queue`, retrying a small
/// bounded number of times with a short backoff if a write fails.
///
/// The persistence path is itself a SQLite write that can hit the same
/// WAL-lock contention as the primary task. Without the retry, a transient lock
/// would silently leak the task: the op never materialized (the foreground
/// apply already exhausted its own retry) and boot replay does not cover it (its
/// op_log seq is `<= cursor`), so a lost persist is a permanent, silent
/// un-materialization.
///
/// Every failed [`super::retry_queue::record_failure`] call bumps
/// [`QueueMetrics::retry_queue_persist_errors`], first attempt and retries
/// alike.
///
/// Returns `true` if the task is durably persisted (any attempt succeeded),
/// `false` if every attempt in the bounded budget failed. Callers use it to
/// decide whether to bump the "successfully queued for retry" sub-counters
/// (e.g. `fg_apply_dropped_persisted`).
pub(super) async fn record_failure_with_retry(
    pool: &SqlitePool,
    task: &MaterializeTask,
    last_error: &str,
    metrics: &Arc<QueueMetrics>,
) -> bool {
    use super::retry_queue::record_failure;
    persist_with_retry(metrics, || record_failure(pool, task, last_error, metrics)).await
}

/// The retry budget of [`record_failure_with_retry`], over any persist attempt:
/// a test heals the failure between two attempts instead of racing the backoff
/// from another task.
pub(super) async fn persist_with_retry<Fut>(
    metrics: &QueueMetrics,
    mut persist: impl FnMut() -> Fut,
) -> bool
where
    Fut: Future<Output = Result<(), agaric_core::error::AppError>>,
{
    for attempt in 1..=PERSIST_RETRY_ATTEMPTS {
        match persist().await {
            Ok(()) => {
                if attempt > 1 {
                    tracing::info!(attempt, "#851: record_failure succeeded on retry");
                }
                return true;
            }
            Err(e) => {
                metrics
                    .retry_queue_persist_errors
                    .fetch_add(1, Ordering::Relaxed);
                if attempt < PERSIST_RETRY_ATTEMPTS {
                    tracing::warn!(
                        error = %e,
                        attempt,
                        attempts = PERSIST_RETRY_ATTEMPTS,
                        "#851: record_failure attempt failed; retrying after backoff"
                    );
                    tokio::time::sleep(PERSIST_RETRY_BACKOFF).await;
                } else {
                    tracing::error!(
                        error = %e,
                        attempts = PERSIST_RETRY_ATTEMPTS,
                        "#851: record_failure exhausted its bounded retry budget — \
                         task dropped without persistence"
                    );
                }
            }
        }
    }
    false
}

async fn process_foreground_segment(
    pool: &SqlitePool,
    tasks: Vec<MaterializeTask>,
    metrics: &Arc<QueueMetrics>,
    loro: &Arc<crate::loro::shared::LoroState>,
) {
    // Tasks run strictly FIFO. Bucketing by `extract_block_id(task)` and
    // dispatching buckets in parallel was unsafe: a `CreateBlock` cascade
    // (parent op + child op in one segment) split into two buckets that ran
    // concurrently, so the child's apply could race ahead and SQLite rejected
    // its `INSERT` on the `blocks.parent_id` FK; and `BatchApplyOps` keyed on
    // `records[0].block_id` alone, so it could run in parallel with an
    // independent `ApplyOp` for one of its other block_ids and race to mutate
    // the same row. SQLite serialises writes (WAL, single writer), so the
    // parallel branch never gained throughput. Serial execution preserves
    // insertion order across both variants and guarantees parent-before-child.
    for task in tasks {
        process_single_foreground_task(pool, task, metrics, loro).await;
    }
}

// Per-task dispatch: the span where a stuck/dropped foreground task is
// diagnosed. `skip_all` because `task` carries op content; the parent
// `run_foreground` span plus this span's timing are the debugging hook.
#[instrument(name = "materializer.process_fg_task", skip_all)]
pub(super) async fn process_single_foreground_task(
    pool: &SqlitePool,
    task: MaterializeTask,
    metrics: &Arc<QueueMetrics>,
    loro: &Arc<crate::loro::shared::LoroState>,
) {
    // Barriers carry a `tokio::sync::Notify`; the only work is
    // `notify.notify_one()`, with no DB read, fallible step or retry semantic,
    // so it runs inline rather than in a spawned task, mirroring the bg side
    // in `run_background`.
    //
    // `fetch_add` MUST happen-before `notify_one()`: `flush_foreground()` awaits
    // `notify.notified()` and, on a `multi_thread` runtime, can resume on
    // another worker the instant `notify_one()` runs. A caller that then
    // samples `StatusInfo::total_ops_dispatched` (`fg_processed`) could read
    // the pre-increment value, the twin of the `bg_high_water`
    // sample-before-send race on the enqueue side. Incrementing first makes the
    // counter complete when the waiter wakes, as in the background consumer's
    // barrier handling (the increment is inside the drain loop, strictly before
    // the deferred `notify_one()` loop).
    if let MaterializeTask::Barrier(notify) = task {
        metrics.fg_processed.fetch_add(1, Ordering::Relaxed);
        notify.notify_one();
        return;
    }

    // A boot-replay chunk applies in one transaction. When that fails, each of
    // its ops takes the per-op path below, with its own retry and, on
    // exhaustion, its own retry-queue row, so one bad op ends up where it would
    // have with one task per op and its siblings still apply and advance the
    // cursor.
    if let MaterializeTask::ReplayApplyOps(records, dirty) = &task {
        match handle_foreground_task(pool, &task, loro).await {
            Ok(()) => {
                // A replayed op may carry a retry row from the previous boot, in
                // either spelling (`clear_on_success` takes both); left behind,
                // the sweeper would re-apply it out of order.
                for record in records.iter() {
                    let per_op = MaterializeTask::ReplayApplyOp(
                        Arc::new(record.clone()),
                        Some(dirty.clone()),
                    );
                    if let Err(e) =
                        super::retry_queue::clear_on_success(pool, &per_op, metrics).await
                    {
                        tracing::warn!(
                            error = %e,
                            "issue #378: failed to clear retry-queue row after durable fg \
                             success; row will be re-leased and re-cleared on the next sweep"
                        );
                    }
                }
                metrics.fg_processed.fetch_add(1, Ordering::Relaxed);
            }
            Err(e) => {
                tracing::warn!(
                    first_seq = records.first().map_or(0, |r| r.seq),
                    batch_size = records.len(),
                    error = %e,
                    "boot-replay chunk failed as one transaction — re-applying its ops \
                     one at a time (#5418)"
                );
                for record in records.iter() {
                    let per_op = MaterializeTask::ReplayApplyOp(
                        Arc::new(record.clone()),
                        Some(dirty.clone()),
                    );
                    process_with_retry(pool, per_op, metrics, loro).await;
                }
            }
        }
        return;
    }

    process_with_retry(pool, task, metrics, loro).await;
}

/// One foreground task through the retry schedule, then either the durable
/// success clear or the retry-exhausted failure record.
async fn process_with_retry(
    pool: &SqlitePool,
    task: MaterializeTask,
    metrics: &Arc<QueueMetrics>,
    loro: &Arc<crate::loro::shared::LoroState>,
) {
    // Foreground retry schedule: a single retry after a 100 ms constant
    // backoff (docs/architecture/data-and-events.md § Retry semantics).
    // Background uses exponential 150 ms / 300 ms; see `run_background`.
    let outcome = {
        let pool = pool.clone();
        let task = task.clone();
        let loro = Arc::clone(loro);
        retry_with_backoff(
            "fg",
            1,
            |_| std::time::Duration::from_millis(100),
            move || {
                let pool = pool.clone();
                let task = task.clone();
                let loro = Arc::clone(&loro);
                async move { handle_foreground_task(&pool, &task, &loro).await }
            },
        )
        .await
    };

    // No panic arm: a panicked attempt leaves `succeeded = false` (see
    // `RetryOutcome`) and is counted as the failure it is. A `fg_panics`
    // counter would only ever read zero in a shipped build, since under
    // `panic = "abort"` the process is gone before it could be written.
    if outcome.succeeded {
        // Confirmed-durable-success clear: a sweep-driven `ApplyOp` re-run that
        // succeeds here must remove its leased retry row (the sweeper does not
        // pre-clear on enqueue). `handle_foreground_task` returns `Ok(())` only
        // after `apply_op` commits. `clear_on_success` no-ops for non-retryable
        // fg tasks and for an ApplyOp that never had a row. Cleared only after
        // commit, so a crash mid-run leaves the row for the next sweep instead
        // of silently dropping the retry.
        if let Err(e) = super::retry_queue::clear_on_success(pool, &task, metrics).await {
            tracing::warn!(
                error = %e,
                "issue #378: failed to clear retry-queue row after durable fg success; \
                 row will be re-leased and re-cleared on the next sweep"
            );
        }
    } else {
        record_foreground_failure(pool, &task, outcome.last_error_msg.as_deref(), metrics).await;
    }
    metrics.fg_processed.fetch_add(1, Ordering::Relaxed);
}

/// Counts a foreground task that exhausted its retries and, for the apply
/// variants, persists it to `materializer_retry_queue` for the sweeper.
async fn record_foreground_failure(
    pool: &SqlitePool,
    task: &MaterializeTask,
    last_error: Option<&str>,
    metrics: &Arc<QueueMetrics>,
) {
    metrics.fg_errors.fetch_add(1, Ordering::Relaxed);
    // `ApplyOp` / `BatchApplyOps` tasks that exhaust the foreground retry are
    // otherwise dropped silently, and `fg_errors` alone lumps every fg failure
    // together, so a non-apply error would mask a real apply divergence. A
    // dedicated counter plus a warn line carrying the op coordinates (kind, seq,
    // device_id, op_type) makes the drop searchable in logs and surfaceable via
    // `StatusInfo`. Non-apply foreground failures keep the single counter.
    //
    // The failure is also persisted to `materializer_retry_queue` via
    // [`record_failure_with_retry`] so the sweeper re-enqueues it on the
    // minute-to-hour schedule used for background tasks. `BatchApplyOps`
    // fans out into one row per record, keyed by `(device_id, seq)`, so a
    // single bad op cannot poison sweep-time replay of the rest of the batch.
    // `fg_apply_dropped_persisted` counts per persisted row.
    let err_msg = last_error.unwrap_or("unknown error");
    match task {
        // A boot-replay op that exhausts retries is handled exactly like a
        // plain `ApplyOp`; its row keeps the replay flag (see `retry_queue`).
        MaterializeTask::ApplyOp(record) | MaterializeTask::ReplayApplyOp(record, _) => {
            tracing::warn!(
                kind = "ApplyOp",
                seq = record.seq,
                device_id = %record.device_id,
                op_type = %record.op_type,
                error = %err_msg,
                "foreground apply-op dropped after retry exhausted — materializer divergence"
            );
            if record_failure_with_retry(pool, task, err_msg, metrics).await {
                metrics
                    .fg_apply_dropped_persisted
                    .fetch_add(1, Ordering::Relaxed);
            }
            metrics.fg_apply_dropped.fetch_add(1, Ordering::Relaxed);
        }
        MaterializeTask::BatchApplyOps(records) => {
            if let Some(first) = records.first() {
                tracing::warn!(
                    kind = "BatchApplyOps",
                    seq = first.seq,
                    device_id = %first.device_id,
                    op_type = %first.op_type,
                    batch_size = records.len(),
                    error = %err_msg,
                    "foreground batch-apply-ops dropped after retry exhausted — materializer divergence (rest of batch implicitly dropped)"
                );
            } else {
                tracing::warn!(
                    kind = "BatchApplyOps",
                    batch_size = 0,
                    error = %err_msg,
                    "foreground batch-apply-ops dropped after retry exhausted — empty batch"
                );
            }
            // Persist each record as an individual ApplyOp retry row. The
            // `record.clone()` deep clone is cold-path: it runs only after
            // retry exhaustion.
            for record in records.iter() {
                let single = MaterializeTask::ApplyOp(Arc::new(record.clone()));
                if record_failure_with_retry(pool, &single, err_msg, metrics).await {
                    metrics
                        .fg_apply_dropped_persisted
                        .fetch_add(1, Ordering::Relaxed);
                }
            }
            metrics.fg_apply_dropped.fetch_add(1, Ordering::Relaxed);
        }
        _ => {}
    }
}

/// The bridge's seam: with `AGARIC_E2E_BACKGROUND_DELAY_MS` set, every
/// background batch starts that much later, which stands in for a vault whose
/// cache rebuilds outlast a view's re-read. Seeding such a vault through
/// commands takes a spec minutes. Debug builds only.
#[cfg(debug_assertions)]
async fn hold_back_for_e2e() {
    static DELAY_MS: OnceLock<u64> = OnceLock::new();
    let delay = *DELAY_MS.get_or_init(|| {
        std::env::var("AGARIC_E2E_BACKGROUND_DELAY_MS")
            .ok()
            .and_then(|ms| ms.parse().ok())
            .unwrap_or(0)
    });
    if delay > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    }
}

/// Push `task` onto `batch`, a [`MaterializeTask::CommitFanOut`] as the tasks
/// it carries.
fn unpack_into(batch: &mut Vec<MaterializeTask>, task: MaterializeTask) {
    match task {
        MaterializeTask::CommitFanOut(tasks) => batch.extend(tasks),
        task => batch.push(task),
    }
}

// #647: background consumer loop (cache fan-out, FTS). Same
// rationale + `skip_all` privacy guard as `run_foreground`.
#[instrument(
    name = "materializer.run_background",
    skip_all,
    fields(queue = "background")
)]
pub(super) async fn run_background(
    pool: SqlitePool,
    mut rx: mpsc::Receiver<MaterializeTask>,
    shutdown_flag: Arc<AtomicBool>,
    metrics: Arc<QueueMetrics>,
    read_pool: Option<SqlitePool>,
    app_data_dir: Arc<OnceLock<PathBuf>>,
) {
    loop {
        let Some(first) = rx.recv().await else {
            break;
        };
        #[cfg(debug_assertions)]
        hold_back_for_e2e().await;
        let mut batch = Vec::new();
        unpack_into(&mut batch, first);
        while let Ok(task) = rx.try_recv() {
            unpack_into(&mut batch, task);
        }
        let total_before = batch.len();
        let deduped = dedup_tasks(batch);
        let dedup_count = (total_before - deduped.len()) as u64;
        // A `mat_batch` span (kind="bg") gives every log line emitted while
        // processing this drained batch the shared prefix.
        let batch_span = tracing::info_span!(
            "mat_batch",
            kind = "bg",
            size = total_before,
            deduped = dedup_count
        );
        async {
            let mut pending_barriers: Vec<Arc<tokio::sync::Notify>> = Vec::new();
            for task in deduped {
                let rp_ref = read_pool.as_ref();
                // This increment already happens-before its `notify_one()`: the
                // notify is deferred into `pending_barriers` and fired only
                // after the whole `for task in deduped` loop, so every
                // `bg_processed` bump for the batch completes before any waiter
                // wakes. (`dedup_tasks`'s `RebuildPagesCacheCounts` doc relies
                // on the same barrier-after-batch invariant.)
                if let MaterializeTask::Barrier(ref notify) = task {
                    pending_barriers.push(Arc::clone(notify));
                    metrics.bg_processed.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
                process_single_background_task(&pool, rp_ref, &app_data_dir, &task, &metrics).await;
            }
            for barrier in pending_barriers {
                barrier.notify_one();
            }
            metrics.bg_deduped.fetch_add(dedup_count, Ordering::Relaxed);
            // Update last-batch timestamp after every drain (even if
            // some tasks failed — the consumer itself is alive).
            record_last_materialize(&metrics);
        }
        .instrument(batch_span)
        .await;
        if shutdown_flag.load(Ordering::Acquire) {
            break;
        }
    }
    tracing::info!("background queue closed");
}

/// Runs one non-barrier background task: retry, durable-success clear, and
/// failure recording.
async fn process_single_background_task(
    pool: &SqlitePool,
    read_pool: Option<&SqlitePool>,
    app_data_dir: &Arc<OnceLock<PathBuf>>,
    task: &MaterializeTask,
    metrics: &Arc<QueueMetrics>,
) {
    let outcome =
        run_background_task_with_retry(pool, read_pool, app_data_dir, task, metrics).await;
    let succeeded = outcome.succeeded;
    let last_error_msg = outcome.last_error_msg;
    // The panic arm folds into `bg_errors`, as on the foreground path: a
    // `bg_panics` counter could never move in a `panic = "abort"` release
    // build.
    if !succeeded {
        metrics.bg_errors.fetch_add(1, Ordering::Relaxed);
    }
    // Confirmed-durable-success clear: the sweeper leases a retry row rather
    // than pre-clearing it, so a row swept and re-run here is removed *after*
    // the work commits, exactly once. `handle_background_task` returns `Ok(())`
    // only after its write tx commits. `clear_on_success` is a DELETE-by-PK
    // no-op for retryable tasks that never had a row, cheap against the tiny
    // single-writer retry-queue table. Clearing before durable success would
    // lose data on a crash. Non-retryable tasks short-circuit inside
    // `clear_on_success` via `RetryKind::from_task`.
    if succeeded && let Err(e) = super::retry_queue::clear_on_success(pool, task, metrics).await {
        tracing::warn!(
            error = %e,
            "issue #378: failed to clear retry-queue row after durable bg success; \
             row will be re-leased and re-cleared on the next sweep"
        );
    }
    if !succeeded {
        record_background_failure(pool, task, last_error_msg.as_deref(), metrics).await;
    }
    metrics.bg_processed.fetch_add(1, Ordering::Relaxed);
}

/// Runs one background task through the background in-memory retry schedule (2
/// retries, exponential 150 ms / 300 ms), again for as long as the schedule
/// ends on a busy writer.
///
/// A task refused by a busy writer never ran and nothing about it is wrong: it
/// is a writer queued behind a command, and it waits. Counted as a failure it
/// goes to `materializer_retry_queue` for a minute or more, and commands sent
/// back to back (a folder import) hold the writer for longer than the
/// schedule's busy timeouts.
async fn run_background_task_with_retry(
    pool: &SqlitePool,
    read_pool: Option<&SqlitePool>,
    app_data_dir: &Arc<OnceLock<PathBuf>>,
    task: &MaterializeTask,
    metrics: &Arc<QueueMetrics>,
) -> RetryOutcome {
    loop {
        let outcome =
            run_background_retry_schedule(pool, read_pool, app_data_dir, task, metrics).await;
        if !outcome.contended {
            return outcome;
        }
    }
}

/// One pass of the background in-memory retry schedule.
async fn run_background_retry_schedule(
    pool: &SqlitePool,
    read_pool: Option<&SqlitePool>,
    app_data_dir: &Arc<OnceLock<PathBuf>>,
    task: &MaterializeTask,
    metrics: &Arc<QueueMetrics>,
) -> RetryOutcome {
    const MAX_RETRIES: u32 = 2;
    // Larger than the original 50 ms to reduce retry churn on transient WAL
    // lock contention; background tasks tolerate longer delays
    // (docs/architecture/data-and-events.md § Retry semantics).
    //
    // This is the *in-memory* per-batch retry budget. Tasks that exhaust it and
    // are retryable are persisted to `materializer_retry_queue` on the separate
    // minute-to-hour backoff in [`super::retry_queue::backoff_delay_for`];
    // bumping `INITIAL_BACKOFF_MS` only changes how long the consumer spins on a
    // failing task before persisting it.
    const INITIAL_BACKOFF_MS: u64 = 150;
    let pool = pool.clone();
    let rp = read_pool.cloned();
    let app_data_dir = app_data_dir.clone();
    let task = task.clone();
    // The metered handler gets the queue metrics so the durable
    // `RefreshTagUsageCount` obligation seeded by the `ReindexBlockTagRefs` arm
    // keeps `pending_retry_rows` accurate for `clear_on_success`'s fast path.
    let metrics = metrics.clone();
    retry_with_backoff(
        "bg",
        MAX_RETRIES,
        |attempt| {
            let backoff_ms = INITIAL_BACKOFF_MS * (1 << (attempt - 1));
            std::time::Duration::from_millis(backoff_ms)
        },
        move || {
            let pool = pool.clone();
            let rp = rp.clone();
            let app_data_dir = app_data_dir.clone();
            let task = task.clone();
            let metrics = metrics.clone();
            async move {
                let dir = app_data_dir.get().map(PathBuf::as_path);
                handle_background_task_metered(&pool, &task, rp.as_ref(), dir, &metrics).await
            }
        },
    )
    .await
}

/// Counts a background task that exhausted its retries and, when the task
/// is retryable, persists it to `materializer_retry_queue` for the sweeper.
async fn record_background_failure(
    pool: &SqlitePool,
    task: &MaterializeTask,
    last_error_msg: Option<&str>,
    metrics: &Arc<QueueMetrics>,
) {
    // Persist exhausted failures of retryable tasks to `materializer_retry_queue`
    // so the sweeper can re-enqueue them: idempotent per-block tasks
    // (UpdateFtsBlock, ReindexBlockLinks, ReindexBlockTagRefs) and global cache
    // rebuilds, which use the `'__GLOBAL__'` sentinel for `block_id` so a failed
    // rebuild does not leave caches stale until the next user mutation.
    //
    // The truly non-retryable tasks (`Barrier`, `RebuildFtsIndex`, `FtsOptimize`,
    // `CleanupOrphanedAttachments`, `RemoveFtsBlock`) hit the `else` arm and are
    // counted without persistence. (`ApplyOp` / `BatchApplyOps` are routed
    // exclusively to the foreground queue and never reach this site.)
    //
    // Persistence itself can fail (transient WAL contention on the retry-queue
    // write), so `record_failure_with_retry` retries a bounded number of times
    // and bumps `retry_queue_persist_errors` on every failed attempt.
    if let Some((kind, _)) = super::retry_queue::RetryKind::from_task(task) {
        let err_msg = last_error_msg.unwrap_or("unknown error");
        let persisted = record_failure_with_retry(pool, task, err_msg, metrics).await;
        // Bumped on BOTH the persist-success and persist-failure branches, so
        // `bg_dropped` counts tasks that left the primary materialization path
        // whether or not the retry-queue write succeeded.
        metrics.bg_dropped.fetch_add(1, Ordering::Relaxed);
        // Global-cache drops are counted separately so operators can tell a
        // per-block reindex backlog from a global-cache freshness gap. Bumped
        // regardless of `persisted`, so this stays a subset of `bg_dropped`.
        if kind.is_global() {
            metrics.bg_dropped_global.fetch_add(1, Ordering::Relaxed);
        }
        // `persisted` has no further consumer on the bg path; bound to name the
        // retry outcome at the call site.
        let _ = persisted;
    } else {
        // Truly non-retryable task: silent count, no persist.
        metrics.bg_dropped.fetch_add(1, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod no_retry_clone_tests {
    use super::*;
    use agaric_store::op_log::OpRecord;

    fn make_op_record(seq: i64) -> OpRecord {
        OpRecord {
            device_id: "dev-A".into(),
            seq,
            parent_seqs: None,
            hash: "deadbeef".into(),
            op_type: "create_block".into(),
            payload: "{}".into(),
            created_at: 1_736_942_400_000,
            block_id: None,
        }
    }

    /// The `BatchApplyOps` variant wraps its `Vec<OpRecord>` in an
    /// `Arc` so that the `task.clone()` calls on the foreground /
    /// background consumer retry paths are cheap refcount bumps instead
    /// of full deep clones of what can, during sync catch-up, be a
    /// multi-thousand-op chunk. Mobile (Android) RAM is constrained.
    ///
    /// This regression test pins the clone semantics directly via
    /// `Arc::strong_count` / `Arc::ptr_eq`:
    ///
    ///   1. Construction of a `BatchApplyOps(Arc::new(vec![...]))` leaves
    ///      the allocation at `strong_count == 1` (plus any strong refs
    ///      the test itself holds).
    ///   2. `task.clone()` — the operation every retry-prep site invokes
    ///      on the no-retry happy path — does NOT deep-clone the inner
    ///      Vec: the Arc refcount is bumped by one, and the cloned task
    ///      shares pointer identity with the original via `Arc::ptr_eq`.
    ///   3. Dropping either clone decrements the refcount; nothing leaks.
    #[test]
    fn batch_apply_ops_no_retry_does_not_deep_clone() {
        let records = Arc::new(vec![
            make_op_record(1),
            make_op_record(2),
            make_op_record(3),
        ]);
        assert_eq!(
            Arc::strong_count(&records),
            1,
            "freshly-constructed Arc<Vec<OpRecord>> should have strong_count == 1",
        );

        let task = MaterializeTask::BatchApplyOps(Arc::clone(&records));
        assert_eq!(
            Arc::strong_count(&records),
            2,
            "holding the Arc inside MaterializeTask plus the test binding \
             should leave strong_count == 2",
        );

        // The critical property: cloning the task (as
        // `consumer.rs::process_single_foreground_task` L~154 and
        // `consumer.rs::run_background` L~232/L~250 do on every retry
        // prep — including the no-retry happy path) must NOT
        // deep-clone the inner Vec. It is a refcount bump.
        let task_clone = task.clone();
        match &task_clone {
            MaterializeTask::BatchApplyOps(inner) => {
                assert_eq!(
                    Arc::strong_count(inner),
                    3,
                    "task.clone() must be a refcount bump (strong_count == 3), \
                     not a deep clone",
                );
                assert!(
                    Arc::ptr_eq(inner, &records),
                    "Arc::clone through task.clone() must preserve pointer identity \
                     — a deep clone would create a fresh allocation",
                );
            }
            other => panic!("expected BatchApplyOps variant, got {other:?}"),
        }

        drop(task_clone);
        assert_eq!(
            Arc::strong_count(&records),
            2,
            "dropping the cloned task should release exactly one strong ref",
        );
        drop(task);
        assert_eq!(
            Arc::strong_count(&records),
            1,
            "dropping the original task should return strong_count to 1",
        );
    }
}
