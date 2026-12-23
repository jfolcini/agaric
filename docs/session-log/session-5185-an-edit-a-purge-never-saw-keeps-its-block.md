# Session 5185 — An edit a purge never saw keeps its block

The maintainer's answer to a question left open by #7742: a block whose text was edited on one device, offline, while another device deleted its page for good, is kept in the Trash like a block that was given a tag or a file. Until now the edit went with the page.

The engine could already tell. `LoroEngine::unseen_local_edits`, written for a page that moves to another space, returns for each purged block the text this device wrote when the delete had not seen it. The import that brings a purge already marks the blocks with a tag or a file the purge never saw (`sync_deferred_purges.edited`); it now marks those with such text too, and the sweep that ends the pull keeps every marked block no doc holds under a Trash page, as before. So the change is one function in `loro_sync.rs`, renamed `mark_what_a_purge_never_saw`. No new format, migration or message.

What follows from the same mark, and is now stated in `docs/features/sync.md`: a page renamed before its purge arrived is kept as itself in the Trash, without the blocks nobody touched, as a page renamed while its purge waited already was. A block of a page that moved to another space is not affected: a doc holds it, so the sweep carries its text there as before.

Shown red first, on `main` (`[None, None]` where the rewritten block was expected in the Trash on both devices):

- `a_block_edited_before_its_page_s_purge_arrived_is_kept`: the editing device pulls first.
- `an_edit_that_reaches_the_purging_device_after_its_purge_keeps_the_block`: the purging device pulls first.
- `a_page_renamed_before_its_purge_arrived_is_kept_as_itself`.

The other arm, `an_edit_the_purging_device_had_received_goes_with_the_page`, passes on `main` and is red with the mark given to every purged block (`just falsify`), as are the three above through their untouched block. With the text mark removed the three are red and that one passes.

`a_purge_for_good_takes_a_block_the_other_device_edited_7586` stated the old rule and is deleted.

Not tested: three devices through the sync path. By reading, only this device's own writes count, so a third device's edit is kept by that device when the purge reaches it.

Ran: the purge, keep, move, trash, space and sync suites across the workspace, `just clippy`, `just gen-sqlx` (no change to the cache).
