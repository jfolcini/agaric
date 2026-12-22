# Session 4899 — The ways a running app could end up on a replay boot

A launch that finds no `loro.boots_from_saved_rows` marker deletes every `loro_doc_delta` row and rebuilds the engines by replaying the op log. A replayed op is a new engine write under op ids a peer may already hold, so the engines diverge or the next sync reports `OwnHistoryFork`. The brief listed eight findings from reading the code, none reproduced, and no issue. Each started from a test that failed on the predicted assertion.

## What changed

**The rows and the marker (1).** The registry now counts full passes owed (`LoroEngineRegistry::owe_full_pass`). A delta that could not be saved owes one (`write_engines`, `save_held_delta`), and so does a commit that cleared the marker after a rollback rewound an engine past an import. `compact_when_due` runs a pass when one is owed. A full pass exports every engine, not the dirty ones, and deletes every row up to the head it read. The comments that said "the next snapshot pass saves it" were wrong for a space whose rows stay under `DELTA_COMPACTION_BYTES`: no pass ran.

The marker is set again by that full pass only when a commit of this process deleted a marker boot had set (`marker_cleared`), and not while an op is parked in the retry queue. The argument, in `write_pass`'s docs: boot set the marker, so every local op was in an engine; a running app writes an op's engine half in the op's transaction; and the pass leaves a snapshot per engine plus rows committed after its head, each refused unless its engine holds it.

**Not done: an absent marker does not make the check due.** The brief suggested it, and the first build had it. At runtime the marker is absent either because a commit of this process cleared it, which the owed full pass covers, or because boot left it absent. In the second case the next boot replays from the stamps the rows carry, and a blob saved in between holds ops that replay applies a second time, so a pass nobody needs is a cost. `a_check_after_a_failed_heal_leaves_the_op_for_the_next_boot_6525` was red on the first build: the pass stamped the snapshots with the op-log head, past the op item 5 keeps for the next boot.

**A pass after a boot that left ops out moves no stamp.** The same red held for the passes that do run in such a session, before this branch too: a threshold pass or a full pass stamped every row with the op-log head, the next boot's replay started above the op, and that boot set the marker over it (`a_threshold_pass_after_…_6525`, `a_full_pass_after_…_6525`, both red: the engine lacked the op). `recover_at_boot` now tells the registry when its replay or a draft write-back failed (`boot_left_ops_out`), and `write_pass` then writes its blobs under the lowest stamp the rows carry and moves none. The next boot replays from there. A parked op does not set the flag: its retry-queue row is its record, and frozen stamps would replay the whole tail on every boot while it stays parked. `save_engines_then_compact` refuses to prune the op log in such a session (`a_purge_after_a_boot_that_left_ops_out_removes_no_history_6525`, red: the op past the retention window was deleted): the log is the only place that holds those ops.

Boot no longer gives up on a space's rows when the write they depend on is still in `loro_sync_inbox` or `loro_sync_quarantine` (a kill after an import reached the engine and before its projection committed, with a local write on top). `import_with_inbound_blobs` picks the blobs the rows are built on from the blob metadata, rebuilds the engine with them and saves each as a row, because the inbox replay that follows imports them as a no-op and saves nothing.

**Daily snapshot (2).** The maintenance job runs `compact_when_due` before `VACUUM INTO` (`save_engines_and_snapshot`), so no copy is taken between a marker-clearing commit or a failed delta save and the full pass it owes. A session whose boot left the marker absent still copies a vault that replays when restored, for the reason above.

**Purge (3).** `evict_space` takes the transaction's `RevertLog`; the log entry keeps the evicted engine and the map it came from, and `revert_entries` puts it back after the rewind.

**Import into a purged or rewound space (4).** `delta::insert_held_delta` and `save_held_delta` write a delta captured outside the write lock only while the registry's engine for the space holds every op id in it. `loro_sync.rs` belongs to the session on `claude/sync-import-races`; only its four save calls changed.

**Cursor heal (5).** `heal_and_replay` puts a failed heal first in `replay_errors`, so the boot is reported degraded and the marker stays absent.

**Dropped commit (6): not reachable, comments corrected.** rmcp 3.14.0 runs each request handler in a task of its own (`spawn_service_task` in `service.rs`). A peer's `notifications/cancelled` cancels a token the adapter never reads, and dropping the connection future after the grace period does not drop the handler. Tauri commands are spawned and never cancelled, and no `select!` in the materializer or sync wraps `commit_with_deltas`. So nothing rewinds "unless committed"; the two comments in `mcp/server.rs` that said the commit was cancellation safe now say what protects it. `rmcp_adapter.rs`'s `ToolCompletionGuard` docs rest on the same premise (a drop mid-call) and were left alone: the guard is harmless, and removing it is not this item.

**Abort order (7).** `apply_op_with_mode`, `apply_records_in_one_tx` and `commit_with_deltas`' failed-save path rewind the engine before the transaction drops. The order has no test: `WriteTx` releases the writer turn synchronously in `Drop`, and nothing can observe the engine between the two statements. `failed_single_apply_op_rewinds_the_engine_6525` pins that the single-op path rewinds at all.

