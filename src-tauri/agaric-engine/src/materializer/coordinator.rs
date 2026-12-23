//! Materializer struct, constructors, and public API.

use super::consumer;
use super::metrics::{QueueMetrics, StatusInfo, SyncStatus};
use super::{
    BACKGROUND_CAPACITY, FOREGROUND_CAPACITY, MaterializeTask, QUEUE_PRESSURE_DENOMINATOR,
    QUEUE_PRESSURE_NUMERATOR,
};
use agaric_core::error::AppError;
use agaric_core::foreground::LifecycleHooks;
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::sync::atomic::AtomicU32;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::Instant;

/// Minimum interval between `SELECT COUNT(*) FROM op_log` refreshes backing
/// [`StatusInfo::total_ops_in_log`]. The Status view polls every ~5s; serving a
/// cached value for 60s keeps the poll path O(1). The figure is best-effort
/// diagnostics, so up-to-60s staleness is acceptable.
pub(super) const OP_LOG_COUNT_CACHE_TTL_MS: u64 = 60_000;

/// Trailing-debounce quiet period for the inbound-sync cache-rebuild fan-out:
/// how long after the LAST inbound import the debounce loop waits before firing
/// the global rebuilds. Collapses a typing-cadence burst of inbound deltas into
/// a single fan-out.
///
/// With [`INBOUND_REBUILD_MAX_WAIT`] this bounds cache-staleness latency. It
/// only defers when a background rebuild is *enqueued*, never a foreground
/// read: during a sustained co-edit, derived-cache-backed views (tag usage
/// counts, page lists, agenda) can lag a remote edit by up to
/// `DEBOUNCE + MAX_WAIT` plus queue drain, an accepted tradeoff since these
/// caches are eventually consistent. It turns ~8 O(vault) scans per import into
/// 8 per burst.
pub const INBOUND_REBUILD_DEBOUNCE: Duration = Duration::from_millis(300);
/// Hard cap, measured from the FIRST inbound import of a burst, on how long the
/// fan-out can be deferred. Without it a sustained stream of imports each
/// arriving within [`INBOUND_REBUILD_DEBOUNCE`] of the previous one would slide
/// the trailing deadline forward forever.
pub(super) const INBOUND_REBUILD_MAX_WAIT: Duration = Duration::from_secs(2);

/// Shared trailing-debounce state that coalesces an argument-less global
/// full-vault cache-rebuild fan-out into a single fire per burst. TWO instances
/// exist on the [`Materializer`]:
///   - `inbound_rebuild_debounce`: the inbound-sync fan-out
///     (`INBOUND_SYNC_CACHE_REBUILD_TASKS`);
///   - `lifecycle_rebuild_debounce`: the LOCAL delete / restore / purge fan-out
///     (`FULL_CACHE_REBUILD_TASKS`, narrowed to
///     `CONTENT_LIFECYCLE_REBUILD_TASKS` for a proven content block via the
///     `needs_full` accumulator).
///
/// Each drain / op ARMS the relevant instance instead of fanning out inline
/// ([`Materializer::arm_inbound_rebuild_debounce`] /
/// [`Materializer::arm_lifecycle_rebuild_debounce`]); one driver task per
/// instance ([`Materializer::inbound_rebuild_debounce_loop`] /
/// [`Materializer::lifecycle_rebuild_debounce_loop`], both over the shared
/// [`Materializer::rebuild_debounce_loop`]) waits out the quiet period (capped
/// by max-wait) and fires the fan-out once per burst. Correctness rests on every
/// fired task being idempotent and reading current SQL state, so one fire after
/// a burst covers every coalesced op.
#[derive(Default)]
pub(super) struct InboundRebuildDebounce {
    /// `std::sync::Mutex`, never held across an `.await`: the loop snapshots
    /// under it and drops it before sleeping.
    pub(super) state: Mutex<DebounceState>,
    /// Woken by each arm so the loop recomputes its fire deadline. A
    /// `notify_one` that races ahead of the loop's `notified()` leaves a stored
    /// permit, so an arm cannot be lost.
    pub(super) notify: Notify,
    /// Test-only: number of times the loop has fired the fan-out, so the
    /// coalesce / trailing-fire / max-wait tests can assert a burst collapses to
    /// exactly one without observing cache state.
    #[cfg(test)]
    pub(super) fanout_fires: AtomicU64,
}

/// The mutable half of [`InboundRebuildDebounce`].
///
/// `armed` is true while a fan-out is pending. `first_request` anchors the
/// [`INBOUND_REBUILD_MAX_WAIT`] cap (burst start); `last_request` anchors
/// the [`INBOUND_REBUILD_DEBOUNCE`] trailing window (most recent import).
#[derive(Default)]
pub(super) struct DebounceState {
    pub(super) armed: bool,
    pub(super) first_request: Option<Instant>,
    pub(super) last_request: Option<Instant>,
    /// Monotonic arm counter. The loop snapshots it and, after firing, disarms
    /// ONLY if it is unchanged: an exact ABA guard, unlike comparing
    /// `last_request` `Instant`s, which two arms can share (a coarse clock, or
    /// the paused test clock with no `advance`) and wrongly disarm the second
    /// arm's pending fire.
    pub(super) seq: u64,
    /// LOCAL-lifecycle debounce only: which rebuild set the settled burst fires.
    /// OR-accumulated across the burst by
    /// [`super::Materializer::arm_lifecycle_rebuild_debounce`]: if ANY op needs
    /// the full set (a restore, or a page / tag / unknown / absent hint) the
    /// single fire escalates to `FULL_CACHE_REBUILD_TASKS`; the union is always
    /// correctness-safe. Reset to `false` on disarm.
    pub(super) needs_full: bool,
    /// LOCAL-lifecycle debounce only — whether the settled burst fires
    /// `RebuildPageIds`: OR-accumulated like `needs_full`, set by a purge.
    pub(super) needs_page_ids: bool,
}

/// Outcome of a NON-BLOCKING background enqueue
/// ([`Materializer::try_enqueue_background`]).
///
/// A queue-full shed is distinguishable from a real enqueue so the retry-queue
/// sweeper does not count a shed as a successful re-dispatch, nor `lease_entry`
/// the row with a stale `attempts` snapshot (racing the shed path's spawned
/// `record_failure` UPSERT and potentially rewinding the escalated
/// `next_attempt_at`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackgroundEnqueueOutcome {
    /// The task landed on the live background channel.
    Enqueued,
    /// The bounded channel was full; the task was dropped at enqueue time.
    /// If the task is retryable, a spawned
    /// [`super::retry_queue::record_failure`] has persisted it to
    /// `materializer_retry_queue` with [`super::retry_queue::SHED_LAST_ERROR`]
    /// and an escalated backoff — the shed self-heals via the sweeper.
    Shed,
}

/// Which queues are in a pressure or shed episode, so each warns once when an
/// episode starts rather than once per task. An episode ends at the first
/// enqueue that finds its queue back under the pressure threshold.
#[derive(Default)]
pub(super) struct PressureEpisodes {
    fg_pressured: AtomicBool,
    bg_pressured: AtomicBool,
    bg_shedding: AtomicBool,
    /// Tasks shed since the shed episode started.
    bg_shed: AtomicU64,
}

/// A property value of a template that a day or a meeting was made without,
/// since its key no longer admits it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct LeftOutValue {
    pub key: String,
    pub value: String,
}

type LeftOutHook = Box<dyn Fn(&[LeftOutValue]) + Send + Sync>;

