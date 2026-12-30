# Session 5543 — Every Rust test under two seconds

The maintainer asked for every slow test to be fixed. Slow meant over 2 s alone on a quiet machine. The whole workspace suite was run once to find candidates, then the candidates one at a time (`cargo nextest run --workspace -j1 -E '…'`). About 110 tests were over 2 s; none is now. The full suite went from 464 s to between 313 and 345 s in three runs on the same four cores.

**What took the time, and what was done:**

- **Waiting for a clock.** The tests now wait for the event. What proves an absence keeps a fixed wait, but a shorter one.
- **Set-up far larger than the limit under test.** The limit is lowered through `with_lowered_cap`, which now also reaches the background queue, the import chunks, the draft flush and the recovery query. It is one task-local value: a test that lowers it lowers every hooked limit inside.
- **Random cases.** The property is divided with `in_parts!`; the total of cases is unchanged. A part draws its own cases, so how long the slowest takes varies with the draw. The twelve seeds of `random_command_sequences_…_6522` are a list, and four of them were exchanged so that each part alone reaches what the test asserts was reached.
- **Unoptimised crates.** Session 5478 already compiles Loro, QUIC and JSON with optimisation in the dev profile. "Optimised crates" below means nothing more was needed. The same for sqlx gained nothing.

**In the app, for tests only:** the mirror looks for pages every 0.5 s, not 2 s, and an endpoint assumes a round trip of 10 ms until it has measured one. An endpoint that closes after a dial nobody answered waits several assumed round trips. A relay is now passed on as a `RelayConfig`, which holds its ports; the app passes the same relay as before.

**Conformance fixtures** are dealt to the parts by size, except when they are updated. An update changes the sizes, so parts that dealt by size left some fixtures to nobody and passed.

**`nextest.toml`:** the longer limits for tests that are now fast are gone, among them the whole entry of the `ci` profile. Only tests that are `#[ignore]`d keep one.

**Seconds alone, before and after.** Where a row has several tests, or a test has several parts, "before" is the range and "after" is the slowest.

