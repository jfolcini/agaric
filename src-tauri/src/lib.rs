// Test bodies are exempt from the 70-code-line ceiling and the `debug_assert!`
// ban; production functions over the ceiling carry `#[expect]` so the marker
// expires when the function is split.
#![cfg_attr(test, allow(clippy::too_many_lines, clippy::disallowed_macros))]
// `recursion_depth_exceeding_limit` (rust-lang/rust#159228), a future hard
// error the pinned nightly already reports: proving these async futures `Send`
// nests deeper than the default limit of 128.
#![recursion_limit = "256"]
// The fuzz crate builds this lib without `run()` (`#[cfg(not(fuzzing))]`), so
// the app wiring only `run()` reaches is dead there by design.
#![cfg_attr(
    fuzzing,
    expect(
        dead_code,
        unused_macros,
        reason = "the fuzz build leaves out run() and the wiring only it reaches"
    )
)]
// `JNI_OnLoad`, exported from this crate's `cdylib` (`libagaric_lib.so`)
// so the Android JavaVM + Application context are installed before any Rust
// code runs. Must live in the cdylib root crate; see the module docs.
#[cfg(target_os = "android")]
mod android_jni;
#[cfg(target_os = "linux")]
pub mod appimage_integration;
// Not in a test: the session bus there is the developer's own.
#[cfg(all(target_os = "linux", not(test)))]
mod linux_session;
#[cfg(target_os = "macos")]
mod macos_terminate;
#[cfg(target_os = "linux")]
mod skip_library_teardown;
#[cfg(target_os = "linux")]
mod snap_single_instance;
#[cfg(windows)]
mod windows_session;
// The ONE seam that resolves the app-data directory ("the vault"),
// honouring `AGARIC_DATA_DIR` and refusing to fall back to the real vault under
// `AGARIC_E2E_SANDBOX`. Nothing else may call `app.path().app_data_dir()`.
pub mod app_paths;
pub mod change_feed;
pub mod commands;
pub mod db;
pub mod deeplink;
// `import` — the query-free markdown→spec parser lives in `agaric-engine`;
// consumers reach it via `agaric_engine::import::…`.
// This app-side module hosts only the Tauri-integration seam
// (`ImportProgressSink` + its `UiChannel` impl) which cannot live in
// the framework-free engine crate.
pub mod import;
pub mod main_thread;
pub mod maintenance;
// The materializer lives in `agaric-engine`; the app-coupled half of
// its tests lives here as `materializer_app_tests` (below).
pub use agaric_engine::materializer;
pub mod mcp;
pub mod mirror;
// `recovery` lives in `agaric-sync`; the app keeps the path.
pub use agaric_sync::recovery;
pub mod recurrence;
pub mod reminders;
pub mod repair;
pub mod soft_delete;
pub mod spaces;
// The Tauri-backed sinks (`TauriEventSink`, `ChannelEventSink`) live here;
// `sync_events` (the pure event types + `SyncEventSink` trait) lives in
// `agaric-sync` and is re-exported below.
pub mod sync_event_sinks;
// The sync half of `StatusInfo`, kept out of `materializer/` so that
// module does not depend on `agaric_sync`.
pub mod sync_host;
pub mod tray;
pub mod ulid;

/// Single source of truth for the list of Tauri commands exposed to the
/// frontend.
///
/// Both [`run`] and `specta_tests::specta_builder` expand this macro,
/// so the production invoke handler and the TypeScript-bindings export
/// cannot drift. **To add or remove a command, edit only this macro.**
///
/// `tauri_specta::collect_commands!` is itself a macro that consumes
/// the literal token tree of command paths at expansion time, so we
/// wrap it in a `macro_rules!` that re-emits those tokens at every
/// call site.
///
/// A command generic over `R: tauri::Runtime` (it takes an `AppHandle<R>`)
/// is named `cmd::<tauri::Wry>`: specta's type export needs a concrete
/// function, and `collect_commands!` strips the turbofish before it hands the
/// path to `tauri::generate_handler!`, which infers `R` from its builder. So
/// the same list serves [`headless`] on `MockRuntime`.
macro_rules! agaric_commands {
    () => {
        ::tauri_specta::collect_commands![
            $crate::commands::blocks::crud::create_block,
            // Atomic batch-create for templates: one IMMEDIATE tx and one
            // op_log scope cover every block + its properties.
            $crate::commands::blocks::crud::create_blocks_batch,
            // One command copies a block and its subtree, one undo.
            $crate::commands::pages::duplicate_block,
            // The clipboard's paste, one undo.
            $crate::commands::pages::paste_blocks,
            $crate::commands::blocks::crud::edit_block,
            // Replace across pages writes every block in one transaction.
            $crate::commands::blocks::batch_edit::edit_blocks_batch,
            $crate::commands::blocks::crud::delete_block,
            // Multi-select batch delete: one IMMEDIATE tx with a single
            // recursive CTE seeded from every root.
            $crate::commands::blocks::crud::delete_blocks_by_ids,
            // Pages multi-select bulk move-to-space: one IMMEDIATE tx with a
            // single op-log seq range.
            $crate::commands::blocks::crud::move_blocks_to_space,
            // What a cross-space move would drop, and its values.
            $crate::commands::blocks::space_move::preview_space_move,
            $crate::commands::blocks::space_move::list_property_loss_values,
            $crate::commands::blocks::crud::restore_block,
            $crate::commands::blocks::crud::purge_block,
            // TrashView batch restore/purge: a single tx runs the cleanup
            // chain once.
            $crate::commands::blocks::crud::restore_blocks_by_ids,
            $crate::commands::blocks::crud::purge_blocks_by_ids,
            $crate::commands::blocks::move_ops::move_block,
            // Batched multi-select drag reparent/reorder: one IMMEDIATE tx
            // (N MoveBlock ops) returning authoritative positions.
            $crate::commands::blocks::move_ops::move_blocks_batch,
            $crate::commands::blocks::split_merge::split_block,
            $crate::commands::blocks::split_merge::merge_blocks,
            $crate::commands::blocks::queries::list_blocks,
            $crate::commands::blocks::queries::list_trash,
            $crate::commands::blocks::queries::get_block,
            $crate::commands::blocks::queries::batch_resolve,
            $crate::commands::tags::add_tag,
            // Pages multi-select bulk add-tag: one IMMEDIATE tx with a single
            // op-log seq range (one `AddTag` op per newly-tagged block).
            $crate::commands::tags::add_tags_by_ids,
            $crate::commands::tags::remove_tag,
            $crate::commands::queries::get_backlinks,
            $crate::commands::get_block_history,
            $crate::commands::queries::get_status,
            // Boot-recovery degraded-state backfill for a late-mounting
            // frontend (its `recovery:degraded` listener may register after
            // boot already emitted).
            $crate::commands::recovery::get_recovery_status,
            // Why a failed start failed, for the web view of a phone.
            $crate::commands::recovery::get_boot_failure::<tauri::Wry>,
            $crate::commands::queries::search_blocks,
            // Partitioned palette search: one call returns `{ pages, blocks }`.
            $crate::commands::queries::search_blocks_partitioned,
            $crate::commands::tags::query_by_tags,
            $crate::commands::queries::query_by_property,
            // AND-intersected property + tag query resolved entirely in SQL,
            // each filter a candidate id set.
            $crate::commands::queries::filtered_blocks_query,
            $crate::commands::tags::list_tags_by_prefix,
            // Every tag in the space, no pagination and no clamp (the
            // prefix listing is capped at `MAX_TAGS_PREFIX`).
            $crate::commands::tags::list_all_tags_in_space,
            $crate::commands::tags::list_tags_for_block,
            // The tags attached to a page's blocks, for the chips on their rows.
            $crate::commands::tags::list_block_tags_in_page,
            // Inherited (derived) tag IDs, paired with list_tags_for_block so
            // the UI can render inherited chips distinctly.
            $crate::commands::tags::list_inherited_tags_for_block,
            $crate::commands::properties::set_property::<tauri::Wry>,
            $crate::commands::properties::set_todo_state::<tauri::Wry>,
            // Multi-select batch set-todo: one IMMEDIATE tx, one op_log scope.
            $crate::commands::properties::set_todo_state_batch::<tauri::Wry>,
            // Multi-select batch set-property across the four reserved
            // column-backed keys (todo_state / priority / due_date /
            // scheduled_date).
            $crate::commands::properties::set_property_batch::<tauri::Wry>,
            $crate::commands::properties::set_priority::<tauri::Wry>,
            $crate::commands::properties::set_due_date::<tauri::Wry>,
            $crate::commands::properties::set_scheduled_date::<tauri::Wry>,
            $crate::commands::properties::delete_property::<tauri::Wry>,
            $crate::commands::properties::get_properties,
            $crate::commands::properties::get_property,
            $crate::commands::properties::get_batch_properties,
            $crate::commands::history::list_page_history,
            $crate::commands::history::revert_ops,
            // Ref-addressed interactive undo: the frontend submits the exact
            // OpRef(s) captured at action time, not a positional depth, so an
            // offset shift cannot misdirect it.
            $crate::commands::history::undo_op,
            $crate::commands::history::undo_ops,
            $crate::commands::history::redo_page_op,
            // Batched group-undo: reverts an entire consecutive same-device,
            // within-window undo group in one IMMEDIATE tx; the frontend's
            // fallback when it holds no ref.
            $crate::commands::history::undo_page_group,
            $crate::commands::history::compute_edit_diff,
            $crate::commands::history::compute_block_vs_current_diff,
            $crate::commands::queries::list_backlinks_grouped,
            $crate::commands::queries::list_unlinked_references,
            $crate::commands::queries::count_unlinked_references,
            $crate::commands::properties::list_property_keys,
            $crate::commands::properties::list_property_values,
            $crate::commands::properties::create_property_def,
            $crate::commands::properties::get_property_def,
            $crate::commands::properties::list_property_defs,
            $crate::commands::properties::update_property_def_options,
            $crate::commands::properties::set_property_def_description,
            $crate::commands::properties::delete_property_def,
            $crate::commands::properties::count_property_usage,
            $crate::commands::property_keys::rename_property_key,
            $crate::commands::property_keys::preview_property_merge,
            $crate::commands::property_keys::merge_property_key,
            $crate::commands::property_options::rename_property_option,
            $crate::commands::property_types::preview_property_type_change,
            $crate::commands::property_types::list_property_type_change_values,
            $crate::commands::property_types::change_property_type,
            $crate::commands::property_unfit::list_unfit_property_values,
            $crate::commands::property_unfit::remove_unfit_property_values,
            $crate::commands::property_unfit::add_unfit_values_to_options,
            $crate::commands::property_unfit::list_distinct_unfit_property_values,
            $crate::commands::property_unfit::convert_unfit_property_values,
            $crate::commands::property_unfit::preview_unfit_property_move,
            $crate::commands::property_unfit::move_unfit_property_values,
            // A tag's suggested properties, and a value set on its blocks, one undo.
            $crate::commands::tag_pages::create_tag_page,
            $crate::commands::tag_pages::create_tag_page_titled,
            $crate::commands::tag_properties::list_suggested_properties,
            $crate::commands::tag_properties::preview_set_property_on_tagged_blocks,
            $crate::commands::tag_properties::set_property_on_tagged_blocks,
            // The tags whose pages a page-reference key takes.
            $crate::commands::tag_references::list_reference_classes,
            $crate::commands::tag_references::list_referencing_keys,
            // A canvas page's marker and its cards' place, look and connectors.
            $crate::commands::canvas::set_canvas_properties,
            // Sync
            $crate::commands::sync_cmds::list_peer_refs,
            $crate::commands::sync_cmds::delete_peer_ref,
            $crate::commands::sync_cmds::update_peer_name,
            $crate::commands::sync_cmds::set_peer_address,
            $crate::commands::sync_cmds::get_device_id,
            // Sync — pairing & session
            $crate::commands::sync_cmds::start_pairing,
            $crate::commands::sync_cmds::confirm_pairing,
            $crate::commands::sync_cmds::cancel_pairing,
            $crate::commands::sync_cmds::start_sync::<tauri::Wry>,
            $crate::commands::sync_cmds::cancel_sync,
            // mDNS-disabled status backfill for the peers/device-management
            // surface (its `sync:mdns_disabled` listener may register after the
            // sync daemon already emitted).
            $crate::commands::sync_cmds::get_mdns_status,
            // Internet-facing-bind status backfill for the same surface. The endpoint binds before the webview can register a
            // `sync:internet_facing_bind` listener, so this query is how the
            // banner gets on screen at all, not a fallback.
            $crate::commands::sync_cmds::get_bind_exposure_status,
            $crate::commands::sync_cmds::get_local_sync_address,
            // The OS network-block status as it stands NOW. Not a race fix like
            // the two above: `sync:network_blocked` fires only on a
            // transition, so a pairing dialog reopened during one continuous
            // block gets no event however early it subscribes.
            $crate::commands::sync_cmds::get_os_network_block_status,
            // The opt-in internet fallback (relay) preference.
            $crate::commands::sync_cmds::get_sync_relay_settings,
            $crate::commands::sync_cmds::set_sync_relay_settings,
            // The sync deltas the boot replay quarantined.
            $crate::commands::sync_cmds::list_quarantined_sync_slots,
            $crate::commands::sync_cmds::readmit_quarantined_sync_slot,
            // Batch count commands
            $crate::commands::agenda::count_agenda_batch_by_source,
            $crate::commands::queries::count_backlinks_batch,
            $crate::commands::queries::count_backlinks_in_page,
            $crate::commands::queries::list_outgoing_links,
            // Page aliases
            $crate::commands::pages::set_page_aliases,
            $crate::commands::pages::get_page_aliases,
            $crate::commands::pages::list_page_aliases_by_prefix,
            $crate::commands::pages::resolve_page_by_alias,
            // Markdown export
            $crate::commands::pages::export_page_markdown,
            // The page's buffer with each block's id beside its text.
            $crate::commands::pages::get_page_buffer,
            // The page saved from its source buffer, one undo.
            $crate::commands::pages::apply_page_source,
            $crate::commands::pages::get_blocks_source,
            // Agenda projection
            $crate::commands::agenda::list_projected_agenda,
            // Undated tasks
            $crate::commands::agenda::list_undated_tasks,
            // OS notifications for due / scheduled tasks
            $crate::commands::notifier::notify_task::<tauri::Wry>,
            // Task reminders
            $crate::commands::notifier::get_reminder_settings,
            $crate::commands::notifier::set_reminder_settings,
            $crate::commands::notifier::set_reminder_text,
            $crate::commands::notifier::hand_over_reminders::<tauri::Wry>,
            // Keep running when the window closes, and the tray icon
            $crate::commands::tray::get_keep_running,
            $crate::commands::tray::set_keep_running::<tauri::Wry>,
            // Whether a system-wide shortcut reaches an app in the background
            $crate::commands::desktop::get_on_wayland,
            // The Markdown mirror
            $crate::commands::mirror::pick_mirror_folder,
            $crate::commands::mirror::set_mirror_folder,
            $crate::commands::mirror::set_mirror_read_back,
            $crate::commands::mirror::set_mirror_copy_files,
            $crate::commands::mirror::set_mirror_ask_mass_change,
            $crate::commands::mirror::set_mirror_space,
            $crate::commands::mirror::get_mirror_status,
            $crate::commands::mirror::preview_mirror_adoption,
            $crate::commands::mirror::adopt_mirror_folder,
            $crate::commands::mirror::list_adoption_folder,
            $crate::commands::mirror::read_adoption_file,
            // The daily snapshot row
            $crate::commands::daily_snapshot::get_last_snapshot_ms::<tauri::Wry>,
            $crate::commands::daily_snapshot::open_data_folder::<tauri::Wry>,
            $crate::commands::daily_snapshot::list_daily_snapshots::<tauri::Wry>,
            $crate::commands::daily_snapshot::request_snapshot_restore::<tauri::Wry>,
            // Read aloud
            $crate::commands::speech::get_speech_status,
            $crate::commands::speech::get_speech_engine_available,
            $crate::commands::speech::speak_text,
            $crate::commands::speech::stop_speaking,
            // Android's check for a newer release
            $crate::commands::release_check::check_latest_release::<tauri::Wry>,
            // Logseq/Markdown import
            $crate::commands::pages::import_markdown::<tauri::Wry>,
            // The pages an import merges its files into.
            $crate::commands::pages::list_import_merges,
            // The end of a folder import: links between its notes.
            $crate::commands::pages::link_import_anchors,
            // BibTeX / CSL-JSON bibliography import
            $crate::commands::pages::import_bibliography,
            // Attachments
            $crate::commands::attachments::add_attachment_with_bytes::<tauri::Wry>,
            $crate::commands::meeting_attachments::add_meeting::<tauri::Wry>,
            // NOTE: `read_attachment` is intentionally ABSENT here. It returns a
            // raw-byte `tauri::ipc::Response` (zero JSON encoding), which
            // does not implement `specta::Type`, so it cannot be a tauri-specta
            // command. It is registered directly on the invoke handler in `run()`.
            $crate::commands::attachments::read_attachment_meta,
            $crate::commands::attachments::delete_attachment::<tauri::Wry>,
            $crate::commands::attachments::rename_attachment,
            $crate::commands::attachments::list_attachments,
            $crate::commands::attachments::list_attachments_batch,
            // Graph visualization
            $crate::commands::pages::list_page_links,
            // Draft autosave
            $crate::commands::drafts::save_draft,
            $crate::commands::drafts::flush_draft,
            $crate::commands::drafts::flush_all_drafts,
            $crate::commands::drafts::delete_draft,
            $crate::commands::drafts::list_drafts,
            // Frontend logging
            $crate::commands::logging::log_frontend,
            // Ingest frontend-produced OTel spans into the local trace sink (zero egress; no-op when observability is disabled).
            $crate::commands::observability::ingest_otel_spans,
            // Runtime sampling↔full-tracing toggle (both halves).
            $crate::commands::observability::set_trace_sampling,
            // Op log compaction
            $crate::commands::compaction::get_compaction_status,
            $crate::commands::compaction::compact_op_log_cmd,
            // Point-in-time restore
            $crate::commands::history::restore_page_to_op,
            // Trash descendant counts
            $crate::commands::blocks::queries::trash_descendant_counts,
            // Trash count badge — computed in SQL so the badge is accurate
            // regardless of trash size.
            $crate::commands::blocks::queries::count_trash,
            // First-child-per-parent batch (TemplatesView previews).
            $crate::commands::blocks::queries::first_child_for_blocks,
            // Link metadata
            $crate::commands::link_metadata::fetch_link_metadata,
            $crate::commands::link_metadata::get_link_metadata,
            // Settings › Integrations and the issue status of external links
            $crate::commands::integrations::list_integrations::<tauri::Wry>,
            $crate::commands::integrations::set_integration::<tauri::Wry>,
            $crate::commands::integrations::remove_integration::<tauri::Wry>,
            $crate::commands::integrations::fetch_issue_statuses::<tauri::Wry>,
            // Bug report
            $crate::commands::bug_report::collect_bug_report_metadata::<tauri::Wry>,
            $crate::commands::bug_report::read_logs_for_report::<tauri::Wry>,
            // File saves on macOS and Android, where the webview saves none
            $crate::commands::downloads::save_to_downloads::<tauri::Wry>,
            // Reconciliation oracle against the live vault
            $crate::commands::reconciliation::compute_reconciliation_report,
            $crate::commands::reconciliation::rebuild_derived_state,
            // MCP — Settings "Agent access" tab
            $crate::commands::mcp::get_mcp_status::<tauri::Wry>,
            $crate::commands::mcp::mcp_set_enabled::<tauri::Wry>,
            $crate::commands::mcp::mcp_disconnect_all,
            // MCP activity ring read surface
            $crate::commands::mcp::get_mcp_recent_activity,
            // The device-local agents Settings → Agent access manages
            $crate::commands::mcp_agents::list_mcp_agents,
            $crate::commands::mcp_agents::create_mcp_agent,
            $crate::commands::mcp_agents::revoke_mcp_agent,
            // Spaces
            $crate::commands::spaces::list_spaces,
            $crate::commands::spaces::create_page_in_space,
            $crate::commands::spaces::resolve_page_title,
            $crate::commands::spaces::create_space,
            // Quick capture — desktop global-shortcut entry point
            $crate::commands::journal::quick_capture_block,
            // Journal page lookup — database-native date queries
            $crate::commands::journal::get_journal_page_by_date,
            $crate::commands::journal::list_journal_pages_in_range,
            // All-pages-in-space (export / graph) — no-pagination IPC for callers
            // that genuinely need every page in the space
            $crate::commands::pages::list_all_pages_in_space,
            $crate::commands::pages::list_template_page_ids_in_space,
            // Page subtree loader — single SELECT against the `page_id` index
            $crate::commands::pages::load_page_subtree,
            // Paginated page list with metadata columns (last-modified,
            // inbound-link count, child-block count, has-property bitmask).
            $crate::commands::pages::list_pages_with_metadata,
            // The Pages view's device-local "Last opened" key.
            $crate::commands::pages::record_page_open,
            // Composable advanced query: a FilterExpr boolean tree (AND/OR/NOT
            // across all structural dimensions) compiled to a cursor-paginated
            // page of blocks. Structural-only (no full-text / grouping /
            // aggregation).
            $crate::commands::advanced_query::run_advanced_query,
            // Whether a package manager or store installed this copy, so the
            // frontend's update check stands down.
            $crate::commands::self_update_disabled,
        ]
    };
}

// Declared after `agaric_commands!` so the macro is in textual scope.
#[cfg(any(test, feature = "test-util"))]
pub mod headless;

/// Build the tracing `EnvFilter` directive string for Agaric.
///
/// Preserves every directive the operator provided in `rust_log` (typically
/// the value of the `RUST_LOG` environment variable) and appends each default
/// in `defaults` only when the user has not already configured a directive
/// targeting that crate. A submodule directive (`agaric::db=trace`) also
/// counts as a user directive for its parent crate.
///
/// Returning the directive string (rather than an `EnvFilter`) keeps this
/// helper pure and unit-testable without touching process environment.
pub fn build_log_directives(rust_log: &str, defaults: &[(&str, &str)]) -> String {
    let trimmed = rust_log.trim();
    let mut out = String::from(trimmed);
    for (target, level) in defaults {
        if has_directive_for_target(trimmed, target) {
            continue;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(target);
        out.push('=');
        out.push_str(level);
    }
    out
}

/// Return `true` when `filter` contains a directive that targets `target`
/// (as a crate or one of its submodules). Bare level directives like
/// `info` do not count — they apply globally and do not pin any specific
/// target, so Agaric defaults should still be added alongside them.
fn has_directive_for_target(filter: &str, target: &str) -> bool {
    if filter.is_empty() {
        return false;
    }
    filter
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .any(|piece| {
            // Strip span-field filter (after `[`) and level (after `=`).
            let no_span = piece.split('[').next().unwrap_or(piece);
            let directive_target = match no_span.split_once('=') {
                Some((t, _)) => t.trim(),
                None => no_span.trim(),
            };
            if directive_target == target {
                return true;
            }
            let prefix = format!("{target}::");
            directive_target.starts_with(&prefix)
        })
}

/// #3346 (programme #3351, theme T2): the batch-vs-fold equivalence oracle —
/// drive the same inputs through a bulk command once and through its
/// single-item sibling in a loop, then diff the resulting observable state.
/// Covers the four GENUINELY FORKED bulk paths (`delete_blocks_by_ids_inner`,
/// `restore_blocks_by_ids_inner`, `purge_blocks_by_ids_inner`,
/// `reverse::compute_reverse_batch`); the
/// `scripts/check-bulk-equivalence.mjs` ratchet keeps the inventory honest.
#[cfg(test)]
mod bulk_equivalence;
#[cfg(test)]
mod integration_tests;
/// The materializer tests that need this crate — the command layer,
/// `CommandTx` + the boot reprojection, and the reconciliation oracle above.
#[cfg(test)]
mod materializer_app_tests;
/// #3345 (programme #3351, theme T3): the reconciliation oracle — rebuild each
/// covered derived artefact from base tables and diff it against the
/// incrementally-maintained state. Consumed by
/// `materializer::handlers::apply_reproject_proptest` (op-sequence wiring), by
/// its own attachment-lifecycle property test, and since #4886 by
/// `commands::reconciliation` in release builds, so a user can run it against
/// a real vault. Its test-only half (settles, coverage, panicking asserts)
/// stays under `cfg(test)` in `reconciliation_oracle/harness.rs`.
mod reconciliation_oracle;
#[cfg(test)]
mod upgrade_vault_tests;
#[cfg(test)]
mod upgrade_walk_tests;
// LoroSync end-to-end integration tests live in
// `agaric_sync::sync_protocol::tests` (`loro_sync_e2e_*`).
// The command suites, the command-integration suites and the
// five `*_app_tests` modules left this crate for the `commands`,
// `command_integration` and `app_tests` binaries under `src-tauri/tests/`.

/// Wrap a boot-time `SELECT EXISTS …` probe result so DB errors get a tracing
/// breadcrumb instead of being silently coerced to `0`. The fall-through
/// behaviour is unchanged — callers still see `0` on error — but operators
/// now have a chance of noticing when boot scheduling is being skipped
/// because a probe failed.
fn log_or_zero(r: Result<i64, sqlx::Error>, ctx: &str) -> i64 {
    match r {
        Ok(n) => n,
        Err(e) => {
            tracing::warn!(error = %e, ctx, "boot probe query failed; treating as 0");
            0
        }
    }
}

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

/// Shared cancel flag for sync — registered in managed state before
/// the `SyncDaemon` spawns so `cancel_sync` can access it even if the
/// daemon hasn't started yet.
pub struct SyncCancelFlag(pub Arc<AtomicBool>);

// The per-sweeper shutdown flags are not in managed state: nothing stops
// them, and `RunEvent::Exit` only persists snapshots. The background tasks
// receive an `Arc<AtomicBool>` flag (always observed `false`);
// crash-safety-by-design (each tick is its own transaction) is what makes an
// abrupt exit correct, not a shutdown signal. An exit-time purge is
// deliberately out of scope (it risks the single-transaction invariant).

/// Keeps the tracing-appender non-blocking worker alive for the
/// application lifetime.
///
/// The inner [`tracing_appender::non_blocking::WorkerGuard`] flushes
/// buffered log writes when it is dropped.  Storing it in Tauri's managed
/// state ensures it lives until the app exits, not just until `setup()`
/// Returns. See.
pub struct LogGuard(pub tracing_appender::non_blocking::WorkerGuard);

/// Return the logs directory given the application's data directory.
///
/// The tracing-appender setup in [`run`] must use this helper (rather than
/// deriving the path some other way) so the on-disk log files cannot
/// diverge from the OS-correct app-data location across platforms. See.
///
/// The helper exists because TWO paths have to agree on this
/// directory, not one:
///
/// - the WRITE path — `init_logging`, called from [`run`] — which points the
///   rolling file appender at it;
/// - the READ path — `commands::bug_report`, which enumerates `agaric.log*`
///   (and the OTel signal subdirectories) beneath it, both for the
///   recent-error tail in `collect_bug_report_metadata_inner` and for the ZIP
///   bundle in `read_logs_for_report`.
///
/// If those two ever diverge — a different subdirectory name on one side, or
/// one of them resolving the app-data dir without
/// [`crate::app_paths::resolve_app_data_dir`] — nothing errors. The write path
/// keeps logging and the read path keeps finding an empty or absent directory,
/// so every bug report silently ships with NO logs. The failure is invisible
/// where it happens and only surfaces later, as a bug report nobody can act
/// on. `log_dir_write_path_and_bug_report_read_path_agree` pins the pair
/// end-to-end.
pub fn log_dir_for_app_data(app_data_dir: &std::path::Path) -> std::path::PathBuf {
    app_data_dir.join("logs")
}

/// Try to prepare the on-disk log directory and build the rolling
/// file appender, degrading gracefully instead of aborting the process.
///
/// The previous code did `let _ = create_dir_all(..)` (silent) followed by
/// `.build(..).expect("logging directory must be writable")`. That `expect`
/// ran BEFORE the tracing subscriber was installed and AFTER the panic hook
/// was replaced with one that logs via tracing (a no-op pre-subscriber), so
/// on a read-only / full disk the app died with no log, no stderr, and no
/// dialog (the abort profile produces nothing).
///
/// This helper instead:
///   - reports a `create_dir_all` failure to stderr (non-silent), and
///   - returns `None` when the appender can't be built, signalling the
///     caller to fall back to stderr-only logging so the app stays usable.
///
/// Returning `None` (rather than `Err`) keeps the app running with at least
/// stderr logging, which is strictly better than dying on a transient or
/// permanent disk problem. Factored out so the degrade path is unit-testable
/// without standing up a Tauri `AppHandle`.
fn build_log_file_appender(
    log_dir: &std::path::Path,
) -> Option<tracing_appender::rolling::RollingFileAppender> {
    if let Err(e) = std::fs::create_dir_all(log_dir) {
        // Pre-subscriber: tracing is a no-op here, so write to stderr
        // directly so the failure is never silent.
        eprintln!(
            "agaric: could not create log directory {}: {e}; \
             falling back to stderr-only logging",
            log_dir.display()
        );
        return None;
    }

    match tracing_appender::rolling::RollingFileAppender::builder()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .max_log_files(14)
        .filename_prefix("agaric.log")
        .build(log_dir)
    {
        Ok(appender) => Some(appender),
        Err(e) => {
            eprintln!(
                "agaric: could not open log file in {}: {e}; \
                 falling back to stderr-only logging",
                log_dir.display()
            );
            None
        }
    }
}

// Linux: WebKitGTK's DMABUF renderer hangs the webview on a blank,
// unresponsive window with several GPU drivers (notably the NVIDIA
// proprietary stack and some Intel/Mesa combos). It bites packaged builds
// (AppImage/.deb) far more than `npm run dev`, which is why the symptom
// shows up only after bundling. Forcing the renderer off restores the
// stable path. Only set it when the user hasn't already chosen a value, so
// an explicit override (e.g. WEBKIT_DISABLE_DMABUF_RENDERER=0) still wins.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
fn disable_webkit_dmabuf_if_unset() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // SAFETY: called at app startup before any threads are spawned.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
}

