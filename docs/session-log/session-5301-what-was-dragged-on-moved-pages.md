# Session 5301 — blocks dragged between pages that move

Issue #7775, second round, on drags: blocks dragged between pages of which one or both have moved to another space, under each other on two devices, several at once, and pages put inside pages. Session 5291 has the mechanism; the random test got the steps *drag several*, *nest a page* and *add under*, checks the parent and the order of what one device alone placed, and no longer leaves out the drag 5291 names as its known loss.

**The design that replaced several fixes.** To tell what a newer copy of a block lacks of an older one, the engine compared times. It now follows both copies back, from move to move, to the node they share (`Trail::apart` in `awaiting_move.rs`): what this device wrote on its own way since is what the other lacks. Each step asks what the move had seen (`move_saw`).

**"Seen" has to mean "shown".** An import that brings a purge now writes the rows of the blocks it takes as they were just before the purge (`before_the_purges`). Until then a device could move on a page whose last changes its doc had and its rows had not, and the move counted as having seen them.

Traps:

- A tree id is unique in one doc only. Compare the space with it.
- The place a page's move gives a block is no drag, and must not beat one (`as_seeded`). The place a drag to another space gives it is one, although a move made the node.
- A place has two halves. The parent is the one in the merged tree, as two drags can make a ring; the blocks beside it are those this device saw, as a purge can have taken some since.
- Two purges by one device can have seen the same writes of this one and still differ: the first empties the tag map the second is asked about.
- A device merges two copies inside an import. What it had written on the one dropped is read as of before that import, and what it has put under it since goes to the copy kept (`follow_kept_copies`).
- Blocks go to another doc one by one, seeded from their rows, so the rows are ranked after each.
- A device that sets a value to what it was has written it too. The random test did not count that, and blamed the merge.
- A fork of the doc at the time of an op contains what that op's device had, which for an op written during an import is all of it.

**Reds.** Every case added to `carried_to_the_new_space_tests.rs` was red on `main` or with one part of this change taken out; cases that were neither are not in it.

**Left:** when both devices moved a page and one moved it twice, and the doc of the space in between comes last in the sync, a delete made before all of that is undone. The walk cannot ask a doc that is not there yet. It is no matter of drags; the session on pages moved twice has it.
