# Session 5326 — Restoring a page to an earlier point goes by the steps, not the clock

The random test of a user's everyday work, run with devices whose clock is moved, put pages back wrongly. On one device the clock was set back between two edits; *Restore to this point* then compared the edits by their times. Edits made after the chosen point stayed, or edits made before it were undone, once even the one that added the page.

`select_ops_after_target` now takes "after" from the op log's own order (`seq`) for the ops of the target's device, and by time only against another device's target, where the time is all there is. The reverses are applied and returned in that same order, newest first. A block that was deleted before the target and brought back after it goes to the Trash again, for which the delete's place in the log counts, not its time.

Decisions:

- **`reverse/*` still finds a prior value by time.** Only an op from before the ops recorded their priors needs that lookup, so it was left alone.
- **The group window of an undo in the editor stays a time window**: what counts as one burst of typing is a question of time.

`restore_page_to_op_skips_non_reversible_and_completes` changed in its setup: it wrote an op before its target by giving it an old time, and now writes it before the target. Its assertions are the same.

Red first, `cargo nextest run -p agaric-tests -E 'test(goes_by_the_steps_not_the_clock)'` over the old `history.rs`: `left: [] right: [5, 4]`, "page, 1..=2 ahead, back to 2". `a_restore_puts_a_block_back_in_the_trash_after_the_clock_was_set_back` passes on the old code too, by another route; it is red when the delete is compared by its time, or by the wrong side of its place in the log.