// Linux: WebKitGTK denies a `permission-request` the app leaves unanswered, so
// the pairing QR scanner's camera and a voice note's microphone
// failed with `NotAllowedError`. Granting both without a prompt is safe because
// the webview loads only the app's own origin (AGENTS.md "Threat Model"); every
// other request stays on WebKitGTK's default.
#[cfg(target_os = "linux")]
fn allow_capture_permission(
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    if matches!(kind, PermissionKind::Camera | PermissionKind::Microphone) {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Default
    }
}

// The e2e-tauri runner has no camera or microphone, so under the e2e sandbox
// WebKitGTK's mock capture devices stand in for the capture specs. Those specs
// never reach `allow_capture_permission`: under WebDriver, WebKit grants
// `getUserMedia` itself and emits no `permission-request`.
#[cfg(target_os = "linux")]
fn enable_mock_capture_devices_under_e2e_sandbox(app: &tauri::App) {
    use tauri::Manager;
    use webkit2gtk::{SettingsExt as _, WebViewExt as _};
    if !app_paths::sandboxed() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        tracing::warn!("e2e sandbox: no main window to give mock capture devices");
        return;
    };
    if let Err(e) = window.with_webview(|webview| {
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_mock_capture_devices(true);
        }
    }) {
        tracing::warn!(error = %e, "e2e sandbox: could not enable mock capture devices");
    }
}

/// Whether the bundled updater stays off because a package manager or store
/// installed this copy.
///
/// Such a copy is updated by that tool, and the bundled updater would install a
/// GitHub build over files the tool owns: Tauri's updater picks `dpkg`, `rpm` or
/// the AppImage installer from the bundle type compiled into the binary. The
/// `tauri_plugin_updater` registration guard in [`run`] and the
/// `self_update_disabled` command (`src-tauri/src/commands/mod.rs`) both call
/// this, so the two cannot drift.
///
/// - snapd sets `SNAP_NAME` to the running snap's name. Only ours counts: a
///   process started from another snap (a terminal in the VS Code snap)
///   inherits that snap's variables.
/// - Windows installs Microsoft Store (MSIX) packages under
///   `C:\Program Files\WindowsApps\<PackageFullName>\`.
/// - On Android, Google Play records itself as the installer. A copy it
///   installed must not point at the releases page, Android's only other
///   update path: Play forbids an app updating itself outside Play. A
///   failed read keeps the check on, as the frontend does for a failed IPC.
///   Only a device shows this path working.
fn self_update_disabled() -> bool {
    #[cfg(target_os = "linux")]
    {
        is_agaric_snap(std::env::var_os("SNAP_NAME").as_deref())
    }
    #[cfg(windows)]
    {
        std::env::current_exe().is_ok_and(|exe| is_windows_apps_path(&exe.to_string_lossy()))
    }
    #[cfg(target_os = "android")]
    {
        match agaric_sync::android_context::installer_package_name() {
            Ok(installer) => is_google_play_installer(installer.as_deref()),
            Err(e) => {
                tracing::warn!(error = %e, "could not read the installer; keeping the release check");
                false
            }
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "android")))]
    {
        false
    }
}

/// Whether `installer`, the package `PackageManager` names as this app's
/// installer, is Google Play.
#[cfg(any(target_os = "android", test))]
fn is_google_play_installer(installer: Option<&str>) -> bool {
    installer == Some("com.android.vending")
}

/// Whether `snap_name`, the `SNAP_NAME` snapd sets, names this app's snap.
#[cfg(any(target_os = "linux", test))]
fn is_agaric_snap(snap_name: Option<&std::ffi::OsStr>) -> bool {
    snap_name.is_some_and(|name| name == "agaric")
}

/// Whether `path` passes through a `WindowsApps` directory, the root Windows
/// installs MSIX packages under. It splits on both separators so the tests run
/// on every host.
#[cfg(any(windows, test))]
fn is_windows_apps_path(path: &str) -> bool {
    path.split(['\\', '/'])
        .any(|part| part.eq_ignore_ascii_case("WindowsApps"))
}

// ---------------------------------------------------------------------------
// Boot-wiring helpers
//
// The Tauri `.setup(|app| { … })` closure was a ~1072-line god-function that
// inlined every boot phase back to back with a hand-threaded, order-fragile
// "clone everything before moving the originals into managed state" block.
//
// These helpers cut the closure at its natural seams WITHOUT changing what
// runs when: the order of every side-effecting step (`app.manage(...)`
// registrations, `spawn_*` task creation, migrations, materializer/sync
// startup) is the order they are called in.
//
// The clone-before-move hazard is collapsed by passing each shared piece
// (all cheap `Arc`-backed clones) explicitly through the helper signatures:
// the wiring helpers receive exactly the clones they need, while the
// originals are moved into managed state by `register_managed_state`. The
// borrow checker enforces the clone-before-move order.
// ---------------------------------------------------------------------------

/// Default `EnvFilter` directives every build ships for the stderr + file log
/// layers.
///
/// A constant rather than an inline literal so a test can assert on the exact
/// set the production subscriber is built from.
const BASE_LOG_LAYER_DEFAULTS: &[(&str, &str)] = &[("agaric", "info"), ("frontend", "info")];

/// The discovery diagnostic directive, added to the defaults only where the
/// user has no other way to switch it on: see [`MDNS_DEBUG_BY_DEFAULT`].
/// `swarm-discovery` is the mDNS engine under `iroh-mdns-address-lookup`
/// (`agaric-sync/src/mdns.rs`), and it reports through `tracing` natively.
const MDNS_DIAGNOSTIC_DEFAULT: (&str, &str) = ("swarm_discovery", "debug");

/// Whether `swarm_discovery=debug` is a **default**, as opposed to something an
/// operator opts into with `RUST_LOG`.
///
/// # Why this is gated at all
///
/// `swarm-discovery` logs per *incoming packet* at `debug` (`received mDNS
/// query for …`, `received mDNS response for …`), and on a busy LAN (printers,
/// casts, phones, every `_services._dns-sd._udp` sweep) that is continuous. It
/// flows into the JSON file layer, and `tracing-appender` has no per-file size
/// cap — daily rotation with 14 retained files bounds the file *count*, not the
/// bytes in the current day (#157 sub-item D). An unconditional default
/// therefore charges that to every Agaric install on every platform, forever,
/// to answer a question almost none of them are asking.
///
/// # Why Android, and why not the alternatives
///
/// * Not `cfg(debug_assertions)`. The whole point is on-device diagnosis of a
///   **release** build — #3852 was found on a shipped APK on a Pixel 8, and a
///   debug-build gate would have hidden it from the one build that had the bug.
/// * Not a narrower target filter. The socket diagnostics (`could not join
///   multicast group`, `error sending mDNS`) sit in `swarm_discovery::socket`
///   and the per-packet lines in `swarm_discovery::receiver`, but the question
///   #3852 asks — "did anything arrive at all?" — is answered by the per-packet
///   lines, so scoping the default to the socket module would keep the volume
///   down by discarding the evidence.
/// * Not a user-facing runtime toggle. A switch the user must find and flip
///   *before* reproducing is a switch that is off during the failure it exists
///   to catch, and 0.9.7 ships no settings surface for it.
///
/// What is left is the platform gate, and it happens to be the honest one:
/// `RUST_LOG` is the toggle everywhere it can be set, and Android is precisely
/// the platform where it cannot. So the default exists exactly where the
/// alternative is nothing, and everywhere else the operator asks for it by name
/// (`RUST_LOG=swarm_discovery=debug`), which `build_log_directives` honours.
///
/// `cfg!` rather than `#[cfg]` so both shapes stay compiled and the tests below
/// can assert on the Android shape from a CI runner that is not Android.
const MDNS_DEBUG_BY_DEFAULT: bool = cfg!(target_os = "android");

/// The default directives for the stderr + file log layers on this build.
///
/// Takes the gate as an argument rather than reading [`MDNS_DEBUG_BY_DEFAULT`]
/// so both branches are reachable from a test on any host.
fn log_layer_defaults(mdns_debug: bool) -> Vec<(&'static str, &'static str)> {
    let mut defaults = BASE_LOG_LAYER_DEFAULTS.to_vec();
    if mdns_debug {
        defaults.push(MDNS_DIAGNOSTIC_DEFAULT);
    }
    defaults
}

/// Does the final directive string admit discovery diagnostics at `debug`?
///
/// This is the question [`init_log_bridge`] needs answered: the `log` bridge's
/// ceiling follows the layers' filter, because bridging a record the `EnvFilter`
/// will reject still costs its construction and dispatch. Returns `true` for a
/// `debug` or `trace` directive on `swarm_discovery` or any of its submodules,
/// whether it came from the defaults or from the operator's `RUST_LOG`.
fn directives_admit_mdns_debug(directives: &str) -> bool {
    directives
        .split(',')
        .map(str::trim)
        .filter_map(|piece| piece.split('[').next().unwrap_or(piece).split_once('='))
        .any(|(target, level)| {
            let target = target.trim();
            (target == "swarm_discovery" || target.starts_with("swarm_discovery::"))
                && matches!(
                    level.trim().to_ascii_lowercase().as_str(),
                    "debug" | "trace"
                )
        })
}

/// Install the `log` → `tracing` bridge.
///
/// # This is a bug fix, not a nicety
///
/// Agaric logs through `tracing`. The `log` crate discards every record until
/// some process installs a global logger, and Agaric installed none, so every
/// `log`-facade dependency was a silent no-op: records emitted and dropped with
/// no logger, no error, and nothing for an operator to notice. That was one of
/// the three silences that made #3852 invisible for three days, when the
/// discovery crate was `mdns-sd` and reported every socket failure through
/// `log`.
///
/// `mdns-sd` is gone: `swarm-discovery` and `iroh-mdns-address-lookup`
/// report through `tracing` natively, so the bridge is no longer on the
/// discovery path. It stays because the silence it fixes is a property of the
/// `log` facade, not of one crate — any remaining `log`-facade dependency would
/// go quiet the same way. The `swarm_discovery` directive in [`init_logging`]
/// is the other half: letting discovery records past the subscriber's filter —
/// by default on Android, and on request (`RUST_LOG=swarm_discovery=debug`)
/// everywhere else. See [`MDNS_DEBUG_BY_DEFAULT`] for why that split.
///
/// # Why the failure is swallowed
///
/// `LogTracer::init` fails only when a global logger is *already* installed —
/// which means records already reach somewhere, and re-installing is neither
/// possible nor needed. A boot that cannot install a logging bridge is not a
/// boot worth aborting.
///
/// # Why the bridge is capped, and why the cap follows the filter
///
/// `LogTracer::init()` installs with the maximal filter, which drives
/// `log::max_level()` to `Trace`: from then on every `log::trace!` in every
/// dependency is *constructed* and dispatched into `tracing`, only to be
/// dropped by the per-layer `EnvFilter`. `log::max_level()` is the only cheap
/// gate there is — it is what lets the `log` macros short-circuit before a
/// record is built — so it should never sit above what the layers will accept.
///
/// Hence `max_level`: `Debug` when the log layers admit discovery at debug,
/// `Info` otherwise, so the two ceilings move together — on a desktop build,
/// where `swarm_discovery=debug` is not a default (see
/// [`MDNS_DEBUG_BY_DEFAULT`]), a `log`-facade dependency's `debug!` calls
/// short-circuit inside the macro instead of being formatted and then thrown
/// away by the filter. An operator's `RUST_LOG=swarm_discovery=debug` raises
/// both.
fn init_log_bridge(max_level: tracing_log::log::LevelFilter) {
    if let Err(e) = tracing_log::LogTracer::builder()
        .with_max_level(max_level)
        .init()
    {
        // No `tracing::warn!` — the subscriber does not exist yet at this point
        // in boot, so a `tracing` event here would itself be dropped, which
        // would be a small re-run of the bug this function fixes.
        eprintln!("log→tracing bridge not installed (a global logger already exists): {e}");
    }
}

/// The stderr layer's filter: `AGARIC_STDERR_LOG` when set, else the log file's.
///
/// A harness sets it to `warn` so the console carries only problems while the
/// file keeps the full `info` record. An invalid value comes back as an error
/// message beside the file's filter, to report once the subscriber is up.
fn stderr_log_filter(
    stderr_log: &str,
    file_filter: impl Fn() -> tracing_subscriber::EnvFilter,
) -> (tracing_subscriber::EnvFilter, Option<String>) {
    if stderr_log.trim().is_empty() {
        return (file_filter(), None);
    }
    match tracing_subscriber::EnvFilter::try_new(stderr_log) {
        Ok(filter) => (filter, None),
        Err(e) => (file_filter(), Some(format!("{stderr_log:?}: {e}"))),
    }
}

/// [`init_logging`]'s tail: announce the outcome, then park the appender and
/// OTel guards plus the frontend-span ingestor in managed state.
fn manage_logging_guards<R: tauri::Runtime>(
    app: &tauri::App<R>,
    log_dir: &std::path::Path,
    obs_config: &agaric_observability::ObservabilityConfig,
    obs_enabled: bool,
    log_guard: Option<tracing_appender::non_blocking::WorkerGuard>,
    obs_guard: Option<agaric_observability::ObservabilityGuard>,
    stderr_log_error: Option<String>,
) {
    use tauri::Manager;

    if let Some(error) = stderr_log_error {
        tracing::warn!(
            %error,
            "AGARIC_STDERR_LOG is not a valid filter; the console uses the log file's level"
        );
    }

    // #2110 M1a/M1b — announce only when telemetry is actually enabled; stay
    // silent (no new log line) when off so the existing logging output is
    // unchanged.
    if obs_enabled {
        tracing::info!(
            traces_dir = %log_dir.join("traces").display(),
            otel_logs_dir = %log_dir.join("otel-logs").display(),
            sampling_ratio = obs_config.sampling_ratio,
            "OpenTelemetry traces + logs enabled"
        );
    }

    if log_guard.is_some() {
        tracing::info!(log_dir = %log_dir.display(), "log directory initialized");
    } else {
        tracing::warn!(
            log_dir = %log_dir.display(),
            "log directory unwritable — logging to stderr only"
        );
    }

    // Issue #157 sub-item A — retention is now enforced by the
    // RollingFileAppender::builder().max_log_files(14) call above,
    // Continuously rather than boot-only. The previous boot
    // sweep (`cleanup_old_log_files`) was removed along with its
    // tests.

    // Keep the non-blocking appender's worker guard alive for the
    // lifetime of the app so buffered writes are never lost. #635:
    // only present when the file appender was built; on the
    // stderr-only degrade path there is nothing to flush.
    if let Some(log_guard) = log_guard {
        app.manage(LogGuard(log_guard));
    }

    // #2110 M1a — keep the OTel trace pipeline alive for the app lifetime so
    // spans flush + the provider shuts down cleanly on exit (mirrors LogGuard).
    // Only present when traces were enabled and the file exporter was built.
    if let Some(obs_guard) = obs_guard {
        app.manage(obs_guard);
    }

    // #2110 M3b — manage the frontend-span ingestor so `ingest_otel_spans`'s
    // `State` resolves. Built with the SAME enabled flag as the trace pipeline:
    // when observability is off it holds no sink and `ingest` is a no-op, so the
    // command stays a zero-cost local-file write that never leaves the machine.
    app.manage(agaric_observability::build_frontend_ingestor(
        log_dir,
        obs_enabled,
    ));
}

/// Boot-phase 1 — install the tracing-appender file/stderr subscriber and
/// Keep the non-blocking worker guard alive in managed state.
///
/// Must run with the OS-correct `app_data_dir` so the on-disk log files and
/// the "Open logs folder" action resolve to the same path on every platform.
fn init_logging<R: tauri::Runtime>(app: &tauri::App<R>, app_data_dir: &std::path::Path) {
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::Layer;
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    // Preserve any user-provided `RUST_LOG` directives for
    // `agaric` / `frontend`. The log layers (stderr + file) default to `info`.
    // `EnvFilter` is not `Clone`, so build the directive string once and mint a
    // fresh filter per layer (each layer now carries its OWN filter — see the
    // registry composition below — instead of one global filter).
    //
    // #3852 adds the discovery crate at `debug`, and PR #4034 scoped it to the
    // platform that has no other way to ask for it. `swarm_discovery` is the only
    // discovery Agaric has, and every diagnostic that distinguishes "the LAN is
    // quiet" from "this device cannot open a multicast socket" — `could not join
    // multicast group`, `error sending mDNS`, the per-packet receive lines — is
    // emitted at `debug`. On Android, where #3852 was found on a release build,
    // there is no practical way for a user to set `RUST_LOG`, so a default that
    // hides those lines hides them on the one platform that needs them.
    // Everywhere else `RUST_LOG=swarm_discovery=debug` is available and the
    // default is not paid for. `MDNS_DEBUG_BY_DEFAULT` carries the full
    // argument, including why the other three ways of scoping it were rejected.
    //
    // The cost where it IS on, stated plainly because the note below is
    // about exactly this: a `debug` directive on ANY target raises the
    // registry's global max level to DEBUG, so `debug!` callsites elsewhere in
    // `agaric` start evaluating their (per-layer, rejecting) filter instead of
    // being skipped at the callsite. That is the same level the OTel layer
    // already asks for whenever observability is enabled. An operator who wants
    // the quieter shape can set `RUST_LOG=swarm_discovery=warn`, which
    // `build_log_directives` honours — a user directive for a target always
    // wins over the default.
    let defaults = log_layer_defaults(MDNS_DEBUG_BY_DEFAULT);
    let rust_log = std::env::var("RUST_LOG").unwrap_or_default();
    let directives = build_log_directives(&rust_log, &defaults);

    // Install the `log` → `tracing` bridge, so that records emitted
    // through the `log` facade by dependencies are not silently discarded. See
    // `init_log_bridge` for why this is a bug fix and not a nicety, and why its
    // ceiling tracks the filter built just above rather than being a constant.
    init_log_bridge(if directives_admit_mdns_debug(&directives) {
        tracing_log::log::LevelFilter::Debug
    } else {
        tracing_log::log::LevelFilter::Info
    });

    // Initialize tracing-appender using the OS-correct
    // `app_data_dir` so the on-disk log files resolve to the same path
    // on every platform (Linux, macOS, Windows, Android).
    let log_dir = log_dir_for_app_data(app_data_dir);

    // Daily rotation with a hard cap on retained files: the appender
    // enforces retention continuously, so the file count cannot grow
    // unbounded between boots and no separate sweep is needed.
    //
    // `tracing-appender` has no per-file size cap, so a single bad day
    // can spike a file beyond expectations; the `retry_queue_giveup` job
    // prevents the noisy-warn-storm class at its root.
    //
    // A read-only / full disk must not abort boot:
    // `build_log_file_appender` degrades to `None`, and the
    // file layer below is simply omitted so the app keeps running
    // with stderr-only logging.
    let (non_blocking, log_guard) = match build_log_file_appender(&log_dir) {
        Some(file_appender) => {
            let (nb, guard) = tracing_appender::non_blocking(file_appender);
            (Some(nb), Some(guard))
        }
        None => (None, None),
    };

    // The fallback is the same defaults with the user's `RUST_LOG` dropped —
    // derived, not a hand-copied literal, so it cannot drift away from the
    // defaults above the way a duplicated string would.
    let make_log_filter = || {
        EnvFilter::try_new(&directives)
            .unwrap_or_else(|_| EnvFilter::new(build_log_directives("", &defaults)))
    };
    let stderr_log = std::env::var("AGARIC_STDERR_LOG").unwrap_or_default();
    let (stderr_filter, stderr_log_error) = stderr_log_filter(&stderr_log, make_log_filter);

    // The OTel trace layer captures at `debug` (default), so the
    // dispatch-time `ipc::request::run` span (Tauri `tracing` feature; target
    // `agaric_lib::…`, debug level) is recorded and carries the frontend
    // `traceparent` parent into the async command future. RUST_LOG still
    // overrides. This is a SEPARATE, more permissive filter from the log layers'
    // `info`, and it is attached only when the OTel layers exist (below) so it
    // never raises the registry's max level — and thus never makes debug spans
    // (e.g. the op-hash spans) evaluate — when observability is off.
    let otel_directives =
        build_log_directives(&rust_log, &[("agaric", "debug"), ("frontend", "info")]);
    let otel_filter = EnvFilter::try_new(&otel_directives)
        .unwrap_or_else(|_| EnvFilter::new("agaric=debug,frontend=info"));

    // The file appender emits JSON-per-line so
    // the deny-list redaction pipeline (`bug_report::redact_line`)
    // engages on `agaric.log` content. The stderr layer stays in the
    // human-readable text format for live dev debugging — only the
    // bug-report bundle (built from `agaric.log`) needs the JSON
    // structure for safe-token-based redaction.
    //
    // Note: `agaric.log` is now JSON-per-line. Read it with `jq`:
    //   tail -f agaric.log | jq
    // or any structured-log viewer.
    // The JSON file layer is present only when the on-disk
    // appender was successfully built; `Option<Layer>` is a no-op
    // layer when `None`, so the stderr layer always runs and the
    // app stays usable on a read-only / full disk.
    let file_layer = non_blocking.map(|nb| {
        tracing_subscriber::fmt::layer()
            .json()
            .with_writer(nb)
            .with_ansi(false)
    });

    // OpenTelemetry traces + span-correlated logs to LOCAL FILES only (zero
    // egress), gated OFF by default (AGARIC_OTEL unset).
    // `obs.layers` is a `Vec<Box<dyn Layer<Registry>>>` (the trace bridge plus,
    // when its sink built, the logs bridge); an empty `Vec` is a no-op on the
    // registry, so when observability is disabled the subscriber chain is
    // unchanged.
    let obs_config = agaric_observability::ObservabilityConfig::from_env();
    // Wire the materializer's process-global counter readers into the
    // observability crate so its observable counters can surface them without
    // that leaf crate depending up on the materializer.
    let obs = agaric_observability::init(
        &log_dir,
        &obs_config,
        agaric_observability::MaterializerCounters {
            sql_only_fallback: materializer::sql_only_fallback_count,
        },
    );
    let obs_guard = obs.guard;
    let obs_enabled = !obs.layers.is_empty();

    // The OTel layers are `Box<dyn Layer<Registry>>`, so they must be added
    // directly onto the bare `Registry` (each implements `Layer` only for that
    // exact subscriber type, not for an already-`Layered` one). A `Vec` of them
    // is itself one `Layer<Registry>`; it carries its own `debug` filter and is
    // added first. The stderr + file layers each carry their own filter.
    // `Option::then` attaches the OTel layers (with the debug filter) ONLY when
    // they exist — when disabled this is `None`, a no-op that leaves the
    // registry's max level at `info` so debug callsites stay free.
    let otel_layers = obs_enabled.then(|| obs.layers.with_filter(otel_filter));
    tracing_subscriber::registry()
        .with(otel_layers)
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(std::io::stderr)
                .with_filter(stderr_filter),
        )
        .with(file_layer.map(|f| f.with_filter(make_log_filter())))
        // NOT `.init()`. `SubscriberInitExt::init` sets the global default
        // subscriber and then installs `LogTracer` a second time, at the
        // registry's own max level — and it `expect()`s on the result. Since
        // `init_log_bridge` above has already installed the bridge (with the
        // capped level that is the entire point of that function), that second
        // install always returns `SetLoggerError`, so `.init()` panicked on
        // every boot. `try_init` sets the global default FIRST and only
        // then attempts the bridge, so an `Err` here means exactly one thing:
        // the subscriber is live and the bridge we deliberately installed
        // ourselves is still the one in place.
        .try_init()
        .ok();

    manage_logging_guards(
        app,
        &log_dir,
        &obs_config,
        obs_enabled,
        log_guard,
        obs_guard,
        stderr_log_error,
    );
}

/// The first seven characters of the commit a CI build was made from (CI sets
/// `GITHUB_SHA` at build time), or `local` for a build made elsewhere.
fn short_commit(sha: Option<&'static str>) -> &'static str {
    sha.map_or("local", |sha| sha.get(..7).unwrap_or(sha))
}

/// The commit this binary was built from, logged beside its version.
fn build_commit() -> &'static str {
    short_commit(option_env!("GITHUB_SHA"))
}

