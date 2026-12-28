# Session 5408 — Slow Rust tests that paid for their set-up again and again, and a checkout that waited out its job

What session 5397 left: the tests whose files the one-document work was changing, a CI checkout that hung, and a bench without a budget. The rule was the same: no test gets faster by checking less.

**Rust tests.** Seconds, each test alone on an idle box:

| Test | Before | After |
|---|---|---|
| `nothing_written_on_pages_another_device_moves_is_lost_7775` | 21.2 | 12.4 |
| `two_devices_that_both_move_pages_between_three_spaces_converge_7586` | 19.9 | 11.2 |
| `a_loro_payload_at_each_boundary_arrives_as_sent` | 6.4 | 3.6 |
| `move_beyond_one_undo_is_refused` | 6.2 | 0.10 |
| `a_loro_payload_of_any_size_arrives_as_sent` | 5.8 | 3.1 |
| `disconnect_signal_drops_after_grace_period_when_call_hangs` | 5.05 | 0.06 |
| `spawn_periodic_compaction_compacts_a_space_past_the_threshold` | 4.3 | 1.05 |
| `a_write_one_undo_cannot_take_back_is_refused_7857` | 4.0 | 0.17 |
| `batch_over_one_undo_is_refused_5399` | 3.3 | 0.09 |
| `snapshot_all_engines_during_concurrent_writes_2205` | killed at 60 | 1 to 3 |

- The two-device proptests built the same two vaults for each of their 48 cases. They build them once and each case opens a copy. Cases and seed are unchanged; with one planted bug, the old and the new version failed on the same seeds and shrank to the same histories.
- The payload tests spent their time making bytes, not sending them.
- The three refusals wrote thousands of ops to pass the cap of one undo. They lower it with `with_lowered_cap`, which the commands now read through `one_undo_cap`. `set_on_tagged_blocks_over_one_undo_is_refused_6755` still holds the real cap.
- The MCP grace period runs on a paused clock, and asserts the whole period where it used to allow 200 ms less.
- The compaction test passes its threshold with a few long texts where it wrote over a thousand short ones.
- The snapshot race passed in the full suite and never ended alone: its two writers had no bound, so on an idle box the documents grew faster than the exports. Each pass now has new documents, and its writers stop when the snapshot returns. A fixed batch of writes per pass was tried first and dropped: most exports then fell before or after the batch. Now every one of 40 has a writer still writing. It goes red when the pass skips a document that is being written to.

**CI checkout.** In run 52216676835 a `git fetch` received nothing until the job's three-minute limit. `GIT_HTTP_LOW_SPEED_LIMIT` and `GIT_HTTP_LOW_SPEED_TIME` make git give up after 30 seconds, and `actions/checkout` then tries again, three times in all. Checked by running the pinned action against a server that stalls the first fetch: with the variables it succeeded after 50 seconds, without them it was still waiting at 75. They sit in the workflow-level `env` of `_validate.yml` and `e2e-tauri-weekly.yml`, so every checkout there has them.

**Bench.** `advanced_query_sorted` has a budget of 200 ms: CI measured 15.57 and 38.19 ms (runs 52023747575 and 52150227994), and 200 is the smallest step at least three times the worse one.

**Left slow, for what they do:**

- `any_history_across_the_conversion_ends_in_one_vault_7901`, `move_sync_proptest`, `everyday_history`, the n-way proptests and what remains of the two-device ones: their time is the commands, pulls and merges of their histories.
- `what_a_made_of_what_b_wrote…` and `a_space_deleted_while…`: a shared set-up would save under two seconds each.
- The tray tests, `settle_answers_once…`, the tests that no hostname is resolved, and `a_background_task_waits_out_a_busy_writer`: the wait is what they check.
- `daemon_branch_b` and `daemon_branch_c`: about three seconds, which look like iroh closing an endpoint with an unanswered dial. Not confirmed.
