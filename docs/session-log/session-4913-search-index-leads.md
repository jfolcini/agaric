# Session 4913 — Six search-index and link-repair leads

A review by reading left six leads, none reproduced. Each got a test that failed on the predicted assertion before any code changed; all six turned out real. No issue exists for them, so the PR body carries the evidence.

## What was wrong, and the fix

1. **A full FTS rebuild doubled a block's row.** `rebuild_fts_index` clears the index, reads every block, then refills in chunks, each chunk inserting without deleting. A cohort repair (`reindex_fts_for_ids`, run inline by the apply path and by commands, so beside the background queue's rebuild) that commits between the clear and the refill leaves two rows. Each chunk now inserts only the ids that have no row. The first fix deleted the chunk's ids before inserting; the review showed that replaces a row a repair wrote after the rebuild's read with the rebuild's older text. The two rebuild bodies differed only in which pool read, so the single-pool one now calls the split one (its own commit).
2. **The vault-wide link re-derive skipped token-less blocks.** `reindex_every_linking_block` selected on `content LIKE '%[[%' OR '%((%'`, so a block whose last link token went kept its `block_links` rows through boot's re-derive and the integrity check's Rebuild. It now also selects every live block that is a `source_id`. Tombstoned sources stay out: reindexing one diffs its edges away.
3. **The repair of a restored cohort was not durable.** The link and FTS repair of the blocks a restore un-deletes runs after the commit and only logs a failure, and boot fans out again for the seed alone. Every restoring transaction now seeds `ReindexBlockLinks` and `UpdateFtsBlock` retry rows for the cohort and its ancestor chain (`seed_restored_cohort_repairs_tx`: the apply kernel, both restore commands, undo), and the repair clears them once it has succeeded. No threshold: the seed is one `json_each` insert, and the sweeper drains whatever a kill leaves.
4. **A new token did not re-ask about cached misses.** "Nothing there" is cached for 30 minutes like any answer, and the frontend's refetch after a save reads that cache. `set_integration_inner` now forgets the cached misses (`issue_state_fetched_at_ms = 0`), all hosts': one more request each is cheaper than a host filter in SQL. The mock keeps no such cache.
5. **`agaric-mcp` outlived the socket.** `bridge()` returns when the socket closes, but `#[tokio::main]` then drops the runtime, which waits for tokio's stdin read on a blocking thread nothing can cancel. `main` now builds the runtime itself and ends with `shutdown_background()`.
6. **The split page-id rebuild overwrote a concurrent move.** It computed its diff on the read pool and applied it later; a move that committed in between went back to its old page, and a move enqueues no rebuild to repair it. The read now only decides whether anything is stale (an up-to-date vault still takes no writer lock); what is written is computed again under the lock by `rebuild_page_ids`. A row-level compare-and-set was rejected: a move can change a row's ancestry and leave its own `page_id` as it was.

## Reds

Each ran before its fix and failed on the assertion named. `-p` is the inner loop; the store and engine tests are in those crates, item 4's in `agaric-tests`, the rest in the app crate.