| Test | Before | After | How |
|---|---|---|---|
| `nothing_written_on_pages_another_device_moves_is_lost_7775` | 28.2 | 1.3 | divided into 24 |
| `any_history_across_the_conversion_ends_in_one_vault_7901` | 26.5 | 1.5 | divided into 4, optimised crates |
| `two_devices_that_both_move_pages_between_three_spaces_converge_7586` | 24.4 | 1.5 | divided into 16 |
| `a_replace_across_a_thousand_blocks_is_searchable_once_settled` | 24.2 | 1.5 | lower cap on the background queue, and 100 blocks, not 1,000 |
| `edits_from_both_sides_converge_with_no_duplicate_and_each_ingest_undoes` | 23.8 | 1.5 | divided into 22 |
| `a_peer_converges_wherever_its_pulls_end_5712` | 17.8 | 1.7 | divided into 12 |
| `an_import_of_a_thousand_dated_tasks_is_whole_once_settled` | 17.4 | 1.2 | lower cap on the background queue, and 100 blocks, not 1,000 |
| `n_way_concurrent_mixed_streams_all_to_all_converges` | 14.8 | 1.1 | divided into 3, optimised crates |
| `a_batch_of_a_thousand_then_a_date_on_each_is_whole_once_settled` | 14.5 | 1.1 | lower cap on the background queue, and 100 blocks, not 1,000 |
| `three_devices_lose_nothing_in_everyday_use` | 13.5 | 1.8 | divided into 8 |
| `b4_two_peer_snapshot_exchange_converges_sql` | 13.2 | 1.9 | divided into 16 |
| `on_one_device_no_undo_or_redo_is_replayed` | 12.1 | 1.1 | divided into 8 |
| `mock_matches_backend_on_fixed_seed_op_chains_6567` | 12.0 | 1.0 | divided into 16 |
| `n_way_merge_is_topology_independent` | 11.2 | 1.1 | divided into 2, optimised crates |
| `hundreds_of_lines_are_within_one_undo_and_copied` | 10.1 | 0.3 | lower cap, and 26 lines, not 900 |
| `conformance_fixtures_match_backend` | 9.9 | 1.7 | divided into 40 by size of fixture; the largest runs half its read steps in each of two |
| `a_loro_payload_of_any_size_arrives_as_sent` | 9.5 | 1.0 | the bytes are repeated, not drawn one by one; divided into 2 |
| `a_space_deleted_while_another_device_put_a_page_in_it_comes_back_7901` | 9.1 | 0.6 | one test per case |
| `a_restored_export_is_the_space_it_was_exported_from` | 9.0 | 1.7 | divided into 6 |
| `what_a_made_of_what_b_wrote_after_both_moved_stays_7775` | 9.0 | 0.9 | one test per kind of change |
| `a_snapshot_past_the_old_frame_cap_syncs_over_quic_5761` | 8.9 | 0.1 | lower cap: a smaller snapshot is over it |
| `two_devices_lose_nothing_in_everyday_use` | 8.9 | 1.8 | divided into 5 |
| `a_fresh_device_pulls_a_vault_several_op_batches_long_5739` | 8.8 | 1.3 | lower cap on a batch (session 5478) |
| `a_loro_payload_at_each_boundary_arrives_as_sent` | 8.7 | 0.3 | the bytes are repeated, not computed one by one; the cap has a test of its own, with a lower cap |
| `what_was_written_on_a_page_another_device_moved_is_there_7901` | 8.0 | 1.4 | optimised crates |
| `renames_and_merges_interleaved_with_writes_undo_cleanly_5841` | 6.8 | 1.4 | divided into 5 |
| `three_peers_converge_and_an_unrevived_delete_holds` | 6.5 | 1.0 | optimised crates |
| `random_command_sequences_leave_nothing_for_the_page_id_rebuild_6522` | 6.5 | 1.2 | divided into 4 |
| `every_mirrored_file_saved_with_crlf_and_a_bom_reads_back_with_no_op`, `every_mirrored_file_saved_with_a_bom_reads_back_with_no_op`, `every_mirrored_file_saved_with_crlf_reads_back_with_no_op` | 5.8 to 6.3 | 1.4 | divided into 3 |
| `every_descendants_cte_keeps_depth_cap` | 6.3 | 0.8 | optimised regex (session 5478) |
| `a_create_delete_or_restore_undone_in_the_trash_leaves_the_block_there_7851` | 5.2 | 1.1 | one test each |
| `closing_without_an_icon_lets_the_page_save_first`, `quitting_a_second_time_does_not_wait_for_the_page`, `the_app_ends_when_the_page_has_saved`, `macos_waits_the_limit_for_a_page_that_never_answers`, `macos_is_answered_though_the_app_does_not_end` | 2.1 to 5.1 | 1.1 | the mock runtime handles one message a second, so the test asks on its own thread; a limit of 0.5 s, not 2 s |
| `the_endpoint_follows_the_bind_decision_and_then_syncs_6526` | 4.9 | 1.9 | optimised crates |
| `snapshot_all_engines_during_concurrent_writes_2205` | 4.8 | 0.0 | divided into 4 |
| `settle_answers_once_the_change_feed_has_sent_everything` | 4.7 | 0.6 | waits for the next event, not for 4 s |
| `import_markdown_multi_chunk_tree_matches_single_chunk`, `import_markdown_commits_chunks_visible_to_separate_reader_662`, `import_bibliography_chunking_boundary_imports_all_entries_1454` | 2.9 to 4.2 | 0.2 | lower cap on a chunk |
| `replay_of_several_hundred_ops_sheds_no_background_task` | 4.2 | 0.2 | lower cap on the queue, and 20 ops, not 450 |
| `closing_ends_the_app_at_once_while_no_page_listens` | 4.1 | 1.0 | the same, and one test per case |
| `children_commute_and_de_morgan_holds`, `a_filter_and_its_negation_split_the_space`, `a_double_negation_changes_nothing`, `groups_and_summaries_are_the_references`, `a_random_filter_returns_what_the_reference_says`, `the_pages_joined_are_the_whole_answer_in_order` | 2.0 to 3.9 | 1.2 | divided into 4 |
| `recover_at_boot_handles_more_than_999_drafts` | 3.8 | 0.1 | lower cap on a chunk, and 7 drafts, not 1,100 |
| `new_scheme_slot_stream_keeps_dense_positions_contiguous`, `n_way_mid_stream_snapshot_converges`, `n_way_randomized_isolation_reorder_converges`, `each_kind_of_write_outlives_an_older_removal_7901`, `two_device_concurrent_move_loro_lww_wins`, `two_device_concurrent_edit_same_block_loro_converges`, `two_device_concurrent_tag_ops_loro_converges`, `two_device_concurrent_set_property_typed_lww_converges`, `two_device_concurrent_set_property_loro_lww_wins` | 2.2 to 3.7 | 0.9 | optimised crates |
| `daemon_branch_b_dispatches_all_peers_in_round`, `daemon_branch_b_local_change_triggers_sync_attempt`, `daemon_branch_b_dials_the_scanned_host_with_an_empty_discovered_map_4037`, `daemon_branch_b_dials_discovered_unpaired_peer_while_pairing_pending_3533`, `daemon_branch_c_resync_timer_attempts_overdue_peer` | 3.3 | 0.4 | the endpoint assumes a shorter round trip in tests, so it closes sooner |
| `set_on_tagged_blocks_over_one_undo_is_refused_6755` | 3.3 | 0.2 | lower cap (session 5511) |
| `a_scanned_host_with_no_reachable_address_pairs_through_the_relay_7414` | 3.2 | 0.4 | the relay's own ports are used, so no probe of the default ones has to time out |
| `lan_only_endpoint_resolves_no_hostnames`, `lan_only_endpoint_never_looks_for_a_relay`, `lan_only_endpoint_publishes_only_private_addresses`, `the_services_endpoint_resolves_no_hostnames` | 3.0 to 3.1 | 1.1 | looks for 1 s, not 3 s, at what must not happen |
| `a_background_task_waits_out_a_busy_writer` | 3.0 | 1.2 | the writer is held for 1.2 s, not 3 s: still twice the retries it has to outlast |
| `issue2593_oversized_op_record_replicates_over_real_socket` | 3.0 | 0.6 | lower cap: a smaller op is over it |
| `a_template_over_the_op_cap_creates_an_empty_day` | 3.0 | 0.2 | lower cap |
| `anchored_and_untouched_blocks_keep_their_ids` | 3.0 | 1.1 | divided into 2 |
| `a_removed_tag_undone_in_the_trash_is_back_on_both_devices_7851`, `an_added_file_undone_in_the_trash_is_gone_on_both_devices_7851`, `an_added_tag_undone_in_the_trash_is_gone_on_both_devices_7851`, `a_removed_file_undone_in_the_trash_is_back_on_both_devices_7851`, `a_first_property_undone_in_the_trash_is_gone_on_both_devices_7851`, `a_renamed_file_undone_in_the_trash_has_its_name_back_on_both_devices_7851`, `a_changed_property_undone_in_the_trash_is_back_on_both_devices_7851`, `a_deleted_property_undone_in_the_trash_is_back_on_both_devices_7851` | 2.4 to 2.9 | 1.6 | optimised crates |
| `undo_does_not_make_a_text_longer_than_a_block_holds` | 2.9 | 0.9 | one test per case |
| `draft_recovery_at_10k_ops` | 2.9 | 0.3 | 1,000 ops, not 10,000: the query plan is what shows a scan |
| `b5_local_command_path_matches_remote_apply_op_tx`, `b3_boot_replay_is_idempotent` | 2.3 to 2.8 | 1.2 | divided into 2 |
| `issue2141_n_devices_converge_round_robin_over_real_loopback_tls` | 2.8 | 1.3 | one test for three devices, one for four |
| `attachment_send_streams_without_full_vec_materialization` | 2.8 | 0.8 | the bytes are repeated, not computed one by one |
| `incremental_fts_writers_leave_what_a_rebuild_produces` | 2.6 | 1.1 | divided into 2 |
| `a_copy_is_whole_while_connections_open_and_close_on_the_template` | 2.5 | 1.2 | divided into 2 |
| `the_mirror_writes_a_page_into_the_chosen_folder` | 2.5 | 0.9 | the mirror's tick is shorter in tests |
| `a_paste_into_a_blocks_text_lands_where_the_clipboard_belongs`, `b6_derived_state_reconciles_with_a_from_base_rebuild`, `b2_apply_round_trip_position_matches_engine_rank`, `a_file_without_its_anchors_is_the_buffer_by_its_line_ids` | 2.0 to 2.4 | 1.6 | optimised crates |
| `saving_a_pages_own_document_by_its_line_ids_writes_nothing`, `a_rearranged_source_lands_its_tree_with_the_fewest_moves` | 2.3 | 1.1 | divided into 2 |
| `stable_messages_pin_real_call_sites` | 2.3 | 1.3 | the search for each message stops at its second use |
| `the_resync_round_redials_a_pairing_peer_that_was_not_listening_yet_6451` | 2.1 | 0.3 | the endpoint assumes a shorter round trip in tests, so it closes sooner |
| `export_client_never_uses_the_system_proxy`, `link_fetch_client_never_uses_the_system_proxy` | 2.1 | 0.1 | the answer has come, so nothing is left to wait for |
| `flush_all_drafts_inner_caps_at_1000` | 2.1 | 0.1 | lower cap |
| `emits_and_sends_stay_in_the_callers_trace` | 2.1 | 1.0 | one test each |