/// How long until the next UTC day starts, when the daily log file rolls over.
fn until_next_utc_day(now: chrono::DateTime<chrono::Utc>) -> std::time::Duration {
    let tomorrow = now
        .date_naive()
        .succ_opt()
        .unwrap_or(chrono::NaiveDate::MAX);
    (tomorrow.and_time(chrono::NaiveTime::MIN).and_utc() - now)
        .to_std()
        .unwrap_or_default()
}

/// Logs the version and commit again once each UTC day starts, so a log file
/// the app rolled into while running names its build as the boot line does.
/// Checked at least hourly, as a suspended machine's timers fall behind.
async fn log_build_each_day() {
    let mut logged = chrono::Utc::now().date_naive();
    loop {
        let wait = until_next_utc_day(chrono::Utc::now()).min(std::time::Duration::from_secs(3600));
        tokio::time::sleep(wait).await;
        let today = chrono::Utc::now().date_naive();
        if today != logged {
            logged = today;
            tracing::info!(
                version = env!("CARGO_PKG_VERSION"),
                commit = build_commit(),
                "log day started"
            );
        }
    }
}

/// Boot-phase 3 — swap in a daily snapshot whose restore is pending,
/// open the read/write SQLite pools and resolve the persistent device UUID +
/// sync endpoint identity.
///
/// Returns the owned `(pools, device_id, endpoint_secret)`, which the caller
/// threads (by reference, via cheap `Arc` clones) through the rest of boot
/// and finally moves into managed state, and the restore it gave up, if any,
/// for [`surface_recovery_status`].
#[allow(clippy::type_complexity)]
fn init_persistence(
    db_path: &std::path::Path,
    app_data_dir: &std::path::Path,
) -> Result<
    (
        db::DbPools,
        String,
        agaric_sync::transport::SecretKey,
        Option<recovery::RestoreGivenUp>,
    ),
    Box<dyn std::error::Error>,
> {
    // Before anything opens the vault: the pools, the engines and the
    // materializer then only ever see the restored one.
    let restore_given_up =
        tauri::async_runtime::block_on(db::snapshot_restore::restore_pending(db_path))?;

    // Initialize separated read/write pools
    let pools = tauri::async_runtime::block_on(db::init_pools(db_path))?;

    // Read or generate a persistent device UUID
    let device_id_path = app_data_dir.join("device-id");
    let device_id = agaric_sync::device::get_or_create_device_id(&device_id_path)?;

    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        commit = build_commit(),
        platform = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        device_id = %device_id,
        "app started"
    );
    tauri::async_runtime::spawn(log_build_each_day());

    // This device's iroh identity. Loaded rather than generated: it is what
    // `peer_refs.endpoint_id` pins, so a key that changed at boot would make every
    // paired peer stop recognising this device.
    let endpoint_key_path = app_data_dir.join("sync-endpoint.key");
    let endpoint_secret =
        agaric_sync::transport::get_or_create_endpoint_secret(&endpoint_key_path)?;
    tracing::info!(endpoint_id = %endpoint_secret.public(), "sync endpoint identity loaded");

    Ok((pools, device_id, endpoint_secret, restore_given_up))
}

/// Boot-phase 4 — construct the lifecycle hooks + materializer and bind the
/// `app_data_dir` it needs for the orphan-attachment GC.
///
/// The materializer is constructed BEFORE `recover_at_boot` so the
/// boot-time op-log replay path can drive `ApplyOp` tasks through the
/// foreground queue.
fn build_materializer(
    pools: &db::DbPools,
    app_data_dir: &std::path::Path,
) -> (
    agaric_sync::foreground::LifecycleHooks,
    materializer::Materializer,
) {
    use agaric_sync::foreground::LifecycleHooks;
    use materializer::Materializer;

    // Construct the process-wide Loro engine state FIRST and hand
    // it to the materializer as a constructor argument. Engine state
    // therefore exists before the materializer can apply its first op —
    // and before recovery replay (which receives the materializer) — by
    // construction, replacing the old hand-sequenced
    // `shared::init()`-before-recovery comment.
    let loro_state = std::sync::Arc::new(agaric_engine::loro::shared::LoroState::new());

    // Create materializer — bg cache rebuilds read from read pool, write to write pool
    //
    // Wire up the app-lifecycle hooks so the metrics-
    // snapshot task stops emitting debug-level log lines while
    // the app is backgrounded. The sync daemon below gets them
    // through `sync_daemon_lifecycle`.
    let lifecycle = LifecycleHooks::new();
    // `setup` runs outside any tokio runtime, so the materializer
    // binds its startup tasks to Tauri's stored handle.
    let materializer = Materializer::with_read_pool_and_lifecycle(
        pools.write.clone(),
        pools.read.clone(),
        lifecycle.clone(),
        loro_state,
        tauri::async_runtime::handle().inner().clone(),
    );
    // Register `app_data_dir` so the
    // `CleanupOrphanedAttachments` background task can locate
    // the `attachments/` subtree.
    //
    // `MaterializeTask::CleanupOrphanedAttachments` is the only entry point,
    // and every enqueue of it needs this dir, or the sweep silently stops
    // running:
    //   * the 24 h `cleanup_orphaned_attachments_tick` maintenance job, whose
    //     first tick (`last_run: None`) runs about a minute after boot,
    //   * after any `compact_op_log_cmd` that actually purged ops
    //     (`commands::compaction`),
    //   * after a purge (`commands::blocks::crud`).
    // The routine sweep is also what makes #3706 an ordinary outcome rather
    // than a race: a deleted attachment's bytes are normally already
    // reclaimed by the time an undo arrives.
    materializer.set_app_data_dir(app_data_dir.to_path_buf());

    (lifecycle, materializer)
}

/// Boot-phase 5 — synchronous Loro init + rehydrate, crash recovery, and
/// per-space bootstrap. Returns the [`recovery::RecoveryReport`] so the caller
/// can refresh caches for recovered drafts later.
///
/// The peer-epoch load, the snapshot rehydrate, `recover_at_boot` and
/// `bootstrap_spaces` (the "every page belongs to a space" invariant cannot be
/// honoured without it) are boot-fatal; every other step here is best-effort
/// and logs on failure.
fn recover_and_bootstrap(
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> Result<recovery::RecoveryReport, Box<dyn std::error::Error>> {
    use materializer::MaterializeTask;

    // Boot ordering: the `LoroEngine` registry MUST be
    // populated before the materializer dispatches its first op.
    // Recovery (`recover_at_boot` below) replays unmaterialised ops
    // through the materializer, so any op it replays would race a
    // deferred rehydrate and land in an empty engine. #2249: the state
    // itself was constructed BEFORE the materializer (a
    // `Materializer::with_read_pool_and_lifecycle` constructor
    // argument, see `build_materializer`), so "engine state exists
    // pre-recovery" holds by construction; only the epoch load +
    // rehydrate below still run synchronously (via `block_on`) before
    // recovery. The boot-latency cost is one `loro_doc_state` table
    // scan — single-digit ms at typical workspace scales. The periodic
    // flush task is spawned separately (it's a long-running background
    // task; blocking on it would pin boot).
    let loro_state = materializer.loro_state();
    // Install the persisted peer-id epoch BEFORE any engine is
    // constructed (rehydrate below + every lazy `for_doc`). A vault
    // that went through a snapshot RESET or a restore from a daily
    // snapshot carries its own epoch in
    // `app_settings`; deriving the Loro PeerID from it keeps this
    // device off its retired pre-reset peer id, whose (peer, counter)
    // ranges peers still hold. Absent row == epoch 0 == the legacy
    // mapping, so never-reset vaults are byte-for-byte unaffected.
    {
        // `load_peer_epoch` now distinguishes "row absent" (epoch
        // 0, the legitimate never-reset state) from a genuine read
        // FAILURE. A read failure is propagated (after a bounded retry)
        // rather than coerced to 0 — boot fails CLOSED instead of
        // minting every engine under this device's retired pre-reset
        // PeerID and re-forking the (peer, counter) space. A
        // transient single blip is absorbed by the retry inside
        // `load_peer_epoch`; a persistent DB read failure here is
        // correctly boot-fatal (the same DB is unusable for recovery
        // and rehydrate immediately below regardless).
        let peer_epoch = tauri::async_runtime::block_on(
            agaric_engine::loro::peer_epoch::load_peer_epoch(&pools.write),
        )?;
        loro_state.registry.set_peer_epoch(peer_epoch);
        if peer_epoch > 0 {
            tracing::info!(
                peer_epoch,
                "loro: peer-id epoch loaded (#792); engine PeerIDs are \
                 epoch-salted (this vault went through a snapshot RESET or a \
                 restore)",
            );
        }
    }
    // Boot-fatal too: it leaves the vault as it was and says what is wrong.
    tauri::async_runtime::block_on(agaric_engine::loro::snapshot::convert::convert_saved_docs(
        &pools.write,
        &loro_state.registry,
        device_id,
    ))?;
    let started = std::time::Instant::now();
    // Boot-fatal, like the epoch load above. Going on without the vault's
    // document would let the first save overwrite the snapshot this build cannot
    // read, and the periodic save is spawned only after this returns.
    let rehydrated =
        tauri::async_runtime::block_on(agaric_engine::loro::snapshot::rehydrate_registry(
            &pools.write,
            &loro_state.registry,
            device_id,
        ))?;
    tracing::info!(
        rehydrated,
        elapsed_ms = started.elapsed().as_millis(),
        "loro: rehydrated the document from loro_doc_state (pre-recovery)",
    );

    // Run crash recovery before anything else
    // Recovery needs write access
    let report = tauri::async_runtime::block_on(recovery::recover_at_boot(
        &pools.write,
        device_id,
        materializer,
        &loro_state.registry,
    ))?;
    if !report.drafts_recovered.is_empty() {
        tracing::info!(
            count = report.drafts_recovered.len(),
            "recovered unflushed drafts"
        );
    }
    if report.replay_failed() {
        // A wholesale replay failure (corrupted op_log / stuck
        // foreground queue / #412 multi-device abort) means an unbounded
        // set of unmaterialized ops was skipped — the materialized view is
        // stale. This is NOT a routine info: log at error so the degraded
        // boot is greppable, and `surface_recovery_status` (in setup) emits
        // the user-visible signal.
        tracing::error!(
            ops_replayed = report.ops_replayed,
            replay_errors = report.replay_errors.len(),
            errors = ?report.replay_errors,
            "boot op-log replay FAILED — materialized view may be \
             incomplete/stale; user signalled via recovery:degraded (#1255)"
        );
    } else if report.ops_replayed > 0 {
        tracing::info!(
            ops_replayed = report.ops_replayed,
            "replayed unmaterialized ops at boot"
        );
    }

    // Populate projected agenda cache at boot so the first query
    // hits the cache rather than falling back to on-the-fly computation.
    if let Err(e) =
        materializer.try_enqueue_background(MaterializeTask::RebuildProjectedAgendaCache)
    {
        tracing::warn!(error = %e, "failed to enqueue projected agenda cache rebuild at boot");
    }

    bootstrap_spaces_and_sweep(pools, device_id, materializer)?;

    Ok(report)
}

/// Boot-phase 5b — the per-space bootstrap (boot-fatal), then the two
/// best-effort passes that run right after it: the empty-block sweep and
/// the unreachable-content repairs. Split out of [`recover_and_bootstrap`]
/// when the sweep landed.
fn bootstrap_spaces_and_sweep(
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> Result<(), Box<dyn std::error::Error>> {
    let started = std::time::Instant::now();
    // Seed the two default spaces (Personal + Work) in a vault that holds no
    // space, and place every page that has none. Failure is boot-fatal:
    // the app's "every page belongs to a space" invariant cannot be
    // honoured without this step completing.
    if let Err(e) = tauri::async_runtime::block_on(spaces::bootstrap_spaces(
        &pools.write,
        device_id,
        materializer,
    )) {
        tracing::error!(error = %e, "failed to bootstrap spaces — aborting boot");
        return Err(Box::new(e));
    }

    // Soft-delete leaked empty blocks. Best-effort, in a
    // transaction of its own: a cleanup must never keep the app from
    // starting, and it is load-bearing for no invariant. After
    // `bootstrap_spaces` so every candidate's page already has its space.
    tauri::async_runtime::block_on(soft_delete::sweep_leaked_empty_blocks_at_boot(
        &pools.write,
        device_id,
        materializer,
    ));

    // Re-home orphaned content, merge duplicate journal
    // pages. Same contract as the sweep: best-effort, one transaction per
    // repair, never boot-fatal. After the sweep so the bare orphans it
    // deletes are already gone when the orphan repair selects what is left.
    tauri::async_runtime::block_on(repair::repair_unreachable_content_at_boot(
        &pools.write,
        &pools.read,
        device_id,
        materializer,
    ));

    // `block_links` has only ever been maintained incrementally, so every
    // link token written before its block was last re-saved is missing from
    // the graph — and `page_link_cache` / `pages_cache.inbound_link_count`
    // roll up from it, so the user sees it as missing backlinks. One-shot,
    // marker-gated, best-effort like its neighbours. Last, because the
    // repairs above can rehome content and a link's eligibility depends on
    // the source's resolved space.
    match tauri::async_runtime::block_on(agaric_store::cache::backfill_block_links(&pools.write)) {
        Ok(true) => {
            tracing::info!("link-graph backfill ran");
            // The two rollups that read `block_links`. Through the queue, not
            // awaited here: a failed rebuild then persists for retry instead
            // of leaving the backfill's marker set and the rollups stale.
            for task in [
                materializer::MaterializeTask::RebuildPageLinkCache,
                materializer::MaterializeTask::RebuildPagesCacheCounts,
            ] {
                if let Err(e) = materializer.try_enqueue_background(task) {
                    tracing::error!(error = %e, "could not queue a post-backfill rollup rebuild");
                }
            }
        }
        Ok(false) => {}
        Err(e) => tracing::error!(
            error = %e,
            "link-graph backfill failed — boot continues; the next boot retries it"
        ),
    }
    // `_desktop-build.yml` waits for this line before a build is uploaded or signed (BOOT_LINE).
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: space bootstrap, sweep and repairs done"
    );
    Ok(())
}

/// Surface a degraded boot to the user.
///
/// Computes the [`RecoveryStatus`](recovery::RecoveryStatus) from the boot
/// report and the restore boot gave up, stores it in managed state (so the
/// `get_recovery_status` command can backfill a frontend that mounts after
/// boot), and — when the boot-time
/// op-log replay failed wholesale — emits the durable
/// [`EVENT_RECOVERY_DEGRADED`](recovery::EVENT_RECOVERY_DEGRADED) event so
/// the frontend can show a persistent "data may be incomplete" banner.
///
/// This replaces the old silent `tracing::warn!`-and-continue: the app
/// still boots (the `op_log` is canonical, nothing is lost), but the
/// degraded materialized state is now observable instead of invisible.
fn surface_recovery_status<R: tauri::Runtime>(
    app: &tauri::App<R>,
    report: &recovery::RecoveryReport,
    restore_given_up: Option<recovery::RestoreGivenUp>,
) {
    use recovery::{EVENT_RECOVERY_DEGRADED, RecoveryStatusState};
    use tauri::Manager;

    let status = recovery::RecoveryStatus {
        restore_given_up,
        ..report.to_status()
    };

    // Always register the status so `get_recovery_status` resolves managed
    // state even on a healthy boot (returns `degraded = false`).
    app.manage(RecoveryStatusState(std::sync::Mutex::new(status.clone())));

    if !status.degraded {
        return;
    }

    // Emit the durable signal. A late-registering frontend listener that
    // misses this event backfills the same status via `get_recovery_status`
    // on mount (the `useDeepLinkRouter`-style emit + query-on-mount shape).
    main_thread::emit_with(app.handle(), EVENT_RECOVERY_DEGRADED, status, |e| {
        tracing::error!(
            error = %e,
            event = EVENT_RECOVERY_DEGRADED,
            "failed to emit recovery-degraded event — frontend will still \
             backfill via get_recovery_status on mount (#1255)"
        );
    });
}

/// [`boot_cache_gating`]'s FTS check. An empty index with rows to index
/// is a damaged vault (a migration that empties it also drops its derivation
/// record), not a fresh install.
async fn schedule_fts_rebuild_if_empty(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    let fts_empty = log_or_zero(
        sqlx::query_scalar::<_, i64>("SELECT EXISTS (SELECT 1 FROM fts_blocks)")
            .fetch_one(read_pool)
            .await,
        "fts_blocks_exists",
    ) == 0;
    if fts_empty {
        let indexable = log_or_zero(
            sqlx::query_scalar::<_, i64>(
                "SELECT EXISTS (SELECT 1 FROM blocks WHERE deleted_at IS NULL \
                 AND content IS NOT NULL)",
            )
            .fetch_one(read_pool)
            .await,
            "fts_indexable_block_exists",
        ) != 0;
        if indexable {
            tracing::info!("FTS index empty — scheduling rebuild");
            if let Err(e) =
                materializer_handle.try_enqueue_background(MaterializeTask::RebuildFtsIndex)
            {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue FTS rebuild at boot",
                );
            }
        }
    }
}

/// [`boot_cache_gating`]'s version check: rebuild every cache whose
/// rule's version is not the one its last vault-wide rebuild recorded
/// (`agaric_store::derivations`). The queued rebuilds record it themselves;
/// the two passes with no task run here, on the writer, each in one
/// transaction that records it. Answers the stale ones.
async fn rebuild_stale_derivations(
    write_pool: &sqlx::SqlitePool,
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) -> Vec<agaric_store::derivations::Derivation> {
    use agaric_store::derivations::Derivation;
    use materializer::MaterializeTask;

    let stale = match agaric_store::derivations::stale(read_pool).await {
        Ok(stale) => stale,
        Err(e) => {
            tracing::warn!(error = %e, "could not read the derivation versions at boot");
            return Vec::new();
        }
    };
    for &derivation in &stale {
        tracing::info!(
            ?derivation,
            "rebuilding a cache its rule's version left behind"
        );
        let tasks = match derivation {
            Derivation::FtsStrip => vec![MaterializeTask::RebuildFtsIndex],
            Derivation::TagRefTokens => vec![
                MaterializeTask::RebuildBlockTagRefsCache,
                MaterializeTask::RebuildTagsCache,
            ],
            Derivation::Agenda => vec![MaterializeTask::RebuildAgendaCache],
            Derivation::TagUsage => vec![MaterializeTask::RebuildTagsCache],
            Derivation::PageLink => vec![MaterializeTask::RebuildPageLinkCache],
            Derivation::TagInheritance => vec![MaterializeTask::RebuildTagInheritanceCache],
            Derivation::LinkTokens => {
                match agaric_store::cache::rederive_block_links(write_pool).await {
                    Ok(()) => vec![
                        MaterializeTask::RebuildPageLinkCache,
                        MaterializeTask::RebuildPagesCacheCounts,
                    ],
                    Err(e) => {
                        tracing::error!(error = %e, "link re-derive failed; the next boot retries it");
                        Vec::new()
                    }
                }
            }
            Derivation::TitleSortKey => {
                if let Err(e) = agaric_store::cache::rekey_title_sort_keys(write_pool).await {
                    tracing::error!(error = %e, "title re-key failed; the next boot retries it");
                }
                Vec::new()
            }
        };
        for task in tasks {
            if let Err(e) = materializer_handle.try_enqueue_background(task) {
                tracing::warn!(error = %e, "failed to enqueue a derivation rebuild at boot");
            }
        }
    }
    stale
}

/// [`boot_cache_gating`]'s `block_tag_refs` check. An empty table while live
/// content carries an inline `#[` token is the post-migration state, not a
/// fresh install. Without such a token the rebuild can only write nothing,
/// so a vault with no inline tag refs, whose table stays empty, skips it.
async fn schedule_block_tag_refs_rebuild_if_empty(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    // Migration 0034 creates the table but intentionally does not
    // SQL-backfill (SQLite lacks the regex support we need). The `LIKE` is a
    // superset of `TAG_REF_RE`, whose every match opens with `#[`.
    let btr_empty = log_or_zero(
        sqlx::query_scalar::<_, i64>("SELECT EXISTS (SELECT 1 FROM block_tag_refs)")
            .fetch_one(read_pool)
            .await,
        "block_tag_refs_exists",
    ) == 0;
    if btr_empty {
        let has_inline_tag_ref = log_or_zero(
            sqlx::query_scalar::<_, i64>(
                "SELECT EXISTS (SELECT 1 FROM blocks WHERE deleted_at IS NULL \
                 AND content LIKE '%#[%')",
            )
            .fetch_one(read_pool)
            .await,
            "btr_inline_tag_ref_exists",
        ) != 0;
        if has_inline_tag_ref {
            tracing::info!(
                "block_tag_refs empty (migration 0034 backfill) — scheduling \
                 rebuild",
            );
            if let Err(e) = materializer_handle
                .try_enqueue_background(MaterializeTask::RebuildBlockTagRefsCache)
            {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue block_tag_refs rebuild at boot",
                );
            }
        }
    }
}

/// [`boot_cache_gating`]'s `pages_cache` check: schedules the
/// page-row rebuild when a live page's row is missing, unfilled or in another
/// space, since the Pages list reads its rows from there. An unfilled row
/// (`last_edited_ms = 0`) is migration 0123's, whose NFKD `title_sort_key`
/// SQLite cannot compute; a missing or misplaced one is what recovery's
/// engine reproject leaves, as it writes `blocks` without the cache. The
/// rebuild repairs all three, so a sound vault schedules nothing.
async fn schedule_pages_cache_rebuild_if_stale(
    read_pool: &sqlx::SqlitePool,
    materializer_handle: &materializer::Materializer,
) {
    use materializer::MaterializeTask;

    let stale = log_or_zero(
        sqlx::query_scalar!(
            r#"SELECT EXISTS (
                   SELECT 1 FROM blocks b
                     LEFT JOIN pages_cache pc ON pc.page_id = b.id
                    WHERE b.block_type = 'page' AND b.deleted_at IS NULL AND b.content IS NOT NULL
                      AND (pc.page_id IS NULL
                           OR pc.last_edited_ms = 0
                           OR pc.space_id IS NOT b.space_id)
               ) AS "stale!: i64""#
        )
        .fetch_one(read_pool)
        .await,
        "pages_cache_stale_exists",
    ) != 0;
    if stale {
        tracing::info!("pages_cache rows missing, unfilled or misplaced — scheduling rebuild");
        if let Err(e) =
            materializer_handle.try_enqueue_background(MaterializeTask::RebuildPagesCache)
        {
            tracing::warn!(error = %e, "failed to enqueue pages_cache rebuild at boot");
        }
    }
}

/// [`spawn_boot_maintenance`]'s off-critical-path work: link-metadata GC on
/// the writer, the derivation version check, then the FTS, `block_tag_refs`
/// and `pages_cache` gating on the reader, in that order.
async fn boot_cache_gating(
    write_pool: sqlx::SqlitePool,
    read_pool: sqlx::SqlitePool,
    materializer_handle: materializer::Materializer,
) {
    // Clean up stale link metadata entries (>30 days, non-auth).
    match agaric_store::link_metadata::cleanup_stale(&write_pool, 30).await {
        Ok(deleted) => {
            if deleted > 0 {
                tracing::info!(deleted, "cleaned up stale link metadata entries");
            }
        }
        Err(e) => {
            tracing::warn!(error = %e, "failed to clean up stale link metadata");
        }
    }

    let stale = rebuild_stale_derivations(&write_pool, &read_pool, &materializer_handle).await;
    // A migration that makes the index again leaves it both stale and empty:
    // one rebuild, not a second one emptying what the first just filled.
    if !stale.contains(&agaric_store::derivations::Derivation::FtsStrip) {
        schedule_fts_rebuild_if_empty(&read_pool, &materializer_handle).await;
    }
    schedule_block_tag_refs_rebuild_if_empty(&read_pool, &materializer_handle).await;
    schedule_pages_cache_rebuild_if_stale(&read_pool, &materializer_handle).await;
}

/// Boot-phase 6 — best-effort boot maintenance moved off the synchronous
/// critical path, plus the post-draft-recovery cache refresh.
///
/// The off-critical-path spawn (link-metadata GC, FTS / `block_tag_refs`
/// gating) is created first, then caches for recovered drafts are refreshed
/// synchronously. The vault-wide `page_id` backstop and the orphan-attachment
/// sweep are not boot work: their maintenance jobs run them
/// ([`page_ids_backstop_job`], [`cleanup_orphaned_attachments_tick_job`]).
fn spawn_boot_maintenance(
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
    report: &recovery::RecoveryReport,
) {
    // Move the best-effort boot items off the synchronous critical path. These don't gate
    // any user IPC — link-metadata GC is purely cleanup and the
    // FTS / `block_tag_refs` gating is a one-shot "schedule the
    // rebuild if the table is empty" check (the rebuild itself
    // is already a background materializer task), and the derivation
    // version check queues rebuilds the same way. Releasing the
    // foreground queue earlier means the first user action (a
    // `list_blocks` for the journal) doesn't compete with these
    // maintenance reads. Nothing here depends on `bootstrap_spaces`.
    tauri::async_runtime::spawn(boot_cache_gating(
        pools.write.clone(),
        pools.read.clone(),
        materializer.clone(),
    ));

    // When drafts were recovered before the materializer was
    // created, the targeted FTS / block_links / tags / pages caches
    // are stale for those block_ids. Refresh them now and block until
    // the background queue drains so UI queries after setup never see
    // pre-recovery state.
    if !report.drafts_recovered.is_empty()
        && let Err(e) =
            tauri::async_runtime::block_on(recovery::refresh_caches_for_recovered_drafts(
                &pools.read,
                materializer,
                &report.drafts_recovered,
            ))
    {
        tracing::warn!(
            error = %e,
            drafts = report.drafts_recovered.len(),
            "failed to refresh caches after draft recovery",
        );
    }
}

/// The `wal_checkpoint_truncate` job; its predicate is the
/// canonical pattern described at [`spawn_background_tasks`].
fn wal_checkpoint_truncate_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_wal = lifecycle.clone();
    let wal_write_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "wal_checkpoint_truncate",
        interval: std::time::Duration::from_secs(3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_wal
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = wal_write_pool.clone();
            Box::pin(async move { maintenance::wal_checkpoint_truncate(&pool).await })
        }),
    }
}

/// Issue #157 sub-item C — periodic op-log compaction
/// (24 h, idle predicate, 90-day retention).
fn op_log_compact_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_compact = lifecycle.clone();
    let compact_write_pool = pools.write.clone();
    let materializer_for_compact = materializer.clone();
    maintenance::MaintenanceJob {
        name: "op_log_compact",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: Some(maintenance::IDLE_JOB_GRACE),
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_compact
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = compact_write_pool.clone();
            let mat = materializer_for_compact.clone();
            Box::pin(async move { maintenance::op_log_compact(&pool, &mat).await })
        }),
    }
}

/// Issue #157 sub-item G — periodic PRAGMA optimize. Boot runs none of its
/// own: `last_run: None` makes the daemon's first tick, a minute
/// after boot, the post-migration planner-stats refresh.
fn pragma_optimize_tick_job(pools: &db::DbPools) -> maintenance::MaintenanceJob {
    let optimize_write_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "pragma_optimize_tick",
        interval: std::time::Duration::from_secs(4 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let pool = optimize_write_pool.clone();
            Box::pin(async move { maintenance::pragma_optimize(&pool).await })
        }),
    }
}

