//! #2031 observability hook for the descendant fan-out.
//!
//! [`super::apply::dispatch_restored`],
//! [`super::apply::dispatch_delete_descendants`] and
//! [`super::apply::dispatch_unswept_cohort`] mirror a cohort into the engine,
//! in the apply's own transaction. They absorb a malformed root payload with a
//! `warn` and return, which leaves SQL changed and the engine not: boot replay
//! re-applies only the ops after the last snapshot pass (#5418).
//!
//! A log line alone leaves that skip invisible. This module makes it
//! *observable* without changing any control flow: a
//! process-global counter (incremented at every divergence-leaving skip
//! site) that a nonzero value of signals the engine may be diverged from
//! SQL on this run. It mirrors the sibling
//! [`super::sql_only_fallback`] counter shape — process-global static,
//! [`count`] accessor, surfaced through `StatusInfo` by the
//! coordinator's status builder.
//!
//! Unlike `fg_apply_dropped` (a per-`QueueMetrics`-instance atomic), the
//! fan-out helpers are free functions with no `QueueMetrics` handle, so
//! the process-global static (the `sql_only_fallback` pattern) is the
//! reachable mirror.

use std::sync::atomic::{AtomicU64, Ordering};

/// Process-global count of descendant fan-out skips that left the engine
/// potentially divergent from SQL. Monotonic; only ever incremented.
static DESCENDANT_FANOUT_DROPPED: AtomicU64 = AtomicU64::new(0);

/// Record that a descendant fan-out path skipped/aborted, leaving the
/// engine potentially divergent. Increments the global counter. Purely
/// additive — does not alter control flow; the caller still emits its own
/// `warn!`/`trace!` line for triage.
pub(crate) fn record() {
    DESCENDANT_FANOUT_DROPPED.fetch_add(1, Ordering::Relaxed);
}

/// Current process-global descendant-fanout-dropped count. Monotonic.
///
/// The production read side is `super::super::coordinator`'s status
/// builder, which surfaces this through
/// `StatusInfo::descendant_fanout_dropped`; it is additionally
/// exercised by the unit tests.
pub fn count() -> u64 {
    DESCENDANT_FANOUT_DROPPED.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_increments_count_monotonically() {
        let before = count();
        record();
        // Monotonic: the counter only ever increases, so `>` is robust
        // even when other tests record concurrently under nextest.
        assert!(
            count() > before,
            "record() must increment the global descendant-fanout-dropped count"
        );
    }
}
