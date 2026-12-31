# Session 5635 — an edit made before its block is in the document

The fallback start, which replays the op log, loses from the engine what a peer sent since the last compaction, while the rows stay. An edit of such a block went to its row alone, and the next sync wrote the peer's text over it: the words were left only in the op log. A draft written back in that time was kept already (`DraftWrite::Waits`); a save was not.

**What it does now.** Such an edit leaves a `block_drafts` row whose `base_text` is the block's text from before the first of them (`draft::keep_until_block_arrives`). The import that brings the block merges the change into it, in the engine and before it projects (`merge_arrived_drafts`), and deletes the row. Where both devices changed the same words, both texts stay (`keep_both`). A draft that waits goes the same way now, so its words are there at the sync and not at the next start.

**Why in the import.** A write-back after the import leaves a time in which the row reads the peer's text, and an editor's save in that time supersedes the draft. Working out from the op log which edits a peer lacks is not possible: the log does not say what a peer has. Seeding the block from its row makes a second node beside the peer's.

**Traps.**

- The editor's autosave replaces the draft row, base and all, and its discard on leaving a block deletes it. `autosave_draft` keeps the base while the engine lacks the block; `discard_draft` drops only what was typed after the last save.
- A flush while the engine lacks the block rebases what was typed on the text it was typed on, the last own edit, not on the draft's older base (`typed_on_own`).
- When the import merges an edit and cannot write its rows, the merge is in the delta it still saves, so the draft is settled there too, or a restart makes the edit a second time.
- The engine can also get such a block from its row: a page moved to another space is seeded with its blocks (`hydrate_page_subtree_into_engine`). The kept edit is then in the seed, so its draft is settled there as at an import, or the next flush writes it twice. Not when the start replays that move: the drafts are written after it, and one typed before another device's edit reached the row would then be written over that edit.
- A draft of a block the engine holds is the editor's, and an import leaves it alone. Merging it as well writes the saved words twice in an ordinary sync.
- A device with no peer keeps nothing, so its autosave keeps the editor's own base.
- An edit the start replays is not kept. The own-peer fork guard (#792) refuses an import from a peer that has more of this device's changes than its engine, which is what that start leaves when the edit had reached the peer; but once this device has written enough again the guard cannot see it, and the edit would be made twice.

**Left as it was,** each tried on two devices: a task state, date, property or tag set or taken off in that time, a move and a delete give way to what the peer has. A block made under such a block stays on this device, with its text, and reaches no peer. An edit made before that start and not yet synced is overwritten.

**Red:** `cargo nextest run -p agaric --lib -E 'test(/session_save_tests::an_edit_/)'` with the change taken out: `an_edit_saved_while_the_engine_lacks_its_block_is_written_when_a_sync_brings_it` and `…_keeps_what_the_peer_wrote_since` read `from A` and `From A` where the typed words belong.

Each guard was then taken out alone, and each time a test of `session_save_tests.rs` went red. The full workspace suite ran on the change. The random histories (`everyday_history_tests.rs`) never take the replay boot, so they show only that ordinary syncing is unharmed.
