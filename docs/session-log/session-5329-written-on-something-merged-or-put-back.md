# Session 5329 — written on something merged away, and a file put back

From the random everyday test before 1.1.0 (`claude/everyday-wider`), its journal and tag steps.

Two devices each make today's page while apart. The first to sync merges the younger page into the older one: it moves the notes and deletes the emptied page. The other device, which has not heard, goes on writing on its own page. At the next sync that page arrives deleted, and what was written on it since goes to the Trash with it.

The journal repair now also takes such a day out of the Trash and merges it again. A day is one of these when the repair deleted it (a `delete_block` op marked `housekeeping`), an older page of its date is live, and blocks lie in the Trash with the day: the merge had moved all it held then, so these came later. A day that a user deleted too is left alone. The op log says who deleted it: this device's own ops, and the other's as a session brings them.

A restore indexes its blocks again after its commit, so the repair's driver does the same for the days it takes out.

Tests, in `merged_day_tests.rs`: `a_note_written_on_a_day_merged_away_meanwhile_is_on_the_day_that_is_left`, red without the change on the page the note is on, and `a_day_merged_away_and_deleted_by_hand_stays_deleted`, red without the clause that looks for a user's delete.

Two tags of one name have the same gap. The device that made the later tag merges it into the first and deletes it; a device that has not heard puts the later one on a block, or names it in a line, and the block ends with a tag in the Trash. The tag merge now also takes a tag it had deleted, and no user had, while a live block holds or names it. Such a tag stays deleted: only its blocks move. Test, in `name_collisions/tests.rs`: `a_later_tag_used_after_its_merge_gives_way_to_the_keeper`, red without the change, and red in its second case without the clause that looks for a user's delete.

A file deleted and put back by an undo gets a new time from the engine, but the other device kept the row it had with the old one, so the two could list a block's files in different orders for good. `reproject_attachments_from_engine` now takes the time with the name. `attachments_reproject_from_the_engine_and_keep_this_devices_path` expected the old time to stay on a row that is there; it now expects the engine's, and has a row of which only the time differs.

The browser mock still emptied a page's space at the undo of its first one, which #7907 stopped in the backend; it now leaves it too, with the comments that said "in no space".

Enter in a line that another device had changed since the editor opened it. `split_block` gave the split block the unseen edit when it was before the caret, and dropped it when it was after: the new block got the editor's old text. `after_unseen_edit` now puts it there, the mock does the same, and the page shows what was stored. Tests: `split_block_keeps_an_edit_the_editor_had_not_seen_on_either_side`, and `a split before an edit the editor had not seen shows and stores it in the new block` in the page store.
