# Session 5302 — what was done on a page both devices move

Issue #7775, second round: pages moved through several spaces, back, or by both devices at once, with the files, aliases, defined properties and repeating tasks on them. The mechanism of session 5291 stays; this fixes where it did not look.

**The loss session 5291 left is gone, and it did not need the author of each value.** The block B had dragged off the page was never purged on B, so nothing asked what the purge had not seen. The import now asks for each block the leaving page had on the moving device (`taken_off_before`), judged by that same purge. `known_loss` is out of the random test.

**What a user would have lost**, each with its named case in `carried_to_the_new_space_tests.rs`:

- What was set on a block dragged off a page that another device moved away and back (`a_property_of_a_block_dragged_off…`).
- What was set, tagged, attached or named before the older of two moves to different spaces. The device's own move empties the block's maps, so its writes are read as of just before that (`what_was_set_before_the_older…`).
- The same where the winning device took the page away and back: the doc holds the block again, and that hid that it had left (`what_was_set_on_a_page_the_other_device_moved_away_and_back…`).
- What was written before two moves to one space. The copies merge, and no purge names what the other one lacks (`what_was_written_before_two_moves_to_one_space…`, `merged_copies`). This also replaces `carry_text_to_replacing_nodes`, which did it for text written after the move.
- A value the older of two moves left behind for want of a definition, on a page the newer one took to a space that has it: the drop read as a removal by the user (`a_value_left_behind…`).

- What was changed on a page the other device moved away and back, once the page was moved again. Two stays of a page in one doc share the block's maps, and the other device took the copy its own move had made for something its user wrote. That was the third fix in one function, so the function was rewritten: each stay is read by itself (`a_page_moved_where_the_other_device_had_it_for_a_while…`, `a_property_carried_and_then_taken_off…`).
- Every value of a page moved to a space the other device had just moved it out of: that purge empties the maps the new copy shares (`put_back_what_a_purge_hid`). The mistake above had hidden this one.

- A drag the sweep had carried to another space, once the other device moved the page again. A block seeded alone, not with its page, is where this device dragged it, so its place is a write (`a_drag_carried_to_another_space…`).
- A block added offline under one that another device's drag had taken away: this device's own later write was taken for the drag that did it (`a_block_added_under_one_that_was_carried_away…`).

- A drag onto a page that then moved, once this device moved the page it still showed the block on: the seed took the waiting block along (`a_drag_outlives_a_move_of_the_page_it_left…`). A block in no doc, on a page one does hold, stays out of it.
- A carried drag whose copy the import merged away: what this device wrote was read as of after the merge (`a_carried_drag_outlives_a_move_its_own_device_hears_of_first…`).
- A drag overridden by what a merge moved: the merge marks the twin before it moves what is under it, and those moves are no writes (`a_drag_outlives_the_merge…`).
- A second drag onto a block yet to arrive, and one back between two docs (`a_second_drag_onto…`, `a_drag_back_between_two_docs…`). A write recorded after the copy came is the last one: that replaced a special case that read the rows.
- A drag off a page both devices moved: the drop of the older copy forgot what the winning move had seen, as the page had taken that copy along (`a_drag_off_a_page_both_devices_move…`).
- The order of blocks under one that is carried (`blocks_under_one_that_is_carried…`).

- A drag onto a page yet to arrive, where the end of the pull moves another block first (`a_drag_back_onto_a_page_yet_to_arrive…`), and one the moving device heard of before it moved the page away and back (`a_drag_the_moving_device_heard_of…`). What is written on a waiting block is now recorded as later than any move.
- What the other device had carried, once this one moves the page back. A value another device writes while a purge empties the map stays hidden in the doc, and the next copy's map showed it on one device only (`what_was_carried_outlives_a_move_back…`). A seed clears it.
- A tag on a block of a page that had left, dragged to a second page that then left too: the second purge had seen the tag, but the first is the one that took the block (`a_tag_the_moving_device_had…`).
- The later of two texts, one written before and one after the device's own move, where both had moved the page: both carry one time, and the earlier doc was recorded second (`text_written_before_and_after…`, `left: ["before"], right: ["after"]`).
- The same over one more hop: this device moved the page away and back, and the other one's later move left its time on the node this device had left first, so the oldest text looked newest (`the_later_text_of_a_page_moved_away_and_back…`, `left: ["first", "2"], right: ["then", "2"]`).
- A block dragged under a new one that waits ended in two docs, and then on its old page (`a_block_dragged_under_a_new_one_that_waits…`).

- Two blocks the devices dragged under each other while one moved the page: the doc voids the later drag, so its block was on the page that had left, and no device carried it (`two_blocks_dragged_under_each_other_beside_a_move…`, `left: 0, right: 1` docs that hold it).

**What came back after it was removed:**

