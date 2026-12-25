# Session 5321 — Trash and undo with two devices

Four faults of the Trash that need no page to change space, found by the random test for #7775 and taken out of #7896, which is not merged (#7901 replaces what the rest of it repairs).

- **Emptying the Trash or restoring all of it skipped a block both devices had deleted.** The block has the other device's Trash time, and the op log here has another one for it, so neither rule named it. The rule by the tree, which `list_trash` shows entries by, now counts for every block and not only for those without an op.
- **A delete could not be undone after the restore of it was.** Undoing the restore trashes the block with a new time. Which delete that is was only known within one batch; it is now looked up in the op log (`stamp_of_the_delete`). Within one batch the time the batch itself gave still comes first: the independent review pointed at a delete and a restore reverted together after the other device had deleted the block again, which `main` gets right and the lookup alone did not.
- **Undoing the add of a block already in the Trash gave it a new Trash time** on the device that undid it, and by the next sync on both. Now it leaves the block as it is. Only the undo of an add does: other undos still give the new time, which later ones look for.
- **A block one device deleted for good and the other had written on never reached the first one's Trash** when the other deleted it before its sync had completed. The sweep looked up its space among live blocks only, failed, and tried again at every sync. It now reads the space of a block in the Trash too.

The cases are in `carried_to_the_new_space_tests.rs` under "The Trash", each red on `main` first. A block restored together with the one above it, also repaired in #7896, is right without a move: 28 ways to delete a block and the one above it on one or two devices and to restore, undo or empty that end alike on both.

`cargo nextest run --workspace` before the fix from the review: 9138 run, all pass; after it the history, undo and revert tests again, all pass. Each of the last three fixes was taken out again and only its own case went red; the first is red without its change on `main`. The random Trash test of #7896 with its page moves switched off, also before that fix: 120 runs of 48 histories, nothing found.
