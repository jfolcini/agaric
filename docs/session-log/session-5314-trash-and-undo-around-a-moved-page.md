# Session 5314 — Trash and undo around a moved page

Issue #7775, after #7884: the random test of two devices now also trashes, restores, undoes, redoes, empties the Trash, deletes for good and restores to a point in time, before and after a move on either device (`two_device_trash_steps.rs`). #7851, which the test had left out, is in it. Every fault below is a named case in `carried_to_the_new_space_tests.rs`.

**The one design change.** Between two docs of a pull the copy a block shows is not always the one this device last wrote on. The list in `sync_deferred_purges.writes` therefore takes every local write on a deferred block, not only on one no doc holds. Such a write is `newest`: it goes over whatever an import adds later. With `in_doc` a doc has it already, so the sweep has nothing to apply, unless a move that had not seen it takes that copy. Both are optional fields of the JSON, so no column was added. This replaced three rules that each guessed the order of the writes from the rows or the docs.

Traps:

- An undo can find nothing to change on the copy shown and still be what the user did. It is recorded all the same.
- Whether a doc has a write cannot be read off the value alone. A file another device attached and an alias with a capital never compare equal, and two docs can hold the same value. `ops_before` tells which doc took the op. The review found it, with four histories that `main` got right; the random test has no files or aliases, and both devices agreed on the wrong result.
- A write a doc has does not keep its block in the Trash after a purge: the purge can have seen it. One that had not says so itself.
- Between two docs, the rows under a block both hold can be in the newest doc alone. An import of the older one writes on them too, so they are written again with the block (`defer_doubled_blocks`).
- Places are settled before anything else is written, in three steps: those within a doc, then every block that leaves a doc leaves it, then each goes in once its new parent is there (`put_in_place`). One place at a time failed three ways in review: a child dragged elsewhere was in no doc, a child kept on the page went along with the block it had been under, and two blocks turned round were not.
- Deletes are applied in the order they were made. With the page first, a new block under an older deletion took the page's Trash time.
- A move to the space the page already is in writes its time over the earlier one on the same node. A device that waits for the earlier one finds it in the doc's history (`was_moved_here_before`).
- A block goes across to another doc from its rows, before anything else is written on it. Projected from its old doc first, it took the Trash time of the page it had been dragged off.
- A block no doc holds, deleted for good, needs a purge the other device can see: it is made and deleted again in the doc it was dragged in (`purge_left_behind`).
- A block deleted for good can be in two docs. It has to go from each, as `spaces_containing` lists them.
- A restore names what the delete it takes back had put in the Trash, by the record and by the docs: the rows can show a copy on which it never was.
- Undoing a restore trashes the block with a new time, so the undo of the delete before it looks the time up in the op log (`stamp_of_the_delete`). The map kept per batch missed an undo made in two goes.
- Trash times are projected parents first. A block restored together with the one above it, deleted at another time, otherwise went back to the Trash.
- "Purged by this device, no copy left" is not always a delete. A block dragged onto a page that waits leaves the doc with its old page when that page is moved or deleted next.
- The local rank of top-level pages is dense per space, while the doc also ranks the space's own page. The debug check of `hydrate_page_subtree_into_engine` compared the two and failed on ranks it had not written; it now looks at the seeded ones only. Ranking the roots the doc's way instead broke `purge_commands_leave_sibling_ranks_dense` and a conformance fixture, both right.

**Suites.** `just clippy` is clean. `cargo nextest run --workspace` before the review: 9150 run, two failures, both on a rank change taken out since; after it, the sync, engine and app crates again. The new cases were red before their fix (`cargo nextest run -p agaric -E 'test(/carried_to_the_new/)'`), for example `a_block_dragged_onto_a_waiting_page_outlives_the_page_it_was_on_7775`: the block is on neither page and not in the Trash.

**Not done.** Not merged: one document for the whole vault (#7901) replaces this mechanism, and the branch is kept for its cases. A block dragged off a page that the other device moves three times is under its old parent again; and the random test's last find, not looked into, is a text one device had written that is gone after both moved a page:
`[{on_a: [Several {blocks: [0]} to the Trash, Edit {block: 3}], on_b: [Move {page: 1, to: 1}]}, {on_a: [Drag {block: 3, under: 3, slot: 0}], pull: (false, true, [0, 1, 2])}, {on_b: [Move {page: 0, to: 0}]}]`.
