# Session 5185 — An edit a purge never saw keeps its block

The maintainer's answer to a question left open by #7742: a block whose text was edited on one device, offline, while another device deleted its page for good, is kept in the Trash like a block that was given a tag or a file. Until now the edit went with the page.

The engine could already tell. `LoroEngine::unseen_local_edits`, written for a page that moves to another space, returns for each purged block the text this device wrote when the delete had not seen it. The import that brings a purge already marks the blocks with a tag or a file the purge never saw (`sync_deferred_purges.edited`); it now marks those with such text too, and the sweep that ends the pull keeps every marked block no doc holds under a Trash page, as before. So the change is one function in `loro_sync.rs`, renamed `mark_what_a_purge_never_saw`. No new format, migration or message.

What follows from the same mark, and is now stated in `docs/features/sync.md`: a page renamed before its purge arrived is kept as itself in the Trash, without the blocks nobody touched, as a page renamed while its purge waited already was. A block of a page that moved to another space is carried there as before when the pull brings both spaces' docs, since a doc then holds it.

## What the review's probes showed

Two devices, real commands, not committed.

- **A page moved to another space, and a pull that brings only the old space's doc.** The edited block is in the Trash with the toast until the next sync. Then it is on the page in its new space with the other device's text, as on `main`, and an empty Trash page with the old title stays on both devices. A tag has done the same since #7742; a text edit makes it likelier. Such a pull needs a sync cut between the two docs, or one that skips a space.
- **A page moved to another space and purged there.** The edited block is kept in the Trash of the space the page came from, the same on both devices.
- **Text typed and taken back** still keeps the block; a block emptied is not kept.
- **Kept blocks sit directly under the Trash page.** An untouched parent between two of them is not kept, so their nesting is gone.
- The toast is raised on the editing device only, and still says "the blocks you added" for a block that was only edited, as it does for a tag.
- Cost: cheaper than the tag probe beside it and 40 to 75% on top of it, inside the import's transaction. Seconds only for a page of a thousand blocks purged against some twenty thousand local ops the purge had not seen.

## Shown red

On `main` (`[None, None]` where the rewritten block was expected in the Trash on both devices):

- `a_block_edited_before_its_page_s_purge_arrived_is_kept`: the editing device pulls first.
- `an_edit_that_reaches_the_purging_device_after_its_purge_keeps_the_block`: the purging device pulls first.
- `a_page_renamed_before_its_purge_arrived_is_kept_as_itself`.

The other arm, `an_edit_the_purging_device_had_received_goes_with_the_page`, passes on `main` and is red with the mark given to every purged block (`just falsify`), as are the three above through their untouched block. With the text mark removed the three are red and that one passes.

`a_purge_for_good_takes_a_block_the_other_device_edited_7586` stated the old rule and is deleted.

`deferred_keep_tests::a_block_edited_before_its_purge_arrived_is_kept` pins the mark inside `agaric-sync`, where a mutant of that crate is run: red with the text mark removed, while its tag twin passes. The two mutants of the changed lines were caught by tag tests before it existed.

Not tested: three devices through the sync path. By reading, only this device's own writes count, so a third device's edit is kept by that device when the purge reaches it.

Ran: the purge, keep, move, trash, space and sync suites across the workspace, `just clippy`, `just gen-sqlx` (no change to the cache).
