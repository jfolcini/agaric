# Session 5312 — what was done on a page both devices move

Issue #7775, second round: pages moved through several spaces, back, or by both devices at once, with the files, aliases, defined properties and repeating tasks on them.

This was built beside session 5301 and found many of the same losses. Its own way of reading a device's writes is gone: 5301's, which follows two copies back to the node both come from, passed all but 7 of the 42 cases written here, so it is the base and only what those 7 need was added.

**What a user would have lost, or got back**, with the case in `carried_to_the_new_space_tests.rs` that was red on 5301's code:

- An alias or a file removed before the page moved was back on the other device: the new doc says nothing of it, and silence was read as "not backfilled yet" (`a_file_removed_before_the_move…`, `left: ["from B.png"], right: []`; `a_file_removed_before_the_page_came_back…`; `an_alias_and_a_file_carried_and_then_removed…`). A move seeds all a block has, so the sweep takes the rows its doc has no entry for.
- An alias removed, or a file renamed, between the docs of a sync that was cut off (`what_is_done_to_an_alias_and_a_file_after_a_cut_off_pull…`, `left: ["from B.png"], right: ["renamed.png"]`): a no-op in the newer copy, which never had it. A write on a block two docs hold is now recorded.
- What the other device had carried, once this one moves the page back (`what_was_carried_outlives_a_move_back…`, `left: ["1 kind=from B"], right: ["1 kind=from B stage=from A"]`): a value written while a purge empties the map stays hidden in the doc, and the next copy's map showed it on one device only. A seed clears it.
- A second drag, back between two docs (`a_drag_back_between_two_docs…`, `left: ["1"], right: ["1", "2"]`).
- Two blocks the devices dragged under each other while one moved the page (`two_blocks_dragged_under_each_other_beside_a_move…`, `left: [], right: ["1", "  2 by B", "  under 1"]`): the doc voids the later drag, so its block was on the page that had left, and no device carried it.

Found by the random test after the two were merged:

- A property, file or alias removed between two moves came back, where the other device had moved the page to the first of the two spaces (`what_was_removed_between_two_moves…`, `left: ["1 kind=gone"], right: ["1"]`). The two copies share the block's maps, and the other device took what its own move had seeded there for something its user wrote.

A value the older of two moves leaves behind for want of a definition is taken from the rows and the op log and no longer from the doc, where it read as removed by the user (`a_value_left_behind…`).

**The random test** has a third arrangement, `OfBoth`: both devices move pages and the tag, and write beside each other, so all of it has to be there in the end. It knows files, aliases, repeating tasks and a property one of the three spaces does not define.

**Left:**

- Three devices: A and B both move a page to one space, A moves it back, and C removes a value there. When B's older move and C's removal meet, the value comes back on all three. Seen before the merge with 5301; not run since.
- B moves a page between the docs of a sync that was cut off. Its move had seen A's old doc but not what A's move brought, so what A set there is lost. The random test keeps cut-offs out of `OfBoth` until then.
