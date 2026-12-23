//! Persistent retry queue for failed background materializer tasks.
//!
//! In-memory retries (`run_background` in `consumer.rs`) cover transient WAL
//! lock contention. This module persists tasks that exhaust that budget to
//! `materializer_retry_queue` so a periodic sweeper can re-enqueue them on an
//! exponential backoff, rather than leaving per-block caches permanently stale.
//!
//! Scope: idempotent per-block tasks (`UpdateFtsBlock`, `ReindexBlockLinks`,
//! `ReindexBlockTagRefs`) AND idempotent global cache rebuilds
//! (`RebuildTagsCache`, `RebuildPagesCache`, `RebuildAgendaCache`,
//! `RebuildProjectedAgendaCache`, `RebuildTagInheritanceCache`,
//! `RebuildPageIds`, `RebuildBlockTagRefsCache`), persisted under the sentinel
//! `block_id = '__GLOBAL__'`.
//!
//! A row is also written ahead of any failure, as an obligation: a writer
//! whose dependent maintenance runs outside its transaction seeds the row in
//! that transaction (`seed_obligation_tx`), as an inbound sync's projection
//! does for the rebuilds it owes (`dispatch::seed_inbound_sync_rebuilds_tx`).
//!
//! Backoff schedule: 1 min → 5 min → 30 min → 1 h (cap) for a task that ran
//! and failed; 1 min → 2 min → 3 min → 5 min (cap) for one persisted by a
//! SHED, which never ran (see `BackoffClass`).
//!
//! ## Two-tier retry semantics
//!
//! This persistent schedule is the **second tier** of the materializer's retry
//! pipeline. The first tier, the in-memory `super::consumer::retry_with_backoff`
//! loop, runs on a ms-scale budget and clears transient WAL contention before a
//! task reaches `materializer_retry_queue`. The handoff:
//!
//! 1. `run_background` invokes the task via `retry_with_backoff` with its
//!    in-memory schedule.
//! 2. On exhaustion, a retryable task is passed to [`record_failure`], which
//!    appends or bumps a row in `materializer_retry_queue`.
//! 3. The boot-time / periodic sweeper reads rows whose
//!    `next_attempt_at <= now()` and re-enqueues them onto the live background
//!    queue, where the first tier runs again.
//!
//! The tiers are independent: tightening one schedule does not change the
//! other. See the module doc of `super::consumer` for the full contract.

use crate::materializer::MaterializeTask;
use agaric_core::error::AppError;
use sqlx::SqlitePool;
use std::borrow::Cow;
use std::sync::Arc;
use tracing::instrument;

/// Sentinel literal stored in the `block_id` column for the global cache
/// `Rebuild*` tasks. SQLite's `STRICT` mode forbids `NULL` in `PRIMARY KEY`
/// columns, so a literal stand-in is used. It cannot collide with a real ULID
/// (26-char Crockford base32 uppercase; the sentinel is lowercase + underscores).
pub const GLOBAL_TASK_SENTINEL: &str = "__GLOBAL__";

/// Sentinel literal stored in the `block_id` column for foreground `ApplyOp`
/// failure rows. Mirrors [`GLOBAL_TASK_SENTINEL`]: the key for an apply-op
/// failure is `(device_id, seq)`, packed into the `task_kind` column as
/// `"ApplyOp:<seq>:<device_id>"` (`"ReplayApplyOp:…"` for a replayed op). It
/// cannot collide with a real ULID.
pub(crate) const APPLY_OP_TASK_SENTINEL: &str = "__APPLY_OP__";

/// `last_error` marker for a task persisted because it was SHED at enqueue time
/// (`try_enqueue_background` hit a full channel): the task never executed, so
/// this is a capacity signal, not an execution failure. `give_up_reason`
/// consults it so shed-driven `attempts` increments cannot burn the
/// `MAX_ATTEMPTS` give-up budget; under sustained backpressure a task would
/// otherwise be dropped with ZERO executions. A value-level convention on the
/// existing nullable `last_error` column: `attempts` still counts every
/// persistence, only the give-up guard's interpretation changes.
///
/// `BackoffClass::of` reads the same marker to put shed rows on a much shorter
/// re-attempt ladder (a task that never ran is waiting on capacity, not on a
/// fix), and `lease_entry` restarts `attempts` at 1 once such a row wins a slot,
/// so sheds never spend the execution budget.
pub const SHED_LAST_ERROR: &str = "shed: background queue full (task never executed)";

/// Rows one pass fetches, and the loop bound in
/// [`sweep_until_no_progress`].
const SWEEP_BATCH_LIMIT: u32 = 64;

/// `last_error` marker for a `RefreshTagUsageCount` row *pre-seeded* by the
/// `ReindexBlockTagRefs` handler as a durable refresh obligation rather than
/// recorded from an execution failure. Distinct from [`SHED_LAST_ERROR`] so it
/// does not trip the shed give-up exemption; a later real failure overwrites it
/// via `record_failure`.
pub(crate) const SEED_OBLIGATION_LAST_ERROR: &str =
    "seed: usage_count refresh owed by reindex (not yet attempted)";

/// `last_error` marker for a `ReindexBlockLinks` row pre-seeded by the
/// `SetBlockPageId` handler as a durable "the `page_link_cache` roll-up owes a
/// repair" obligation. Same role as [`SEED_OBLIGATION_LAST_ERROR`], different
/// text so a queue dump distinguishes the two seeds.
pub(crate) const SEED_PAGE_LINK_REPAIR_LAST_ERROR: &str =
    "seed: page_link_cache rollup repair owed by SetBlockPageId (not yet attempted)";

/// `last_error` marker for the `RebuildPageLinkCache` row seeded when
/// `SetBlockPageId` observes a `page_id` move the per-block stale-key sweep
/// cannot cover (a real page → real page move). See the `SetBlockPageId` arm in
/// `handlers::task_handlers` for why that is unreachable today and why the
/// fallback exists anyway.
pub(crate) const SEED_PAGE_LINK_FULL_REBUILD_LAST_ERROR: &str =
    "seed: page_link_cache full rebuild owed by an unexpected page_id move (#3842)";

/// `last_error` marker for a `ReindexBlockLinks` row seeded on behalf of a
/// REFERRER when the block it references has just become linkable.
///
/// Distinct from `SEED_PAGE_LINK_REPAIR_LAST_ERROR`: that one repairs the
/// roll-up key of the block whose own `page_id` moved, this one repairs an edge
/// belonging to a DIFFERENT block that has not changed. A queue dump that could
/// not tell them apart would attribute referrer rows to a `page_id` move that
/// never happened.
pub const SEED_UNRESOLVED_LINK_LAST_ERROR: &str =
    "seed: block_links edge owed to a referrer whose target just became linkable (#4118)";

/// `last_error` marker for the rows an inbound sync's projection seeds for
/// the cache and FTS rebuilds it owes
/// (`dispatch::seed_inbound_sync_rebuilds_tx`).
pub(crate) const SEED_INBOUND_SYNC_LAST_ERROR: &str =
    "seed: rebuild owed by an inbound sync (not yet attempted)";

/// `last_error` marker for the rows a restore seeds for the search and link
/// repair of the blocks it un-deleted
/// (`handlers::apply::seed_restored_cohort_repairs_tx`).
pub(crate) const SEED_RESTORED_COHORT_LAST_ERROR: &str =
    "seed: search and link repair owed by a restore (not yet attempted)";

/// Task kinds that may be persisted to the retry queue.
///
/// Three families:
/// - **Per-block** idempotent tasks (`UpdateFtsBlock`, `ReindexBlockLinks`,
///   `ReindexBlockTagRefs`), keyed by their real block id.
/// - **Global** cache rebuilds, keyed by the [`GLOBAL_TASK_SENTINEL`] literal so
///   the composite primary key `(block_id, task_kind)` dedups naturally without
///   a NULL column.
/// - **Foreground apply-op** failures, keyed by the composite `(device_id, seq)`
///   packed into the `task_kind` column as `"ApplyOp:<seq>:<device_id>"` (or
///   `"ReplayApplyOp:<seq>:<device_id>"` for a boot-replay op), with `block_id`
///   set to [`APPLY_OP_TASK_SENTINEL`]. Reconstruction needs a fresh `OpRecord`
///   lookup against `op_log` (see [`sweep_once_counted`]).
///
/// The apply-op variant carries owned data, so `RetryKind` is not `Copy`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RetryKind {
    // --- Per-block ---
    UpdateFtsBlock,
    ReindexBlockLinks,
    /// Incremental `#[ULID]` tag-ref reindex for a single block.
    ReindexBlockTagRefs,
    /// Mirror of [`MaterializeTask::ReindexFtsReferences`]: without a row, a
    /// shed rename left the blocks naming the page or tag indexed under its
    /// old name until their next edit.
    ReindexFtsReferences,
    /// Scoped single-tag `usage_count` refresh. Keyed by `tag_id`
    /// (not a global sentinel) so failures of different tags' refreshes
    /// dedup independently and reconstruct the right scoped task.
    RefreshTagUsageCount,
    /// Mirror of [`MaterializeTask::UpdateProjectedAgendaBlock`].
    UpdateProjectedAgendaBlock,
    // --- Global ---
    /// Mirror of [`MaterializeTask::RebuildTagsCache`].
    RebuildTagsCache,
    /// Mirror of [`MaterializeTask::RebuildPagesCache`].
    RebuildPagesCache,
    /// Mirror of [`MaterializeTask::RebuildPagesCacheCounts`].
    RebuildPagesCacheCounts,
    /// Mirror of [`MaterializeTask::RebuildAgendaCache`].
    RebuildAgendaCache,
    /// Mirror of [`MaterializeTask::RebuildProjectedAgendaCache`].
    RebuildProjectedAgendaCache,
    /// Mirror of [`MaterializeTask::RebuildTagInheritanceCache`].
    RebuildTagInheritanceCache,
    /// Mirror of [`MaterializeTask::RebuildPageIds`].
    RebuildPageIds,
    /// Mirror of [`MaterializeTask::SetBlockPageId`].
    SetBlockPageId,
    /// Mirror of [`MaterializeTask::RebuildBlockTagRefsCache`].
    RebuildBlockTagRefsCache,
    /// Mirror of [`MaterializeTask::RebuildPageLinkCache`] (the page-link roll-up cache).
    RebuildPageLinkCache,
    // --- Foreground apply-op ---
    /// Mirror of a failed [`MaterializeTask::ApplyOp`] whose foreground retry
    /// budget was exhausted. Identifies the op by `(device_id, seq)` so the
    /// sweeper can re-load the `OpRecord` from `op_log` and re-enqueue onto the
    /// foreground queue. `BatchApplyOps` failures persist one `ApplyOp` row per
    /// record in the batch.
    ApplyOp {
        device_id: String,
        seq: i64,
        /// A [`MaterializeTask::ReplayApplyOp`], re-enqueued as one so
        /// it keeps replay routing. Persisted as the `ReplayApplyOp` spelling;
        /// one `(device_id, seq)` keeps a single row across the two.
        replay: bool,
    },
}

impl RetryKind {
    /// String form of the kind for the `task_kind` column of
    /// `materializer_retry_queue`: a static `&'static str` for unit variants,
    /// the dynamic `"ApplyOp:<seq>:<device_id>"` /
    /// `"ReplayApplyOp:<seq>:<device_id>"` packing ([`Cow::Owned`]) for
    /// [`Self::ApplyOp`].
    pub(crate) fn task_kind_str(&self) -> Cow<'static, str> {
        match self {
            Self::UpdateFtsBlock => Cow::Borrowed("UpdateFtsBlock"),
            Self::ReindexBlockLinks => Cow::Borrowed("ReindexBlockLinks"),
            Self::ReindexBlockTagRefs => Cow::Borrowed("ReindexBlockTagRefs"),
            Self::ReindexFtsReferences => Cow::Borrowed("ReindexFtsReferences"),
            Self::RefreshTagUsageCount => Cow::Borrowed("RefreshTagUsageCount"),
            Self::UpdateProjectedAgendaBlock => Cow::Borrowed("UpdateProjectedAgendaBlock"),
            Self::RebuildTagsCache => Cow::Borrowed("RebuildTagsCache"),
            Self::RebuildPagesCache => Cow::Borrowed("RebuildPagesCache"),
            Self::RebuildPagesCacheCounts => Cow::Borrowed("RebuildPagesCacheCounts"),
            Self::RebuildAgendaCache => Cow::Borrowed("RebuildAgendaCache"),
            Self::RebuildProjectedAgendaCache => Cow::Borrowed("RebuildProjectedAgendaCache"),
            Self::RebuildTagInheritanceCache => Cow::Borrowed("RebuildTagInheritanceCache"),
            Self::RebuildPageIds => Cow::Borrowed("RebuildPageIds"),
            Self::SetBlockPageId => Cow::Borrowed("SetBlockPageId"),
            Self::RebuildBlockTagRefsCache => Cow::Borrowed("RebuildBlockTagRefsCache"),
            Self::RebuildPageLinkCache => Cow::Borrowed("RebuildPageLinkCache"),
            Self::ApplyOp {
                device_id,
                seq,
                replay,
            } => {
                let prefix = if *replay { "ReplayApplyOp" } else { "ApplyOp" };
                Cow::Owned(format!("{prefix}:{seq}:{device_id}"))
            }
        }
    }

    /// The same op's row under the other apply-op spelling, which a failure
    /// or a success must also retire. `None` for every other kind.
    fn other_apply_op_spelling(&self) -> Option<Self> {
        match self {
            Self::ApplyOp {
                device_id,
                seq,
                replay,
            } => Some(Self::ApplyOp {
                device_id: device_id.clone(),
                seq: *seq,
                replay: !replay,
            }),
            _ => None,
        }
    }

    fn from_str(s: &str) -> Option<Self> {
        // Static-name fast path (covers per-block + global variants).
        match s {
            "UpdateFtsBlock" => return Some(Self::UpdateFtsBlock),
            "ReindexBlockLinks" => return Some(Self::ReindexBlockLinks),
            "ReindexBlockTagRefs" => return Some(Self::ReindexBlockTagRefs),
            "ReindexFtsReferences" => return Some(Self::ReindexFtsReferences),
            "RefreshTagUsageCount" => return Some(Self::RefreshTagUsageCount),
            "UpdateProjectedAgendaBlock" => return Some(Self::UpdateProjectedAgendaBlock),
            "RebuildTagsCache" => return Some(Self::RebuildTagsCache),
            "RebuildPagesCache" => return Some(Self::RebuildPagesCache),
            "RebuildPagesCacheCounts" => return Some(Self::RebuildPagesCacheCounts),
            "RebuildAgendaCache" => return Some(Self::RebuildAgendaCache),
            "RebuildProjectedAgendaCache" => return Some(Self::RebuildProjectedAgendaCache),
            "RebuildTagInheritanceCache" => return Some(Self::RebuildTagInheritanceCache),
            "RebuildPageIds" => return Some(Self::RebuildPageIds),
            "SetBlockPageId" => return Some(Self::SetBlockPageId),
            "RebuildBlockTagRefsCache" => return Some(Self::RebuildBlockTagRefsCache),
            "RebuildPageLinkCache" => return Some(Self::RebuildPageLinkCache),
            _ => {}
        }
        // Composite-key path: apply-op failures encoded as
        // `"ApplyOp:<seq>:<device_id>"` or `"ReplayApplyOp:…"`. `splitn(3, ':')`
        // keeps the device_id intact even if it contains further `:` chars.
        let mut parts = s.splitn(3, ':');
        let replay = match parts.next() {
            Some("ApplyOp") => false,
            Some("ReplayApplyOp") => true,
            _ => return None,
        };
        match (parts.next(), parts.next()) {
            (Some(seq_str), Some(device_id)) if !device_id.is_empty() => {
                let seq: i64 = seq_str.parse().ok()?;
                Some(Self::ApplyOp {
                    device_id: device_id.to_string(),
                    seq,
                    replay,
                })
            }
            _ => None,
        }
    }

    /// True for global cache rebuilds — they ignore the row's
    /// `block_id` column (which holds [`GLOBAL_TASK_SENTINEL`]) when
    /// reconstructing the [`MaterializeTask`].
    pub(crate) fn is_global(&self) -> bool {
        matches!(
            self,
            Self::RebuildTagsCache
                | Self::RebuildPagesCache
                | Self::RebuildPagesCacheCounts
                | Self::RebuildAgendaCache
                | Self::RebuildProjectedAgendaCache
                | Self::RebuildTagInheritanceCache
                | Self::RebuildPageIds
                | Self::RebuildBlockTagRefsCache
                | Self::RebuildPageLinkCache
        )
    }

    /// Reconstruct a [`MaterializeTask`] from the persisted row, when the
    /// variant carries enough information on its own.
    ///
    /// For per-block kinds, `block_id` is the real block id read off the row.
    /// For global kinds the value is ignored. [`Self::ApplyOp`] needs an
    /// `OpRecord` loaded from `op_log` (a sweep-side concern), so it returns
    /// `None`: callers dispatch on the variant before invoking this.
    pub(crate) fn to_task(&self, block_id: String) -> Option<MaterializeTask> {
        match self {
            Self::UpdateFtsBlock => Some(MaterializeTask::UpdateFtsBlock {
                block_id: Arc::from(block_id),
            }),
            Self::ReindexBlockLinks => Some(MaterializeTask::ReindexBlockLinks {
                block_id: Arc::from(block_id),
            }),
            Self::ReindexBlockTagRefs => Some(MaterializeTask::ReindexBlockTagRefs {
                block_id: Arc::from(block_id),
            }),
            Self::ReindexFtsReferences => Some(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(block_id),
            }),
            // The persisted `block_id` column holds the tag id for
            // this scoped task (it is NOT global).
            Self::RefreshTagUsageCount => Some(MaterializeTask::RefreshTagUsageCount {
                tag_id: Arc::from(block_id),
            }),
            Self::UpdateProjectedAgendaBlock => Some(MaterializeTask::UpdateProjectedAgendaBlock {
                block_id: Arc::from(block_id),
            }),
            // Global rebuilds carry no block id; the row's sentinel is
            // discarded on reconstruction.
            Self::RebuildTagsCache => Some(MaterializeTask::RebuildTagsCache),
            Self::RebuildPagesCache => Some(MaterializeTask::RebuildPagesCache),
            Self::RebuildPagesCacheCounts => Some(MaterializeTask::RebuildPagesCacheCounts),
            Self::RebuildAgendaCache => Some(MaterializeTask::RebuildAgendaCache),
            Self::RebuildProjectedAgendaCache => Some(MaterializeTask::RebuildProjectedAgendaCache),
            Self::RebuildTagInheritanceCache => Some(MaterializeTask::RebuildTagInheritanceCache),
            Self::RebuildPageIds => Some(MaterializeTask::RebuildPageIds),
            Self::SetBlockPageId => Some(MaterializeTask::SetBlockPageId {
                block_id: Arc::from(block_id),
            }),
            Self::RebuildBlockTagRefsCache => Some(MaterializeTask::RebuildBlockTagRefsCache),
            Self::RebuildPageLinkCache => Some(MaterializeTask::RebuildPageLinkCache),
            // ApplyOp requires `OpRecord` lookup from `op_log`.
            Self::ApplyOp { .. } => None,
        }
    }

    /// Extract retry kind + persistable `block_id` from a [`MaterializeTask`] if
    /// it is retryable. Returns `None` for non-retryable tasks (`BatchApplyOps`,
    /// `Barrier`, `RebuildFtsIndex`, `FtsOptimize`, `CleanupOrphanedAttachments`,
    /// `RemoveFtsBlock`).
    ///
    /// Per-block variants return the block id as a `String` for the retry-queue
    /// SQL writes (the `Arc<str>` is materialised once on the cold failure
    /// path). Global variants return [`GLOBAL_TASK_SENTINEL`] so the composite
    /// PK `(block_id, task_kind)` dedups failures of the same global task.
    /// Foreground apply-op variants return [`APPLY_OP_TASK_SENTINEL`]; the
    /// per-op identity (`device_id` + `seq`) is in the kind itself, via
    /// [`Self::task_kind_str`].
    ///
    /// `BatchApplyOps` returns `None` because a batch failure must persist *one
    /// row per record*, not a composite: callers iterate the batch and call
    /// [`record_failure`] per record wrapped as [`MaterializeTask::ApplyOp`].
    pub(crate) fn from_task(task: &MaterializeTask) -> Option<(Self, String)> {
        let global = |kind| Some((kind, GLOBAL_TASK_SENTINEL.to_string()));
        match task {
            MaterializeTask::UpdateFtsBlock { block_id } => {
                Some((Self::UpdateFtsBlock, block_id.to_string()))
            }
            MaterializeTask::ReindexBlockLinks { block_id } => {
                Some((Self::ReindexBlockLinks, block_id.to_string()))
            }
            MaterializeTask::ReindexBlockTagRefs { block_id } => {
                Some((Self::ReindexBlockTagRefs, block_id.to_string()))
            }
            MaterializeTask::ReindexFtsReferences { block_id } => {
                Some((Self::ReindexFtsReferences, block_id.to_string()))
            }
            // Persist keyed by `tag_id` (the composite PK
            // `(block_id, task_kind)` dedups per-tag, not globally).
            MaterializeTask::RefreshTagUsageCount { tag_id } => {
                Some((Self::RefreshTagUsageCount, tag_id.to_string()))
            }
            MaterializeTask::UpdateProjectedAgendaBlock { block_id } => {
                Some((Self::UpdateProjectedAgendaBlock, block_id.to_string()))
            }
            MaterializeTask::RebuildTagsCache => global(Self::RebuildTagsCache),
            MaterializeTask::RebuildPagesCache => global(Self::RebuildPagesCache),
            MaterializeTask::RebuildPagesCacheCounts => global(Self::RebuildPagesCacheCounts),
            MaterializeTask::RebuildAgendaCache => global(Self::RebuildAgendaCache),
            MaterializeTask::RebuildProjectedAgendaCache => {
                global(Self::RebuildProjectedAgendaCache)
            }
            MaterializeTask::RebuildTagInheritanceCache => global(Self::RebuildTagInheritanceCache),
            MaterializeTask::RebuildPageIds => global(Self::RebuildPageIds),
            MaterializeTask::SetBlockPageId { block_id } => {
                Some((Self::SetBlockPageId, block_id.to_string()))
            }
            MaterializeTask::RebuildBlockTagRefsCache => global(Self::RebuildBlockTagRefsCache),
            MaterializeTask::RebuildPageLinkCache => global(Self::RebuildPageLinkCache),
            // A `ReplayApplyOp` that exhausts retries keeps its replay flag, so
            // the sweep brings it back with replay routing (the sink is dropped:
            // the re-apply runs after replay and reprojects inline).
            MaterializeTask::ApplyOp(record) => Some((
                Self::ApplyOp {
                    device_id: record.device_id.clone(),
                    seq: record.seq,
                    replay: false,
                },
                APPLY_OP_TASK_SENTINEL.to_string(),
            )),
            MaterializeTask::ReplayApplyOp(record, _) => Some((
                Self::ApplyOp {
                    device_id: record.device_id.clone(),
                    seq: record.seq,
                    replay: true,
                },
                APPLY_OP_TASK_SENTINEL.to_string(),
            )),
            _ => None,
        }
    }
}

/// Which backoff ladder a row is on. A row persisted by a SHED
/// ([`SHED_LAST_ERROR`]) never executed (it lost a race for a queue slot, which
/// the next sweep can win), so it must not wait out the schedule built for a
/// task that keeps erroring.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackoffClass {
    /// The task ran and failed. Long ladder: something is wrong with it.
    Failure,
    /// The task was shed at enqueue time and has never run.
    Shed,
}

impl BackoffClass {
    /// Classify from a row's (or a [`record_failure`] call's) `last_error`.
    pub(crate) fn of(last_error: Option<&str>) -> Self {
        if last_error == Some(SHED_LAST_ERROR) {
            Self::Shed
        } else {
            Self::Failure
        }
    }
}

/// Compute the delay before the next attempt for a task with `attempts` prior
/// persistences (including the one just recorded):
///   - [`BackoffClass::Failure`]: 1 → +1 min, 2 → +5 min, 3 → +30 min,
///     4+ → +1 hour cap.
///   - [`BackoffClass::Shed`]: 1 → +1 min, 2 → +2 min, 3 → +3 min,
///     4+ → +5 min cap.
///
/// Both ladders start at 1 minute, the sweeper's tick interval and the floor
/// [`lease_entry`] relies on (a shorter delay buys nothing because no sweep
/// runs to consume it). The shed ladder still escalates, so a permanently
/// saturated queue re-offers a row at most every 5 minutes instead of spinning.
/// Only the failure ladder's cap counts toward `retry_persist_capped`; a shed
/// row never ran.
pub(crate) fn backoff_delay_for(attempts: i64, class: BackoffClass) -> chrono::Duration {
    match class {
        BackoffClass::Failure => match attempts {
            ..=1 => chrono::Duration::minutes(1),
            2 => chrono::Duration::minutes(5),
            3 => chrono::Duration::minutes(30),
            _ => chrono::Duration::hours(1),
        },
        BackoffClass::Shed => match attempts {
            ..=1 => chrono::Duration::minutes(1),
            2 => chrono::Duration::minutes(2),
            3 => chrono::Duration::minutes(3),
            _ => chrono::Duration::minutes(5),
        },
    }
}

/// Record a task that failed all in-memory retries. Inserts a new row or
/// updates the existing row (incrementing `attempts`, extending the backoff).
/// Non-retryable tasks are silently ignored.
///
/// Global cache rebuilds are recorded with `block_id = '__GLOBAL__'` so the
/// composite PK `(block_id, task_kind)` dedups failures of the same rebuild.
///
/// A single `INSERT ... ON CONFLICT(block_id, task_kind) DO UPDATE` increments
/// `attempts` SQL-side (`materializer_retry_queue.attempts + 1`) rather than
/// binding a value from a prior `SELECT`, so two concurrent failure inserts
/// cannot both observe `prior = None` and lose an increment.
///
/// The backoff is folded into the same statement: a `CASE` on the
/// post-increment `attempts + 1` computes the delay inline, so the row is never
/// visible to the sweeper with a too-short backoff. The `CASE` selects among
/// four delays bound from `backoff_delay_for`, keeping the schedule defined in
/// one place.
///
/// Which of the two ladders those delays come from is decided by `last_error`:
/// a shed persistence ([`SHED_LAST_ERROR`]) gets the short `BackoffClass::Shed`
/// ladder because the task never ran. The SQL is identical either way; only the
/// bound constants differ.
///
/// The `DO UPDATE` branch deliberately does NOT assign `created_at`, so the
/// first-failure timestamp is preserved across every re-failure. Since the
/// sweeper leases a row rather than pre-clearing it (see `lease_entry` /
/// `sweep_once_counted`), a fail-on-run task keeps the SAME row across cycles:
/// `attempts` accumulates and `created_at` ages, so both `give_up_reason`
/// triggers (`attempts >= MAX_ATTEMPTS`, `now - created_at >= GIVE_UP_AGE_DAYS`)
/// can fire. The `created_at` default (migration 0077) applies only on INSERT.
///
/// `pub`, like `sweep_once` (test-util) and [`spawn_sweeper`], because the
/// command-status tests live in the `commands` integration binary and seed a
/// retry row through the same path the consumer uses.
pub async fn record_failure(
    pool: &SqlitePool,
    task: &MaterializeTask,
    last_error: &str,
    metrics: &super::metrics::QueueMetrics,
) -> Result<(), AppError> {
    let Some((kind, block_id)) = RetryKind::from_task(task) else {
        return Ok(());
    };
    let kind_string = kind.task_kind_str();
    let kind_str: &str = kind_string.as_ref();

    // `next_attempt_at` is epoch-ms. The backoff schedule is computed SQL-side
    // from the post-increment attempts count so the INSERT and DO UPDATE
    // branches stay consistent and atomic. The four delay constants are bound
    // from `backoff_delay_for` so the schedule is defined in one place; the
    // `retry_backoff_matches_schedule` test asserts the SQL CASE and the fn
    // agree.
    let now = agaric_store::db::now_ms();
    let class = BackoffClass::of(Some(last_error));
    let d1 = backoff_delay_for(1, class).num_milliseconds();
    let d2 = backoff_delay_for(2, class).num_milliseconds();
    let d3 = backoff_delay_for(3, class).num_milliseconds();
    let d4 = backoff_delay_for(4, class).num_milliseconds();
    // First-failure INSERT lands attempts = 1 → delay d1.
    let initial_next_attempt = now + d1;

    let row = sqlx::query!(
        "INSERT INTO materializer_retry_queue \
             (block_id, task_kind, attempts, last_error, next_attempt_at) \
         VALUES (?1, ?2, 1, ?3, ?4) \
         ON CONFLICT(block_id, task_kind) DO UPDATE SET \
             attempts = materializer_retry_queue.attempts + 1, \
             last_error = excluded.last_error, \
             next_attempt_at = ?5 + CASE materializer_retry_queue.attempts + 1 \
                 WHEN 1 THEN ?6 \
                 WHEN 2 THEN ?7 \
                 WHEN 3 THEN ?8 \
                 ELSE ?9 \
             END \
         RETURNING attempts AS \"attempts!: i64\", next_attempt_at AS \"next_attempt_at!: i64\"",
        block_id,
        kind_str,
        last_error,
        initial_next_attempt,
        now,
        d1,
        d2,
        d3,
        d4,
    )
    .fetch_one(pool)
    .await?;

    // Bump the pending-retry gauge ONLY on the INSERT (fresh-row) branch: the
    // UPSERT's `RETURNING attempts` is 1 for a first-failure INSERT and `>= 2`
    // for the `DO UPDATE` branch, which added no row.
    if row.attempts == 1 {
        metrics.note_retry_row_inserted();
    }
    // One op keeps one row, so the sweep re-applies it once. After the
    // insert: until it lands, the other spelling's row is the only record that
    // the op never applied, and the apply cursor is past it.
    if let Some(other) = kind.other_apply_op_spelling() {
        clear_entry(pool, &block_id, other.task_kind_str().as_ref(), metrics).await?;
    }

    // Classify this persistent-enqueue event so the field can answer "is the
    // durable tier earning its keep?": the `ApplyOp` correctness class (durable
    // retry protects a primary-state write the next boot's MAX-cursor replay
    // could strand) vs. the idempotent cache-rebuild class. Recorded on every
    // reach (INSERT + escalating UPSERT).
    let persist_class = if matches!(kind, RetryKind::ApplyOp { .. }) {
        super::metrics::RetryPersistClass::ApplyOp
    } else if kind.is_global() {
        super::metrics::RetryPersistClass::CacheGlobal
    } else {
        super::metrics::RetryPersistClass::CachePerBlock
    };
    metrics.note_persistent_enqueue(persist_class, row.attempts, class);

    // A shed's persist is counted in its episode's one summary line
    // (`Materializer::check_queue_pressure`), so it stays off the warn log.
    if last_error == SHED_LAST_ERROR {
        tracing::debug!(%block_id, task_kind = kind_str, "persisted shed task to retry queue");
        return Ok(());
    }
    tracing::warn!(
        block_id = %block_id,
        task_kind = kind_str,
        attempts = row.attempts,
        next_attempt_at = %row.next_attempt_at,
        persist_class = ?persist_class,
        "persisted failed background task to retry queue"
    );
    Ok(())
}

