//! Tauri command handlers for the Agaric app.
//!
//! Write contract (post-#1257): inside a single `CommandTx`, each forward
//! mutating command appends its op to the op_log (`append_local_op_in_tx`)
//! and then projects it by driving the SHARED `apply_*_via_loro`
//! engine-apply — the very same engine apply + SQL projection the
//! boot-replay / sync `ApplyOp` path uses — rather than hand-rolling its
//! own table writes. Exceptions that still write tables directly: the
//! undo/redo/revert family (appends the reverse op, then projects it via
//! `apply_reverse_in_tx`'s dedicated reverse SQL — `apply_op_tx` has no
//! reverse semantics) and derived-column fix-ups (`block_cleanup`, e.g.
//! `rederive_page_and_space_ids` run in-tx after a move/restore apply). No
//! command path advances the apply cursor: the snapshot pass moves it past
//! local ops once the engine snapshots hold them, and boot replay
//! re-applies the ops after the last pass. Cursor-advancing apply is owned by the
//! materializer (sync / boot replay via `dispatch_op`). After commit, the
//! command enqueues background cache work (tags, pages, agenda,
//! block_links) which the materializer fans out via `dispatch_commit()`.
//!
//! All commands return `Result<T, AppError>` — `AppError` already implements
//! `Serialize` for Tauri 2 command error propagation.

use std::sync::{Arc, Mutex};

use serde::Serialize;
use specta::Type;
use sqlx::SqlitePool;
use tauri::State;

use crate::db::{CommandTx, ReadPool};
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::op::{DeletePropertyPayload, OpPayload, UndoResult, is_reserved_property_key};
use agaric_store::op_log;
use agaric_store::pagination::{self, BlockRow, HistoryEntry, PageResponse};
use agaric_sync::pairing::PairingSession;

// Domain sub-modules. `pub` rather than `pub(crate)` so the command tests can
// address them from an integration-test binary, which links the lib as an
// external crate. Every item inside keeps its own visibility.
pub mod advanced_query;
pub mod agenda;
pub mod attachments;
pub mod block_cleanup;
pub mod blocks;
pub mod bug_report;
pub mod canvas;
pub mod compaction;
pub mod daily_snapshot;
pub mod desktop;
pub mod downloads;
pub mod drafts;
pub mod export_zip;
pub mod file_save;
#[cfg(target_os = "android")]
pub mod folder_import;
pub mod gtk_clipboard;
pub mod history;
pub mod integrations;
pub mod journal;
pub mod link_metadata;
pub mod logging;
pub mod mcp;
pub mod mcp_agents;
pub mod meeting_attachments;
pub mod mirror;
pub mod notifier;
pub mod observability;
pub mod pages;
pub mod properties;
#[cfg(test)]
mod property_key_proptest;
pub mod property_keys;
pub mod property_options;
pub mod property_types;
pub mod property_unfit;
pub mod queries;
pub mod reconciliation;
pub mod recovery;
pub mod release_check;
pub mod spaces;
pub mod speech;
pub mod sync_cmds;
pub(crate) mod tag_defaults;
pub mod tag_pages;
pub mod tag_properties;
pub mod tag_references;
pub mod tags;
pub mod tray;

