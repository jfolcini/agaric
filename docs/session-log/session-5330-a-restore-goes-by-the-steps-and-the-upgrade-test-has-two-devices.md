# Session 5330 — Restoring a page goes by the steps, and the upgrade test covers two devices

The random test of a user's everyday work, run with devices whose clock is moved, put pages back wrongly. On one device the clock was set back between two edits; *Restore to this point* then compared the edits by their times. Edits made after the chosen point stayed, or edits made before it were undone, once even the one that added the page.

`select_ops_after_target` now takes "after" from the op log's own order (`seq`) for the ops of the target's device, and by time only against another device's target, where the time is all there is. The reverses are applied and returned in that same order, newest first. A block that was deleted before the target and brought back after it goes to the Trash again, for which the delete's place in the log counts, not its time.

Decisions:

- **`reverse/*` still finds a prior value by time.** Only an op from before the ops recorded their priors needs that lookup, so it was left alone.
- **The group window of an undo in the editor stays a time window**: what counts as one burst of typing is a question of time.

`restore_page_to_op_skips_non_reversible_and_completes` changed in its setup: it wrote an op before its target by giving it an old time, and now writes it before the target. Its assertions are the same.

Red first, `cargo nextest run -p agaric-tests -E 'test(goes_by_the_steps_not_the_clock)'` over the old `history.rs`: `left: [] right: [5, 4]`, "page, 1..=2 ahead, back to 2". `a_restore_puts_a_block_back_in_the_trash_after_the_clock_was_set_back` passes on the old code too, by another route; it is red when the delete is compared by its time, or by the wrong side of its place in the log.

## The upgrade test

The release's upgrade test opened one vault, of a device that had closed cleanly and never synced. The release's users have two devices, and an update can find the app killed. The vault generator now also writes `late/`: the same vault on two devices that synced under the release, worked apart, and were killed with that work in no snapshot and not exchanged. The test upgrades each, kills it at once, starts it again and syncs them both ways; every edit, file, property, date, the page put in the Trash and the text still in the editor is on both.

`scripts/release.sh` runs every test of `upgrade_vault_tests` over the new vault, so the new one is part of a release.

Traps for the next change to the generator:

- It has to load the saved engines before it writes (`rehydrate_registry`), as the app's boot does. Without that the copy's first edit takes op ids its snapshot already holds, and head rightly refuses to open the vault.
- It is compiled at the release it writes for and, from the next release on, at a later one. A function whose signature changes between the two (`save_draft`) is replaced by the row it writes.
- The property and the due date are on two blocks on purpose. Up to format 9 a block's first property makes a map of its own on each device, and one of the two maps wins whole; session 5263 has the decision to leave such old blocks as they are.

The 1.0.12 vault is regenerated at its tag, so its ids and times differ from the last one. Shown red by dropping the saved deltas in `load_deltas`: the work of both devices is gone after the first start.
