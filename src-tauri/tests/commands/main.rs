// Test and bench bodies are exempt from the 70-code-line ceiling.
#![allow(clippy::too_many_lines)]
//! Domain command tests — one integration-test binary for the
//! 25 per-domain suites that used to live in `src/commands/tests/`.
//!
//! Consolidated rather than one binary per file: each integration-test root is its
//! own crate that links `agaric_lib` afresh, so 25 roots would multiply link
//! time by 25 for no isolation the module tree does not already give.
//!
//! The shared fixture (`common`) stays in the lib behind the `test-util`
//! feature — `crate::integration_tests` and `crate::mcp::tools_ro::tests` still
//! consume it from inside the lib, and duplicating it here would fork it.
//! [`prelude`] re-exports it alongside the names the old
//! `use super::super::*;` glob pulled in from inside `commands`.

mod prelude;

mod agenda_cmd_tests;
mod attachment_engine_tests;
mod batch_create_rerank_tests;
mod batch_edit_tests;
mod bibliography_cmd_tests;
mod block_cmd_tests;
mod block_ref_link_tests;
mod canvas_cmd_tests;
mod compaction_cmd_tests;
mod copied_files_tests;
mod edge_case_tests;
mod engine_delta_tests;
mod engine_parity_tests;
mod export_import_proptest;
mod glob_filter_tests;
mod heading_link_tests;
mod history_cmd_tests;
mod import_stored_construct_tests;
mod integrations_cmd_tests;
mod large_batch_fanout_tests;
mod list_pages_with_metadata_tests;
mod mcp_agents_tests;
mod meeting_cmd_tests;
mod metadata_filter_tests;
mod name_key_tests;
mod obsidian_embed_tests;
mod page_alias_ops_tests;
mod page_cmd_tests;
mod page_create_scaling_tests;
mod page_front_matter_tests;
mod page_reimport_tests;
mod pages_filter_primitive_conformance_tests;
mod pages_metadata_conformance_tests;
mod pages_orphan_conformance_tests;
mod pages_path_glob_conformance_tests;
mod pages_tag_property_conformance_tests;
mod paste_blocks_tests;
mod property_cmd_tests;
mod property_datetime_cmd_tests;
mod property_description_cmd_tests;
mod property_key_cmd_tests;
mod property_line_tests;
mod property_list_cmd_tests;
mod property_list_edit_cmd_tests;
mod property_option_cmd_tests;
mod property_type_cmd_tests;
mod property_unfit_cmd_tests;
mod property_unfit_convert_cmd_tests;
mod property_unfit_move_cmd_tests;
mod query_cmd_tests;
mod removed_picture_tests;
mod repeat_cancel_tests;
mod repeat_lines_tests;
mod restore_placement_tests;
mod saved_view_tests;
mod search_blocks_struct_tests;
mod snapshot_tests;
mod space_move_cmd_tests;
mod split_merge_cmd_tests;
mod status_cmd_tests;
mod sync_cmd_tests;
mod tag_cmd_tests;
mod tag_defaults_cmd_tests;
mod tag_page_import_tests;
mod tag_pages_cmd_tests;
mod tag_properties_cmd_tests;
mod tag_references_cmd_tests;
mod toggle_filter_tests;
mod undo_redo_tests;