// Tauri command handlers and testable _inner functions — explicitly re-exported.
pub use agenda::{
    agenda_range_inner, count_agenda_batch_by_source, count_agenda_batch_by_source_inner,
    list_projected_agenda, list_projected_agenda_inner, list_undated_tasks,
    list_undated_tasks_inner,
};
// `_on_the_fly` exposed for date-clock-pinned regression tests.
// Tests bypass the cache (which itself reads `chrono::Local::now()` and
// produces today-anchored rows that drift over time) and call this path
// directly with a fixed `today`. Production callers use
// `list_projected_agenda_inner` (above) — they do not need `_on_the_fly`.
pub use agenda::list_projected_agenda_on_the_fly;
// Pinned-`today` reader variant, used by the agenda cache/fallback
// parity + prefilter tests so a fixture's future-dated repeat rules and the
// horizon fallback anchor to an injected reference date, not the wall clock.
// The non-test wrapper `list_projected_agenda_inner` calls it directly, so
// the re-export is only needed for the tests.
pub use agenda::list_projected_agenda_inner_with_today;
pub use attachments::{
    add_attachment_with_bytes, add_attachment_with_bytes_inner, delete_attachment,
    delete_attachment_inner, delete_removed_pictures, delete_removed_pictures_inner,
    list_attachments, list_attachments_batch, list_attachments_batch_inner, list_attachments_inner,
    list_attachments_paged_inner, list_page_attachments_inner, read_attachment,
    read_attachment_inner, rename_attachment, rename_attachment_inner,
};
pub use blocks::{
    BlockEdit, CreateBlockSpec, EditBlocksBatchResponse, MergeBlocksRequest, MergeResponse,
    PropertyLoss, PropertyLossValue, SplitBlockRequest, SplitResponse, batch_resolve,
    batch_resolve_inner, count_trash, count_trash_inner, create_block, create_block_inner,
    create_block_inner_with_space, create_blocks_batch, create_blocks_batch_inner, delete_block,
    delete_block_inner, delete_blocks_by_ids, delete_blocks_by_ids_inner, edit_block,
    edit_block_inner, edit_block_inner_with_base, edit_blocks_batch, edit_blocks_batch_inner,
    first_child_for_blocks, first_child_for_blocks_inner, get_active_block_inner, get_block,
    get_block_inner, list_blocks, list_blocks_inner, list_property_loss_values,
    list_property_loss_values_inner, list_trash, list_trash_inner, merge_blocks,
    merge_blocks_inner, move_block, move_block_inner, move_blocks_batch, move_blocks_batch_inner,
    move_blocks_to_space, move_blocks_to_space_inner, preview_space_move, preview_space_move_inner,
    purge_all_deleted_inner, purge_block, purge_block_inner, purge_blocks_by_ids,
    purge_blocks_by_ids_inner, restore_all_deleted_inner, restore_block, restore_block_inner,
    restore_blocks_by_ids, restore_blocks_by_ids_inner, search_trash, search_trash_inner,
    split_block, split_block_inner, trash_descendant_counts, trash_descendant_counts_inner,
};
pub use bug_report::{
    BugReport, LogFileEntry, RetryQueueSummary, collect_bug_report_metadata,
    collect_bug_report_metadata_inner, read_logs_for_report, read_logs_for_report_inner,
};
pub use canvas::{CanvasWrite, CanvasWriteOps, set_canvas_properties, set_canvas_properties_inner};
pub use compaction::{
    CompactionResult, CompactionStatus, PageLink, RestoreToOpResult, compact_op_log_cmd,
    compact_op_log_cmd_inner, get_compaction_status, get_compaction_status_inner,
};
pub use drafts::{
    FlushAllDraftsResult, delete_draft, flush_all_drafts, flush_all_drafts_inner, flush_draft,
    flush_draft_inner, list_drafts, list_drafts_inner, save_draft,
};
#[cfg(any(test, feature = "test-util"))]
pub use history::find_undo_group_inner;
pub use history::{
    apply_reverse_in_tx, compute_block_vs_current_diff, compute_block_vs_current_diff_inner,
    compute_edit_diff, compute_edit_diff_inner, list_page_history, list_page_history_inner,
    redo_page_op, redo_page_op_inner, restore_page_to_op, restore_page_to_op_inner, revert_ops,
    revert_ops_inner, undo_op, undo_op_inner, undo_ops, undo_ops_inner, undo_page_group,
    undo_page_group_inner,
};
pub use integrations::{
    fetch_issue_statuses, fetch_issue_statuses_inner, list_integrations, list_integrations_inner,
    remove_integration, remove_integration_inner, set_integration, set_integration_inner,
};
pub use journal::{
    capture_to_journal_inner, get_journal_page_by_date, get_journal_page_by_date_inner,
    journal_for_date_inner, list_journal_days_inner, list_journal_pages_in_range,
    list_journal_pages_in_range_inner, navigate_journal_inner, quick_capture_block,
    quick_capture_block_inner, today_journal_inner,
};
pub use link_metadata::{
    fetch_link_metadata, fetch_link_metadata_inner, get_link_metadata, get_link_metadata_inner,
};
pub use logging::log_frontend;
pub use mcp::{
    McpStatus, McpToggleGate, get_mcp_status, get_mcp_status_inner, mcp_disconnect_all,
    mcp_disconnect_all_inner, mcp_set_enabled, mcp_set_enabled_inner,
};
pub use pages::{
    AgentPage, ImportBibliographyResult, ImportMerge, MCP_PAGE_LIMIT_CAP, PAGE_LINKS_EDGE_CAP,
    PageBuffer, PageHeading, PageLinksResponse, PageSourceReport, PageSubtreeResponse, PasteInput,
    PasteSplice, PastedBlocks, SourceSaveFlags, append_markdown_inner, apply_page_source,
    apply_page_source_inner, duplicate_block, duplicate_block_inner, export_page_markdown,
    export_page_markdown_inner, get_blocks_source, get_blocks_source_inner, get_page_aliases,
    get_page_aliases_inner, get_page_buffer, get_page_buffer_inner, get_page_for_agent_inner,
    get_page_inner, import_bibliography, import_bibliography_inner, import_markdown,
    import_markdown_in_run, import_markdown_inner, import_markdown_with_progress,
    link_import_anchors, link_import_anchors_inner, list_all_pages_in_space,
    list_all_pages_in_space_inner, list_import_merges, list_import_merges_inner,
    list_page_aliases_by_prefix, list_page_aliases_by_prefix_inner, list_page_links,
    list_page_links_inner, list_page_links_inner_with_cap, list_template_page_ids_in_space,
    list_template_page_ids_in_space_inner, load_page_subtree, load_page_subtree_inner,
    paste_blocks, paste_blocks_inner, resolve_page_by_alias, resolve_page_by_alias_inner,
    set_page_aliases, set_page_aliases_inner,
};
pub use properties::{
    DEFAULT_PROPERTY_DEFS, PropertyUsage, count_property_usage, count_property_usage_inner,
    create_property_def, create_property_def_in_tx, create_property_def_inner,
    create_property_def_state_inner, delete_property, delete_property_def,
    delete_property_def_inner, delete_property_inner, get_batch_properties,
    get_batch_properties_inner, get_properties, get_properties_inner, get_property,
    get_property_def, get_property_def_inner, get_property_inner, list_property_defs,
    list_property_defs_inner, list_property_keys, list_property_keys_inner, list_property_values,
    list_property_values_inner, seed_default_property_defs_in_tx, set_due_date, set_due_date_inner,
    set_priority, set_priority_inner, set_property, set_property_batch, set_property_batch_inner,
    set_property_def_description, set_property_def_description_inner, set_property_inner,
    set_property_list_inner, set_property_reporting_inner, set_scheduled_date,
    set_scheduled_date_inner, set_todo_state, set_todo_state_batch, set_todo_state_batch_inner,
    set_todo_state_batch_reporting_inner, set_todo_state_inner, set_todo_state_reporting_inner,
    update_property_def_options, update_property_def_options_inner,
};
pub use property_keys::{
    PropertyMergeCounts, merge_property_key, merge_property_key_inner, preview_property_merge,
    preview_property_merge_inner, rename_property_key, rename_property_key_inner,
};
pub use property_options::{rename_property_option, rename_property_option_inner};
pub use property_types::{
    ListSeparator, PropertyTypeChangeCounts, PropertyTypeChangeKind, PropertyTypeChangeValue,
    PropertyTypeTarget, change_property_type, change_property_type_inner,
    list_property_type_change_values, list_property_type_change_values_inner,
    preview_property_type_change, preview_property_type_change_inner,
};
pub use property_unfit::{
    DistinctUnfitValue, PropertyUnfitCounts, PropertyValueForm, UnfitMoveCounts,
    UnfitPropertyValue, UnfitValueReplacement, add_unfit_values_to_options,
    add_unfit_values_to_options_inner, convert_unfit_property_values,
    convert_unfit_property_values_inner, list_distinct_unfit_property_values,
    list_distinct_unfit_property_values_inner, list_unfit_property_values,
    list_unfit_property_values_inner, move_unfit_property_values, move_unfit_property_values_inner,
    preview_unfit_property_move, preview_unfit_property_move_inner, remove_unfit_property_values,
    remove_unfit_property_values_inner,
};
pub use queries::{
    DateFilter, DateOp, MatchOffset, NamedDateRange, PropertyFilter, SearchBlockRow, SearchFilter,
    SearchPropertyFilter, TagFilterExpr, count_backlinks_batch, count_backlinks_batch_inner,
    count_backlinks_in_page, count_backlinks_in_page_inner, count_unlinked_references,
    count_unlinked_references_inner, filtered_blocks_query, filtered_blocks_query_inner,
    get_backlinks, get_backlinks_inner, get_status, get_status_inner, list_backlinks_grouped,
    list_backlinks_grouped_inner, list_outgoing_links, list_outgoing_links_inner,
    list_unlinked_references, list_unlinked_references_inner, query_by_property,
    query_by_property_inner, search_blocks, search_blocks_inner,
};
pub use recovery::{get_boot_failure, get_recovery_status};
pub use spaces::{
    McpSpaceRow, ResolvedPageTitle, SpaceRow, create_page_in_space, create_page_in_space_inner,
    create_space, create_space_inner, list_spaces, list_spaces_inner, list_spaces_registry_inner,
    resolve_page_title, resolve_page_title_inner,
};
pub use sync_cmds::{
    LocalSyncAddress, QuarantinedSlotList, SyncRelaySettings, cancel_pairing, cancel_pairing_inner,
    cancel_sync, cancel_sync_inner, confirm_pairing, confirm_pairing_inner, delete_peer_ref,
    delete_peer_ref_inner, get_bind_exposure_status, get_device_id, get_device_id_inner,
    get_local_sync_address, get_local_sync_address_inner, get_mdns_status,
    get_os_network_block_status, get_sync_relay_settings, get_sync_relay_settings_inner,
    list_peer_refs, list_peer_refs_inner, list_quarantined_sync_slots,
    list_quarantined_sync_slots_inner, readmit_quarantined_sync_slot,
    readmit_quarantined_sync_slot_inner, set_peer_address, set_peer_address_inner,
    set_sync_relay_settings, set_sync_relay_settings_inner, start_pairing,
    start_pairing_armed_inner, start_pairing_inner, start_sync, start_sync_inner, update_peer_name,
    update_peer_name_inner,
};
pub use tag_pages::{
    create_tag_page, create_tag_page_inner, create_tag_page_titled, create_tag_page_titled_inner,
};
pub use tag_properties::{
    SuggestedProperty, TaggedBlocksWrite, TaggedWriteCounts, list_suggested_properties,
    list_suggested_properties_inner, preview_set_property_on_tagged_blocks,
    preview_set_property_on_tagged_blocks_inner, set_property_on_tagged_blocks,
    set_property_on_tagged_blocks_inner,
};
pub use tag_references::{
    ReferenceClass, ReferencingKey, list_reference_classes, list_reference_classes_inner,
    list_referencing_keys, list_referencing_keys_inner,
};
pub use tags::{
    add_tag, add_tag_inner, add_tags_by_ids, add_tags_by_ids_inner, list_all_tags_in_space,
    list_all_tags_in_space_inner, list_block_tags_in_page, list_block_tags_in_page_inner,
    list_inherited_tags_for_block, list_inherited_tags_for_block_inner, list_tags_by_prefix,
    list_tags_by_prefix_inner, list_tags_for_block, list_tags_for_block_inner, list_tags_inner,
    query_by_tags, query_by_tags_inner, remove_tag, remove_tag_inner,
};

