# Session 4801 — Testing-estate fixes from the deep review

A batch of validated findings from a review of the testing estate, one commit each. No Rust build ran here: the Rust edits are a deletion and comment edits, left to CI.

## What shipped

- **Playwright shard dealer.** The bridge-listed specs are timed at 0 s, so the median for untimed specs was 0 and every zero-cost file landed on the first tied shard: 67 / 354 / 68 files. The median now skips zeros and a tie goes to the shard with fewer files: 163 / 163 / 163. Red first: the two new cases in `src/__tests__/playwright-shard.test.ts` failed with `[['a','z1','z2'],['b']]` and `testMinutes` 2 instead of 4.
- **classify-changes.** `docs/TROUBLESHOOTING.md` (a Rust test pins its anchor) and `src/lib/bindings.ts` (`ts_bindings_up_to_date`) now set `rust_tests`; TROUBLESHOOTING.md needs `matched_cat`, or it falls through to the run-everything branch. `test-related-rust.sh` maps it to `agaric`. Red first: the new `classify-changes.test.ts` rows got `docs_only: true, rust_tests: false` and `rust_tests: false`.
- **Weekly ignored tests.** `--success-output final`, not `--no-capture`, which would serialize the run. The mDNS test's "run it by hand" doc now names the weekly lane.
- **falsify on SIGHUP.** Red first: the `-HUP` copy of the kill test left the file at `limit = 101`.
- **e2e-tauri.** Deleted the `e2e-tauri-logs` upload, which held only the sync peer logs the diagnostics artifact already carries. `removeSandbox` now retries its `rmSync`.
- **Mock moves.** `move_block` and `move_blocks_batch` share a `validateMove` in `validate_move_in_tx`'s order (self-parent, block liveness, parent liveness and kind, cycle, depth cap), with its kinds and messages. Red first: all eight new cases in `error-shape-conformance.test.ts` failed. Two mutations of the depth check (`>=` for `>`, dropping the subtree depth) each turned both depth cases red. No conformance fixture: the backend authors those.
- **Conformance ratchet.** Only fixtures the snapshot leg runs, and ops the replay runs, now count as coverage. Red first: the ratchet named `add_meeting`, `compact_op_log_cmd`, `import_bibliography`, `link_import_anchors`, `restore_page_to_op` and `revert_ops`. The four stubs count through `COMMANDS_BACKEND_ONLY`. The two importers carry a #5071 waiver and join `PINNING_BLOCKED_MUTATING`, so they do not count as debt.
- **tauri-mock-parity.** Deleted the hook, its script and the three name checks in `handlers-drift.test.ts`, which `satisfies TypedHandlers` repeats. A new check that `read_attachment` stays handled is red when the handler is renamed. `HOOK_CAP` drops to the count, 100.
- **Vitest coverage ratchet.** It now passes `--gate`, and the baseline is 96.85, the figure from three green main runs. Checked on synthetic summaries: 96.85 exits 0, 96.04 exits 1.
- **Smaller fixes.** `linked-references-revisit.spec.ts` joins `REAL_BACKEND_SPECS`; it has not run on the bridge yet, so the PR's `bridge-specs` lane is its first real-backend run. Also: the stale `PROPERTY_SEED` pointer, the four assert-nothing `log_frontend_inner_*_level` tests, and the hash test's vault pointer. The 1.0.10 vault has a `space` op of the same shape, not the same op, so the comment now says "shape".

## Not done

- The `refreshDescendantPageIds` seen-set. Once `move_block` refuses a cycle, its BFS starts at the moved block and walks a tree, so the guard could not be reached.

## Suites run

- vitest: the touched files, all of `src/lib/tauri-mock`, and the nine other test files that drive mock moves.
- `node --test scripts/falsify.test.mjs`.
- `npm run typecheck`.
- oxlint and oxfmt on the touched files.
- `node scripts/check-hook-budget.mjs`.
