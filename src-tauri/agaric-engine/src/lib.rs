// Test bodies are exempt from the 70-code-line ceiling and the `debug_assert!`
// ban; production functions over the ceiling carry `#[expect]` so the marker
// expires when the function is split (#4639).
#![cfg_attr(test, allow(clippy::too_many_lines, clippy::disallowed_macros))]
// `recursion_depth_exceeding_limit` (rust-lang/rust#159228), a future hard
// error the pinned nightly already reports: proving these async futures `Send`
// nests deeper than the default limit of 128.
#![recursion_limit = "256"]
//! `agaric-engine` — the CRDT / document-domain layer: the Loro runtime, the
//! per-op apply kernel and the op-log→SQL materializer.
//!
//! Sits above `agaric-store` (persistence + read/query) and below the `agaric`
//! app crate. The app reaches modules by their `agaric_engine::…` path; the
//! one re-export is `pub use agaric_engine::materializer;`.

pub mod bibliography;

/// The Logseq/Markdown import parser and the import-outcome specta types
/// (`ImportResult` / `ImportProgressUpdate` / `VaultFile`). Pure string
/// parsing: no sqlx, no IO.
pub mod import;

/// The block draft writer: the autosave buffer for in-progress editor edits
/// (`block_drafts` table).
pub mod draft;

/// The Loro CRDT engine: per-space `LoroEngine`, the block-projection writer
/// (`projection`), the engine registry, snapshot persistence, revert, and
/// peer-epoch bookkeeping.
pub mod loro;

/// CRDT merge dispatch: applies an inbound `OpPayload` to a space's
/// `LoroState` (`engine_apply`) and counts divergence between local and remote
/// frontiers (`divergence`). Query-free.
pub mod merge;

/// The per-op apply kernel: `apply_op_projected` / `apply_op_tx` /
/// `advance_apply_cursor`, the `ApplyEffects` / `ChunkAccumulator` types, the
/// engine-routed `apply_*_via_loro` handlers, the `apply_*_sql_only` fallbacks,
/// `pages_cache` maintenance, and the attachment writers. The
/// `recompute_call_spy` counter is exposed through the `test-util` feature.
pub mod apply;

/// Neutral block-write core: validators, typed property-arg builders, content
/// caps, and the in-transaction writers (`create_block_in_tx`,
/// `set_property_in_tx`, `set_property_in_tx_with_declaration`).
pub mod block_ops;

/// The transaction-scoped core of the recurring-task flow
/// (`build_recurrence_sibling_in_tx`) plus the pure `shift_date` rule-string
/// parser. The app wraps it in `CommandTx` / `Materializer` orchestration.
pub mod recurrence;

/// The transaction-scoped core of the boot-time spaces bootstrap: seeded-space
/// consts, idempotent seeded-block writers, the page-space backfill, and the
/// orphan-tag majority-space assignment. The app wraps it in `CommandTx` /
/// `Materializer` orchestration (`spaces::bootstrap::bootstrap_spaces`).
pub mod spaces;

/// Boot-time sweep of leaked empty blocks: the deletion predicate, the age
/// floor and per-boot cap, and the cursor that keeps later boots off a full
/// `blocks` walk. Emits `DeleteBlock` ops through `apply_op_projected`, never a
/// raw tombstone write. The app's `soft_delete::empty_block_sweep` drives it.
pub mod empty_blocks;

/// Replays a stale editor's change on the block's current text, so an
/// `edit_block` from an editor that has not seen a peer's edit keeps it.
pub mod edit_rebase;

/// Boot-time repairs that make historically-unreachable content reachable
/// again (orphans re-homed under an `Unreachable` page, duplicate journal pages
/// merged onto the oldest). Every change is a real op through
/// `apply_op_projected`, appended as `Actor::Housekeeping` so positional undo
/// never reverts a repair. The app's `repair` module drives each.
pub mod repair;

/// Op-log ingest for a peer's replicated audit records
/// (`ingest_replicated_record`), plus `get_block_edit_heads` and
/// `parse_parent_seqs_canonical`.
pub mod dag;

pub mod reverse;

/// The op-log→SQL projection queue: the `Materializer` coordinator, its
/// foreground/background consumers, dispatch, dedup, the persisted retry queue
/// and the queue metrics. The app passes its runtime handle in at construction
/// (its `setup` runs outside any runtime); tests that drive the app's command
/// layer, `CommandTx` or the reconciliation oracle live app-side as
/// `materializer_app_tests`.
pub mod materializer;

/// Shared seeded-DB proptest fixture harness: random valid block trees and op
/// chains over a real pool. `test-util` rather than `cfg(test)` because
/// `tests/reverse_proptest_b1.rs` and the app crate's materializer proptests
/// share it.
#[cfg(any(test, feature = "test-util"))]
pub mod proptest_db_harness;
