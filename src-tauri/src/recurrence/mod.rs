//! Recurrence (repeat-rule) logic for recurring tasks.
//!
//! This module extracts the date-shifting and recurrence state machine from
//! `commands::set_todo_state_inner` so it can be tested in isolation and
//! kept separate from the command dispatch plumbing.
//!
//! Public API consumed by the rest of the crate:
//! - `handle_recurrence_in_tx` (`pub(crate)`, so not linkable from public
//!   docs) — full recurrence flow (DB reads, end-condition checks, sibling
//!   creation) run when a task transitions to DONE; `handle_recurrence` is
//!   its pool-based test-only wrapper
//!
//! The pure interval shift ([`agaric_store::recurrence_math::shift_date_once`]) and
//! per-block projection ([`agaric_store::recurrence_math::project_block_dates`]) live
//! one layer down in `recurrence_math` (#2621); the latter is re-exported here
//! for the app-layer callers that still reach it as `crate::recurrence::…`.
//!
//! The rule-string parsing (`shift_date`) lives in
//! [`agaric_engine::recurrence`]; this module holds the async next-occurrence
//! flow (`compute`: DB reads + sibling creation).

mod compute;

#[cfg(test)]
mod tests;

// `set_todo_state_inner` runs the recurrence inside its own `CommandTx` via
// `handle_recurrence_in_tx`; the pool-based `handle_recurrence` wrapper is
// `#[cfg(test)]` and reached only from `compute`'s tests.
pub(crate) use compute::handle_recurrence_in_tx;
// The pure interval-shift math and per-block date projection moved down into
// `agaric_store::recurrence_math` (#2621) so the store-layer projected-agenda cache
// can reuse them without depending on this app-layer module. Only
// `project_block_dates` is still reached through this module
// (`crate::recurrence::project_block_dates`, by `commands::agenda`), so it is
// re-exported here; `shift_date_once` is consumed directly from
// `agaric_store::recurrence_math` by the tests, so it needs
// no re-export. The shared projection is used by both the cache rebuild and
// the on-the-fly fallback so the two paths cannot drift.
pub(crate) use agaric_store::recurrence_math::project_block_dates;