/// The daily vault snapshot: each hour, a snapshot if the local day
/// has none yet and none was tried, so the first one is taken a tick after the
/// day's first launch and a session left open over midnight still gets the
/// next day's.
fn daily_snapshot_job(
    db_path: &std::path::Path,
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let db_path = db_path.to_path_buf();
    let pool = pools.write.clone();
    let materializer = materializer.clone();
    let last_attempt_day = Arc::new(std::sync::atomic::AtomicI32::new(0));
    maintenance::MaintenanceJob {
        name: "daily_snapshot",
        interval: std::time::Duration::from_secs(3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let db_path = db_path.clone();
            let pool = pool.clone();
            let materializer = materializer.clone();
            let last_attempt_day = last_attempt_day.clone();
            Box::pin(async move {
                db::daily_snapshot::save_engines_and_snapshot(
                    &db_path,
                    &pool,
                    &materializer,
                    &last_attempt_day,
                )
                .await;
                Ok(())
            })
        }),
    }
}

/// Issue #157 sub-item F — enqueue
/// `CleanupOrphanedAttachments` every 24 h.
fn cleanup_orphaned_attachments_tick_job(
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let materializer_for_cleanup = materializer.clone();
    maintenance::MaintenanceJob {
        name: "cleanup_orphaned_attachments_tick",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = materializer_for_cleanup.clone();
            Box::pin(async move { maintenance::enqueue_cleanup_orphaned_attachments(&mat).await })
        }),
    }
}

/// Issue #157 sub-item J — enqueue `FtsOptimize` every
/// 24 h, gated on `fts_edits_since_optimize > 0`.
fn fts_idle_optimize_job(materializer: &materializer::Materializer) -> maintenance::MaintenanceJob {
    let materializer_for_fts = materializer.clone();
    let materializer_for_fts_predicate = materializer.clone();
    maintenance::MaintenanceJob {
        name: "fts_idle_optimize",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(move || {
            materializer_for_fts_predicate
                .metrics()
                .fts_edits_since_optimize
                .load(std::sync::atomic::Ordering::Acquire)
                > 0
        }),
        run: Box::new(move || {
            let mat = materializer_for_fts.clone();
            Box::pin(async move { maintenance::enqueue_fts_idle_optimize(&mat).await })
        }),
    }
}

/// Issue #157 sub-item E — periodic tombstone purge
/// (24 h cadence, idle predicate, 90-day retention).
fn tombstone_purge_job(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let lifecycle_for_tombstone = lifecycle.clone();
    let tombstone_write_pool = pools.write.clone();
    let tombstone_device_id = device_id.to_owned();
    let tombstone_materializer = materializer.clone();
    maintenance::MaintenanceJob {
        name: "tombstone_purge",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: Some(maintenance::IDLE_JOB_GRACE),
        skipped_since: None,
        predicate: Box::new(move || {
            !lifecycle_for_tombstone
                .is_foreground
                .load(std::sync::atomic::Ordering::Acquire)
        }),
        run: Box::new(move || {
            let pool = tombstone_write_pool.clone();
            let device_id = tombstone_device_id.clone();
            let mat = tombstone_materializer.clone();
            Box::pin(async move { maintenance::tombstone_purge(&pool, &device_id, &mat).await })
        }),
    }
}

/// The vault-wide `page_id` / `space_id` re-derivation (`RebuildPageIds`):
/// the daemon's first tick, about a minute after boot, then daily.
/// Local writes derive both in their own transaction, and every purge and
/// every non-empty inbound sync enqueues this task itself, so what is left
/// for a backstop is a fan-out lost to process death (an inbound sync's is
/// debounced in memory): it need not run in the boot burst, but it must run
/// every session.
fn page_ids_backstop_job(materializer: &materializer::Materializer) -> maintenance::MaintenanceJob {
    let materializer = materializer.clone();
    maintenance::MaintenanceJob {
        name: "page_ids_backstop",
        interval: std::time::Duration::from_secs(24 * 3600),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = materializer.clone();
            Box::pin(async move { maintenance::enqueue_rebuild_page_ids(&mat) })
        }),
    }
}

/// Issue #157 sub-item H — projected-agenda midnight
/// refresh (60 s outer tick + always-on predicate;
/// body gates on a local-day-number atomic so the
/// rebuild fires at most once per calendar day).
fn projected_agenda_midnight_job(
    materializer: &materializer::Materializer,
) -> maintenance::MaintenanceJob {
    let projected_agenda_materializer = materializer.clone();
    // Boot enqueues its own `RebuildProjectedAgendaCache`, so the first tick
    // waits for the next local day instead of rebuilding a second time.
    let projected_agenda_last_day = Arc::new(std::sync::atomic::AtomicI32::new(
        maintenance::local_day_number(),
    ));
    maintenance::MaintenanceJob {
        name: "projected_agenda_midnight",
        interval: std::time::Duration::from_secs(60),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let mat = projected_agenda_materializer.clone();
            let last_day = projected_agenda_last_day.clone();
            Box::pin(
                async move { maintenance::projected_agenda_midnight_tick(&mat, &last_day).await },
            )
        }),
    }
}

/// Due-today task reminders. Always-on predicate: unlike the
/// WAL and op-log jobs it must NOT gate on `is_foreground`, because a
/// minimised window is exactly when a reminder is useful.
fn reminders_tick_job(pools: &db::DbPools, app: tauri::AppHandle) -> maintenance::MaintenanceJob {
    let reminders_pool = pools.write.clone();
    maintenance::MaintenanceJob {
        name: "reminders_tick",
        interval: maintenance::tick_interval(),
        last_run: None,
        predicate_grace: None,
        skipped_since: None,
        predicate: Box::new(|| true),
        run: Box::new(move || {
            let pool = reminders_pool.clone();
            let app = app.clone();
            Box::pin(async move {
                let notify = commands::notifier::reminder_notifier(app);
                reminders::reminders_tick(&pool, &*notify).await
            })
        }),
    }
}

/// [`spawn_background_tasks`]'s maintenance-daemon job vector, in the order
/// the daemon ticks them.
fn build_maintenance_jobs(
    app: tauri::AppHandle,
    db_path: &std::path::Path,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> Vec<maintenance::MaintenanceJob> {
    vec![
        wal_checkpoint_truncate_job(lifecycle, pools),
        op_log_compact_job(lifecycle, pools, materializer),
        pragma_optimize_tick_job(pools),
        cleanup_orphaned_attachments_tick_job(materializer),
        fts_idle_optimize_job(materializer),
        tombstone_purge_job(lifecycle, pools, device_id, materializer),
        page_ids_backstop_job(materializer),
        projected_agenda_midnight_job(materializer),
        reminders_tick_job(pools, app),
        daily_snapshot_job(db_path, pools, materializer),
    ]
}

/// Boot-phase 8/9/10 — spawn the long-running background tasks: the
/// retry-queue + orphan-drafts sweepers, the maintenance daemon (its job
/// vector built here), and the periodic Loro-snapshot task.
///
/// Each task receives an `Arc<AtomicBool>` shutdown flag that is never set
/// — the flags exist only to keep the spawn signatures stable.
fn spawn_background_tasks(
    app: tauri::AppHandle,
    db_path: &std::path::Path,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) {
    // Spawn the retry-queue sweeper so any per-block tasks
    // persisted by a previous session (or accumulated during this
    // one) get drained on a 60-second cadence. The sweeper uses
    // its own shutdown flag; it dies when this flag is set and
    // re-enqueues rows that have reached their `next_attempt_at`.
    // The flag is never set (no exit handler signals it), so
    // the sweeper observes a constant `false`; it remains a
    // parameter only to keep the spawn signature stable.
    let retry_shutdown = Arc::new(AtomicBool::new(false));
    materializer::retry_queue::spawn_sweeper(
        pools.read.clone(),
        pools.write.clone(),
        materializer.clone(),
        retry_shutdown,
    );

    // Spawn the orphan-drafts sweeper. Drafts whose
    // Parent block has been *soft-deleted* survive the FK
    // (which references the row, not its `deleted_at` column),
    // so without this periodic sweep they would accumulate and
    // surface as phantom drafts in the UI on next boot. The
    // task runs once at boot and then every hour for the
    // process lifetime; cancellation is via the managed
    // shutdown flag, mirroring the retry-queue sweeper above.
    // Flag never set; sweeper observes constant `false`.
    let orphan_drafts_shutdown = Arc::new(AtomicBool::new(false));
    agaric_engine::draft::spawn_orphan_drafts_sweeper(
        pools.write.clone(),
        agaric_engine::draft::ORPHAN_DRAFTS_SWEEP_INTERVAL,
        orphan_drafts_shutdown,
        // `draft` is tauri-free, so the app injects Tauri's
        // runtime spawner (mirrors `agaric_engine::loro::snapshot::spawn_periodic_compaction`).
        |fut| {
            tauri::async_runtime::spawn(fut);
        },
    );

    // One `blocks:changed` per burst of local commits, after their
    // background rebuilds.
    change_feed::spawn(&app, pools.read.clone(), materializer.clone());
    commands::pages::emit_left_out_values(&app, materializer);

    // MaintenanceDaemon, wired with its full job
    // vector (wal_checkpoint_truncate, op_log_compact,
    // pragma_optimize_tick, cleanup_orphaned_attachments_tick,
    // fts_idle_optimize, tombstone_purge,
    // page_ids_backstop, projected_agenda_midnight, reminders_tick,
    // daily_snapshot). New jobs are added by extending
    // this vector without re-wiring the daemon.
    //
    // `wal_checkpoint_truncate_job` illustrates the
    // canonical predicate pattern.
    //
    // The predicate gates on the lifecycle.is_foreground flag —
    // the TRUNCATE checkpoint may briefly block other writers
    // while it compacts the WAL, and the cost is invisible when
    // the app is backgrounded but a noticeable pause if it
    // fires while the user is actively editing. Conservative
    // default: only run while NOT in the foreground. (The
    // PRAGMA itself also returns `busy != 0` when a concurrent
    // writer holds the WAL, so the gating is double-belted.)
    let maintenance_shutdown = Arc::new(AtomicBool::new(false));
    let jobs = build_maintenance_jobs(app, db_path, pools, device_id, materializer, lifecycle);
    // Flag never set; daemon observes constant `false`.
    maintenance::spawn_daemon(jobs, maintenance_shutdown);

    // The engines' delta rows are folded into snapshots once they reach the
    // compaction threshold, and the apply cursor follows the index work.
    // Cancellation is via the managed flag, mirroring the sweepers
    // above.
    // Flag never set; the task observes constant `false`.
    let snapshot_shutdown = Arc::new(AtomicBool::new(false));
    agaric_engine::loro::snapshot::spawn_periodic_compaction(
        pools.write.clone(),
        snapshot_shutdown,
        agaric_engine::loro::snapshot::COMPACTION_CHECK_INTERVAL_SECS,
        materializer.clone(),
        // `agaric-engine` stays tauri-free: the app injects the
        // Tauri async runtime as the executor here.
        |fut| {
            tauri::async_runtime::spawn(fut);
        },
    );
}

/// Boot-phase 12 — move every still-owned shared piece into Tauri managed
/// state and install the window-focus → lifecycle listener.
///
/// This consumes `pools`, `device_id`, `materializer`, and
/// `scheduler` by value: it is the single point where the originals are
/// moved, which is why every prior phase took them by reference (cloning the
/// cheap `Arc`s it needed). The returned `cancel_flag` is shared with the
/// `SyncDaemon` spawned immediately afterwards.
fn register_managed_state<R: tauri::Runtime>(
    app: &tauri::App<R>,
    pools: db::DbPools,
    device_id: String,
    materializer: materializer::Materializer,
    scheduler: Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> Arc<AtomicBool> {
    use agaric_sync::device::DeviceId;
    use db::{ReadPool, WriteCtx, WritePool};
    use tauri::Manager;

    // Assemble the bundled write-path context BEFORE the originals
    // are moved into the standalone managed states. Every field is a cheap
    // `Arc`-backed clone (`SqlitePool`, `Materializer`) or a small `String`
    // clone (`DeviceId`), so `WriteCtx` and the standalone `WritePool` /
    // `DeviceId` / `Materializer` states share the same underlying handles.
    // The standalone states are kept for the read-only / partial-triple
    // consumers (`get_device_id`, `sync_cmds`, `link_metadata`, …).
    let device_id = DeviceId::new(device_id);
    let write_ctx = WriteCtx::new(pools.write.clone(), device_id.clone(), materializer.clone());
    #[cfg(mobile)]
    let (pool_for_suspend, materializer_for_suspend) = (pools.write.clone(), materializer.clone());

    // Store all in Tauri managed state
    app.manage(WritePool(pools.write));
    app.manage(ReadPool(pools.read));
    app.manage(write_ctx);
    // -A — extension-state guard registry for
    // in-flight search IPCs. See `cancellation.rs`.
    app.manage(agaric_store::cancellation::CancellationRegistry::new());
    app.manage(device_id);
    app.manage(materializer);

    // Sync state
    app.manage(commands::PairingState(std::sync::Mutex::new(None)));
    app.manage(scheduler);

    // Sync cancel flag — registered before daemon spawns so
    // cancel_sync can always resolve managed state.
    let cancel_flag = Arc::new(AtomicBool::new(false));
    app.manage(SyncCancelFlag(cancel_flag.clone()));

    // Install a window-event listener that flips `is_foreground` on
    // genuine background transitions.
    //
    // `WindowEvent::Focused(false)` fires both on mere focus-loss
    // (the app is still on-screen — another window is on top) and as a
    // side effect of a real minimize/hide. We must NOT treat plain
    // focus-loss as backgrounded, or maintenance jobs gated on
    // `!is_foreground` would fire while the user is still looking at the
    // window. So on focus-loss
    // we query the window (`is_visible()` / `is_minimized()`) and let
    // the pure `agaric_sync::foreground::derive_app_state` decide the regime. The
    // mobile-only `Suspended` / `Resumed` events are unambiguous OS
    // background/foreground transitions and are mapped directly.
    match app.get_webview_window("main") {
        Some(window) => {
            let lifecycle_for_listener = lifecycle.clone();
            let window_for_query = window.clone();
            window.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(focused) => {
                    // Query live window state so a minimize/hide that
                    // arrives as `Focused(false)` is distinguished from a
                    // mere focus change. `is_visible` / `is_minimized`
                    // can fail on some platforms; default to the
                    // focus-implies-foreground reading on error.
                    //
                    // On Linux/GTK the `focus-out` and
                    // `window-state-event` (ICONIFIED) signals have no
                    // guaranteed relative order, so a minimize MAY briefly
                    // read `minimized=false` here and be classified as
                    // foreground. This is benign and self-correcting: the
                    // only effect is that backgrounded-only maintenance does
                    // not engage for that transient window (the conservative
                    // direction — we never falsely background while the user
                    // is looking), and the next window event reclassifies.
                    // Mobile backgrounding does not rely on this path — it
                    // uses the unambiguous `Suspended` event below.
                    let visible = window_for_query.is_visible().unwrap_or(true);
                    let minimized = window_for_query.is_minimized().unwrap_or(false);
                    let state = agaric_sync::foreground::derive_app_state(
                        agaric_sync::foreground::WindowStateFlags {
                            focused: *focused,
                            visible,
                            minimized,
                            os_suspended: false,
                        },
                    );
                    tracing::info!(
                        focused = *focused,
                        visible,
                        minimized,
                        ?state,
                        "window focus changed — derived app lifecycle state"
                    );
                    lifecycle_for_listener.apply_state(state);
                }
                #[cfg(mobile)]
                tauri::WindowEvent::Suspended => on_app_suspended(
                    &lifecycle_for_listener,
                    pool_for_suspend.clone(),
                    materializer_for_suspend.clone(),
                ),
                #[cfg(mobile)]
                tauri::WindowEvent::Resumed => {
                    tracing::info!("app resumed by OS — foregrounding");
                    #[cfg(target_os = "android")]
                    agaric_sync::sync_daemon::app_resumed();
                    lifecycle_for_listener.mark_foreground();
                }
                _ => {}
            });
        }
        _ => {
            tracing::warn!(
                "main webview window not available at setup; app-lifecycle hooks inactive"
            );
        }
    }

    cancel_flag
}

/// A mobile OS moved the app to the background, and may freeze or kill it
/// without another word.
#[cfg(mobile)]
fn on_app_suspended(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
) {
    tracing::info!("app suspended by OS — backgrounding");
    lifecycle.mark_backgrounded();
    // Here and not on the daemon's tick: Android freezes a suspended process
    // before the tick comes round.
    #[cfg(target_os = "android")]
    agaric_sync::sync_daemon::app_suspended();
    drop(spawn_save_on_suspend(pool, materializer));
}

/// A mobile OS freezes a suspended app, often before the periodic tick, so
/// suspend compacts when due and moves the apply cursor. Every
/// engine write is durable without it.
#[cfg(any(mobile, test))]
fn spawn_save_on_suspend(
    pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let saved = agaric_engine::loro::snapshot::compact_when_due(&pool, &materializer).await;
        tracing::info!(saved, "loro: compaction check on suspend");
    })
}

/// Inputs the [`SyncDaemon`](agaric_sync::sync_daemon::SyncDaemon) needs, gathered into a
/// struct so [`wire_sync_daemon`] stays under the `too_many_arguments` ceiling.
///
/// Every field is a cheap `Arc`-backed clone taken from the still-live
/// originals BEFORE they are moved into managed state — the struct makes that
/// clone-before-move contract explicit instead of a loose run of `let … =
/// x.clone();` lines preceding a block of `app.manage(...)` calls.
struct SyncDaemonWiring {
    pool: sqlx::SqlitePool,
    device_id: String,
    materializer: materializer::Materializer,
    scheduler: Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    endpoint_secret: agaric_sync::transport::SecretKey,
    sink: Arc<dyn agaric_sync::sync_events::SyncEventSink>,
    app_handle: tauri::AppHandle,
    lifecycle: agaric_sync::foreground::LifecycleHooks,
    cancel_flag: Arc<AtomicBool>,
}

/// Hostnames that every device reports, and so identify none of them (#4298
/// review).
///
/// Compared against the hostname case-folded and with a trailing
/// `.localdomain` removed, so `LOCALHOST` and `localhost.localdomain` are the
/// same non-name as `localhost`.
///
/// - `localhost` is what **stock Android** reports. Verified by booting the
///   `android-34` emulator system image: `uname -a` reads
///   `Linux localhost 6.1.23-android14-4-…`, and `uname -n` is exactly the
///   value `tauri_plugin_os::hostname()` returns — it calls
///   `gethostname::gethostname()`, which on every unix is
///   `rustix::system::uname().nodename()`. Android's user-facing device name
///   lives in `Settings.Global.device_name` instead, which this API cannot
///   reach. `localhost` is also the stock value on a Linux box whose hostname
///   was never set.
/// - `(none)` is the Linux kernel's own compiled-in default and what stands on
///   any boot where userspace never overwrites it. The Android 14 GKI kernel
///   shipped in that image is built with `CONFIG_DEFAULT_HOSTNAME="(none)"`
///   (read from the kernel's embedded `IKCFG_ST` config blob).
const NON_IDENTIFYING_HOSTNAMES: [&str; 2] = ["localhost", "(none)"];

/// The OS hostname, if it actually names *this particular* device.
///
/// # Why a non-name must become *no* name rather than a name
///
/// `device_name` is a display precedence — the user's override, then the name
/// the peer advertised, then the peer's truncated id — and each level only
/// gets its turn when the one above it is absent. A hostname that every device
/// shares is therefore worse than none: it occupies the middle level on every
/// Android peer at once, so a device list holding two phones renders two rows
/// both reading `localhost`, where before #4298 it rendered two distinct hex
/// ids. Returning `None` here keeps the truncated id — the one field on the
/// row that is unique per device — as what the user reads, which is exactly
/// what the user would see without a name, so the feature can only ever add information.
///
/// Filtering at the boot refresh rather than at the display keeps the useless
/// value out of the system entirely: it is never stored in `app_settings`,
/// never put on the wire, and never persisted into a peer's
/// `remote_device_name` on the far side — so no consumer, present or future,
/// has to know about it, and no peer is left holding a stale `localhost` that
/// a later fix would have to go back and clear.
///
/// The comparison is ASCII-case-insensitive because hostnames are
/// (RFC 1035 §2.3.3), and it strips one trailing `.localdomain` because that
/// is the suffix AOSP's historical `hostname localhost` / `domainname
/// localdomain` pairing produces and the stock value on several Linux
/// distributions. The suffix is stripped for the *comparison only* — a real
/// host that genuinely lives in that domain (`pixel-8.localdomain`) is
/// returned verbatim, because the part before the dot does name a device.
fn identifying_hostname(hostname: &str) -> Option<&str> {
    let trimmed = hostname.trim();
    if trimmed.is_empty() {
        return None;
    }
    let folded = trimmed.to_ascii_lowercase();
    let bare = folded
        .strip_suffix(".localdomain")
        .unwrap_or(folded.as_str());
    if NON_IDENTIFYING_HOSTNAMES.contains(&bare) {
        return None;
    }
    Some(trimmed)
}

/// Publish this device's own name — its OS hostname — into `app_settings`, so
/// the sync layer can advertise it to peers in `HeadExchange`.
///
/// # Why the app crate writes it and the sync crate reads it back off the pool
///
/// `tauri_plugin_os::hostname()` is the only cross-platform hostname source
/// this app has, and it lives behind a Tauri plugin. `agaric-sync` must not
/// gain a `tauri` dependency for one string, so the value travels through the
/// database the two already share — the same seam the pending-pairing marker
/// uses (`peer_refs::set_local_device_name` / `get_local_device_name`).
///
/// # Why every boot, and why best-effort
///
/// A hostname is user-editable and does change; pinning it at first run would
/// leave every renamed device advertising a stale name with nothing to ever
/// correct it. Re-reading it each launch costs one UPSERT and makes a rename
/// propagate on the next sync.
///
/// It is spawned rather than awaited, and swallows its failure: the name is a
/// display nicety, not a precondition for syncing. Losing the race with the
/// first outbound session — the daemon spawns immediately after this — costs
/// that one session's advertisement, and the peer keeps whatever name it
/// already had until the next dial. Blocking boot on it would be the wrong
/// trade in the other direction.
///
/// # Why a hostname can be rejected outright
///
/// A hostname that names no particular device — empty, or one of
/// [`NON_IDENTIFYING_HOSTNAMES`] — is written as nothing at all, and
/// [`identifying_hostname`] is what decides. Stock Android reports `localhost`
/// for every device, so storing it would make this feature *remove*
/// information from a device list holding two phones rather than add it. With
/// nothing stored, `get_local_device_name` returns `None`, no name reaches the
/// wire, and every consumer falls through to the peer's truncated id — the
/// behaviour that shipped before #4298.
fn spawn_local_device_name_refresh(pool: sqlx::SqlitePool) {
    tauri::async_runtime::spawn(async move {
        let raw = tauri_plugin_os::hostname();
        let Some(hostname) = identifying_hostname(&raw) else {
            tracing::debug!(
                "the OS reported no device-identifying hostname; advertising no device name (#4298)"
            );
            return;
        };
        match agaric_store::peer_refs::set_local_device_name(&pool, hostname).await {
            Ok(()) => tracing::debug!(
                // A hostname frequently embeds a real name (a person's given
                // name, a work laptop's asset tag); this codebase otherwise
                // logs discriminants and ids, not payloads, so log the
                // length only — enough to tell whether an unusually
                // long/short name is being clamped downstream, without
                // writing the name itself into the log.
                device_name_len = hostname.chars().count(),
                "published this device's own name for peers to display (#4298)"
            ),
            Err(e) => tracing::warn!(
                error = %e,
                "could not publish this device's own name; peers will keep rendering \
                 this device by whatever name they already have (#4298)"
            ),
        }
    });
}

/// The hooks the sync daemon gates its periodic round on. A computer syncs
/// while the window is hidden or minimised, as *Keep running* promises; a phone
/// stops in the background, where its connections die.
fn sync_daemon_lifecycle(
    app: agaric_sync::foreground::LifecycleHooks,
) -> agaric_sync::foreground::LifecycleHooks {
    if cfg!(desktop) {
        app.never_backgrounded()
    } else {
        app
    }
}

/// Boot-phase 13 — install the rustls CryptoProvider and spawn the
/// [`SyncDaemon`](agaric_sync::sync_daemon::SyncDaemon).
///
/// `start_if_peers_exist` keeps the daemon dormant until a device is
/// Paired; lifecycle threading short-circuits the resync tick while
/// a phone has the app in the background.
fn wire_sync_daemon(w: SyncDaemonWiring) {
    use tauri::Manager;

    // Install rustls CryptoProvider before any TLS usage (#sync)
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    // Spawn SyncDaemon
    //
    // Use `start_if_peers_exist` so the daemon enters
    // dormant mode when no peers are paired. mDNS announce/browse
    // and the QUIC endpoint are deferred until the user pairs a
    // device. The dormant waiter wakes on `scheduler.notify_change`
    // (called by `confirm_pairing`) and on a periodic poll.
    //
    // `_with_lifecycle` threads the foreground flag +
    // wake notify into the daemon loop so its periodic resync
    // tick short-circuits while a phone has the app in the background.
    tauri::async_runtime::spawn(async move {
        // Read once, here, so the setting takes effect at the next app
        // launch — the endpoint binds exactly once per daemon. A read failure
        // keeps the LAN-only default rather than stopping sync.
        let internet_relay = match commands::get_sync_relay_settings_inner(&w.pool).await {
            Ok(settings) => settings.enabled,
            Err(e) => {
                tracing::warn!(error = %e, "reading the sync relay setting failed; staying LAN-only");
                false
            }
        };
        match agaric_sync::sync_daemon::SyncDaemon::start_if_peers_exist_with_lifecycle(
            agaric_sync::sync_daemon::SyncDaemonContext {
                pool: w.pool,
                device_id: w.device_id,
                // Erase the concrete coordinator
                // to `Arc<dyn ApplyHost>` at the app→sync boundary so the daemon
                // context never names `Materializer`.
                materializer: Arc::new(w.materializer),
                scheduler: w.scheduler,
                endpoint_secret: w.endpoint_secret,
                event_sink: w.sink,
                cancel: w.cancel_flag,
                lifecycle: sync_daemon_lifecycle(w.lifecycle),
                internet_relay,
            },
        )
        .await
        {
            Ok(daemon) => {
                tracing::info!("SyncDaemon started successfully");
                w.app_handle.manage(daemon);
            }
            Err(e) => tracing::error!(error = %e, "Failed to start SyncDaemon"),
        }
    });
}

/// The pools, materializer and device_id clones the MCP server needs,
/// gathered into a struct so [`wire_mcp_server`] stays under the
/// `too_many_arguments` ceiling. Reads use the reader pool; writes, and
/// `journal_for_date`'s create, use the writer pool. Every field is a cheap
/// `Arc`-backed clone taken before the originals move into managed state.
struct McpServerWiring {
    read_pool: sqlx::SqlitePool,
    write_pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
    device_id: String,
    lifecycle: Arc<mcp::McpLifecycle>,
    activity_ring: mcp::activity::McpActivityRing,
}

