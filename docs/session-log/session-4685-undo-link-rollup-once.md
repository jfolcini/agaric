# Session 4685 — a bulk undo rolled its page's links up once per block

The maintainer asked for flaky tests to be found and fixed. `batch-toolbar-actions.spec.ts`'s 5,001-block "… and Undo brings them back" had timed out at its 60 s limit on CI. The time was real, not noise.

## What was wrong

- Undoing the delete restores every block, then repairs each restored block's links inline (#4285) before the IPC returns.
- That repair rolled `page_link_cache` up once per block, and a roll-up recomputes the block's whole page. A cohort on one page cost the square of its size.
- Timings on this box with no other load:
  - the spec's own sequence: 34.7 s;
  - a variant that let the backend settle before the undo: 50.4 s, most of it after the commit.

## What shipped

- **`reindex_page_link_cache_for_blocks`** rolls a set of blocks up in one transaction, once per distinct key. The #3842 stale keys and the #3891 gate carry over from the per-block function, which now shares the key lookup and the gate with it.
- **`run_reindex_block_links_batch`** now runs every block's diff, then one roll-up, then each block's count refresh and referrer repair. The refresh reads `page_link_cache`, so it stays after the roll-up.
  - The restore fan-out runs it as well as the `ReindexBlockLinksBatch` task.
  - It is no longer a plain fold of the per-block task, so its bulk-equivalence entry moves from `converged` to `covered`, naming the equality test below.
- **Error path:** a failed roll-up no longer skips the count refresh and referrer repair. They do not depend on it.
- **Comments:** comments that called the per-member repair two index seeks, or the per-block function the only incremental writer, are corrected. They were in `apply.rs`, `dispatch.rs`, `page_links.rs`, the reconciliation oracle and an assertion message.

## Checks

- **Tests:** two new tests in `task_handlers.rs`.
  - `the_many_block_link_repair_matches_one_reindex_per_block` seeds three identical vaults and compares the batch task and the restore fan-out against one `ReindexBlockLinks` per block. The vaults hold a nested page, a page-less subtree, a stranded #3842 row, a waiting referrer, an edge to remove and planted wrong counts.
  - `the_many_block_link_repair_rolls_a_shared_page_up_once` counts `page_link_cache` writes with a test-only trigger.
- **Falsification:** each mutation went red on the assertion predicted.
  - Dropping the stale keys, or recomputing the first key only, fails the equality test.
  - Recomputing per block fails the count test, 5 against 1.
  - Moving the roll-up after the refresh fails the equality test on `QQ`'s count.
- **Suites:** nextest over the link, roll-up, restore and cohort filters passed, as did the oracle tests. Clippy and rustfmt are clean.
- **Timing:** on the bridge, with no other load, the spec's sequence went from 34.7 s to 22.8 s, and the settled variant from 50.4 s to 33.2 s.

## Left as it was

- **Background repair:** each restored block still enqueues a background `ReindexBlockLinks`, and that task still rolls the page up per block. It keeps the retry backstop the inline repair lacks.
- **Restore loop:** the in-transaction restore loop is now the largest cost, and most of it is not SQL.
- **CI margin:** CI's bridge lane uses the dot reporter, which prints no per-test time, so the margin there is inferred from this box, not measured.