/// Count of pending retry rows, for observability (`bg_dropped` /
/// `StatusInfo`).
///
/// `pub(crate)` like the sibling helpers; only `spawn_sweeper` is `pub` as the
/// module's integration point. It drives `sweep_until_no_progress`, and
/// `sweep_once` is a `#[cfg(test)]` wrapper over one pass. The
/// `cfg_attr(not(test), allow(dead_code))` keeps lib-only builds quiet while
/// the unit tests exercise it.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) async fn pending_count(pool: &SqlitePool) -> Result<i64, AppError> {
    let n = sqlx::query_scalar!("SELECT COUNT(*) as \"n!: i64\" FROM materializer_retry_queue")
        .fetch_one(pool)
        .await?;
    Ok(n)
}

/// Whether an op that exhausted its apply retries is still parked here. Such
/// an op is in the op log and in no engine, so boot must not take the saved
/// engine rows to hold every local op.
pub async fn has_parked_apply_ops(pool: impl sqlx::SqliteExecutor<'_>) -> Result<bool, AppError> {
    let parked = sqlx::query_scalar!(
        r#"SELECT EXISTS(
               SELECT 1 FROM materializer_retry_queue
               WHERE task_kind LIKE 'ApplyOp:%' OR task_kind LIKE 'ReplayApplyOp:%'
           ) AS "parked!: bool""#
    )
    .fetch_one(pool)
    .await?;
    Ok(parked)
}

/// Give-up trigger thresholds.
///
/// A row hitting either trigger is permanently dropped by the sweeper: the task
/// is no longer retried, the row is deleted, the give-up is logged with the
/// trigger reason, and `metrics.retry_queue_giveup_total` increments. The two
/// triggers cover different shapes of "this will never succeed":
///
/// - `MAX_ATTEMPTS` bounds the *active* failure case: a task that keeps landing
///   in the retry queue and being re-tried (a permanently-broken op looping
///   every 60 s for days).
/// - `GIVE_UP_AGE_DAYS` bounds the *stale* case: a row whose `next_attempt_at`
///   is so far in the past relative to `created_at` that it has clearly been
///   abandoned (a sync replay against a peer offline for a week, an op that
///   depends on a block since permanently purged). Without this clock-based
///   trigger a row with `attempts < MAX_ATTEMPTS` could sit in the queue
///   forever if the sweeper kept hitting transient enqueue failures.
const MAX_ATTEMPTS: i64 = 10;
const GIVE_UP_AGE_DAYS: i64 = 7;

/// Return the give-up trigger reason for a row, or `None` if it should still be
/// retried.
///
/// `attempts` exceeding [`MAX_ATTEMPTS`] takes precedence over age: the
/// failure-count signal makes better metric/log labels when both apply.
///
/// A future `created_at` (clock skew) yields a negative age and is treated as
/// fresh, the conservative bias of the rest of the module.
///
/// A row whose most recent persistence was a SHED ([`SHED_LAST_ERROR`]) is
/// exempt from the `max_attempts` trigger: its latest `attempts` increments
/// came from queue saturation, not from the task running and failing, so
/// dropping it would lose a task that may have ZERO executions. When the task
/// runs and fails for real, `record_failure` overwrites `last_error` and the
/// trigger arms again, counting from the `attempts = 1` the lease left. The
/// `age_exceeded` trigger still applies unconditionally: it bounds abandonment
/// by wall clock, which a shed loop should not evade forever.
fn give_up_reason(row: &DueRow) -> Option<&'static str> {
    let last_was_shed = row.last_error.as_deref() == Some(SHED_LAST_ERROR);
    if row.attempts >= MAX_ATTEMPTS && !last_was_shed {
        return Some("max_attempts");
    }
    // created_at is epoch-ms — age is plain integer subtraction.
    let age_ms = agaric_store::db::now_ms() - row.created_at;
    if age_ms >= GIVE_UP_AGE_DAYS * 86_400_000 {
        return Some("age_exceeded");
    }
    None
}

/// One due row ready to be retried.
pub(crate) struct DueRow {
    pub block_id: String,
    pub task_kind: String,
    /// Number of times this task has already been retried — gates the
    /// `MAX_ATTEMPTS` give-up trigger in [`sweep_once_counted`].
    pub attempts: i64,
    /// Epoch-ms timestamp the row was first persisted — gates
    /// the `GIVE_UP_AGE_DAYS` give-up trigger in [`sweep_once_counted`].
    pub created_at: i64,
    /// The most recent failure recorded by `record_failure`, read so
    /// [`give_up_reason`] can exempt shed-persisted rows
    /// ([`SHED_LAST_ERROR`]) from the `max_attempts` budget.
    pub last_error: Option<String>,
}

/// Return rows where `next_attempt_at <= now`, up to `limit` entries.
/// Uses the read pool; the sweeper re-enqueues them via the normal
/// background queue path. Cap to avoid flooding the queue.
pub(crate) async fn fetch_due(pool: &SqlitePool, limit: i64) -> Result<Vec<DueRow>, AppError> {
    let now = agaric_store::db::now_ms();
    let rows = sqlx::query!(
        // The `(block_id, task_kind)` tiebreaker makes the swept order
        // deterministic under `LIMIT`; an equal-`next_attempt_at` pool would
        // otherwise drain in engine-dependent order, starving some rows across
        // sweeps. `(next_attempt_at, block_id, task_kind)` is exactly the
        // covering index `idx_materializer_retry_queue_due` (migration 0063), so
        // the sort keys cost nothing.
        "SELECT block_id, task_kind, attempts, created_at, last_error \
         FROM materializer_retry_queue \
         WHERE next_attempt_at <= ? \
         ORDER BY next_attempt_at ASC, block_id ASC, task_kind ASC LIMIT ?",
        now,
        limit,
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DueRow {
            block_id: r.block_id,
            task_kind: r.task_kind,
            attempts: r.attempts,
            created_at: r.created_at,
            last_error: r.last_error,
        })
        .collect())
}

/// Every row persisted by a shed ([`SHED_LAST_ERROR`]), due or not: its task
/// has never run.
pub(crate) async fn fetch_shed(pool: &SqlitePool) -> Result<Vec<DueRow>, AppError> {
    let rows = sqlx::query!(
        "SELECT block_id, task_kind, attempts, created_at, last_error \
         FROM materializer_retry_queue WHERE last_error = ?",
        SHED_LAST_ERROR,
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DueRow {
            block_id: r.block_id,
            task_kind: r.task_kind,
            attempts: r.attempts,
            created_at: r.created_at,
            last_error: r.last_error,
        })
        .collect())
}

/// Delete a retry row after a confirmed, durable successful re-run.
///
/// The canonical clear site: called from the consumer's *durable-success* path
/// (after the work has committed) for any retryable task
/// ([`RetryKind::from_task`] returns `Some`), and from [`sweep_once_counted`]
/// only on the give-up / unknown-kind retirement paths. The sweeper does not
/// pre-clear a row on successful *enqueue*: see [`lease_entry`] and
/// [`sweep_once_counted`] for why that broke attempt accumulation and the
/// give-up triggers.
pub(crate) async fn clear_entry(
    pool: &SqlitePool,
    block_id: &str,
    task_kind: &str,
    metrics: &super::metrics::QueueMetrics,
) -> Result<(), AppError> {
    let result = sqlx::query!(
        "DELETE FROM materializer_retry_queue WHERE block_id = ? AND task_kind = ?",
        block_id,
        task_kind,
    )
    .execute(pool)
    .await?;
    // Floor the pending-retry gauge by however many rows the DELETE
    // actually removed (0 or 1 for this keyed delete).
    metrics.note_retry_rows_deleted(result.rows_affected());
    Ok(())
}

/// Clear the retry row for a task that has just completed **durably and
/// successfully** on a sweep-driven re-run.
///
/// A thin wrapper over [`clear_entry`] that first checks the task is retryable,
/// so the hot consumer success path can hand it any [`MaterializeTask`]
/// (non-retryable tasks never created a row; a cheap no-op). It is the ONLY
/// confirmed-success clear site, since [`sweep_once_counted`] leases instead of
/// pre-clearing.
///
/// MUST be called only after the work is committed: clearing earlier risks
/// losing the retry entry on a crash. See the call sites in `consumer.rs`.
pub(crate) async fn clear_on_success(
    pool: &SqlitePool,
    task: &MaterializeTask,
    metrics: &super::metrics::QueueMetrics,
) -> Result<(), AppError> {
    let Some((kind, block_id)) = RetryKind::from_task(task) else {
        return Ok(());
    };
    // Fast-path skip: the overwhelming majority of tasks never fail, so the
    // retry queue is almost always empty and this per-success DELETE is waste.
    // The pending-retry gauge is only ever read to SKIP work, so its bias is
    // safe: stale-high costs one idempotent 0-row DELETE, stale-low costs a
    // redundant idempotent re-run of a leftover row once the sweeper's next tick
    // recounts the gauge, never a lost task (see `metrics.rs`,
    // `pending_retry_rows`).
    if !metrics.has_pending_retry_rows() {
        return Ok(());
    }
    // The op's row may be under either apply-op spelling.
    if let Some(other) = kind.other_apply_op_spelling() {
        clear_entry(pool, &block_id, other.task_kind_str().as_ref(), metrics).await?;
    }
    clear_entry(pool, &block_id, kind.task_kind_str().as_ref(), metrics).await
}