/// The managed state the Settings panels read beside the daemons'.
/// [`manage_settings_state`] hands back the pieces boot's daemons share.
pub(crate) struct SettingsState {
    mcp_lifecycle: Arc<mcp::McpLifecycle>,
    mcp_activity_ring: mcp::activity::McpActivityRing,
    mirror: mirror::MirrorState,
}

/// Manage the Settings panels' state, for boot and `HeadlessApp` alike, so a
/// state boot gains is one the headless bridge manages too.
///
/// - `McpLifecycle`: `get_mcp_status`, `mcp_disconnect_all` and
///   `mcp_set_enabled` observe its connection counter and fire its
///   disconnect signal.
/// - `McpToggleGate` serialises rapid `mcp_set_enabled` toggles so the marker
///   write and the spawn cannot interleave.
/// - `McpActivityRing`: one ring, so `get_mcp_recent_activity` reads
///   what the serve task writes, kept across enable/disable cycles.
/// - `MirrorState`: the Markdown mirror's commands.
/// - `MdnsStatusState` and `BindExposureStatusState`: managed
///   before the sync daemon spawns, or its first emission lands nowhere and
///   `get_mdns_status` / `get_bind_exposure_status` report a clean device
///   that isn't.
pub(crate) fn manage_settings_state<R: tauri::Runtime>(
    app: &tauri::App<R>,
    app_data_dir: &std::path::Path,
) -> SettingsState {
    use tauri::Manager;

    let state = SettingsState {
        mcp_lifecycle: Arc::new(mcp::McpLifecycle::new()),
        mcp_activity_ring: mcp::activity::McpActivityRing::new(),
        mirror: mirror::MirrorState::new(app_data_dir.to_path_buf()),
    };
    app.manage(state.mcp_lifecycle.clone());
    app.manage(commands::McpToggleGate::new());
    app.manage(state.mcp_activity_ring.clone());
    app.manage(state.mirror.clone());
    app.manage(agaric_sync::sync_events::MdnsStatusState(
        std::sync::Mutex::default(),
    ));
    app.manage(agaric_sync::sync_events::BindExposureStatusState(
        std::sync::Mutex::default(),
    ));
    state
}

/// Boot-phase 14 — spawn the MCP server over the lifecycle and activity ring
/// [`manage_settings_state`] manages.
///
/// The server is opt-in via its marker file; absent the marker the spawn
/// helper logs and returns immediately.
fn wire_mcp_server<R: tauri::Runtime>(
    app: &tauri::App<R>,
    app_data_dir: &std::path::Path,
    w: McpServerWiring,
) {
    // Access that was on under either legacy socket stays on.
    if let Err(e) = mcp::adopt_legacy_markers(app_data_dir) {
        tracing::error!(target: "mcp", error = %e, "could not adopt the legacy MCP markers");
    }
    // When the marker is absent, `spawn_mcp_task` logs and returns
    // immediately. When present, it binds the default socket and spawns the
    // serve loop. A second Agaric instance detects the existing socket and
    // logs a warning without crashing.
    mcp::spawn_mcp_task(
        app_data_dir,
        app.handle().clone(),
        w.read_pool,
        w.write_pool,
        w.materializer,
        w.device_id,
        w.activity_ring.0.clone(),
        Some((*w.lifecycle).clone()),
    );
}

/// Extract the human-readable payload + source location from a
/// [`std::panic::PanicHookInfo`].
///
/// Factored out of the panic hook so the (otherwise untestable) hook's
/// message-extraction logic can be unit-tested directly. Mirrors the
/// std default hook's payload handling: `&str` and `String` payloads are
/// rendered verbatim, anything else degrades to a fixed sentinel.
fn panic_payload_and_location(info: &std::panic::PanicHookInfo<'_>) -> (String, String) {
    let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".to_string()
    };
    let location = info
        .location()
        .map_or_default(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()));
    (payload, location)
}

/// Format the complete, abort-safe panic report written synchronously
/// to stderr from the panic hook.
///
/// Under the release profile's `panic = "abort"` (see `Cargo.toml`), the
/// process aborts the instant the panic hook returns, so the
/// `tracing_appender::non_blocking` worker thread never gets a chance to
/// flush the file-side `PANIC` line. This helper builds a string that the
/// hook prints with a single synchronous `eprintln!` — no background thread,
/// no buffering — so the payload, location, and backtrace survive an abort
/// and end up in any captured stderr (the copy bug reports harvest).
///
/// Pure (no I/O) so it can be unit-tested without provoking a real panic.
fn format_panic_report(payload: &str, location: &str, backtrace: &str) -> String {
    let location = if location.is_empty() {
        "<unknown location>"
    } else {
        location
    };
    format!("PANIC at {location}: {payload}\nstack backtrace:\n{backtrace}")
}

/// Whether a boot-fatal exit goes without its BLOCKING native
/// dialog, which it shows itself because the webview may not exist yet.
///
/// True, with no window, from the test binary, and on headless hosts (CI /
/// `AGARIC_HEADLESS`, or — on Linux — no `DISPLAY`/`WAYLAND_DISPLAY`), so unit
/// tests and CI never block on an un-dismissable window with no display to
/// render it. True on Android/iOS too: `rfd` has no backend there, so
/// mobile logs the error and relies on the platform to surface the crash.
fn fatal_dialog_suppressed(title: &str) -> bool {
    if cfg!(test) {
        return true;
    }
    if cfg!(mobile) {
        tracing::error!(dialog_title = %title, "fatal error (mobile: platform surfaces it, no native dialog)");
        return true;
    }
    // On Linux a GTK dialog needs a display server; treat its absence as
    // headless so we don't hang/fail trying to open one. Other platforms
    // always have a windowing system available to a running GUI app.
    let no_display = cfg!(target_os = "linux")
        && std::env::var_os("DISPLAY").is_none()
        && std::env::var_os("WAYLAND_DISPLAY").is_none();
    // `CI` is set by every major CI provider; `AGARIC_HEADLESS` is our
    // explicit manual override for automated / no-GUI runs.
    let headless = std::env::var_os("CI").is_some()
        || std::env::var_os("AGARIC_HEADLESS").is_some()
        || no_display;
    if headless {
        tracing::warn!(dialog_title = %title, "headless host: skipping fatal-error dialog");
    }
    headless
}

/// The boot-fatal dialog of a failed Tauri build (`.build(...)`) in [`run`] and
/// of a snap launch that could not start ([`snap_single_instance`]): the error
/// and an OK button. Best-effort: it ignores the dialog result.
fn show_fatal_error_dialog(title: &str, body: &str) {
    if fatal_dialog_suppressed(title) {
        return;
    }
    #[cfg(desktop)]
    {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title(title)
            .set_description(body)
            .set_buttons(rfd::MessageButtons::Ok)
            .show();
    }
    #[cfg(mobile)]
    let _ = body;
}

/// The title of the dialog a failed [`boot`] shows.
const BOOT_FAILURE_TITLE: &str = "Agaric failed to start";

/// Where a failed [`boot`] sends the user: where the backups are, how
/// to open one, and what not to do with one on a paired device.
#[cfg(desktop)]
const BOOT_RECOVERY_DOCS_URL: &str = "https://github.com/jfolcini/agaric/blob/main/docs/TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open";

/// [`setup_app`]'s dialog for a failed [`boot`]: [`boot_failure_dialog_body`],
/// with *Open data folder* and *Copy details* beside *Close*. An action
/// brings the dialog back, so the user can take both, and paste the details
/// while Agaric still owns the clipboard, which on Linux empties when the
/// process exits. Desktop only: mobile has no dialog to put them on, nor a file
/// manager to open.
fn show_boot_failure_dialog(app: &tauri::App, error: &dyn std::fmt::Display) {
    if fatal_dialog_suppressed(BOOT_FAILURE_TITLE) {
        return;
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        // `None` when the folder cannot be resolved (a broken `AGARIC_DATA_DIR`
        // override, say): no folder to open, so no button for it.
        let data_dir = crate::app_paths::resolve_app_data_dir(app).ok();
        let copies = data_dir
            .as_ref()
            .and_then(|dir| db::vault_copy_names(&dir.join(db::VAULT_DB_FILE)).ok());
        let body = boot_failure_dialog_body(error, copies.as_deref());
        #[cfg(target_os = "linux")]
        let mut ask = gtk_boot_failure_dialog(app, &body, data_dir.is_some());
        #[cfg(not(target_os = "linux"))]
        let mut ask = rfd_boot_failure_dialog(&body, data_dir.is_some());
        while let Some(action) = ask() {
            match action {
                BootFailureAction::OpenDataFolder => {
                    if let Some(dir) = &data_dir
                        && let Err(e) = tauri_plugin_opener::open_path(dir, None::<&str>)
                    {
                        tracing::warn!(error = %e, "boot-failure dialog: could not open the data folder");
                    }
                }
                BootFailureAction::CopyDetails => {
                    if let Err(e) = app.clipboard().write_text(boot_failure_details(error)) {
                        tracing::warn!(error = %e, "boot-failure dialog: could not copy the details");
                    }
                }
            }
        }
    }
    #[cfg(mobile)]
    let _ = (app, error);
}

/// A button of the boot-failure dialog other than *Close*.
#[cfg(desktop)]
#[derive(Clone, Copy)]
enum BootFailureAction {
    OpenDataFolder,
    CopyDetails,
}

#[cfg(desktop)]
const OPEN_DATA_FOLDER: &str = "Open data folder";
#[cfg(desktop)]
const COPY_DETAILS: &str = "Copy details";
#[cfg(desktop)]
const CLOSE: &str = "Close";

/// The boot-failure dialog on Linux: each call of the returned closure runs it
/// until a button is pressed, and yields that action, or `None` on *Close*.
///
/// GTK's own dialog, run on this thread, not `rfd`'s: `rfd` runs a GTK dialog
/// on a thread of its own, which waits for the main context that tao's event
/// loop holds for as long as it runs, setup included, so the dialog never
/// showed and the process hung. The main window goes out of sight first, since
/// the dialog's loop would otherwise draw it behind, with no backend.
#[cfg(target_os = "linux")]
fn gtk_boot_failure_dialog(
    app: &tauri::App,
    body: &str,
    can_open: bool,
) -> impl FnMut() -> Option<BootFailureAction> {
    use gtk::prelude::*;
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main")
        && let Err(e) = window.hide()
    {
        tracing::warn!(error = %e, "boot-failure dialog: could not hide the main window");
    }
    let dialog = gtk::MessageDialog::new(
        None::<&gtk::Window>,
        gtk::DialogFlags::MODAL,
        gtk::MessageType::Error,
        gtk::ButtonsType::None,
        BOOT_FAILURE_TITLE,
    );
    dialog.set_title(BOOT_FAILURE_TITLE);
    dialog.set_secondary_text(Some(body));
    if can_open {
        dialog.add_button(OPEN_DATA_FOLDER, gtk::ResponseType::Other(0));
    }
    dialog.add_button(COPY_DETAILS, gtk::ResponseType::Other(1));
    dialog.add_button(CLOSE, gtk::ResponseType::Close);
    move || match dialog.run() {
        gtk::ResponseType::Other(0) => Some(BootFailureAction::OpenDataFolder),
        gtk::ResponseType::Other(1) => Some(BootFailureAction::CopyDetails),
        _ => {
            dialog.hide();
            None
        }
    }
}

/// The boot-failure dialog on macOS and Windows, as [`gtk_boot_failure_dialog`]
/// on Linux.
#[cfg(desktop)]
#[cfg_attr(
    target_os = "linux",
    expect(dead_code, reason = "built on Linux too, so clippy checks it there")
)]
fn rfd_boot_failure_dialog(
    body: &str,
    can_open: bool,
) -> impl FnMut() -> Option<BootFailureAction> + '_ {
    move || {
        let buttons = if can_open {
            rfd::MessageButtons::YesNoCancelCustom(
                OPEN_DATA_FOLDER.into(),
                COPY_DETAILS.into(),
                CLOSE.into(),
            )
        } else {
            rfd::MessageButtons::OkCancelCustom(COPY_DETAILS.into(), CLOSE.into())
        };
        let rfd::MessageDialogResult::Custom(label) = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title(BOOT_FAILURE_TITLE)
            .set_description(body)
            .set_buttons(buttons)
            .show()
        else {
            return None;
        };
        match label.as_str() {
            OPEN_DATA_FOLDER => Some(BootFailureAction::OpenDataFolder),
            COPY_DETAILS => Some(BootFailureAction::CopyDetails),
            _ => None,
        }
    }
}

/// Install a custom panic hook so panics are captured in the log file
/// AND survive `panic = "abort"` (release profile, Cargo.toml).
fn install_panic_hook() {
    // Two abort-safety problems the previous hook had:
    //   1. The file sink is `tracing_appender::non_blocking` — `tracing::error!`
    //      only enqueues the PANIC line onto a background worker thread that
    //      flushes on `WorkerGuard` drop. Under `abort` the process dies the
    //      instant this hook returns, so the buffered file-side PANIC line —
    //      the copy bug reports harvest — was plausibly never written.
    //   2. `set_hook` replaced the std default hook outright, so no backtrace
    //      was captured anywhere.
    //
    // Fix: (a) write the payload/location + a force-captured backtrace
    // synchronously to stderr via `eprintln!` (no worker thread, abort-safe);
    // (b) still emit the structured `tracing::error!` event for the file/JSON
    // sink on the normal (unwind / non-abort) path; (c) chain the already
    // installed hook so the std default backtrace behaviour is preserved.
    // Normal (non-panic) logging is untouched.
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let (payload, location) = panic_payload_and_location(info);
        let backtrace = std::backtrace::Backtrace::force_capture();

        // Synchronous, abort-safe write: this reaches captured stderr even
        // when the non-blocking file worker never gets to flush.
        eprintln!(
            "{}",
            format_panic_report(&payload, &location, &backtrace.to_string())
        );

        // Structured event for the JSON file sink (delivered on the normal
        // unwind path; best-effort under abort, but the eprintln! above is
        // the durable copy).
        tracing::error!(target: "agaric", panic = %payload, location = %location, "PANIC");

        // Preserve the std default hook's behaviour (e.g. its own backtrace
        // formatting / future changes) by chaining to whatever was installed
        // before us.
        previous_hook(info);
    }));
}

/// A second launch's hand-off, from `tauri-plugin-single-instance` or, in a
/// snap, [`snap_single_instance`]: bring the window forward and route an
/// `agaric://` argument. Either may call off the main thread, and
/// `handle_cli_arguments` emits, so the work runs on the main thread
/// (`crate::main_thread`).
#[cfg(desktop)]
fn focus_and_forward_launch(app: &tauri::AppHandle, args: Vec<String>) {
    use tauri_plugin_deep_link::DeepLinkExt;
    let handle = app.clone();
    main_thread::run(app, move || {
        tray::show_window(&handle);
        // The deep-link plugin keeps a lone argument in one of
        // `tauri.conf.json`'s schemes (`agaric`) and ignores anything else.
        handle.deep_link().handle_cli_arguments(args.into_iter());
    });
}

/// [`run`]'s plugin registration, in the order upstream requires:
/// `tauri-plugin-single-instance` first, then the cross-platform set, then the
/// desktop-only plugins.
// Only the `#[cfg(desktop)]` registration reads the flag.
#[cfg_attr(mobile, allow(unused_variables))]
fn build_tauri_builder(single_instance_plugin: bool) -> tauri::Builder<tauri::Wry> {
    let mut tauri_builder = tauri::Builder::default();

    // Tauri-plugin-single-instance MUST be the first plugin
    // registered (per upstream docs) so the second-instance probe runs
    // before any other plugin's setup hook touches the file system / DB.
    // The callback fires in the *original* (still-running) instance with
    // the second instance's argv + cwd; we focus the existing window and
    // let the second process exit cleanly.  This guards against two
    // SQLite pools racing on the same `notes.db` (see AGENTS.md
    // "Database").  Desktop-only — Android/iOS enforce single-instance
    // via the OS task model, so the plugin is gated behind `#[cfg(desktop)]`
    // (matching upstream's `desktop_only_plugin` posture). A snap leaves it
    // out (`single_instance_plugin` is false) for `snap_single_instance`.
    //
    // On Linux + Windows, OS deep-link activations spawn a
    // **new** Agaric process with the URL as a CLI argument; the
    // single-instance handler is the only place we can intercept those
    // args and forward them to the still-running primary instance.
    #[cfg(desktop)]
    if single_instance_plugin {
        tauri_builder =
            tauri_builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
                focus_and_forward_launch(app, args);
            }));
    }

    tauri_builder = tauri_builder
        // Cross-platform deep-link routing for `agaric://` URLs.
        // Required on desktop AND Android (Android OAuth via Custom-Tabs
        // + PKCE + App-Link callback is the unblocker). See
        // `src-tauri/src/deeplink/mod.rs` for the URL → typed-event
        // router; `register_deeplink_handlers` is wired from the setup
        // hook below.  No `#[cfg(desktop)]` gate on purpose.
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        // Cross-platform platform/version/arch/locale/hostname
        // API used by `commands::collect_bug_report_metadata`.  Works on
        // both desktop and mobile, so no cfg gate.
        .plugin(tauri_plugin_os::init())
        // Native OS notifications for due / scheduled tasks.
        // The `notify_task` command (commands::notifier::notify_task)
        // fires a notification through this plugin.  Cross-platform
        // (desktop + mobile), so no `#[cfg(desktop)]` gate.  Part of the
        // Tauri plugin coupled stack per AGENTS.md §"Coupled Dependency
        // Updates" — move in lockstep with the other tauri-plugin-* crates.
        .plugin(tauri_plugin_notification::init())
        // Read aloud's engine: Android's `TextToSpeech` plugin, and
        // the state the speech commands read on every build.
        .plugin(commands::speech::plugin())
        // Android's file save: the `MediaStore` plugin, and the state
        // `save_to_downloads` reads on every build.
        .plugin(commands::file_save::plugin())
        // Android's check for a newer release: the HTTPS plugin, and
        // the state the check command reads on every build.
        .plugin(commands::release_check::plugin());

    // Remember window size / position / monitor / maximized
    // state across launches.  Operates entirely Rust-side (no frontend
    // permission needed).  Desktop-only — Android/iOS handle window
    // state via the OS task lifecycle, so the plugin is gated behind
    // `#[cfg(desktop)]`.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_window_state::Builder::default().build());
    }

    // Closing hides the window while the tray icon stands.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tray::plugin());
    }
    #[cfg(target_os = "macos")]
    {
        tauri_builder = tauri_builder.menu(tray::app_menu);
    }

    // Register `tauri-plugin-global-shortcut` so the JS API can
    // bind / unbind the user-configured "quick capture" hotkey at runtime.
    // The plugin doesn't need a fixed binding at registration time —
    // bindings are registered/unregistered dynamically from the frontend
    // (see `src/lib/platform/global-shortcut.ts` +
    // `src/components/dialogs/QuickCaptureDialog.tsx`).
    // Desktop-only — Android / iOS have no global-shortcut concept, so
    // the plugin is gated behind `#[cfg(desktop)]`.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    // Launch-on-login support. Wired up to the Settings →
    // General → "Launch on login" toggle (frontend reads/writes via
    // `@tauri-apps/plugin-autostart`'s `isEnabled` / `enable` /
    // `disable` IPC).  The `MacosLauncher::LaunchAgent` variant tells
    // the plugin to register the autostart entry as a `~/Library/
    // LaunchAgents/<bundle-id>.plist` rather than the legacy AppleScript
    // approach (matches upstream's recommended default).  The
    // `--silent` arg is passed to the relaunched process so future
    // Notifier / sync-daemon code can detect a "started at
    // login" launch and avoid popping the main window to the front.
    // Desktop-only — Android/iOS expose start-at-boot via the OS task
    // model (foreground service / WorkManager / background fetch
    // entitlements), not the autostart plugin.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--silent"]),
        ));
    }

    // Desktop-only auto-update. Minisign signing is wired in
    // `release.yml` (TAURI_SIGNING_PRIVATE_KEY + _PASSWORD secrets);
    // `tauri.conf.json` carries the matching pubkey + the
    // `releases/latest/download/latest.json` endpoint. The frontend
    // boot check (`src/hooks/useUpdateCheck.ts`) consumes this plugin
    // via the `updater:default` capability granted in
    // `capabilities/default.json`. Android updates by installing a
    // newer sideloaded APK, not through Tauri's updater, so
    // gate registration behind `not(mobile)`.
    //
    // A copy a package manager or store installed registers no updater at
    // all (`self_update_disabled`). The check runs at runtime because the
    // snap ships the release `.deb`'s binary unchanged.
    #[cfg(not(mobile))]
    {
        if !self_update_disabled() {
            tauri_builder = tauri_builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
    }
    #[cfg(target_os = "linux")]
    {
        tauri_builder =
            tauri_builder.on_permission_request(|_webview, kind| allow_capture_permission(kind));
    }
    tauri_builder
}

/// [`boot`]'s `SyncDaemonWiring`, assembled from clones while the originals
/// are still live. `cancel_flag` is a placeholder that `boot` replaces with the
/// one `register_managed_state` allocates, so the daemon and `cancel_sync`
/// share the same flag.
fn build_sync_daemon_wiring(
    app: &tauri::App,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    scheduler: &Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    endpoint_secret: agaric_sync::transport::SecretKey,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> SyncDaemonWiring {
    SyncDaemonWiring {
        pool: pools.write.clone(),
        device_id: device_id.to_owned(),
        materializer: materializer.clone(),
        scheduler: Arc::clone(scheduler),
        endpoint_secret,
        // Place a synced-in space-less block when the
        // session completes, not at the next boot.
        sink: std::sync::Arc::new(spaces::SpacePlacementSink::new(
            std::sync::Arc::new(sync_event_sinks::TauriEventSink(app.handle().clone())),
            pools.write.clone(),
            pools.read.clone(),
            device_id.to_owned(),
            materializer.clone(),
            std::sync::Arc::new(mcp::view_notify::TauriViewChangeEmitter::new(
                app.handle().clone(),
            )),
        )),
        app_handle: app.handle().clone(),
        lifecycle: lifecycle.clone(),
        // `cancel_flag` is filled in below from the value
        // `register_managed_state` allocates + registers, so the
        // daemon and `cancel_sync` share the same flag.
        cancel_flag: Arc::new(AtomicBool::new(false)),
    }
}

/// [`boot`]'s `McpServerWiring`: the pools, materializer and device-id clones
/// the MCP server needs, taken before the originals move.
fn build_mcp_server_wiring(
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
    device_id: &str,
    settings: &SettingsState,
) -> McpServerWiring {
    McpServerWiring {
        read_pool: pools.read.clone(),
        write_pool: pools.write.clone(),
        materializer: materializer.clone(),
        device_id: device_id.to_owned(),
        lifecycle: settings.mcp_lifecycle.clone(),
        activity_ring: settings.mcp_activity_ring.clone(),
    }
}

/// [`setup_app`]'s boot orchestration. The ORDER of every step is load-bearing.
/// Each helper takes the shared pieces it needs as explicit (cheap `Arc`)
/// clones, so the "clone-before-move" discipline is enforced by the borrow
/// checker.
fn boot(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Resolve the app data directory through the single
    // `app_paths` seam: normally the OS-standard directory derived
    // from the `tauri.conf.json` identifier, but `AGARIC_DATA_DIR`
    // relocates it and `AGARIC_E2E_SANDBOX` makes that relocation
    // MANDATORY. A sandboxed harness whose override went missing
    // fails here — loudly, in the boot dialog — rather than
    // quietly opening the user's real vault.
    let app_data_dir = crate::app_paths::resolve_app_data_dir(app)?;
    std::fs::create_dir_all(&app_data_dir)?;
    let db_path = app_data_dir.join(db::VAULT_DB_FILE);

    // Tracing-appender setup using the OS-correct
    // `app_data_dir`; keeps the worker guard alive in managed state.
    let started = std::time::Instant::now();
    init_logging(app, &app_data_dir);
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: logging initialised"
    );

    // AppImage first-run desktop self-integration (Linux).
    // No-op unless `$APPIMAGE` is set (only inside a running AppImage),
    // so deb/rpm, `cargo tauri dev`, and non-Linux are all excluded.
    #[cfg(target_os = "linux")]
    appimage_integration::integrate_appimage_if_running(&app_data_dir);
    #[cfg(target_os = "linux")]
    appimage_integration::apply_host_decoration_layout_if_running();

    // Install the deep-link router as early as possible
    // so launch-time `agaric://…` URLs are routed once the rest of
    // setup completes.  The frontend `useDeepLinkRouter` hook
    // additionally calls `getCurrent()` on mount to backfill any
    // event the listener missed before it was registered.
    deeplink::register_deeplink_handlers(app.handle());

    // Open the read/write pools and resolve device-id + sync endpoint identity.
    let (pools, device_id, endpoint_secret, restore_given_up) =
        init_persistence(&db_path, &app_data_dir)?;

    // Build the materializer BEFORE recovery so the boot-time
    // op-log replay can drive ApplyOp tasks through the foreground queue.
    let (lifecycle, materializer) = build_materializer(&pools, &app_data_dir);

    // Loro init + rehydrate, crash recovery, and per-space bootstrap
    // (bootstrap_spaces is boot-fatal).
    let report = recover_and_bootstrap(&pools, &device_id, &materializer)?;

    // Surface a degraded boot to the user. When the boot-time
    // op-log replay failed wholesale (`replay_errors` non-empty),
    // the materialized view is behind the canonical `op_log`, and
    // the user must not edit a stale view with zero signal. Store the status in
    // managed state (so a late-mounting frontend can backfill it
    // via `get_recovery_status`), emit a durable `recovery:degraded`
    // event, and log at `error` (not `info`). Boot still continues —
    // the app is usable and the op_log is canonical.
    surface_recovery_status(app, &report, restore_given_up);

    // Best-effort boot maintenance (off-critical-path spawn + the
    // remaining synchronous enqueues + post-draft-recovery refresh).
    spawn_boot_maintenance(&pools, &materializer, &report);

    let settings = manage_settings_state(app, &app_data_dir);
    // The Markdown mirror runs on desktop only. Its first pass is off
    // the critical path, a tick after boot.
    if cfg!(desktop) {
        let ingest = mirror::ingest::Ingest::for_app(
            app.handle().clone(),
            pools.write.clone(),
            materializer.clone(),
        );
        mirror::spawn(
            pools.read.clone(),
            device_id.clone(),
            settings.mirror.clone(),
            ingest,
        );
    }

    // Long-running background tasks: sweepers, maintenance daemon,
    // periodic Loro snapshot.
    spawn_background_tasks(
        app.handle().clone(),
        &db_path,
        &pools,
        &device_id,
        &materializer,
        &lifecycle,
    );

    // Create scheduler wrapped in Arc for sharing with the SyncDaemon
    let scheduler = std::sync::Arc::new(agaric_sync::sync_scheduler::SyncScheduler::new());
    // A local edit asks for a sync round, so it reaches the other
    // device without waiting for the periodic one.
    materializer.on_local_commit({
        let scheduler = std::sync::Arc::clone(&scheduler);
        move || scheduler.notify_local_edit()
    });

    // Gather the cheap `Arc` clones each downstream consumer
    // needs BEFORE the originals are moved into managed state by
    // `register_managed_state`. Passing them through the wiring
    // function signatures is what collapses the old
    // clone-before-move hazard — the borrow checker now enforces
    // that the originals are still live here.
    let daemon_wiring = build_sync_daemon_wiring(
        app,
        &pools,
        &device_id,
        &materializer,
        &scheduler,
        endpoint_secret,
        &lifecycle,
    );

    // Slice 2 — clone the pools + materializer +
    // device_id the MCP RO and RW servers need before the move.
    let mcp_wiring = build_mcp_server_wiring(&pools, &materializer, &device_id, &settings);

    // Move all originals into Tauri managed state + install the
    // window-focus lifecycle listener. Returns the shared sync
    // cancel flag used by the daemon spawned next.
    let cancel_flag =
        register_managed_state(app, pools, device_id, materializer, scheduler, &lifecycle);

    // Sweep orphaned `snapshot-recv-*.tmp` files left in
    // `app_data_dir` by a previous process that died mid-receive
    // (SIGKILL / OOM / power-loss, where the receive path's temp-file
    // guard never ran). That receive path is gone, so no NEW
    // orphan can appear; this sweeps ones an older build left
    // behind, which can be 256 MB each. Safe to delete unconditionally
    // here because it
    // runs BEFORE `wire_sync_daemon` below starts accepting inbound
    // connections, so no snapshot receive can be in flight yet.
    agaric_sync::sync_daemon::sweep_orphaned_snapshot_temps(&app_data_dir);

    // Publish this device's hostname before the daemon
    // spawns, so the first session that reaches `HeadExchange` has
    // a name to advertise and the peer stops rendering this device
    // as a truncated UUID.
    spawn_local_device_name_refresh(daemon_wiring.pool.clone());

    // Install rustls + spawn the SyncDaemon.
    let daemon_wiring = SyncDaemonWiring {
        cancel_flag,
        ..daemon_wiring
    };
    wire_sync_daemon(daemon_wiring);

    // / 4h — MCP read-only + read-write servers.
    wire_mcp_server(app, &app_data_dir, mcp_wiring);

    Ok(())
}

