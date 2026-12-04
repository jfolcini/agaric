# Session 4654 — page mode, batches and undo reach 5,000 blocks

The maintainer asked to raise the page-mode, batch and undo ceilings from 1,000 to 5,000 blocks. A test that seeds 5,001 blocks into one page exposed bulk creation as quadratic in the size of a sibling group; the maintainer chose to fix that first, in its own PR (#7283, session 4653). This PR raises the ceilings on top of it.

**Change.**
- `PAGE_MODE_BLOCK_CAP`, `MAX_BATCH_BLOCK_IDS` and `MAX_REVERT_OPS` go from 1,000 to 5,000, with their frontend and mock mirrors, the MCP tool descriptions and their snapshots. `src/__tests__/backend-caps.test.ts` reads the Rust constants and checks the frontend copies; a constant it cannot parse fails it.
- The undo-group walks in `commands/history.rs` bound their recursion by binding `MAX_REVERT_OPS` instead of a literal `1000`, so the walk and the revert cap cannot drift apart again.
- Two limits stay at 1,000 on purpose and no longer claim to mirror the batch cap: `MAX_FILTER_TAG_IDS` binds one placeholder per id, and the tombstone purge batch keeps each delete transaction short.
- The page-mode perf scenario's repeats each seed a page of their own on the bridge, where the vault outlives a reload, and the transcript scenario attaches its files only once.

**Decisions.**
- **Over-cap tests stay fast without nesting where #7283 made flat cheap.** A flat 5,001-line paste, append, capture or page-source save now costs what a nested one does, so those refusal tests are flat again. `nested_bullets` stays for the import and mirror paths, where nesting is still faster. A template-copy test writes its source rows by SQL, because the copy reads SQL.
- **The 5,001-block bridge spec settles after each seed batch and waits longer for each bulk step.** Each 1,000-block batch queues rebuilds of the whole page, and one settle after all five outlasted the bridge's settle limit. Setting TODO, deleting and undoing 5,001 blocks write one op per block; the cost is linear, so the waits were raised rather than the work changed.
- **A long write lock is the trade the raise makes.** A 5,000-id `set_todo_state_batch` holds the writer for its whole transaction; background rebuilds wait behind it rather than fail.

**Measurements**, debug bridge, a shared 4-core box at load about 1:
- `set_todo_state_batch`: 1,000 ids 3.2 s, 2,000 ids 6.2 s, 4,000 ids 14.4 s.
- Seeding 5,001 blocks in 1,000-block batches: create 3.0–3.7 s per batch; the background settle after each grows from 5.7 s to 7.9 s with the page.
- Page mode next to block mode (`AGARIC_PERF=1 AGARIC_PERF_REPEATS=2`, headless Chromium on the bridge, median of two):

| | 500 | 2,000 | 4,900 |
|---|---|---|---|
| open, block mode / page mode | 192 / 627 ms | 318 / 1,328 ms | 494 / 2,427 ms |
| worst frame while opening, page mode | 220 ms | 635 ms | 1,415 ms |
| key to paint p95, page mode | 17 ms | 52 ms | 103 ms |
| INP while typing, page mode | 40 ms | 56 ms | 136 ms |
| typing save, page mode | 11 ms, 1 write | 13 ms, 1 write | 37 ms, 1 write |

Page mode works at 4,900 blocks; opening and typing cost grows with the page, and a save still writes only the block that changed.

**Left open, not filed.**
- A re-import of a 5,001-paragraph page is refused only after about 47 s in a debug build: merges up to the new cap now do their work before the op count refuses them. Not profiled.
- `TARGETED_PRELOAD_MAX_IDS` in `src/stores/resolve.ts` is a hand-kept copy of the batch cap the parity test does not cover; importing the constant breaks a test mock that lacks it.

**Checks.**
- Reviewer: whole-workspace nextest (8,618 tests) before its edits, the nine tests its edits touch after them, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check`, `SQLX_OFFLINE=true cargo check --workspace --all-targets`, vitest for the range (28,437 passed), the manual-stage hooks on the touched files.
- Bridge: `batch-toolbar-actions` 6/6 (the 5,001-block test in about 2 minutes), `canvas-edit` 16/16, `perf.spec` without the opt-in 7 passed. Mock lane: `page-mode-setting` 4/4.
- The parity test went red with a Rust constant changed and with one written in a form it cannot parse; a restored flat refusal test went red with the op-cap check moved one op later.
- `e2e-related` selects the whole Playwright, bridge and WebdriverIO lanes, which CI runs.