// pub(crate) helpers used by other crate modules (e.g. recurrence.rs)
// `create_block_in_tx` / `set_property_in_tx` moved to the neutral
// `agaric_engine::block_ops` layer (removing the residual
// `recurrence → commands` / `spaces → commands` upward edges). Re-export
// keeps `crate::commands::{create_block_in_tx, set_property_in_tx}` and the
// ~20 command-internal callers (journal/pages/spaces/properties, via the
// `super::*` glob) churn-free. `delete_property_in_tx` still lives in
// `commands::blocks`.
pub(crate) use agaric_engine::block_ops::{
    create_block_in_space, create_block_in_tx, set_property_in_tx,
};
pub(crate) use blocks::delete_property_in_tx;
// `is_valid_iso_date` (+ its delegate `validate_date_format`) moved to
// the neutral `agaric_engine::block_ops` layer. Re-export keeps the
// `crate::commands::is_valid_iso_date` / `crate::commands::validate_date_format`
// paths and every unqualified command-internal caller (via the `super::*`
// glob) churn-free; `recurrence` now imports `is_valid_iso_date` directly
// from `agaric_engine::block_ops`.
pub(crate) use agaric_engine::block_ops::{is_valid_iso_date, validate_date_format};

// `MAX_CONTENT_LENGTH` / `MAX_BLOCK_DEPTH` moved alongside
// `create_block_in_tx` into `agaric_engine::block_ops`. Re-export keeps
// `crate::commands::MAX_CONTENT_LENGTH` (MCP #699, tests) and every
// glob-internal caller (`move_ops.rs`, `drafts.rs`) resolving unchanged.
pub(crate) use agaric_engine::block_ops::{MAX_BLOCK_DEPTH, MAX_CONTENT_LENGTH};

// The `MAX_BATCH_BLOCK_IDS` cap and its shared `ensure_batch_within_cap`
// guard moved down into `agaric_store::pagination` (the store layer) so store-side
// callers like `pagination::trash::trash_descendant_counts` enforce the cap
// without reaching *up* into `commands`. The guard helper is re-exported
// here so every production `*_by_ids` call site keeps using
// `crate::commands::ensure_batch_within_cap` unchanged; the `MAX_BATCH_BLOCK_IDS`
// constant is referenced directly at its store home (`agaric_store::pagination::…`)
// by the doc-links / tests that cite it, so it needs no (lib-unused) re-export.
pub(crate) use agaric_store::pagination::ensure_batch_within_cap;

/// Maximum allowed attachment size (50 MB).
///
/// Visible beyond this module so the markdown importer can pre-check a
/// referenced vault file's size (warn + skip oversized) before handing it to
/// the bytes-based attachment ingest, which re-checks against the same
/// constant; `pub` since #4499 phase 0d, for the moved attachment tests.
pub const MAX_ATTACHMENT_SIZE: i64 = 50 * 1024 * 1024;

/// Maximum AGGREGATE size (bytes) of ALL attachment bytes accepted in a single
/// `import_markdown` call.
///
/// The per-file [`MAX_ATTACHMENT_SIZE`] (50 MB) cap bounds ONE attachment, but
/// the importer receives the whole `Vec<VaultFile>` over IPC with every
/// referenced file's bytes resident in memory at once and retains it for the
/// entire chunked import (attachments are ingested only after the writer tx
/// commits). With no aggregate ceiling a vault referencing hundreds of large
/// assets could drive the process toward OOM before the per-file guard — which
/// runs per ingest — ever fires. 512 MB ≈ 10 files at the 50 MB per-file max,
/// or many thousands of typical sub-MB screenshots — comfortably beyond any
/// realistic single-import working set while staying an order of magnitude
/// under the memory a desktop build can absorb transiently. Enforced ONCE at
/// the command boundary (before any ingest), so an over-budget import is
/// rejected up front rather than partially applied.
pub(crate) const MAX_TOTAL_ATTACHMENT_BYTES: i64 = 512 * 1024 * 1024;

/// Maximum NUMBER of attachment files accepted in a single `import_markdown`
/// call. Independent of the byte budget: a pathological payload of very
/// many tiny files still costs per-file ingest work (a fresh writer tx, blake3
/// hash, disk write) and unbounded `Vec` capacity even while well under the
/// byte cap. 10_000 comfortably exceeds any real vault's referenced-asset set
/// for one import while bounding the worst case.
pub const MAX_ATTACHMENT_FILE_COUNT: usize = 10_000;

/// Allowed MIME type patterns for attachments.
/// Patterns ending with `/*` match any subtype under that top-level type.
const ALLOWED_MIME_PATTERNS: &[&str] = &[
    "image/*",
    "audio/*",
    "application/pdf",
    "text/*",
    "application/json",
    "application/zip",
    "application/x-tar",
];

// ---------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------

// `validate_date_format` moved to `agaric_engine::block_ops` (pure;
// `AppError` + `chrono` only) and is re-exported above so the unqualified
// command-internal callers (agenda / journal / blocks::queries) keep
// resolving it via the `super::*` glob unchanged.

/// A date range for agenda queries. Both fields must be in `YYYY-MM-DD` format.
#[derive(Debug, Clone, serde::Deserialize, Serialize, Type)]
pub struct DateRange {
    pub start: String,
    pub end: String,
}

/// Per-command IPC request DTO for the [`list_blocks`] Tauri command
/// (#2277 item 7).
///
/// This is the intentional, semantic IPC boundary type for `list_blocks`:
/// one explicit `*Request` DTO per command as the IPC boundary type — the
/// grouping reflects the request, NOT the `tauri-specta` argument limit. A
/// new `list_blocks` filter is added as a field here, never as a fresh
/// top-level command argument. This replaces the older arg-count-driven
/// `AgendaQuery` overflow bundle, whose only job was to keep the command
/// under the transport arg cap; the three agenda knobs (`date`,
/// `date_range`, `source`) now flatten directly into this request instead
/// of nesting one struct inside another.
///
/// The orthogonal space-scoping concern (`SpaceScope`) is deliberately
/// kept as a separate command argument, not folded in here.
///
/// Each field is threaded into `list_blocks_inner` as an individual
/// parameter — the request shape is the IPC boundary concern only. Every
/// filter is optional; `None` means "no filter applies" (the common case).
///
/// Serde `rename_all = "camelCase"` matches the Tauri command-arg
/// convention (camelCase keys on the IPC boundary), so the
/// TS call site can build the request with camelCase keys without an
/// extra translation layer.
#[derive(Debug, Clone, Default, serde::Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListBlocksRequest {
    /// Restrict to children of this parent block.
    pub parent_id: Option<BlockId>,
    /// Restrict to a single `block_type`.
    pub block_type: Option<String>,
    /// Restrict to blocks carrying this tag.
    pub tag_id: Option<String>,
    /// Single-date agenda lookup (`YYYY-MM-DD`).
    pub date: Option<String>,
    /// Date-range agenda lookup (inclusive on both ends).
    pub date_range: Option<DateRange>,
    /// Optional agenda source filter (`due_date` / `scheduled_date`).
    pub source: Option<String>,
    /// Drop rows whose `todo_state` is listed, in SQL rather than after the
    /// page limit (#5074). Valid on the `date` agenda branch only — every
    /// other branch rejects it, see [`list_blocks_inner`].
    pub exclude_todo_states: Option<Vec<String>>,
    /// Opaque pagination cursor.
    pub cursor: Option<String>,
    /// Page size.
    pub limit: Option<i64>,
}