#[derive(Clone)]
pub struct Materializer {
    /// Set once during [`Self::build`] and never replaced. `OnceLock` removes
    /// the per-call `Mutex` acquisition from the [`Self::fg_sender`] hot path
    /// while still gating post-shutdown sends through [`Self::shutdown_flag`].
    pub(super) fg_tx: Arc<OnceLock<mpsc::Sender<MaterializeTask>>>,
    /// Write-once background queue sender; see [`Self::fg_tx`].
    pub(super) bg_tx: Arc<OnceLock<mpsc::Sender<MaterializeTask>>>,
    pub(super) shutdown_flag: Arc<AtomicBool>,
    pub(super) metrics: Arc<QueueMetrics>,
    pub(super) reader_pool: SqlitePool,
    /// Write-capable pool the queue-saturation drop path in
    /// [`Self::try_enqueue_background`] uses to persist dropped global cache
    /// rebuilds to `materializer_retry_queue`; `reader_pool` is
    /// `PRAGMA query_only = ON`.
    pub(super) write_pool: SqlitePool,
    /// Test-only readiness/drain coordination for the block-count cache
    /// refreshes; absent from the production `Materializer`. See
    /// [`BlockCountTestHooks`].
    #[cfg(test)]
    pub(super) block_count_test_hooks: BlockCountTestHooks,
    /// The `record_failure` writes [`Self::try_enqueue_background`]'s Full arm
    /// has spawned and that have not finished. [`Self::settle_background`]
    /// waits for them before it reads which tasks were shed.
    pub(super) shed_persists: PendingTaskGate,
    pub(super) pressure_episodes: Arc<PressureEpisodes>,
    /// Test-only: force [`Self::try_enqueue_background`] down its Full arm
    /// without a genuinely saturated channel. Saturating it takes the writer
    /// hostage, which also blocks the `lease_entry` a mixed shed/enqueue batch
    /// needs, so the sweep case this flag covers is otherwise unreachable.
    #[cfg(any(test, feature = "test-util"))]
    pub(super) force_shed_after: std::sync::Arc<std::sync::atomic::AtomicI64>,
    /// App data directory the `CleanupOrphanedAttachments` task walks to
    /// reconcile `attachments/` files against the `attachments` table.
    ///
    /// Empty after construction; populated by [`Self::set_app_data_dir`] from
    /// `lib.rs` once the path resolves. Tests that do not exercise the GC path
    /// leave it empty, and `cleanup_orphaned_attachments` short-circuits with a
    /// debug log.
    pub(super) app_data_dir: Arc<OnceLock<PathBuf>>,
    /// See [`Self::on_local_commit`]. Empty in tests that wire none.
    local_commit_hook: Arc<OnceLock<Box<dyn Fn() + Send + Sync>>>,
    /// See [`Self::on_left_out`]. Empty in tests that wire none.
    left_out_hook: Arc<OnceLock<LeftOutHook>>,
    /// See [`Self::change_feed`].
    pub(super) change_feed: Arc<super::ChangeFeed>,
    /// Per-space Loro engine state the apply path mutates.
    ///
    /// Production receives the one process-wide instance from the app's `run`
    /// setup (also registered as Tauri managed state); the test constructors
    /// ([`Self::new`] / [`Self::with_read_pool`]) build a FRESH instance, so
    /// every `Materializer` has an isolated engine registry. LOCAL command
    /// paths reach it through [`Self::loro_state`]; the queue consumers thread
    /// a clone into `apply_op` / `apply_op_tx`.
    pub(super) loro: Arc<crate::loro::shared::LoroState>,
    /// Trailing-debounce state coalescing the inbound-sync cache-rebuild
    /// fan-out. Armed by [`Self::arm_inbound_rebuild_debounce`] per inbound
    /// import drain; [`Self::inbound_rebuild_debounce_loop`] (spawned in
    /// [`Self::build`]) fires the global rebuilds once per burst. See
    /// [`InboundRebuildDebounce`].
    pub(super) inbound_rebuild_debounce: Arc<InboundRebuildDebounce>,
    /// Trailing-debounce state coalescing the LOCAL delete / restore / purge
    /// global cache-rebuild fan-out. Armed by
    /// [`Self::arm_lifecycle_rebuild_debounce`] per lifecycle op;
    /// [`Self::lifecycle_rebuild_debounce_loop`] (spawned in [`Self::build`])
    /// fires the set once per burst. Per-block targeted FTS tasks stay enqueued
    /// inline. See [`InboundRebuildDebounce`].
    pub(super) lifecycle_rebuild_debounce: Arc<InboundRebuildDebounce>,
    /// Tracks every tokio task spawned via [`Self::spawn_task`] so
    /// [`Self::shutdown`] can `abort_all()` them. Otherwise long-running futures
    /// (an FTS rebuild taking many seconds) keep running after the
    /// `shutdown_flag` flip, holding the writer pool open while the shutdown
    /// sequence (sync stop, materializer flush, DB close) tears down state
    /// beneath them.
    ///
    /// Abort-on-shutdown contract: after `shutdown()` returns, every
    /// previously-spawned future has had cancellation signalled; it may take
    /// one more poll to terminate, and `shutdown()` deliberately does not block
    /// on that (it is sync, and the caller's tear-down already orders things).
    ///
    /// `std::sync::Mutex` is fine: every acquisition is a single sync
    /// `JoinSet::spawn` / `abort_all` call.
    pub(super) tasks: Arc<Mutex<JoinSet<()>>>,
    /// The runtime [`Self::spawn_task`] binds to when the caller is not inside
    /// one. Tauri's `setup` callback runs outside any runtime, so the app passes
    /// its `async_runtime` handle; the test constructors take the current one.
    pub(super) runtime: tokio::runtime::Handle,
}

/// Test-only readiness/drain coordination for the block-count cache refreshes,
/// kept out of the production [`Materializer`].
///
/// Production code WRITES the underlying flag/counter (in
/// [`Materializer::build`]'s initial refresh task and
/// [`Materializer::refresh_block_count_cache`]) through this handle, only under
/// `#[cfg(test)]`. The only readers,
/// [`Materializer::wait_for_initial_block_count_cache`] and
/// [`Materializer::wait_for_pending_block_count_refreshes`], are called from
/// `materializer::tests`.
#[cfg(test)]
#[derive(Clone)]
pub(super) struct BlockCountTestHooks {
    /// Set once the initial task spawned by [`Materializer::build`] has
    /// populated [`QueueMetrics::cached_block_count`]. Tests that overwrite
    /// `cached_block_count` with a simulated value must first await
    /// [`Materializer::wait_for_initial_block_count_cache`] so the stale writer
    /// cannot clobber it.
    pub(super) block_count_cache_ready_flag: Arc<AtomicBool>,
    pub(super) block_count_cache_ready_notify: Arc<Notify>,
    /// Count of in-flight `refresh_block_count_cache()` tasks spawned after the
    /// initial refresh (currently post-FTS-optimize).
    ///
    /// Incremented before each `tokio::spawn`, decremented via an RAII guard on
    /// every exit path (completion, panic, runtime-shutdown cancellation).
    /// Paired with [`Self::pending_block_count_refreshes_notify`]: on
    /// transition to zero the notify wakes tasks blocked in
    /// [`Materializer::wait_for_pending_block_count_refreshes`].
    pub(super) pending_block_count_refreshes: Arc<AtomicU32>,
    pub(super) pending_block_count_refreshes_notify: Arc<Notify>,
}

#[cfg(test)]
impl BlockCountTestHooks {
    fn new() -> Self {
        Self {
            block_count_cache_ready_flag: Arc::new(AtomicBool::new(false)),
            block_count_cache_ready_notify: Arc::new(Notify::new()),
            pending_block_count_refreshes: Arc::new(AtomicU32::new(0)),
            pending_block_count_refreshes_notify: Arc::new(Notify::new()),
        }
    }
}