1. `cargo nextest run -p agaric-store -E 'test(rebuild_fts_index_split_keeps_the_row_a_repair_wrote_meanwhile)'`: two rows where one is expected. Against the first fix (delete, then insert) it fails with `["alpha content"]` for `["beta content"]`.
2. `cargo nextest run -p agaric-store -E 'test(rederive_block_links_drops_the_edge_of_a_block_with_no_token_left)'`: `left: 1, right: 0`.
3. `cargo nextest run -p agaric-engine -E 'test(a_committed_restore_owes_every_restored_block) | test(a_restore_whose_repair_failed_still_owes_it)'`: `left: []` against the owed rows. `a_restore_whose_repair_ran_owes_nothing` pins the clear: it fails when either clear is emptied, and when the link clear takes the cohort without its ancestor chain. The call sites: `cargo nextest run -p agaric --lib -E 'test(a_restore_command_owes_the_search_repair_it_could_not_run) | test(undoing_a_delete_owes_the_search_repair_it_could_not_run)'`, each red with its seed line removed.
4. `cargo nextest run -p agaric-tests -E 'test(saving_a_token_asks_again_about_the_links_the_last_one_could_not_see)'`: the private issue is missing from the second answer. In the store, `a_forgotten_miss_is_asked_about_again_and_a_found_status_is_not`.
5. `cargo build --bin agaric-mcp && cargo nextest run -p agaric --lib --features ci-smoke -E 'test(stub_binary_exits_when_the_app_closes_the_socket)'`: `left: None, right: Some(0)` after its 10 s.
6. `cargo nextest run -p agaric-store -E 'test(rebuild_page_ids_split_keeps_a_move_that_commits_after_its_read)'`: `left: Some("OLDPG01"), right: Some("NEWPG01")`.

## Review

The independent `review-branch` run reproduced every red and found five things:

- `dynamic-sql-baseline.txt` did not count `forget_misses`' runtime query, which fails the manual-stage hook CI's `lint` runs. Fixed: baseline re-anchored.
- Item 1's delete-then-insert overwrote a row a repair wrote after the rebuild's read. Fixed as above; the test now asserts the text, and fails against both the original code and the first fix.
- `ReverseCohortFanout::apply`'s doc still sent a restored block left wrong to "the next rebuild". Fixed.
- This log named no red commands. Fixed: the section above.
- No durability test restored a block under a tombstoned parent, so nothing pinned that the ancestor chain's rows are cleared. Fixed: `a_restore_whose_repair_ran_owes_nothing` also restores a child.

Its note that a kill before the repair leaves the blocks that mention a restored page un-indexed is outside the brief (descendants); `seed_restored_cohort_repairs_tx`'s doc now says so.

## Mutants

cargo-mutants 27.1.0 over the branch diff, per package (the app crate with `--test-package agaric --test-package agaric-tests`): 24 mutants, 20 caught, 4 unviable, none missed, none accepted. `agaric-store` 10 of 10 caught; `agaric-engine` 4 caught and 1 unviable; the app crate 6 caught and 3 unviable. The first pass left one alive, a no-op `forget_misses`, which only the app's test crate pinned: the store test above kills it.

## Traps

- A test that must stop a rebuild between its read and its write holds the writer's turn (`begin_immediate_logged`) and watches a one-connection lazy read pool go idle; a test that must stop it after its clear holds that pool's only connection. To make a rebuild read what it would have read before a commit, open a read transaction on that held connection first: the pool hands it back with its snapshot.
- `DROP TABLE fts_blocks` makes the post-commit FTS repair fail without touching the restore's transaction, which is how the tests see the rows a kill would leave.
- The stub-binary tests need `cargo build --bin agaric-mcp` first and `--features ci-smoke`.
- `e2e-tauri/mcp-agent-token.e2e.ts` pinned item 5's old behaviour: after *Disconnect all* it wrote once more and expected the bridge to exit only then. Nothing local runs that lane, and the first two heads' runs were cancelled, so CI's real-binary run on the third was the first to say so. The spec now waits for the bridge to exit on its own with code 0. A grep for the old claim ("lingers until the client writes again") across `e2e-tauri/` would have found it before the first push.
- `cargo mutants --in-diff` wants paths relative to the workspace: `git diff --relative` from `src-tauri`.
- `rebuild_fts_index` seeds the SLO probes' fixtures (`interactive_slo`), so item 1 needed a `bench-slo` dispatch on the branch (`src-tauri/benches/AGENTS.md`).

## What ran

`cargo nextest run --workspace` (8594 passed), the `stub_binary_` tests under `ci-smoke`, `just clippy`, `just gen-sqlx`, the CI-only manual hooks on the changed files, and cargo-mutants over the changed lines.