/// Lease a due row by pushing its `next_attempt_at` forward so the sweeper does
/// not re-sweep (double-dispatch) the same row while the just-enqueued re-run is
/// still in flight.
///
/// The lease interval reuses the backoff schedule ([`backoff_delay_for`]) keyed
/// on the row's *current* `attempts` and `class` (a shed row's lease is the shed
/// ladder's first rung, a minute, because its `attempts` restart below). The
/// minimum delay in both schedules is 1 minute and the re-run's in-memory retry
/// budget is sub-second, so by the time the row is due again it has resolved: on
/// failure `record_failure` has already bumped `next_attempt_at` to its own
/// longer backoff. The lease is a lower bound: a later `record_failure` UPSERT
/// overwrites it, and a later `clear_on_success` deletes the row outright. A
/// tick that drains past a minute ([`sweep_until_no_progress`]) can dispatch a
/// leased row again while it is in flight; the handlers are idempotent, so that
/// is wasted work only.
///
/// The lease does not touch `last_error` or `created_at`, and leaves a failure
/// row's `attempts` alone (accumulation is `record_failure`'s). A shed row's
/// `attempts` restart at 1: its last persistence lost a queue slot, and the slot
/// is won now, so the execution budget `give_up_reason` counts starts here.
/// Otherwise ten sheds followed by one real failure would retire the row with no
/// retry ever made. `attempts` is one counter for both ladders, so a row that
/// failed for real and was then shed restarts too, and a `record_failure` the
/// consumer lands between the enqueue and this write is overwritten by it. Both
/// cost extra retries, never a lost row, and `created_at` still bounds them by
/// age.
pub(crate) async fn lease_entry(
    pool: &SqlitePool,
    block_id: &str,
    task_kind: &str,
    attempts: i64,
    class: BackoffClass,
) -> Result<(), AppError> {
    let restart = class == BackoffClass::Shed;
    let attempts = if restart { 1 } else { attempts };
    let next_attempt_at =
        agaric_store::db::now_ms() + backoff_delay_for(attempts, class).num_milliseconds();
    sqlx::query!(
        "UPDATE materializer_retry_queue \
         SET next_attempt_at = ?, attempts = CASE WHEN ? THEN 1 ELSE attempts END \
         WHERE block_id = ? AND task_kind = ?",
        next_attempt_at,
        restart,
        block_id,
        task_kind,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Seed a durable, idempotent `RefreshTagUsageCount` obligation for `tag_id` on
/// the caller-provided connection (typically the `BEGIN IMMEDIATE` transaction
/// that commits a `block_tag_refs` diff).
///
/// The obligation decouples "a `usage_count` refresh is owed" from the
/// transient reindex diff: on a retry the diff is empty, so a diff-coupled
/// refresh silently no-ops and leaves `tags_cache.usage_count` stale. Persisting
/// it inside the diff transaction lets the sweeper drive the refresh to
/// completion independently of any future diff, atomically with the diff it
/// depends on.
///
/// Idempotent via `ON CONFLICT(block_id, task_kind) DO NOTHING`: an existing row
/// (e.g. from a prior real failure, carrying its `attempts`/backoff/`created_at`)
/// is preserved untouched. A fresh row lands with `attempts = 1` and
/// `next_attempt_at = now`, so the next sweep (≤60 s) picks it up IF the inline
/// refresh the caller attempts next does not durably succeed. `attempts = 1`
/// matches [`record_failure`]'s first-failure INSERT so the `pending_retry_rows`
/// gauge stays consistent: the caller bumps it once for a freshly inserted row
/// (this fn returns `true`), and a later `record_failure` takes the `DO UPDATE`
/// branch (`attempts >= 2`), which does not re-bump.
///
/// Returns `true` iff a new row was inserted. The caller MUST bump
/// `pending_retry_rows` only AFTER the transaction commits; a bump before commit
/// would over-count on rollback.
pub(crate) async fn seed_refresh_tag_usage_count_obligation_tx(
    conn: &mut sqlx::SqliteConnection,
    tag_id: &str,
) -> Result<bool, AppError> {
    seed_obligation_tx(
        conn,
        &RetryKind::RefreshTagUsageCount,
        tag_id,
        SEED_OBLIGATION_LAST_ERROR,
    )
    .await
}

/// Kind-generic form of [`seed_refresh_tag_usage_count_obligation_tx`]: any
/// handler that commits a state change whose dependent maintenance runs OUTSIDE
/// that write can seed a durable, idempotent obligation for the maintenance in
/// the SAME transaction, so the "work is owed" signal survives a failure or a
/// hard kill instead of living in a transient in-memory boolean.
///
/// `key` is whatever the kind persists in the `block_id` column: a block id for
/// per-block kinds, a tag id for [`RetryKind::RefreshTagUsageCount`], or
/// [`GLOBAL_TASK_SENTINEL`] for global rebuilds.
///
/// Idempotent via `ON CONFLICT(block_id, task_kind) DO NOTHING`, so an existing
/// row (with its accumulated `attempts`/backoff/`created_at`) is preserved. A
/// fresh row lands with `attempts = 1` and `next_attempt_at = now`, matching
/// [`record_failure`]'s first-failure INSERT so the `pending_retry_rows` gauge
/// stays consistent.
///
/// Returns `true` iff a new row was inserted. The caller MUST bump
/// `pending_retry_rows` only AFTER the transaction commits.
pub(crate) async fn seed_obligation_tx(
    conn: &mut sqlx::SqliteConnection,
    kind: &RetryKind,
    key: &str,
    last_error: &str,
) -> Result<bool, AppError> {
    let inserted = seed_obligations_tx(conn, &[(kind.clone(), key.to_owned())], last_error).await?;
    Ok(inserted > 0)
}

/// [`seed_obligation_tx`] for many `(kind, key)` rows in one statement.
/// Returns how many were inserted.
pub(crate) async fn seed_obligations_tx(
    conn: &mut sqlx::SqliteConnection,
    rows: &[(RetryKind, String)],
    last_error: &str,
) -> Result<u64, AppError> {
    if rows.is_empty() {
        return Ok(0);
    }
    let now = agaric_store::db::now_ms();
    let rows_json = serde_json::to_string(
        &rows
            .iter()
            .map(|(kind, key)| (key.as_str(), kind.task_kind_str()))
            .collect::<Vec<_>>(),
    )?;
    // `WHERE true`: without it SQLite reads `ON CONFLICT` as a join constraint.
    let result = sqlx::query!(
        "INSERT INTO materializer_retry_queue \
             (block_id, task_kind, attempts, last_error, next_attempt_at) \
         SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), 1, ?2, ?3 \
           FROM json_each(?1) WHERE true \
         ON CONFLICT(block_id, task_kind) DO NOTHING",
        rows_json,
        last_error,
        now,
    )
    .execute(&mut *conn)
    .await?;
    Ok(result.rows_affected())
}

/// Clear the durable `RefreshTagUsageCount` obligation for `tag_id` after the
/// inline refresh has durably succeeded.
///
/// Unlike [`clear_on_success`], this does NOT consult the `pending_retry_rows`
/// fast path: the caller just seeded a row for this exact key, so the
/// DELETE-by-PK is always warranted (and cheap against the tiny single-writer
/// retry-queue table). `metrics` is optional so the direct-call handler path
/// (unit tests with no live sweeper) can pass `None`; production passes `Some`
/// so the gauge is re-floored.
pub(crate) async fn clear_refresh_tag_usage_count_obligation(
    pool: &SqlitePool,
    tag_id: &str,
    metrics: Option<&super::metrics::QueueMetrics>,
) -> Result<(), AppError> {
    clear_obligation(pool, &RetryKind::RefreshTagUsageCount, tag_id, metrics).await
}

/// Kind-generic form of [`clear_refresh_tag_usage_count_obligation`]: delete
/// the durable obligation seeded by [`seed_obligation_tx`] once the inline
/// attempt has durably succeeded.
///
/// Like its sibling, it does NOT consult the `pending_retry_rows` fast path.
/// `metrics` is optional so the direct-call handler path (unit tests with no
/// live sweeper) can pass `None`.
///
/// The DELETE is unconditional, so it also discards a PRE-EXISTING row: if a
/// genuine earlier failure had already queued this `(key, kind)`,
/// [`seed_obligation_tx`]'s `ON CONFLICT DO NOTHING` preserved that row's
/// `attempts` / backoff, and this call deletes it outright. The outcome is right
/// (the work just succeeded durably, so nothing is left to retry), but the
/// accumulated attempt count and backoff position are lost, not merged.
pub(crate) async fn clear_obligation(
    pool: &SqlitePool,
    kind: &RetryKind,
    key: &str,
    metrics: Option<&super::metrics::QueueMetrics>,
) -> Result<(), AppError> {
    let kind_string = kind.task_kind_str();
    let kind_str: &str = kind_string.as_ref();
    let result = sqlx::query!(
        "DELETE FROM materializer_retry_queue WHERE block_id = ? AND task_kind = ?",
        key,
        kind_str,
    )
    .execute(pool)
    .await?;
    if let Some(m) = metrics {
        m.note_retry_rows_deleted(result.rows_affected());
    }
    Ok(())
}

/// [`clear_obligation`] for many keys of one kind, in one statement. The
/// callers hold no [`QueueMetrics`](super::metrics::QueueMetrics), as for the
/// seed these rows came from, so the gauge waits for the sweeper's recount.
pub(crate) async fn clear_obligations<S: AsRef<str>>(
    pool: &SqlitePool,
    kind: &RetryKind,
    keys: &[S],
) -> Result<(), AppError> {
    let kind_string = kind.task_kind_str();
    let kind_str: &str = kind_string.as_ref();
    let keys_json = serde_json::to_string(&keys.iter().map(AsRef::as_ref).collect::<Vec<_>>())?;
    sqlx::query!(
        "DELETE FROM materializer_retry_queue \
         WHERE task_kind = ?1 AND block_id IN (SELECT value FROM json_each(?2))",
        kind_str,
        keys_json,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Build a [`MaterializeTask`] from a persisted row. Returns `None` for unknown
/// `task_kind` strings (migration-forward safety) **and** for
/// [`RetryKind::ApplyOp`] rows (which need an `OpRecord` lookup against
/// `op_log`, handled inside [`sweep_once_counted`]).
///
/// For global rebuild kinds the row's `block_id` ([`GLOBAL_TASK_SENTINEL`]) is
/// ignored on reconstruction; per-block kinds use the row's real block id.
pub(crate) fn task_from_row(row: &DueRow) -> Option<MaterializeTask> {
    let kind = RetryKind::from_str(&row.task_kind)?;
    kind.to_task(row.block_id.clone())
}

/// One pass, returning the re-enqueued count; the tests' entry point.
#[cfg(any(test, feature = "test-util"))]
pub async fn sweep_once(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
) -> Result<usize, AppError> {
    Ok(sweep_once_counted(read_pool, write_pool, materializer)
        .await?
        .re_enqueued)
}

/// What one [`sweep_once_counted`] pass did to the rows it fetched.
struct SweepCounts {
    /// Rows leased after a successful enqueue: the `re_enqueued` log field,
    /// which counts dispatches.
    re_enqueued: usize,
    /// Rows this pass pushed out of the next `fetch_due` batch: leased, or
    /// deleted by a retirement arm. [`sweep_until_no_progress`] needs this
    /// rather than `re_enqueued`: a full batch of retirements re-enqueues
    /// nothing yet is pure forward progress, and stopping there would cap
    /// retirement at one batch per 60 s tick.
    advanced: usize,
}

/// Scan the retry queue once: fetch due rows, re-enqueue each via the
/// materializer's normal background queue, and on successful enqueue *lease* the
/// row (push `next_attempt_at` forward) rather than deleting it. Failures to
/// enqueue leave the row in place so the next sweep can try again.
///
/// The row is intentionally NOT cleared on enqueue. A pre-clear meant a re-run
/// that then failed re-INSERTed a fresh row (`attempts = 1`, `created_at = now`)
/// every cycle, so attempts never accumulated, the `give_up_reason` triggers
/// could never fire, and a permanently-failing task looped forever. Now the row
/// survives the re-enqueue; on failure `record_failure` UPSERTs it (attempts
/// += 1, `created_at` preserved) and on durable success the consumer clears it
/// via [`clear_on_success`]. The give-up / unknown-kind retirement paths below
/// are the only places this function itself deletes a row.
///
/// The pool is split into `read_pool` (the `fetch_due` SELECT) and `write_pool`
/// (the `clear_entry` / `lease_entry` writes), per the split read/write pattern
/// for background tasks. Tests pass the same pool for both.
async fn sweep_once_counted(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
) -> Result<SweepCounts, AppError> {
    let due = fetch_due(read_pool, i64::from(SWEEP_BATCH_LIMIT)).await?;
    // Counted rather than `advanced` directly: the three arms that leave a
    // row on its original `next_attempt_at` are enumerable, the arms that
    // move it are not (every retirement reason is its own branch).
    let mut tally = SweepTally::default();
    for row in &due {
        let apply_op_kind = match RetryKind::from_str(&row.task_kind) {
            Some(RetryKind::ApplyOp {
                device_id,
                seq,
                replay,
            }) => Some((device_id, seq, replay)),
            _ => None,
        };

        if retire_expired_row(write_pool, materializer, row, apply_op_kind.is_some()).await? {
            continue;
        }

        if let Some((device_id, seq, replay)) = apply_op_kind {
            sweep_apply_op_row(
                read_pool,
                write_pool,
                materializer,
                row,
                (&device_id, seq, replay),
                &mut tally,
            )
            .await?;
            continue;
        }

        let Some(task) = task_from_row(row) else {
            // Unknown task_kind — drop the row so the table doesn't grow
            // unbounded with orphaned entries from a future version.
            tracing::warn!(
                block_id = %row.block_id,
                task_kind = %row.task_kind,
                "dropping retry row for unknown task_kind"
            );
            clear_entry(
                write_pool,
                &row.block_id,
                &row.task_kind,
                materializer.metrics(),
            )
            .await?;
            continue;
        };
        sweep_background_row(write_pool, materializer, row, task, &mut tally).await?;
    }
    Ok(SweepCounts {
        re_enqueued: tally.re_enqueued,
        advanced: due.len() - tally.stalled,
    })
}

/// What [`try_reenqueue_apply_op`] decided about a persisted ApplyOp
/// row. `Enqueued` is the normal path; the other two are permanent
/// dispositions the caller must retire the retry row for.
#[derive(Debug, PartialEq, Eq)]
enum ApplyOpSweepDisposition {
    /// The record was re-submitted on the foreground queue.
    Enqueued,
    /// The `op_log` row no longer exists (compacted away or corrupted) —
    /// there is nothing left to apply, ever.
    OpRowMissing,
    /// A later `purge_block` op targets the same block; re-applying this op
    /// out of order would resurrect user-destroyed data (the projections are
    /// `INSERT OR IGNORE` with no tombstone/purge check, and the engine
    /// recreates the node).
    SupersededByPurge,
    /// A later `purge_block` op targets an ANCESTOR of this block. A purge
    /// writes a single op_log row for the subtree ROOT; the descendant removal
    /// is a SQL cascade with NO per-descendant op_log rows, so the same-block
    /// [`Self::SupersededByPurge`] gate can never see it. Re-applying a persisted
    /// create/edit for a child of a purged subtree would resurrect an orphan
    /// under user-destroyed data (or fail the `parent_id` FK on every sweep
    /// forever). Ancestry is reconstructed from the append-only op_log, per hop:
    /// the latest `move_block`'s `new_parent_id` (strict LWW) if the block was
    /// ever moved, else the `create_block` `parent_id`, because the live
    /// `blocks` chain is already gone at sweep time and a create-only walk would
    /// mis-handle moved blocks in both directions.
    SupersededByAncestorPurge,
    /// A later `edit_block` op targets the same block; re-applying this (stale)
    /// op out of order would regress the block's content.
    /// `apply_edit_block_via_loro` splices `to_text` and projects the snapshot,
    /// overwriting the newer content in both engine and SQL.
    SupersededByEdit,
    /// A later op on the same block already wrote the SAME logical WRITE SLOT
    /// this op writes (see [`WriteSlot`]). Re-applying this stale op would
    /// regress the value the user observed, the property/tag/move analogue of
    /// [`Self::SupersededByEdit`]. `slot` names the slot family for the
    /// retirement log line.
    SupersededByNewerOp { slot: &'static str },
}

/// The logical WRITE SLOT a swept op targets: the unit of state that
/// re-applying the op would overwrite WHOLESALE.
///
/// Supersession is a statement about the SLOT, not about the op type or the
/// value written into it. A later `delete_block` does not supersede a stale
/// `edit_block` because the two write DIFFERENT slots (`deleted_at` vs content),
/// so the stale edit's content should still land; two `edit_block`s write
/// opposite CONTENT into one slot and either supersedes the other, as do
/// `set_property`/`delete_property` and `add_tag`/`remove_tag`.
///
/// The gate fires only when the later op writes the WHOLE of what the stale op
/// writes. That is why `create_block` is deliberately absent even though it also
/// establishes a tree position: its write set is
/// `{existence, type, content, position}`, a strict SUPERSET of a `move_block`'s
/// `{position}`, so a later move must NOT retire a stale create (the block would
/// then never exist at all).
#[derive(Debug, PartialEq, Eq)]
enum WriteSlot {
    /// `(block_id, key)`: one property's value. Written by BOTH `set_property`
    /// (to a value) and `delete_property` (to absent). The two are opposite
    /// VALUES into one slot, so a later op of EITHER type supersedes an earlier
    /// op of either type. The projection is an unguarded
    /// `UPDATE blocks SET {col} = ?` (reserved keys), a `blocks.space_id`
    /// page-group fan-out (`space`), or a `block_properties` UPSERT/DELETE, none
    /// of which compare `created_at`.
    Property { key: String },
    /// `(block_id, tag_id)`: one tag-membership bit. `block_tags` is a bare
    /// `(block_id, tag_id)` PRIMARY KEY with no `inherited` discriminator
    /// (migration 0061), so membership is a single boolean and `add_tag` /
    /// `remove_tag` write `true` / `false` into it. The descendant fan-out
    /// (`propagate_tag_to_descendants` / `remove_inherited_tag`) is a pure
    /// function of that bit plus the descendant set at apply time, so the later
    /// op's own fan-out already established the observed state.
    TagMembership { tag_id: String },
    /// `(block_id)`: the block's tree position (effective parent + sibling
    /// slot). Written ONLY by `move_block` here. `apply_move_block_via_loro`
    /// writes `parent_id` + `position` into the engine by per-key register LWW
    /// (LAST-APPLIED wins, NOT `created_at` LWW) and then reprojects the OLD and
    /// NEW sibling groups densely, so a stale re-apply regresses the ordering of
    /// both sibling groups. Everything in the move tail (the tombstoned-ancestor
    /// sweep and `recompute_subtree_inheritance`) is a function of the resulting
    /// position, so a later move fully determines all of it.
    TreePosition,
}

impl WriteSlot {
    /// Short slot-family name for the retirement log line.
    fn name(&self) -> &'static str {
        match self {
            WriteSlot::Property { .. } => "property",
            WriteSlot::TagMembership { .. } => "tag_membership",
            WriteSlot::TreePosition => "tree_position",
        }
    }

    /// Classify a swept record's write slot, or `None` when this op type has no
    /// slot the gate can decide.
    ///
    /// The match over [`OpType`] is EXHAUSTIVE with no catch-all arm, per the
    /// invariant on that enum (`agaric_store::op::OpType`): a new op type must
    /// force an explicit decision here rather than silently inheriting "no gate".
    /// An `op_type` string that does not parse (a forward-migrated log) is
    /// ungated: the op still re-applies.
    ///
    /// The slot KEY is parsed out of the record's own payload in Rust rather than
    /// in SQL so that a malformed/absent key degrades to `None` (no gate, op
    /// re-applies) instead of matching a SQL `NULL` against other rows' NULL keys.
    fn of(record: &agaric_store::op_log::OpRecord) -> Option<Self> {
        use agaric_store::op::OpType;
        use std::str::FromStr;

        let op_type = OpType::from_str(&record.op_type).ok()?;
        match op_type {
            OpType::SetProperty | OpType::DeleteProperty => Some(WriteSlot::Property {
                key: payload_string_field(&record.payload, "key")?,
            }),
            OpType::AddTag | OpType::RemoveTag => Some(WriteSlot::TagMembership {
                tag_id: payload_string_field(&record.payload, "tag_id")?,
            }),
            OpType::MoveBlock => Some(WriteSlot::TreePosition),
            // Deliberately NOT gated, each for a stated reason:
            //
            // * `CreateBlock`: its write set strictly CONTAINS a `move_block`'s
            //   (see the type docs). Retiring a create because the block was
            //   later moved would mean the block never exists.
            // * `EditBlock`: gated by its own `SupersededByEdit` arm.
            // * `PurgeBlock`: terminal, and the SUPERSEDER in the purge gates.
            // * `DeleteBlock` / `RestoreBlock`: `deleted_at` is not a per-block
            //   slot. Both cascade over a descendant cohort with NO
            //   per-descendant op_log rows, and `deleted_at` is a function of the
            //   converged tree rather than of any single op, so a same-block
            //   `created_at` comparison is not the right decision procedure.
            // * `AddAttachment` / `DeleteAttachment` / `RenameAttachment`: keyed
            //   by `attachment_id`, not `block_id` (`DeleteAttachment` carries no
            //   `block_id` at all), so they are outside this gate's
            //   `block_id`-scoped predicate.
            // * `AddPageAlias` / `RemovePageAlias`: no slot family models an
            //   alias yet, so a retried one re-applies.
            // * `SetPropertyDef` / `RenamePropertyKey` / `RewriteProperties` /
            //   `RenamePropertyOption`: keyed by space, not by block, and no slot
            //   family models a definition, so a retried one re-applies.
            OpType::CreateBlock
            | OpType::EditBlock
            | OpType::DeleteBlock
            | OpType::RestoreBlock
            | OpType::PurgeBlock
            | OpType::AddAttachment
            | OpType::DeleteAttachment
            | OpType::RenameAttachment
            | OpType::AddPageAlias
            | OpType::RemovePageAlias
            | OpType::SetPropertyDef
            | OpType::RenamePropertyKey
            | OpType::RewriteProperties
            | OpType::RenamePropertyOption => None,
        }
    }
}

/// Pull a top-level string field out of a serialized op payload.
///
/// `op_log.payload` stores the INNER payload struct only (the `op_type` serde
/// tag lives in its own column; see
/// `agaric_store::op_log::payload::serialize_inner_payload`), so the fields are
/// at the JSON root: `$.key`, `$.tag_id`. Returns `None` on a parse failure or a
/// missing/non-string field, which the caller treats as "no gate".
fn payload_string_field(payload: &str, field: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(payload)
        .ok()?
        .get(field)?
        .as_str()
        .map(str::to_owned)
}

/// Re-enqueue a previously-persisted [`MaterializeTask::ApplyOp`] failure onto
/// the foreground queue.
///
/// Steps:
///   1. Load the `OpRecord` from `op_log` by `(device_id, seq)`.
///   2. Gate on op-log supersession: if a later `purge_block` targets the same
///      block OR any ANCESTOR of it (purge cascades leave no per-descendant
///      op_log row), do NOT re-apply (out-of-order resurrection); and if the
///      swept op is an `edit_block` with a later `edit_block` on the same block,
///      do NOT re-apply (out-of-order content regression).
///   3. Gate on WRITE-SLOT supersession: if a later op wrote the same logical
///      slot ([`WriteSlot`]: property key, tag membership, tree position), do
///      NOT re-apply (out-of-order value regression).
///   4. Wrap in `Arc` and submit via
///      [`crate::materializer::Materializer::enqueue_foreground`], as a
///      [`MaterializeTask::ReplayApplyOp`] when `replay`.
///
/// A missing op_log row and a purge-/edit-superseded op are reported as
/// [`ApplyOpSweepDisposition`] values (permanent: the caller retires the row);
/// transient failures (enqueue / probe errors) propagate as `Err` so the row
/// survives for the next sweep.
///
/// # The "later than" order
///
/// Every gate asks the same question, *is there an op strictly later than the
/// swept one?*, so they must all ask it in the SAME total order: the canonical
/// `(created_at, seq, device_id)` one documented on
/// [`agaric_store::op_log::BlockEditScan`], used by `commands::history`,
/// `agaric_store::pagination::history` and every `reverse::*` prior-value scan.
/// It is TOTAL: `(device_id, seq)` is the `op_log` PRIMARY KEY and `device_id`
/// is a plain TEXT column (BINARY collation, migration 0079), so two distinct
/// rows never tie on all three, and the strict `>` excludes an op from
/// superseding itself.
///
/// A `(created_at, device_id, seq)` comparison is also total but ranks a
/// cross-device `created_at` collision in the OPPOSITE direction (device `aaa`
/// at `seq 100` vs `zzz` at `seq 5` in the same millisecond), so the sweep could
/// retire exactly the op the history and reverse layers regard as the winning
/// write, or re-apply a stale value over the winner. `created_at` is wall-clock
/// epoch-MILLISECONDS (`db::now_ms`, migration 0079), so a collision needs only
/// two ops in the same millisecond.
///
/// The order is plan-neutral: `idx_op_log_block_key_created` (migration 0098)
/// carries `(…, created_at, seq, device_id)`, so `EXPLAIN QUERY PLAN` is the
/// same as for the other form on all four gates (pinned by the `*_4402` tests).
///
/// `draft_recovery.rs` uses `(created_at ASC, device_id ASC, seq ASC)` to pick
/// the EARLIEST `create_block` for a block. That picks a deterministic chain
/// root among rows meant to be a unique `create_block`, not a last-writer-wins
/// answer, so it is not a competing LWW comparator.
async fn try_reenqueue_apply_op(
    read_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    device_id: &str,
    seq: i64,
    replay: bool,
) -> Result<ApplyOpSweepDisposition, AppError> {
    let record = sqlx::query_as!(
        agaric_store::op_log::OpRecord,
        "SELECT device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id \
         FROM op_log WHERE device_id = ? AND seq = ?",
        device_id,
        seq,
    )
    .fetch_optional(read_pool)
    .await?;
    let Some(record) = record else {
        return Ok(ApplyOpSweepDisposition::OpRowMissing);
    };

    // Out-of-order-sweep guard. The sweep re-applies minutes-to-hours after the
    // original failure, after later ops already applied. If a LATER
    // `purge_block` (canonical LWW order `created_at, seq, device_id`) targets
    // the same block, re-applying this op would re-insert the purged block in
    // SQL (`INSERT OR IGNORE`, no purge check) and recreate the node in the
    // engine. The op the user observed winning is the purge, so drop this one
    // (a purge is never superseded by itself: the comparison is strict).
    if let Some(block_id) = record.block_id.as_deref() {
        if purge_supersedes_op(read_pool, block_id, &record).await? {
            return Ok(ApplyOpSweepDisposition::SupersededByPurge);
        }
        if ancestor_purge_supersedes_op(read_pool, block_id, &record).await? {
            return Ok(ApplyOpSweepDisposition::SupersededByAncestorPurge);
        }
        if edit_supersedes_op(read_pool, block_id, &record).await? {
            return Ok(ApplyOpSweepDisposition::SupersededByEdit);
        }
        // The SLOT gate: the generalisation of the edit gate above to every op
        // type whose re-apply is an unguarded overwrite of a value a later op
        // already wrote. `set_property`, `delete_property`, `add_tag`,
        // `remove_tag` and `move_block` projections compare no `created_at`, so
        // an op that failed twice under WAL contention and was persisted here
        // would, up to an hour later, silently flip `todo_state` back, jump a
        // block to its old parent, or resurrect a removed tag, in BOTH the Loro
        // doc and SQL, and export the regression over sync (ApplyOp rows are
        // exempt from give-up retirement, so it retries until it lands).
        //
        // The predicate is the same strict total order as the purge/edit gates
        // (see `try_reenqueue_apply_op`).
        //
        // Retiring rather than applying-then-losing keeps the two projections in
        // lockstep: the op is never applied at all, so the gate can prevent
        // engine/SQL divergence and cannot introduce it.
        if let Some(slot) = WriteSlot::of(&record)
            && slot_write_supersedes_op(read_pool, block_id, &record, &slot).await?
        {
            return Ok(ApplyOpSweepDisposition::SupersededByNewerOp { slot: slot.name() });
        }
    }
    // A property op applies under the key its value lives under now, where a
    // later write supersedes it as one under its own key does.
    let (record, moved) = forwarded_property_op(read_pool, record).await?;
    if let (true, Some(block_id), Some(slot)) =
        (moved, record.block_id.as_deref(), WriteSlot::of(&record))
        && slot_write_supersedes_op(read_pool, block_id, &record, &slot).await?
    {
        return Ok(ApplyOpSweepDisposition::SupersededByNewerOp { slot: slot.name() });
    }

    // A replayed op comes back as one, so it keeps replay routing.
    let record = Arc::new(record);
    let task = if replay {
        MaterializeTask::ReplayApplyOp(record, None)
    } else {
        MaterializeTask::ApplyOp(record)
    };
    materializer.enqueue_foreground(task).await?;
    Ok(ApplyOpSweepDisposition::Enqueued)
}

/// `record` as it applies now, and whether that differs from what it logged.
/// A `set_property` or `delete_property` parked across a rename or merge of
/// its key would bring the old key back, and a select's value an option the
/// rename took away: the key and the values follow the space's log since the
/// op ([`crate::reverse::forward_property_key`]). The rename is not a gate:
/// retiring the op would leave the engine without the value. Any other op, and
/// a payload that does not parse, comes back as it is.
async fn forwarded_property_op(
    read_pool: &SqlitePool,
    mut record: agaric_store::op_log::OpRecord,
) -> Result<(agaric_store::op_log::OpRecord, bool), AppError> {
    use agaric_store::op::{DeletePropertyPayload, PropertyList, SetPropertyPayload};
    let after = (record.created_at, record.seq, record.device_id.as_str());
    let forwarded = match record.op_type.as_str() {
        "set_property" => {
            let Ok(mut p) = serde_json::from_str::<SetPropertyPayload>(&record.payload) else {
                return Ok((record, false));
            };
            let logged = p.clone();
            let block_id = p.block_id.clone();
            let list_items = p.value_list.iter_mut().flat_map(PropertyList::texts_mut);
            let mut values: Vec<&mut String> = p.value_text.iter_mut().chain(list_items).collect();
            let mut conn = read_pool.acquire().await?;
            p.key = crate::reverse::forward_property_key(
                &mut conn,
                block_id.as_str(),
                &logged.key,
                &mut values,
                after,
            )
            .await?;
            (p != logged)
                .then(|| serde_json::to_string(&p))
                .transpose()?
        }
        "delete_property" => {
            let Ok(mut p) = serde_json::from_str::<DeletePropertyPayload>(&record.payload) else {
                return Ok((record, false));
            };
            let mut conn = read_pool.acquire().await?;
            let key = crate::reverse::forward_property_key(
                &mut conn,
                p.block_id.as_str(),
                &p.key,
                &mut [],
                after,
            )
            .await?;
            let moved = key != p.key;
            p.key = key;
            moved.then(|| serde_json::to_string(&p)).transpose()?
        }
        _ => None,
    };
    let moved = forwarded.is_some();
    if let Some(payload) = forwarded {
        record.payload = payload;
    }
    Ok((record, moved))
}

/// Drain the due backlog in one tick; one 64-row batch per 60 s tick
/// left an import's shed rows stale for hours.
///
/// Continue only while a pass advanced a full batch: a shorter pass left a
/// row (shed, or `Err`) on its original `next_attempt_at`, and `fetch_due`
/// would hand that row straight back. `MAX_SWEEPS_PER_TICK` bounds one
/// tick's wall clock.
///
/// Draining until a pass sheds fills the background channel, so a live
/// edit's cache task that arrives mid-drain is shed and retried a minute
/// later; accepted over leaving headroom, since the drain is what ends the
/// staleness for every other block.
// The retry sweeper is the documented worst-case path (a stuck retry
// row, the 1-hour cache-staleness ceiling) — yet it had no span. One span
// per tick, over the whole drain. `skip_all`: pools + the
// Materializer handle carry no PII but are not useful in a log line either.
#[instrument(name = "materializer.sweep", skip_all, err)]
async fn sweep_until_no_progress(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
) -> Result<usize, AppError> {
    const MAX_SWEEPS_PER_TICK: usize = 512;
    let mut total = 0usize;
    for _ in 0..MAX_SWEEPS_PER_TICK {
        let counts = sweep_once_counted(read_pool, write_pool, materializer).await?;
        total += counts.re_enqueued;
        if counts.advanced < SWEEP_BATCH_LIMIT as usize {
            break;
        }
    }
    if total > 0 {
        tracing::info!(re_enqueued = total, "materializer retry queue sweep");
    }
    Ok(total)
}

/// Spawn a long-lived task that drains the retry queue every 60 seconds
/// (`sweep_until_no_progress`) and exits when `shutdown_flag` is set.
///
/// I-Materializer-1: takes both pools so `sweep_until_no_progress` can route SELECTs
/// to the reader pool and DELETEs to the writer pool, mirroring the
/// `cache::*_split` helpers used elsewhere in the materializer.
///
/// # Shutdown-flag coordination
///
/// `shutdown_flag` is never set to `true` anywhere in the tree — the sweeper
/// relies on process exit to stop (the dead managed-state
/// newtype that once wrapped it). This is safe in practice because after
/// `Materializer::shutdown()` the sweeper's `try_enqueue_background` calls
/// short-circuit on the materializer's own shutdown flag and log a `warn!` for
/// any row they attempt to re-enqueue. Convergence requires a restart; the
/// dormant `shutdown_flag` parameter is retained only to keep this signature
/// stable for a future graceful-shutdown path.
pub fn spawn_sweeper(
    read_pool: SqlitePool,
    write_pool: SqlitePool,
    materializer: crate::materializer::Materializer,
    shutdown_flag: std::sync::Arc<std::sync::atomic::AtomicBool>,
) {
    // Fire-and-forget: the sweeper runs for the app's lifetime. We intentionally
    // discard the JoinHandle — the task stops when `shutdown_flag` flips.
    let _handle = materializer.runtime.clone().spawn(async move {
        // First pass at boot to drain entries left by a previous session.
        if let Err(e) = sweep_tick(&read_pool, &write_pool, &materializer).await {
            tracing::warn!(error = %e, "boot-time retry queue sweep failed");
        }
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        // skip immediate first tick
        interval.tick().await;
        loop {
            interval.tick().await;
            if shutdown_flag.load(std::sync::atomic::Ordering::Acquire) {
                break;
            }
            if let Err(e) = sweep_tick(&read_pool, &write_pool, &materializer).await {
                tracing::warn!(error = %e, "periodic retry queue sweep failed");
            }
        }
    });
}

/// One tick of [`spawn_sweeper`], boot's included: recount the pending-retry
/// gauge, then drain what is due.
///
/// The recount comes first because `clear_on_success` skips its DELETE
/// while the gauge reads 0, and the gauge misses every row it was not told
/// of: the rows a previous session left, and the rows a transaction seeded
/// without a fan-out to count them (an inbound sync killed, or failed, after
/// its projection committed). Swept under a gauge that misses them, their
/// re-runs would succeed and leave the rows for every later tick. A failed
/// count leaves the gauge as it was.
async fn sweep_tick(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
) -> Result<usize, AppError> {
    if let Ok(count) = pending_count(read_pool).await {
        materializer.metrics().seed_pending_retry_rows(count);
    }
    sweep_until_no_progress(read_pool, write_pool, materializer).await
}

/// True when a LATER `purge_block` targets this op's own block under
/// the strict LWW order.
async fn purge_supersedes_op(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
) -> Result<bool, AppError> {
    // Runtime query() (not the macro) keeps this purge gate
    // adjacent to the edit-gate twin below; both share the LWW predicate.
    // dynamic-sql: parameterized EXISTS; all values bound, no interpolation.
    let superseded: i64 = sqlx::query_scalar(
        "SELECT EXISTS( \
             SELECT 1 FROM op_log p \
             WHERE p.op_type = 'purge_block' \
               AND p.block_id = ?1 \
               AND (p.created_at > ?2 \
                    OR (p.created_at = ?2 \
                        AND (p.seq > ?3 \
                             OR (p.seq = ?3 AND p.device_id > ?4)))) \
         )",
    )
    .bind(block_id)
    .bind(record.created_at)
    .bind(record.seq)
    .bind(&record.device_id)
    .fetch_one(read_pool)
    .await?;
    Ok(superseded != 0)
}

/// True when a LATER `purge_block` targeted an ANCESTOR of this op's
/// block, whose cascade removed it with no op_log row of its own.
async fn ancestor_purge_supersedes_op(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
) -> Result<bool, AppError> {
    // Ancestor-purge cascade gate. `purge_block` writes a SINGLE
    // op_log row targeting the subtree ROOT; descendant removal is a SQL
    // cascade with NO per-descendant op_log rows. So the same-block purge
    // gate above (`p.block_id = record.block_id`) MISSES the case where an
    // ANCESTOR of this block was purged — this block was physically deleted
    // by that cascade with no op targeting it directly. Re-applying a
    // persisted create/edit for such a child would resurrect an orphan
    // under a user-destroyed subtree (`INSERT OR IGNORE`, no purge check),
    // or fail the `parent_id` FK on every sweep forever.
    //
    // The ancestor chain is ALREADY gone from `blocks` at sweep time (that
    // is the whole point of a purge), so we cannot walk the live `blocks`
    // parent_id chain. Instead we reconstruct the lineage from the
    // append-only op_log. A block's EFFECTIVE parent is NOT necessarily its
    // create-op `parent_id`: a later `move_block` reparents it (payload
    // `new_parent_id`), so a create-only walk would (a) MISS the real
    // ancestor chain of a block moved INTO a later-purged subtree
    // (wrong re-apply → orphan resurrection) and — worse — (b) wrongly
    // retire the record for a block moved OUT of a later-purged subtree
    // (its create parent was purged but the block lives elsewhere and the
    // op SHOULD re-apply). Per hop the effective parent is therefore:
    // the `new_parent_id` of the LATEST `move_block` op for that block
    // (strict LWW order `created_at, seq, device_id` — same total order as
    // the purge predicate below), else the create op's `parent_id`. The
    // CASE/EXISTS split (not COALESCE) is load-bearing: a move to ROOT
    // carries `new_parent_id = null`, which must TERMINATE the chain, not
    // fall back to the stale create parent. We retire the record iff a
    // LATER `purge_block` (the SAME strict LWW predicate as the same-block
    // gate) targets ANY enumerated ancestor.
    //
    // Why this cannot retire a record that should legitimately re-apply:
    // the ancestor set is derived ONLY from THIS block's own effective
    // (move-aware) lineage, so an UNRELATED later purge of a different
    // subtree is never matched (its target is not in the set), and a
    // create whose parent still exists (no ancestor purged) yields an
    // empty EXISTS. The `depth < 100` bound (AGENTS.md invariant #9) +
    // `UNION` dedup guard a corrupted / cyclic parent_id chain (each
    // recursive step emits exactly one row, so the walk is <= 101 rows).
    // If this block's create op was compacted away (and it has no move
    // op), the seed's effective parent is NULL and we conservatively do
    // NOT retire.
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    // dynamic-sql: recursive ancestry CTE + parameterized EXISTS; all values bound, no interpolation.
    let superseded_by_ancestor_purge: i64 = sqlx::query_scalar(
        "WITH RECURSIVE ancestors(id, depth) AS ( \
             SELECT CASE WHEN EXISTS( \
                         SELECT 1 FROM op_log m \
                          WHERE m.op_type = 'move_block' AND m.block_id = ?1) \
                    THEN (SELECT json_extract(m.payload, '$.new_parent_id') \
                            FROM op_log m \
                           WHERE m.op_type = 'move_block' AND m.block_id = ?1 \
                           ORDER BY m.created_at DESC, m.seq DESC, m.device_id DESC \
                           LIMIT 1) \
                    ELSE (SELECT json_extract(c.payload, '$.parent_id') \
                            FROM op_log c \
                           WHERE c.op_type = 'create_block' AND c.block_id = ?1 \
                           LIMIT 1) \
                    END, 0 \
             UNION \
             SELECT CASE WHEN EXISTS( \
                         SELECT 1 FROM op_log m \
                          WHERE m.op_type = 'move_block' AND m.block_id = a.id) \
                    THEN (SELECT json_extract(m.payload, '$.new_parent_id') \
                            FROM op_log m \
                           WHERE m.op_type = 'move_block' AND m.block_id = a.id \
                           ORDER BY m.created_at DESC, m.seq DESC, m.device_id DESC \
                           LIMIT 1) \
                    ELSE (SELECT json_extract(c.payload, '$.parent_id') \
                            FROM op_log c \
                           WHERE c.op_type = 'create_block' AND c.block_id = a.id \
                           LIMIT 1) \
                    END, a.depth + 1 \
               FROM ancestors a \
              WHERE a.id IS NOT NULL AND a.depth < 100 \
         ) \
         SELECT EXISTS( \
             SELECT 1 FROM op_log p \
             JOIN ancestors anc ON p.block_id = anc.id \
             WHERE p.op_type = 'purge_block' \
               AND (p.created_at > ?2 \
                    OR (p.created_at = ?2 \
                        AND (p.seq > ?3 \
                             OR (p.seq = ?3 AND p.device_id > ?4)))) \
         )",
    )
    .bind(block_id)
    .bind(record.created_at)
    .bind(record.seq)
    .bind(&record.device_id)
    .fetch_one(read_pool)
    .await?;
    Ok(superseded_by_ancestor_purge != 0)
}

/// True when this op is an `edit_block` that a LATER `edit_block` on the
/// same block already superseded.
async fn edit_supersedes_op(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
) -> Result<bool, AppError> {
    // The edit half of the out-of-order-sweep gates. When the op being swept is
    // itself an `edit_block`, a LATER `edit_block` on the same block (same strict
    // LWW order:
    // `created_at, seq, device_id`) already won — its content is what the
    // user observed. `apply_edit_block_via_loro` splices `to_text` and
    // projects the snapshot, so re-applying this stale edit now would
    // regress the newer content in both engine and SQL. Drop it. The
    // strict "later than" comparison excludes the op from gating itself
    // (an edit is never superseded by itself), exactly as the purge gate
    // does. Scoped to `op_type = 'edit_block'` on BOTH sides: only a
    // stale edit can be content-regressed by a newer edit, and only a
    // newer edit (not e.g. a delete/restore, whose soft-delete interplay
    // this gate does not model) supersedes here.
    if record.op_type == "edit_block" {
        // Mirrors the purge gate above.
        // dynamic-sql: parameterized EXISTS; all values bound, no interpolation.
        let superseded_by_edit: i64 = sqlx::query_scalar(
            "SELECT EXISTS( \
                 SELECT 1 FROM op_log e \
                 WHERE e.op_type = 'edit_block' \
                   AND e.block_id = ?1 \
                   AND (e.created_at > ?2 \
                        OR (e.created_at = ?2 \
                            AND (e.seq > ?3 \
                                 OR (e.seq = ?3 AND e.device_id > ?4)))) \
             )",
        )
        .bind(block_id)
        .bind(record.created_at)
        .bind(record.seq)
        .bind(&record.device_id)
        .fetch_one(read_pool)
        .await?;
        return Ok(superseded_by_edit != 0);
    }
    Ok(false)
}

/// True when a LATER op already wrote the same logical slot this op
/// writes, so re-applying it would regress a newer value.
async fn slot_write_supersedes_op(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
    slot: &WriteSlot,
) -> Result<bool, AppError> {
    // One compile-checked `query_scalar!` per slot family rather than a
    // runtime `query()` over a match-selected string. The three sibling
    // gates above are runtime queries because their predicates reuse
    // NUMBERED parameters (`?1`…`?4`, and `?1` six times in the
    // ancestry CTE), which the macro form cannot express; this gate has
    // no such need — repeating the bind for each reuse of `created_at`
    // and `device_id` keeps it inside the macro, so the SQL is verified
    // against the schema at compile time and needs no
    // `dynamic-sql-baseline` slack.
    match slot {
        WriteSlot::Property { key } => {
            property_slot_superseded(read_pool, block_id, record, key.as_str()).await
        }
        WriteSlot::TagMembership { tag_id } => {
            tag_slot_superseded(read_pool, block_id, record, tag_id.as_str()).await
        }
        WriteSlot::TreePosition => tree_position_slot_superseded(read_pool, block_id, record).await,
    }
}

/// Slot gate for `set_property` / `delete_property`.
async fn property_slot_superseded(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
    key: &str,
) -> Result<bool, AppError> {
    // The `json_extract(payload, '$.key')` expression and the
    // `op_type IN ('set_property','delete_property')` filter are
    // byte-identical to the partial expression index
    // `idx_op_log_block_key_created` (migration 0098), so this is an
    // equality seek on (block_id, key), not a scan.
    let (created_at, seq, dev) = (record.created_at, record.seq, record.device_id.as_str());
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS(
                             SELECT 1 FROM op_log
                             WHERE op_type IN ('set_property', 'delete_property')
                               AND block_id = ?
                               AND json_extract(payload, '$.key') = ?
                               AND (created_at > ?
                                    OR (created_at = ?
                                        AND (seq > ?
                                             OR (seq = ? AND device_id > ?))))
                           ) AS "e!: i64""#,
        block_id,
        key,
        created_at,
        created_at,
        seq,
        seq,
        dev,
    )
    .fetch_one(read_pool)
    .await?
        != 0)
}

/// Slot gate for `add_tag` / `remove_tag`.
async fn tag_slot_superseded(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
    tag_id: &str,
) -> Result<bool, AppError> {
    let (created_at, seq, dev) = (record.created_at, record.seq, record.device_id.as_str());
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS(
                             SELECT 1 FROM op_log
                             WHERE op_type IN ('add_tag', 'remove_tag')
                               AND block_id = ?
                               AND json_extract(payload, '$.tag_id') = ?
                               AND (created_at > ?
                                    OR (created_at = ?
                                        AND (seq > ?
                                             OR (seq = ? AND device_id > ?))))
                           ) AS "e!: i64""#,
        block_id,
        tag_id,
        created_at,
        created_at,
        seq,
        seq,
        dev,
    )
    .fetch_one(read_pool)
    .await?
        != 0)
}

/// Slot gate for `move_block`.
async fn tree_position_slot_superseded(
    read_pool: &SqlitePool,
    block_id: &str,
    record: &agaric_store::op_log::OpRecord,
) -> Result<bool, AppError> {
    let (created_at, seq, dev) = (record.created_at, record.seq, record.device_id.as_str());
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS(
                         SELECT 1 FROM op_log
                         WHERE op_type = 'move_block'
                           AND block_id = ?
                           AND (created_at > ?
                                OR (created_at = ?
                                    AND (seq > ?
                                         OR (seq = ? AND device_id > ?))))
                       ) AS "e!: i64""#,
        block_id,
        created_at,
        created_at,
        seq,
        seq,
        dev,
    )
    .fetch_one(read_pool)
    .await?
        != 0)
}