**The seconds depend on the machine.** The cloud machine behind this table was replaced by one about 1.4 times slower before the branch was finished. There, 20 of these tests take 2.0 to 2.7 s alone, among them `three_devices_lose_nothing_in_everyday_use`, `b4_two_peer_snapshot_exchange_converges_sql`, the undo in the trash of 7851 and two of the conformance parts. Four of them, run in turn from the builds before and after the merge of `main`, took the same time in both. The 13 tests that came in with #8126 take 0.3 s at most.

**Shown red.** Each changed test was run with a fault planted in the code it is for. Some of them:

| Test | Fault |
|---|---|
| the large batches, and the replay longer than the queue | one task per op again, so the queue sheds |
| `import_markdown_commits_chunks_visible_to_separate_reader_662` | one transaction for the whole import |
| `recover_at_boot_handles_more_drafts_than_one_query_binds` | only the first chunk is asked for |
| `lines_within_one_undo_are_copied`, `a_template_over_the_op_cap_creates_an_empty_day` | a quarter of the limit, and no limit |
| `a_snapshot_past_the_frame_cap_as_json_syncs_over_quic_5761` | the snapshot goes as JSON |
| `a_loro_payload_of_the_cap_arrives_as_sent` | `>` becomes `>=`, once at the sender and once at the receiver |
| the four "no hostnames, no relay" guards | the default relay mode |
| `settle_answers_once_the_change_feed_has_sent_everything` | the settle does not wait for the feed |
| the tray tests | the answer is lost; the app ends at once; the limit never fires |
| `conformance_fixtures_match_backend` | a wrong answer to one read step reddens only the half that runs it |
| the two-device, move and everyday histories | a projection that writes nothing |
| the `n_way` properties | the index is not rebuilt after an import |
| `any_history_across_the_conversion_ends_in_one_vault_7901` | the second copy of a page goes without its blocks |

A fault that many cases show reddens every part of a divided property. A rarer one reddens some: 2 of 4 for `any_history_…_7901`, `part_0` of 2 for `b3_boot_replay_is_idempotent`. Of the 40 conformance parts, two faults together redden 36; the other four hold no fixture they reach.

The tests whose waits changed passed 60 of 60 with the processor busy. The full suite, the doc-tests and `just clippy` pass; the MCP smoke tests passed before the last review fixes.
