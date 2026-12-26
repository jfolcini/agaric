//! The per-op apply kernel: the projection that turns one op-log record into
//! materialised SQL and drives the per-space Loro engine.
//!
//! - `kernel`: `apply_op_projected`, `apply_op_tx`, `advance_apply_cursor`,
//!   the `ChunkAccumulator` / `ApplyEffects` types, and the descendant-cohort
//!   collectors (`collect_restore_cohort` / `collect_delete_cohort`).
//! - `loro_apply`: the engine-routed `apply_*_via_loro` handlers + the SQL
//!   purge cascade.
//! - `sql_only`: the `apply_*_sql_only` projection fallbacks.
//! - `pages_cache`: `maintain_pages_cache_counts_after_op` +
//!   `recompute_pages_cache_counts_for_pages` and their helpers.
//! - `attachments`: the three per-op `apply_*_attachment_tx` writers.
//! - `property_defs`: the definition ops' apply (`SetPropertyDef` and its value
//!   re-typing, `RenamePropertyKey`, `RenamePropertyOption`,
//!   `RewriteProperties`).
//!
//! The `Materializer` coordinator / queue / retry logic and the REMOTE
//! `apply_op` wrapper live in [`crate::materializer`]; every
//! `#[tauri::command]` wrapper stays in the app crate, so the engine stays
//! Tauri-free.

// Shared prelude, pulled into each submodule via `use super::*;`.
use agaric_core::error::AppError;
use agaric_store::op::{
    AddAttachmentPayload, AddPageAliasPayload, AddTagPayload, CreateBlockPayload,
    DeleteAttachmentPayload, DeleteBlockPayload, DeletePropertyPayload, EditBlockPayload,
    MoveBlockPayload, OpType, PurgeBlockPayload, RemovePageAliasPayload, RemoveTagPayload,
    RenameAttachmentPayload, RenamePropertyKeyPayload, RenamePropertyOptionPayload,
    RestoreBlockPayload, RewritePropertiesPayload, SetPropertyDefPayload, SetPropertyPayload,
};
use agaric_store::op_log::OpRecord;
use agaric_store::tag_inheritance;

pub mod attachments;
pub mod awaiting_move;
pub mod kernel;
pub mod loro_apply;
pub mod pages_cache;
pub mod property_defs;
pub mod sql_only;
// A process-global counter (`AtomicU64` + `tracing::debug!`) the
// `apply_*_via_loro` handlers record into when they fall back to SQL-only.
pub mod sql_only_fallback;

// The release-build single-device guard on the apply cursor.
#[cfg(test)]
mod cursor_guard_tests;

// Private glob re-exports so sibling submodules resolve cross-module calls
// through their own `use super::*;` (e.g. `kernel::apply_op_tx` calling
// `loro_apply::apply_create_block_via_loro` or `pages_cache::maintain_…`).
// All item names are unique across submodules, so the globs never collide.
use attachments::*;
use kernel::*;
use loro_apply::*;
use pages_cache::*;
use property_defs::*;
use sql_only::*;
