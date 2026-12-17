# Session 4845 — recovery split; the op-log replay stays

BE-STORE-7 of #7457 asked for two things: split `src-tauri/src/db/recovery.rs`, and retire its op-log replay in favour of the Loro reprojection. The split shipped. The retirement did not: the reprojection does not cover what the replay rebuilds, and the session stopped there as the brief allowed.

## The split

`db/recovery.rs` is now `db/recovery/`:

- `blocks_table.rs`: the era-correct rebuild of a lost `blocks` table (`ensure_blocks_table_exists`).
- `engine.rs`: the reprojection from `loro_doc_state` (`reproject_blocks_from_engine`, `engine_reproject_pending`).
- `op_log_replay.rs`: the per-op replay (`recover_blocks_from_op_log`, `recover_derived_state_from_op_log`, `recover_attachments_from_op_log`).
- `tests.rs` and `kernel_parity_tests.rs`: the old `mod tests` body and the parity file, unchanged.

Move-only. A script compared each new file with its source lines: equal token for token, apart from the `pub(super)` the items shared across files and with the tests now need, and the trailing commas rustfmt dropped when the test bodies lost one indent level. `mod.rs` re-exports the five functions `db/pool.rs` imports under their old names, so `pool.rs` is untouched and the `run_boot_recovery` extraction on the restore-purge-initpool branch merges without a conflict here.

Pointers that named the old file moved with it: `scripts/classify-changes.sh` (`real_backend_re` now matches `src/db/recovery/`), `dynamic-sql-baseline.txt` (54 sites, now 5 + 8 + 41), the comments in `agaric-engine`, the two nested `AGENTS.md` files and `docs/architecture/`. The root `AGENTS.md` still says `db/recovery.rs` in invariant 2; it needs the maintainer's edit.

## Why the replay stays

A throwaway test built a vault through the commands (the bootstrap, a space of the user's own, and in each of the three spaces a page, a child with a TODO state, a property and a tag, and a deleted block), saved the engines, ran `DROP TABLE blocks` with foreign keys on, and booted twice from copies: once through today's chain, once with an empty head-shape `blocks` and the reprojection alone.

- Today's chain: `blocks`, `spaces`, `block_properties`, `block_tags` and `property_definitions` came back identical, after `init_pool`, after `recover_at_boot` and after `bootstrap_spaces`.
- Reprojection alone, after `init_pool`: the Personal and Work blocks, their `is_space` and `accent_color` rows and both `spaces` rows were gone, and all 12 blocks of the three spaces had a NULL `space_id`.
- Reprojection alone, after `bootstrap_spaces`: the bootstrap re-seeded Personal and Work and its space-less backfill filed every page and tag of Work and of the user's space into Personal, with a `set_property(space)` op each, which sync would then send to the peers.

The cause is structural. Personal and Work are in no doc (#4775), so no snapshot holds their blocks. The drop's cascade empties `spaces`, the replay is what re-registers them (the `is_space` rows fire the 0089 trigger), and `project_block_full_to_sql` stamps `space_id` only into a registered space. A user's own space re-registers from its doc, but only after its blocks' core rows have landed with NULL.

Three more classes the reprojection does not hold, read from the code and not run: attachment rows no engine holds (`recover_attachments_from_op_log`, #5608), blocks no doc holds (the SQL-only fallbacks), and a vault below stamp 0089, where pending migrations rebuild `blocks` and backfill from it before any reprojection can run.

So retiring the replay needs a design, not a deletion: the space registry and the seeded blocks rebuilt before the reprojection stamps `space_id`, and a decision on pre-0089 vaults. The parity tests stay with it.

## What shipped beside the split

`a_lost_blocks_table_comes_back_with_its_spaces_7457` in `db/recovery/tests.rs` is the experiment's first half kept as a test: the same vault, the drop, `init_pool`, and the four primary tables equal to what they were. Shown red by emptying the replay's `set_property` arm: `block_properties` came back without Personal's and Work's `is_space` and `accent_color` rows. The module doc of `op_log_replay.rs` and `docs/architecture/crdt-and-recovery.md` say why the replay is not redundant.

## Suites run

- `just test-be -E 'test(recovery) | test(reproject) | test(boot) | test(repair) | test(reconcil)'`: 504 passed, among them the 80 under `db::recovery` (the 79 the old file and the parity file held, and the new one) and the reconciliation oracle's.
- `just clippy`, `cargo fmt --all --check`, the pre-commit hooks over the changed files: clean.
- `npx vitest run src/__tests__/classify-changes.test.ts`: 210 passed; red on `src-tauri/src/db/recovery/engine.rs` with the old `real_backend_re`.

Not run: the full suites, `cargo doc`, and the real-backend lane this path now selects on the PR.
