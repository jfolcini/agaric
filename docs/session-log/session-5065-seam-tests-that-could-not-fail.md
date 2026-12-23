# Session 5065 — The seam's tests that could not fail

First PR for #7587, which ends with every mutant over the code between SQL and the Loro documents killed or recorded. This one is the issue's first list: tests that pass whatever the code does.

Three of the eight were already fixed on `main` by #7577: `restore_page_to_op_ignores_replicated_op_in_sweep_2549` dates the peer's op after the target and runs the all-pages case, and both `undo_of_…_keeps_engine_in_step_for_next_move` tests expect an order a stale engine does not give.

- **`remote_apply_op_move_same_parent_reorder_skips_maintenance_2344`** compared counts before and after a reorder, and a recompute writes the same counts. It now plants a wrong `child_block_count`, which a recompute would correct.
- **`a_healthy_boot_replays_nothing_…_4018`** looked for a warning no code writes. It now requires that no warning names the cursor at all.
- **The four `…saturation…` tests in `projection.rs`** called `cascade_depth_saturated` themselves; no code in the projection calls it, since the cascade loops past the depth cap. Deleted. `agaric-store` tests the probe, and `delete_cascade_projects_full_cohort_below_depth_cap` tests the cascade.
- **Part (b) of `assert_member_converged`** fed a value asserted one line above back into a function that does nothing with it. Deleted.
- **`draft_recovery_filters_to_target_block_only`** saved the draft after the other block's edit, so the anchor hid that edit from the query with or without the block filter. Deleted: `draft_recovery_at_10k_ops` and the multi-draft recovery tests go red without the filter.

The two rewritten tests, seen red with `just falsify`:

- `apply/pages_cache.rs`, `affected_pages_for_move`: `if old_parent_id != …` to `if true || old_parent_id != …`. "a same-parent reorder recomputes no counts": left `(0, 2)`, right `(0, 40)`.
- `recovery/boot.rs`: a `tracing::warn!` naming the cursor on every boot. "nothing was rewound, so nothing may say it was".

The last scheduled mutation run (Actions run 50799796750) was read too. Nothing in it is open: its five Rust survivors went with #7534, and its two frontend survivors that were not already accepted with #7533, both merged after the run.