/// Per-sweep tallies. A struct rather than two `usize` locals threaded through
/// the row handlers, where a positional swap would compile and silently invert
/// what the sweep reports.
#[derive(Default)]
struct SweepTally {
    re_enqueued: usize,
    stalled: usize,
}

/// Retires a row that crossed the give-up thresholds. Returns `true` when the
/// row was cleared and the sweep must move on to the next one. Persisted
/// `ApplyOp` rows are exempt: the crossing is warned about, not acted on.
async fn retire_expired_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
    is_apply_op: bool,
) -> Result<bool, AppError> {
    // Give-up before any further work.
    //
    // ApplyOp rows are exempt. A persisted ApplyOp is a
    // CORRECTNESS hole — the apply cursor's MAX-semantics advance has
    // already leapt past the dropped op's seq, so the boot replay
    // (`seq > cursor`) can never re-cover it; this retry row is the ONLY
    // remaining record that the op was never materialized. Auto-retiring
    // it (10 attempts / 7 days) would leave the op permanently
    // unmaterialized with no recovery net. The row stays on the capped
    // 1-hour backoff schedule until durable success (`clear_on_success`)
    // or an explicit retirement below (op row compacted away /
    // superseded by a later purge). The threshold crossing is still
    // logged so a permanently-failing apply stays operator-visible.
    if let Some(reason) = give_up_reason(row) {
        if !is_apply_op {
            tracing::warn!(
                block_id = %row.block_id,
                task_kind = %row.task_kind,
                attempts = row.attempts,
                created_at = %row.created_at,
                give_up_reason = reason,
                "retry queue give-up — task permanently dropped"
            );
            materializer
                .metrics()
                .retry_queue_giveup_total
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            clear_entry(
                write_pool,
                &row.block_id,
                &row.task_kind,
                materializer.metrics(),
            )
            .await?;
            return Ok(true);
        }
        tracing::warn!(
            block_id = %row.block_id,
            task_kind = %row.task_kind,
            attempts = row.attempts,
            created_at = %row.created_at,
            give_up_reason = reason,
            "persisted ApplyOp exceeds the give-up thresholds but is kept — \
             apply ops are correctness, not cache freshness (#621); it stays \
             on the capped backoff until it applies durably"
        );
    }
    Ok(false)
}

/// Re-enqueues one persisted `ApplyOp` retry row onto the FOREGROUND queue, or
/// retires it when a later op has made it moot.
async fn sweep_apply_op_row(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
    (device_id, seq, replay): (&str, i64, bool),
    tally: &mut SweepTally,
) -> Result<(), AppError> {
    // ApplyOp rows are dispatched to the foreground
    // queue (matching the original task's routing). They need a
    // separate path because (a) `task_from_row` cannot reconstruct
    // them from the row alone — the `OpRecord` must be re-loaded
    // from `op_log` — and (b) `try_enqueue_background` would route
    // to the wrong consumer.
    match try_reenqueue_apply_op(read_pool, materializer, device_id, seq, replay).await {
        Ok(ApplyOpSweepDisposition::Enqueued) => {
            // Lease (do NOT clear) on successful
            // enqueue. The row stays so a subsequent failure's
            // `record_failure` UPSERT finds it and increments
            // `attempts` (preserving `created_at`); the consumer
            // clears it via `clear_on_success` only on durable
            // success. The lease prevents the same in-flight op
            // being swept twice before it resolves.
            // Foreground-routed rows are never shed, so this
            // lease is always on the failure ladder.
            lease_entry(
                write_pool,
                &row.block_id,
                &row.task_kind,
                row.attempts,
                BackoffClass::Failure,
            )
            .await?;
            tally.re_enqueued += 1;
        }
        Ok(ApplyOpSweepDisposition::OpRowMissing) => {
            retire_missing_op_row(write_pool, materializer, row).await?
        }
        Ok(ApplyOpSweepDisposition::SupersededByPurge) => {
            retire_purge_superseded_row(write_pool, materializer, row).await?
        }
        Ok(ApplyOpSweepDisposition::SupersededByAncestorPurge) => {
            retire_ancestor_purge_superseded_row(write_pool, materializer, row).await?
        }
        Ok(ApplyOpSweepDisposition::SupersededByEdit) => {
            retire_edit_superseded_row(write_pool, materializer, row).await?
        }
        Ok(ApplyOpSweepDisposition::SupersededByNewerOp { slot }) => {
            retire_slot_superseded_row(write_pool, materializer, row, slot).await?
        }
        Err(e) => {
            tracing::warn!(
                block_id = %row.block_id,
                task_kind = %row.task_kind,
                error = %e,
                "failed to re-enqueue  ApplyOp row — will try again next sweep"
            );
            tally.stalled += 1;
        }
    }
    Ok(())
}

/// Re-enqueues one non-`ApplyOp` retry row onto the background queue.
async fn sweep_background_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
    task: MaterializeTask,
    tally: &mut SweepTally,
) -> Result<(), AppError> {
    match materializer.try_enqueue_background(task) {
        Ok(crate::materializer::BackgroundEnqueueOutcome::Enqueued) => {
            // Lease (do NOT clear) the row on successful
            // enqueue. Pre-clearing here meant a task that then
            // FAILED on its re-run hit `record_failure`'s INSERT
            // branch every cycle — `attempts` never accumulated and
            // `created_at` never aged, so `give_up_reason` could
            // NEVER fire and a permanently-failing task looped
            // forever. Keeping the row present
            // means a subsequent failure UPSERTs it (attempts += 1,
            // created_at preserved); the consumer clears it via
            // `clear_on_success` only after the re-run succeeds
            // durably. The lease bumps `next_attempt_at` forward so
            // the same in-flight task is not swept twice before it
            // resolves.
            lease_entry(
                write_pool,
                &row.block_id,
                &row.task_kind,
                row.attempts,
                BackoffClass::of(row.last_error.as_deref()),
            )
            .await?;
            tally.re_enqueued += 1;
        }
        Ok(crate::materializer::BackgroundEnqueueOutcome::Shed) => {
            // The queue was full — the task never dispatched, so
            // this is NOT a re-enqueue: do not count it and, crucially,
            // do NOT `lease_entry`. The shed path has already spawned a
            // `record_failure` UPSERT that reschedules the row with the
            // escalated backoff (and the `SHED_LAST_ERROR` marker);
            // leasing here with this sweep's STALE `row.attempts`
            // snapshot raced that UPSERT and could REWIND
            // `next_attempt_at` below the escalated value, re-sweeping
            // the row into the still-saturated queue early.
            tracing::debug!(
                block_id = %row.block_id,
                task_kind = %row.task_kind,
                "retry row shed at re-enqueue (background queue full) — \
                 rescheduled by the shed path's record_failure (#2541)"
            );
            tally.stalled += 1;
        }
        Err(e) => {
            tracing::warn!(
                block_id = %row.block_id,
                task_kind = %row.task_kind,
                error = %e,
                "failed to re-enqueue retry row — will try again next sweep"
            );
            tally.stalled += 1;
        }
    }
    Ok(())
}

/// The op_log row is gone, so the persisted ApplyOp can never apply.
async fn retire_missing_op_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
) -> Result<(), AppError> {
    // Permanent — the op_log row is gone (compacted
    // away or corrupted), so there is nothing left to apply.
    // Retire the row instead of erroring every sweep forever.
    tracing::error!(
        block_id = %row.block_id,
        task_kind = %row.task_kind,
        "retiring persisted ApplyOp row: its op_log row no longer \
         exists (compacted or corrupted) — the op is permanently \
         unmaterialized (#621)"
    );
    materializer
        .metrics()
        .retry_queue_giveup_total
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    clear_entry(
        write_pool,
        &row.block_id,
        &row.task_kind,
        materializer.metrics(),
    )
    .await?;
    Ok(())
}

/// A later `purge_block` on the same block makes this op moot.
async fn retire_purge_superseded_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
) -> Result<(), AppError> {
    // A later purge_block targets the same block. The
    // sweep runs minutes-to-hours after the original failure,
    // so re-applying now (projections are INSERT OR IGNORE
    // with no tombstone check, and the engine recreates the
    // node) would RESURRECT user-destroyed data. The purge
    // makes this op's effect moot — retire the row.
    tracing::info!(
        block_id = %row.block_id,
        task_kind = %row.task_kind,
        "retiring persisted ApplyOp row: a later purge_block \
         supersedes it — re-applying would resurrect a purged \
         block (#621)"
    );
    clear_entry(
        write_pool,
        &row.block_id,
        &row.task_kind,
        materializer.metrics(),
    )
    .await?;
    Ok(())
}

/// A later `purge_block` on an ANCESTOR makes this op moot.
async fn retire_ancestor_purge_superseded_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
) -> Result<(), AppError> {
    // A later purge_block targeted an ANCESTOR of this
    // block. The purge cascade physically deleted this block's
    // subtree with no per-descendant op_log row, so the
    // same-block purge gate could not see it. Re-applying this
    // persisted create/edit would resurrect an orphan under a
    // user-destroyed subtree (or fail the parent_id FK on every
    // sweep forever). The purge makes this op's effect moot —
    // retire the row.
    tracing::info!(
        block_id = %row.block_id,
        task_kind = %row.task_kind,
        "retiring persisted ApplyOp row: a later purge_block on \
         an ANCESTOR supersedes it — re-applying would resurrect \
         an orphan under a purged subtree (#2212)"
    );
    clear_entry(
        write_pool,
        &row.block_id,
        &row.task_kind,
        materializer.metrics(),
    )
    .await?;
    Ok(())
}

/// A later `edit_block` on the same block makes this op moot.
async fn retire_edit_superseded_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
) -> Result<(), AppError> {
    // A later edit_block on the same block already won
    // under strict LWW. Re-applying this stale edit now
    // (`apply_edit_block_via_loro` splices `to_text` and
    // projects the snapshot) would regress the newer content
    // in both engine and SQL. The newer edit makes this op's
    // effect moot — retire the row.
    tracing::info!(
        block_id = %row.block_id,
        task_kind = %row.task_kind,
        "retiring persisted ApplyOp row: a later edit_block \
         supersedes it — re-applying would regress newer \
         content (#850)"
    );
    clear_entry(
        write_pool,
        &row.block_id,
        &row.task_kind,
        materializer.metrics(),
    )
    .await?;
    Ok(())
}