/// Per-command IPC request DTO for the [`query_by_property`] Tauri command
/// (#2277 item 7).
///
/// This is the intentional, semantic IPC boundary type for
/// `query_by_property`: one explicit `*Request` DTO per command as the IPC
/// boundary type — the grouping reflects the request, NOT the
/// `tauri-specta` argument limit. A new `query_by_property` filter is added
/// as a field here, never as a fresh top-level command argument. This
/// replaces the older arg-count-driven `ExtraQueryFilters` overflow
/// bundle, which split params arbitrarily (some top-level, some bundled)
/// purely to stay under the transport arg cap; all query params now live
/// together in this one request.
///
/// The orthogonal space-scoping concern (`SpaceScope`) is deliberately
/// kept as a separate command argument, not folded in here.
///
/// Each field is threaded into `query_by_property_inner` as an individual
/// parameter — the request shape is the IPC boundary concern only.
///
/// Serde `rename_all = "camelCase"` matches the Tauri command-arg
/// convention (camelCase keys on the IPC boundary), so the
/// TS call site can build the request with camelCase keys without an
/// extra translation layer.
#[derive(Debug, Clone, Default, serde::Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueryByPropertyRequest {
    /// Property key to match (required).
    pub key: String,
    /// Match on `value_text` equality/comparison.
    pub value_text: Option<String>,
    /// Match on `value_date` equality/comparison.
    pub value_date: Option<String>,
    /// Comparison operator (`eq` / `neq` / `lt` / `gt` / `lte` / `gte`).
    pub operator: Option<String>,
    /// Opaque pagination cursor.
    pub cursor: Option<String>,
    /// Page size.
    pub limit: Option<i64>,
    /// Exclude rows whose `parent_id` matches.
    /// `IS NOT` semantics so NULL parents are kept.
    pub exclude_parent_id: Option<String>,
    /// Drop rows whose content is NULL, empty, or
    /// whitespace-only (matches FE `!b.content?.trim()`).
    pub content_non_empty: Option<bool>,
    /// Push `block_type = ?` into SQL.
    pub block_type: Option<String>,
    /// Push `value_text IN (...)` into SQL via
    /// `json_each`. Mutually exclusive with `value_text`.
    pub value_text_in: Option<Vec<String>>,
    /// Push `value_date >= from AND value_date < to`
    /// into SQL (half-open `[from, to)` range).
    pub value_date_range: Option<(String, String)>,
    /// #738 sub-2 — push `b.todo_state NOT IN (...)` into SQL so the
    /// DuePanel's overdue query can exclude completed (`DONE`) tasks at
    /// the database layer instead of post-filtering a capped page. NULL
    /// `todo_state` rows are retained (only the listed states are
    /// dropped). `None` / empty preserves the unfiltered behaviour.
    pub exclude_todo_states: Option<Vec<String>>,
}

/// #2468: a mutating command's response plus the `OpRef`(s) of the op-log
/// rows the command appended, so the frontend can seed its undo stack with
/// exact refs at `notifyUndoNewAction` time (ref-addressed undo via
/// `undo_op` / `undo_ops`) instead of positional depth accounting.
///
/// `inner` is `#[serde(flatten)]`ed, so the wire shape is a strict
/// SUPERSET of the pre-#2468 response (`{ ...T, op_refs }` — the specta
/// binding is `T & { op_refs: OpRef[] }`): existing frontend call sites
/// keep type-checking unchanged while migrated ones read `op_refs`.
///
/// `op_refs` preserves append order. Single-op commands carry exactly one
/// entry. An empty Vec means "appended nothing — nothing to undo", which the
/// frontend must handle by skipping the undo-stack push: `delete_property` of
/// a key the block does not hold answers it (#5898). The tag no-ops are
/// rejected with errors by `add_tag_inner` / `remove_tag_inner` instead.
#[derive(Debug, Clone, Serialize, Type)]
pub struct WithOps<T> {
    #[serde(flatten)]
    pub inner: T,
    /// The op-log refs appended by this command, in append order.
    pub op_refs: Vec<agaric_store::op::OpRef>,
}

/// Run a mutating command future inside a
/// [`agaric_store::task_locals::LAST_APPEND`] capture scope and attach the
/// harvested `OpRef`s to the response.
///
/// This reuses the exact mechanism the MCP dispatch layer uses to attribute
/// produced ops to a tool call (`mcp::rmcp_adapter` / `mcp::server`):
/// `op_log::append_local_op_in_tx` records every appended `(device_id,
/// seq)` into the task-local, which is drained AFTER the future completes.
/// Because the scope is task-local and the command future runs to
/// completion inside it, the captured refs correspond to EXACTLY the ops
/// this command appended — a concurrent writer (another command, an MCP
/// tool) cannot leak refs in, and "latest op" is never consulted. On error
/// the captured refs are discarded along with the failed transaction.
///
/// `pub` so the integration tests can run an `_inner` under the exact
/// capture the `#[tauri::command]` wrapper uses (the wrapper itself needs
/// `State`).
pub async fn capture_op_refs<T, F>(fut: F) -> Result<WithOps<T>, AppError>
where
    F: std::future::Future<Output = Result<T, AppError>>,
{
    let (result, op_refs) = agaric_store::task_locals::LAST_APPEND
        .scope(std::cell::RefCell::new(Vec::new()), async move {
            let r = fut.await;
            let refs = agaric_store::task_locals::take_appends();
            (r, refs)
        })
        .await;
    result.map(|inner| WithOps { inner, op_refs })
}

/// Reply of the single-block soft-delete [`delete_block`].
///
/// #4523 — [`Self::affected_page_ids`] is the single-delete counterpart of
/// [`BatchDeleteResponse::affected_page_ids`], and exists for exactly the same
/// reason one command over: the cascade walks the seed's whole `parent_id`
/// subtree WITHOUT a page-boundary stop
/// ([`agaric_store::block_descendants::collect_subtree_ids_unbounded`] filters
/// on `deleted_at` and depth, never on `block_type`), so trashing one page
/// tombstones its nested PAGE children too — and the caller only ever knew
/// about the id it sent.
///
/// [`Self::descendants_affected`] is why the count was not enough: it is a
/// COUNT, and a count cannot drive an eviction. The `[[` picker's per-space
/// name cache is filled once from `list_all_pages_in_space` (`block_type =
/// 'page' AND deleted_at IS NULL AND space_id = ?`) and has no other delete
/// signal, so a cascaded nested page went on being offered — and linking to a
/// page in the trash — for the rest of the session. #4450 fixed the root,
/// #4521 fixed the batch cascade, and this closes the single-delete arm, which
/// is the more common gesture of the two.
#[derive(Debug, Clone, Serialize, Type)]
pub struct DeleteResponse {
    pub block_id: String,
    pub deleted_at: i64,
    /// Number of `blocks` rows whose `deleted_at` flipped NULL → non-NULL.
    /// Seed-INCLUSIVE despite the name (the cohort's depth-0 anchor is the
    /// seed), so a lone leaf delete reports `1`.
    pub descendants_affected: u64,
    /// Every `block_type = 'page'` id inside that same cascade — the deleted
    /// seed itself when it is a page, plus any nested pages the cascade swept
    /// with it (#4523). Content blocks are deliberately excluded: the picker
    /// never offers them, so including them would only inflate the caller's
    /// fan-out budget (see `NAME_CACHE_FANOUT_MAX_IDS`) with events that
    /// cannot match anything.
    ///
    /// EMPTY is a meaningful, common answer — deleting a content block, or a
    /// page whose descendants are all content. It never means "unknown".
    ///
    /// Unlike [`BatchDeleteResponse::affected_page_ids`] there is no
    /// skipped-input case to reason about: this command errors on a missing or
    /// already-deleted seed rather than silently dropping it, so a successful
    /// reply always has the seed in the cohort. A caller may still union with
    /// its own id for free — `usePageDeleteAction` does, so the two delete
    /// paths read the same way.
    pub affected_page_ids: Vec<String>,
}

