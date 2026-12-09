# Session 4767 — Refuse to revert an op of a purged block (#7388)

Set out to stop `revert_ops` reporting success for an op whose block was purged. A purged block's row never comes back, so a reverse of `create_block` / `delete_block` appended an op that changed nothing, and `edit_block` failed with "not found or soft-deleted during undo".

**Decision: the check sits in `commands::history`, not in `compute_reverse_batch`.** The brief suggested the reverse kernel, but its own tests (`agaric-engine/tests/reverse_tests.rs`, the batch unit tests, the `bulk_equivalence` fold) append ops on blocks that never had a row, and the kernel is a pure payload transform. `compute_reverses_newest_first` is the one caller every revert path shares (revert_ops, undo_op / undo_ops / undo_page_group, point-in-time restore). It reads which target blocks still have a row (`blocks_with_row`, one `json_each` query) and turns an op on a block without one into `AppError::NonReversible`. That is the existing non-reversible path: an interactive revert refuses it, a restore skips and counts it, and the undo store drops the entry as a permanent failure. Redo reverses through `compute_reverse` instead, so `redo_target` (extracted from `redo_page_op_inner`, which the check pushed past clippy's line cap) refuses the same way.

**Trap:** the definition ops (`set_property_def`, `rename_property_key`, `rewrite_properties`, `rename_property_option`) store their space id in `op_log.block_id`. `targets_block_row` leaves them out; `property_cmd_tests::undo_restores_a_deleted_definition_and_redo_deletes_it_again_5841` caught it, since its test space has no row.

**Restore:** only the whole-vault (`__all__`) restore can reach a purged block's ops. The page-scoped sweep walks `blocks`, so it never sees them (`restore_page_to_op_purged_block_ops_not_in_cte_scope`). The `__all__` restore used to abort on the purged block's `edit_block`. It now skips it and counts it.

**History control:** left enabled. `HistoryEntry` does not say whether the block still has a row, and adding a field would touch `pagination/history.rs`, which #7394 is changing. The revert now fails with the generic "Failed to revert operations" toast instead of a false success.

**Reds shown on main first:**
- `cargo nextest run --workspace -E 'test(/_7388$/)'`, all three red: `revert_ops_refuses_ops_of_a_purged_block_7388` (create_block answered `Ok`), `restore_all_skips_and_counts_ops_of_a_purged_block_7388` (aborted with `NotFound`), `redo_refuses_when_the_block_was_purged_7388` (answered `Ok` with a `restore_block`).
- Bridge: `just e2e-bridge e2e/history-revert.spec.ts -g 'purged from Trash'`, with `history.rs` set to its `origin/main` version, went red on the missing "Failed to revert operations" toast. With the fix, all 8 tests in the spec pass.

**Edited tests:** two tests in `tests/app_tests/reverse_tests.rs` (`revert_ops_returns_results_newest_first_by_created_at_desc_seq_desc`, `revert_ops_appends_reverse_op_without_mutating_original`) reverted `set_property` ops on blocks with no row. They pin ordering and append-only behaviour, not reverting an op on a missing block, so they now seed the row. Their assertions are unchanged.

**Review (review-branch session):**
- Mock drift: the mock's undo and redo still treated an op of a purged block as a silent success. Fixed in this PR: `applyRevertForOp` (`src/lib/tauri-mock/revert.ts`) refuses with `non_reversible` when the op's block or page has no row. The mock's `revert_ops` and restore already answer on the real backend only. `revert.test.ts`'s "no-op when target block is missing" pinned the old behaviour, so it now expects the refusal. A new conformance fixture, `undo_of_purged_block`, is authored by the backend: undoing a purged block's delete or edit is refused and appends nothing. Removing the mock refusal turns its two mock checks red ("declares expect_error non_reversible but the command SUCCEEDED").
- Second pass: `add_attachment` carries a `block_id` but returned early through `BLOCKLESS_REVERTS` before the check, so undoing one on a purged block still succeeded on the mock. The check now runs first. A new case in `revert.test.ts` covers it, and goes red when `add_attachment` is exempted.
- Docs: `docs/features/views.md` now says a purged block's operations cannot be reverted and that *Restore to here* skips them. Fixed.

**Ran:** full `cargo nextest run --workspace` (8678 passed), `just clippy`, the redo, undo/redo and #7388 filters after the extraction (161 passed), and the bridge spec.