/// The body of the dialog a failed [`boot`] shows. `copies` names the copies
/// of the vault in the data folder ([`db::vault_copy_names`]), `None` when
/// the folder could not be read: the dialog says what is there, not what an
/// update should have left.
#[cfg(desktop)]
fn boot_failure_dialog_body(error: &dyn std::fmt::Display, copies: Option<&[String]>) -> String {
    let copies = match copies {
        None => String::new(),
        Some([]) => "The data folder holds no backup of the vault.\n\n".to_owned(),
        Some(names) => format!(
            "The data folder holds these copies of the vault (a \"pre-migration\" one was \
             taken before an update, a \"daily\" one on that day):\n{}\n\n",
            names.join("\n")
        ),
    };
    format!(
        "Agaric could not open your vault and had to close.\n\n{error}\n\n\
         This can happen after a failed or downgraded update, where an \
         older version cannot open a vault that a newer one upgraded, \
         or if the vault database is damaged.\n\n\
         {copies}\
         How to recover, and what not to do on a paired device:\n\
         {BOOT_RECOVERY_DOCS_URL}\n\n\
         Details are in the log files in the data folder \
         (the \"logs\" folder, agaric.log)."
    )
}

/// What *Copy details* in [`show_boot_failure_dialog`] copies: what a bug
/// report needs, and the recovery link, which a macOS or Windows dialog does
/// not let the user select.
#[cfg(desktop)]
fn boot_failure_details(error: &dyn std::fmt::Display) -> String {
    format!(
        "Agaric {} on {} ({})\n{error}\n\nHow to recover: {BOOT_RECOVERY_DOCS_URL}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
}

/// Keep why [`boot`] failed for the web view to ask for (`get_boot_failure`),
/// where the start screen shows it. That screen's *Retry* asks this process,
/// which starts only once, so the text says how to start again.
fn keep_boot_failure_for_the_web_view<R: tauri::Runtime>(
    app: &tauri::App<R>,
    error: &dyn std::fmt::Display,
) {
    use tauri::Manager;
    app.manage(commands::recovery::BootFailure(format!(
        "{error}\n\nRetry will show this again. To start Agaric again, remove it from the \
         recent apps and open it."
    )));
}

/// The Tauri `setup` hook: run [`boot`] and turn any failure into a native
/// dialog + exit, or on a phone into the text its start screen shows.
fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Run the boot orchestration through the fallible `boot`
    // so ANY failure (corrupt SQLite page, failed `sqlx::migrate!` run —
    // e.g. `MigrateError::VersionMissing` after a downgrade — or a failed
    // engine reprojection) surfaces to the user in a native dialog rather
    // than a silent `exit(1)`. We handle the error here (dialog + exit)
    // instead of returning it so the same failure does NOT also bubble to
    // the `.build().unwrap_or_else` handler and pop a second dialog.
    if let Err(e) = boot(app) {
        tracing::error!(error = %e, "fatal error during application setup");
        // A phone has no native dialog, and exiting takes the window with
        // it: the app closed as it opened, with the reason only in logcat.
        // Its web view is already up and its commands already answer, so
        // the window stays, with no vault state, and shows the reason.
        // No host test reaches this arm: `cfg!(mobile)` is false there.
        if cfg!(mobile) {
            keep_boot_failure_for_the_web_view(app, &e);
            return Ok(());
        }
        // A downgrade / failed update, a corrupt vault database,
        // or a failed reprojection reaches here. Show it, then exit.
        show_boot_failure_dialog(app, &e);
        std::process::exit(1);
    }

    #[cfg(target_os = "linux")]
    enable_mock_capture_devices_under_e2e_sandbox(app);

    Ok(())
}

/// #2110 M3 — wrap the tauri-specta invoke handler to extract a W3C
/// `traceparent` header (set by the frontend `invoke` shim) and re-parent
/// this request's span onto the frontend trace. Tauri's `tracing` feature
/// makes the async command future run under an `ipc::request::run` span
/// created *here*, synchronously, while `ipc.frontend` is entered — so it
/// (and every command + subsystem `#[instrument]` span beneath it) becomes
/// a child of the frontend interaction. No `traceparent` (the default, and
/// whenever observability is off) ⇒ the inner handler runs unwrapped and
/// the command starts a fresh root trace, exactly as before.
fn build_invoke_handler<R: tauri::Runtime>(
    builder: &tauri_specta::Builder<R>,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    let specta_invoke_handler = builder.invoke_handler();
    // `read_attachment` returns a raw-byte `tauri::ipc::Response`
    // (see its doc comment) which cannot be a tauri-specta command, so it
    // lives on its own generated handler and is routed here by command
    // name. Every other command flows through the tauri-specta handler.
    let raw_bytes_invoke_handler: Box<dyn Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync> =
        Box::new(tauri::generate_handler![
            crate::commands::attachments::read_attachment
        ]);
    move |invoke| {
        use tracing_opentelemetry::OpenTelemetrySpanExt as _;
        // Time each IPC command dispatch and record it to the
        // `agaric.ipc.duration` histogram, attributed by the command
        // NAME (an opaque compile-time identifier, never user data).
        //
        // Gate the timing on the process-global IPC-metrics flag
        // (set in `agaric_observability::init` only when the meter is
        // installed). When observability is OFF (the default) this skips
        // BOTH per-invoke `String` allocations — the command-name clone
        // here and the `KeyValue` inside `record_ipc_duration` — so the
        // wrapper costs one relaxed atomic load on the hot path. When on,
        // the command name is captured BEFORE dispatch (which consumes
        // `invoke`). The trace re-parenting below is independent of this
        // gate and still runs whenever a `traceparent` is present.
        let ipc_timing = agaric_observability::ipc_metrics_enabled().then(|| {
            (
                invoke.message.command().to_owned(),
                std::time::Instant::now(),
            )
        });
        // Route raw-byte commands to their dedicated handler; the command
        // name is an opaque compile-time identifier (never user data).
        let is_raw_bytes = invoke.message.command() == "read_attachment";
        let dispatch = |invoke| {
            if is_raw_bytes {
                raw_bytes_invoke_handler(invoke)
            } else {
                specta_invoke_handler(invoke)
            }
        };
        let response = match agaric_observability::extract_trace_context(invoke.message.headers()) {
            Some(parent_cx) => {
                let span = tracing::info_span!("ipc.frontend");
                let _ = span.set_parent(parent_cx);
                let _enter = span.enter();
                dispatch(invoke)
            }
            None => dispatch(invoke),
        };
        if let Some((cmd, started)) = ipc_timing {
            agaric_observability::record_ipc_duration(
                started.elapsed().as_secs_f64() * 1000.0,
                &cmd,
            );
        }
        response
    }
}

// The src-tauri/fuzz crate compiles this lib as a path dependency under
// `--cfg fuzzing` to reach the byte-level parsers
// (`deeplink::parse_deep_link`). `run()` is the tauri app entry; its
// `generate_context!` ACL codegen is both irrelevant to fuzzing pure parsers and
// fragile under the nightly + sanitizer fuzz build, so exclude the whole GUI
// builder from the fuzz build. Only `main.rs` (not compiled by the fuzz crate's
// path dependency) calls `run()`.
#[cfg(not(fuzzing))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use db::WritePool;
    use tauri_specta::Builder;

    #[cfg(target_os = "linux")]
    skip_library_teardown::skip_library_teardown();

    // In a snap, before anything opens a window, the database or a
    // socket: become the one instance or hand this launch to it and exit.
    #[cfg(target_os = "linux")]
    let snap_instance = snap_single_instance::claim_or_hand_off();
    #[cfg(target_os = "linux")]
    let single_instance_plugin = snap_instance.is_none();
    #[cfg(not(target_os = "linux"))]
    let single_instance_plugin = true;

    #[cfg(target_os = "linux")]
    disable_webkit_dmabuf_if_unset();

    // Tracing-appender setup lives in the Tauri `setup()` hook so it can use
    // `app.path().app_data_dir()`. The panic hook is installed here early —
    // it uses the global tracing subscriber and is a no-op until the
    // subscriber is installed in `setup()`.
    install_panic_hook();

    // The command list lives in the `agaric_commands!` macro near the
    // top of this file. Edit that macro to add or remove a command.
    let builder = Builder::<tauri::Wry>::new().commands(agaric_commands!());

    build_tauri_builder(single_instance_plugin)
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            let snap_listener = snap_instance.map(|(lock, listener)| {
                snap_single_instance::hold_until_exit(app.handle(), lock);
                listener
            });
            setup_app(app)?;
            // After `setup_app`, so the hand-off thread logs to the log file.
            // A launch that arrives sooner waits in the socket's backlog.
            #[cfg(target_os = "linux")]
            if let Some(listener) = snap_listener {
                let handle = app.handle().clone();
                snap_single_instance::serve(listener, move |handoff| {
                    focus_and_forward_launch(&handle, handoff.args);
                });
            }
            Ok(())
        })
        .invoke_handler(build_invoke_handler(&builder))
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| {
            tracing::error!(error = %e, "failed to build Tauri application");
            // Surface the failure in a native dialog instead of exiting
            // with no visible window. Setup-closure failures exit inside the
            // `setup` handler (see its own dialog above), so reaching here means
            // a Tauri-internal build failure.
            show_fatal_error_dialog(
                "Agaric failed to start",
                &format!(
                    "Agaric could not start and had to close.\n\n{e}\n\n\
                     This can happen after a failed or downgraded update, where an \
                     older version cannot open a vault upgraded by a newer one. \
                     Your data has not been modified.\n\n\
                     Details are in the log files under your app data directory \
                     (the \"logs\" folder, agaric.log)."
                ),
            );
            std::process::exit(1);
        })
        .run(|app_handle, event| {
            // A session shorter than the periodic tick still compacts when
            // due and moves the apply cursor. Every engine write is
            // durable without it.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                if let (Some(materializer), Some(pool)) = (
                    app_handle.try_state::<materializer::Materializer>(),
                    app_handle.try_state::<WritePool>(),
                ) {
                    let saved = tauri::async_runtime::block_on(
                        agaric_engine::loro::snapshot::compact_when_due(&pool.0, &materializer),
                    );
                    tracing::info!(saved, "loro: compaction check on exit");
                }
            }
        });
}

#[cfg(test)]
mod specta_tests {
    use std::path::Path;

    use specta::datatype::{DataType, Fields};
    use specta_typescript::Typescript;
    use tauri_specta::{Builder, BuilderConfiguration, LanguageExt};

    /// TypeScript, with an `Option<T>` field as `field: T | null`.
    ///
    /// Serde writes `None` as `null` but also reads a missing key as `None`, so
    /// one shape per type would say `field?: T | null`, and every reader of a
    /// result would have to handle an `undefined` that never arrives. A field
    /// that can be left out says so with `#[serde(default)]` or
    /// `#[specta(optional)]`.
    struct NullableOptions;

    impl LanguageExt for NullableOptions {
        type Error = specta_typescript::Error;

        fn export(self, cfg: &BuilderConfiguration, path: &Path) -> Result<(), Self::Error> {
            let keep_required = |fields: &mut Fields| {
                if let Fields::Named(named) = fields {
                    for (_, field) in &mut named.fields {
                        field.attributes.remove("specta:nullable");
                    }
                }
            };
            let mut cfg = cfg.clone();
            cfg.types.for_each_named_mut(|named| match &mut named.ty {
                Some(DataType::Struct(ty)) => keep_required(&mut ty.fields),
                Some(DataType::Enum(ty)) => {
                    for (_, variant) in &mut ty.variants {
                        keep_required(&mut variant.fields);
                    }
                }
                _ => {}
            });
            LanguageExt::export(Typescript::default(), &cfg, path)
        }
    }

    /// Build the tauri-specta [`Builder`] with every registered command.
    ///
    /// Shared between the export test and (potentially) runtime setup so the
    /// command list stays in sync. The command list itself lives
    /// in the `agaric_commands!` macro near the top of `lib.rs`; this
    /// function and `run()` both expand it so they cannot drift.
    fn specta_builder() -> Builder<tauri::Wry> {
        use agaric_sync::sync_events::{
            BlocksChangedEvent, EVENT_BLOCKS_CHANGED, EVENT_SYNC_COMPLETE, EVENT_SYNC_ERROR,
            EVENT_SYNC_LOCAL_TEXT_KEPT, EVENT_SYNC_PAIRED, SyncEvent,
        };

        // tauri-specta 2.0.0-rc.25 forbids BigInt-style integer types
        // (u64/i64/u128/i128/usize/isize) in TypeScript exports by default
        // because JS `number` is f64 and silently loses precision above
        // ~2^53. We've shipped on the rc.24 default (cast as `number`) for
        // the lifetime of the app — every IPC u64/i64 we surface is a row
        // count, byte count, or millisecond timestamp, all comfortably
        // under the safe-integer ceiling. The `dangerously_*` opt-in
        // preserves that behavior so we keep wire compatibility without
        // forcing a frontend-wide BigInt audit. Revisit if any IPC field
        // ever needs to carry values >2^53.
        Builder::<tauri::Wry>::new()
            .commands(agaric_commands!())
            // The events `useSyncEvents` reloads on are not commands,
            // so their payload types and names are registered by hand: a
            // renamed field or event then fails `ts_bindings_up_to_date` and
            // the frontend type check, where it used to compile on both sides.
            .typ::<SyncEvent>()
            .typ::<BlocksChangedEvent>()
            .constant("EVENT_SYNC_COMPLETE", EVENT_SYNC_COMPLETE)
            .constant("EVENT_SYNC_ERROR", EVENT_SYNC_ERROR)
            .constant("EVENT_BLOCKS_CHANGED", EVENT_BLOCKS_CHANGED)
            .constant("EVENT_SYNC_LOCAL_TEXT_KEPT", EVENT_SYNC_LOCAL_TEXT_KEPT)
            .constant("EVENT_SYNC_PAIRED", EVENT_SYNC_PAIRED)
            // The Trash says how long it keeps a deleted item.
            .constant(
                "TOMBSTONE_RETENTION_DAYS",
                crate::maintenance::TOMBSTONE_RETENTION_DAYS,
            )
            .dangerously_cast_bigints_to_number()
            // tauri-specta rc.26 made both of these opt-outs. Every caller reads
            // the `{ status, data | error }` result, so a throwing command would
            // bypass its error handling. Phase-split export turns a type with an
            // `Option` field into the union of its `_Serialize` and
            // `_Deserialize` shapes; no command takes and returns a type whose
            // two directions differ, so one shape per type is exact.
            .error_handling(tauri_specta::ErrorHandlingMode::Result)
            .disable_serde_phases()
    }

    /// Verify the generated TypeScript bindings match the committed file.
    ///
    /// Writes to a temp file and compares against `src/lib/bindings.ts`.
    /// To regenerate: `cargo test --lib -- specta_tests --ignored`
    #[test]
    fn ts_bindings_up_to_date() {
        let builder = specta_builder();
        let tmp = std::env::temp_dir().join("agaric_bindings_check.ts");
        builder
            .export(NullableOptions, &tmp)
            .expect("Failed to export TypeScript bindings to temp file");

        let generated = std::fs::read_to_string(&tmp).expect("read generated");
        let committed_path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts");
        let committed = std::fs::read_to_string(&committed_path)
            .expect("read committed bindings.ts — run the ignored regenerate test first");

        // Normalize: trim trailing whitespace, strip `// @ts-nocheck` header,
        // and trim leading/trailing blank lines so minor whitespace differences
        // between specta output and the committed file don't cause spurious diffs.
        let norm = |s: &str| -> String {
            let lines: Vec<&str> = s
                .lines()
                .map(str::trim_end)
                .filter(|l| *l != "// @ts-nocheck")
                .collect();
            // Trim leading and trailing empty lines
            let start = lines.iter().position(|l| !l.is_empty()).unwrap_or(0);
            let end = lines
                .iter()
                .rposition(|l| !l.is_empty())
                .map_or(0, |i| i + 1);
            lines[start..end].join("\n")
        };

        assert_eq!(
            norm(&generated),
            norm(&committed),
            "TypeScript bindings are stale — regenerate with: \
             cd src-tauri && cargo test --lib -- specta_tests --ignored"
        );
    }

    /// Regenerate `src/lib/bindings.ts` from the current Rust types.
    ///
    /// Run manually: `cd src-tauri && cargo test --lib -- specta_tests --ignored`
    #[test]
    #[ignore]
    fn regenerate_ts_bindings() {
        let builder = specta_builder();
        let out_path = "../src/lib/bindings.ts";
        builder
            .export(NullableOptions, out_path)
            .expect("Failed to export TypeScript bindings");

        // Prepend `// @ts-nocheck` so tsc ignores unused specta-generated declarations
        let content = std::fs::read_to_string(out_path).expect("read generated bindings");
        std::fs::write(out_path, format!("// @ts-nocheck\n{content}"))
            .expect("write bindings with ts-nocheck header");
    }
}

/// The `log` → `tracing` bridge, and the filter that lets the bridged
/// records through.
#[cfg(test)]
mod log_bridge_tests {
    use super::{
        build_log_directives, directives_admit_mdns_debug, init_log_bridge, log_layer_defaults,
    };

    /// Until a global `log` logger exists, `log::max_level()` is `Off` and
    /// EVERY `log::debug!` in every dependency short-circuits inside the macro
    /// — the record is never even constructed. That is the state Agaric shipped
    /// in, and it is why `mdns-sd`'s socket/send diagnostics were unreachable
    /// no matter what filter was configured. The discovery crate now
    /// reports through `tracing`; the bridge stays for any other `log`-facade
    /// dependency.
    ///
    /// nextest runs each test in its own process, so the pre-init reading below
    /// is the real boot-time state and not another test's leftovers.
    #[test]
    fn init_log_bridge_makes_log_crate_records_reachable() {
        use tracing_log::log::LevelFilter;

        let before = tracing_log::log::max_level();
        init_log_bridge(LevelFilter::Debug);
        let after = tracing_log::log::max_level();

        assert!(
            after >= LevelFilter::Debug,
            "after init_log_bridge, a dependency's `log::debug!` records must at least be \
             constructed and offered to `tracing`; max_level was {before:?} before and \
             {after:?} after"
        );
        assert_eq!(
            after,
            LevelFilter::Debug,
            "the bridge must honour the ceiling it is given: `LogTracer::init()` would set \
             Trace, making every dependency's `log::trace!` record be constructed and \
             dispatched into `tracing` only for the layers' EnvFilter to drop it. max_level \
             was {before:?} before and {after:?} after"
        );
    }

    /// Boot ordering: `init_log_bridge` runs BEFORE the subscriber is installed,
    /// so by the time the registry goes in, a global `log` logger already exists.
    /// `SubscriberInitExt::init` `expect()`s on installing its own bridge on top
    /// of that, so it panicked before the first window ever appeared — every
    /// launch, every platform. This asserts the surviving half: the subscriber
    /// must end up installed, and the second bridge install must be a tolerated
    /// `Err` rather than an abort.
    ///
    /// nextest runs each test in its own process, so this is a real boot
    /// sequence and not a fight with another test's globals.
    #[test]
    fn installing_the_subscriber_after_the_bridge_does_not_abort_boot() {
        use tracing_subscriber::layer::SubscriberExt;
        use tracing_subscriber::util::SubscriberInitExt;

        init_log_bridge(tracing_log::log::LevelFilter::Info);

        let result = tracing_subscriber::registry()
            .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
            .try_init();

        assert!(
            result.is_err(),
            "guard on the premise: with the bridge already installed, the subscriber's own \
             `LogTracer` install must fail — if this ever passes, the `.ok()` in `init_logging` \
             is swallowing something else"
        );
        assert!(
            tracing::dispatcher::has_been_set(),
            "`try_init` sets the global default BEFORE attempting the bridge, so a boot that \
             tolerates the bridge error must still come up with a live subscriber; without one, \
             every `tracing` event in the process is dropped"
        );
    }

    /// A record still has to pass the subscriber's `EnvFilter`. With only
    /// `agaric` / `frontend` directives, every `swarm_discovery` event is
    /// rejected for having no matching directive. This is the shape Android
    /// boots with, asserted from any host because the gate is a parameter.
    #[test]
    fn the_android_default_log_filter_admits_swarm_discovery_at_debug() {
        let directives = build_log_directives("", &log_layer_defaults(true));
        assert!(
            directives.contains("swarm_discovery=debug"),
            "on the platform with no RUST_LOG, the default directives must admit the \
             discovery crate's debug diagnostics (multicast-join and send failures are all \
             emitted at debug), got: {directives}"
        );
        assert!(
            tracing_subscriber::EnvFilter::try_new(&directives).is_ok(),
            "the default directive string must parse as an EnvFilter, got: {directives}"
        );
        assert!(
            directives_admit_mdns_debug(&directives),
            "the bridge ceiling is derived from this string; it must read the directive it \
             just built, got: {directives}"
        );
    }

    /// The scoping this whole gate exists for (PR #4034 note 5): off Android,
    /// `swarm_discovery=debug` is NOT a default, so it does not stream into a
    /// JSON log file that has no per-file size cap (#157 sub-item D) on every
    /// desktop install that never asked for it.
    ///
    /// Asserted through the constant the production path actually reads, so a
    /// widened `cfg!` — say back to an unconditional `true` — reddens here on
    /// every non-Android CI runner rather than shipping quietly.
    #[test]
    #[cfg(not(target_os = "android"))]
    fn mdns_debug_is_not_a_default_off_android() {
        use super::MDNS_DEBUG_BY_DEFAULT;

        // Asserted through the directive string rather than on the constant
        // directly: `assert!(!MDNS_DEBUG_BY_DEFAULT)` is a constant assertion
        // clippy rejects, and this form checks the thing that actually ships —
        // what the production subscriber is handed.
        let directives = build_log_directives("", &log_layer_defaults(MDNS_DEBUG_BY_DEFAULT));
        assert!(
            !directives.contains("swarm_discovery"),
            "no discovery directive may be shipped by default off Android, got: {directives}"
        );
        assert!(
            !directives_admit_mdns_debug(&directives),
            "and the log bridge must therefore stay below Debug, so a `log`-facade \
             dependency's `debug!` calls short-circuit instead of being built and dropped, \
             got: {directives}"
        );
    }

    /// The default being off must not put the diagnostics out of reach: on
    /// every platform that has an environment, asking for them by name still
    /// works, and the bridge ceiling rises with the filter.
    #[test]
    fn an_operator_can_still_opt_in_off_android() {
        let directives = build_log_directives("swarm_discovery=debug", &log_layer_defaults(false));
        assert!(
            directives.contains("swarm_discovery=debug"),
            "RUST_LOG=swarm_discovery=debug must survive into the layer filter, got: \
             {directives}"
        );
        assert!(
            directives_admit_mdns_debug(&directives),
            "and must raise the log bridge's ceiling, or the records it asks for are \
             short-circuited before they are built, got: {directives}"
        );
    }

    /// Submodule directives count too — `tracing` targets are module paths, so
    /// an operator naming `swarm_discovery::socket` is asking for discovery
    /// diagnostics.
    #[test]
    fn a_submodule_directive_raises_the_bridge_ceiling() {
        assert!(
            directives_admit_mdns_debug("agaric=info,swarm_discovery::socket=debug"),
            "a submodule directive must be recognised"
        );
        assert!(
            !directives_admit_mdns_debug("agaric=debug,frontend=info,swarm_discovery_helper=debug"),
            "a target that merely starts with the same letters must not"
        );
        assert!(
            !directives_admit_mdns_debug("swarm_discovery=warn"),
            "a directive that rejects debug must not raise the ceiling"
        );
    }

    /// An operator who finds mDNS debug noisy must be able to turn it down, and
    /// the existing "user directive wins" rule is what makes the Android
    /// default safe to ship. Falsifying this would mean `RUST_LOG` could not
    /// quiet it.
    #[test]
    fn a_user_rust_log_directive_still_overrides_the_mdns_default() {
        let directives = build_log_directives("swarm_discovery=warn", &log_layer_defaults(true));
        assert!(
            directives.contains("swarm_discovery=warn"),
            "the operator's directive must be preserved, got: {directives}"
        );
        assert!(
            !directives.contains("swarm_discovery=debug"),
            "the default must NOT be appended alongside the operator's, got: {directives}"
        );
    }
}

/// `AGARIC_STDERR_LOG` moves the console's level without moving the file's.
#[cfg(test)]
mod stderr_log_filter_tests {
    use super::{BASE_LOG_LAYER_DEFAULTS, build_log_directives, stderr_log_filter};
    use tracing::Level;
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::layer::SubscriberExt;

    fn file_filter() -> EnvFilter {
        EnvFilter::new(build_log_directives("", BASE_LOG_LAYER_DEFAULTS))
    }

    #[test]
    fn unset_keeps_the_file_filter() {
        let (stderr, error) = stderr_log_filter("", file_filter);
        assert!(error.is_none());
        assert_eq!(stderr.to_string(), file_filter().to_string());
    }

    #[test]
    fn warn_drops_an_info_event_the_file_keeps() {
        let (stderr, error) = stderr_log_filter("warn", file_filter);
        assert!(error.is_none());
        let console = tracing_subscriber::registry().with(stderr);
        let file = tracing_subscriber::registry().with(file_filter());
        assert!(!tracing::subscriber::with_default(console, || {
            tracing::enabled!(target: "agaric_store::cache", Level::INFO)
        }));
        assert!(tracing::subscriber::with_default(file, || {
            tracing::enabled!(target: "agaric_store::cache", Level::INFO)
        }));
    }