- The old name of a property key or option, renamed between the two docs of a pull that was cut off (`a_rename_after_a_cut_off_pull…`, `left: ["1 phase=x stage=x"], right: ["1 phase=x"]`). A regression of the rule that a write on a waiting block is the last; found in review.
- What a third device had removed from a page before it moved: the put-back took it for hidden by the move (`what_a_third_device_removed…`). It now asks for the purge that hid it.
- A file removed before its page went away and came back in one pull (`a_file_removed_before_the_page_came_back…`).
- A file or an alias removed before the same device moved the page. The new doc says nothing of either, and silence was read as "not backfilled yet" (`a_file_removed_before_the_move…`).
- An alias removed after it had been carried. The doc the page left still had the claim (`an_alias_and_a_file_carried_and_then_removed…`).
- An alias removed, or a file renamed, between the docs of a sync that was cut off: a no-op in the newer copy, which never had it (`what_is_done_to_an_alias_and_a_file_after_a_cut_off_pull…`).

**Traps**

- A move's seed is not a write. Where two copies merge, the block's maps are shared and hold both seeds, so "after its own seed" counts for every node of the block in that stay, not only for the one it seeded.
- A purge empties the maps after it has deleted the node, so those ops come first in the stay that follows and read as removals (`what_was_set_before_the_page_passed_through_a_space…`). A stay begins when the device has the block again.
- A key rename beside a move loses nothing: the value stays under the old key, as it does without a move.

**The random test** has a third arrangement, `OfBoth`: both devices move pages and the tag, and write beside each other, so all of it has to be there in the end. It knows files, aliases, places, repeating tasks and a property one of the three spaces does not define.

**Reds.** `cargo nextest run -p agaric -E 'test(/carried_to_the_new/)'`: `a_value_left_behind_by_the_older_of_two_moves…` before its fix: `left: ["1","2"], right: ["1 kind=as synced","2"]`; `a_page_moved_where_the_other_device_had_it_for_a_while…`: `left: ["1 kind=from B"], right: ["1 kind=later"]`; `a_property_carried_and_then_taken_off…`: `left: ["1 kind=from B"], right: ["1"]`. The other histories were red in the random test, not as named cases.

The cases of the last round, each by undoing its fix with the rest in place: `what_was_carried_outlives_a_move_back…` `left: ["1 kind=from B"], right: ["1 kind=from B stage=from A"]`; `a_file_removed_before_the_page_came_back…` `left: ["gone.png"], right: []`; `a_block_dragged_under_a_new_one_that_waits…` `left: ["1", "new"], right: ["1", "new", "  dragged"]`; `a_drag_back_onto_a_page_yet_to_arrive…` `left: ["2"], right: ["1", "2"]`; `a_tag_the_moving_device_had…` `left: ["under", "  1"], right: ["under", "  1 #tag"]`.

`what_was_set_on_a_dropped_copy…`, by reading only the last purge in `dropped_copies`: `left: ["1"], right: ["1 kind=from B"]`.

**Mutants** of the changed lines, 44 in one build behind a switch. What survived was deleted, or got a test (the one that matters: a file the doc was never given outlives the sweep), but for these: two filters in `put_back_what_a_purge_hid` that only save a fork; putting back a tag or an alias that is there; in `put_elsewhere`, counting what the import itself wrote; the time `docs_left_by` gives when several blocks left at different times; recording a file or alias write for a block with one copy, and reading a doc twice in `record_what_a_drop_lost`, which both record what is there already.

Of the lines written after those 44, 34 more, one build and a switch. 18 were killed, two of them by a case added for it (`a_waiting_page_takes_its_blocks_along…`, and `what_a_third_device_removed…` now has B move the page there earlier); one was a check that could not matter and is gone. What survives:

- Filters that save work and change no outcome: what is news in `drops` and in `put_back_what_a_purge_hid`, whose purge it was there, a delete or an empty `had` in `a_block_came_or_went`'s gate, a doc read twice in `record_what_a_drop_lost`, an empty map in `reveal_hidden_map`.
- Its early return: a doc of an older build can hold a plain map there, which loro refuses to turn into a shared one.
- In `stays` and its reader: a merged twin, another device's purge, a stay without nodes, and a node of an earlier stay. No named case shows them; not checked against the random test.
- In `without_blocks_held_elsewhere`: a block both docs hold, and one in no doc under a block another doc holds.
- In `unseen_writes`: the time of a block purged for good last.

**Left:**

- Three devices: A and B both move a page to one space, A moves it back, and C removes a value there. When B's older move and C's removal meet, the value comes back on all three. The put-back sees that a move had emptied the page, not that C's removal is why the value is gone.
- Both devices move a page to one space, B sets a value, A pulls it and changes it before B pulls: B puts its own back. `claude/moved-pages-drags` traces both copies to the node they were made from and keeps A's (`a_change_of_what_was_written_after_both_moved…` there).
- B moves a page between the docs of a sync that was cut off. Its move had seen A's old doc but not what A's move brought, so what A set there is lost. That belongs to syncs that break off; the random test keeps cut-offs out of `OfBoth` until then.
