# Session 5061 — The backend tests three reviews predicted could not fail

Issue #7588 listed backend tests that were missing or could not fail, each with a mutation predicted to survive. Every prediction was run first. A mutation that survived got a test that kills it; one that was already caught got nothing. No strengthened test went red on unchanged code, so no production bug came out of this.

One production change: `next_catchup_message` takes the silence it allows as a parameter, so a test can pass a short one. Its two callers pass `RECV_TIMEOUT`.

## Sync daemon (`agaric-sync`)

- **The background gate.** The `if lifecycle.is_backgrounded()` branch made never to run survived the daemon's tests. `a_resync_tick_runs_its_round_only_in_the_foreground` drives the real `run_select_loop` backgrounded, then foregrounded. Its second half starts a fresh loop: it does not go through the wake branch.
- **Stale peers.** Three tests retyped the `retain` line of `run_resync_round`; deleting the real line survived. They are replaced by `the_resync_round_evicts_the_peers_mdns_stopped_announcing`, which calls `run_resync_round` and pins the edge: a peer last seen exactly `MDNS_STALE_AFTER` ago goes. At that one instant `mdns_is_reaching_us` still answers yes (`<=`); no failure was found from it.
- **The per-frame timeout.** An untimed receive in `next_catchup_message` survived. `a_catchup_receive_gives_up_on_a_silent_peer` passes a short budget and reads the error's text.
- **Cancel in the send loop.** Removing the per-file check in `receive_request_and_send_files` survived. `receive_request_stops_offering_files_on_cancel` cancels before the first acknowledgement and counts one file sent.

## Retry queue and engine (`agaric-engine`)

- **A lone op superseding itself.** `>=` on the last tie-break survived for the purge gate and the move gate; the tag gate was already caught. Any test that expects a re-enqueue kills it, since the swept op is always in the log, so the purge gate got `sweep_reenqueues_lone_purge_block_not_self_superseded` and the move gate is covered by its tie-break test.
- **A stale `remove_tag` under a later `add_tag`:** only the other order was pinned.
- **A purge far above.** `a.depth < 100` cut to `a.depth < 1` survived, and a grandparent would not kill it: the walk starts at the parent, so one step still reaches it. The test uses a great-grandparent.
- **The tie-break order for tags and moves:** `(created_at, device_id, seq)` survived in both gates; each now has a win and a lose test.
- **`single_author_mixed_op_stream_apply_succeeds`** reads tags back against a model and gives each delete its own stamp. After an add it asserts the tag is held and nothing unknown is, not equality: two tag blocks of one name share a slot, and the generator can make such a pair. An add that wipes the block's other tags is therefore not caught here; the engine's unit tests catch it.
- **`save_pass`:** reading the counters after the collect survived. `a_write_rolled_back_as_the_engines_are_collected_stops_the_pass` reverts a write inside the collector.
- **`commit_with_deltas`:** dropping the revert after a failed commit survived; one assertion in `a_failed_commit_leaves_the_marker_for_the_next_commit_to_clear_6525` kills it.

## Suites that compared nothing (app crate)

- **Links.** Generated text never held a link, so B4, B5 and the bulk-equivalence scenarios compared empty link tables: never inserting a `block_links` row survived all of them. The chains now inject links, B4 runs the inbound rebuilds a pull runs, the bulk seed holds four links, and each asserts the table is not empty. `kind` is compared too.
- **B5's local arm** sends a create or an edit through `apply_op_projected`, as the commands do. The bare helpers it used write no links, and no command calls them for those two ops. That is the kernel the remote arm runs too, so for a create, an edit and the link rows B5 now compares the kernel with itself: its check that some link row exists is what fails when links stop being written. B4 and B6 compare links across paths.
- **B4 rewrote sibling order on both peers before comparing it.** The two `reproject_all_groups` calls are gone and B4 stays green: an import leaves positions converged.
- **Both devices write.** B4's peers each edit one shared block, one adding a page link and one a block reference; both edits and both links must survive.
- **Bulk equivalence** compares `value_list`, seeds two list properties, and panics on a column it cannot read.

## Not done, or already caught

- `compute_reverse_batch_matches_per_op_fold` still compares empty link tables: its seed only appends to the op log and both arms only read.
- `move_sync_proptest` still has one writer: it has no path back from the second device. B4 took the two-writer step.
- The tests that retyped `mcp_set_enabled` were replaced in session 5054's PR.
- The front-matter delete on a merge is already pinned by `apply_page_source_merges_each_property_by_what_either_side_did`.
- The save after a failed projection (`save_held_delta` after `import_and_project_saving`): skipping it is caught by `an_import_whose_projection_failed_has_its_delta_once_its_slots_clear_6521` and `retry_after_a_failed_projection_sweeps_what_the_batch_purged`.
- `put_back_rewound_past_an_import`: removing its call is caught by `a_failed_commit_leaves_the_marker_for_the_next_commit_to_clear_6525`.
- The oracle's column comparisons: each of the eight engine columns of a block compared with itself is caught by `sql_written_behind_the_engine_is_reported_per_column_5628` or `the_task_columns_written_behind_the_engine_are_reported`. Its other comparisons were not mutated; that file is on #7587's list.
- The migration coverage guard still accepts any test with the migration's number in its name. Tightening it needs a parser of Rust test bodies with a self-test and an exception list for seven migrations, and it has no cited defect.

## Ran

Each mutation under `just falsify`, before and after its test. `cargo nextest run` per crate (`agaric-sync`, `agaric-engine`, the three app suites), `just check-be`. The strengthened engine property ran three times at 6000 cases.
