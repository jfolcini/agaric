# Session 4913 — Six search-index and link-repair leads

A review by reading left six leads, none reproduced. Each got a test that failed on the predicted assertion before any code changed; all six turned out real. No issue exists for them, so the PR body carries the evidence.

## What was wrong, and the fix

1. **A full FTS rebuild doubled a block's row.** `rebuild_fts_index` clears the index, reads every block, then refills in chunks, each chunk inserting without deleting. A cohort repair (`reindex_fts_for_ids`, run inline by the apply path and by commands, so beside the background queue's rebuild) that commits between the clear and the refill leaves two rows. Each chunk now deletes its ids before it inserts. The two rebuild bodies differed only in which pool read, so the single-pool one now calls the split one (its own commit).
2. **The vault-wide link re-derive skipped token-less blocks.** `reindex_every_linking_block` selected on `content LIKE '%[[%' OR '%((%'`, so a block whose last link token went kept its `block_links` rows through boot's re-derive and the integrity check's Rebuild. It now also selects every live block that is a `source_id`. Tombstoned sources stay out: reindexing one diffs its edges away.
3. **The repair of a restored cohort was not durable.** The link and FTS repair of the blocks a restore un-deletes runs after the commit and only logs a failure, and boot fans out again for the seed alone. Every restoring transaction now seeds `ReindexBlockLinks` and `UpdateFtsBlock` retry rows for the cohort and its ancestor chain (`seed_restored_cohort_repairs_tx`: the apply kernel, both restore commands, undo), and the repair clears them once it has succeeded. No threshold: the seed is one `json_each` insert, and the sweeper drains whatever a kill leaves.
4. **A new token did not re-ask about cached misses.** "Nothing there" is cached for 30 minutes like any answer, and the frontend's refetch after a save reads that cache. `set_integration_inner` now forgets the cached misses (`issue_state_fetched_at_ms = 0`), all hosts': one more request each is cheaper than a host filter in SQL. The mock keeps no such cache.
5. **`agaric-mcp` outlived the socket.** `bridge()` returns when the socket closes, but `#[tokio::main]` then drops the runtime, which waits for tokio's stdin read on a blocking thread nothing can cancel. `main` now builds the runtime itself and ends with `shutdown_background()`.
6. **The split page-id rebuild overwrote a concurrent move.** It computed its diff on the read pool and applied it later; a move that committed in between went back to its old page, and a move enqueues no rebuild to repair it. The read now only decides whether anything is stale (an up-to-date vault still takes no writer lock); what is written is computed again under the lock by `rebuild_page_ids`. A row-level compare-and-set was rejected: a move can change a row's ancestry and leave its own `page_id` as it was.

## Traps

- A test that must stop a rebuild between its read and its write holds the writer's turn (`begin_immediate_logged`) and watches a one-connection lazy read pool go idle; a test that must stop it after its clear holds that pool's only connection.
- `DROP TABLE fts_blocks` makes the post-commit FTS repair fail without touching the restore's transaction, which is how the tests see the rows a kill would leave.
- The stub-binary tests need `cargo build --bin agaric-mcp` first and `--features ci-smoke --profile ci`.
- `cargo mutants --in-diff` wants paths relative to the workspace: `git diff --relative` from `src-tauri`.
- `rebuild_fts_index` seeds the SLO probes' fixtures (`interactive_slo`), so item 1 needed a `bench-slo` dispatch on the branch (`src-tauri/benches/AGENTS.md`).

## What ran

`cargo nextest run --workspace` (8594 passed), the `stub_binary_` tests under `ci-smoke`, `just clippy`, `just gen-sqlx`, and cargo-mutants over the changed lines; the counts are in the PR body.