/// Reply of the batch soft-delete [`delete_blocks_by_ids`].
///
/// #4480 — this used to be a bare `i64` count. A count is enough to word a
/// toast, but not to invalidate anything: the cascade tombstones the whole
/// `parent_id` subtree of every root, and that walk does NOT stop at a nested
/// page boundary ([`agaric_store::block_descendants::collect_subtree_ids_unbounded`]
/// carries no `block_type` filter), so a selected page's PAGE children are
/// deleted too while the caller only ever knew about the roots it sent. The
/// `[[` picker's per-space name cache is filled once from
/// `list_all_pages_in_space` (`block_type = 'page' AND deleted_at IS NULL AND
/// space_id = ?`) and has no other delete signal, so those cascaded pages went
/// on being offered for the rest of the session — #4450's defect surviving one
/// level down.
///
/// [`Self::affected_page_ids`] is the missing half: the command already
/// resolves the exact cohort it tombstones, so it reports the PAGE subset of
/// it rather than making the frontend re-derive a subtree walk it cannot see.
/// (Contrast [`DeleteResponse::descendants_affected`], which is a COUNT and
/// therefore cannot drive an eviction — the asymmetry #4480 identified is real
/// but is between "knows the cohort" and "reports the cohort", not between
/// delete and move.)
#[derive(Debug, Clone, Serialize, Type)]
pub struct BatchDeleteResponse {
    /// Number of `blocks` rows whose `deleted_at` flipped NULL → non-NULL
    /// (roots + cascaded descendants combined). The former return value.
    pub deleted_count: i64,
    /// Every `block_type = 'page'` id inside that cascade — the selected page
    /// roots plus any nested pages the cascade swept with them. Content blocks
    /// are deliberately excluded: the picker never offers them, so including
    /// them would only inflate the caller's fan-out budget (see
    /// `NAME_CACHE_FANOUT_MAX_IDS`) with events that cannot match anything.
    ///
    /// Ids the batch SKIPPED (missing / already soft-deleted at probe time)
    /// are absent — they were never in the cohort. A caller that wants the
    /// pre-#4480 "evict everything I asked for" behaviour must union this with
    /// its own input list; `handleTrash` does exactly that.
    pub affected_page_ids: Vec<String>,
    /// The `deleted_at` every root and descendant was stamped with, which
    /// `restore_block` takes to bring back one root's cohort; `None` when no
    /// id was live to delete.
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct RestoreResponse {
    pub block_id: String,
    pub restored_count: u64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PurgeResponse {
    pub block_id: String,
    pub purged_count: u64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct BulkTrashResponse {
    pub affected_count: u64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct MoveResponse {
    pub block_id: String,
    pub new_parent_id: Option<String>,
    pub new_position: i64,
}

/// Reply of [`create_blocks_batch`] and [`duplicate_block`].
/// `#[serde(flatten)]` cannot wrap a `Vec`, so the list rides under a key and
/// [`WithOps`] puts `op_refs` beside it (#5140).
#[derive(Debug, Clone, Serialize, Type)]
pub struct CreatedBlocks {
    /// One row per created block: per spec in input order, or the copy's root
    /// then its descendants depth-first.
    pub blocks: Vec<BlockRow>,
}

/// Reply of [`move_blocks_batch`]; same envelope as [`CreatedBlocks`].
#[derive(Debug, Clone, Serialize, Type)]
pub struct MovedBlocks {
    /// One row per moved root, in input order.
    pub moves: Vec<MoveResponse>,
}

/// Reply of [`move_blocks_to_space`]; same envelope as [`CreatedBlocks`], for a count.
#[derive(Debug, Clone, Serialize, Type)]
pub struct MovedToSpace {
    /// How many live blocks moved; a missing or deleted id is skipped.
    pub moved: i64,
}

/// Reply of [`set_todo_state`]: the block, and the day of the next occurrence
/// the write made, or whether completing it made none because its `repeat` has
/// no due or scheduled date to shift.
#[derive(Debug, Clone, Serialize, Type)]
pub struct TodoStateSet {
    #[serde(flatten)]
    pub block: BlockRow,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub repeat_needs_date: bool,
    /// The first of the next occurrence's two dates, where the task lists have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_date: Option<String>,
}

/// A write that completed no repeat.
impl From<BlockRow> for TodoStateSet {
    fn from(block: BlockRow) -> Self {
        Self {
            block,
            repeat_needs_date: false,
            next_date: None,
        }
    }
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde passes a reference"
)]
fn is_zero(count: &i64) -> bool {
    *count == 0
}

/// Reply of [`set_todo_state_batch`]; same envelope as [`CreatedBlocks`], for
/// a count (#6156).
#[derive(Debug, Clone, Serialize, Type)]
pub struct TodoStateBatch {
    /// How many live blocks it set; a missing or deleted id is skipped.
    pub updated: i64,
    /// How many repeating tasks it completed: a batch makes no next
    /// occurrence, so the user is told.
    #[serde(skip_serializing_if = "is_zero")]
    pub repeats_skipped: i64,
}

/// Reply of [`set_property_batch`]; same envelope as [`TodoStateBatch`].
#[derive(Debug, Clone, Serialize, Type)]
pub struct PropertyBatch {
    /// How many live blocks it set; a missing or deleted id is skipped.
    pub updated: i64,
}

/// Reply of [`add_tags_by_ids`]; same envelope as [`TodoStateBatch`].
#[derive(Debug, Clone, Serialize, Type)]
pub struct TagBatch {
    /// How many blocks it newly tagged.
    pub tagged: i64,
}

/// One tag attached to one block: a row of [`list_block_tags_in_page`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct BlockTagRow {
    pub block_id: String,
    pub tag_id: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct TagResponse {
    pub block_id: String,
    pub tag_id: String,
}

/// #2468: echo payload for `delete_property` (previously returned unit).
/// Exists so the command can ride the [`WithOps`] flatten (a unit can't be
/// flattened) and surface the produced op ref to the frontend undo stack.
#[derive(Debug, Clone, Serialize, Type)]
pub struct DeletePropertyResponse {
    pub block_id: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, Type)]
pub struct PropertyRow {
    pub key: String,
    pub value_text: Option<String>,
    pub value_num: Option<f64>,
    pub value_date: Option<String>,
    pub value_ref: Option<String>,
    /// Native boolean property storage. SQLite represents booleans
    /// as INTEGER (0/1, with a CHECK constraint allowing only NULL/0/1).
    pub value_bool: Option<i64>,
    /// A list value (#6741), its items in the order written. Left out when
    /// the row holds none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub value_list: Option<agaric_store::op::PropertyList>,
}

/// Input bundle for the `set_property` Tauri command — collects all
/// possible typed values into a single struct. Exactly one field should be
/// `Some` for non-reserved keys (the inner validator enforces this);
/// reserved-key clears may pass all-None.
#[derive(Debug, Clone, Default, Serialize, serde::Deserialize, Type)]
pub struct SetPropertyArgs {
    #[serde(default)]
    pub value_text: Option<String>,
    #[serde(default)]
    pub value_num: Option<f64>,
    #[serde(default)]
    pub value_date: Option<String>,
    #[serde(default)]
    pub value_ref: Option<String>,
    /// Native boolean property value (`true` / `false`).
    #[serde(default)]
    pub value_bool: Option<bool>,
    /// A list value (#6741), taken by a key its space declares `multiple`.
    #[serde(default)]
    pub value_list: Option<agaric_store::op::PropertyList>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, sqlx::FromRow, specta::Type)]
pub struct AttachmentRow {
    pub id: agaric_core::ulid::BlockId,
    pub block_id: agaric_core::ulid::BlockId,
    pub mime_type: String,
    pub filename: String,
    pub size_bytes: i64,
    pub fs_path: String,
    /// Epoch-ms (attachments.created_at is INTEGER since migration 0081).
    pub created_at: i64,
    /// blake3 hex digest of the file bytes (#1453 Phase 1). Same scheme as the
    /// file-sync layer (`sync_files.rs`), so it matches the sync offer's hash.
    ///
    /// `None` for rows attached before migration 0093, or whose file was
    /// missing on disk when the boot-time backfill ran. Persisted only — the
    /// dedup / skip-transfer / mutation-safety USES of it are follow-ups.
    #[serde(default)]
    pub content_hash: Option<String>,
}

/// Check whether `mime` matches one of [`ALLOWED_MIME_PATTERNS`].
///
/// Wildcard patterns like `"image/*"` match any subtype under that
/// top-level type (e.g. `"image/png"`, `"image/jpeg"`).
fn is_mime_allowed(mime: &str) -> bool {
    for pattern in ALLOWED_MIME_PATTERNS {
        if let Some(prefix) = pattern.strip_suffix('*') // e.g. "image/"
            && prefix.ends_with('/')
        {
            if let Some(subtype) = mime.strip_prefix(prefix) {
                // Require a non-empty subtype with no further '/', so
                // "image/" (empty) and "image/../x" (multi-segment) are
                // rejected rather than accepted by a bare prefix match.
                if !subtype.is_empty() && !subtype.contains('/') {
                    return true;
                }
            }
        } else if *pattern == mime {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod is_mime_allowed_tests {
    use super::is_mime_allowed;

    #[test]
    fn wildcard_accepts_valid_subtype() {
        assert!(is_mime_allowed("image/png"));
        assert!(is_mime_allowed("image/jpeg"));
        assert!(is_mime_allowed("text/plain"));
    }

    #[test]
    fn audio_wildcard_accepts_recordings_and_dropped_files() {
        assert!(is_mime_allowed("audio/webm"));
        assert!(is_mime_allowed("audio/ogg"));
        assert!(is_mime_allowed("audio/mpeg"));
    }

    #[test]
    fn wildcard_rejects_empty_subtype() {
        assert!(!is_mime_allowed("image/"));
        assert!(!is_mime_allowed("text/"));
    }

    #[test]
    fn wildcard_rejects_multi_segment_subtype() {
        assert!(!is_mime_allowed("image/../x"));
        assert!(!is_mime_allowed("image/png/extra"));
    }

    #[test]
    fn exact_match_still_works() {
        assert!(is_mime_allowed("application/pdf"));
        assert!(is_mime_allowed("application/json"));
        assert!(is_mime_allowed("application/zip"));
    }

    #[test]
    fn non_matching_type_rejected() {
        assert!(!is_mime_allowed("video/mp4"));
        assert!(!is_mime_allowed("application/octet-stream"));
        assert!(!is_mime_allowed("image"));
    }
}

/// A property definition from the schema registry.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PropertyDefinition {
    pub key: String,
    pub value_type: String,
    pub options: Option<String>, // JSON array string for select types
    pub created_at: String,
    /// A built-in definition (#5841): fixed in code, never stored, and refused
    /// by every definition write.
    pub builtin: bool,
    /// The key holds a list of `value_type` items (#6741); never a built-in.
    /// Left out when `false`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub multiple: bool,
    /// The user's note on what the key is for; never a built-in's, which the
    /// frontend describes from its own catalog. Left out when `None`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub description: Option<String>,
}

impl From<PropertyDefinition> for agaric_store::op::PropertyDefState {
    fn from(def: PropertyDefinition) -> Self {
        Self {
            value_type: def.value_type,
            options: def.options,
            multiple: def.multiple,
            description: def.description,
        }
    }
}

// ---------------------------------------------------------------------------
// Sync pairing & session types
// ---------------------------------------------------------------------------

pub use agaric_sync::pairing::PairingInfo;

/// Response payload returned by [`start_sync`].
#[derive(Debug, Clone, Serialize, Type)]
pub struct SyncSessionInfo {
    pub state: String,
    pub local_device_id: String,
    pub remote_device_id: String,
    pub ops_received: u64,
    pub ops_sent: u64,
}

/// Managed state holding the current active pairing session (if any).
///
/// Uses a std `Mutex` (not tokio) because the critical section is
/// trivially short (swap an `Option`).
pub struct PairingState(pub Mutex<Option<PairingSession>>);

// ---------------------------------------------------------------------------
// batch_resolve — single-query multi-block metadata lookup
// ---------------------------------------------------------------------------

/// Lightweight metadata returned by [`batch_resolve_inner`].
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct ResolvedBlock {
    pub id: String,
    /// `content` column — page title, tag name, or content text, carried
    /// **verbatim**: [`batch_resolve_inner`] selects `b.content AS title`
    /// with no truncation, so this is the block's FULL content and is
    /// unbounded in length (#4237 — the comment used to say "truncated",
    /// which it never was).
    ///
    /// Bounding it is the consumer's obligation, and the consumer that owns
    /// that bound is `src/lib/block-title.ts`'s `normalizeBlockRefTitle`
    /// (#4228): first line, placeholder-substituted, capped, applied at the
    /// seed for every writer of the resolve store. Do NOT "fix" this by
    /// truncating here — a second, differently-shaped bound upstream
    /// reintroduces exactly the two-owners problem #4228 removed. A bound at
    /// the IPC layer is a separate design decision with its own consumers to
    /// check.
    pub title: Option<String>,
    pub block_type: String,
    pub deleted: bool,
    /// The page the block is on, a page's own id for a page. Left out when it
    /// is on none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub page_id: Option<String>,
}

/// Internal row type for the batch_resolve query (sqlx-compatible).
#[derive(Debug, sqlx::FromRow)]
struct ResolvedBlockRow {
    id: agaric_core::ulid::BlockId,
    title: Option<String>,
    block_type: String,
    deleted: Option<bool>,
    page_id: Option<String>,
}

/// List op-log history entries for a specific block, with cursor pagination.
///
/// `op_type_filter` is pushed into SQL so the FE no
/// longer drops rows post-pagination. Mirrors `list_page_history_inner`.
///
/// Takes a [`BlockId`] (not a raw `String`) so the ULID is
/// normalised to canonical uppercase before it reaches SQL, matching every
/// other `BlockId`-typed sibling command. A lowercase id from a caller used
/// to miss the (uppercase) `op_log.block_id` rows and return an empty
/// history silently.
#[tracing::instrument(skip_all, fields(block_id = block_id.as_str(), limit), err(level = "info"))]
pub async fn get_block_history_inner(
    pool: &SqlitePool,
    block_id: BlockId,
    op_type_filter: Option<String>,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    let page = pagination::PageRequest::new(cursor, limit)?;
    pagination::list_block_history(pool, &block_id, op_type_filter.as_deref(), &page).await
}

/// Standalone deletion path that owns and commits its transaction.
///
/// Its sole production caller is `delete_property_inner`, which applies the
/// lifecycle-key guard before delegating here. Callers that already hold a
/// transaction must use `delete_property_in_tx` instead.
///
/// A key the block does not hold appends no op: its reverse would
/// have no prior value to restore, and that failure aborts the page's whole
/// undo group.
async fn delete_property_core(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: String,
    key: String,
) -> Result<Vec<String>, AppError> {
    // 1. Begin IMMEDIATE transaction (CommandTx couples
    //    commit + post-commit dispatch so a failed commit never leaks
    //    an op_record to the materializer).
    let mut tx = CommandTx::begin_immediate(pool, "delete_property_core").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    // 2. Validate block exists and is not deleted (TOCTOU-safe).
    //    Authoritative activeness gate now that the redundant
    //    pre-tx `verify_active` round-trip on the pool has been dropped
    //    from the command wrappers. Fetch `deleted_at` (no WHERE filter)
    //    so this one read reproduces `verify_active`'s EXACT distinct
    //    NotFound vs soft-deleted errors.
    let row = sqlx::query!(r#"SELECT deleted_at FROM blocks WHERE id = ?"#, block_id)
        .fetch_optional(&mut **tx)
        .await?;
    let row =
        row.ok_or_else(|| AppError::NotFound(format!("block '{block_id}' does not exist")))?;
    if row.deleted_at.is_some() {
        return Err(AppError::validation(format!(
            "block '{block_id}' has been soft-deleted"
        )));
    }

    // Read before the delete: the stamps it clears depend on the
    // state being left.
    let prior_task = if key == "todo_state" {
        Some(properties::prior_task_state_in_tx(&mut tx, &block_id).await?)
    } else {
        None
    };

    // 3. Append DeleteProperty op, unless there is nothing to delete.
    let prior = agaric_engine::block_ops::held_property_value(&mut tx, &block_id, &key).await?;
    let held = prior.is_some();
    if held {
        let op_record = op_log::append_local_op_in_tx(
            &mut tx,
            device_id,
            OpPayload::DeleteProperty(DeletePropertyPayload {
                block_id: BlockId::from_trusted(&block_id),
                key: key.clone(),
                prior,
            }),
            crate::db::now_ms(),
        )
        .await?;

        // 4. #1257 route the clear/delete through the SAME engine-apply +
        // projection the boot-replay / sync `ApplyOp` path uses, IN this CommandTx,
        // INSTEAD of the inline reserved-column / `block_properties` DELETE
        // branches. `apply_delete_property_via_loro` removes the key
        // from the engine (sync guard, dropped
        // before any `.await`), then `project_delete_property_to_sql` runs the
        // IDENTICAL per-key SQL (reserved → column NULL; non-reserved →
        // `DELETE FROM block_properties`). We do NOT
        // call `apply_op_tx` / `advance_apply_cursor`: the snapshot pass, not the
        // command, moves the apply cursor past LOCAL ops (see
        // `apply_op_projected`).
        // Route through the collapsed single-entry-point projection
        // (`advance_cursor = false`). It re-derives the
        // `DeletePropertyPayload` from `op_record.payload` and runs the SAME
        // `apply_delete_property_via_loro` (DeleteProperty is `PreOpState::None`, so
        // `apply_op_tx`'s count maintenance is a no-op and the effects are empty).
        crate::materializer::apply_op_projected(
            &mut tx,
            &op_record,
            materializer.loro_state(),
            false,
        )
        .await?;
        tx.enqueue_background(Arc::new(op_record));
    }
    if let Some(prior) = prior_task {
        properties::write_todo_timestamp_transitions_in_tx(
            &mut tx,
            materializer.loro_state(),
            device_id,
            &block_id,
            &prior,
            None,
        )
        .await?;
    }
    let bounds = if key == "repeat" {
        properties::delete_repeat_bounds_in_tx(
            &mut tx,
            materializer.loro_state(),
            device_id,
            &block_id,
        )
        .await?
    } else {
        Vec::new()
    };

    // 5. Dispatch background cache tasks after commit (fire-and-forget).
    tx.commit_and_dispatch(materializer).await?;

    Ok(held
        .then_some(key)
        .into_iter()
        .chain(bounds.into_iter().map(String::from))
        .collect())
}

// ---------------------------------------------------------------------------
// Property-definition CRUD (#548-#550, #557)
// ---------------------------------------------------------------------------

/// Internal row type for the batch properties query (sqlx-compatible).
#[derive(Debug, sqlx::FromRow)]
struct BatchPropertyRow {
    block_id: agaric_core::ulid::BlockId,
    key: String,
    value_text: Option<String>,
    value_num: Option<f64>,
    value_date: Option<String>,
    value_ref: Option<String>,
    value_bool: Option<i64>,
    value_list: Option<agaric_store::op::PropertyList>,
}

// ---------------------------------------------------------------------------
// Batch count helpers
// ---------------------------------------------------------------------------

/// Intermediate row for the projected-agenda query.
///
/// Extends [`BlockRow`] with pre-fetched repeat properties so that we can
/// avoid N+1 queries inside the projection loop.
#[derive(Debug, Clone)]
struct RepeatingBlockRow {
    id: String,
    block_type: String,
    content: Option<String>,
    parent_id: Option<String>,
    position: Option<i64>,
    /// Epoch-ms (blocks.deleted_at is INTEGER since migration 0080).
    deleted_at: Option<i64>,
    todo_state: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    scheduled_date: Option<String>,
    page_id: Option<String>,
    repeat_rule: Option<String>,
    repeat_until: Option<String>,
    repeat_count: Option<f64>,
    repeat_seq: Option<f64>,
    /// The dates of the first task of the series, which may be this one.
    first_due_date: Option<String>,
    first_scheduled_date: Option<String>,
}

impl RepeatingBlockRow {
    /// Extract the core [`agaric_store::pagination::ActiveBlockRow`] fields
    /// (used when building [`agaric_store::pagination::ActiveProjectedAgendaEntry`]
    /// values). The SQL that produced this row filters
    /// `deleted_at IS NULL` (see
    /// `commands/agenda.rs::list_projected_agenda_on_the_fly`), so the
    /// active claim is sound.
    fn to_active_block_row(&self) -> agaric_store::pagination::ActiveBlockRow {
        agaric_store::pagination::ActiveBlockRow {
            id: agaric_core::ulid::ActiveBlockId::from_trusted_active(&self.id),
            block_type: self.block_type.clone(),
            content: self.content.clone(),
            parent_id: self
                .parent_id
                .as_deref()
                .map(agaric_core::ulid::BlockId::from_trusted),
            position: self.position,
            deleted_at: self.deleted_at,
            todo_state: self.todo_state.clone(),
            priority: self.priority.clone(),
            due_date: self.due_date.clone(),
            scheduled_date: self.scheduled_date.clone(),
            page_id: self
                .page_id
                .as_deref()
                .map(agaric_core::ulid::BlockId::from_trusted),
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

/// Generate a short correlation id that ties a sanitized, user-facing
/// error back to the full error logged backend-side.
///
/// Five uppercase hex chars (20 bits, ~1M space). NOT security-sensitive
/// and collisions are tolerable: the id only has to be unique enough to
/// `grep` the matching `ERROR error_id=…` log line within one session, so
/// the user can read the code off a toast and an operator can find the
/// full cause (SQL fragment, filesystem path, source chain) in the log.
fn new_error_id() -> String {
    use rand::RngExt;
    format!("{:05X}", rand::rng().random_range(0u32..=0xF_FFFF))
}

/// Sanitize internal error details before returning to the frontend.
///
/// Applied to every Tauri command wrapper — read and write alike — whose
/// inner function can surface a SQL, I/O, JSON, channel, or snapshot error.
/// The `AppError::Database` / `Migration` / `Io` / `Json` / `Channel` /
/// `Internal` / `Snapshot` variants are collapsed to a generic
/// `AppError::Internal("an internal error occurred (err: <id>)")`,
/// which serialises with wire `kind: "internal"` — deliberately distinct
/// from `invalid_operation`, the kind real business-rule rejections use, so
/// masked infrastructure failures are never conflated with validation
/// rejections on the wire,
/// where `<id>` is a short correlation id. The original error is
/// logged backend-side via `tracing::error!` keyed by the same id, so the
/// full cause stays recoverable from the daily log without ever being
/// serialized to the UI. The id travels inside the `message` (not a new
/// wire field) to keep the `{ kind, message }` envelope — and its specta
/// binding — unchanged.
///
/// A full disk, a read-only vault and a damaged database are the exception:
/// [`AppError::storage_failure`] reads them off the collapsed error
/// and they reach the wire as `storage_full` / `storage_read_only` /
/// `storage_corrupt`, because the user is the one who can fix them.
///
/// User-facing variants (`NotFound`, `Validation`, `InvalidOperation`,
/// `NonReversible`, `Ulid`, `Conflict`, `PoolTimedOut`) pass through
/// unchanged — they already carry messages suitable for rendering in
/// the frontend.  Issue #106 added `Conflict` / `PoolTimedOut` to the
/// pass-through list: both are call-site-recoverable signals (unique
/// violation, writer busy) that the frontend can surface as targeted
/// toasts rather than the generic "an internal error occurred" string.
///
/// This is where a command's internal failure is logged at ERROR, so the
/// commands' `*_inner` spans log their error at info
/// (`#[instrument(err(level = "info"))]`): a `NotFound` or `Validation` is
/// the caller's answer, and at ERROR it filled bug reports' recent errors.
///
/// Agaric's threat model is benign (single-user, local-first, no remote
/// peers), so this sanitization exists purely for UX consistency and to
/// keep raw SQL fragments or filesystem paths out of toast notifications
/// — not as a security boundary.
pub fn sanitize_internal_error(err: AppError) -> AppError {
    match &err {
        AppError::Database(_)
        | AppError::Migration(_)
        | AppError::Io(_)
        | AppError::Json(_)
        | AppError::Channel(_)
        | AppError::Internal(_)
        | AppError::Snapshot(_) => {
            let id = new_error_id();
            // Log at ERROR (not WARN) keyed by the correlation id so triage
            // can pivot directly from a user-reported code to the full cause.
            tracing::error!(
                error_id = %id,
                error = %err,
                "internal error suppressed during sanitization"
            );
            err.storage_failure().unwrap_or_else(|| {
                AppError::Internal(format!("an internal error occurred (err: {id})"))
            })
        }
        _ => err,
    }
}

#[cfg(test)]
mod sanitize_internal_error_tests {
    use super::{new_error_id, sanitize_internal_error};
    use agaric_core::error::AppError;

    /// Extract the `<id>` from `...(err: <id>)` so tests can assert its shape.
    fn extract_id(msg: &str) -> &str {
        msg.strip_prefix("an internal error occurred (err: ")
            .and_then(|rest| rest.strip_suffix(')'))
            .unwrap_or_else(|| panic!("message missing correlation-id suffix: {msg:?}"))
    }

    #[test]
    fn new_error_id_is_five_uppercase_hex_chars() {
        let id = new_error_id();
        assert_eq!(id.len(), 5, "id should be 5 chars, got {id:?}");
        assert!(
            id.chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()),
            "id should be uppercase hex, got {id:?}"
        );
    }

    #[test]
    fn internal_variants_are_collapsed_and_carry_a_correlation_id() {
        // Io is one of the sanitized variants; the original detail
        // ("disk full") must NOT survive to the wire, but a correlation
        // id must be present so the full error stays grep-able in the log.
        let sanitized = sanitize_internal_error(AppError::Io(std::io::Error::other("disk full")));
        match sanitized {
            // Masked infra failures surface as `Internal` (wire
            // `kind:"internal"`), NOT `InvalidOperation`, so the frontend can
            // tell a suppressed internal error apart from a validation reject.
            AppError::Internal(msg) => {
                assert!(
                    !msg.contains("disk full"),
                    "raw internal detail leaked to wire: {msg:?}"
                );
                let id = extract_id(&msg);
                assert_eq!(id.len(), 5, "embedded id should be 5 hex chars, got {id:?}");
                assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
            }
            other => panic!("Io should sanitize to Internal, got {other:?}"),
        }
    }

    /// The `kind` the frontend reads off `err` once it has crossed the IPC
    /// boundary.
    fn wire_kind(err: impl Into<AppError>) -> String {
        let wire = serde_json::to_value(sanitize_internal_error(err.into())).unwrap();
        wire["kind"].as_str().unwrap().to_owned()
    }

    async fn open(path: &std::path::Path, read_only: bool) -> sqlx::SqliteConnection {
        use sqlx::ConnectOptions;
        sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(!read_only)
            .read_only(read_only)
            .connect()
            .await
            .unwrap()
    }

    /// A database file whose table `t` spans several pages.
    async fn seeded_db(dir: &tempfile::TempDir) -> std::path::PathBuf {
        use sqlx::Connection;
        let path = dir.path().join("vault.db");
        let mut conn = open(&path, false).await;
        sqlx::query("CREATE TABLE t (x BLOB)")
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query("INSERT INTO t VALUES (zeroblob(20000))")
            .execute(&mut conn)
            .await
            .unwrap();
        conn.close().await.unwrap();
        path
    }

    #[tokio::test]
    async fn a_full_database_reaches_the_wire_as_storage_full() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&seeded_db(&dir).await, false).await;
        // No page beyond the ones the file holds: the next growth is SQLITE_FULL.
        sqlx::query("PRAGMA max_page_count = 1")
            .execute(&mut conn)
            .await
            .unwrap();
        let err = sqlx::query("INSERT INTO t VALUES (zeroblob(1000000))")
            .execute(&mut conn)
            .await
            .unwrap_err();
        assert_eq!(wire_kind(err), "storage_full");
    }

    #[tokio::test]
    async fn a_read_only_database_reaches_the_wire_as_storage_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&seeded_db(&dir).await, true).await;
        let err = sqlx::query("INSERT INTO t VALUES (x'00')")
            .execute(&mut conn)
            .await
            .unwrap_err();
        assert_eq!(wire_kind(err), "storage_read_only");
    }

    /// The file is removed under the open connection, which SQLite reports
    /// with an extended code (`SQLITE_READONLY_DBMOVED`).
    #[tokio::test]
    async fn an_extended_result_code_is_read_by_its_primary_code() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(&dir).await;
        let mut conn = open(&path, false).await;
        std::fs::remove_file(&path).unwrap();
        let err = sqlx::query("INSERT INTO t VALUES (x'00')")
            .execute(&mut conn)
            .await
            .unwrap_err();
        let code = err
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code);
        assert_eq!(code.as_deref(), Some("1032"));
        assert_eq!(wire_kind(err), "storage_read_only");
    }