/// RAII guard that decrements a pending-task counter
/// ([`BlockCountTestHooks::pending_block_count_refreshes`], or the shed-persist
/// counter behind [`PendingTaskGate`]) on drop and fires the matching notify
/// when it reaches zero.
///
/// A guard rather than an explicit decrement keeps the counter consistent when
/// the future panics or is cancelled mid-refresh; a missed decrement would
/// leave `wait_for_pending_block_count_refreshes` hung.
struct PendingRefreshGuard {
    counter: Arc<AtomicU32>,
    notify: Arc<Notify>,
}

/// Counter + notify pair that turns a fire-and-forget `Self::spawn_task` into
/// something a caller can await.
///
/// [`Self::enter`] bumps the counter *before* the spawn (so a waiter cannot slip
/// through the window between deciding to spawn and the future starting) and
/// hands back a [`PendingRefreshGuard`] that moves into the future and
/// decrements on every exit path.
#[derive(Clone)]
pub(super) struct PendingTaskGate {
    pending: Arc<AtomicU32>,
    notify: Arc<Notify>,
}

impl PendingTaskGate {
    fn new() -> Self {
        Self {
            pending: Arc::new(AtomicU32::new(0)),
            notify: Arc::new(Notify::new()),
        }
    }

    /// Register one in-flight task. Call on the *spawning* side, before
    /// `spawn_task`, and move the returned guard into the future.
    fn enter(&self) -> PendingRefreshGuard {
        self.pending.fetch_add(1, Ordering::AcqRel);
        PendingRefreshGuard {
            counter: self.pending.clone(),
            notify: self.notify.clone(),
        }
    }

    #[cfg(test)]
    pub(super) fn in_flight(&self) -> u32 {
        self.pending.load(Ordering::Acquire)
    }

    /// Await the counter reaching zero. Double-checked against the `Notified`
    /// future, so a notification fired between the load and the attach cannot
    /// be lost.
    async fn wait_for_drain(&self) {
        loop {
            if self.pending.load(Ordering::Acquire) == 0 {
                return;
            }
            let notified = self.notify.notified();
            if self.pending.load(Ordering::Acquire) == 0 {
                return;
            }
            notified.await;
        }
    }
}

impl Drop for PendingRefreshGuard {
    fn drop(&mut self) {
        // `prev == 1` means this decrement took the counter to zero; only that
        // thread notifies. If another thread re-increments before the notify,
        // it still fires: waiters re-check the counter on wake and re-park.
        let prev = self.counter.fetch_sub(1, Ordering::AcqRel);
        if prev == 1 {
            self.notify.notify_waiters();
        }
    }
}

impl Materializer {
    /// Test/tooling convenience constructor: single pool, no lifecycle hooks,
    /// and a FRESH [`crate::loro::shared::LoroState`], so each
    /// `Materializer::new` owns an isolated engine registry. Engine state is
    /// reachable via [`Self::loro_state`].
    pub fn new(pool: SqlitePool) -> Self {
        Self::build(
            pool.clone(),
            None,
            pool,
            None,
            Arc::new(crate::loro::shared::LoroState::new()),
            tokio::runtime::Handle::current(),
        )
    }

    pub fn with_read_pool(write_pool: SqlitePool, read_pool: SqlitePool) -> Self {
        Self::build(
            write_pool,
            Some(read_pool.clone()),
            read_pool,
            None,
            Arc::new(crate::loro::shared::LoroState::new()),
            tokio::runtime::Handle::current(),
        )
    }

    /// Construct a `Materializer` wired to app-foreground lifecycle hooks and
    /// the process-wide Loro engine state.
    ///
    /// The metrics-snapshot task skips its body when
    /// `lifecycle.is_foreground == false`, avoiding debug-level log writes
    /// while the app is backgrounded on mobile.
    ///
    /// `loro` is the engine state constructed at the top of the app's `run`
    /// setup; taking it as a constructor argument rather than a process global
    /// makes "engine state exists before the first op applies" true by
    /// construction.
    pub fn with_read_pool_and_lifecycle(
        write_pool: SqlitePool,
        read_pool: SqlitePool,
        lifecycle: LifecycleHooks,
        loro: Arc<crate::loro::shared::LoroState>,
        runtime: tokio::runtime::Handle,
    ) -> Self {
        Self::build(
            write_pool,
            Some(read_pool.clone()),
            read_pool,
            Some(lifecycle),
            loro,
            runtime,
        )
    }

    /// [`Self::build`]'s consumer spawns: the foreground consumer on the
    /// write pool, then the background consumer.
    fn spawn_consumers(
        &self,
        fg_rx: mpsc::Receiver<MaterializeTask>,
        bg_rx: mpsc::Receiver<MaterializeTask>,
        read_pool_for_consumer: Option<SqlitePool>,
    ) {
        {
            let p = self.write_pool.clone();
            let s = self.shutdown_flag.clone();
            let m = self.metrics.clone();
            let l = Arc::clone(&self.loro);
            Self::spawn_task(
                &self.tasks,
                &self.runtime,
                consumer::run_foreground(p, fg_rx, s, m, l),
            );
        }
        {
            let p = self.write_pool.clone();
            let s = self.shutdown_flag.clone();
            let m = self.metrics.clone();
            let d = self.app_data_dir.clone();
            Self::spawn_task(
                &self.tasks,
                &self.runtime,
                consumer::run_background(p, bg_rx, s, m, read_pool_for_consumer, d),
            );
        }
    }

    /// [`Self::build`]'s one-shot task that seeds
    /// [`QueueMetrics::cached_block_count`] from a live `COUNT(*)`.
    fn spawn_initial_block_count_task(&self) {
        let p = self.reader_pool.clone();
        let m = self.metrics.clone();
        // The completion flag/notify are test-only coordination; the
        // `cached_block_count` store below is the production behaviour.
        #[cfg(test)]
        let flag = self
            .block_count_test_hooks
            .block_count_cache_ready_flag
            .clone();
        #[cfg(test)]
        let notify = self
            .block_count_test_hooks
            .block_count_cache_ready_notify
            .clone();
        Self::spawn_task(&self.tasks, &self.runtime, async move {
            if let Ok(count) =
                sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
                    .fetch_one(&p)
                    .await
            {
                let count_u64: u64 =
                    u64::try_from(count).expect("invariant: SQL COUNT(*) is non-negative");
                m.cached_block_count.store(count_u64, Ordering::Relaxed);
            }
            // Signal completion for a deterministic post-init state in tests.
            // Release-ordering pairs with the Acquire load in
            // `wait_for_initial_block_count_cache`; the notify covers waiters
            // that attached before the flag was set.
            #[cfg(test)]
            {
                flag.store(true, Ordering::Release);
                notify.notify_waiters();
            }
        });
    }

