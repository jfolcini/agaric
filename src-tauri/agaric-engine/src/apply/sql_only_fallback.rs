//! Observability hook for the materializer's SQL-only fallback path.
//!
//! The engine-routed apply handlers in [`super::loro_apply`]
//! (`apply_*_via_loro`) early-return into the `apply_*_sql_only` projection
//! fallbacks for exactly TWO legitimate, intentionally-soft reasons (see
//! [`SqlOnlyFallbackReason`] and `docs/architecture/sql-only-convergence.md`):
//!
//! 1. [`SqlOnlyFallbackReason::SpaceUnresolved`]:
//!    [`agaric_store::space::resolve_block_space`] misses (on boot replay,
//!    `loro_apply::resolve_op_space`, which also reads a tombstoned row's own
//!    `space_id`), so the op has no per-space engine to route to (orphan block,
//!    no `space` ancestor, pre-spaces row, or a fresh page-create with no
//!    `SetProperty(space)` yet).
//! 2. [`SqlOnlyFallbackReason::EngineMissingTarget`]: the space resolved, but
//!    the block (or a MoveBlock's target parent) is absent from that space's
//!    engine tree, so a single-space engine mutation cannot represent the op
//!    (the reconciliation window, or a cross-space move). SQL is authoritative;
//!    boot replay re-applies only the ops after the last snapshot pass, so the
//!    engine keeps its old state and the integrity check reports the gap.
//!
//! Both are **soft fallbacks, not errors**: each records here and takes the SQL
//! projection instead of propagating an `Err`. They are load-bearing (the
//! create-then-`SetProperty(space)` ordering depends on `EngineMissingTarget`
//! staying soft), so neither must be promoted to a hard error / `debug_assert!`.
//!
//! The in-transaction handlers are not the only recorders. The materializer's
//! engine cohort fan-outs (`dispatch_delete_descendants`,
//! `dispatch_unswept_cohort`) skip any cohort member absent from the target
//! space's engine and record that skip HERE, with
//! [`SqlOnlyFallbackReason::EngineMissingTarget`], off the identical `node_for`
//! membership probe. It is the same decision as `apply_delete_block_via_loro`'s,
//! about the same block, one transaction later: SQL stands and the integrity
//! check reports the gap. Recording it elsewhere would split one population
//! across two counters; leaving it silent would make it uncountable, and
//! "absent from the engine" is also the shape of genuine drift.
//!
//! This module makes each fallback *observable* without changing control flow:
//! a process-global counter (incremented at every fallback site, shown in
//! Settings › App health) plus a `warn!`. A nonzero [`count`] in production
//! signals an unexpected fallback (both reasons are unreachable on a
//! well-formed, fully-reconciled op log): SQL holds a block its space's engine
//! does not, so the block's edits stop syncing. Not counted, since no engine
//! could hold the block yet, or ever: a new page or tag root (its space is set
//! by the op right after its create), the `is_space` op that registers a space
//! (`create_space` seeds the block into its doc right after), and an edit or
//! property of the seeded Personal or Work block (in no doc by design).

use std::sync::atomic::{AtomicU64, Ordering};

/// Why an `apply_*_via_loro` handler fell back to its `apply_*_sql_only` path,
/// or why an engine cohort fan-out skipped a cohort member's mirror. See the
/// module docs.
///
/// Both variants are **intentional soft fallbacks, not errors**: the handler
/// records the reason and projects through the SQL-only path rather than
/// propagating an `Err`. They are load-bearing (see
/// `docs/architecture/sql-only-convergence.md`) and must NOT be promoted to a
/// hard error / `debug_assert!`.
///
/// Engine state is a required `&LoroState` parameter of every
/// `apply_*_via_loro` handler, so an uninitialised engine is unrepresentable
/// and tests cannot silently exercise the SQL-only fallback while believing
/// they cover the production engine path. Both triggers remaining are
/// intrinsic to the per-space CRDT model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlOnlyFallbackReason {
    /// `agaric_store::space::resolve_block_space(...)` returned `None` (on boot
    /// replay, `loro_apply::resolve_op_space`, which also reads a tombstoned
    /// row's own `space_id`): the block's space could not be resolved (orphan
    /// block, no `space` ancestor, pre-spaces row, or a fresh page-create with
    /// no `SetProperty(space)` yet). A soft fallback: the op still projects to
    /// SQL, and space resolution succeeds on a well-formed op once its
    /// `SetProperty(space)` has been applied.
    SpaceUnresolved,
    /// The op's space resolved, but the block it targets, or a related block
    /// the engine op requires (a MoveBlock's target parent), is absent from THAT
    /// space's engine tree. Two legitimate causes, both impossible to represent
    /// as a single per-space engine mutation:
    ///
    /// * **Reconciliation window**: an earlier op for the block was projected
    ///   SQL-only (e.g. created before its space resolved), so the engine never
    ///   saw it; boot replay re-applies the ops after the last snapshot pass and
    ///   can reconcile the engine for those.
    /// * **Cross-space move**: the target parent lives in a DIFFERENT space's
    ///   tree, which the block's own single-space engine cannot reference; SQL
    ///   is authoritative for the reparent, and the source space's engine keeps
    ///   the old placement (the integrity check reports it).
    ///
    /// The bullets enumerate CAUSES, not recorders: the in-tx `apply_*_via_loro`
    /// handlers and the cohort fan-out both record this reason. A new recorder
    /// does not extend the list; a third way for a block to be absent from its
    /// space's tree would.
    EngineMissingTarget,
}

