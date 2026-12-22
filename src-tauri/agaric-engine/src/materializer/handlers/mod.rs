//! Extracted handler functions for the materializer queues.
//!
//! Submodules:
//! - `task_handlers`: foreground/background queue task dispatch.
//! - `apply`: the REMOTE `apply_op` wrapper and the Restore/Delete cascade
//!   fan-out onto the per-space engines.
//! - `loro_apply`, `sql_only`: test-only re-exports of the `crate::apply`
//!   handlers.
//! - `attachments`: the orphaned-attachment GC.

// Shared prelude, pulled into each submodule via `use super::*;`.
use super::MaterializeTask;
use agaric_core::error::AppError;
use agaric_store::cache;
use agaric_store::fts;
use agaric_store::op::{DeleteBlockPayload, OpType};
use agaric_store::op_log::OpRecord;
use agaric_store::tag_inheritance;
use sqlx::SqlitePool;
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod apply;
mod attachments;
pub(crate) mod descendant_fanout_dropped;
mod loro_apply;
mod sql_only;
mod task_handlers;
use crate::apply::pages_cache;
pub(crate) use crate::apply::sql_only_fallback;

// Glob re-exports so sibling submodules reach the kernel items (`apply_op_tx`,
// `ChunkAccumulator`, `recompute_pages_cache_counts_for_pages`) through their
// own `use super::*;`.
use apply::*;
use pages_cache::*;
// Test-only: gated so the globs do not warn as unused in the production lib.
#[cfg(test)]
use loro_apply::*;
#[cfg(test)]
use sql_only::*;

pub use attachments::cleanup_orphaned_attachments;
// Test-only: lets a test age a `delete_attachment` op past the exact retention
// bound production uses rather than restating it as a literal.
#[cfg(any(test, feature = "test-util"))]
pub use attachments::DELETED_ATTACHMENT_RETENTION_MS;
// Test-only: the GC's in-window rendezvous, so the race test can commit a
// reference at the instant the GC checks.
#[cfg(any(test, feature = "test-util"))]
pub use attachments::{GC_RACE_RENDEZVOUS, age_past_reap_window};
// Process-global counter accessors, renamed because both submodules name their
// getter `count()`; `materializer/mod.rs` surfaces them to the OTel pipeline.
pub use descendant_fanout_dropped::count as descendant_fanout_dropped_count;
pub use sql_only_fallback::count as sql_only_fallback_count;
// Cohort collectors and the descendant fan-out: the LOCAL delete / restore /
// purge command paths capture each root's subtree cohort and space BEFORE the
// SQL soft-delete (afterwards `resolve_block_space` returns None and the engine
// would miss the cascade), then drive the cohort onto the per-space engine
// before they commit. These paths never move the apply cursor.
pub use apply::{
    collect_delete_cohort, collect_restore_cohort, dispatch_delete_descendants,
    dispatch_restore_ancestors, dispatch_restore_descendants, reindex_purge_referrers_fts,
    reindex_restored_cohort_fts, reindex_restored_cohort_links, remove_deleted_cohort_fts,
    seed_restored_cohort_repairs_tx,
};
// The kernel runs an applied op's cohort fan-out in the op's transaction.
pub(crate) use apply::dispatch_cohorts;
// The single apply-projection entry point: LOCAL command sites call it with
// `advance_cursor = false`, so LOCAL and REMOTE share one projection function.
pub use apply::apply_op_projected;
// Test-only: lets the inbound-purge parity test build a local-purge oracle DB.
#[cfg(any(test, feature = "test-util"))]
pub use loro_apply::purge_block_sql_cascade;
#[cfg(test)]
pub(crate) use pages_cache::recompute_pages_cache_counts_for_pages;
pub use task_handlers::{handle_background_task_metered, handle_foreground_task};
// Test-only: the consumer routes through `handle_background_task_metered`.
#[cfg(any(test, feature = "test-util"))]
pub use task_handlers::handle_background_task;
// `agaric-sync` pins the reap window against its receive timeout.
pub use attachments::UNREFERENCED_REAP_AFTER;

#[cfg(test)]
mod create_edit_convergence_tests;
#[cfg(test)]
mod delete_cascade_tests;
#[cfg(test)]
mod delete_restore_convergence_tests;
#[cfg(test)]
mod engine_path_tests;
#[cfg(test)]
mod import_scaling_tests;
#[cfg(test)]
mod move_convergence_tests;
#[cfg(test)]
mod move_sql_only_cycle_tests;
#[cfg(test)]
mod restore_cascade_tests;
#[cfg(test)]
mod sibling_order_full_apply_603_tests;
#[cfg(test)]
mod space_hydration_tests;
#[cfg(test)]
mod static_source_checks;
#[cfg(test)]
mod tag_convergence_tests;
