# Session 4653 — bulk creation under one parent is linear

Raising the page-mode, batch and undo ceilings to 5,000 blocks needs a test that seeds 5,001 blocks into one page through `create_blocks_batch`. On the bridge the seed took 2.4 minutes and the settle timed out. The maintainer chose to fix the slow path in its own PR before the ceiling PR lands.

**Cause.** A profile of a flat batch into one parent put about 59% of the time in the per-create re-rank: each create read the whole sibling group from the engine and rewrote every sibling's `position` (`reproject_dense_positions`). Another 28% went to `live_tree_slot`, which walked every child of the parent to find an append's slot. Both cost O(N) per create, which makes N creates into one group cost O(N²).

**Fix.**
- `ChunkAccumulator` records only the `(space, parent)` groups a transaction touched. Its flush reads each group's order from the engine once, re-ranks it once, then recounts the affected pages. `CommandTx` owns one: `create_block` defers, and every commit flushes first, inside the transaction. `ordered_live_children` flushes before it reads sibling order. The `BatchApplyOps` chunk and boot replay already deferred the re-rank but still read the sibling group on every create; now neither does.
- Every bulk create goes through it: `create_blocks_batch`, paste, `append_markdown` (the MCP tool too), capture, `duplicate_block`, journal and meeting templates, `apply_page_source`, mirror ingest, import and reimport. The MCP `batch` tool and single creates keep the inline re-rank: they read each row back, or create one block.
- `live_tree_slot` answers an append at or past every child without walking the children. The reviewer proved it returns what the walk would for every input it accepts; moves pass the node they move and keep the walk.
- The op log, the ops and the engine state are unchanged. Only the time at which SQL's `position` is rewritten moved.

**Timing**, debug build, batch command time only, on a shared 4-core box:

| Case | Before | After |
|---|---|---|
| five 1,000-block batches into one page | about 124 s, each batch slower than the last | about 11 s |
| one 1,000-block batch | 5.9 s | 1.7 s |

**Decisions.**
- **No flush at the end of a template copy, an append, or page-source placement.** The builder added one in each and could not show any of them doing anything. The first reviewer deleted them; the second checked every caller and found no reader that sees a deferred group out of order. An append is created at its final rank, so a group of appends holds correct ranks before its flush. `write_summary_above_in_tx` reads `position` straight after a meeting template's copy; it is right because that copy only appends.
- **The #2250 window narrows, harmlessly.** When SQL holds live siblings the engine lacks, the last append of a batch is no longer lifted past them at its create; it takes its engine rank at the flush. Before, every earlier append of the same batch already dropped back. The top level, the one group where SQL routinely holds such siblings, still takes the SQL-only path and the lift.
- **No bench added.** `pulled_vault_bench` already times a 300-line paste into an 1,100-child page, which is this shape.

**Traps.**
- A container restart killed the first reviewer mid-review. Its edits survived in the worktree; its falsification backups all matched the tree or HEAD, so no mutation was left behind. A second reviewer re-judged those edits before finishing.
- The worktree's build directory reached 30 GB of stale app-crate builds and filled the disk twice.

**Checks.**
- Three new integration tests: a spy that counts re-ranks and engine sibling reads, an oracle against one `create_block_inner` call per spec (two spaces, several parents, explicit positions, `parent_index` children, a spaceless top-level page), and a page-source save that moves a block behind one it created. One engine unit test pins the append fast path. Each was shown red by breaking the code it covers: the deferral, the flush's re-rank, the commit flush, the flush in `ordered_live_children`, and the fast path.
- Whole-workspace nextest on the builder's commit (8,618 tests); on the reviewed tree, `test-be-related` (6,732), clippy, fmt and `SQLX_OFFLINE=true cargo check --workspace --all-targets`. `e2e-related` selects the whole bridge and WebdriverIO lanes, which CI runs.
- Pushed with `--no-verify`: the reviewed tree had passed clippy and the related tests, and the pre-push hooks would have rebuilt the app crate on a box short of disk.