    #[test]
    fn an_invalid_value_falls_back_to_the_file_filter() {
        let (stderr, error) = stderr_log_filter("agaric=loud", file_filter);
        assert!(error.is_some());
        assert_eq!(stderr.to_string(), file_filter().to_string());
    }
}

/// #4080 Tier 1 — the boot path itself, not the pieces it is made of.
///
/// `init_logging` is reachable only from Tauri's setup hook, so until this
/// module existed the whole sequence — bridge install, appender build, registry
/// composition, subscriber install — ran for the first time on a user's
/// machine. 0.9.7 shipped a build that aborted there on every launch, on every
/// platform, with the entire Rust suite green and four release jobs reporting
/// success. The tests above cover the halves in isolation; this one runs the
/// sequence.
#[cfg(test)]
mod local_device_name_tests {
    use super::identifying_hostname;

    /// The motivating device for #4298 is a Pixel 8, and stock Android never
    /// gives the kernel a hostname that names the phone.
    ///
    /// Established by booting the `android-34` emulator system image and
    /// reading the value the plugin's source path actually returns:
    /// `tauri_plugin_os::hostname()` → `gethostname::gethostname()` →
    /// `rustix::system::uname().nodename()`, i.e. the UTS nodename that
    /// `uname -n` prints. On that image `uname -a` reads
    /// `Linux localhost 6.1.23-android14-4-…`. The Android device name a user
    /// would recognise lives in `Settings.Global.device_name`
    /// (`sdk_gphone64_x86_64` there) and is not the nodename.
    ///
    /// So every Android peer would advertise the identical string
    /// `"localhost"`. Advertising nothing instead lets each of them fall back
    /// to its own truncated id, which is the one thing on the row that is
    /// distinct per device.
    #[test]
    fn android_localhost_hostname_advertises_no_device_name_4298() {
        assert_eq!(
            identifying_hostname("localhost"),
            None,
            "`localhost` is what stock Android reports for EVERY device;              advertising it would make two Android peers render as two              identical rows"
        );
    }

    /// The same non-name in the spellings the OS actually produces.
    ///
    /// `(none)` is the Linux kernel's own default — the Android 14 GKI kernel
    /// in the `android-34` image is built with
    /// `CONFIG_DEFAULT_HOSTNAME="(none)"` (read out of the kernel's embedded
    /// `IKCFG_ST` config blob), which is the value left standing on any boot
    /// where userspace does not overwrite it.
    ///
    /// `.localdomain` is the historical AOSP pairing (`hostname localhost` +
    /// `domainname localdomain`) and the stock value on more than one Linux
    /// distribution.
    #[test]
    fn non_identifying_hostname_variants_advertise_nothing_4298() {
        for raw in [
            "",
            "   ",
            "\t\n",
            "LOCALHOST",
            "LocalHost",
            "localhost.localdomain",
            "LocalHost.LocalDomain",
            "  localhost  ",
            "(none)",
            "(NONE)",
        ] {
            assert_eq!(
                identifying_hostname(raw),
                None,
                "{raw:?} names no particular device and must not be advertised"
            );
        }
    }

    /// The other half of the contract: a hostname that DOES name a device is
    /// still advertised, or #4298 would have shipped a feature that never
    /// fires.
    #[test]
    fn a_real_hostname_is_still_advertised_4298() {
        assert_eq!(
            identifying_hostname("javier-thinkpad"),
            Some("javier-thinkpad")
        );
        assert_eq!(identifying_hostname("  Pixel 8  "), Some("Pixel 8"));
        assert_eq!(
            identifying_hostname("MacBook-Pro.local"),
            Some("MacBook-Pro.local")
        );
    }

    /// `.localdomain` is stripped only to *recognise* a non-name; it must not
    /// swallow a real host that happens to sit in that domain, and a name that
    /// merely contains the substring is untouched.
    #[test]
    fn localdomain_suffix_does_not_discard_a_real_hostname_4298() {
        assert_eq!(
            identifying_hostname("pixel-8.localdomain"),
            Some("pixel-8.localdomain"),
            "the suffix is stripped for the comparison only; a real host in              that domain keeps the name the OS reports"
        );
        assert_eq!(
            identifying_hostname("localhost-upstairs"),
            Some("localhost-upstairs"),
            "a device genuinely named this is not the stock value"
        );
        assert_eq!(identifying_hostname("not-localhost"), Some("not-localhost"));
    }
}

#[cfg(test)]
mod boot_path_tests {
    /// Drives the real `init_logging` against a mock app and a throwaway
    /// app-data dir. Pre-#4079 this call aborted the process with
    /// `SetLoggerError`, so the assertions below are almost incidental — the
    /// load-bearing claim is that the call returns at all.
    ///
    /// nextest runs each test in its own process, so this is a real boot from
    /// clean globals and not a fight with another test's logger.
    #[test]
    fn init_logging_completes_the_real_boot_sequence() {
        let app = tauri::test::mock_app();
        let dir = tempfile::tempdir().expect("throwaway app-data dir");

        // Pre-#4079 this panicked instead of returning.
        super::init_logging(&app, dir.path());

        assert!(
            tracing::dispatcher::has_been_set(),
            "boot must leave a live global subscriber behind; without one every `tracing` \
             event in the process is dropped and the app runs blind"
        );
        assert!(
            super::log_dir_for_app_data(dir.path()).is_dir(),
            "boot must create the log directory beneath the app-data dir it was handed, or \
             `agaric.log` and the bug-report bundle both resolve to a path that does not exist"
        );
    }

    /// Access that was on under either legacy socket stays on: the boot
    /// phase that starts the MCP server turns a legacy marker into
    /// `mcp-enabled`.
    #[test]
    fn boot_turns_a_legacy_mcp_marker_into_mcp_enabled_5667() {
        let runtime = tokio::runtime::Runtime::new().expect("a runtime for the pool");
        let app = tauri::test::mock_app();
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        std::fs::write(dir.path().join("mcp-rw-enabled"), b"").expect("the legacy marker");
        let wiring = runtime.block_on(async {
            let pool = crate::db::init_pool(&dir.path().join("notes.db"))
                .await
                .expect("a migrated pool");
            super::McpServerWiring {
                materializer: crate::materializer::Materializer::new(pool.clone()),
                read_pool: pool.clone(),
                write_pool: pool,
                device_id: "dev-5667".to_owned(),
                lifecycle: std::sync::Arc::new(crate::mcp::McpLifecycle::new()),
                activity_ring: crate::mcp::activity::McpActivityRing::new(),
            }
        });

        super::wire_mcp_server(&app, dir.path(), wiring);

        assert!(
            crate::mcp::mcp_enabled(dir.path()),
            "a client that had the read-write socket on must find access still on"
        );
        assert!(
            !dir.path().join("mcp-rw-enabled").exists(),
            "the legacy marker is replaced, not kept beside the new one"
        );
    }

    /// `(snapshot, updated_at, op_count, applied_through_seq)`.
    type SnapshotRow = (Vec<u8>, i64, i64, i64);

    async fn snapshot_row(pool: &sqlx::SqlitePool) -> SnapshotRow {
        sqlx::query_as(
            "SELECT snapshot, updated_at, op_count, applied_through_seq \
             FROM loro_doc_state WHERE space_id = ?",
        )
        .bind("VAULT")
        .fetch_one(pool)
        .await
        .expect("the seeded loro_doc_state row")
    }

    /// Boot phases 4 and 5 over a vault whose one `loro_doc_state` row holds
    /// `snapshot`: the dialog body a failed boot shows (`None` when boot went
    /// on), and the row before and after.
    fn boot_over_snapshot(snapshot: Vec<u8>) -> (Option<String>, SnapshotRow, SnapshotRow) {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let pools =
            tauri::async_runtime::block_on(crate::db::init_pools(&dir.path().join("notes.db")))
                .expect("migrated pools");
        let before = tauri::async_runtime::block_on(async {
            sqlx::query(
                "INSERT INTO loro_doc_state \
                 (space_id, snapshot, updated_at, op_count, applied_through_seq) \
                 VALUES (?, ?, 1767225600000, 0, 41)",
            )
            .bind("VAULT")
            .bind(snapshot)
            .execute(&pools.write)
            .await
            .expect("seed the row");
            snapshot_row(&pools.write).await
        });
        let (_lifecycle, materializer) = super::build_materializer(&pools, dir.path());
        let failure = super::recover_and_bootstrap(&pools, "dev-6525", &materializer)
            .err()
            .map(|e| super::boot_failure_dialog_body(&e, None));
        let after = tauri::async_runtime::block_on(snapshot_row(&pools.write));
        (failure, before, after)
    }

    /// An older build that opened this vault used to skip the snapshot it
    /// cannot read, and its next save replaced it with a near-empty one.
    /// Boot stops instead, names the fix, and leaves the row alone.
    #[test]
    fn boot_stops_on_a_snapshot_from_a_newer_build_and_keeps_it_6525() {
        use agaric_engine::loro::engine::{ENGINE_FORMAT_VERSION, LoroEngine};
        let mut engine = LoroEngine::with_peer_id("dev-6525").expect("engine");
        engine
            .apply_create_block("BLOCK_6525", "content", "written by a newer build", None, 0)
            .expect("create");
        let newer = engine
            .export_snapshot_as_format(i64::from(ENGINE_FORMAT_VERSION) + 1)
            .expect("export");

        let (failure, before, after) = boot_over_snapshot(newer);

        let dialog = failure.expect("boot must fail on a snapshot from a newer build");
        assert!(
            dialog.contains("This vault was last opened by a newer version of Agaric")
                && dialog.contains("Install that newer version to open it."),
            "the dialog names the cause and the fix: {dialog}"
        );
        assert_eq!(
            after, before,
            "the refused snapshot row is left byte-identical"
        );
    }

    /// The other arm: bytes that are no snapshot at all also stop boot
    /// (decided on #6525: no rebuild from the op log).
    #[test]
    fn boot_stops_on_an_unreadable_snapshot_and_keeps_it_6525() {
        let (failure, before, after) = boot_over_snapshot(b"not a loro snapshot".to_vec());

        let dialog = failure.expect("boot must fail on an unreadable snapshot");
        assert!(
            dialog.contains("The saved state of this vault cannot be read"),
            "the dialog says what is unreadable: {dialog}"
        );
        assert_eq!(
            after, before,
            "the unreadable snapshot row is left byte-identical"
        );
    }

    /// An OS suspend below the compaction threshold writes no
    /// snapshot: the write's delta row is what keeps it. It moves the apply
    /// cursor to the op-log head, so the next boot does not fan the write
    /// out again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn suspend_moves_the_cursor_and_leaves_the_delta_rows_6521() {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let pool = crate::db::init_pool(&dir.path().join("notes.db"))
            .await
            .expect("a migrated pool");
        let materializer = crate::materializer::Materializer::new(pool.clone());
        crate::commands::create_space_inner(&pool, "dev-6521", &materializer, "S".into(), None)
            .await
            .expect("a write");
        let head: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM op_log")
            .fetch_one(&pool)
            .await
            .expect("head");

        super::spawn_save_on_suspend(pool.clone(), materializer.clone())
            .await
            .expect("the suspend task");

        let (cursor, snapshots, deltas): (i64, i64, i64) = sqlx::query_as(
            "SELECT (SELECT materialized_through_seq FROM materializer_apply_cursor), \
                    (SELECT COUNT(*) FROM loro_doc_state), \
                    (SELECT COUNT(*) FROM loro_doc_delta)",
        )
        .fetch_one(&pool)
        .await
        .expect("read");
        assert_eq!((cursor, snapshots), (head, 0));
        assert!(deltas > 0, "the write's delta rows stay");
        materializer.assert_saved_engines_match_live().await;
        materializer.shutdown();
    }

    /// GitHub's anchor for a Markdown heading.
    fn github_anchor(heading: &str) -> String {
        heading
            .to_lowercase()
            .chars()
            .filter_map(|c| match c {
                ' ' => Some('-'),
                c if c.is_alphanumeric() || c == '-' || c == '_' => Some(c),
                _ => None,
            })
            .collect()
    }

    /// The boot-failure dialog links the troubleshooting section that
    /// says where the backups are and how to use one, so renaming that heading
    /// breaks this test, not the link in a dialog nobody sees until boot fails.
    #[test]
    fn the_boot_failure_dialog_links_its_troubleshooting_section_6554() {
        let body = super::boot_failure_dialog_body(&"boom", None);
        let prefix = "https://github.com/jfolcini/agaric/blob/main/docs/TROUBLESHOOTING.md#";
        let anchor = body
            .split_once(prefix)
            .and_then(|(_, rest)| rest.split_whitespace().next())
            .unwrap_or_else(|| panic!("the dialog links docs/TROUBLESHOOTING.md: {body}"));
        let anchors: Vec<String> = include_str!("../../docs/TROUBLESHOOTING.md")
            .lines()
            .filter_map(|line| line.strip_prefix("## "))
            .map(github_anchor)
            .collect();
        assert!(
            anchors.iter().any(|a| a == anchor),
            "#{anchor} names no section of docs/TROUBLESHOOTING.md: {anchors:?}"
        );
    }

    /// The dialog used to promise a backup "before each update", which a
    /// refused vault, a full disk or a first run never got.
    #[cfg(desktop)]
    #[test]
    fn the_boot_failure_dialog_names_the_copies_that_are_there_and_promises_none() {
        let copies = [
            "notes.db.daily-2026-12-21".to_owned(),
            "notes.db.pre-migration-1766400000-to-141".to_owned(),
        ];
        let listed = super::boot_failure_dialog_body(&"boom", Some(&copies));
        assert!(
            listed.contains(
                "The data folder holds these copies of the vault (a \"pre-migration\" one was \
                 taken before an update, a \"daily\" one on that day):\n\
                 notes.db.daily-2026-12-21\n\
                 notes.db.pre-migration-1766400000-to-141\n\n"
            ),
            "{listed}"
        );

        let none = super::boot_failure_dialog_body(&"boom", Some(&[]));
        assert!(
            none.contains("The data folder holds no backup of the vault.\n\n"),
            "{none}"
        );

        let unread = super::boot_failure_dialog_body(&"boom", None);
        for body in [&listed, &none, &unread] {
            assert!(
                !body.contains("should be recoverable") && !body.contains("a backup of it is kept"),
                "no promise of a backup: {body}"
            );
        }
        assert!(
            !unread.contains("The data folder holds"),
            "a folder that was not read is not described: {unread}"
        );
    }

    /// A phone has no dialog: the reason is kept where `get_boot_failure`
    /// finds it.
    #[test]
    fn a_failed_boot_is_kept_for_the_web_view_to_ask_for() {
        let app = tauri::test::mock_app();
        super::keep_boot_failure_for_the_web_view(&app, &"IO error: the disk is gone");
        assert_eq!(
            crate::commands::get_boot_failure(app.handle().clone())
                .unwrap()
                .as_deref(),
            Some(
                "IO error: the disk is gone\n\nRetry will show this again. To start Agaric \
                 again, remove it from the recent apps and open it."
            )
        );
    }

    /// The restore boot gave up reaches the status the frontend asks for.
    #[test]
    fn the_restore_boot_gave_up_is_in_the_recovery_status() {
        use tauri::Manager;
        let given_up = crate::recovery::RestoreGivenUp {
            reason: "IO error: no room".to_owned(),
            snapshot: "/data/notes.db.daily-2026-03-01".to_owned(),
        };
        let report = crate::recovery::RecoveryReport {
            drafts_recovered: Vec::new(),
            drafts_already_flushed: 0,
            duration_ms: 0,
            draft_errors: Vec::new(),
            ops_replayed: 0,
            ops_skipped_idempotent: 0,
            replay_errors: Vec::new(),
            sync_inbox_replayed: 0,
            sync_inbox_quarantined: 0,
            sync_inbox_quarantine_pending: 0,
        };
        let app = tauri::test::mock_app();
        super::surface_recovery_status(&app, &report, Some(given_up.clone()));
        let status = app.state::<crate::recovery::RecoveryStatusState>();
        assert_eq!(status.0.lock().unwrap().restore_given_up, Some(given_up));
    }

    /// Boot's first phase hands on the restore it gave up: the marker names
    /// a day with no snapshot.
    #[test]
    fn opening_the_vault_reports_the_restore_it_gave_up() {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let db_path = dir.path().join("notes.db");
        std::fs::write(
            dir.path().join("notes.db.restore-pending"),
            "2026-03-03 100\n",
        )
        .expect("a pending restore's marker");

        let (pools, _device_id, _secret, given_up) =
            super::init_persistence(&db_path, dir.path()).expect("the vault opens");

        assert_eq!(
            given_up.map(|given_up| given_up.snapshot),
            Some(
                dir.path()
                    .join("notes.db.daily-2026-03-03")
                    .display()
                    .to_string()
            )
        );
        tauri::async_runtime::block_on(async {
            pools.write.close().await;
            pools.read.close().await;
        });
    }

    /// *Copy details* carries what a bug report needs, and the link a
    /// macOS or Windows dialog does not let the user select.
    #[cfg(desktop)]
    #[test]
    fn copy_details_carry_the_version_platform_error_and_link_6554() {
        let error = "migration 99 was previously applied but is missing";
        let details = super::boot_failure_details(&error);
        for part in [
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH,
            error,
            super::BOOT_RECOVERY_DOCS_URL,
        ] {
            assert!(
                details.contains(part),
                "the details carry {part:?}: {details}"
            );
        }
    }
}

#[cfg(test)]
mod build_identity_tests {
    use std::time::Duration;

    use chrono::TimeZone;

    use super::{short_commit, until_next_utc_day};

    #[test]
    fn a_ci_sha_is_cut_to_seven_characters_and_a_local_build_says_so() {
        assert_eq!(
            short_commit(Some("80cabd336a1b2c3d4e5f60718293a4b5c6d7e8f9")),
            "80cabd3"
        );
        assert_eq!(short_commit(Some("80cab")), "80cab");
        assert_eq!(short_commit(None), "local");
    }

    #[test]
    fn the_next_utc_day_is_counted_from_now() {
        let late = chrono::Utc
            .with_ymd_and_hms(2026, 12, 3, 23, 59, 30)
            .unwrap();
        assert_eq!(until_next_utc_day(late), Duration::from_secs(30));
        let midnight = chrono::Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();
        assert_eq!(until_next_utc_day(midnight), Duration::from_secs(86_400));
    }
}

#[cfg(test)]
mod log_directives_tests {
    use super::{build_log_directives, has_directive_for_target};

    const DEFAULTS: &[(&str, &str)] = &[("agaric", "info"), ("frontend", "info")];

    #[test]
    fn empty_input_yields_only_defaults() {
        let out = build_log_directives("", DEFAULTS);
        assert_eq!(out, "agaric=info,frontend=info");
    }

    #[test]
    fn whitespace_only_input_is_treated_as_empty() {
        let out = build_log_directives("   \t\n", DEFAULTS);
        assert_eq!(out, "agaric=info,frontend=info");
    }

    #[test]
    fn user_agaric_directive_overrides_default() {
        // RUST_LOG=agaric=error — user wants agaric at error.
        let out = build_log_directives("agaric=error", DEFAULTS);
        assert!(
            out.contains("agaric=error"),
            "user directive must be preserved, got: {out}"
        );
        assert!(
            !out.contains("agaric=info"),
            "default agaric=info must NOT be appended when user specified a directive for agaric, got: {out}"
        );
        // frontend default still applies.
        assert!(
            out.contains("frontend=info"),
            "frontend default should still be appended, got: {out}"
        );
    }