/// Process-global count of SQL-only fallbacks taken. Monotonic and never reset,
/// which keeps test assertions robust under nextest parallelism.
static SQL_ONLY_FALLBACK_COUNT: AtomicU64 = AtomicU64::new(0);

/// Record that `op` took a SQL-only outcome for `reason` — either an
/// `apply_*_via_loro` handler falling back to its `apply_*_sql_only`
/// projection in-transaction, or (since #4472) a cohort fan-out skipping
/// one cohort member's engine mirror. Increments the global counter and emits
/// a `warn!`. Purely additive — does not alter control flow.
///
/// The event keeps its module path as target: the default log filter is
/// `agaric=info`, which a custom target outside `agaric*` would not pass.
///
/// The message is deliberately site-NEUTRAL. The older wording, "materializer
/// apply fell back to the sql_only path", was true of the first class only:
/// on a fan-out skip nothing is projected and no apply falls back — the SQL
/// write committed a transaction earlier and the mirror is simply not taken.
/// This line is the triage companion that `StatusInfo::sql_only_fallback_count`
/// tells operators to pair with the counter, so it has to hold at every call
/// site; the `op` field is what names the site (`delete_block` / `move_block`
/// / … for the in-tx handlers, `delete_block_cohort` and `move_block_unswept`
/// for the two fan-outs).
pub fn record(op: &'static str, reason: SqlOnlyFallbackReason) {
    SQL_ONLY_FALLBACK_COUNT.fetch_add(1, Ordering::Relaxed);
    tracing::warn!(
        op,
        ?reason,
        "materializer: SQL stands for this block with no engine mirror"
    );
}

/// Current process-global SQL-only fallback count. Monotonic.
///
/// The production read side is the app crate's `materializer::coordinator`'s status
/// builder, which surfaces this through `StatusInfo::sql_only_fallback_count`
/// (#1326); it is additionally exercised by the unit + integration tests.
pub fn count() -> u64 {
    SQL_ONLY_FALLBACK_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_increments_count_monotonically() {
        let before = count();
        record("test_op", SqlOnlyFallbackReason::SpaceUnresolved);
        // Monotonic: the counter only ever increases, so `>` is robust
        // even when other tests record concurrently under nextest.
        assert!(
            count() > before,
            "record() must increment the global fallback count"
        );
    }

    /// #2250 — compile-time-ish pin that the fallback reasons stay
    /// confined to the genuinely-legitimate triggers: the retired
    /// `EngineUninit` arm ("the process-global registry was never
    /// initialised") must NOT come back. The match is exhaustive, so
    /// reintroducing a silent "engine not initialised" projection
    /// alternative would require extending this enum (and failing this
    /// test). Both remaining variants are intrinsic to the per-space CRDT
    /// model, not test scaffolding.
    #[test]
    fn fallback_reasons_are_the_two_legitimate_triggers() {
        for reason in [
            SqlOnlyFallbackReason::SpaceUnresolved,
            SqlOnlyFallbackReason::EngineMissingTarget,
        ] {
            // Exhaustive match: adding an illegitimate variant (e.g. a
            // resurrected `EngineUninit`) fails to compile here.
            match reason {
                SqlOnlyFallbackReason::SpaceUnresolved
                | SqlOnlyFallbackReason::EngineMissingTarget => {}
            }
        }
        assert_eq!(
            format!("{:?}", SqlOnlyFallbackReason::SpaceUnresolved),
            "SpaceUnresolved"
        );
        assert_eq!(
            format!("{:?}", SqlOnlyFallbackReason::EngineMissingTarget),
            "EngineMissingTarget"
        );
    }
}