    /// Shared constructor behind the two public variants.
    ///
    /// - `write_pool`: pool used by the foreground consumer and by
    ///   background writes.
    /// - `read_pool_for_consumer`: optional dedicated read pool for
    ///   `consumer::run_background`; `None` reuses the write pool for reads.
    /// - `reader_pool_for_caches`: pool for cache-refresh queries (cheap
    ///   `SELECT COUNT(*)` etc.). Always required.
    /// - `lifecycle`: optional foreground-gating hooks for the metrics
    ///   snapshot task.
    /// - `loro`: per-space Loro engine state the apply path mutates.
    /// - `runtime`: the fallback runtime for [`Self::spawn_task`].
    fn build(
        write_pool: SqlitePool,
        read_pool_for_consumer: Option<SqlitePool>,
        reader_pool_for_caches: SqlitePool,
        lifecycle: Option<LifecycleHooks>,
        loro: Arc<crate::loro::shared::LoroState>,
        runtime: tokio::runtime::Handle,
    ) -> Self {
        let (fg_tx, fg_rx) = mpsc::channel::<MaterializeTask>(FOREGROUND_CAPACITY);
        let (bg_tx, bg_rx) = mpsc::channel::<MaterializeTask>(BACKGROUND_CAPACITY);
        // The struct is assembled before any task is spawned: the assembly has
        // no side effects, and the consumer spawns read their pools, flags and
        // hooks off `mat`.
        let mat = Self {
            fg_tx: Arc::new(OnceLock::from(fg_tx)),
            bg_tx: Arc::new(OnceLock::from(bg_tx)),
            shutdown_flag: Arc::new(AtomicBool::new(false)),
            metrics: Arc::new(QueueMetrics::default()),
            reader_pool: reader_pool_for_caches,
            write_pool,
            #[cfg(test)]
            block_count_test_hooks: BlockCountTestHooks::new(),
            shed_persists: PendingTaskGate::new(),
            pressure_episodes: Arc::default(),
            #[cfg(any(test, feature = "test-util"))]
            force_shed_after: std::sync::Arc::new(std::sync::atomic::AtomicI64::new(-1)),
            app_data_dir: Arc::new(OnceLock::new()),
            local_commit_hook: Arc::new(OnceLock::new()),
            left_out_hook: Arc::new(OnceLock::new()),
            change_feed: Arc::default(),
            loro,
            // Driver task is spawned after `Self` is built (it needs a
            // `Materializer` clone for the enqueue path).
            inbound_rebuild_debounce: Arc::new(InboundRebuildDebounce::default()),
            // As above; spawned alongside the inbound driver.
            lifecycle_rebuild_debounce: Arc::new(InboundRebuildDebounce::default()),
            // Must exist before the `spawn_task` calls below so every task is
            // registered for abort-on-shutdown.
            tasks: Arc::new(Mutex::new(JoinSet::new())),
            runtime,
        };
        mat.spawn_consumers(fg_rx, bg_rx, read_pool_for_consumer);
        mat.spawn_initial_block_count_task();
        {
            let m = mat.metrics.clone();
            let s = mat.shutdown_flag.clone();
            Self::spawn_task(
                &mat.tasks,
                &mat.runtime,
                Self::metrics_snapshot_task(m, s, lifecycle),
            );
        }
        // Spawn the trailing-debounce driver for the inbound-sync cache-rebuild
        // fan-out. It holds a `Materializer` clone to reuse the
        // `try_enqueue_background` fire path; the clone shares the same `tasks`
        // JoinSet, so abort-on-shutdown covers it.
        //
        // Because the loop retains the `fg_tx`/`bg_tx` sender `Arc`s for its
        // lifetime, consumers cannot be torn down by dropping all user-held
        // clones; teardown relies on `shutdown()`'s `abort_all()`.
        Self::spawn_task(
            &mat.tasks,
            &mat.runtime,
            Self::inbound_rebuild_debounce_loop(mat.clone()),
        );
        // Driver for the LOCAL lifecycle global cache-rebuild debounce.
        Self::spawn_task(
            &mat.tasks,
            &mat.runtime,
            Self::lifecycle_rebuild_debounce_loop(mat.clone()),
        );
        mat
    }

    /// The per-space Loro engine state this materializer applies ops against.
    /// LOCAL command paths (which hold a `&Materializer` for
    /// `commit_and_dispatch`) thread it into the shared `apply_*_via_loro`
    /// helpers; tests use it to seed/assert engine state on the same registry
    /// the apply pipeline mutates.
    pub fn loro_state(&self) -> &Arc<crate::loro::shared::LoroState> {
        &self.loro
    }

    /// Panic unless every engine of this materializer equals what its saved
    /// rows rebuild: the `loro_doc_delta` test oracle
    /// ([`crate::loro::delta::saved_engine_divergences`]).
    #[cfg(any(test, feature = "test-util"))]
    pub async fn assert_saved_engines_match_live(&self) {
        let divergences =
            crate::loro::delta::saved_engine_divergences(&self.write_pool, &self.loro.registry)
                .await
                .expect("read the saved engine rows");
        assert!(
            divergences.is_empty(),
            "an engine write saved no loro_doc_delta row (#6521):\n{}",
            divergences.join("\n")
        );
    }

    /// Register the app data directory so the `CleanupOrphanedAttachments` task
    /// can locate the `attachments/` subtree.
    ///
    /// Called once from `lib.rs` setup. A subsequent call is rejected (the
    /// `OnceLock` semantics) and logged at warn level: it is a programmer error.
    /// When unset (typical in unit tests), the GC handler short-circuits with a
    /// debug log.
    pub fn set_app_data_dir(&self, dir: PathBuf) {
        if self.app_data_dir.set(dir).is_err() {
            tracing::warn!("Materializer::set_app_data_dir called twice — ignoring later set");
        }
    }

    /// Register what runs after each local command commits ops: the app asks
    /// its sync scheduler for a round. A hook rather than a dependency because
    /// this crate sits below the sync crate. Called once at startup; a second
    /// registration is ignored and logged.
    pub fn on_local_commit(&self, hook: impl Fn() + Send + Sync + 'static) {
        if self.local_commit_hook.set(Box::new(hook)).is_err() {
            tracing::warn!("Materializer::on_local_commit called twice — ignoring later hook");
        }
    }

    /// Run the [`Self::on_local_commit`] hook, if one is registered.
    pub fn note_local_commit(&self) {
        if let Some(hook) = self.local_commit_hook.get() {
            hook();
        }
    }

    /// Register what tells the user which values of a template a day or a
    /// meeting was made without. Called once at startup; a second registration is
    /// ignored and logged.
    pub fn on_left_out(&self, hook: impl Fn(&[LeftOutValue]) + Send + Sync + 'static) {
        if self.left_out_hook.set(Box::new(hook)).is_err() {
            tracing::warn!("Materializer::on_left_out called twice — ignoring later hook");
        }
    }

    /// Run the [`Self::on_left_out`] hook, if one is registered.
    pub fn note_left_out(&self, values: &[LeftOutValue]) {
        if let Some(hook) = self.left_out_hook.get() {
            hook(values);
        }
    }

    /// What local commits changed since the app last emitted it.
    pub fn change_feed(&self) -> &super::ChangeFeed {
        &self.change_feed
    }

    /// Whether a local delete, restore or purge has its global rebuild still
    /// waiting in the lifecycle debounce. The change feed waits for that fire
    /// instead of forcing it with a settle, which would rebuild once per commit
    /// in a burst of deletes.
    pub fn lifecycle_rebuild_armed(&self) -> bool {
        self.lifecycle_rebuild_debounce
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .armed
    }

    /// The resolved app-data directory, if `set_app_data_dir` has run (always
    /// in production; typically `None` in unit tests). Attachment `fs_path`s
    /// are app-data-relative, so callers that unlink attachment files (the
    /// purge paths) resolve them against this.
    pub fn app_data_dir(&self) -> Option<PathBuf> {
        self.app_data_dir.get().cloned()
    }