**Test gaps (8).** `save_all_engines` delegates to a private `save_pass` whose collect step is a parameter, so `a_write_committed_as_the_engines_are_collected_is_above_both_heads_6525` commits a write between the head reads and the export. `a_failed_commit_leaves_the_marker_for_the_next_commit_to_clear_6525` covers `put_back_rewound_past_an_import`. `spawn_periodic_compaction_compacts_a_space_past_the_threshold` had its own 5 s wall-clock budget; it now drives the task and a watcher in one `select!` with no deadline, so a slow machine waits and a task that never compacts is nextest's timeout.

## Windows that stay open

- A kill between a marker-clearing commit, or a failed delta save, and the next compaction check (the five-minute tick, a suspend, the exit): the next boot replays, or finds a gap in the rows and replays.
- The delta of an import that also carried ops of this device's own (the one-time sibling-order migration), rewound, then saved after a full pass read its head and after later writes reused those op ids. `insert_held_delta` compares op ids, not ops.
- A rewind past an import during a replay boot: boot's end sets the marker over the stale row. The full pass is owed, so the window is the same kill-before-the-next-check.
- A session whose boot left the marker absent stays without it, and its daily snapshot is a vault that replays. Every boot replays while an op is parked.
- The daily snapshot also copies a marker-less vault when the owed pass wrote nothing (a rollback or a purge during it) and when a commit cleared the marker between the pass and `VACUUM INTO`.
- After a boot that left ops out, the next boot's replay applies a second time the ops of that session a pass saved: each lands as a new write, over what a peer wrote to the same block since.
- A kill mid-replay, and an op parked at runtime (the marker stays set until the next boot), are as before.
- `export_snapshot`'s format-stamp op is written outside the write lock under this device's peer id; a rewind past it is not flagged by `imported_since`. Read in the code, not reproduced, not changed.

## Existing tests changed

- `spawn_periodic_compaction_compacts_a_space_past_the_threshold`: rewritten as above, same assertion. No other existing test changed.

## Checked

Red before the fix, each on its assertion: the item-1 tests (`cargo nextest run -p agaric-engine -E 'test(_6525)'`), `a_rolled_back_purge_puts_the_evicted_engine_back_6525`, `a_failed_cursor_heal_leaves_the_next_boot_on_the_replay_6525` (`replay_errors` was `[]`), the daily snapshot test (the copy held no snapshot), and the three `…_after_a_failed_heal_leaves_the_op_for_the_next_boot_6525` tests (the engine lacked the op). `just falsify` runs, each red on its test: the held-delta check, the owed pass after a failed save, the single-op rewind, each head read moved after the collect, the marker put-back, the engine put-back in `revert_entries` and at the purge command's call site, the inbound-blob import, the snapshot's compaction check, the flag that freezes the stamps and its call in `recover_at_boot`, and the full pass's row delete.

Mutation, `cargo mutants --in-place --in-diff` in throwaway worktrees, per package. On the first push (106 mutants): `agaric-engine` 71 caught, 7 missed, 7 unviable; `agaric-sync` 8 caught, 7 unviable; `agaric` (6) 1 caught, 2 timed out (`build_maintenance_jobs` returning no job, `run_connection` returning at once: a test waits on each), 3 unviable, one of them `save_engines_and_snapshot` as `()`, which the falsify run above covers. The seven survivors each got a test, checked with `just falsify`: `clear_marker`'s `>`, `take_marker_cleared`, the two `&&` of the marker in `write_pass`, the two `&&` in `inbound_blobs_rows_are_built_on`, and `needs_index` in `import_spaces` (the `||` went with the simplification). On the lines added since (15): `agaric-engine` 10 caught, 3 unviable; `agaric-sync` 1 caught, 1 unviable. Nothing went to `mutation-accepted.tsv`.

Independent review (`review-branch`, on the first push): four findings. The blocking one was the absent-marker pass above, found here at the same time and fixed as described. The full pass's row delete had no test: `a_full_pass_does_not_set_a_marker_boot_left_absent_6525` now fails without it. The daily snapshot's remaining windows are listed above and in the function's doc. The mutation counts were missing: above. Its second look, on the two behaviour changes, found nothing blocking and one note, the op-log purge after a boot that left ops out, fixed as described.

`cargo nextest run --workspace` on the first build: 8598 of 8599 passed, the failure a fixture that the dropped absent-marker rule had broken. The pre-push verify on the last push: 6685 passed. `just clippy` clean, `just gen-sqlx` for the three new queries. `just e2e-related` picks the whole bridge and WebdriverIO lanes (boot and the maintenance daemon changed), which are CI's.

Reviewer bot (`agaric-reviewer`), approved with two notes, both fixed in the first minutes of the run: a full pass that found an op parked consumed the marker flag without setting the marker, so no later full pass of the session could (`a_full_pass_with_an_op_parked_leaves_the_marker_to_a_later_one_6525`, red on the last assertion); and a warn text in `loro_sync.rs` still named "the next snapshot pass".