    #[tokio::test]
    async fn a_malformed_database_reaches_the_wire_as_storage_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_db(&dir).await;
        // Keep the header page so the file still opens as a database, and
        // overwrite every page after it, the table's among them.
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[4096..].fill(0xFF);
        std::fs::write(&path, bytes).unwrap();
        let mut conn = open(&path, true).await;
        let err = sqlx::query("SELECT sum(length(x)) FROM t")
            .fetch_one(&mut conn)
            .await
            .unwrap_err();
        assert_eq!(wire_kind(err), "storage_corrupt");
    }

    #[tokio::test]
    async fn a_file_that_is_no_database_reaches_the_wire_as_storage_corrupt() {
        use sqlx::ConnectOptions;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.db");
        std::fs::write(&path, b"not a database ".repeat(400)).unwrap();
        let opened = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .connect()
            .await;
        let err = match opened {
            Err(err) => err,
            Ok(mut conn) => sqlx::query("SELECT count(*) FROM sqlite_master")
                .fetch_one(&mut conn)
                .await
                .unwrap_err(),
        };
        assert_eq!(wire_kind(err), "storage_corrupt");
    }

    #[test]
    fn io_storage_errors_reach_the_wire_with_their_cause() {
        use std::io::{Error, ErrorKind};
        assert_eq!(
            wire_kind(Error::from(ErrorKind::StorageFull)),
            "storage_full"
        );
        assert_eq!(
            wire_kind(Error::from(ErrorKind::ReadOnlyFilesystem)),
            "storage_read_only"
        );
        assert_eq!(
            wire_kind(sqlx::Error::Io(Error::from(ErrorKind::StorageFull))),
            "storage_full"
        );
    }

    #[tokio::test]
    async fn any_other_sql_failure_stays_internal() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&seeded_db(&dir).await, false).await;
        let err = sqlx::query("SELECT * FROM no_such_table")
            .fetch_one(&mut conn)
            .await
            .unwrap_err();
        assert_eq!(wire_kind(err), "internal");
    }

    #[test]
    fn user_facing_variants_pass_through_unchanged() {
        // Validation carries a frontend-renderable code and must reach the
        // UI verbatim — no correlation id, no collapsing.
        let original = "pairing.no_active_session";
        match sanitize_internal_error(AppError::validation(original.into())) {
            AppError::Validation { message: msg, .. } => assert_eq!(msg, original),
            other => panic!("Validation must pass through unchanged, got {other:?}"),
        }
    }
}