/// A later op wrote the same logical slot, so this one is moot.
async fn retire_slot_superseded_row(
    write_pool: &SqlitePool,
    materializer: &crate::materializer::Materializer,
    row: &DueRow,
    slot: &'static str,
) -> Result<(), AppError> {
    // A later op on the same block already wrote the
    // same logical slot (property key / tag membership / tree
    // position) under strict LWW. The projections for those op
    // types are unguarded writes with no `created_at`
    // comparison, so re-applying this stale op hours later
    // would flip the user's value back in BOTH the engine and
    // SQL and export the regression over sync. The newer op
    // makes this op's effect moot — retire the row.
    tracing::info!(
        block_id = %row.block_id,
        task_kind = %row.task_kind,
        slot,
        "retiring persisted ApplyOp row: a later op wrote the same \
         logical slot — re-applying would regress a newer value (#3294)"
    );
    clear_entry(
        write_pool,
        &row.block_id,
        &row.task_kind,
        materializer.metrics(),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use agaric_store::test_support::init_pool;
    use tempfile::TempDir;

    /// A fresh, isolated `QueueMetrics` for unit tests that call the
    /// metrics-threaded retry-queue fns directly (`record_failure`,
    /// `clear_entry`, `clear_on_success`). Each call gets its own instance so
    /// the pending-retry gauge starts at 0 and is not shared across tests.
    fn test_metrics() -> super::super::metrics::QueueMetrics {
        super::super::metrics::QueueMetrics::default()
    }

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    #[test]
    fn backoff_schedule_escalates_then_caps() {
        use BackoffClass::Failure;
        assert_eq!(backoff_delay_for(1, Failure), chrono::Duration::minutes(1));
        assert_eq!(backoff_delay_for(2, Failure), chrono::Duration::minutes(5));
        assert_eq!(backoff_delay_for(3, Failure), chrono::Duration::minutes(30));
        assert_eq!(backoff_delay_for(4, Failure), chrono::Duration::hours(1));
        assert_eq!(backoff_delay_for(10, Failure), chrono::Duration::hours(1));
        // 0 or negative treated as first attempt
        assert_eq!(backoff_delay_for(0, Failure), chrono::Duration::minutes(1));
    }

    /// A row persisted by a SHED never ran, so it gets its own short
    /// ladder — same 1-minute first rung (the sweeper's tick, below which a
    /// shorter delay buys nothing), bounded escalation to a 5-minute cap so a
    /// permanently saturated queue cannot spin, and never the failure
    /// ladder's 30-minute / 1-hour rungs.
    #[test]
    fn shed_backoff_schedule_is_short_and_capped_4208() {
        use BackoffClass::{Failure, Shed};
        assert_eq!(backoff_delay_for(1, Shed), chrono::Duration::minutes(1));
        assert_eq!(backoff_delay_for(2, Shed), chrono::Duration::minutes(2));
        assert_eq!(backoff_delay_for(3, Shed), chrono::Duration::minutes(3));
        assert_eq!(backoff_delay_for(4, Shed), chrono::Duration::minutes(5));
        assert_eq!(backoff_delay_for(50, Shed), chrono::Duration::minutes(5));
        // Escalates (no spin) but never as far as the failure ladder.
        for attempts in 2..=50 {
            assert!(
                backoff_delay_for(attempts, Shed) < backoff_delay_for(attempts, Failure),
                "attempts {attempts}: shed delay {} must stay under the failure \
                 delay {}",
                backoff_delay_for(attempts, Shed),
                backoff_delay_for(attempts, Failure),
            );
        }
    }

    /// The ladder is selected by the `SHED_LAST_ERROR` marker alone —
    /// every other `last_error` (including the other seed markers and a
    /// never-persisted `None`) stays on the failure ladder.
    #[test]
    fn backoff_class_reads_only_the_shed_marker_4208() {
        assert_eq!(BackoffClass::of(Some(SHED_LAST_ERROR)), BackoffClass::Shed);
        assert_eq!(BackoffClass::of(Some("boom")), BackoffClass::Failure);
        assert_eq!(
            BackoffClass::of(Some(SEED_OBLIGATION_LAST_ERROR)),
            BackoffClass::Failure
        );
        assert_eq!(BackoffClass::of(None), BackoffClass::Failure);
    }

    #[test]
    fn from_task_matches_per_block_and_global_retryable_tasks() {
        // --- Per-block tasks: real block_id flows through ---
        let t = MaterializeTask::UpdateFtsBlock {
            block_id: "B1".into(),
        };
        assert!(matches!(
            RetryKind::from_task(&t),
            Some((RetryKind::UpdateFtsBlock, ref id)) if id == "B1"
        ));

        let t = MaterializeTask::ReindexBlockLinks {
            block_id: "B2".into(),
        };
        assert!(matches!(
            RetryKind::from_task(&t),
            Some((RetryKind::ReindexBlockLinks, ref id)) if id == "B2"
        ));

        let t = MaterializeTask::ReindexBlockTagRefs {
            block_id: "B3".into(),
        };
        assert!(matches!(
            RetryKind::from_task(&t),
            Some((RetryKind::ReindexBlockTagRefs, ref id)) if id == "B3"
        ));

        // --- Global cache rebuilds: sentinel block_id ---
        for (task, expected_kind) in [
            (
                MaterializeTask::RebuildTagsCache,
                RetryKind::RebuildTagsCache,
            ),
            (
                MaterializeTask::RebuildPagesCache,
                RetryKind::RebuildPagesCache,
            ),
            (
                MaterializeTask::RebuildAgendaCache,
                RetryKind::RebuildAgendaCache,
            ),
            (
                MaterializeTask::RebuildProjectedAgendaCache,
                RetryKind::RebuildProjectedAgendaCache,
            ),
            (
                MaterializeTask::RebuildTagInheritanceCache,
                RetryKind::RebuildTagInheritanceCache,
            ),
            (MaterializeTask::RebuildPageIds, RetryKind::RebuildPageIds),
            (
                MaterializeTask::RebuildBlockTagRefsCache,
                RetryKind::RebuildBlockTagRefsCache,
            ),
        ] {
            let extracted = RetryKind::from_task(&task);
            assert!(
                matches!(
                    &extracted,
                    Some((kind, id)) if *kind == expected_kind && id == GLOBAL_TASK_SENTINEL
                ),
                "global task {task:?} must extract as ({expected_kind:?}, '__GLOBAL__'); got {extracted:?}"
            );
        }

        // --- Truly non-retryable tasks ---
        let t = MaterializeTask::RebuildFtsIndex;
        assert!(
            RetryKind::from_task(&t).is_none(),
            "RebuildFtsIndex is non-retryable (handled by other code paths)"
        );
        let t = MaterializeTask::FtsOptimize;
        assert!(RetryKind::from_task(&t).is_none());
    }

    #[test]
    fn retry_kind_reindex_block_tag_refs_roundtrip() {
        let kind = RetryKind::ReindexBlockTagRefs;
        assert_eq!(kind.task_kind_str(), "ReindexBlockTagRefs");
        assert_eq!(
            RetryKind::from_str("ReindexBlockTagRefs"),
            Some(kind.clone())
        );
        let task = kind.to_task("BLK_RTR".into()).unwrap();
        assert!(matches!(
            task,
            MaterializeTask::ReindexBlockTagRefs { ref block_id } if block_id.as_ref() == "BLK_RTR"
        ));
    }

    /// Round-trip a foreground apply-op failure through
    /// `from_task` → row → `from_str`, asserting the composite-key
    /// packing into `task_kind` is reversible.
    #[test]
    fn retry_kind_apply_op_roundtrip() {
        use agaric_store::op_log::OpRecord;
        let record = OpRecord {
            device_id: "dev-mat-A".into(),
            seq: 42,
            parent_seqs: None,
            hash: "deadbeef".into(),
            op_type: "create_block".into(),
            payload: "{}".into(),
            created_at: 1_736_942_400_000,
            block_id: None,
        };
        let record = Arc::new(record);
        // A replayed op keeps its own spelling, so the sweep brings it
        // back as one.
        for (task, spelled) in [
            (
                MaterializeTask::ApplyOp(Arc::clone(&record)),
                "ApplyOp:42:dev-mat-A",
            ),
            (
                MaterializeTask::ReplayApplyOp(Arc::clone(&record), None),
                "ReplayApplyOp:42:dev-mat-A",
            ),
        ] {
            let (kind, sentinel) = RetryKind::from_task(&task).expect("ApplyOp is retryable");
            assert_eq!(sentinel, APPLY_OP_TASK_SENTINEL);
            let kind_str = kind.task_kind_str();
            assert_eq!(kind_str.as_ref(), spelled);

            let parsed = RetryKind::from_str(kind_str.as_ref()).unwrap();
            assert_eq!(parsed, kind);
            // ApplyOp cannot reconstruct a task without an op_log lookup.
            assert!(parsed.to_task(sentinel.clone()).is_none());
        }
    }

    /// Malformed apply-op `task_kind` strings (extra
    /// segments, missing seq, non-numeric seq) must not panic and
    /// must yield `None` so the sweeper drops the row as unknown.
    #[test]
    fn retry_kind_from_str_rejects_malformed_apply_op() {
        assert!(RetryKind::from_str("ApplyOp:").is_none());
        assert!(RetryKind::from_str("ApplyOp:notanumber:dev").is_none());
        assert!(RetryKind::from_str("ApplyOp:42:").is_none());
        // Round-trip preserves device_ids that contain `:` because we
        // splitn(3, ':') so the third segment captures everything.
        assert!(RetryKind::from_str("ReplayApplyOp:42:").is_none());
        let kind = RetryKind::from_str("ApplyOp:7:dev:A:B").unwrap();
        assert_eq!(
            kind,
            RetryKind::ApplyOp {
                device_id: "dev:A:B".into(),
                seq: 7,
                replay: false,
            }
        );
    }

    #[tokio::test]
    async fn record_failure_inserts_row_for_retryable_task() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_R1".into(),
        };
        record_failure(&pool, &task, "boom", &test_metrics())
            .await
            .unwrap();

        let row = sqlx::query!(
            "SELECT attempts, last_error FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_R1",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.attempts, 1);
        assert_eq!(row.last_error.as_deref(), Some("boom"));
    }

    /// One op keeps one row across the two apply-op spellings, so the
    /// sweep re-applies it once.
    #[tokio::test]
    async fn record_failure_replaces_the_other_apply_op_spelling_5647() {
        use agaric_store::op_log::OpRecord;
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();
        let record = Arc::new(OpRecord {
            device_id: "dev-5647".into(),
            seq: 7,
            parent_seqs: None,
            hash: "deadbeef".into(),
            op_type: "edit_block".into(),
            payload: "{}".into(),
            created_at: 1_736_942_400_000,
            block_id: None,
        });
        record_failure(
            &pool,
            &MaterializeTask::ApplyOp(Arc::clone(&record)),
            "e1",
            &metrics,
        )
        .await
        .unwrap();
        let replayed = MaterializeTask::ReplayApplyOp(record, None);
        record_failure(&pool, &replayed, "e2", &metrics)
            .await
            .unwrap();

        let kinds: Vec<String> =
            sqlx::query_scalar("SELECT task_kind FROM materializer_retry_queue")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            kinds,
            vec!["ReplayApplyOp:7:dev-5647".to_string()],
            "the later failure's spelling replaces the earlier row"
        );
    }

    /// The row is the op's only record that it never applied (the
    /// apply cursor is past it), so a refused write must leave the other
    /// spelling's row standing.
    #[tokio::test]
    async fn record_failure_keeps_the_other_spelling_when_its_insert_fails_5647() {
        use agaric_store::op_log::OpRecord;
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();
        let record = Arc::new(OpRecord {
            device_id: "dev-5647-refused".into(),
            seq: 7,
            parent_seqs: None,
            hash: "deadbeef".into(),
            op_type: "edit_block".into(),
            payload: "{}".into(),
            created_at: 1_736_942_400_000,
            block_id: None,
        });
        record_failure(
            &pool,
            &MaterializeTask::ApplyOp(Arc::clone(&record)),
            "e1",
            &metrics,
        )
        .await
        .unwrap();
        sqlx::query(
            "CREATE TRIGGER refuse_replay_rows BEFORE INSERT ON materializer_retry_queue \
             WHEN NEW.task_kind LIKE 'ReplayApplyOp:%' \
             BEGIN SELECT RAISE(ABORT, 'injected #5647'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let replayed = MaterializeTask::ReplayApplyOp(record, None);
        record_failure(&pool, &replayed, "e2", &metrics)
            .await
            .expect_err("the insert is refused");

        let kinds: Vec<String> =
            sqlx::query_scalar("SELECT task_kind FROM materializer_retry_queue")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            kinds,
            vec!["ApplyOp:7:dev-5647-refused".to_string()],
            "the op keeps its one row"
        );
    }

    #[tokio::test]
    async fn record_failure_increments_attempts_on_repeat() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_R2".into(),
        };
        let metrics = test_metrics();
        record_failure(&pool, &task, "err1", &metrics)
            .await
            .unwrap();
        record_failure(&pool, &task, "err2", &metrics)
            .await
            .unwrap();
        record_failure(&pool, &task, "err3", &metrics)
            .await
            .unwrap();

        let row = sqlx::query!(
            "SELECT attempts, last_error FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_R2",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.attempts, 3, "attempts must accumulate across failures");
        assert_eq!(
            row.last_error.as_deref(),
            Some("err3"),
            "last_error must be overwritten with the most recent message"
        );
    }

    /// Only a parked op counts: a cache rebuild waiting for its retry
    /// is not an op missing from an engine.
    #[tokio::test]
    async fn has_parked_apply_ops_counts_ops_and_not_cache_tasks_6521() {
        use agaric_store::op_log::OpRecord;
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();
        let cache_task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_6521".into(),
        };
        record_failure(&pool, &cache_task, "boom", &metrics)
            .await
            .unwrap();
        assert!(
            !has_parked_apply_ops(&pool).await.unwrap(),
            "a parked cache task is not a parked op"
        );

        let record = Arc::new(OpRecord {
            device_id: "dev-6521".into(),
            seq: 1,
            parent_seqs: None,
            hash: "h".into(),
            op_type: "edit_block".into(),
            payload: "{}".into(),
            created_at: 0,
            block_id: Some("BLK_6521".into()),
        });
        record_failure(&pool, &MaterializeTask::ApplyOp(record), "boom", &metrics)
            .await
            .unwrap();
        assert!(
            has_parked_apply_ops(&pool).await.unwrap(),
            "an op that exhausted its apply retries is parked"
        );
    }

    /// Every persistent-enqueue event is classified onto the
    /// per-class + backoff-tier telemetry counters so the field can answer
    /// "is the durable retry tier earning its keep?" without guessing. This
    /// pins the wiring end-to-end through `record_failure`:
    ///   - a per-block cache task bumps `retry_persist_cache` only,
    ///   - a global cache task bumps `retry_persist_cache` AND
    ///     `retry_persist_cache_global`,
    ///   - an `ApplyOp` (correctness class) bumps `retry_persist_apply_op`
    ///     and leaves the cache counters untouched,
    ///   - repeated failures of one task escalate `attempts`, and only once
    ///     the row reaches the 1h-cap tier (`attempts >= 4`) does
    ///     `retry_persist_capped` bump — measure-item 2's signal.
    #[tokio::test]
    async fn record_failure_classifies_persistent_enqueue_telemetry_2509() {
        use agaric_store::op_log::OpRecord;
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();

        // --- Per-block cache class ---
        let per_block = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_2509".into(),
        };
        record_failure(&pool, &per_block, "boom", &metrics)
            .await
            .unwrap();
        assert_eq!(
            metrics
                .retry_persist_cache
                .load(std::sync::atomic::Ordering::Relaxed),
            1,
            "a per-block cache task must bump retry_persist_cache",
        );
        assert_eq!(
            metrics
                .retry_persist_cache_global
                .load(std::sync::atomic::Ordering::Relaxed),
            0,
            "a per-block task is not global",
        );
        assert_eq!(
            metrics
                .retry_persist_apply_op
                .load(std::sync::atomic::Ordering::Relaxed),
            0,
            "a cache task must not bump the correctness-class counter",
        );

        // --- Global cache class ---
        record_failure(&pool, &MaterializeTask::RebuildTagsCache, "boom", &metrics)
            .await
            .unwrap();
        assert_eq!(
            metrics
                .retry_persist_cache
                .load(std::sync::atomic::Ordering::Relaxed),
            2,
            "a global cache task also counts toward retry_persist_cache",
        );
        assert_eq!(
            metrics
                .retry_persist_cache_global
                .load(std::sync::atomic::Ordering::Relaxed),
            1,
            "a global cache task must additionally bump retry_persist_cache_global",
        );

        // --- ApplyOp correctness class ---
        let record = OpRecord {
            device_id: "dev-2509".into(),
            seq: 7,
            parent_seqs: None,
            hash: "beef".into(),
            op_type: "create_block".into(),
            payload: "{}".into(),
            created_at: 1_736_942_400_000,
            block_id: None,
        };
        record_failure(
            &pool,
            &MaterializeTask::ApplyOp(Arc::new(record)),
            "boom",
            &metrics,
        )
        .await
        .unwrap();
        assert_eq!(
            metrics
                .retry_persist_apply_op
                .load(std::sync::atomic::Ordering::Relaxed),
            1,
            "an ApplyOp failure must bump the correctness-class counter",
        );
        assert_eq!(
            metrics
                .retry_persist_cache
                .load(std::sync::atomic::Ordering::Relaxed),
            2,
            "an ApplyOp failure must not pollute the cache-class counter",
        );

        // --- Backoff-cap tier: only fires at attempts >= 4 ---
        assert_eq!(
            metrics
                .retry_persist_capped
                .load(std::sync::atomic::Ordering::Relaxed),
            0,
            "no single-failure task has reached the 1h cap yet",
        );
        // Fail the same per-block task until it escalates to the cap tier.
        // First failure above landed attempts=1; three more reach attempts=4.
        for _ in 0..3 {
            record_failure(&pool, &per_block, "boom", &metrics)
                .await
                .unwrap();
        }
        let capped = metrics
            .retry_persist_capped
            .load(std::sync::atomic::Ordering::Relaxed);
        assert_eq!(
            capped, 1,
            "retry_persist_capped must bump exactly once when the row first \
             reaches attempts >= 4 (the 1h backoff cap)",
        );
    }

    /// R3: the backoff folded into the single `ON CONFLICT DO
    /// UPDATE` must produce the SAME `next_attempt_at` schedule the prior
    /// two-statement (UPSERT + follow-up UPDATE) form did, for every step
    /// 1→2→3→4(cap). Asserts `next_attempt_at - now` lands in the
    /// `backoff_delay_for(attempts, Failure)` window on each failure, confirming
    /// the SQL `CASE` and the Rust schedule agree and that the escalation
    /// path does not leave the row at the too-short first-failure delay.
    #[tokio::test]
    async fn record_failure_backoff_matches_schedule_atomically_r3() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_R3".into(),
        };

        let metrics = test_metrics();
        for expected_attempts in 1..=4_i64 {
            let before = agaric_store::db::now_ms();
            record_failure(&pool, &task, "boom", &metrics)
                .await
                .unwrap();
            let after = agaric_store::db::now_ms();

            let row = sqlx::query!(
                "SELECT attempts AS \"attempts!: i64\", \
                        next_attempt_at AS \"next_attempt_at!: i64\" \
                 FROM materializer_retry_queue \
                 WHERE block_id = ? AND task_kind = ?",
                "BLK_R3",
                "UpdateFtsBlock",
            )
            .fetch_one(&pool)
            .await
            .unwrap();

            assert_eq!(
                row.attempts, expected_attempts,
                "attempts must accumulate atomically"
            );

            let delay =
                backoff_delay_for(expected_attempts, BackoffClass::Failure).num_milliseconds();
            // next_attempt_at was computed as `now_inside_sql + delay`,
            // where now_inside_sql is bracketed by [before, after].
            assert!(
                row.next_attempt_at >= before + delay && row.next_attempt_at <= after + delay,
                "step {expected_attempts}: next_attempt_at={} must equal SQL now + {delay}ms \
                 (window [{}, {}])",
                row.next_attempt_at,
                before + delay,
                after + delay,
            );
        }
    }

    /// A row persisted by a SHED must be rescheduled on the SHED
    /// ladder, not the failure ladder. Drives one task through four shed
    /// persistences and pins `next_attempt_at` to the shed schedule at every
    /// step — step 4 is the one that hurt in the field: 5 minutes, where the
    /// failure ladder would have parked the row for an hour.
    ///
    /// Error path: the same row, once it actually RUNS and fails, must go
    /// straight back to the failure ladder — the marker is the only thing
    /// that grants the short schedule.
    #[tokio::test]
    async fn record_failure_shed_row_uses_the_shed_ladder_4208() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_4208".into(),
        };
        let metrics = test_metrics();

        async fn next_attempt(pool: &SqlitePool) -> i64 {
            sqlx::query_scalar!(
                "SELECT next_attempt_at FROM materializer_retry_queue \
                 WHERE block_id = ? AND task_kind = ?",
                "BLK_4208",
                "UpdateFtsBlock",
            )
            .fetch_one(pool)
            .await
            .unwrap()
        }

        for attempts in 1..=4_i64 {
            let before = agaric_store::db::now_ms();
            record_failure(&pool, &task, SHED_LAST_ERROR, &metrics)
                .await
                .unwrap();
            let after = agaric_store::db::now_ms();

            let delay = backoff_delay_for(attempts, BackoffClass::Shed).num_milliseconds();
            let scheduled = next_attempt(&pool).await;
            assert!(
                scheduled >= before + delay && scheduled <= after + delay,
                "shed {attempts}: next_attempt_at={scheduled} must be SQL now + {delay}ms \
                 (window [{}, {}]), not the failure ladder's {}ms",
                before + delay,
                after + delay,
                backoff_delay_for(attempts, BackoffClass::Failure).num_milliseconds(),
            );
        }
        let capped = || {
            metrics
                .retry_persist_capped
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        assert_eq!(
            capped(),
            0,
            "four sheds reach the 5 min cap without counting toward the 1h signal"
        );

        // Error path: the fifth persistence is a REAL failure — the task ran
        // and errored — so the long ladder applies again from its cap tier.
        let before = agaric_store::db::now_ms();
        record_failure(&pool, &task, "boom", &metrics)
            .await
            .unwrap();
        let after = agaric_store::db::now_ms();
        let delay = backoff_delay_for(5, BackoffClass::Failure).num_milliseconds();
        let scheduled = next_attempt(&pool).await;
        assert_eq!(delay, chrono::Duration::hours(1).num_milliseconds());
        assert_eq!(capped(), 1, "the failure ladder's hour is the counted cap");
        assert!(
            scheduled >= before + delay && scheduled <= after + delay,
            "an execution failure must leave the shed ladder: next_attempt_at={scheduled} \
             must be SQL now + {delay}ms (window [{}, {}])",
            before + delay,
            after + delay,
        );
    }

    /// The sweeper's lease restarts a shed row at the shed ladder's
    /// first rung (`attempts = 1`, a minute), not the failure ladder's hour
    /// for the four sheds it carried.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_leases_shed_rows_on_the_shed_ladder_4208() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, last_error, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind("BLK_4208_SW")
        .bind("UpdateFtsBlock")
        .bind(4_i64)
        .bind(SHED_LAST_ERROR)
        .bind(past)
        .execute(&pool)
        .await
        .unwrap();

        // The pending-retry gauge is deliberately NOT seeded (unlike
        // `sweep_once_reenqueues_due_rows_then_consumer_clears_them_378`), so
        // the live consumer's `clear_on_success` takes its fast-path skip and
        // the leased row stays put for this assertion instead of racing it.
        let before = agaric_store::db::now_ms();
        assert_eq!(sweep_once(&pool, &pool, &mat).await.unwrap(), 1);
        let after = agaric_store::db::now_ms();

        let row = sqlx::query!(
            "SELECT attempts, next_attempt_at FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_4208_SW",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(row.attempts, 1, "a leased shed row restarts its attempts");
        let scheduled = row.next_attempt_at;
        let delay = backoff_delay_for(1, BackoffClass::Shed).num_milliseconds();
        assert_eq!(delay, chrono::Duration::minutes(1).num_milliseconds());
        assert!(
            scheduled >= before + delay && scheduled <= after + delay,
            "lease must use the shed ladder's first rung: next_attempt_at={scheduled} \
             must be now + {delay}ms (window [{}, {}]), not the failure ladder's {}ms",
            before + delay,
            after + delay,
            backoff_delay_for(4, BackoffClass::Failure).num_milliseconds(),
        );
    }

    /// The shed ladder reaches `MAX_ATTEMPTS` in 41 minutes of
    /// backpressure, and the shed exemption only holds while `last_error` is
    /// still the marker. A row that shed its way to the cap, won a slot, and
    /// then failed once for real must still have its execution budget.
    #[tokio::test]
    async fn lease_restarts_a_shed_row_before_its_first_execution_failure_4208() {
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_4208_STORM".into(),
        };
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, last_error, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "BLK_4208_STORM",
            "UpdateFtsBlock",
            MAX_ATTEMPTS,
            SHED_LAST_ERROR,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        lease_entry(
            &pool,
            "BLK_4208_STORM",
            "UpdateFtsBlock",
            MAX_ATTEMPTS,
            BackoffClass::Shed,
        )
        .await
        .unwrap();
        record_failure(&pool, &task, "boom", &metrics)
            .await
            .unwrap();

        // Make it due so `fetch_due` returns the row `give_up_reason` reads.
        sqlx::query!(
            "UPDATE materializer_retry_queue SET next_attempt_at = ? \
             WHERE block_id = ? AND task_kind = ?",
            past,
            "BLK_4208_STORM",
            "UpdateFtsBlock",
        )
        .execute(&pool)
        .await
        .unwrap();
        let due = fetch_due(&pool, 10).await.unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(
            due[0].attempts, 2,
            "one real failure after the lease's restart"
        );
        assert_eq!(due[0].last_error.as_deref(), Some("boom"));
        assert_eq!(
            give_up_reason(&due[0]),
            None,
            "the sheds must not have spent the execution budget"
        );

        // Error path: without the restart the same row is retired.
        let spent = DueRow {
            attempts: MAX_ATTEMPTS + 1,
            ..due.into_iter().next().unwrap()
        };
        assert_eq!(give_up_reason(&spent), Some("max_attempts"));
    }

    #[tokio::test]
    async fn record_failure_ignores_non_retryable_tasks() {
        let (pool, _dir) = test_pool().await;
        // RebuildFtsIndex is non-retryable (no in-memory retry path; handled
        // By FTS optimize logic). Distinct global cache rebuilds
        // which ARE retryable under the GLOBAL_TASK_SENTINEL.
        record_failure(
            &pool,
            &MaterializeTask::RebuildFtsIndex,
            "boom",
            &test_metrics(),
        )
        .await
        .unwrap();

        let n = pending_count(&pool).await.unwrap();
        assert_eq!(
            n, 0,
            "non-retryable tasks must not be persisted to the retry queue"
        );
    }

    #[tokio::test]
    async fn fetch_due_and_clear_entry_round_trip() {
        let (pool, _dir) = test_pool().await;
        // Insert a row with an already-past next_attempt_at
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_FD",
            "UpdateFtsBlock",
            1_i64,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let rows = fetch_due(&pool, 10).await.unwrap();
        assert_eq!(rows.len(), 1, "due row should be returned");
        assert_eq!(rows[0].block_id, "BLK_FD");
        assert_eq!(rows[0].task_kind, "UpdateFtsBlock");

        clear_entry(&pool, "BLK_FD", "UpdateFtsBlock", &test_metrics())
            .await
            .unwrap();
        let n = pending_count(&pool).await.unwrap();
        assert_eq!(n, 0, "cleared entry should vanish from the queue");
    }

    #[tokio::test]
    async fn fetch_due_skips_future_entries() {
        let (pool, _dir) = test_pool().await;
        let future = agaric_store::db::now_ms() + 3_600_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_F1",
            "UpdateFtsBlock",
            1_i64,
            future,
        )
        .execute(&pool)
        .await
        .unwrap();

        let rows = fetch_due(&pool, 10).await.unwrap();
        assert!(
            rows.is_empty(),
            "future-dated entries must not be returned by fetch_due"
        );
    }

    #[tokio::test]
    async fn task_from_row_roundtrip() {
        let row = DueRow {
            block_id: "BLK_TR".into(),
            task_kind: "UpdateFtsBlock".into(),
            attempts: 0,
            created_at: agaric_store::db::now_ms(),
            last_error: None,
        };
        let t = task_from_row(&row).unwrap();
        assert!(
            matches!(t, MaterializeTask::UpdateFtsBlock { ref block_id } if block_id.as_ref() == "BLK_TR")
        );

        let unknown = DueRow {
            block_id: "x".into(),
            task_kind: "SomeFutureTaskKind".into(),
            attempts: 0,
            created_at: agaric_store::db::now_ms(),
            last_error: None,
        };
        assert!(
            task_from_row(&unknown).is_none(),
            "unknown task_kind rows must be silently skipped for migration-forward safety"
        );
    }

    /// Regression: the SQL-side `attempts = materializer_retry_queue.attempts + 1`
    /// increment must be atomic vs. concurrent callers. Two `record_failure`
    /// invocations issued in parallel for the same `(block_id, task_kind)`
    /// MUST produce `attempts == 2` — never `attempts == 1` (which would
    /// happen with a SELECT-then-INSERT, where both readers see
    /// `prior = None`, both compute `attempts = 1`, and the second
    /// triggers `ON CONFLICT` overwriting with `excluded.attempts = 1`).
    ///
    /// SQLite serialises writers, but the test still pins the invariant
    /// at the SQL level so any future attempt to swap the increment back
    /// to a Rust-side computation gets caught by the join semantics
    /// alone (no need for genuine wall-clock interleaving).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn record_failure_concurrent_calls_accumulate_attempts() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_RACE".into(),
        };

        // Fire two failures back-to-back from independent tasks. The
        // SQL-side increment guarantees the second call observes the
        // first's INSERT/UPDATE atomically.
        let metrics = std::sync::Arc::new(test_metrics());
        let p1 = pool.clone();
        let t1 = task.clone();
        let m1 = metrics.clone();
        let h1 = tokio::spawn(async move { record_failure(&p1, &t1, "err-A", &m1).await });
        let p2 = pool.clone();
        let t2 = task.clone();
        let m2 = metrics.clone();
        let h2 = tokio::spawn(async move { record_failure(&p2, &t2, "err-B", &m2).await });
        h1.await.unwrap().unwrap();
        h2.await.unwrap().unwrap();

        let attempts: i64 = sqlx::query_scalar!(
            "SELECT attempts FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_RACE",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            attempts, 2,
            "SQL-side increment must accumulate across concurrent record_failure calls; \
             a regression to SELECT-then-INSERT would race and drop one increment (attempts == 1)"
        );
    }

    #[tokio::test]
    async fn record_failure_escalates_next_attempt_at() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_EX".into(),
        };

        let metrics = test_metrics();
        record_failure(&pool, &task, "e1", &metrics).await.unwrap();
        let first = sqlx::query_scalar!(
            "SELECT next_attempt_at FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_EX",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        record_failure(&pool, &task, "e2", &metrics).await.unwrap();
        let second = sqlx::query_scalar!(
            "SELECT next_attempt_at FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_EX",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert!(
            second > first,
            "second failure must schedule a later next_attempt_at (got first={first}, second={second})"
        );
    }

    // --- sweeper ---

    /// A due row is re-enqueued by the sweeper and then
    /// cleared by the live background consumer's durable-success path
    /// (`clear_on_success`) — NOT pre-deleted by the sweeper on enqueue.
    /// `Materializer::new` spawns a real background consumer that drains
    /// the re-enqueued `UpdateFtsBlock` (a no-op success on the empty
    /// test DB), so the row is cleared asynchronously after the success.
    /// We poll for that confirmed-success clear. The lease mechanics
    /// (next_attempt_at bump, attempts/created_at untouched, no
    /// double-sweep) are pinned deterministically in
    /// `lease_entry_defers_row_without_touching_attempts_378` and the
    /// full-cycle test, which do not race a live consumer.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_reenqueues_due_rows_then_consumer_clears_them_378() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Insert a due row
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_SW1",
            "UpdateFtsBlock",
            2_i64,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        // The row was planted via raw SQL, bypassing `record_failure`,
        // so the incremental pending-retry gauge is still 0. Seed it from the
        // real COUNT (mirroring the production boot seed in `spawn_sweeper`)
        // or the consumer's `clear_on_success` fast-path would correctly SKIP
        // the DELETE and the row would never clear.
        let seeded = pending_count(&pool).await.unwrap();
        mat.metrics().seed_pending_retry_rows(seeded);

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 1, "one due row must be re-enqueued");

        // The live consumer drains the re-enqueued task (no-op success on
        // the empty DB) and clears the leased row via clear_on_success.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if pending_count(&pool).await.unwrap() == 0 {
                break;
            }
            assert!(
                std::time::Instant::now() <= deadline,
                "issue #378: swept row must be cleared by the consumer's \
                 durable-success path; row never cleared"
            );
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }

        mat.shutdown();
    }

    /// A row written with no gauge bump (a projection seeded it and its caller
    /// never fanned out) is cleared by the tick that sweeps it: the tick
    /// recounts the gauge first, so the re-run's success deletes the row.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tick_clears_a_row_the_gauge_never_counted() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let mut conn = pool.acquire().await.unwrap();
        seed_obligation_tx(
            &mut conn,
            &RetryKind::UpdateFtsBlock,
            "BLK_UNCOUNTED",
            SEED_INBOUND_SYNC_LAST_ERROR,
        )
        .await
        .unwrap();
        drop(conn);
        assert!(
            !mat.metrics().has_pending_retry_rows(),
            "the row was written behind the gauge's back"
        );

        let swept = sweep_tick(&pool, &pool, &mat).await.unwrap();
        assert_eq!(swept, 1, "the tick re-enqueued the row's task");
        mat.flush_background().await.unwrap();

        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the swept task's success clears its row"
        );
        mat.shutdown();
    }

    /// One tick retires the whole due backlog, not one 64-row batch.
    /// `sweep_once` alone is asserted too, so the improvement is pinned to the
    /// loop and not to a bigger batch.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_until_no_progress_retires_more_than_one_batch_4208() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        const DUE_ROWS: usize = 200;
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        for i in 0..DUE_ROWS {
            let block_id = format!("BLK_4208_D{i:04}");
            sqlx::query(
                "INSERT INTO materializer_retry_queue \
                     (block_id, task_kind, attempts, next_attempt_at) \
                 VALUES (?, ?, ?, ?)",
            )
            .bind(&block_id)
            .bind("UpdateFtsBlock")
            .bind(2_i64)
            .bind(past)
            .execute(&pool)
            .await
            .unwrap();
        }
        let seeded = pending_count(&pool).await.unwrap();
        mat.metrics().seed_pending_retry_rows(seeded);

        // One sweep is capped at the batch limit — the ceiling this fixes.
        let one = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(one, 64, "a single sweep must move exactly one batch");

        let rest = sweep_until_no_progress(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            one + rest,
            DUE_ROWS,
            "the loop must retire every remaining due row in this tick"
        );

        mat.shutdown();
    }

    /// A pass that only retires rows is still progress; stopping on
    /// `re_enqueued == 0` would cap retirement at one batch per tick. Unknown
    /// `task_kind` is the cheapest retirement arm to seed.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_until_no_progress_drains_a_retire_only_backlog_4208() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        const DUE_ROWS: usize = 128;
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        for i in 0..DUE_ROWS {
            let block_id = format!("BLK_4208_R{i:04}");
            sqlx::query(
                "INSERT INTO materializer_retry_queue \
                     (block_id, task_kind, attempts, next_attempt_at) \
                 VALUES (?, ?, ?, ?)",
            )
            .bind(&block_id)
            .bind("TaskKindFromAFutureVersion")
            .bind(1_i64)
            .bind(past)
            .execute(&pool)
            .await
            .unwrap();
        }
        let seeded = pending_count(&pool).await.unwrap();
        mat.metrics().seed_pending_retry_rows(seeded);

        let re_enqueued = sweep_until_no_progress(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            re_enqueued, 0,
            "an unknown task_kind dispatches nothing — the premise of the case"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "one tick must retire the whole backlog; stopping after the first \
             batch would leave 64 rows for the next tick"
        );

        mat.shutdown();
    }

    /// A pass that sheds ends the tick. A shed row is not leased,
    /// so the next `fetch_due` would hand it straight back to be shed
    /// again. `force_shed_after` drives the Full arm directly because the
    /// saturated-channel idiom holds the writer that `lease_entry` needs.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_until_no_progress_stops_on_a_shedding_pass_4208() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Staggered `next_attempt_at` makes the fetch order total, so which
        // rows land in the first batch is not a coin toss.
        const DUE_ROWS: i64 = 128;
        const ALLOWED: i64 = 4;
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        for i in 0..DUE_ROWS {
            sqlx::query(
                "INSERT INTO materializer_retry_queue \
                     (block_id, task_kind, attempts, next_attempt_at, last_error) \
                 VALUES (?, ?, 1, ?, ?)",
            )
            .bind(format!("BLK_4208_S{i:04}"))
            .bind("UpdateFtsBlock")
            .bind(past + i)
            .bind("boom")
            .execute(&pool)
            .await
            .unwrap();
        }

        // Let the first `ALLOWED` enqueues through; everything after sheds.
        // The pass is therefore partial (4 of 64) but NOT empty.
        mat.force_shed_after(ALLOWED);
        let moved = sweep_until_no_progress(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            i64::try_from(moved).unwrap(),
            ALLOWED,
            "the tick must stop after the first partial pass, having moved \
             only the rows that actually enqueued"
        );

        mat.wait_for_pending_shed_persists().await;

        // Row 65 is outside the first batch (0..=63) and inside any second
        // batch whether or not the sheds' spawned `record_failure` has
        // committed (64..=127 or 4..=67); a row inside the first batch races
        // that commit and made the mutated loop flaky, not red.
        let attempts: i64 =
            sqlx::query_scalar("SELECT attempts FROM materializer_retry_queue WHERE block_id = ?")
                .bind("BLK_4208_S0065")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            attempts, 1,
            "a row past the first batch must be left alone: the tick ends on \
             a pass that did not fill a batch"
        );

        mat.shutdown();
    }

    /// The retry sweeper is a SECOND `SetBlockPageId` enqueue site.
    ///
    /// `dispatch.rs`'s create arm is the only site that enqueues
    /// `SetBlockPageId` from an op (pinned exhaustively by
    /// `set_block_page_id_is_enqueued_only_by_the_create_arm_3920`), and the
    /// demotion guard rests on that. But it is not the only site that
    /// puts the task on the queue: a failed `SetBlockPageId` persists here and
    /// the sweeper rehydrates it, so the SAME task runs again after a backoff
    /// of at least a minute — against state that may have moved on, and that
    /// matters: a parent that changes page inside the backoff window makes the retry
    /// copy the parent's NEW `page_id` over the child's OLD one, the
    /// `Some(P1) → Some(P2)` shape the assert called unreachable. See
    /// `set_block_page_id_page_to_page_move_degrades_instead_of_panicking_3909`
    /// for the handler side.
    ///
    /// Both halves of the round trip are pinned, because either one alone
    /// would close the site: `from_task` deciding the task is not retryable
    /// means no row is ever persisted, and `to_task` returning `None` means a
    /// persisted row is dropped instead of re-enqueued. The end-to-end sweep
    /// then shows a due row actually being re-enqueued.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_reenqueues_set_block_page_id_second_site_3909() {
        use crate::materializer::Materializer;

        // (a) A failed SetBlockPageId is PERSISTABLE — without this there is
        //     no retry row and no second site.
        let task = MaterializeTask::SetBlockPageId {
            block_id: Arc::from("BLK_SBP1"),
        };
        let (kind, key) = RetryKind::from_task(&task)
            .expect("SetBlockPageId must be persistable, or it can never be retried");
        assert_eq!(kind, RetryKind::SetBlockPageId);
        assert_eq!(
            key, "BLK_SBP1",
            "the per-block task must persist under its real block id, not the \
             global sentinel"
        );

        // (b) …and REHYDRATABLE back into the same scoped task.
        let rehydrated = kind
            .to_task(key.clone())
            .expect("a persisted SetBlockPageId row must reconstruct a task");
        match rehydrated {
            MaterializeTask::SetBlockPageId { block_id } => {
                assert_eq!(
                    block_id.as_ref(),
                    "BLK_SBP1",
                    "rehydration must target the same block"
                );
            }
            other => panic!("expected SetBlockPageId, got {other:?}"),
        }

        // (c) End-to-end: a due row is re-enqueued by the sweeper — the second
        //     enqueue site in action.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_SBP1",
            "SetBlockPageId",
            2_i64,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();
        let seeded = pending_count(&pool).await.unwrap();
        mat.metrics().seed_pending_retry_rows(seeded);

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "the sweeper must re-enqueue the due SetBlockPageId row: it is the \
             SECOND enqueue site the #3894 assert's premise omitted (#3909)"
        );

        mat.shutdown();
    }

    /// The core bug. Drive the FULL
    /// sweep → run → fail → re-persist cycle against a deterministically
    /// failing task MORE than MAX_ATTEMPTS times and assert:
    ///   1. `attempts` actually ACCUMULATES across cycles (1, 2, 3, …) —
    ///      a sweep that pre-cleared the row on enqueue would leave it at 1
    ///      forever, because every re-run would re-INSERT a fresh row.
    ///   2. `created_at` is PRESERVED across cycles (never reset to now).
    ///   3. Give-up FIRES at the bound: once attempts reach MAX_ATTEMPTS
    ///      the sweeper retires (deletes) the row and bumps the give-up
    ///      metric — the loop stops instead of running forever.
    ///
    /// The cycle is simulated at the retry-queue layer because that is
    /// exactly how the live system composes it: the consumer's failure
    /// path calls `record_failure` (UPSERT, attempts += 1) and the
    /// sweeper re-enqueues + leases. We model "the re-run failed again"
    /// as the next `record_failure`, and backdate `next_attempt_at` to
    /// simulate the wall-clock passage between sweeps so `fetch_due`
    /// keeps seeing the row.
    ///
    /// If `sweep_once` pre-cleared the row on enqueue, step
    /// 1 fails: `record_failure` always hits its INSERT branch, attempts
    /// never exceeds 1, give_up_reason("max_attempts") never fires, and
    /// the row is re-enqueued indefinitely.
    ///
    /// The cycle is driven against the retry-queue layer directly,
    /// composing the exact two writes the live system performs each
    /// cycle: the sweeper's enqueue-time `lease_entry` (the row is kept,
    /// not pre-cleared) followed by the
    /// re-run's `record_failure` (the consumer's failure path, UPSERT
    /// attempts += 1). We deliberately do NOT route through the live
    /// background consumer here: `Materializer::new` spawns a real
    /// consumer that would drain the re-enqueued no-op task, succeed, and
    /// `clear_on_success` the row — a real, correct behaviour that this
    /// unit test isolates away from so the fail-on-run cycle is
    /// deterministic. The give-up retirement IS driven through the real
    /// `sweep_once` (the give-up arm deletes without enqueue, so the live
    /// consumer is not involved).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn full_cycle_accumulates_attempts_and_gives_up_378() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        const BID: &str = "BLK_378_CYCLE";
        const KIND: &str = "UpdateFtsBlock";
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: BID.into(),
        };

        async fn make_due(pool: &SqlitePool) {
            let past = agaric_store::db::now_ms() - 5 * 60_000;
            sqlx::query!(
                "UPDATE materializer_retry_queue SET next_attempt_at = ? \
                 WHERE block_id = ? AND task_kind = ?",
                past,
                BID,
                KIND,
            )
            .execute(pool)
            .await
            .unwrap();
        }

        async fn read_row(pool: &SqlitePool) -> Option<(i64, i64)> {
            sqlx::query!(
                "SELECT attempts AS \"attempts!: i64\", \
                        created_at AS \"created_at!: i64\" \
                 FROM materializer_retry_queue \
                 WHERE block_id = ? AND task_kind = ?",
                BID,
                KIND,
            )
            .fetch_optional(pool)
            .await
            .unwrap()
            .map(|r| (r.attempts, r.created_at))
        }

        // First failure creates the row (attempts == 1).
        record_failure(&pool, &task, "fail-1", mat.metrics())
            .await
            .unwrap();
        let (attempts0, created0) = read_row(&pool)
            .await
            .expect("row exists after first failure");
        assert_eq!(attempts0, 1, "first failure lands attempts == 1");

        // Drive cycles: each iteration models one sweep (lease) + one
        // failed re-run (record_failure) until attempts reach the
        // give-up bound. The row must SURVIVE every lease and accumulate
        // attempts across cycles — this is exactly what the old
        // pre-clear-on-enqueue code broke (attempts stuck at 1 forever).
        let mut expected_attempts = attempts0;
        while expected_attempts < MAX_ATTEMPTS {
            make_due(&pool).await;

            // Sweeper enqueue-time action: lease the row (do NOT clear).
            let (lease_attempts, _) = read_row(&pool).await.expect("row due for lease");
            lease_entry(&pool, BID, KIND, lease_attempts, BackoffClass::Failure)
                .await
                .unwrap();
            let (after_lease_attempts, after_lease_created) = read_row(&pool)
                .await
                .expect("leased row must survive the sweep");
            assert_eq!(
                after_lease_attempts, expected_attempts,
                "lease must NOT change attempts; only record_failure does"
            );
            assert_eq!(
                after_lease_created, created0,
                "created_at must be preserved across the lease"
            );

            // The re-run fails again → consumer's record_failure path.
            record_failure(&pool, &task, "fail-loop", mat.metrics())
                .await
                .unwrap();
            expected_attempts += 1;
            let (acc_attempts, acc_created) = read_row(&pool)
                .await
                .expect("row survives the failure UPSERT");
            assert_eq!(
                acc_attempts, expected_attempts,
                "attempts MUST accumulate across cycles (1,2,3,…) — the issue #378 regression"
            );
            assert_eq!(
                acc_created, created0,
                "created_at MUST be preserved across the failure UPSERT (never reset to now)"
            );
        }

        // attempts now == MAX_ATTEMPTS. The next due sweep must GIVE UP:
        // retire (delete) the row and bump the give-up metric, instead of
        // re-enqueuing forever. Driven through the real `sweep_once`.
        assert_eq!(expected_attempts, MAX_ATTEMPTS);
        make_due(&pool).await;
        let re_enqueued = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            re_enqueued, 0,
            "give-up sweep must not count the retired row as re-enqueued"
        );
        assert!(
            read_row(&pool).await.is_none(),
            "give-up MUST retire (delete) the row once attempts reach MAX_ATTEMPTS — \
             the task must stop looping (issue #157 / #378)"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(remaining, 0, "the retired row must be deleted");
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 1,
            "retry_queue_giveup_total must increment exactly once when the cycle gives up"
        );

        mat.shutdown();
    }

    /// Confirmed-success clear. A task that fails once
    /// (creating a row) then SUCCEEDS on retry must leave NO row. We
    /// simulate the consumer's durable-success path by calling
    /// `clear_on_success` (the exact helper the fg/bg consumer success
    /// branches invoke), and assert the row is gone.
    #[tokio::test]
    async fn success_clears_the_row_378() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_378_SUCCESS".into(),
        };

        // A shared gauge so the failure's INSERT bump is visible to
        // the subsequent `clear_on_success` fast-path check (mirrors the
        // production single-`QueueMetrics` instance).
        let metrics = test_metrics();

        // Fail once — row created, gauge → 1.
        record_failure(&pool, &task, "transient", &metrics)
            .await
            .unwrap();
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            1,
            "failure must create a retry row"
        );
        assert!(
            metrics.has_pending_retry_rows(),
            "#2187: recording a failure must set the pending-retry gauge"
        );

        // Re-run succeeds durably → consumer clears the row, gauge → 0.
        clear_on_success(&pool, &task, &metrics).await.unwrap();
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "confirmed durable success must clear the retry row"
        );
        assert!(
            !metrics.has_pending_retry_rows(),
            "#2187: clearing the last row must reset the pending-retry gauge to 0"
        );

        // Idempotent: clearing again (or clearing a task that never had a
        // row) is a harmless no-op.
        clear_on_success(&pool, &task, &metrics).await.unwrap();
        assert_eq!(pending_count(&pool).await.unwrap(), 0);
    }

    /// The pending-retry gauge gates the per-success DELETE.
    ///   1. With no pending rows, `clear_on_success` issues NO DELETE and
    ///      the gauge stays 0 (the common fast-path skip). We prove the
    ///      DELETE never fires by planting an unrelated row via raw SQL
    ///      (which does NOT bump the gauge) and asserting `clear_on_success`
    ///      leaves it untouched.
    ///   2. A recorded failure bumps the gauge to 1; a subsequent
    ///      `clear_on_success` for that task clears the row and decrements
    ///      the gauge back to 0.
    #[tokio::test]
    async fn clear_on_success_skips_delete_when_gauge_empty_2187() {
        let (pool, _dir) = test_pool().await;
        let metrics = test_metrics();
        let task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_2187".into(),
        };

        // --- Part 1: gauge empty ⇒ clear_on_success skips the DELETE. ---
        // Plant a row for THIS task via raw SQL so the gauge stays 0 (the
        // insert bypassed `record_failure`). If `clear_on_success` honoured
        // its fast-path skip, this row must survive the call.
        let now = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_2187",
            "UpdateFtsBlock",
            1_i64,
            now,
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            !metrics.has_pending_retry_rows(),
            "raw INSERT must not move the incremental gauge"
        );

        clear_on_success(&pool, &task, &metrics).await.unwrap();
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            1,
            "#2187: with an empty gauge, clear_on_success must issue NO DELETE — \
             the raw-planted row must survive"
        );
        assert_eq!(
            metrics
                .pending_retry_rows
                .load(std::sync::atomic::Ordering::Relaxed),
            0,
            "#2187: the skipped DELETE must not touch the gauge"
        );

        // --- Part 2: recorded failure bumps gauge; success clears + floors. ---
        let (pool2, _dir2) = test_pool().await;
        let metrics2 = test_metrics();
        record_failure(&pool2, &task, "boom", &metrics2)
            .await
            .unwrap();
        assert_eq!(
            metrics2
                .pending_retry_rows
                .load(std::sync::atomic::Ordering::Relaxed),
            1,
            "#2187: a recorded failure must increment the gauge to 1"
        );

        clear_on_success(&pool2, &task, &metrics2).await.unwrap();
        assert_eq!(
            pending_count(&pool2).await.unwrap(),
            0,
            "#2187: with a non-empty gauge, clear_on_success must delete the row"
        );
        assert_eq!(
            metrics2
                .pending_retry_rows
                .load(std::sync::atomic::Ordering::Relaxed),
            0,
            "#2187: clearing the row must decrement the gauge back to 0"
        );
    }

    /// `clear_on_success` no-ops for non-retryable tasks
    /// (the hot consumer success path hands it every task).
    #[tokio::test]
    async fn clear_on_success_ignores_non_retryable_378() {
        let (pool, _dir) = test_pool().await;
        // RebuildFtsIndex is non-retryable; from_task returns None.
        clear_on_success(&pool, &MaterializeTask::RebuildFtsIndex, &test_metrics())
            .await
            .unwrap();
        assert_eq!(pending_count(&pool).await.unwrap(), 0);
    }

    /// `lease_entry` pushes next_attempt_at forward without
    /// touching attempts/created_at, and a leased row drops out of
    /// `fetch_due` until the lease expires.
    #[tokio::test]
    async fn lease_entry_defers_row_without_touching_attempts_378() {
        let (pool, _dir) = test_pool().await;
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let created = agaric_store::db::now_ms() - 1_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "BLK_378_LEASE",
            "UpdateFtsBlock",
            3_i64,
            created,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        // Due before the lease.
        assert_eq!(fetch_due(&pool, 10).await.unwrap().len(), 1);

        lease_entry(
            &pool,
            "BLK_378_LEASE",
            "UpdateFtsBlock",
            3,
            BackoffClass::Failure,
        )
        .await
        .unwrap();

        let row = sqlx::query!(
            "SELECT attempts AS \"attempts!: i64\", \
                    created_at AS \"created_at!: i64\", \
                    next_attempt_at AS \"next_attempt_at!: i64\" \
             FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            "BLK_378_LEASE",
            "UpdateFtsBlock",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.attempts, 3, "lease must not change attempts");
        assert_eq!(row.created_at, created, "lease must not change created_at");
        assert!(
            row.next_attempt_at > past,
            "lease must defer next_attempt_at"
        );
        // Not due anymore.
        assert!(
            fetch_due(&pool, 10).await.unwrap().is_empty(),
            "leased row must not be due until the lease expires"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_skips_future_rows() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let future = agaric_store::db::now_ms() + 3_600_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_SWF",
            "UpdateFtsBlock",
            1_i64,
            future,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 0, "future-dated rows must NOT be swept");
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(remaining, 1, "future row must remain in the queue");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_drops_unknown_task_kind_rows() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?)",
            "BLK_SWU",
            "SomeFutureTaskKind",
            1_i64,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "unknown task_kind rows are NOT counted as re-enqueued"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "unknown task_kind rows must be dropped so the table does not grow unbounded"
        );
    }

    // --- retry_queue_giveup ---

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_gives_up_on_max_attempts_157_d() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // A due row that has already failed MAX_ATTEMPTS times — the
        // sweeper must give up and delete it, not re-enqueue.
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent_created = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "BLK_GIVEUP_ATTEMPTS",
            "UpdateFtsBlock",
            MAX_ATTEMPTS,
            recent_created,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "give-up rows are NOT counted as re-enqueued — they're permanently dropped"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "give-up row must be deleted (no further retries)"
        );
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 1,
            "retry_queue_giveup_total metric must increment exactly once on max-attempts give-up"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_gives_up_on_age_exceeded_157_d() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // A due row whose `created_at` is older than GIVE_UP_AGE_DAYS —
        // the sweeper must give up and delete it even though `attempts`
        // is still below the cap.
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let stale_created = agaric_store::db::now_ms() - (GIVE_UP_AGE_DAYS + 1) * 86_400_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "BLK_GIVEUP_AGE",
            "UpdateFtsBlock",
            2_i64,
            stale_created,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 0, "stale rows are permanently dropped, not re-enqueued");
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(remaining, 0, "stale row must be deleted");
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 1,
            "retry_queue_giveup_total metric must increment on age-exceeded give-up"
        );
    }

    /// [`give_up_reason`] exempts rows whose LATEST persistence was a
    /// shed ([`SHED_LAST_ERROR`]) from the `max_attempts` trigger — those
    /// attempts came from queue saturation, not executions — while a real
    /// execution error at the cap still gives up, and the wall-clock
    /// `age_exceeded` trigger applies even to shed rows.
    #[test]
    fn give_up_reason_exempts_shed_rows_from_max_attempts_2541() {
        let shed_at_cap = DueRow {
            block_id: "B".into(),
            task_kind: "UpdateFtsBlock".into(),
            attempts: MAX_ATTEMPTS,
            created_at: agaric_store::db::now_ms(),
            last_error: Some(SHED_LAST_ERROR.into()),
        };
        assert_eq!(
            give_up_reason(&shed_at_cap),
            None,
            "a shed-persisted row at the attempts cap must NOT be given up"
        );

        let executed_at_cap = DueRow {
            block_id: "B".into(),
            task_kind: "UpdateFtsBlock".into(),
            attempts: MAX_ATTEMPTS,
            created_at: agaric_store::db::now_ms(),
            last_error: Some("boom: real execution failure".into()),
        };
        assert_eq!(
            give_up_reason(&executed_at_cap),
            Some("max_attempts"),
            "a real execution failure at the cap must still give up"
        );

        let stale_shed = DueRow {
            block_id: "B".into(),
            task_kind: "UpdateFtsBlock".into(),
            attempts: MAX_ATTEMPTS,
            created_at: agaric_store::db::now_ms() - (GIVE_UP_AGE_DAYS + 1) * 86_400_000,
            last_error: Some(SHED_LAST_ERROR.into()),
        };
        assert_eq!(
            give_up_reason(&stale_shed),
            Some("age_exceeded"),
            "the wall-clock trigger must still bound abandoned shed rows"
        );
    }

    /// A due row swept into a SATURATED background queue is a SHED,
    /// not a re-dispatch. `sweep_once` must (a) not count it as re-enqueued
    /// and (b) not `lease_entry` it — the shed path's spawned
    /// `record_failure` reschedules the row with the ESCALATED backoff, and
    /// a stale-`attempts` lease racing that UPSERT could REWIND
    /// `next_attempt_at`.
    ///
    /// Determinism: the background consumer batch-drains the channel the
    /// moment it is scheduled, so a saturated channel alone races the
    /// consumer. Instead the WRITER is taken hostage with an open
    /// `BEGIN IMMEDIATE` transaction: the consumer dequeues one batch and
    /// then sits in its handler's 5s `busy_timeout` wait — NOT in `recv()` —
    /// while the channel is refilled to capacity. The sweep's
    /// `try_enqueue_background` then deterministically lands in the Full
    /// arm. Single-threaded runtime keeps the enqueue loop unpreemptible.
    #[tokio::test]
    async fn sweep_shed_not_counted_and_backoff_not_rewound_2541() {
        use crate::materializer::{BackgroundEnqueueOutcome, Materializer};
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // A due row with attempts = 1: a lease here would set
        // `next_attempt_at = now + backoff(1) = +1 min`, while the shed
        // path's record_failure escalates to attempts = 2 → +2 min on the shed ladder. The gap
        // makes a rewind observable.
        let now = agaric_store::db::now_ms();
        let past = now - 5 * 60_000;
        sqlx::query(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at, last_error) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind("BLK_SHED_2541")
        .bind("UpdateFtsBlock")
        .bind(1_i64)
        .bind(now)
        .bind(past)
        .bind("boom")
        .execute(&pool)
        .await
        .unwrap();

        // A tag with no `tags_cache` row, so the rebuild enqueued below has a
        // row to write: one that finds nothing stale takes no writer lock.
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES ('TAG_2541', 'tag', 't')")
            .execute(&pool)
            .await
            .unwrap();

        // Take the writer hostage so every consumer write waits for its turn
        // instead of completing.
        let hostage = agaric_store::db::begin_immediate_logged(&pool, "test_2541_hostage")
            .await
            .unwrap();

        // Wake the consumer with one write-hungry task and yield until it
        // has drained the (1-element) batch and is stuck inside the handler.
        mat.try_enqueue_background(MaterializeTask::RebuildTagsCache)
            .unwrap();
        // Real-time sleep (not just yields): the consumer reads on sqlx's
        // worker thread before it asks for the writer, which needs wall-clock
        // time, not only scheduler turns. It then waits for its turn until
        // the hostage is dropped.
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;

        // Refill the channel to capacity; the consumer is busy, not in
        // `recv()`, so it stays full. The filler is deliberately
        // NON-retryable (`FtsOptimize` — `RetryKind::from_task` is `None`)
        // so filler sheds spawn no `record_failure` writes of their own.
        let mut probe = BackgroundEnqueueOutcome::Enqueued;
        for _ in 0..1100 {
            probe = mat
                .try_enqueue_background(MaterializeTask::FtsOptimize)
                .unwrap();
        }
        assert_eq!(
            probe,
            BackgroundEnqueueOutcome::Shed,
            "precondition: the channel must be saturated before the sweep"
        );

        // attempts = 2 → the escalated backoff (the shed ladder's
        // second rung, +2 min). A lease keyed on the STALE attempts = 1
        // snapshot would have rewound this to ~+1 min; 90 s sits between the
        // rewound and the correct value. Captured before the sweep so the
        // poll below cannot spend the margin.
        let min_expected = agaric_store::db::now_ms() + 90_000;
        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "#2541: a shed must not be counted as a successful re-enqueue"
        );

        // Release the writer so the shed path's spawned record_failure (and
        // the parked consumer) can complete.
        drop(hostage);

        // Poll until the shed UPSERT lands (attempts 1 → 2, marker set).
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let (attempts, last_error, next_attempt_at) = loop {
            let row: (i64, Option<String>, i64) = sqlx::query_as(
                "SELECT attempts, last_error, next_attempt_at \
                 FROM materializer_retry_queue \
                 WHERE block_id = 'BLK_SHED_2541' AND task_kind = 'UpdateFtsBlock'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if row.0 >= 2 {
                break row;
            }
            assert!(
                std::time::Instant::now() <= deadline,
                "#2541: the shed path's record_failure must UPSERT the row"
            );
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        };
        assert_eq!(attempts, 2, "one shed persistence on top of the seed row");
        assert_eq!(
            last_error.as_deref(),
            Some(SHED_LAST_ERROR),
            "#2541: a shed must be recorded with the distinct shed marker"
        );
        assert!(
            next_attempt_at > min_expected,
            "#2541: next_attempt_at must keep the escalated backoff \
             (got {next_attempt_at}, expected > {min_expected}) — the sweeper \
             must not lease/rewind a shed row"
        );
        mat.shutdown();
    }

    /// The shed exemption end-to-end — a row at the `MAX_ATTEMPTS`
    /// cap whose latest persistence was a shed is swept back onto the (now
    /// free) queue instead of being permanently dropped.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_shed_row_at_attempts_cap_2541() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let now = agaric_store::db::now_ms();
        let past = now - 5 * 60_000;
        sqlx::query(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at, last_error) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind("BLK_SHED_CAP_2541")
        .bind("UpdateFtsBlock")
        .bind(MAX_ATTEMPTS)
        .bind(now)
        .bind(past)
        .bind(SHED_LAST_ERROR)
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "#2541: a shed-capped row must be re-enqueued, not given up"
        );
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 0,
            "#2541: shed-driven attempts must not burn the give-up budget"
        );
        mat.shutdown();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_once_below_thresholds_still_reenqueues_157_d() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Both triggers below threshold — the row must follow the normal
        // re-enqueue path, not the give-up path. Pins the boundary.
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent_created = agaric_store::db::now_ms() - (GIVE_UP_AGE_DAYS - 1) * 86_400_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "BLK_GIVEUP_BORDER",
            "UpdateFtsBlock",
            MAX_ATTEMPTS - 1,
            recent_created,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "below both thresholds: row must be re-enqueued, not given up on"
        );
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 0,
            "retry_queue_giveup_total must stay zero for normal-path rows"
        );
    }

    // --- persisted ApplyOp rows are correctness, not cache freshness ---

    /// Insert a raw op_log row for the ApplyOp sweep tests.
    async fn insert_sweep_op(
        pool: &SqlitePool,
        device_id: &str,
        seq: i64,
        op_type: &str,
        payload: &str,
        block_id: &str,
        created_at: i64,
    ) {
        sqlx::query(
            "INSERT INTO op_log \
                 (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
        )
        .bind(device_id)
        .bind(seq)
        .bind(format!("hash-{device_id}-{seq}"))
        .bind(op_type)
        .bind(payload)
        .bind(created_at)
        .bind(block_id)
        .execute(pool)
        .await
        .unwrap();
    }

    /// An ApplyOp row past BOTH give-up thresholds
    /// must NOT be retired — the apply cursor has already leapt past the
    /// dropped seq, so this row is the only remaining recovery net. The op
    /// payload is deliberately invalid (`{}`) so the re-enqueued apply fails
    /// and `clear_on_success` can never race the row away.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_keeps_apply_op_rows_past_give_up_thresholds_621() {
        use crate::materializer::Materializer;
        use std::sync::atomic::Ordering;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        insert_sweep_op(
            &pool,
            "dev-621",
            1,
            "create_block",
            "{}", // invalid payload → the re-applied op keeps failing
            "BLK621KEEP",
            agaric_store::db::now_ms(),
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let stale_created = agaric_store::db::now_ms() - (GIVE_UP_AGE_DAYS + 1) * 86_400_000;
        let attempts = MAX_ATTEMPTS + 3;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:1:dev-621",
            attempts,
            stale_created,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "an over-threshold ApplyOp row must still be re-enqueued (#621)"
        );
        let giveups = mat
            .metrics()
            .retry_queue_giveup_total
            .load(Ordering::Relaxed);
        assert_eq!(
            giveups, 0,
            "ApplyOp rows are exempt from the give-up triggers (#621)"
        );
        // Drain the (failing) re-apply, then confirm the row survived.
        mat.flush_foreground().await.unwrap();
        let remaining: i64 = sqlx::query_scalar!(
            "SELECT COUNT(*) as \"n!: i64\" FROM materializer_retry_queue \
             WHERE task_kind = 'ApplyOp:1:dev-621'"
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            remaining, 1,
            "the ApplyOp row must survive until durable success (#621)"
        );
        mat.shutdown();
    }

    /// The FOREGROUND ApplyOp lease is pinned to the Failure ladder.
    ///
    /// `sweep_apply_op_row` hardcodes `BackoffClass::Failure` where its
    /// background sibling reads `BackoffClass::of(row.last_error)`. Nothing
    /// pinned that constant: swapping it to `Shed` left every engine and app
    /// test green, and because `lease_entry` RESTARTS `attempts` on `Shed` the
    /// swap also silently reset a persisted row's attempt count. Every other
    /// `next_attempt_at` assertion in this file pins `record_failure`, never
    /// the sweep's own lease.
    ///
    /// `attempts` is seeded past the cap on purpose. Both ladders' first rungs
    /// are 1 minute, so a low attempt count cannot tell them apart; at the cap
    /// they are an hour and five minutes.
    ///
    /// Both assertions have to survive a second writer: `sweep_apply_op_row`
    /// enqueues before it leases, so the foreground consumer can land its own
    /// `record_failure` for the (deliberately invalid) op at any point up to
    /// the read. That write only ever raises `attempts` (to 14, the same
    /// capped rung), and it re-derives the same capped hour from its own
    /// clock — so the `next_attempt_at` window is anchored to the read rather
    /// than to the sweep, and holds whichever of the two writes lands last.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_leases_a_foreground_apply_op_row_on_the_failure_ladder_4208() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        insert_sweep_op(
            &pool,
            "dev-4208",
            1,
            "create_block",
            "{}", // invalid payload → the re-applied op fails, so the row is
            // never cleared out from under the read below
            "BLK4208LEASE",
            agaric_store::db::now_ms(),
        )
        .await;

        let attempts = MAX_ATTEMPTS + 3;
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:1:dev-4208",
            attempts,
            past,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let before = agaric_store::db::now_ms();
        assert_eq!(
            sweep_once(&pool, &pool, &mat).await.unwrap(),
            1,
            "the ApplyOp row must be re-enqueued so the lease fires"
        );

        let row = sqlx::query!(
            "SELECT attempts AS \"attempts!: i64\", \
                    next_attempt_at AS \"next_attempt_at!: i64\" \
             FROM materializer_retry_queue \
             WHERE task_kind = 'ApplyOp:1:dev-4208'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let read_at = agaric_store::db::now_ms();

        assert!(
            row.attempts >= attempts,
            "the lease must not restart attempts — that is the Shed ladder's \
             behaviour, and it would reset this row's execution budget \
             (attempts {} < {attempts})",
            row.attempts,
        );
        let failure_cap = backoff_delay_for(attempts, BackoffClass::Failure).num_milliseconds();
        assert_eq!(
            failure_cap, 3_600_000,
            "the Failure ladder caps at one hour"
        );
        assert!(
            row.next_attempt_at >= before + failure_cap
                && row.next_attempt_at <= read_at + failure_cap,
            "the lease must defer by the Failure ladder's capped hour, not by \
             the Shed ladder's five minutes: next_attempt_at {} is not in \
             [{}, {}]",
            row.next_attempt_at,
            before + failure_cap,
            read_at + failure_cap,
        );
        mat.shutdown();
    }

    /// An ApplyOp row whose op_log row no longer exists (compacted /
    /// corrupted) is permanent — the sweeper retires it instead of erroring
    /// on every sweep forever.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_when_op_log_row_missing_621() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:42:dev-gone",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 0, "nothing to re-enqueue — the op row is gone");
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "an ApplyOp row without a backing op_log row must be retired (#621)"
        );
        mat.shutdown();
    }

    /// An ApplyOp superseded by a LATER
    /// `purge_block` of the same block must be retired, not re-applied —
    /// re-applying would resurrect user-destroyed data (`INSERT OR IGNORE`
    /// projection with no purge check + engine node recreation).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_superseded_by_purge_621() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // The failed-then-persisted create, and the later successful purge.
        insert_sweep_op(
            &pool,
            "dev-621p",
            1,
            "create_block",
            r#"{"block_id":"BLK621PURGED","block_type":"content","content":"x","parent_id":null,"position":1}"#,
            "BLK621PURGED",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-621p",
            2,
            "purge_block",
            r#"{"block_id":"BLK621PURGED"}"#,
            "BLK621PURGED",
            t0 + 1000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:1:dev-621p",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 0, "a purge-superseded ApplyOp must not be re-enqueued");
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(remaining, 0, "the superseded row must be retired (#621)");

        // The purged block must NOT have been resurrected.
        let resurrected: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'BLK621PURGED'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            resurrected, 0,
            "sweeping must not re-insert a block a later purge destroyed (#621)"
        );
        mat.shutdown();
    }

    /// A stale
    /// `edit_block` ApplyOp row that is superseded by a LATER `edit_block` on
    /// the same block must be retired, not re-applied — re-applying would
    /// regress the newer content (`apply_edit_block_via_loro` splices
    /// `to_text` and projects the snapshot, overwriting SQL/engine state).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_superseded_by_later_edit_850() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // The block exists with the NEWER content (what the later edit
        // produced and the user observed). The sweep must preserve it.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content) \
             VALUES ('BLK850EDIT', 'content', 'NEW content')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let t0 = agaric_store::db::now_ms() - 60_000;
        // seq 1: the failed-then-persisted STALE edit_block.
        insert_sweep_op(
            &pool,
            "dev-850e",
            1,
            "edit_block",
            r#"{"block_id":"BLK850EDIT","to_text":"STALE content"}"#,
            "BLK850EDIT",
            t0,
        )
        .await;
        // seq 2: the LATER edit_block that already won under strict LWW.
        insert_sweep_op(
            &pool,
            "dev-850e",
            2,
            "edit_block",
            r#"{"block_id":"BLK850EDIT","to_text":"NEW content"}"#,
            "BLK850EDIT",
            t0 + 1000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:1:dev-850e",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "an edit-superseded ApplyOp must not be re-enqueued (#850)"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "the superseded edit row must be retired (#850)"
        );

        // The newer content must be PRESERVED — the stale edit was dropped.
        let content: String =
            sqlx::query_scalar("SELECT content FROM blocks WHERE id = 'BLK850EDIT'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            content, "NEW content",
            "sweeping a stale edit must not regress content a later edit produced (#850)"
        );
        mat.shutdown();
    }

    /// The LWW comparison is STRICT — an `edit_block` is
    /// never superseded by ITSELF. With no later edit present, the lone stale
    /// edit row is re-enqueued normally (not retired by the new gate).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_lone_edit_not_self_superseded_850() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-850s",
            1,
            "edit_block",
            r#"{"block_id":"BLK850SOLO","to_text":"only edit"}"#,
            "BLK850SOLO",
            t0,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:1:dev-850s",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a lone edit (no later edit) must be re-enqueued — the gate is strict (#850)"
        );
        mat.shutdown();
    }

    // ---------------------------------------------------------------
    // The WRITE-SLOT gate (`ApplyOpSweepDisposition::
    // SupersededByNewerOp`). Each test names the ONE gate arm it pins;
    // the deterministic discriminators are the pair
    // (sweep return count, remaining retry rows): a RETIRED row is
    // (0, 0), a RE-ENQUEUED row is (1, 1 — leased, not cleared), and a
    // transient error would be (0, 1). Post-state assertions on `blocks`
    // are corroborating only.
    // ---------------------------------------------------------------

    /// Seed one persisted ApplyOp retry row for `(device_id, seq)`, due now.
    async fn seed_apply_op_retry_row(pool: &SqlitePool, device_id: &str, seq: i64) {
        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        let task_kind = format!("ApplyOp:{seq}:{device_id}");
        sqlx::query(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind("__APPLY_OP__")
        .bind(&task_kind)
        .bind(1_i64)
        .bind(recent)
        .bind(past)
        .execute(pool)
        .await
        .unwrap();
    }

    /// A
    /// `set_property(todo_state = DONE)` fails twice under WAL contention and
    /// is persisted as an ApplyOp row. The user then sets `todo_state = TODO`,
    /// which applies normally. Up to an hour later the sweeper must NOT
    /// re-apply `DONE` — the projection is an unguarded
    /// `UPDATE blocks SET todo_state = ?` with no `created_at` comparison, so
    /// re-applying would silently flip the user's completed state back in both
    /// the engine and SQL and export the regression over sync.
    ///
    /// Pins the `WriteSlot::Property` arm.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_stale_set_property_superseded_by_later_set_property_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // The block carries the value the user observed (the LATER op's).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, todo_state) \
             VALUES ('BLK3294PROP', 'content', 'task', 'TODO')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let t0 = agaric_store::db::now_ms() - 60_000;
        // seq 1: the failed-then-persisted STALE set_property(todo_state=DONE).
        insert_sweep_op(
            &pool,
            "dev-3294p",
            1,
            "set_property",
            r#"{"block_id":"BLK3294PROP","key":"todo_state","value_text":"DONE","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294PROP",
            t0,
        )
        .await;
        // seq 2: the LATER set_property(todo_state=TODO) that already won.
        insert_sweep_op(
            &pool,
            "dev-3294p",
            2,
            "set_property",
            r#"{"block_id":"BLK3294PROP","key":"todo_state","value_text":"TODO","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294PROP",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294p", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "a slot-superseded set_property must NOT be re-enqueued (#3294)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the slot-superseded set_property row must be RETIRED, not left pending (#3294)"
        );
        let todo_state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = 'BLK3294PROP'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            todo_state.as_deref(),
            Some("TODO"),
            "sweeping a stale set_property must not flip the user's newer todo_state back (#3294)"
        );
        mat.shutdown();
    }

    /// `set_property` and
    /// `delete_property` write OPPOSITE VALUES into the SAME `(block_id, key)`
    /// slot — a value, and absence — exactly as two `edit_block`s write
    /// opposite content into the content slot. So each must supersede the
    /// other. Gating only same-op-type would leave both of these regressions
    /// live.
    ///
    /// Pins the cross-type `op_type IN ('set_property','delete_property')`
    /// half of the `WriteSlot::Property` arm.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_property_ops_superseded_across_op_types_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // (a) stale set_property superseded by a later delete_property.
        insert_sweep_op(
            &pool,
            "dev-3294x",
            1,
            "set_property",
            r#"{"block_id":"BLK3294XA","key":"priority","value_text":"A","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294XA",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294x",
            2,
            "delete_property",
            r#"{"block_id":"BLK3294XA","key":"priority"}"#,
            "BLK3294XA",
            t0 + 1000,
        )
        .await;
        // (b) stale delete_property superseded by a later set_property.
        insert_sweep_op(
            &pool,
            "dev-3294x",
            3,
            "delete_property",
            r#"{"block_id":"BLK3294XB","key":"due_date"}"#,
            "BLK3294XB",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294x",
            4,
            "set_property",
            r#"{"block_id":"BLK3294XB","key":"due_date","value_text":null,"value_num":null,"value_date":"2026-01-01","value_ref":null,"value_bool":null}"#,
            "BLK3294XB",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294x", 1).await;
        seed_apply_op_retry_row(&pool, "dev-3294x", 3).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "neither cross-type property op may be re-enqueued: set_property and \
             delete_property write the same (block_id, key) slot (#3294)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "both cross-type-superseded property rows must be RETIRED (#3294)"
        );
        mat.shutdown();
    }

    /// A later `set_property` on a DIFFERENT
    /// key does NOT write this op's slot, so the stale op must still
    /// re-apply. This is the assertion that distinguishes the implemented
    /// `(block_id, key)` gate from a coarser "any later property op on this
    /// block" gate, which would silently DROP the user's other property.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_set_property_when_later_op_writes_another_key_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294k",
            1,
            "set_property",
            r#"{"block_id":"BLK3294KEY","key":"todo_state","value_text":"DONE","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294KEY",
            t0,
        )
        .await;
        // Later, but a DIFFERENT key — a different slot.
        insert_sweep_op(
            &pool,
            "dev-3294k",
            2,
            "set_property",
            r#"{"block_id":"BLK3294KEY","key":"priority","value_text":"A","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294KEY",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294k", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a later property op on a DIFFERENT key must not retire this op — the \
             gate is keyed on (block_id, key), not on op type (#3294)"
        );
        mat.shutdown();
    }

    /// The LWW
    /// comparison is STRICT, so a lone `set_property` is never superseded by
    /// ITSELF and must be re-enqueued normally.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_lone_set_property_not_self_superseded_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294s",
            1,
            "set_property",
            r#"{"block_id":"BLK3294SOLO","key":"todo_state","value_text":"DONE","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK3294SOLO",
            t0,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294s", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a lone set_property (no later op on the slot) must be re-enqueued — \
             the gate is strict (#3294)"
        );
        mat.shutdown();
    }

    /// A lone `purge_block` is not later than itself, so the purge gate
    /// leaves it to be re-applied.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_lone_purge_block_not_self_superseded() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-lonepurge",
            1,
            "purge_block",
            r#"{"block_id":"BLKLONEPURGE"}"#,
            "BLKLONEPURGE",
            t0,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-lonepurge", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a lone purge_block (no later purge of the block) must be re-enqueued: \
             the purge gate is strict"
        );
        mat.shutdown();
    }

    const FWD_SPACE: &str = "01HZ0000000000000000000FS1";
    const FWD_BLOCK: &str = "01HZ0000000000000000000FB1";
    const FWD_DEV: &str = "dev-forward";

    /// A space, a block in it, and a `set_property(project = review)` at seq
    /// 1 of [`FWD_DEV`]; returns the op's `created_at`.
    async fn seed_parked_set_property(pool: &SqlitePool) -> i64 {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES ('01HZ0000000000000000000FB1', 'page', 'X', '01HZ0000000000000000000FB1', ?1)",
        ] {
            sqlx::query(sql)
                .bind(FWD_SPACE)
                .execute(pool)
                .await
                .unwrap();
        }
        let t0 = agaric_store::db::now_ms() - 60_000;
        let set = format!(
            r#"{{"block_id":"{FWD_BLOCK}","key":"project","value_text":"review","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}}"#
        );
        insert_sweep_op(pool, FWD_DEV, 1, "set_property", &set, FWD_BLOCK, t0).await;
        t0
    }

    async fn log_key_rename(pool: &SqlitePool, seq: i64, at: i64, old: &str, new: &str) {
        let rename = format!(r#"{{"space_id":"{FWD_SPACE}","old_key":"{old}","new_key":"{new}"}}"#);
        insert_sweep_op(
            pool,
            FWD_DEV,
            seq,
            "rename_property_key",
            &rename,
            FWD_SPACE,
            at,
        )
        .await;
    }

    async fn held_text(pool: &SqlitePool) -> Vec<(String, String)> {
        sqlx::query_as(
            "SELECT key, value_text FROM block_properties WHERE block_id = ? ORDER BY key",
        )
        .bind(FWD_BLOCK)
        .fetch_all(pool)
        .await
        .unwrap()
    }

    async fn parked_record(pool: &SqlitePool, seq: i64) -> agaric_store::op_log::OpRecord {
        sqlx::query_as(
            "SELECT device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id \
             FROM op_log WHERE device_id = ? AND seq = ?",
        )
        .bind(FWD_DEV)
        .bind(seq)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// A `set_property` parked across a rename of its key lands under the new
    /// key: under its own it would bring the renamed key back on this block.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_applies_a_parked_set_property_under_its_renamed_key() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let t0 = seed_parked_set_property(&pool).await;
        log_key_rename(&pool, 2, t0 + 1000, "project", "area").await;
        seed_apply_op_retry_row(&pool, FWD_DEV, 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 1, "the rename is no gate: the op re-applies");
        mat.flush_foreground().await.unwrap();

        assert_eq!(
            held_text(&pool).await,
            vec![("area".to_owned(), "review".to_owned())],
            "the value lands under the key the space renamed it to"
        );
        mat.shutdown();
    }

    /// A later write under the renamed key supersedes the parked op, as one
    /// under its own key does.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_a_parked_set_property_superseded_under_its_renamed_key() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let t0 = seed_parked_set_property(&pool).await;
        log_key_rename(&pool, 2, t0 + 1000, "project", "area").await;
        let later = format!(
            r#"{{"block_id":"{FWD_BLOCK}","key":"area","value_text":"newer","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}}"#
        );
        insert_sweep_op(
            &pool,
            FWD_DEV,
            3,
            "set_property",
            &later,
            FWD_BLOCK,
            t0 + 2000,
        )
        .await;
        seed_apply_op_retry_row(&pool, FWD_DEV, 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(n, 0, "the later write under the new key already won");
        assert_eq!(pending_count(&pool).await.unwrap(), 0, "the row is retired");
        mat.shutdown();
    }

    /// The forwarded op: the key through a rename, a select's value and a
    /// list's items through an option rename of the key as walked so far, and
    /// a delete's key alone.
    #[tokio::test]
    async fn a_parked_property_op_follows_key_and_option_renames() {
        let (pool, _dir) = test_pool().await;
        let t0 = seed_parked_set_property(&pool).await;
        let list = format!(
            r#"{{"block_id":"{FWD_BLOCK}","key":"project","value_text":null,"value_num":null,"value_date":null,"value_ref":null,"value_bool":null,"value_list":["draft","review"]}}"#
        );
        insert_sweep_op(&pool, FWD_DEV, 2, "set_property", &list, FWD_BLOCK, t0).await;
        let delete = format!(r#"{{"block_id":"{FWD_BLOCK}","key":"project"}}"#);
        insert_sweep_op(&pool, FWD_DEV, 3, "delete_property", &delete, FWD_BLOCK, t0).await;
        log_key_rename(&pool, 4, t0 + 1000, "project", "area").await;
        let option = format!(
            r#"{{"space_id":"{FWD_SPACE}","key":"area","old_option":"review","new_option":"in_review"}}"#
        );
        insert_sweep_op(
            &pool,
            FWD_DEV,
            5,
            "rename_property_option",
            &option,
            FWD_SPACE,
            t0 + 2000,
        )
        .await;

        let mut forwarded = Vec::new();
        for seq in 1..=3 {
            let (record, moved) = forwarded_property_op(&pool, parked_record(&pool, seq).await)
                .await
                .unwrap();
            assert!(moved, "seq {seq} moved to the renamed key");
            forwarded.push(serde_json::from_str::<serde_json::Value>(&record.payload).unwrap());
        }
        assert_eq!(forwarded[0]["key"], "area");
        assert_eq!(forwarded[0]["value_text"], "in_review");
        assert_eq!(forwarded[1]["key"], "area");
        assert_eq!(
            forwarded[1]["value_list"],
            serde_json::json!(["draft", "in_review"])
        );
        assert_eq!(
            forwarded[2],
            serde_json::json!({"block_id": FWD_BLOCK, "key": "area"})
        );
    }

    /// With nothing to follow, and for an op or a payload it does not read,
    /// the record comes back byte for byte.
    #[tokio::test]
    async fn an_op_with_nothing_to_follow_comes_back_as_logged() {
        let (pool, _dir) = test_pool().await;
        let t0 = seed_parked_set_property(&pool).await;
        let delete = format!(r#"{{"block_id":"{FWD_BLOCK}","key":"project"}}"#);
        insert_sweep_op(&pool, FWD_DEV, 2, "delete_property", &delete, FWD_BLOCK, t0).await;
        insert_sweep_op(&pool, FWD_DEV, 3, "set_property", "{}", FWD_BLOCK, t0).await;
        insert_sweep_op(&pool, FWD_DEV, 4, "delete_property", "{}", FWD_BLOCK, t0).await;
        let tag = format!(r#"{{"block_id":"{FWD_BLOCK}","tag_id":"{FWD_SPACE}"}}"#);
        insert_sweep_op(&pool, FWD_DEV, 5, "add_tag", &tag, FWD_BLOCK, t0).await;
        // A rename of another key moves none of them.
        log_key_rename(&pool, 6, t0 + 1000, "stage", "phase").await;

        for seq in 1..=5 {
            let logged = parked_record(&pool, seq).await;
            let (record, moved) = forwarded_property_op(&pool, logged.clone()).await.unwrap();
            assert!(!moved, "seq {seq} has nothing to follow");
            assert_eq!(
                record.payload, logged.payload,
                "seq {seq} keeps its payload"
            );
        }
    }

    /// A stale `add_tag`
    /// superseded by a LATER `remove_tag` on the same `(block_id, tag_id)`.
    /// `block_tags` is a bare `(block_id, tag_id)` PRIMARY KEY with no
    /// `inherited` discriminator (migration 0061), so membership is a single
    /// boolean slot and the two ops write `true` / `false` into it. This is
    /// the case a same-op-type-only gate could never catch.
    ///
    /// Pins the `WriteSlot::TagMembership` arm.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_stale_add_tag_superseded_by_later_remove_tag_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294t",
            1,
            "add_tag",
            r#"{"block_id":"BLK3294TAG","tag_id":"TAG3294A"}"#,
            "BLK3294TAG",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294t",
            2,
            "remove_tag",
            r#"{"block_id":"BLK3294TAG","tag_id":"TAG3294A"}"#,
            "BLK3294TAG",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294t", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "a stale add_tag superseded by a later remove_tag on the same tag must \
             NOT be re-enqueued — the removed tag would reappear (#3294)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the tag-superseded row must be RETIRED (#3294)"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM block_tags WHERE block_id = 'BLK3294TAG'"
            )
            .fetch_one(&pool)
            .await
            .unwrap(),
            0,
            "the tag the user removed must stay removed (#3294)"
        );
        mat.shutdown();
    }

    /// The mirror: a stale `remove_tag` superseded by a LATER `add_tag` on
    /// the same `(block_id, tag_id)`. Re-applying it would take off the tag
    /// the user put back.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_stale_remove_tag_superseded_by_later_add_tag() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-tagmirror",
            1,
            "remove_tag",
            r#"{"block_id":"BLKTAGMIRROR","tag_id":"TAGMIRROR"}"#,
            "BLKTAGMIRROR",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-tagmirror",
            2,
            "add_tag",
            r#"{"block_id":"BLKTAGMIRROR","tag_id":"TAGMIRROR"}"#,
            "BLKTAGMIRROR",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-tagmirror", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "a stale remove_tag superseded by a later add_tag on the same tag must \
             NOT be re-enqueued: the re-added tag would disappear"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the tag-superseded row must be RETIRED"
        );
        mat.shutdown();
    }

    /// A later tag op on a DIFFERENT `tag_id`
    /// writes a different membership slot and must NOT retire this op —
    /// otherwise removing tag B would silently drop a pending add of tag A.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_add_tag_when_later_op_targets_another_tag_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294u",
            1,
            "add_tag",
            r#"{"block_id":"BLK3294TAG2","tag_id":"TAG3294A"}"#,
            "BLK3294TAG2",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294u",
            2,
            "remove_tag",
            r#"{"block_id":"BLK3294TAG2","tag_id":"TAG3294B"}"#,
            "BLK3294TAG2",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294u", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a later tag op on a DIFFERENT tag_id must not retire this op — the gate \
             is keyed on (block_id, tag_id) (#3294)"
        );
        mat.shutdown();
    }

    /// A stale move superseded by a LATER move on the
    /// same block. A move's write set is exactly the block's tree position
    /// (effective parent + sibling slot), and `apply_move_block_via_loro`
    /// writes it into the engine by per-key REGISTER LWW — last-APPLIED wins,
    /// not `created_at` LWW — then densely reprojects BOTH the old and new
    /// sibling groups. So a stale re-apply regresses this block's parent and
    /// the ordering of two whole sibling groups. A later move rewrites all of
    /// it, so it fully supersedes.
    ///
    /// Pins the `WriteSlot::TreePosition` arm.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_stale_move_block_superseded_by_later_move_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294m",
            1,
            "move_block",
            r#"{"block_id":"BLK3294MOVE","new_parent_id":"PARENTOLD","new_position":1,"new_index":0}"#,
            "BLK3294MOVE",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294m",
            2,
            "move_block",
            r#"{"block_id":"BLK3294MOVE","new_parent_id":"PARENTNEW","new_position":1,"new_index":0}"#,
            "BLK3294MOVE",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294m", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "a stale move superseded by a later move on the same block must NOT be \
             re-enqueued — the block would jump back to its old parent (#3294)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the move-superseded row must be RETIRED (#3294)"
        );
        mat.shutdown();
    }

    /// A
    /// `create_block` is NOT retired by a later `move_block` on the same
    /// block. A move writes only the position slot; a create writes
    /// `{existence, type, content, position}` — a strict SUPERSET. Retiring
    /// the create because the block was later moved would mean the block never
    /// exists at all. This pins the deliberate `OpType::CreateBlock => None`
    /// arm of `WriteSlot::of`, i.e. that the gate is "the later op writes the
    /// WHOLE of what this op writes", not merely "some overlap".
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_create_block_despite_later_move_3294() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-3294c",
            1,
            "create_block",
            r#"{"block_id":"BLK3294CREATE","block_type":"content","content":"x","parent_id":null,"position":1}"#,
            "BLK3294CREATE",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-3294c",
            2,
            "move_block",
            r#"{"block_id":"BLK3294CREATE","new_parent_id":null,"new_position":1,"new_index":0}"#,
            "BLK3294CREATE",
            t0 + 1000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-3294c", 1).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a create_block must NOT be retired by a later move — a move supersedes \
             only the position slot, and the create also creates the block (#3294)"
        );
        mat.shutdown();
    }

    /// A persisted child `edit_block` swept AFTER an ANCESTOR was
    /// purged must be RETIRED, not re-applied. A `purge_block` writes a single
    /// op_log row for the subtree root only (the descendant removal is a SQL
    /// cascade with no per-descendant op_log rows), so the same-block purge
    /// gate cannot see it — the ancestor-lineage gate must. Re-applying would
    /// resurrect an orphan under a user-destroyed subtree.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_superseded_by_ancestor_purge_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // create ANCESTOR (root, parent_id null).
        insert_sweep_op(
            &pool,
            "dev-2212a",
            1,
            "create_block",
            r#"{"block_id":"ANCESTOR2212A","block_type":"content","content":"a","parent_id":null,"position":1}"#,
            "ANCESTOR2212A",
            t0,
        )
        .await;
        // create CHILD under the ancestor.
        insert_sweep_op(
            &pool,
            "dev-2212a",
            2,
            "create_block",
            r#"{"block_id":"CHILD2212A","block_type":"content","content":"c","parent_id":"ANCESTOR2212A","position":1}"#,
            "CHILD2212A",
            t0,
        )
        .await;
        // seq 3: the failed-then-persisted edit of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212a",
            3,
            "edit_block",
            r#"{"block_id":"CHILD2212A","to_text":"edited child"}"#,
            "CHILD2212A",
            t0,
        )
        .await;
        // seq 4: LATER purge of the ANCESTOR — its cascade physically removed
        // the child with NO op_log row targeting the child.
        insert_sweep_op(
            &pool,
            "dev-2212a",
            4,
            "purge_block",
            r#"{"block_id":"ANCESTOR2212A"}"#,
            "ANCESTOR2212A",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:3:dev-2212a",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "an ancestor-purge-superseded ApplyOp must NOT be re-enqueued (#2212)"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "the ancestor-purge-superseded row must be retired (#2212)"
        );
        mat.shutdown();
    }

    /// The purged block is the swept block's great-grandparent, so the
    /// lineage walk has to keep climbing past the parent and the grandparent
    /// to find the purge.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_superseded_by_purge_of_a_distant_ancestor() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // ROOT → MID → PARENT → LEAF, each created under the one before.
        for (seq, block, parent) in [
            (1, "ROOTDISTANT", "null"),
            (2, "MIDDISTANT", r#""ROOTDISTANT""#),
            (3, "PARENTDISTANT", r#""MIDDISTANT""#),
            (4, "LEAFDISTANT", r#""PARENTDISTANT""#),
        ] {
            let payload = format!(
                r#"{{"block_id":"{block}","block_type":"content","content":"x","parent_id":{parent},"position":1}}"#
            );
            insert_sweep_op(
                &pool,
                "dev-distant",
                seq,
                "create_block",
                &payload,
                block,
                t0,
            )
            .await;
        }
        // The failed-then-persisted edit of the LEAF (the swept op).
        insert_sweep_op(
            &pool,
            "dev-distant",
            5,
            "edit_block",
            r#"{"block_id":"LEAFDISTANT","to_text":"edited leaf"}"#,
            "LEAFDISTANT",
            t0,
        )
        .await;
        // The LATER purge of the ROOT, whose cascade removed the leaf.
        insert_sweep_op(
            &pool,
            "dev-distant",
            6,
            "purge_block",
            r#"{"block_id":"ROOTDISTANT"}"#,
            "ROOTDISTANT",
            t0 + 2000,
        )
        .await;
        seed_apply_op_retry_row(&pool, "dev-distant", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "an op under a purged great-grandparent must NOT be re-enqueued"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the ancestor-purge-superseded row must be retired"
        );
        mat.shutdown();
    }

    /// An UNRELATED later purge of a DIFFERENT subtree must NOT
    /// retire the record — the ancestry gate matches only purges of THIS
    /// block's own create-op lineage, so a create/edit whose real ancestors
    /// are untouched still re-applies.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_apply_op_when_unrelated_subtree_purged_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // The block's real lineage: ANCESTOR -> CHILD (never purged).
        insert_sweep_op(
            &pool,
            "dev-2212b",
            1,
            "create_block",
            r#"{"block_id":"ANCESTOR2212B","block_type":"content","content":"a","parent_id":null,"position":1}"#,
            "ANCESTOR2212B",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212b",
            2,
            "create_block",
            r#"{"block_id":"CHILD2212B","block_type":"content","content":"c","parent_id":"ANCESTOR2212B","position":1}"#,
            "CHILD2212B",
            t0,
        )
        .await;
        // seq 3: the failed-then-persisted edit of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212b",
            3,
            "edit_block",
            r#"{"block_id":"CHILD2212B","to_text":"edited child"}"#,
            "CHILD2212B",
            t0,
        )
        .await;
        // seq 4/5: an UNRELATED root and its LATER purge — NOT an ancestor of
        // CHILD2212B.
        insert_sweep_op(
            &pool,
            "dev-2212b",
            4,
            "create_block",
            r#"{"block_id":"UNRELATED2212B","block_type":"content","content":"u","parent_id":null,"position":2}"#,
            "UNRELATED2212B",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212b",
            5,
            "purge_block",
            r#"{"block_id":"UNRELATED2212B"}"#,
            "UNRELATED2212B",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:3:dev-2212b",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a record whose real lineage is untouched must re-enqueue despite \
             an unrelated later purge (#2212)"
        );
        mat.shutdown();
    }

    /// The pre-existing SAME-block purge supersession still fires
    /// with the ancestor gate in place — a lineage-carrying create whose OWN
    /// block is later purged is retired via the same-block gate (returned
    /// early, before the ancestor gate is even reached).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_same_block_purge_still_works_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // Ancestor create present (so the ancestry walk has data), but the
        // purge below targets the CHILD itself, not the ancestor.
        insert_sweep_op(
            &pool,
            "dev-2212c",
            1,
            "create_block",
            r#"{"block_id":"ANCESTOR2212C","block_type":"content","content":"a","parent_id":null,"position":1}"#,
            "ANCESTOR2212C",
            t0,
        )
        .await;
        // seq 2: the failed-then-persisted create of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212c",
            2,
            "create_block",
            r#"{"block_id":"CHILD2212C","block_type":"content","content":"c","parent_id":"ANCESTOR2212C","position":1}"#,
            "CHILD2212C",
            t0,
        )
        .await;
        // seq 3: LATER purge of the CHILD ITSELF (same-block supersession).
        insert_sweep_op(
            &pool,
            "dev-2212c",
            3,
            "purge_block",
            r#"{"block_id":"CHILD2212C"}"#,
            "CHILD2212C",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:2:dev-2212c",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "same-block purge supersession must still retire the row (#2212 regression guard)"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "the same-block-purge-superseded row must be retired (#2212)"
        );
        mat.shutdown();
    }

    /// A block MOVED INTO a subtree whose root is later purged must
    /// be retired. Its create op's `parent_id` points at the ORIGINAL parent
    /// (never purged); only the latest `move_block`'s `new_parent_id` reaches
    /// the actually-purged ancestor. A create-op-only lineage walk misses this
    /// and re-applies — resurrecting an orphan under user-destroyed data.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_apply_op_when_block_moved_into_purged_subtree_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        // Two roots: the block is created under OLD, then moved under NEW.
        insert_sweep_op(
            &pool,
            "dev-2212d",
            1,
            "create_block",
            r#"{"block_id":"OLDPARENT2212D","block_type":"content","content":"o","parent_id":null,"position":1}"#,
            "OLDPARENT2212D",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212d",
            2,
            "create_block",
            r#"{"block_id":"NEWPARENT2212D","block_type":"content","content":"n","parent_id":null,"position":2}"#,
            "NEWPARENT2212D",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212d",
            3,
            "create_block",
            r#"{"block_id":"CHILD2212D","block_type":"content","content":"c","parent_id":"OLDPARENT2212D","position":1}"#,
            "CHILD2212D",
            t0,
        )
        .await;
        // seq 4: the failed-then-persisted edit of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212d",
            4,
            "edit_block",
            r#"{"block_id":"CHILD2212D","to_text":"edited child"}"#,
            "CHILD2212D",
            t0,
        )
        .await;
        // seq 5: CHILD moved OLDPARENT → NEWPARENT.
        insert_sweep_op(
            &pool,
            "dev-2212d",
            5,
            "move_block",
            r#"{"block_id":"CHILD2212D","new_parent_id":"NEWPARENT2212D","new_position":1}"#,
            "CHILD2212D",
            t0 + 1000,
        )
        .await;
        // seq 6: LATER purge of NEWPARENT — the block's EFFECTIVE (post-move)
        // ancestor. Its cascade physically removed the child.
        insert_sweep_op(
            &pool,
            "dev-2212d",
            6,
            "purge_block",
            r#"{"block_id":"NEWPARENT2212D"}"#,
            "NEWPARENT2212D",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:4:dev-2212d",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "a record whose block was MOVED INTO a later-purged subtree must \
             NOT be re-enqueued (#2212 move-aware lineage)"
        );
        let remaining = pending_count(&pool).await.unwrap();
        assert_eq!(
            remaining, 0,
            "the moved-into-purged-subtree row must be retired (#2212)"
        );
        mat.shutdown();
    }

    /// A block MOVED OUT of a subtree whose root is later purged
    /// must RE-APPLY. Its create op's `parent_id` points at the purged parent,
    /// but the block lives elsewhere (post-move) — a create-op-only lineage
    /// walk would WRONGLY RETIRE this legitimate record (silent data loss,
    /// strictly worse than a wrong re-apply).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_apply_op_when_block_moved_out_of_purged_subtree_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-2212e",
            1,
            "create_block",
            r#"{"block_id":"OLDPARENT2212E","block_type":"content","content":"o","parent_id":null,"position":1}"#,
            "OLDPARENT2212E",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212e",
            2,
            "create_block",
            r#"{"block_id":"NEWPARENT2212E","block_type":"content","content":"n","parent_id":null,"position":2}"#,
            "NEWPARENT2212E",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212e",
            3,
            "create_block",
            r#"{"block_id":"CHILD2212E","block_type":"content","content":"c","parent_id":"OLDPARENT2212E","position":1}"#,
            "CHILD2212E",
            t0,
        )
        .await;
        // seq 4: the failed-then-persisted edit of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212e",
            4,
            "edit_block",
            r#"{"block_id":"CHILD2212E","to_text":"edited child"}"#,
            "CHILD2212E",
            t0,
        )
        .await;
        // seq 5: CHILD moved OUT: OLDPARENT → NEWPARENT.
        insert_sweep_op(
            &pool,
            "dev-2212e",
            5,
            "move_block",
            r#"{"block_id":"CHILD2212E","new_parent_id":"NEWPARENT2212E","new_position":1}"#,
            "CHILD2212E",
            t0 + 1000,
        )
        .await;
        // seq 6: LATER purge of the ORIGINAL parent — no longer an ancestor.
        insert_sweep_op(
            &pool,
            "dev-2212e",
            6,
            "purge_block",
            r#"{"block_id":"OLDPARENT2212E"}"#,
            "OLDPARENT2212E",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:4:dev-2212e",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a record whose block was MOVED OUT of the later-purged subtree \
             must re-enqueue — retiring it would silently drop a legitimate \
             edit (#2212 move-aware lineage)"
        );
        mat.shutdown();
    }

    /// A block moved to ROOT (`new_parent_id = null`) whose ORIGINAL
    /// parent is later purged must RE-APPLY. Guards the COALESCE footgun: a
    /// null `new_parent_id` must terminate the ancestry chain, NOT fall back to
    /// the stale create-op parent (which would wrongly retire the record).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_apply_op_when_block_moved_to_root_2212() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-2212f",
            1,
            "create_block",
            r#"{"block_id":"OLDPARENT2212F","block_type":"content","content":"o","parent_id":null,"position":1}"#,
            "OLDPARENT2212F",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-2212f",
            2,
            "create_block",
            r#"{"block_id":"CHILD2212F","block_type":"content","content":"c","parent_id":"OLDPARENT2212F","position":1}"#,
            "CHILD2212F",
            t0,
        )
        .await;
        // seq 3: the failed-then-persisted edit of the CHILD (the swept op).
        insert_sweep_op(
            &pool,
            "dev-2212f",
            3,
            "edit_block",
            r#"{"block_id":"CHILD2212F","to_text":"edited child"}"#,
            "CHILD2212F",
            t0,
        )
        .await;
        // seq 4: CHILD promoted to ROOT (new_parent_id null).
        insert_sweep_op(
            &pool,
            "dev-2212f",
            4,
            "move_block",
            r#"{"block_id":"CHILD2212F","new_parent_id":null,"new_position":1}"#,
            "CHILD2212F",
            t0 + 1000,
        )
        .await;
        // seq 5: LATER purge of the ORIGINAL parent — no longer an ancestor.
        insert_sweep_op(
            &pool,
            "dev-2212f",
            5,
            "purge_block",
            r#"{"block_id":"OLDPARENT2212F"}"#,
            "OLDPARENT2212F",
            t0 + 2000,
        )
        .await;

        let past = agaric_store::db::now_ms() - 5 * 60_000;
        let recent = agaric_store::db::now_ms();
        sqlx::query!(
            "INSERT INTO materializer_retry_queue \
                 (block_id, task_kind, attempts, created_at, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?)",
            "__APPLY_OP__",
            "ApplyOp:3:dev-2212f",
            1_i64,
            recent,
            past,
        )
        .execute(&pool)
        .await
        .unwrap();

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "a record whose block was moved to ROOT must re-enqueue — a null \
             new_parent_id terminates the chain, it does not fall back to the \
             stale create parent (#2212 move-aware lineage)"
        );
        mat.shutdown();
    }

    // ---------------------------------------------------------------
    // The sweep gates must use the CANONICAL
    // `(created_at, seq, device_id)` total order, not `(created_at,
    // device_id, seq)`.
    //
    // Both are total orders (`(device_id, seq)` is the `op_log` PK, so
    // neither can tie), but they rank a cross-device `created_at`
    // collision DIFFERENTLY. Every fixture below seeds exactly that
    // collision: two ops sharing a `created_at`, where the device with
    // the lexicographically SMALLER id carries the HIGHER `seq`.
    //
    // | op | device_id | seq |
    //   |----|------------|-----|
    // | A | `aaa-…` | 100 |
    // | B | `zzz-…` | 5 |
    //
    // `(created_at, seq, device_id)` ranks A newer (100 > 5); a
    // `(created_at, device_id, seq)` order would rank B newer (`zzz` > `aaa`).
    // Ids and seqs are pinned explicitly (not derived from a loop
    // counter) so a test can never pass because the fixture happened to
    // sort the same under both comparators.
    //
    // The discriminators are the existing pair (sweep return count,
    // remaining retry rows): RETIRED is (0, 0), RE-ENQUEUED is (1, _).
    //
    // NOTE the fixtures leave `is_replicated = 0` on both devices' rows,
    // matching the gates as written — the gate predicates do not filter
    // on `is_replicated` (unlike the `reverse::*` prior-value scans).
    // These tests pin the ORDER only.
    // ---------------------------------------------------------------

    /// The swept op is the
    /// CANONICAL winner of the collision, so it must be re-applied.
    ///
    /// Under a `(created_at, device_id, seq)` gate the `zzz` op would win
    /// on device id and the sweep would RETIRE the swept op — a write the rest
    /// of the system (`commands/history.rs`, `reverse/property_ops.rs`)
    /// regards as authoritative, silently dropped with no error.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_slot_op_that_wins_canonical_order_on_seq_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // ONE `created_at` for both ops — the collision is the whole point.
        let t = agaric_store::db::now_ms() - 60_000;

        // The swept op: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-4402slotwin",
            100,
            "set_property",
            r#"{"block_id":"BLK4402SLOTWIN","key":"todo_state","value_text":"DONE","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK4402SLOTWIN",
            t,
        )
        .await;
        // The competitor: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-4402slotwin",
            5,
            "set_property",
            r#"{"block_id":"BLK4402SLOTWIN","key":"todo_state","value_text":"TODO","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK4402SLOTWIN",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "aaa-4402slotwin", 100).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "#4402: the swept op wins the canonical (created_at, seq, device_id) \
             order (seq 100 > 5), so nothing supersedes it and it must be \
             re-enqueued. A (created_at, device_id, seq) gate ranks `zzz` above \
             `aaa` and silently DROPS this write"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            1,
            "#4402: a re-enqueued row is leased, not cleared — it must remain pending" // This is race-free against the live materializer consumer only
                                                                                       // because `seed_apply_op_retry_row` plants the row via raw SQL
                                                                                       // without seeding the pending-retry gauge, so `clear_on_success`
                                                                                       // takes its fast path and skips the DELETE. A future seeder that
                                                                                       // also bumps that gauge would make this assertion flaky rather
                                                                                       // than wrong — read it as depending on the seeder, not on timing.
        );
        mat.shutdown();
    }

    /// The swept op is the
    /// CANONICAL loser of the collision, so it must be retired.
    ///
    /// The mirror of the test above, and the worse half: under a
    /// `(created_at, device_id, seq)` gate the swept op would NOT be seen as
    /// superseded, so the sweep would re-apply it — writing its stale value
    /// over the canonical winner's in both the Loro doc and SQL, and
    /// exporting the regression over sync. That is precisely the
    /// out-of-order value regression the slot gate exists to stop.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_slot_op_that_loses_canonical_order_on_seq_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, todo_state) \
             VALUES ('BLK4402SLOTLOSE', 'content', 'task', 'DONE')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let t = agaric_store::db::now_ms() - 60_000;

        // The competitor: smaller device id, HIGHER seq → canonical WINNER.
        // Its value ('DONE') is what the block already carries.
        insert_sweep_op(
            &pool,
            "aaa-4402slotlose",
            100,
            "set_property",
            r#"{"block_id":"BLK4402SLOTLOSE","key":"todo_state","value_text":"DONE","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK4402SLOTLOSE",
            t,
        )
        .await;
        // The swept op: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-4402slotlose",
            5,
            "set_property",
            r#"{"block_id":"BLK4402SLOTLOSE","key":"todo_state","value_text":"TODO","value_num":null,"value_date":null,"value_ref":null,"value_bool":null}"#,
            "BLK4402SLOTLOSE",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "zzz-4402slotlose", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "#4402: the swept op LOSES the canonical (created_at, seq, device_id) \
             order (seq 5 < 100), so it is slot-superseded and must NOT be \
             re-enqueued. A (created_at, device_id, seq) gate ranks `zzz` above \
             `aaa`, misses the supersession, and re-applies the stale value"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "#4402: the canonically-superseded row must be RETIRED, not left pending"
        );
        let todo_state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = 'BLK4402SLOTLOSE'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            todo_state.as_deref(),
            Some("DONE"),
            "#4402: the canonical winner's value must survive the sweep"
        );
        mat.shutdown();
    }

    /// The tag gate's own copy of the order: the swept `add_tag` wins the
    /// collision on `seq`, so the `remove_tag` from the larger device id does
    /// not supersede it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_tag_op_that_wins_canonical_order_on_seq() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;
        // The swept op: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-tagwin",
            100,
            "add_tag",
            r#"{"block_id":"BLKTAGWIN","tag_id":"TAGWIN"}"#,
            "BLKTAGWIN",
            t,
        )
        .await;
        // The competitor: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-tagwin",
            5,
            "remove_tag",
            r#"{"block_id":"BLKTAGWIN","tag_id":"TAGWIN"}"#,
            "BLKTAGWIN",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "aaa-tagwin", 100).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "the swept add_tag wins the canonical (created_at, seq, device_id) order \
             (seq 100 > 5), so it must be re-enqueued. A (created_at, device_id, seq) \
             gate ranks `zzz` above `aaa` and drops it"
        );
        mat.shutdown();
    }

    /// The swept `add_tag` loses the collision on `seq`, so the `remove_tag`
    /// from the smaller device id supersedes it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_tag_op_that_loses_canonical_order_on_seq() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;
        // The competitor: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-taglose",
            100,
            "remove_tag",
            r#"{"block_id":"BLKTAGLOSE","tag_id":"TAGLOSE"}"#,
            "BLKTAGLOSE",
            t,
        )
        .await;
        // The swept op: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-taglose",
            5,
            "add_tag",
            r#"{"block_id":"BLKTAGLOSE","tag_id":"TAGLOSE"}"#,
            "BLKTAGLOSE",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "zzz-taglose", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "the swept add_tag loses the canonical (created_at, seq, device_id) order \
             (seq 5 < 100), so it must NOT be re-enqueued. A (created_at, device_id, \
             seq) gate ranks `zzz` above `aaa` and puts the removed tag back"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the canonically-superseded row must be RETIRED"
        );
        mat.shutdown();
    }

    /// The position gate's own copy of the order: the swept `move_block` wins
    /// the collision on `seq`, so the move from the larger device id does not
    /// supersede it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_move_that_wins_canonical_order_on_seq() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;
        // The swept op: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-movewin",
            100,
            "move_block",
            r#"{"block_id":"BLKMOVEWIN","new_parent_id":null,"new_position":1,"new_index":0}"#,
            "BLKMOVEWIN",
            t,
        )
        .await;
        // The competitor: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-movewin",
            5,
            "move_block",
            r#"{"block_id":"BLKMOVEWIN","new_parent_id":null,"new_position":2,"new_index":1}"#,
            "BLKMOVEWIN",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "aaa-movewin", 100).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "the swept move wins the canonical (created_at, seq, device_id) order \
             (seq 100 > 5), so it must be re-enqueued. A (created_at, device_id, seq) \
             gate ranks `zzz` above `aaa` and drops it"
        );
        mat.shutdown();
    }

    /// The swept `move_block` loses the collision on `seq`, so the move from
    /// the smaller device id supersedes it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_move_that_loses_canonical_order_on_seq() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;
        // The competitor: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-movelose",
            100,
            "move_block",
            r#"{"block_id":"BLKMOVELOSE","new_parent_id":null,"new_position":1,"new_index":0}"#,
            "BLKMOVELOSE",
            t,
        )
        .await;
        // The swept op: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-movelose",
            5,
            "move_block",
            r#"{"block_id":"BLKMOVELOSE","new_parent_id":null,"new_position":2,"new_index":1}"#,
            "BLKMOVELOSE",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "zzz-movelose", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "the swept move loses the canonical (created_at, seq, device_id) order \
             (seq 5 < 100), so it must NOT be re-enqueued. A (created_at, device_id, \
             seq) gate ranks `zzz` above `aaa` and moves the block back"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "the canonically-superseded row must be RETIRED"
        );
        mat.shutdown();
    }

    /// A `purge_block` that wins the canonical
    /// order on `seq` supersedes the swept op even though its device id
    /// sorts BELOW the swept op's.
    ///
    /// Under a device-id tie-break the purge would not be "later", the gate
    /// would not fire, and the sweep would re-apply a create/edit into a
    /// block the user destroyed — an out-of-order resurrection.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_op_purged_by_canonical_later_purge_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;

        // The swept op: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-4402purge",
            5,
            "edit_block",
            r#"{"block_id":"BLK4402PURGE","to_text":"stale edit"}"#,
            "BLK4402PURGE",
            t,
        )
        .await;
        // The purge: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-4402purge",
            100,
            "purge_block",
            r#"{"block_id":"BLK4402PURGE"}"#,
            "BLK4402PURGE",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "zzz-4402purge", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "#4402: the purge wins the canonical (created_at, seq, device_id) \
             order (seq 100 > 5), so the swept op is purge-superseded and must \
             NOT be re-enqueued (#621)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "#4402: the purge-superseded row must be RETIRED, not left pending"
        );
        mat.shutdown();
    }

    /// The ancestor purge and the swept
    /// op collide on `created_at`, and the purge wins the canonical order on
    /// `seq` despite its device id sorting BELOW the swept op's.
    ///
    /// The same-block purge gate cannot see this — the purge targets the
    /// ROOT, and a purge cascade leaves no op_log row on the child — so this
    /// pins the ancestor gate's own copy of the predicate, which the
    /// `..._reaches_purged_root_4402` test (whose purge is unambiguously
    /// later on `created_at`) deliberately does not exercise.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_op_whose_ancestor_purge_wins_canonical_order_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;
        insert_sweep_op(
            &pool,
            "dev-4402anc",
            1,
            "create_block",
            r#"{"block_id":"ROOT4402ANC","block_type":"content","content":"r","parent_id":null,"position":1}"#,
            "ROOT4402ANC",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-4402anc",
            2,
            "create_block",
            r#"{"block_id":"CHILD4402ANC","block_type":"content","content":"c","parent_id":"ROOT4402ANC","position":1}"#,
            "CHILD4402ANC",
            t0,
        )
        .await;

        // ONE `created_at` shared by the swept op and the ancestor purge.
        let t = t0 + 1000;
        // The swept op: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-4402anc",
            5,
            "edit_block",
            r#"{"block_id":"CHILD4402ANC","to_text":"stale child edit"}"#,
            "CHILD4402ANC",
            t,
        )
        .await;
        // The ANCESTOR purge: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-4402anc",
            100,
            "purge_block",
            r#"{"block_id":"ROOT4402ANC"}"#,
            "ROOT4402ANC",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "zzz-4402anc", 5).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "#4402: the ancestor purge wins the canonical (created_at, seq, \
             device_id) order (seq 100 > 5), so the swept child edit must NOT be \
             re-enqueued — re-applying it would resurrect an orphan under a \
             user-destroyed subtree (#2212)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "#4402: the ancestor-purge-superseded row must be RETIRED, not left pending"
        );
        mat.shutdown();
    }

    /// The swept `edit_block` wins the canonical
    /// order on `seq`, so the competing same-`created_at` edit from the
    /// lexicographically LARGER device does not supersede it.
    ///
    /// Under a device-id tie-break the `zzz` edit would win and the sweep
    /// would retire the swept edit — dropping the content the canonical order
    /// says is current.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_reenqueues_edit_that_wins_canonical_order_on_seq_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t = agaric_store::db::now_ms() - 60_000;

        // The swept edit: smaller device id, HIGHER seq → canonical WINNER.
        insert_sweep_op(
            &pool,
            "aaa-4402edit",
            100,
            "edit_block",
            r#"{"block_id":"BLK4402EDIT","to_text":"canonical winner"}"#,
            "BLK4402EDIT",
            t,
        )
        .await;
        // The competitor edit: larger device id, LOWER seq → canonical LOSER.
        insert_sweep_op(
            &pool,
            "zzz-4402edit",
            5,
            "edit_block",
            r#"{"block_id":"BLK4402EDIT","to_text":"canonical loser"}"#,
            "BLK4402EDIT",
            t,
        )
        .await;
        seed_apply_op_retry_row(&pool, "aaa-4402edit", 100).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 1,
            "#4402: the swept edit wins the canonical (created_at, seq, device_id) \
             order (seq 100 > 5), so no later edit supersedes it and it must be \
             re-enqueued (#850 is strict, and its order must be the canonical one)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            1,
            "#4402: a re-enqueued row is leased, not cleared — it must remain pending" // This is race-free against the live materializer consumer only
                                                                                       // because `seed_apply_op_retry_row` plants the row via raw SQL
                                                                                       // without seeding the pending-retry gauge, so `clear_on_success`
                                                                                       // takes its fast path and skips the DELETE. A future seeder that
                                                                                       // also bumps that gauge would make this assertion flaky rather
                                                                                       // than wrong — read it as depending on the seeder, not on timing.
        );
        mat.shutdown();
    }

    /// The "effective parent" hop picks the
    /// LATEST `move_block` for a block, and "latest" must be canonical.
    ///
    /// `CHILD4402MOVE` has two `move_block` ops sharing a `created_at`:
    /// `aaa-…`/seq 100 reparents it under the later-purged root, and
    /// `zzz-…`/seq 5 reparents it under the surviving root. Canonically
    /// the `aaa` move is the latest, so the effective ancestry reaches the
    /// purged root and the record must be retired. Under
    /// `created_at DESC, device_id DESC, seq DESC` the `zzz` move would be
    /// picked, the walk would reach the SURVIVING root, and the sweep would
    /// resurrect an orphan under a user-destroyed subtree.
    ///
    /// This is the one gate where the disagreement changes the SET the
    /// predicate is evaluated over, not just the comparison — so it is
    /// pinned separately from the three EXISTS gates above.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sweep_retires_op_whose_canonical_latest_move_reaches_purged_root_4402() {
        use crate::materializer::Materializer;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let t0 = agaric_store::db::now_ms() - 60_000;

        // Two roots, both at the top of the tree.
        insert_sweep_op(
            &pool,
            "dev-4402move",
            1,
            "create_block",
            r#"{"block_id":"KEEPROOT4402","block_type":"content","content":"k","parent_id":null,"position":1}"#,
            "KEEPROOT4402",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-4402move",
            2,
            "create_block",
            r#"{"block_id":"PURGEROOT4402","block_type":"content","content":"p","parent_id":null,"position":2}"#,
            "PURGEROOT4402",
            t0,
        )
        .await;
        insert_sweep_op(
            &pool,
            "dev-4402move",
            3,
            "create_block",
            r#"{"block_id":"CHILD4402MOVE","block_type":"content","content":"c","parent_id":"KEEPROOT4402","position":1}"#,
            "CHILD4402MOVE",
            t0,
        )
        .await;
        // seq 4: the failed-then-persisted edit of the child — the swept op.
        insert_sweep_op(
            &pool,
            "dev-4402move",
            4,
            "edit_block",
            r#"{"block_id":"CHILD4402MOVE","to_text":"edited child"}"#,
            "CHILD4402MOVE",
            t0,
        )
        .await;

        // The colliding pair of moves — ONE `created_at`, both later than
        // the swept op so only the tie-break between THEM is in question.
        let t_move = t0 + 1000;
        // Smaller device id, HIGHER seq → canonical latest move.
        insert_sweep_op(
            &pool,
            "aaa-4402move",
            100,
            "move_block",
            r#"{"block_id":"CHILD4402MOVE","new_parent_id":"PURGEROOT4402","new_position":1}"#,
            "CHILD4402MOVE",
            t_move,
        )
        .await;
        // Larger device id, LOWER seq → canonical loser.
        insert_sweep_op(
            &pool,
            "zzz-4402move",
            5,
            "move_block",
            r#"{"block_id":"CHILD4402MOVE","new_parent_id":"KEEPROOT4402","new_position":1}"#,
            "CHILD4402MOVE",
            t_move,
        )
        .await;

        // The purge of PURGEROOT — unambiguously later on `created_at`, so
        // the purge predicate's own tie-break plays no part here.
        insert_sweep_op(
            &pool,
            "dev-4402move",
            5,
            "purge_block",
            r#"{"block_id":"PURGEROOT4402"}"#,
            "PURGEROOT4402",
            t0 + 3000,
        )
        .await;

        seed_apply_op_retry_row(&pool, "dev-4402move", 4).await;

        let n = sweep_once(&pool, &pool, &mat).await.unwrap();
        assert_eq!(
            n, 0,
            "#4402: the canonically-latest move (seq 100 > 5) reparents the child \
             under PURGEROOT4402, which was later purged — the record must NOT be \
             re-enqueued. A `device_id DESC, seq DESC` ORDER BY picks the `zzz` \
             move instead, walks to the SURVIVING root, and resurrects an orphan \
             under a purged subtree (#2212)"
        );
        assert_eq!(
            pending_count(&pool).await.unwrap(),
            0,
            "#4402: the ancestor-purge-superseded row must be RETIRED, not left pending"
        );
        mat.shutdown();
    }

    // --- global cache rebuild persistence ---

    /// Round-trip every persistable cache-rebuild / projection task
    /// through `record_failure` → row → `task_from_row` and assert the
    /// reconstructed task matches the original kind.
    ///
    /// The table below covers EVERY `RetryKind` for which
    /// `is_global() == true` (all 9: the seven original `Rebuild*` global
    /// rebuilds PLUS `RebuildPagesCacheCounts` and `RebuildPageLinkCache`,
    /// which an earlier revision of this test silently omitted — a
    /// `from_task`/`from_str` regression on either would drop the row as
    /// unknown and never retry the rebuild). It also covers the per-block
    /// kinds that share this persistence path but are NOT global
    /// (`SetBlockPageId`, `RefreshTagUsageCount`,
    /// `UpdateProjectedAgendaBlock`), where the real block /
    /// tag id must survive the round-trip rather than being replaced by
    /// the `__GLOBAL__` sentinel.
    ///
    /// The `is_global()`-coverage assertion at the end fails loudly if a
    /// new global variant is added to `is_global()` without a matching row
    /// here, so this table cannot silently fall out of date again.
    #[tokio::test]
    async fn test_global_task_persistence() {
        // (task, expected task_kind string, expected persisted block_id).
        // For global kinds the persisted block_id is the sentinel; for the
        // per-block kinds it is the real id passed in the task.
        let cases: [(MaterializeTask, &str, &str); 12] = [
            // --- global (is_global() == true) ---
            (
                MaterializeTask::RebuildTagsCache,
                "RebuildTagsCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildPagesCache,
                "RebuildPagesCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildPagesCacheCounts,
                "RebuildPagesCacheCounts",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildAgendaCache,
                "RebuildAgendaCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildProjectedAgendaCache,
                "RebuildProjectedAgendaCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildTagInheritanceCache,
                "RebuildTagInheritanceCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildPageIds,
                "RebuildPageIds",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildBlockTagRefsCache,
                "RebuildBlockTagRefsCache",
                GLOBAL_TASK_SENTINEL,
            ),
            (
                MaterializeTask::RebuildPageLinkCache,
                "RebuildPageLinkCache",
                GLOBAL_TASK_SENTINEL,
            ),
            // --- per-block kinds sharing this persistence path (NOT global) ---
            (
                MaterializeTask::SetBlockPageId {
                    block_id: "BLK_SPID".into(),
                },
                "SetBlockPageId",
                "BLK_SPID",
            ),
            (
                MaterializeTask::RefreshTagUsageCount {
                    tag_id: "TAG_RTUC".into(),
                },
                "RefreshTagUsageCount",
                "TAG_RTUC",
            ),
            (
                MaterializeTask::UpdateProjectedAgendaBlock {
                    block_id: "BLK_UPAB".into(),
                },
                "UpdateProjectedAgendaBlock",
                "BLK_UPAB",
            ),
        ];

        // Track which global kinds the table exercises so the coverage
        // assertion below can prove EVERY `is_global()` variant is present.
        let mut covered_global_kinds: Vec<String> = Vec::new();

        for (task, kind_str, expected_block_id) in cases {
            // Note for the coverage check: only record kinds that report
            // `is_global()`. `RetryKind::from_task` returns the kind so we
            // can classify without re-deriving it.
            let (kind, _) = RetryKind::from_task(&task)
                .unwrap_or_else(|| panic!("task {task:?} must be retryable"));
            if kind.is_global() {
                covered_global_kinds.push(kind.task_kind_str().into_owned());
            }

            let (pool, _dir) = test_pool().await;
            record_failure(&pool, &task, "boom-global", &test_metrics())
                .await
                .unwrap();

            // Row landed under the expected block_id with the right kind.
            let row = sqlx::query!(
                "SELECT block_id, task_kind, attempts, last_error, created_at \
                 FROM materializer_retry_queue",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(
                row.block_id, expected_block_id,
                "task {kind_str} must persist under block_id '{expected_block_id}'"
            );
            assert_eq!(row.task_kind, kind_str);
            assert_eq!(row.attempts, 1);
            assert_eq!(row.last_error.as_deref(), Some("boom-global"));

            // Reconstruction via the sweeper path re-loads to the SAME kind
            // (global kinds discard the sentinel; per-block kinds keep the
            // real id). A `from_str` regression on the two formerly-omitted
            // variants would make `task_from_row` return `None` here.
            let due = DueRow {
                block_id: row.block_id.clone(),
                task_kind: row.task_kind,
                attempts: row.attempts,
                created_at: row.created_at,
                last_error: row.last_error.clone(),
            };
            let reconstructed = task_from_row(&due).unwrap_or_else(|| {
                panic!("task_from_row must reconstruct {kind_str} (regression would drop the row)")
            });
            assert_eq!(
                std::mem::discriminant(&reconstructed),
                std::mem::discriminant(&task),
                "round-trip must produce the same MaterializeTask variant for {kind_str}"
            );
            // Per-block kinds must additionally preserve the real id through
            // the round-trip (the sentinel must NOT leak in).
            match &reconstructed {
                MaterializeTask::SetBlockPageId { block_id } => {
                    assert_eq!(block_id.as_ref(), expected_block_id);
                }
                MaterializeTask::RefreshTagUsageCount { tag_id } => {
                    assert_eq!(tag_id.as_ref(), expected_block_id);
                }
                MaterializeTask::UpdateProjectedAgendaBlock { block_id } => {
                    assert_eq!(
                        block_id.as_ref(),
                        expected_block_id,
                        "the retried task must refresh the block that failed"
                    );
                }
                _ => {}
            }
        }

        // Coverage guard: assert the table above exercised EVERY variant
        // that `is_global()` returns true for. Build the full set of global
        // kinds from the `RetryKind` enum and require each appears in the
        // table. If a future variant is added to `is_global()` without a
        // corresponding row, this fails — no more "all 7" lie.
        let all_global_kinds = [
            RetryKind::RebuildTagsCache,
            RetryKind::RebuildPagesCache,
            RetryKind::RebuildPagesCacheCounts,
            RetryKind::RebuildAgendaCache,
            RetryKind::RebuildProjectedAgendaCache,
            RetryKind::RebuildTagInheritanceCache,
            RetryKind::RebuildPageIds,
            RetryKind::RebuildBlockTagRefsCache,
            RetryKind::RebuildPageLinkCache,
        ];
        for k in &all_global_kinds {
            assert!(
                k.is_global(),
                "enumerated kind {k:?} must report is_global()"
            );
            let name = k.task_kind_str().into_owned();
            assert!(
                covered_global_kinds.contains(&name),
                "is_global() variant {name} is missing from the persistence round-trip table"
            );
        }
        assert_eq!(
            covered_global_kinds.len(),
            all_global_kinds.len(),
            "the round-trip table must cover exactly the set of is_global() variants \
             (covered: {covered_global_kinds:?})"
        );
    }

    /// A global task failing repeatedly walks the same
    /// 1m → 5m → 30m → 1h backoff schedule as per-block tasks.
    /// We assert via `attempts` increments and timestamp monotonicity;
    /// the exact wall-clock delay is enforced by `backoff_delay_for`
    /// (covered separately in `backoff_schedule_escalates_then_caps`).
    #[tokio::test]
    async fn test_global_task_backoff() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::RebuildTagsCache;

        let metrics = test_metrics();
        record_failure(&pool, &task, "e1", &metrics).await.unwrap();
        let first_attempts: i64 = sqlx::query_scalar!(
            "SELECT attempts FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            GLOBAL_TASK_SENTINEL,
            "RebuildTagsCache",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let first_next: i64 = sqlx::query_scalar!(
            "SELECT next_attempt_at FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            GLOBAL_TASK_SENTINEL,
            "RebuildTagsCache",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        record_failure(&pool, &task, "e2", &metrics).await.unwrap();
        let second_attempts: i64 = sqlx::query_scalar!(
            "SELECT attempts FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            GLOBAL_TASK_SENTINEL,
            "RebuildTagsCache",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let second_next: i64 = sqlx::query_scalar!(
            "SELECT next_attempt_at FROM materializer_retry_queue \
             WHERE block_id = ? AND task_kind = ?",
            GLOBAL_TASK_SENTINEL,
            "RebuildTagsCache",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(first_attempts, 1);
        assert_eq!(second_attempts, 2);
        assert!(
            second_next > first_next,
            "second failure must escalate next_attempt_at (got first={first_next}, second={second_next})"
        );
    }

    /// Two failures of the same global task coalesce into a
    /// single row via the composite PK `(block_id, task_kind)` —
    /// `'__GLOBAL__' + 'RebuildTagsCache'` uniquely identifies the
    /// entry, so the second `record_failure` UPSERTs rather than
    /// inserting a duplicate.
    #[tokio::test]
    async fn test_global_task_dedup() {
        let (pool, _dir) = test_pool().await;
        let task = MaterializeTask::RebuildAgendaCache;

        let metrics = test_metrics();
        record_failure(&pool, &task, "e1", &metrics).await.unwrap();
        record_failure(&pool, &task, "e2", &metrics).await.unwrap();
        record_failure(&pool, &task, "e3", &metrics).await.unwrap();

        // Exactly one row, attempts == 3 (PK enforces dedup).
        let n = pending_count(&pool).await.unwrap();
        assert_eq!(
            n, 1,
            "PK (block_id, task_kind) must coalesce repeat global failures into one row"
        );

        let row = sqlx::query!(
            "SELECT block_id, task_kind, attempts, last_error \
             FROM materializer_retry_queue",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.block_id, GLOBAL_TASK_SENTINEL);
        assert_eq!(row.task_kind, "RebuildAgendaCache");
        assert_eq!(row.attempts, 3, "attempts must accumulate via UPSERT");
        assert_eq!(row.last_error.as_deref(), Some("e3"));
    }

    /// A per-block `UpdateFtsBlock` failure and a global
    /// `RebuildTagsCache` failure must not collide on the PK — they
    /// land in two distinct rows because `block_id` differs (real ULID
    /// vs. `'__GLOBAL__'`).
    #[tokio::test]
    async fn test_global_and_per_block_tasks_coexist() {
        let (pool, _dir) = test_pool().await;
        let block_task = MaterializeTask::UpdateFtsBlock {
            block_id: "BLK_PB".into(),
        };
        let metrics = test_metrics();
        record_failure(&pool, &block_task, "blk-err", &metrics)
            .await
            .unwrap();
        record_failure(
            &pool,
            &MaterializeTask::RebuildTagsCache,
            "global-err",
            &metrics,
        )
        .await
        .unwrap();

        let n = pending_count(&pool).await.unwrap();
        assert_eq!(
            n, 2,
            "global and per-block failures must occupy distinct PK slots"
        );
    }

    /// Schema snapshot — pin the post-migration shape of
    /// `materializer_retry_queue` so any accidental future migration
    /// that reverts the column rename or the STRICT modifier surfaces
    /// as a snapshot diff.
    #[tokio::test]
    async fn materializer_retry_queue_schema() {
        let (pool, _dir) = test_pool().await;
        let row: (Option<String>,) =
            sqlx::query_as("SELECT sql FROM sqlite_master WHERE name = 'materializer_retry_queue'")
                .fetch_one(&pool)
                .await
                .unwrap();
        let sql = row.0.unwrap_or_default();
        // STRICT modifier landed in (migration 0044).
        assert!(
            sql.contains("STRICT"),
            "materializer_retry_queue must be a STRICT table; sql={sql}"
        );
        // Check the `task_kind` column declaration shape directly (avoids
        // matching an inline migration comment that names `task_type`).
        assert!(
            sql.contains("task_kind"),
            "schema must use task_kind (rename); sql={sql}"
        );
        // Strip line comments before checking — the migration's `--`
        // comment intentionally references `task_type` to document the
        // rename, but the live schema columns must not.
        let sql_no_comments: String = sql
            .lines()
            .map(|l| l.split_once("--").map_or(l, |(code, _)| code))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            !sql_no_comments.contains("task_type"),
            "live column declarations must not reference task_type after ; sql={sql}"
        );
        // Composite PK shape must remain (block_id, task_kind).
        assert!(
            sql.contains("PRIMARY KEY (block_id, task_kind)"),
            "PK must be (block_id, task_kind); sql={sql}"
        );
    }

    /// Migration 0063: the single-column
    /// `idx_materializer_retry_queue_next` from migrations 0028 / 0044
    /// is replaced by the covering index
    /// `idx_materializer_retry_queue_due (next_attempt_at, block_id,
    /// task_kind)`. The sweeper SELECT in `fetch_due` projects
    /// `block_id, task_kind` while filtering and ordering on
    /// `next_attempt_at`, so a leading-prefix + trailing-projection
    /// index lets SQLite satisfy the query from the index alone (no
    /// back-row lookup). This regression guards three invariants:
    ///   1. the old index is gone,
    ///   2. the new index exists,
    ///   3. `EXPLAIN QUERY PLAN` for the sweeper SELECT actually uses
    ///      the new index (so a future planner / schema change that
    ///      silently falls back to a full scan surfaces here).
    #[tokio::test]
    async fn materializer_retry_queue_covering_index_exists() {
        let (pool, _dir) = test_pool().await;

        let legacy = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM sqlite_master \
             WHERE type = 'index' AND name = 'idx_materializer_retry_queue_next'"
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            legacy, 0,
            "migration 0063 must drop the single-column \
             idx_materializer_retry_queue_next (non-covering)"
        );

        let covering = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM sqlite_master \
             WHERE type = 'index' AND name = 'idx_materializer_retry_queue_due'"
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            covering, 1,
            "migration 0063 must create the covering \
             idx_materializer_retry_queue_due (next_attempt_at, block_id, task_kind)"
        );

        // EXPLAIN QUERY PLAN must reference the new index for the
        // sweeper SELECT shape. The bind values are placeholders — the
        // planner only inspects the SQL shape, not the bound data.
        let now = agaric_store::db::now_ms();
        let limit: i64 = 64;
        let plan_rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(
            "EXPLAIN QUERY PLAN \
             SELECT block_id, task_kind FROM materializer_retry_queue \
             WHERE next_attempt_at <= ? \
             ORDER BY next_attempt_at ASC LIMIT ?",
        )
        .bind(now)
        .bind(limit)
        .fetch_all(&pool)
        .await
        .unwrap();
        let plan_text = plan_rows
            .iter()
            .map(|(_, _, _, detail)| detail.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            plan_text.contains("idx_materializer_retry_queue_due"),
            "sweeper SELECT must use the covering index \
             idx_materializer_retry_queue_due; got plan:\n{plan_text}"
        );
    }
}
