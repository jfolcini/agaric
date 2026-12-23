# Session 5180 — The undo of a new block leaves what another device put under it

One box of #7586: "Another device moves a block under a new block, this device had deleted it: undoing here does not delete the other device's block". Session 5082 left it open with three readings and a question about where the block should go.

Four readings, each a two-device probe on `main`:

- A deletes a block; B makes a new block and moves A's under it; A undoes the delete. Green: nothing of B's is deleted.
- A deletes a block that B meanwhile moved another under; A undoes the delete. Green: both come back.
- A makes a block N, B moves a block X under it, the two sync, A undoes the create of N. Red: X goes to the Trash with N on both devices, though A never touched it.
- The same, with A's undo made before it pulls B's move. Red the same way.

The first two are the box's own words and cannot be shown failing, so they are dropped. The third is fixed here. The fourth is not, and why is below.

**The rule.** Before an undo takes back the create of a block, the blocks under it that this device did not put there move out to the block's own place among its siblings, in their order, each with what lies under it. They move as ordinary `move_block` ops in the undo's transaction, so the delete's cascade then takes only what this device made. `merge_blocks_inner` already moves a merged block's children out ahead of its delete in the same way; the place is the nearest one that stays, as the sweep's rescue re-homes a kept block under the page above it. The maintainer has not ruled on the place: the PR puts it as a question.

- **Whose block.** A block is this device's when its newest local `create_block` or `move_block` names the parent it has now. The op log answers this and the doc does not: a page that changed space has every node re-seeded by the mover, and a device restored from a snapshot has a new peer id, so "who made the node's last move" would call this device's own blocks another's. The other device's ops are in the op log too, as audit rows (`is_replicated = 1`), and are left out.
- **Which undo.** A create, and the redo that brought an undone create back: the undo that follows a redo reverses a `restore_block`, so the check walks `reverses_*` back to the op that made the block (`is_a_create_or_its_redo`). The undo of a restore made by hand is unchanged: what the block held went to the Trash with it before.
- **Redo** brings the block back and leaves the other device's blocks where the undo put them, just above it. Putting them back under it would need the redo to find the undo's moves; nothing is lost without it.
- **A top-level page** has no place a block could take. Its undo takes what the other device wrote on it to the Trash with the page, as before, and restoring the page brings it back.

**Not built: the undo made before the other device's move arrives.** To the doc that undo is a delete, and the move lands under a deleted block. The import already has a rule for a delete that races a move in, for every delete: the block joins the deleted block's Trash cohort on both devices (`reproject_block_deleted_at_from_engine`, the sweep arm), and a redo or a restore brings it back. Leaving it out of the Trash only when the delete was an undo of a create means the undoing device, which alone knows that, writing a move during the import, in the pass two open PRs are changing. `docs/features/sync.md` says what happens today; the PR asks whether to build it.

Shown red with only the tests added: the probe of the third reading read X in the Trash on device A; the redone create read no live block on the page where B's was expected.

By `just falsify`, each red on the assertion predicted: the call taken out (the three tests that leave a block read the page without B's blocks); audit rows counted as local (the same three); any op counted as a placement (A's own edited block stayed on the page); the walk going down through another device's block (the block under it moved up beside it); a trashed block moved too (the undo failed, the block being deleted); the run ordered by id (B's two blocks swapped); the chain read from its near end (the redone create left nothing); a move's parent not read, and the oldest placement in place of the newest (the block A dragged in stayed); one slot for the whole run (B's two blocks swapped); any origin taken for a create (the undone restore left B's block on the page).

**The independent review** (`review-branch`, a session of its own) reproduced the three reds and two of the falsifications, ran the gates green, and found:

- The moves the undo appends were ordinary user ops, so the positional Ctrl+Z took the newest of them for the person's last action and failed on it (`NonReversible`), with A's older actions out of its reach. Fixed: the moves are appended as `Actor::Housekeeping`, which the positional undo's allow-list leaves out, as the repairs' ops are. Red first: `the_next_ctrl_z_passes_over_the_moves_the_undo_made_7586` failed on `NonReversible { op_type: "move_block" }`.
- Found while fixing it: such a move then read as this device's placement, so the undo of the block above took B's block to the Trash after all. Fixed: housekeeping ops are left out of "whose block". Red first: `a_block_one_undo_moved_out_is_moved_out_by_the_next_7586` read no block on the page where B's was expected.
- A reorder by this device under the same parent counts as placing the block. Kept, and said in the function's doc comment.
- The dropped readings' reasons were not on the issue yet: posted with the PR.

The reviewer bot approved, with one note: the two tests the review added did not shut their devices down as the other five do. Fixed in the same PR.

By `just falsify`: the moves run as the user (both new tests red as above); no origin left out (the second red).

Seen on the way and not this change's: a block deleted, then its parent, both before one sync, has its own Trash time on the deleting device and the parent's on the other (a probe with two plain deletes, no undo). The second new test syncs between its two undos for that reason.

`apply_reverses_in_order` stood at clippy's line limit, so the `UndoResult` it builds is lifted into `undo_result`, unchanged.

Mutants on the changed lines of `history.rs` (`cargo mutants --no-config --in-place --in-diff`, the tests of `agaric` and `agaric-tests` that name undo, redo, revert or history): 14 tested, 6 caught, 8 unviable, none missed. The caught ones are the four in the two new functions and two whole-function replacements of `apply_reverses_in_order`; the unviable ones need an `UndoResult::default()` that does not exist, or break the `let` chain at the call. After the review's fix, the one mutant on its lines (the function made a no-op) was caught.

Ran: the seven two-device tests, `just check-be` (fmt, clippy, 4308 related Rust tests), clippy and the 4329 related Rust tests again on the tree merged with `main` after the review's fix, `just gen-sqlx`, the commit hooks, the pre-push verify, and the three undo specs of the bridge lane (`history-revert`, `kind-change-undo`, `task-rows-undo`). Not run: three devices; the rest of the 137 bridge specs `just e2e-related` picks by tag, which CI runs; the mock and WebdriverIO lanes (no frontend change); a real two-binary sync, which the nightly smoke covers.