/// Tauri command: list op-log history for a block. Delegates to [`get_block_history_inner`].
#[tauri::command]
pub async fn get_block_history(
    pool: State<'_, ReadPool>,
    block_id: String,
    op_type_filter: Option<String>,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<PageResponse<HistoryEntry>, AppError> {
    // Normalise the IPC-boundary `String` to a canonical-case
    // `BlockId` before it reaches SQL. The command signature stays `String`
    // so the generated TS bindings are unchanged.
    get_block_history_inner(
        &pool.0,
        BlockId::from(block_id),
        op_type_filter,
        cursor,
        limit,
    )
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: whether the bundled updater is off because a package
/// manager or store installed this copy, so updates come from that tool.
///
/// Delegates to `crate::self_update_disabled`, which also decides whether
/// [`crate::run`] registers `tauri_plugin_updater`, so the two cannot drift.
/// When it returns `true` the frontend skips its boot-time update check
/// (`src/hooks/useUpdateCheck.ts`) and Settings › Help shows no check
/// button. Infallible, but returns `Result<bool, AppError>` to match this
/// module's command convention (see module doc comment).
#[tauri::command]
pub fn self_update_disabled() -> Result<bool, AppError> {
    Ok(crate::self_update_disabled())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// The shared command-test fixture. `crate::integration_tests` and
// `crate::mcp::tools_ro::tests` consume it from inside the lib; the `commands`
// and `app_tests` binaries under `src-tauri/tests/` consume it as
// `agaric_lib::commands::tests::common`, which needs it visible to an external
// crate — hence `test-util` alongside `test`. Neither
// condition holds for a production build, so no release binary sees it.
#[cfg(any(test, feature = "test-util"))]
pub mod tests;