    #[test]
    fn user_frontend_directive_overrides_default() {
        let out = build_log_directives("frontend=trace", DEFAULTS);
        assert!(out.contains("frontend=trace"), "got: {out}");
        assert!(!out.contains("frontend=info"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
    }

    #[test]
    fn unrelated_user_directive_preserves_all_defaults() {
        let out = build_log_directives("sqlx=trace", DEFAULTS);
        assert!(out.contains("sqlx=trace"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn submodule_directive_counts_as_target_override() {
        // User pins agaric::db=trace — they care about the agaric crate,
        // so we must not clobber it with the default agaric=info.
        let out = build_log_directives("agaric::db=trace", DEFAULTS);
        assert!(out.contains("agaric::db=trace"), "got: {out}");
        assert!(!out.contains("agaric=info"), "got: {out}");
        // frontend default should still apply since user didn't mention it.
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn bare_level_does_not_suppress_defaults() {
        // RUST_LOG=warn is a global level directive, not target-specific.
        // Defaults should still be appended (they're more specific and win
        // for agaric/frontend as intended).
        let out = build_log_directives("warn", DEFAULTS);
        assert!(out.contains("warn"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn multiple_user_directives_preserved() {
        let out = build_log_directives("agaric=error,frontend=debug,sqlx=warn", DEFAULTS);
        assert!(out.contains("agaric=error"), "got: {out}");
        assert!(out.contains("frontend=debug"), "got: {out}");
        assert!(out.contains("sqlx=warn"), "got: {out}");
        assert!(!out.contains("agaric=info"), "got: {out}");
        assert!(!out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn output_parses_as_valid_env_filter() {
        // A smoke test: whatever build_log_directives returns must parse as
        // a tracing_subscriber EnvFilter, otherwise the fallback path is
        // the only protection against panics in `run()`.
        let cases = [
            "",
            "agaric=error",
            "frontend=trace",
            "agaric::db=trace,sqlx=warn",
            "info",
            "   ",
        ];
        for input in cases {
            let out = build_log_directives(input, DEFAULTS);
            let result = tracing_subscriber::EnvFilter::try_new(&out);
            assert!(
                result.is_ok(),
                "build_log_directives({input:?}) produced invalid EnvFilter string: {out}"
            );
        }
    }

    #[test]
    fn has_directive_for_target_positive_cases() {
        assert!(has_directive_for_target("agaric=info", "agaric"));
        assert!(has_directive_for_target("agaric", "agaric"));
        assert!(has_directive_for_target("agaric::db=trace", "agaric"));
        assert!(has_directive_for_target("sqlx=warn,agaric=debug", "agaric"));
        assert!(has_directive_for_target(
            "agaric[span_field]=debug",
            "agaric"
        ));
    }

    #[test]
    fn has_directive_for_target_negative_cases() {
        assert!(!has_directive_for_target("", "agaric"));
        assert!(!has_directive_for_target("info", "agaric"));
        assert!(!has_directive_for_target("sqlx=warn", "agaric"));
        // Bare level — not a target directive.
        assert!(!has_directive_for_target("debug", "agaric"));
        // Different target that happens to share a prefix substring.
        assert!(!has_directive_for_target("agaric_extras=trace", "agaric"));
    }

    /// I-Core-6: a directive like `agaric_extras=trace` must NOT be treated
    /// as targeting the `agaric` crate. The prefix check in
    /// `has_directive_for_target` uses `"agaric::"` (with `::`) as the
    /// submodule boundary, so `agaric_extras` correctly fails the match.
    /// The existing `unrelated_user_directive_preserves_all_defaults` test
    /// only exercises `sqlx=trace`; this test pins the namespace-prefix
    /// collision case specifically — both at the predicate level and end
    /// to end through `build_log_directives`, so the `agaric=info` default
    /// is still appended even when the user filter contains a name that
    /// merely starts with `agaric`.
    #[test]
    fn build_log_directives_preserves_default_under_namespace_prefix_collision_i_core_6() {
        // Predicate-level: `agaric_extras` is a different crate from `agaric`.
        assert!(
            !has_directive_for_target("agaric_extras=trace", "agaric"),
            "I-Core-6: `agaric_extras=trace` is a different crate and must \
             not satisfy `has_directive_for_target(_, \"agaric\")`"
        );

        // End-to-end: the `agaric=info` default must still be appended.
        let out = build_log_directives("agaric_extras=trace", DEFAULTS);
        assert!(
            out.contains("agaric_extras=trace"),
            "I-Core-6: user directive `agaric_extras=trace` must be preserved, got: {out}"
        );
        assert!(
            out.contains("agaric=info"),
            "I-Core-6: `agaric=info` default must still be appended when the \
             only user directive is `agaric_extras=trace` (prefix-only collision), got: {out}"
        );
        assert!(
            out.contains("frontend=info"),
            "I-Core-6: unrelated `frontend=info` default must also still be appended, got: {out}"
        );
    }

    /// I-Core-6: positive coverage that an exact-target directive
    /// (`agaric=trace`) IS recognised by `has_directive_for_target` and
    /// causes `build_log_directives` to drop the matching default — the
    /// user override wins, no duplicate `agaric=info` is appended. This
    /// pairs with the prefix-collision negative test above to pin both
    /// halves of the `has_directive_for_target` contract.
    #[test]
    fn build_log_directives_recognises_exact_target_match_i_core_6() {
        // Predicate-level: an exact target match must be recognised.
        assert!(
            has_directive_for_target("agaric=trace", "agaric"),
            "I-Core-6: exact target `agaric=trace` must satisfy \
             `has_directive_for_target(_, \"agaric\")`"
        );

        // End-to-end: the user override wins; no duplicate default is added.
        let out = build_log_directives("agaric=trace", DEFAULTS);
        assert!(
            out.contains("agaric=trace"),
            "I-Core-6: user override `agaric=trace` must be preserved, got: {out}"
        );
        assert!(
            !out.contains("agaric=info"),
            "I-Core-6: `agaric=info` default must NOT be appended when the \
             user has already set `agaric=trace`, got: {out}"
        );
        // Sanity: unrelated default still applies.
        assert!(
            out.contains("frontend=info"),
            "I-Core-6: unrelated `frontend=info` default must still be appended, got: {out}"
        );
    }
}

// ===========================================================================
// Log_dir_for_app_data helper tests
// ===========================================================================
//
// This helper is used by the tracing-appender setup in `run()` (and by
// `src/commands/bug_report.rs` when locating logs for a bug report). These
// tests pin down the invariant: it MUST resolve to "<app_data_dir>/logs"
// regardless of platform. Before this was fixed, `run()` hard-coded a Linux
// XDG path instead of using Tauri's OS-correct resolver, so the on-disk log
// location drifted from the app-data directory on macOS / Windows.

#[cfg(test)]
mod log_dir_tests {
    use super::{build_log_file_appender, log_dir_for_app_data};
    use std::path::Path;
    use tempfile::TempDir;

    /// A writable log dir yields a real appender (the happy path
    /// that keeps file logging on).
    #[test]
    fn writable_log_dir_builds_appender() {
        let tmp = TempDir::new().expect("temp dir");
        let log_dir = tmp.path().join("logs");
        let appender = build_log_file_appender(&log_dir);
        assert!(
            appender.is_some(),
            "a writable log dir must yield a file appender"
        );
        assert!(log_dir.exists(), "create_dir_all must have run");
    }

    /// An unwritable log dir must DEGRADE (return `None`) rather than
    /// panic/abort. Pre-#635 this path hit `.expect(..)` before the tracing
    /// subscriber existed, killing the app silently under the abort profile.
    ///
    /// We make the PARENT read-only so `create_dir_all(parent/logs)` fails,
    /// then assert the helper returns `None` instead of unwinding.
    #[cfg(unix)]
    #[test]
    fn unwritable_log_dir_degrades_without_panic() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().expect("temp dir");
        let parent = tmp.path().join("readonly");
        std::fs::create_dir(&parent).expect("create parent");

        // 0o500 = r-x------ : the parent can be traversed but not written,
        // so creating a child `logs/` subdirectory is denied.
        let mut perms = std::fs::metadata(&parent).unwrap().permissions();
        perms.set_mode(0o500);
        std::fs::set_permissions(&parent, perms).expect("chmod readonly");

        // Root bypasses DAC permission checks (CAP_DAC_OVERRIDE), so on a
        // uid-0 runner (container/sandbox) the 0o500 parent is still
        // writable and the unwritable-dir premise doesn't hold. Probe the
        // actual effect instead of assuming it: if this write succeeds,
        // skip rather than fail on an environment artifact.
        if std::fs::write(parent.join(".dac-probe"), b"x").is_ok() {
            eprintln!(
                "skipping unwritable_log_dir_degrades_without_panic: \
                 0o500 parent is still writable (running as root?)"
            );
            return;
        }

        let log_dir = parent.join("logs");
        let appender = build_log_file_appender(&log_dir);

        // Restore write perms so TempDir cleanup can remove the dir.
        let mut perms = std::fs::metadata(&parent).unwrap().permissions();
        perms.set_mode(0o700);
        let _ = std::fs::set_permissions(&parent, perms);

        assert!(
            appender.is_none(),
            "an unwritable log dir must degrade to None, not panic"
        );
    }

    #[test]
    fn log_dir_for_app_data_appends_logs_subdir() {
        let app_data = Path::new("/tmp/agaric-test-data");
        let log_dir = log_dir_for_app_data(app_data);
        assert_eq!(
            log_dir,
            Path::new("/tmp/agaric-test-data/logs"),
            "log directory must be <app_data_dir>/logs"
        );
    }

    #[test]
    fn log_dir_for_app_data_preserves_base_directory() {
        // The helper must never mutate the app_data_dir (no `../` etc).
        let app_data = Path::new("/var/mobile/Containers/Data/Application/XYZ/Data/com.agaric");
        let log_dir = log_dir_for_app_data(app_data);
        assert!(
            log_dir.starts_with(app_data),
            "log dir must start with app_data_dir, got {log_dir:?}"
        );
        assert!(
            log_dir.ends_with("logs"),
            "log dir must end with 'logs', got {log_dir:?}"
        );
    }

    /// The log-dir divergence guard, re-pointed at the pair that
    /// still exists.
    ///
    /// `log_dir_for_app_data` is a single source of truth precisely because
    /// two independent paths have to land on the same directory: `init_logging`
    /// WRITES the rolling log file beneath it, and `commands::bug_report` READS
    /// that file back out of it. The original version of this test guarded the
    /// pair `run()` / `get_log_dir`. #3240 deleted `get_log_dir`, and what was
    /// left asserted `<app_data>/logs` a second time — a restatement of
    /// `log_dir_for_app_data_appends_logs_subdir`, not a guard.
    ///
    /// Asserting that both callers invoke the same helper would be vacuous:
    /// textually, they already do. What can actually drift is everything the
    /// two sides own SEPARATELY — the appender's rotation + `filename_prefix`
    /// on the write side (which yields `agaric.log.YYYY-MM-DD`; #4127 fixed
    /// the read side, which used to look for a plain `agaric.log` FIRST and
    /// only reached the real name through a "fallback" branch) against the
    /// filenames `recent_errors_from_log_dir` looks for, and either side
    /// deriving its app-data directory by a different route. So this test
    /// drives the real
    /// write path and then the real read path over the SAME app-data
    /// directory, and asserts the second one finds what the first one wrote.
    ///
    /// The failure mode it exists to catch is silent: no error anywhere, just
    /// bug reports that ship with no logs in them.
    ///
    /// `init_logging` installs the process-global subscriber, so this test
    /// needs a clean process — which nextest, the arbiter here, gives every
    /// test. The precondition is asserted rather than assumed so a
    /// shared-process runner fails with the reason instead of a mystery.
    #[test]
    fn log_dir_write_path_and_bug_report_read_path_agree() {
        assert!(
            !tracing::dispatcher::has_been_set(),
            "this test needs a clean process: it installs the global subscriber via the real \
             `init_logging`, and a subscriber set by an earlier test in the same process would \
             swallow the probe line and make the assertions below meaningless"
        );

        let app = tauri::test::mock_app();
        let app_data = TempDir::new().expect("app-data dir");
        let device_id = "logdir-contract-device";

        // WRITE path: the real boot sequence, pointed at `app_data`. It picks
        // the directory, the filename, and the rotation scheme.
        super::init_logging(&app, app_data.path());
        tracing::error!("bug-report log-dir contract probe");

        // READ path: the real bug-report entry point, handed the SAME app-data
        // directory and left to locate the logs on its own.
        let read_back = || {
            crate::commands::collect_bug_report_metadata_inner(
                app_data.path(),
                device_id.to_owned(),
                None,
                &[],
                None,
                None,
            )
            .expect("bug-report metadata collection must succeed")
            .recent_errors
        };

        // The non-blocking appender hands the line to a worker thread, so poll
        // for it instead of guessing a sleep duration. Measured: the very first
        // `read_back()` already sees the line (whole test < 0.1s), so 5s is
        // ~60x headroom and also caps what a genuine regression costs.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut found = read_back();
        while found.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(25));
            found = read_back();
        }

        assert!(
            !found.is_empty(),
            "the bug-report read path found no ERROR lines under {} even though the real \
             `init_logging` write path had just logged one there — the two paths have diverged \
             and every bug report from this build ships with empty logs",
            app_data.path().display()
        );

        // Negative control: the read path is genuinely resolving the directory
        // from the app-data dir it was handed, not finding logs regardless.
        let unrelated = TempDir::new().expect("unrelated app-data dir");
        let from_elsewhere = crate::commands::collect_bug_report_metadata_inner(
            unrelated.path(),
            device_id.to_owned(),
            None,
            &[],
            None,
            None,
        )
        .expect("bug-report metadata collection must succeed")
        .recent_errors;
        assert!(
            from_elsewhere.is_empty(),
            "a different app-data dir must yield no log lines, otherwise the positive assertion \
             above proves nothing about which directory was read; got {from_elsewhere:?}"
        );
    }
}

// Unit tests for the abort-safe panic-report helpers. A full
// `panic = "abort"` integration test can't run in-process (the test binary
// would die), so we test the extracted, pure formatting + payload-extraction
// logic the hook delegates to.
#[cfg(test)]
mod panic_report_tests {
    use super::{format_panic_report, panic_payload_and_location};

    #[test]
    fn report_includes_payload_location_and_backtrace() {
        let report = format_panic_report(
            "something exploded",
            "src/foo.rs:42:7",
            "0: frame_a\n1: frame_b",
        );
        assert!(
            report.contains("something exploded"),
            "report must carry the panic payload, got: {report}"
        );
        assert!(
            report.contains("src/foo.rs:42:7"),
            "report must carry the panic location, got: {report}"
        );
        assert!(
            report.contains("frame_a") && report.contains("frame_b"),
            "report must carry the captured backtrace, got: {report}"
        );
        assert!(
            report.starts_with("PANIC"),
            "report must be greppable via the PANIC marker, got: {report}"
        );
    }

    #[test]
    fn report_handles_missing_location() {
        let report = format_panic_report("boom", "", "<bt>");
        assert!(
            report.contains("<unknown location>"),
            "empty location must degrade to a sentinel, got: {report}"
        );
        assert!(
            report.contains("boom"),
            "payload must still appear: {report}"
        );
    }

    #[test]
    fn payload_extraction_reads_str_payload_and_location() {
        // `panic::catch_unwind` lets us drive `panic_payload_and_location`
        // with a real `PanicHookInfo` without aborting the test binary: we
        // install a temporary hook, capture what it extracts, then restore.
        use std::sync::Mutex;
        static CAPTURED: Mutex<Option<(String, String)>> = Mutex::new(None);

        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(|info| {
            let extracted = panic_payload_and_location(info);
            *CAPTURED.lock().unwrap() = Some(extracted);
        }));

        let result = std::panic::catch_unwind(|| {
            panic!("str payload here");
        });

        std::panic::set_hook(previous);

        assert!(result.is_err(), "the closure must have panicked");
        let (payload, location) = CAPTURED
            .lock()
            .unwrap()
            .take()
            .expect("hook must have captured the panic");
        assert_eq!(
            payload, "str payload here",
            "string payload must round-trip"
        );
        assert!(
            location.contains("lib.rs"),
            "location must point at this source file, got: {location}"
        );
    }
}

// Unit test for the boot-count error-logging helper.
#[cfg(test)]
mod log_or_zero_tests {
    use super::log_or_zero;

    #[test]
    fn log_or_zero_returns_inner_value_on_ok() {
        assert_eq!(log_or_zero(Ok(42), "test_ctx"), 42);
        assert_eq!(log_or_zero(Ok(0), "test_ctx"), 0);
    }

    #[test]
    fn log_or_zero_returns_zero_on_err() {
        let err = sqlx::Error::PoolTimedOut;
        assert_eq!(log_or_zero(Err(err), "test_ctx"), 0);
    }
}

#[cfg(test)]
mod boot_cache_gating_tests {
    use super::{boot_cache_gating, db, materializer};

    const TAG: &str = "0000000000000000000TAG5420";
    const SOURCE: &str = "0000000000000000000BLK5420";

    async fn count(pool: &sqlx::SqlitePool, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
    }

    /// A tag block and a content block reading `source_content`.
    async fn seed_tag_and_source(pool: &sqlx::SqlitePool, source_content: String) {
        for (id, block_type, content) in [
            (TAG, "tag", "tag-name".to_owned()),
            (SOURCE, "content", source_content),
        ] {
            sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)")
                .bind(id)
                .bind(block_type)
                .bind(content)
                .execute(pool)
                .await
                .unwrap();
        }
    }

    /// The FTS and `block_tag_refs` emptiness probes read through the
    /// read pool. The writer handed in is closed: a probe on it errors, reads
    /// as "no indexable blocks", and schedules nothing. A second boot over the
    /// rebuilt tables schedules nothing either.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn boot_cache_gating_probes_through_the_read_pool_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, format!("note #[{TAG}]")).await;
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        let closed_writer = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        closed_writer.close().await;

        boot_cache_gating(closed_writer.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM fts_blocks").await,
            2,
            "an empty FTS index must be rebuilt over both blocks"
        );
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM block_tag_refs").await,
            1,
            "an empty block_tag_refs must be rebuilt from the inline tag ref"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(closed_writer, pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "populated tables must schedule no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A full FTS rebuild killed after its clear and part of its refill leaves
    /// an index that is neither empty nor whole. The clear marks the strip
    /// record as being rebuilt, so the next boot runs the rebuild again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_cut_short_fts_rebuild_reruns_at_the_next_boot() {
        const INDEXED: &str = "SELECT COUNT(*) FROM fts_blocks";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note".to_owned()).await;
        agaric_store::fts::rebuild_fts_index(&pools.write)
            .await
            .unwrap();
        assert_eq!(
            count(&pools.read, INDEXED).await,
            2,
            "the completed rebuild indexed both blocks"
        );

        // The kill: the next rebuild's clear, and one block of its refill.
        agaric_store::fts::clear_fts_index(&pools.write)
            .await
            .unwrap();
        agaric_store::fts::update_fts_for_block(&pools.write, TAG)
            .await
            .unwrap();
        assert_eq!(
            count(&pools.read, INDEXED).await,
            1,
            "the cut-short refill left one block of two"
        );

        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        assert_eq!(
            count(&pools.read, INDEXED).await,
            2,
            "boot reruns the rebuild the kill cut short"
        );
        mat.shutdown();
    }

    /// A vault upgrading past a change to the FTS strip holds rows the
    /// old rule wrote. The first boot re-strips them and leaves the marker; the
    /// next boot schedules nothing.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_row_stripped_by_an_older_rule_is_restripped_once_6488() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, format!("note #[{TAG}]")).await;
        for (id, stripped) in [(TAG, "tag-name"), (SOURCE, "an older strip")] {
            sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
                .bind(id)
                .bind(stripped)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        let stale_rows = || async {
            crate::reconciliation_oracle::reconcile_all(
                &pools.read,
                &agaric_engine::loro::shared::LoroState::new(),
                None,
                chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap(),
            )
            .await
            .unwrap()
            .into_iter()
            .filter(|d| d.artefact == "fts_blocks.stripped")
            .map(|d| d.key)
            .collect::<Vec<_>>()
        };
        assert_eq!(
            stale_rows().await,
            vec![SOURCE.to_owned()],
            "the seed is stale"
        );
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the first boot");
        assert_eq!(
            stale_rows().await,
            Vec::<String>::new(),
            "boot re-strips the row"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "the marker retires the re-strip: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A migration that makes the search index again leaves it empty and its
    /// record gone. Boot fills it with one rebuild: a second one would empty
    /// what the first had just filled.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_index_a_migration_emptied_is_rebuilt_once() {
        use agaric_store::derivations::{Derivation, record};
        use std::sync::atomic::Ordering::Relaxed;
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note".to_owned()).await;
        for derivation in Derivation::ALL {
            if derivation != Derivation::FtsStrip {
                record(&pools.write, derivation).await.unwrap();
            }
        }

        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the boot");
        assert_eq!(
            count(&pools.read, "SELECT COUNT(*) FROM fts_blocks").await,
            2
        );
        let metrics = mat.metrics();
        assert_eq!(
            metrics.bg_processed.load(Relaxed) + metrics.bg_deduped.load(Relaxed),
            2,
            "one rebuild, and the flush barrier"
        );
        mat.shutdown();
    }

    /// Content with no inline `#[` token keeps `block_tag_refs` empty
    /// for good, so once the first boot has built the FTS index, a boot
    /// schedules nothing at all.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_without_inline_tag_refs_schedules_no_tag_refs_rebuild_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "a note with no inline tag".to_owned()).await;
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the first boot's FTS rebuild");

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "an empty block_tag_refs with no inline tag token must schedule no \
             rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A tag count written before template blocks were left out is
    /// recounted at boot. Every other rule is recorded as current, so the
    /// count rule's version alone schedules the rebuild.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tag_count_an_older_rule_wrote_is_recounted_at_boot_6659() {
        use agaric_store::derivations::{Derivation, record};
        const TEMPLATE: &str = "01J000000000000000TMPL6659";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "note".to_owned()).await;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Tpl', ?)",
        )
        .bind(TEMPLATE)
        .bind(TEMPLATE)
        .execute(&pools.write)
        .await
        .unwrap();
        for sql in [
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?1, 'template', 'true')",
            "UPDATE blocks SET parent_id = ?1, page_id = ?1 WHERE block_type = 'content'",
        ] {
            sqlx::query(sql)
                .bind(TEMPLATE)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(SOURCE)
            .bind(TAG)
            .execute(&pools.write)
            .await
            .unwrap();
        // The row the older rule left: the template's block counted.
        sqlx::query(
            "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) VALUES (?, 'tag-name', 1, '')",
        )
        .bind(TAG)
        .execute(&pools.write)
        .await
        .unwrap();
        for derivation in Derivation::ALL {
            if derivation != Derivation::TagUsage {
                record(&pools.write, derivation).await.unwrap();
            }
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");

        assert_eq!(
            count(&pools.read, "SELECT usage_count FROM tags_cache").await,
            0,
            "the block on the template page no longer counts"
        );
        mat.shutdown();
    }

    /// `block_tag_inherited` is a cache a `blocks` table rebuild empties.
    /// Boot refills it for a vault whose last vault-wide rebuild of it is not
    /// on record, and a vault on record schedules nothing on the next boot.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_emptied_inherited_tag_table_is_refilled_at_boot() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        seed_tag_and_source(&pools.write, "note".to_owned()).await;
        const CHILD: &str = "0000000000000000000KID5420";
        for sql in [
            "INSERT INTO blocks (id, block_type, content, parent_id) VALUES (?1, 'content', 'kid', ?2)",
            "INSERT INTO block_tags (block_id, tag_id) VALUES (?2, ?3)",
        ] {
            sqlx::query(sql)
                .bind(CHILD)
                .bind(SOURCE)
                .bind(TAG)
                .execute(&pools.write)
                .await
                .unwrap();
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");

        let inherited: Vec<(String, String, String)> =
            sqlx::query_as("SELECT block_id, tag_id, inherited_from FROM block_tag_inherited")
                .fetch_all(&pools.read)
                .await
                .unwrap();
        assert_eq!(
            inherited,
            vec![(CHILD.to_owned(), TAG.to_owned(), SOURCE.to_owned())],
            "the child inherits its parent's tag again"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "every rule is on record now: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A `pages_cache` row migration 0123 left unfilled is filled by
    /// the boot-scheduled page-row rebuild, and a filled vault schedules
    /// nothing on the next boot.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_unfilled_pages_cache_row_is_filled_at_boot_5371() {
        const PAGE: &str = "01J00000000000000000PAGE5C";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Émile', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        sqlx::query("INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Émile', 1)")
            .bind(PAGE)
            .execute(&pools.write)
            .await
            .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        let created_ms = i64::try_from(ulid::Ulid::from_string(PAGE).unwrap().timestamp_ms())
            .expect("a ULID time fits i64");
        let row: (String, i64) = sqlx::query_as(
            "SELECT title_sort_key, last_edited_ms FROM pages_cache WHERE page_id = ?",
        )
        .bind(PAGE)
        .fetch_one(&pools.read)
        .await
        .unwrap();
        assert_eq!(
            row,
            ("emile".to_owned(), created_ms),
            "the key of the title, and the creation time of a page with no op"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "a filled pages_cache schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// Recovery's engine reproject writes `blocks` without the cache,
    /// so a live page can come out of it with no row, or with a row in another
    /// space when it writes the page's `space_id`. Boot schedules the page-row
    /// rebuild for each, and a repaired vault schedules nothing on the next
    /// boot. The page starts space-less, so only the missing-row term can see
    /// it the first time.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_missing_or_misplaced_pages_cache_row_is_repaired_at_boot_5371() {
        const SPACE: &str = "01J0000000000000000SPACE5D";
        const PAGE: &str = "01J00000000000000000PAGE5D";
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'tag', 'space')")
            .bind(SPACE)
            .execute(&pools.write)
            .await
            .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(SPACE)
            .execute(&pools.write)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) \
             VALUES (?, 'page', 'Recovered', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
        let row_space = || {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT space_id FROM pages_cache WHERE page_id = ?",
            )
            .bind(PAGE)
            .fetch_optional(&pools.read)
        };

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the first boot");
        assert_eq!(
            row_space().await.unwrap(),
            Some(None),
            "a page with no row gets one"
        );

        sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
            .bind(SPACE)
            .bind(PAGE)
            .execute(&pools.write)
            .await
            .unwrap();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            row_space().await.unwrap(),
            Some(Some(SPACE.to_owned())),
            "a row in another space moves to the page's"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the third boot");
        assert_eq!(
            load() - before,
            1,
            "a repaired pages_cache schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }

    /// A seeded space page's ULID time is 0, and compaction can leave
    /// it with no op. Its row is born at 1, not at the unfilled 0, so the
    /// next boot schedules no rebuild.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_seeded_space_page_with_no_op_is_filled_once_5371() {
        const PAGE: &str = crate::spaces::SPACE_PERSONAL_ULID;
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Personal', ?)",
        )
        .bind(PAGE)
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Personal', 1)",
        )
        .bind(PAGE)
        .execute(&pools.write)
        .await
        .unwrap();
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background()
            .await
            .expect("drain the boot rebuilds");
        let last_edited: i64 =
            sqlx::query_scalar("SELECT last_edited_ms FROM pages_cache WHERE page_id = ?")
                .bind(PAGE)
                .fetch_one(&pools.read)
                .await
                .unwrap();
        assert_eq!(
            last_edited, 1,
            "no op and a zero ULID time: born at the floor"
        );

        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        let before = load();
        boot_cache_gating(pools.write.clone(), pools.read.clone(), mat.clone()).await;
        mat.flush_background().await.expect("drain the second boot");
        assert_eq!(
            load() - before,
            1,
            "a row born at the floor schedules no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }
}

#[cfg(test)]
mod page_ids_backstop_tests {
    use super::{db, maintenance, materializer, page_ids_backstop_job, recovery};

    const PAGE: &str = "0000000000000000000PAG5420";
    const CHILD: &str = "0000000000000000000CHL5420";

    async fn page_id_of(pool: &sqlx::SqlitePool, id: &str) -> Option<String> {
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    fn healthy_report() -> recovery::RecoveryReport {
        recovery::RecoveryReport {
            drafts_recovered: Vec::new(),
            drafts_already_flushed: 0,
            duration_ms: 0,
            draft_errors: Vec::new(),
            ops_replayed: 0,
            ops_skipped_idempotent: 0,
            replay_errors: Vec::new(),
            sync_inbox_replayed: 0,
            sync_inbox_quarantined: 0,
            sync_inbox_quarantine_pending: 0,
        }
    }

    /// Boot leaves a stale `page_id` alone; the maintenance job's
    /// first tick re-derives it, with nothing gating it on the app's
    /// foreground state.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_page_id_backstop_runs_on_the_first_tick_not_at_boot_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pools = db::init_pools(&dir.path().join("test.db")).await.unwrap();
        for (id, block_type, parent_id, page_id) in [
            (PAGE, "page", None, Some(PAGE)),
            (CHILD, "content", Some(PAGE), None),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, parent_id, page_id) VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(block_type)
            .bind(parent_id)
            .bind(page_id)
            .execute(&pools.write)
            .await
            .unwrap();
        }
        let mat =
            materializer::Materializer::with_read_pool(pools.write.clone(), pools.read.clone());

        super::spawn_boot_maintenance(&pools, &mat, &healthy_report());
        mat.flush_background()
            .await
            .expect("drain anything boot queued");
        assert_eq!(
            page_id_of(&pools.read, CHILD).await,
            None,
            "boot must not run the vault-wide page_id rebuild"
        );

        let mut jobs = vec![page_ids_backstop_job(&mat)];
        maintenance::run_tick_at(&mut jobs, tokio::time::Instant::now()).await;
        mat.flush_background().await.expect("drain the first tick");
        assert_eq!(
            page_id_of(&pools.read, CHILD).await.as_deref(),
            Some(PAGE),
            "the daemon's first tick must re-derive the stale page_id"
        );
        mat.shutdown();
    }
}

#[cfg(all(test, desktop))]
mod sync_daemon_lifecycle_tests {
    /// Closing the window with *Keep running* on, or minimising it, marks the
    /// app backgrounded. Showing it again wakes the daemon for a round at once.
    #[test]
    fn sync_daemon_goes_on_while_a_computers_window_is_hidden() {
        let app = agaric_sync::foreground::LifecycleHooks::new();
        let daemon = super::sync_daemon_lifecycle(app.clone());
        let mut woken = std::pin::pin!(daemon.wake.notified());
        assert!(!woken.as_mut().enable());

        app.mark_backgrounded();
        assert!(!daemon.is_backgrounded());

        app.mark_foreground();
        assert!(woken.as_mut().enable(), "the shown window wakes the daemon");
    }
}

#[cfg(test)]
mod projected_agenda_midnight_job_tests {
    use super::{maintenance, materializer, projected_agenda_midnight_job};

    /// Boot enqueues its own projected-agenda rebuild, so the job's
    /// first tick, about a minute later, must not enqueue a second. Counted
    /// via `bg_processed` minus the flush barrier.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_first_midnight_tick_after_boot_enqueues_no_rebuild_5420() {
        let dir = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        let mat = materializer::Materializer::new(pool);
        let mut jobs = vec![projected_agenda_midnight_job(&mat)];
        let load = || {
            mat.metrics()
                .bg_processed
                .load(std::sync::atomic::Ordering::Relaxed)
        };
        mat.flush_background()
            .await
            .expect("drain the materializer's startup work");

        let before = load();
        maintenance::run_tick_at(&mut jobs, tokio::time::Instant::now()).await;
        mat.flush_background().await.expect("drain the first tick");
        assert_eq!(
            load() - before,
            1,
            "the first tick must enqueue no rebuild: only the flush barrier runs"
        );
        mat.shutdown();
    }
}

#[cfg(all(test, target_os = "linux"))]
mod capture_permission_tests {
    use super::allow_capture_permission;
    use tauri::webview::{PermissionKind, PermissionResponse};

    /// The only check of the grant: under WebDriver, WebKit answers
    /// `getUserMedia` itself, so no e2e-tauri spec reaches this handler.
    #[test]
    fn grants_the_camera_and_microphone_and_defers_every_other_request() {
        for kind in [PermissionKind::Camera, PermissionKind::Microphone] {
            assert_eq!(
                allow_capture_permission(kind),
                PermissionResponse::Allow,
                "{kind:?}"
            );
        }
        for kind in [
            PermissionKind::DisplayCapture,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
        ] {
            assert_eq!(
                allow_capture_permission(kind),
                PermissionResponse::Default,
                "{kind:?}"
            );
        }
    }
}

#[cfg(test)]
mod self_update_tests {
    use super::{is_agaric_snap, is_google_play_installer, is_windows_apps_path};
    use std::ffi::OsStr;

    #[test]
    fn a_google_play_install_disables_self_update() {
        assert!(is_google_play_installer(Some("com.android.vending")));
    }

    #[test]
    fn a_sideloaded_or_other_store_install_keeps_self_update() {
        // `adb install` records no installer; the system package installer
        // is what a downloaded APK goes through.
        assert!(!is_google_play_installer(None));
        assert!(!is_google_play_installer(Some(
            "com.google.android.packageinstaller"
        )));
        assert!(!is_google_play_installer(Some("org.fdroid.fdroid")));
    }

    #[test]
    fn the_agaric_snap_disables_self_update() {
        assert!(is_agaric_snap(Some(OsStr::new("agaric"))));
    }

    #[test]
    fn a_copy_started_from_another_snap_keeps_self_update() {
        assert!(!is_agaric_snap(Some(OsStr::new("code"))));
        assert!(!is_agaric_snap(None));
    }

    #[test]
    fn a_microsoft_store_install_path_disables_self_update() {
        assert!(is_windows_apps_path(
            r"C:\Program Files\WindowsApps\Agaric_1.0.0.0_x64__8wekyb3d8bbwe\agaric.exe"
        ));
    }

    #[test]
    fn the_windows_apps_component_matches_in_any_case() {
        assert!(is_windows_apps_path(
            r"c:\program files\WINDOWSAPPS\Agaric_1.0.0.0_x64__8wekyb3d8bbwe\agaric.exe"
        ));
    }

    #[test]
    fn an_installer_path_keeps_self_update() {
        assert!(!is_windows_apps_path(r"C:\Program Files\Agaric\agaric.exe"));
        assert!(!is_windows_apps_path(
            r"C:\Users\me\AppData\Local\Agaric\agaric.exe"
        ));
    }

    #[test]
    fn windows_apps_inside_a_longer_name_keeps_self_update() {
        assert!(!is_windows_apps_path(
            r"C:\Users\me\MyWindowsApps\Agaric\agaric.exe"
        ));
        assert!(!is_windows_apps_path(
            r"D:\WindowsAppsBackup\Agaric\agaric.exe"
        ));
    }
}