    /// Periodic (5 min) metrics snapshot task.
    ///
    /// When `lifecycle` is `Some` and `is_foreground` reads `false`, the
    /// snapshot body is skipped for that tick; the tick still fires so the
    /// interval's deadline stays aligned.
    async fn metrics_snapshot_task(
        m: Arc<QueueMetrics>,
        s: Arc<AtomicBool>,
        lifecycle: Option<LifecycleHooks>,
    ) {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(300));
        interval.tick().await; // skip immediate first tick
        loop {
            interval.tick().await;
            if s.load(Ordering::Acquire) {
                break;
            }
            if let Some(ref l) = lifecycle
                && l.is_backgrounded()
            {
                continue;
            }
            let fg_processed = m.fg_processed.load(Ordering::Relaxed);
            let bg_processed = m.bg_processed.load(Ordering::Relaxed);
            let bg_deduped = m.bg_deduped.load(Ordering::Relaxed);
            let fg_high_water = m.fg_high_water.load(Ordering::Relaxed);
            let bg_high_water = m.bg_high_water.load(Ordering::Relaxed);
            let fg_errors = m.fg_errors.load(Ordering::Relaxed);
            let bg_errors = m.bg_errors.load(Ordering::Relaxed);
            tracing::debug!(
                fg_processed,
                bg_processed,
                bg_deduped,
                fg_high_water,
                bg_high_water,
                fg_errors,
                bg_errors,
                "materializer metrics snapshot"
            );
            // Reset high-water marks after dump
            m.fg_high_water.store(0, Ordering::Relaxed);
            m.bg_high_water.store(0, Ordering::Relaxed);
        }
    }

    /// Spawn `future` on a tokio runtime and register its handle on `tasks` so
    /// [`Self::shutdown`] can abort it.
    ///
    /// `JoinSet::spawn` panics outside a Tokio runtime context, and Tauri 2's
    /// `setup` callback runs on the main thread outside any runtime, so the task
    /// is bound explicitly via `JoinSet::spawn_on` to either:
    ///   - the current Tokio runtime when one exists (tests, async command
    ///     handlers, async tasks); or
    ///   - `runtime`, the handle the constructor was given, as a fallback (the
    ///     non-async `setup` path).
    ///
    /// `pub(super)` so sibling modules, in particular the regression test in
    /// `materializer::tests`, can spawn onto the same `JoinSet` and observe
    /// abort-on-shutdown.
    pub(super) fn spawn_task<F>(
        tasks: &Arc<Mutex<JoinSet<()>>>,
        runtime: &tokio::runtime::Handle,
        future: F,
    ) where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        // Held only for the sync `JoinSet::spawn_on`, never across an `.await`,
        // so `std::sync::Mutex` is safe.
        let mut guard = tasks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                guard.spawn_on(future, &handle);
            }
            Err(_) => {
                guard.spawn_on(future, runtime);
            }
        }
    }

    /// Spawn a lightweight task to refresh the cached block count used for the
    /// adaptive FTS-optimize threshold.
    ///
    /// Fire-and-forget in production. Tests that need to observe completion call
    /// [`Materializer::wait_for_pending_block_count_refreshes`]; the counter +
    /// [`PendingRefreshGuard`] wiring keeps the in-flight count accurate across
    /// completion, panic, and runtime-shutdown cancellation.
    pub(super) fn refresh_block_count_cache(&self) {
        let pool = self.reader_pool.clone();
        let metrics = self.metrics.clone();
        // The in-flight counter + RAII drain guard are test-only coordination.
        // Incremented BEFORE the spawn so a waiter cannot observe a zero counter
        // between this call returning and the task incrementing itself; the
        // guard moves into the async block and decrements on drop.
        #[cfg(test)]
        let guard = {
            let hooks = &self.block_count_test_hooks;
            hooks
                .pending_block_count_refreshes
                .fetch_add(1, Ordering::AcqRel);
            PendingRefreshGuard {
                counter: hooks.pending_block_count_refreshes.clone(),
                notify: hooks.pending_block_count_refreshes_notify.clone(),
            }
        };
        Self::spawn_task(&self.tasks, &self.runtime, async move {
            #[cfg(test)]
            let _g = guard;
            if let Ok(count) =
                sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
                    .fetch_one(&pool)
                    .await
            {
                let count_u64: u64 =
                    u64::try_from(count).expect("invariant: SQL COUNT(*) is non-negative");
                metrics
                    .cached_block_count
                    .store(count_u64, Ordering::Relaxed);
            }
        });
    }

    /// Rate-limited `SELECT COUNT(*) FROM op_log` backing
    /// [`StatusInfo::total_ops_in_log`].
    ///
    /// Returns the cached value when the last successful refresh is younger
    /// than [`OP_LOG_COUNT_CACHE_TTL_MS`]; otherwise runs the COUNT once against
    /// the reader pool and updates the cache. On COUNT error, returns the last
    /// cached value (or `None` if none was ever recorded) without touching the
    /// cache: observability never fails the status call.
    ///
    /// A stale-tolerant cache rather than a live per-append counter: appends
    /// happen in the command / sync / recovery / snapshot layers, none of which
    /// hold a `Materializer` reference.
    async fn cached_op_log_count(&self) -> Option<i64> {
        let now = u64::try_from(agaric_store::db::now_ms()).unwrap_or(0);
        let last_at = self
            .metrics
            .cached_op_log_count_at_ms
            .load(Ordering::Relaxed);
        let cached = self.metrics.cached_op_log_count.load(Ordering::Relaxed);

        // Serve the cache when computed at least once and within the TTL.
        // `u64::MAX` is the "never computed" sentinel and forces a refresh.
        let cache_valid =
            cached != u64::MAX && now.saturating_sub(last_at) < OP_LOG_COUNT_CACHE_TTL_MS;
        if cache_valid {
            return i64::try_from(cached).ok();
        }

        match sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM op_log")
            .fetch_one(&self.reader_pool)
            .await
        {
            Ok(count) => {
                let count_u64 =
                    u64::try_from(count).expect("invariant: SQL COUNT(*) is non-negative");
                self.metrics
                    .cached_op_log_count
                    .store(count_u64, Ordering::Relaxed);
                self.metrics
                    .cached_op_log_count_at_ms
                    .store(now, Ordering::Relaxed);
                Some(count)
            }
            Err(e) => {
                tracing::warn!(
                    error = %e,
                    query = "total_ops_in_log",
                    "materializer status query failed"
                );
                // Fall back to the last-known cached value, if any.
                if cached == u64::MAX {
                    None
                } else {
                    i64::try_from(cached).ok()
                }
            }
        }
    }

    /// Await completion of the one-shot background task spawned in
    /// [`Materializer::build`] that populates
    /// [`QueueMetrics::cached_block_count`] from the current DB state.
    ///
    /// Tests that want to overwrite `cached_block_count` with a simulated
    /// value (e.g. to exercise the adaptive FTS-optimize threshold at
    /// 10 M-block scale without inserting 10 M rows) must call this before
    /// their `.store(simulated_count, …)`. Otherwise the stale initial
    /// writer may race with the simulation and clobber the value after it
    /// has been set, producing a deterministic-in-isolation but
    /// Parallelism-flaky test.
    ///
    /// The method is cheap in the common "already initialized" case — a
    /// single Acquire atomic load. Production code does not call this:
    /// the backing flag/notify live in the test-only
    /// [`BlockCountTestHooks`] sidecar, so the helper is
    /// `#[cfg(test)]` and available only to tests in sibling modules.
    #[cfg(test)]
    pub async fn wait_for_initial_block_count_cache(&self) {
        let hooks = &self.block_count_test_hooks;
        // Double-checked pattern: check the flag, construct a Notified
        // future *before* rechecking so we cannot miss a notification
        // fired between the two checks, then await. If notify_waiters
        // ran before we attached a waiter the flag load after the
        // construction catches it.
        loop {
            if hooks.block_count_cache_ready_flag.load(Ordering::Acquire) {
                return;
            }
            let notified = hooks.block_count_cache_ready_notify.notified();
            if hooks.block_count_cache_ready_flag.load(Ordering::Acquire) {
                return;
            }
            notified.await;
        }
    }

    /// Await until every in-flight `refresh_block_count_cache()` task counted in
    /// [`Self::pending_block_count_refreshes`] has drained to zero.
    ///
    /// Unlike [`Self::wait_for_initial_block_count_cache`], a one-shot gate on
    /// the task spawned inside [`Materializer::build`], this covers the
    /// repeatable refreshes spawned after an FTS optimize (see
    /// [`super::dispatch`]). For a fully settled cache after an optimize round,
    /// call the initial-cache helper once and this one after the trigger.
    ///
    /// Returns immediately if none are in flight (one `Acquire` load). The
    /// backing counter/notify live in the test-only [`BlockCountTestHooks`], so
    /// the helper is `#[cfg(test)]`.
    #[cfg(test)]
    pub async fn wait_for_pending_block_count_refreshes(&self) {
        let hooks = &self.block_count_test_hooks;
        // Double-checked, as in `wait_for_initial_block_count_cache`: load the
        // counter, build the Notified future, re-load. The second load closes
        // the window where the notify fires between the first load and the
        // attach; AcqRel on the decrement side + Acquire here gives a
        // happens-before edge from "guard dropped" to "waiter observes zero".
        loop {
            if hooks.pending_block_count_refreshes.load(Ordering::Acquire) == 0 {
                return;
            }
            let notified = hooks.pending_block_count_refreshes_notify.notified();
            if hooks.pending_block_count_refreshes.load(Ordering::Acquire) == 0 {
                return;
            }
            notified.await;
        }
    }

    /// Await every `record_failure` write spawned by
    /// [`Self::try_enqueue_background`]'s Full arm.
    ///
    /// The shed path persists the dropped task to `materializer_retry_queue`
    /// from a spawned, fire-and-forget future, so a test that shed a task has no
    /// ordering against it, and polling the table on a wall-clock deadline loses
    /// under load. This returns once the in-flight persist count is back to
    /// zero, when the row is committed and a single `SELECT` is authoritative.
    ///
    /// Returns immediately when nothing is in flight (one `Acquire` load).
    #[cfg(test)]
    pub async fn wait_for_pending_shed_persists(&self) {
        self.shed_persists.wait_for_drain().await;
    }

    /// Test-only: let the next `n` background enqueues through, then shed every
    /// one after that. `-1` restores normal behaviour.
    #[cfg(any(test, feature = "test-util"))]
    pub fn force_shed_after(&self, n: i64) {
        self.force_shed_after
            .store(n, std::sync::atomic::Ordering::Release);
    }

    pub async fn enqueue_foreground(&self, task: MaterializeTask) -> Result<(), AppError> {
        let tx = self.fg_sender()?;
        // Occupancy BEFORE the send; see `enqueue_background` for why the
        // high-water mark cannot come from a post-send `capacity()` read.
        // `try_send` first: on `Full` we are about to block on a full channel, so
        // `fg_full_waits` correlates 1:1 with actual wait events. `Closed` still
        // propagates as a `Channel` error.
        let occupancy_before = FOREGROUND_CAPACITY - tx.capacity();
        match tx.try_send(task) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(task)) => {
                self.metrics.fg_full_waits.fetch_add(1, Ordering::Relaxed);
                tx.send(task)
                    .await
                    .map_err(|e| AppError::Channel(format!("foreground queue send failed: {e}")))?;
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                return Err(AppError::Channel(
                    "foreground queue send failed: channel closed".into(),
                ));
            }
        }
        let depth = (occupancy_before + 1).min(FOREGROUND_CAPACITY);
        self.metrics
            .fg_high_water
            .fetch_max(depth as u64, Ordering::Relaxed);
        self.check_queue_pressure();
        Ok(())
    }

    pub async fn enqueue_background(&self, task: MaterializeTask) -> Result<(), AppError> {
        let tx = self.bg_sender()?;
        // Occupancy BEFORE the send. Once a task is on the channel the consumer
        // can drain it on another task before we read capacity, so a post-send
        // `CAPACITY - capacity()` races to 0 and loses the high-water mark. Our
        // task adds one slot on top of `occupancy_before`, clamped to the bound.
        let occupancy_before = BACKGROUND_CAPACITY - tx.capacity();
        // Mirror `enqueue_foreground`: `try_send` first so a full channel bumps
        // `bg_full_waits` before the blocking send, making backpressure
        // observable in `StatusInfo`. `Closed` still propagates as `Channel`.
        match tx.try_send(task) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(task)) => {
                self.metrics.bg_full_waits.fetch_add(1, Ordering::Relaxed);
                tx.send(task)
                    .await
                    .map_err(|e| AppError::Channel(format!("background queue send failed: {e}")))?;
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                return Err(AppError::Channel(
                    "background queue send failed: channel closed".into(),
                ));
            }
        }
        let depth = (occupancy_before + 1).min(BACKGROUND_CAPACITY);
        self.metrics
            .bg_high_water
            .fetch_max(depth as u64, Ordering::Relaxed);
        self.check_queue_pressure();
        Ok(())
    }

    /// The spawned write behind [`Self::shed_background_task`]: persist the
    /// shed task to `materializer_retry_queue`, retrying once after 100ms.
    async fn persist_shed_task(pool: &SqlitePool, task: &MaterializeTask, metrics: &QueueMetrics) {
        use super::retry_queue::{SHED_LAST_ERROR, record_failure};
        match record_failure(pool, task, SHED_LAST_ERROR, metrics).await {
            Ok(()) => {}
            Err(e1) => {
                metrics
                    .retry_queue_persist_errors
                    .fetch_add(1, Ordering::Relaxed);
                tracing::warn!(
                    error = %e1,
                    "record_failure first attempt failed; retrying after 100ms"
                );
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                if let Err(e2) = record_failure(pool, task, SHED_LAST_ERROR, metrics).await {
                    metrics
                        .retry_queue_persist_errors
                        .fetch_add(1, Ordering::Relaxed);
                    tracing::error!(
                        error = %e2,
                        "record_failure failed on retry — task dropped without persistence"
                    );
                }
            }
        }
    }

    /// [`Self::try_enqueue_background`]'s `Full` arm.
    fn shed_background_task(&self, task: MaterializeTask) -> BackgroundEnqueueOutcome {
        // When the bounded background channel is full we shed the task, warn,
        // and count it in `StatusInfo.bg_dropped`, so sustained backpressure is
        // not a silent cache-freshness loss.
        //
        // A task shed at enqueue never reaches the consumer's failure path, so
        // it must be persisted to `materializer_retry_queue` directly or it is
        // lost. That covers global cache rebuilds (under the `'__GLOBAL__'`
        // sentinel) AND per-block reindex tasks (`UpdateFtsBlock`,
        // `ReindexBlockLinks`, `ReindexBlockTagRefs`);
        // `record_failure` derives the key from the task. `bg_dropped_global`
        // stays global-only so operators can tell a cache-freshness gap from a
        // per-block reindex backlog. The persist is a spawned write (errors
        // warned) because `try_enqueue_*` is sync and on the hot path.
        //
        // A shed commit sheds each task it carries. They are deduped first, as
        // the consumer would have: a repeat would only escalate its own row's
        // backoff. One spawned future writes the rows in turn, because a
        // future per row holds the two-connection write pool against the
        // commands waiting on it.
        let tasks = match task {
            MaterializeTask::CommitFanOut(tasks) => super::dedup::dedup_tasks(tasks),
            task => vec![task],
        };
        let shed_count = tasks.len() as u64;
        self.metrics
            .bg_dropped
            .fetch_add(shed_count, Ordering::Relaxed);
        let retryable: Vec<MaterializeTask> = tasks
            .into_iter()
            .filter(
                |task| match super::retry_queue::RetryKind::from_task(task) {
                    Some((kind, _)) => {
                        if kind.is_global() {
                            self.metrics
                                .bg_dropped_global
                                .fetch_add(1, Ordering::Relaxed);
                        }
                        true
                    }
                    None => false,
                },
            )
            .collect();
        if !retryable.is_empty() {
            let pool = self.write_pool.clone();
            let metrics_for_spawn = self.metrics.clone();
            // Register the persist with the drain gate BEFORE spawning, so a
            // waiter cannot slip between the decision to spawn and the future
            // starting.
            let shed_guard = self.shed_persists.enter();
            Self::spawn_task(&self.tasks, &self.runtime, async move {
                let _shed_guard = shed_guard;
                for task in &retryable {
                    Self::persist_shed_task(&pool, task, &metrics_for_spawn).await;
                }
            });
        }
        let episodes = &self.pressure_episodes;
        episodes.bg_shed.fetch_add(shed_count, Ordering::Relaxed);
        if !episodes.bg_shedding.swap(true, Ordering::Relaxed) {
            tracing::warn!("background queue full, dropping task");
        }
        BackgroundEnqueueOutcome::Shed
    }

    /// Non-blocking background enqueue. Returns
    /// [`BackgroundEnqueueOutcome::Enqueued`] when the task landed on the live
    /// channel, [`BackgroundEnqueueOutcome::Shed`] when the full channel forced a
    /// drop (with the retryable-task persistence side-effect described on
    /// `shed_background_task`). The outcome lets the retry-queue sweeper tell a
    /// real re-dispatch from a shed. Callers that don't care use `?;`.
    pub fn try_enqueue_background(
        &self,
        task: MaterializeTask,
    ) -> Result<BackgroundEnqueueOutcome, AppError> {
        let tx = self.bg_sender()?;
        // Occupancy BEFORE the send — a post-send `capacity()` read races the
        // consumer draining our task (see `enqueue_background`).
        let occupancy_before = BACKGROUND_CAPACITY - tx.capacity();
        #[cfg(any(test, feature = "test-util"))]
        let sent = {
            use std::sync::atomic::Ordering as O;
            // One atomic step: two enqueuers that both read `1` must not both
            // decrement past the `-1` "hook off" sentinel.
            let allowance = self
                .force_shed_after
                .try_update(O::AcqRel, O::Acquire, |n| (n > 0).then(|| n - 1))
                .unwrap_or_else(|unchanged| unchanged);
            if allowance == 0 {
                Err(mpsc::error::TrySendError::Full(task))
            } else {
                tx.try_send(task)
            }
        };
        #[cfg(not(any(test, feature = "test-util")))]
        let sent = tx.try_send(task);
        match sent {
            Ok(()) => {
                let depth = (occupancy_before + 1).min(BACKGROUND_CAPACITY);
                self.metrics
                    .bg_high_water
                    .fetch_max(depth as u64, Ordering::Relaxed);
                self.check_queue_pressure();
                Ok(BackgroundEnqueueOutcome::Enqueued)
            }
            Err(mpsc::error::TrySendError::Full(task)) => Ok(self.shed_background_task(task)),
            Err(mpsc::error::TrySendError::Closed(_)) => {
                Err(AppError::Channel("background queue closed".into()))
            }
        }
    }

    fn check_queue_pressure(&self) {
        let fg_depth = self
            .fg_sender()
            .map_or(0, |tx| FOREGROUND_CAPACITY - tx.capacity());
        let bg_depth = self
            .bg_sender()
            .map_or(0, |tx| BACKGROUND_CAPACITY - tx.capacity());
        let episodes = &self.pressure_episodes;
        if fg_depth > FOREGROUND_CAPACITY * QUEUE_PRESSURE_NUMERATOR / QUEUE_PRESSURE_DENOMINATOR {
            if !episodes.fg_pressured.swap(true, Ordering::Relaxed) {
                tracing::warn!(
                    depth = fg_depth,
                    capacity = FOREGROUND_CAPACITY,
                    "foreground queue pressure"
                );
            }
        } else {
            episodes.fg_pressured.store(false, Ordering::Relaxed);
        }
        if bg_depth > BACKGROUND_CAPACITY * QUEUE_PRESSURE_NUMERATOR / QUEUE_PRESSURE_DENOMINATOR {
            if !episodes.bg_pressured.swap(true, Ordering::Relaxed) {
                tracing::warn!(
                    depth = bg_depth,
                    capacity = BACKGROUND_CAPACITY,
                    "background queue pressure"
                );
            }
        } else {
            episodes.bg_pressured.store(false, Ordering::Relaxed);
            if episodes.bg_shedding.swap(false, Ordering::Relaxed) {
                let shed = episodes.bg_shed.swap(0, Ordering::Relaxed);
                tracing::warn!(shed, "background queue shedding ended");
            }
        }
    }

    /// Stop the materializer.
    ///
    /// In order:
    ///   1. Flip `Self::shutdown_flag` (Release) so cooperative consumers exit
    ///      their loops on the next iteration.
    ///   2. Make post-shutdown `enqueue_*` calls return `AppError::Channel`
    ///      (they short-circuit on the flag).
    ///   3. `abort_all()` every task tracked on `Self::tasks`, so long-running
    ///      futures (an in-progress FTS rebuild) cannot outlive the signal and
    ///      use the writer pool after the tear-down sequence (sync stop →
    ///      materializer flush → DB close) closed it.
    ///
    /// Intentionally **sync and non-blocking**: it signals cancellation, which
    /// each task observes at its next `.await`, but does not wait for drain.
    /// The caller's tear-down sequence owns any bounded wait, so a stuck task
    /// can never block process exit.
    pub fn shutdown(&self) {
        self.shutdown_flag.store(true, Ordering::Release);
        // The senders live in `OnceLock`s, so they cannot be dropped here to wake
        // the consumer's `recv().await`. The `abort_all()` below cancels each
        // consumer at that await, and post-shutdown `fg_sender` / `bg_sender`
        // calls return `Channel(...)` via `shutdown_flag`.
        // `abort_all` is sync and only signals; tasks finalize asynchronously.
        self.tasks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .abort_all();
    }

    pub async fn flush_foreground(&self) -> Result<(), AppError> {
        let notify = Arc::new(tokio::sync::Notify::new());
        self.enqueue_foreground(MaterializeTask::Barrier(Arc::clone(&notify)))
            .await?;
        notify.notified().await;
        Ok(())
    }

    pub async fn flush_background(&self) -> Result<(), AppError> {
        // Fire any pending debounced LOCAL-lifecycle rebuild fan-out NOW, before
        // the drain barrier, so an explicit background drain fully materializes
        // a preceding delete / restore / purge, which cache-assertion call sites
        // rely on. A no-op when nothing is armed; a redundant later loop-fire is
        // harmless (idempotent + batch-deduped). The inbound-sync debounce is
        // deliberately NOT fired here; a caller that needs it drained fires it
        // first (`fire_pending_inbound_rebuild`).
        self.fire_pending_lifecycle_rebuild();
        let notify = Arc::new(tokio::sync::Notify::new());
        self.enqueue_background(MaterializeTask::Barrier(Arc::clone(&notify)))
            .await?;
        notify.notified().await;
        Ok(())
    }

    /// [`Self::flush_background`], then the tasks a full queue had shed, then
    /// the flush again.
    ///
    /// A shed task has not run: it waits in `materializer_retry_queue` for the
    /// sweeper, so the flush alone returns with the task's rows still missing.
    /// The integrity check and the change feed promise a settled vault and
    /// call this. Quit, boot, the snapshot pass and the end of a pull flush
    /// too, and must not wait on a backlog, so the flush stays a barrier.
    ///
    /// The shed tasks go back as one [`MaterializeTask::CommitFanOut`] on a
    /// send that waits for its slot: it cannot be shed again, and it cannot
    /// fill the channel against a concurrent commit. A task's row goes when it
    /// succeeds (`clear_on_success`). A task with no retry kind left no row
    /// when it was shed, and is not run here either.
    pub async fn settle_background(&self) -> Result<(), AppError> {
        self.flush_background().await?;
        self.shed_persists.wait_for_drain().await;
        if !self.metrics.has_pending_retry_rows() {
            return Ok(());
        }
        let shed: Vec<MaterializeTask> = super::retry_queue::fetch_shed(&self.reader_pool)
            .await?
            .iter()
            .filter_map(super::retry_queue::task_from_row)
            .collect();
        if shed.is_empty() {
            return Ok(());
        }
        self.enqueue_background(MaterializeTask::CommitFanOut(shed))
            .await?;
        self.flush_background().await
    }

    pub async fn flush(&self) -> Result<(), AppError> {
        self.flush_foreground().await?;
        self.flush_background().await
    }

    pub fn metrics(&self) -> &QueueMetrics {
        &self.metrics
    }

    pub async fn status(&self) -> StatusInfo {
        self.status_with_sync(SyncStatus::default()).await
    }

    /// [`Self::status_with_sync`]'s `(last_materialize_at,
    /// time_since_last_materialize_secs)` pair: convert the raw epoch-ms
    /// atomic to RFC 3339 and derive "seconds since last batch".
    /// last_materialize_ms==0 means "no batch recorded yet" (initial state).
    fn last_materialize_timing(&self) -> (Option<String>, Option<u64>) {
        let last_ms = self.metrics.last_materialize_ms.load(Ordering::Relaxed);
        if last_ms == 0 {
            (None, None)
        } else {
            let secs: i64 = i64::try_from(last_ms / 1000)
                .expect("invariant: epoch-seconds fits in i64 for millennia");
            let nsecs: u32 = u32::try_from((last_ms % 1000) * 1_000_000)
                .expect("invariant: (ms % 1000) * 1_000_000 < 1e9 fits in u32");
            let dt = chrono::DateTime::<chrono::Utc>::from_timestamp(secs, nsecs);
            let rfc = dt.map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
            // Millis since epoch fits in u64 for millions of years; saturate on overflow.
            let now_ms = u64::try_from(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis(),
            )
            .unwrap_or(u64::MAX);
            let elapsed = now_ms.saturating_sub(last_ms) / 1000;
            (rfc, Some(elapsed))
        }
    }

    /// [`Self::status_with_sync`]'s `retry_queue_pending` read.
    async fn retry_queue_pending_count(&self) -> Option<i64> {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM materializer_retry_queue")
            .fetch_one(&self.reader_pool)
            .await
            .inspect_err(|e| {
                tracing::warn!(
                    error = %e,
                    query = "retry_queue_pending",
                    "materializer status query failed"
                );
            })
            .ok()
    }

    /// Collect status, with the sync layer's contribution passed in: the app's
    /// `get_status` command builds the [`SyncStatus`] from `agaric_sync`, so
    /// this module never reads that crate.
    pub async fn status_with_sync(&self, sync: SyncStatus) -> StatusInfo {
        let fg_depth = self
            .fg_sender()
            .map_or(0, |tx| FOREGROUND_CAPACITY - tx.capacity());
        let bg_depth = self
            .bg_sender()
            .map_or(0, |tx| BACKGROUND_CAPACITY - tx.capacity());

        let (last_materialize_at, time_since_last_materialize_secs) =
            self.last_materialize_timing();

        // Served from a rate-limited cache so the O(rows) `SELECT COUNT(*) FROM
        // op_log` does not run on every ~5s poll. A COUNT error leaves the cache
        // untouched and falls back to the last-known value (or None): this is
        // observability, so the status call never fails because of it.
        let total_ops_in_log: Option<i64> = self.cached_op_log_count().await;

        let retry_queue_pending: Option<i64> = self.retry_queue_pending_count().await;

        StatusInfo {
            foreground_queue_depth: fg_depth,
            background_queue_depth: bg_depth,
            total_ops_dispatched: self.metrics.fg_processed.load(Ordering::Relaxed),
            total_background_dispatched: self.metrics.bg_processed.load(Ordering::Relaxed),
            fg_high_water: self.metrics.fg_high_water.load(Ordering::Relaxed),
            bg_high_water: self.metrics.bg_high_water.load(Ordering::Relaxed),
            fg_errors: self.metrics.fg_errors.load(Ordering::Relaxed),
            bg_errors: self.metrics.bg_errors.load(Ordering::Relaxed),
            fg_apply_dropped: self.metrics.fg_apply_dropped.load(Ordering::Relaxed),
            fg_apply_dropped_persisted: self
                .metrics
                .fg_apply_dropped_persisted
                .load(Ordering::Relaxed),
            bg_dropped: self.metrics.bg_dropped.load(Ordering::Relaxed),
            bg_dropped_global: self.metrics.bg_dropped_global.load(Ordering::Relaxed),
            bg_deduped: self.metrics.bg_deduped.load(Ordering::Relaxed),
            fg_full_waits: self.metrics.fg_full_waits.load(Ordering::Relaxed),
            bg_full_waits: self.metrics.bg_full_waits.load(Ordering::Relaxed),
            retry_queue_persist_errors: self
                .metrics
                .retry_queue_persist_errors
                .load(Ordering::Relaxed),
            retry_queue_giveup_total: self
                .metrics
                .retry_queue_giveup_total
                .load(Ordering::Relaxed),
            last_materialize_at,
            time_since_last_materialize_secs,
            total_ops_in_log,
            sync_peer_failure_counts: sync.peer_failure_counts,
            retry_queue_pending,
            // Persistent-enqueue-by-class + backoff-tier counters.
            retry_persist_apply_op: self.metrics.retry_persist_apply_op.load(Ordering::Relaxed),
            retry_persist_cache: self.metrics.retry_persist_cache.load(Ordering::Relaxed),
            retry_persist_cache_global: self
                .metrics
                .retry_persist_cache_global
                .load(Ordering::Relaxed),
            retry_persist_capped: self.metrics.retry_persist_capped.load(Ordering::Relaxed),
            // Process-global, monotonic.
            sql_only_fallback_count: super::handlers::sql_only_fallback::count(),
            // Process-global, monotonic.
            descendant_fanout_dropped: super::handlers::descendant_fanout_dropped::count(),
            // The sync-side aggregates, passed in by the app's `get_status`.
            snapshot_fallback_count: sync.snapshot_fallback_count,
            snapshot_fallback_last: sync.snapshot_fallback_last,
            audit_ingest_deferred: sync.audit_ingest_deferred,
            audit_ingest_stalls: sync.audit_ingest_stalls,
            audit_ingest_out_of_order: sync.audit_ingest_out_of_order,
            audit_ingest_last_stall: sync.audit_ingest_last_stall,
        }
    }
}

/// Manual `Debug` so `Materializer` satisfies the `ApplyHost: std::fmt::Debug`
/// bound; `JoinSet<()>` (`tasks`) is not `Debug`, so a derive is impossible.
impl std::fmt::Debug for Materializer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Materializer").finish_non_exhaustive()
    }
}
