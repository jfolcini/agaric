//! Every Tauri command the frontend can call, and the TypeScript bindings
//! generated from that list.

/// Single source of truth for the list of Tauri commands exposed to the
/// frontend.
///
/// Both [`crate::run`] and `specta_tests::specta_builder` expand this macro,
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
/// the same list serves [`crate::headless`] on `MockRuntime`.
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
            $crate::commands::blocks::queries::search_trash,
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
            // What WebKitGTK keeps from the page of a paste or a drop
            $crate::commands::gtk_clipboard::read_outside_files::<tauri::Wry>,
            $crate::commands::gtk_clipboard::read_primary_selection::<tauri::Wry>,
            // Whether a system-wide shortcut reaches an app in the background
            $crate::commands::desktop::get_on_wayland,
            // Misspelt words marked in the user's languages
            $crate::commands::desktop::set_spell_check_language::<tauri::Wry>,
            // The Markdown mirror
            $crate::commands::mirror::pick_mirror_folder::<tauri::Wry>,
            $crate::commands::mirror::set_mirror_folder,
            $crate::commands::mirror::set_mirror_read_back,
            $crate::commands::mirror::set_mirror_copy_files,
            $crate::commands::mirror::set_mirror_ask_mass_change,
            $crate::commands::mirror::set_mirror_space,
            $crate::commands::mirror::get_mirror_status,
            $crate::commands::mirror::preview_mirror_adoption,
            $crate::commands::mirror::adopt_mirror_folder,
            $crate::commands::mirror::list_adoption_folder::<tauri::Wry>,
            $crate::commands::mirror::read_adoption_file::<tauri::Wry>,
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
            $crate::commands::attachments::check_attachment_file::<tauri::Wry>,
            $crate::commands::attachments::delete_attachment::<tauri::Wry>,
            $crate::commands::attachments::delete_removed_pictures,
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
            // The space export's ZIP, whose attachments never pass the webview
            $crate::commands::export_zip::save_export_zip::<tauri::Wry>,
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
    /// in the `agaric_commands!` macro above; this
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
