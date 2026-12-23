# Session 5087 — the apply cursor stops at the end of the log

`e2e-tauri/editor-durability.e2e.ts`'s compaction test read `{ cursor: 45, frontier: 0 }` once, on #7714 (job 158516160328), where it expects `{ cursor: 0, frontier: 0 }`. The brief guessed a queued `ApplyOp` task. It was a snapshot pass.

## The cause

`compact_when_due` reads the op-log head, waits for the background queue to drain, and then writes that head as the cursor (`advance_cursor_once_drained`). The 5-minute tick, the maintenance daemon's `daily_snapshot` job, suspend and exit all run it. *Compact now* emptied the log and clamped the cursor to 0 during that wait, and the pass then wrote 45 back: `advance_apply_cursor` was `MAX(cursor, seq)` with nothing that tied `seq` to the log.

The failed run's app log (the `e2e-tauri-diagnostics` artifact) has the app booting at 10:47:44.257 and the purge running from 10:47:49.2826 to .2859. Under the e2e sandbox the maintenance daemon first ticks five seconds after boot, and its queue work shows at .2953. A user build meets the same pass a minute after launch, hourly, every five minutes and at exit.

No `main` run since 9 December failed the real-backend lane (146 green `ci.yml` runs, and none of the 19 red ones in that job), and none of the six other red PR runs of the lane was this assertion.

## What a person can lose

Nothing. `prune` records the device's highest seq in `app_settings` in the purge's transaction and `next_seq_for_device` counts on from it, so the ops after a purge get seqs above the stale cursor, and boot's `seq > cursor` walk selects the same rows as with a cursor of 0. A restart before the next op logs "impossible-state corruption" once, as `read_apply_cursor` resets the cursor. The state does not heal by waiting, only at the next op's pass or the next boot, so the spec could not wait it out.

## The fix

`advance_apply_cursor` stops at the newest locally-authored op, in the one statement that writes the cursor: the ceiling compaction's clamp and boot's `read_apply_cursor` use. Its other two callers (`ApplyOp`, `BatchApplyOps`) take the same ceiling. They carry a record loaded earlier too; boot's run before anything can compact, the retry sweeper's can cross a purge. The clamp, the boot reset and the boot heal only lower the cursor. Compaction resets nothing else a late writer could undo: the seq high-water mark only rises, and the row stamps in `loro_doc_state` may stand above an emptied log by design.

The statement's subquery is the min/max walk of `idx_op_log_seq` (`SEARCH op_log USING INDEX idx_op_log_seq`), once per replay chunk or pass. No SLO probe or perf gate times it.

## Tests

- `a_pass_that_read_the_head_before_a_purge_leaves_the_cursor_on_the_log_6518` (`tests/commands/compaction_cmd_tests.rs`) polls `compact_when_due` by hand until the consumer has counted its drain request, runs `save_engines_then_compact`, then lets the pass finish. Red on `main`'s code: `(3, 0)` against `(0, 0)`. `just test-be -E 'test(a_pass_that_read_the_head_before_a_purge)'`. It runs on a current-thread runtime on purpose: on a multi-thread one the consumer can answer the drain inside the same poll, the pass writes before the purge, and the test passes with the fix reverted.
- Three in `agaric-engine/src/apply/cursor_guard_tests.rs` pin each term of the statement. Mutations of it, each caught by the assertion named: no ceiling (`advance_stops_at_the_newest_local_op`, 101 against 1; the empty-log one, 7 against 0; the pass test); the ceiling counting replicated rows (`advance_stops_at_the_newest_local_op`, 101 against 1); no `COALESCE` (`advance_over_an_empty_log_leaves_the_cursor_at_zero`, on its `expect`); no outer `MAX` (`advance_to_a_lower_seq_leaves_the_cursor`, 1 against 2).
- Edited assertion: `delete_restore_local_matches_remote` expected the cursor at 4 after applying two ops it mints without log rows. It now expects 2, the log's head, and still tells the advancing drive from the other, which stays at 0.

Ran: the whole workspace suite once with the fix (8853 passed, the one failure being the assertion above), the cursor-named tests after each later edit, and `just clippy`.

Seen and left: compaction does not look at `materializer_retry_queue`, so it can delete the log row of an op parked there, which the sweeper then retires as missing. Not reproduced.
