# Session 5553 — a draft waits for its block

Words typed in a block another device made were lost after a crash, when the next start was a replay boot. Session 5404 has the reproduction.

## What was wrong

A replay boot builds the engine from the snapshots, so it no longer holds what a peer sent since the last pass, while the rows do. An edit of such a block reaches its row alone (`on_engine_block`), and the next sync brings the block back and projects the peer's text over the row. Boot wrote the draft that way and deleted it, so the words were in the op log and nowhere a sync reads.

## What changed

`draft::write_draft_in_tx`, the one write of boot recovery, `flush_draft` and `flush_all_drafts`, keeps the draft's row when the engine does not hold its block and the device has a peer (`peer_refs`). The text still goes to the block's row, so the user sees it after the crash. The kept row is anchored at that op, which would otherwise supersede it, and now holds the text written and the text it was written over. A later write-back that finds the text in the row writes nothing (`DraftWrite::Waits`). The first one after a sync brought the block replays the draft's change on the engine's text: both devices then read the words, beside what the peer wrote meanwhile.

The row has to be rewritten, not only anchored. A draft typed before a peer's edit reached the row is merged with that edit when it is written, so the row no longer reads as the draft's own text, and the unchanged draft was merged in again at every start (the reviewer's finding: the words twice after the first start, seven times after the fourth). A draft with no `base_text` was written whole over what the peer wrote while it waited.

Session 5404's guard kept the draft and wrote nothing. That hides the words until the start after the next sync, and a user who types them again in the meantime replaces the kept row and makes a save, which is lost (below). Writing the row as before and keeping the draft costs a second op for the same text.

`peer_refs` is the test for "a sync can bring it". Without it `recovery::tests` go red, six here and 25 under session 5404's guard: their vaults hold rows the engine never had, and nothing would ever take those drafts. A draft kept for a block that stays out of the engine costs one row, read at each start.

`recover_single_draft` now deletes the orphan rows it skips; its caller deleted every row it was done with, the kept one included.

The editor discards the draft of every block it leaves, typed in or not (`useEditorBlur`), so moving the cursor through the block deleted the kept row. The `delete_draft` command now goes through `draft::discard_draft`, which keeps a row while the engine lacks its block, the device has a peer, and the block's row holds the draft's text. Without the last condition a draft of text the user typed and took out again within the autosave's two seconds was kept too, and the next write-back put the text back on both devices (the reviewer's second look).

## Not fixed

Three ways the words are still lost, all in a block the engine lacks. None needs the user to do anything unusual.

- **A save in the window.** `edit_block` on such a block reaches the row alone and the sync writes the peer's text over it (a probe beside the new tests, not committed: the row reads `from A, saved on B`, and `from A` on both devices after the sync). The op supersedes any draft of the block, a kept one included, so restored words that the user edits before the sync go with it.
- **Typing on in the block.** The editor's autosave replaces the kept row with one whose base is the row's text, so only the new words are replayed.
- **The cursor in the block after the sync, before the next start.** The engine holds the block by then, so the discard deletes the row. In that time the block reads as the peer wrote it; the words come back at the next start, which is when drafts are written.

What would close them, as far as this session saw: the draft's row can be the durable mark of "this text reached SQL only", with no new column. The SQL-only branch of an edit would write or update it (keeping the base it has), `save_draft` would keep the base of a row whose text is the new draft's base, and the task that follows a sync's import (`SpacePlacementSink::spawn_after_import`) would write the drafts that waited, told from one being typed by their anchor: the op at it is this block's edit to the draft's own text. That is a change to the save path and to what a sync session does at its end, so it was left for a decision. Ops other than a text edit made in the window (a property, a move, a delete) are lost the same way and a draft row cannot carry them.

## Reds

`cd src-tauri && cargo nextest run --workspace -E 'test(its_block) | test(a_draft_that_waited)'` on main with the tests added: the two `…is_written_again_once_a_sync_brought_it` tests gave `left: (None, "from A, typed on B", 0)`, `right: (… 1)`, and the third `left: (Some("From A"), "From A", 0)`.

Each part broken once with `just falsify`:

- never waiting: the three tests above, as on main;
- waiting without a peer too: `a_draft_does_not_wait_for_its_block_on_a_device_with_no_peer` (`1` draft, not `0`) and six `recovery::tests`;
- writing again though the row holds the text: `left: 2, right: 1` edits for two boots, and a flush counted;
- the anchor left where it was: the second boot drops the draft as superseded;
- a waiting row counted as flushed: `left: 1, right: 0`;
- an orphan's row left by `recover_single_draft`: `draft_for_soft_deleted_block_is_skipped_and_cleaned_up` and, for a deleted parent, `draft_with_deleted_parent_is_skipped`;
- the kept row left holding the draft's own text: `a_waiting_draft_merged_with_a_peers_edit_is_written_once` (`left: 1, right: 0` flushed, the words written a second time);
- the kept row left holding the draft's own base: `a_waiting_draft_with_no_base_keeps_what_the_peer_wrote_since` (`from A, typed on B`, without what A wrote);
- the editor's discard deleting a waiting row: `a_draft_that_waits_for_its_block_outlives_the_editor_leaving_the_block` (`0` drafts, not `1`);
- the discard keeping a row whose block the engine holds, or one on a device with no peer: the same test's second half and the no-peer test (`1` draft, not `0`);
- the discard keeping a draft of text the row does not hold: `a_draft_of_text_taken_back_is_discarded_though_the_engine_lacks_its_block` (`1` draft, not `0`).

## What ran

`just check-be` on `main` as of #8126: format, clippy, and the 7,388 tests of the three crates changed and what depends on them, all green. `just gen-sqlx` for the three new queries, and `specta_tests` for two doc comments in `bindings.ts`. No spec in a browser or on the real binary: the failure needs two devices and a kill between a sync and a boot, which only this file's two-device harness has.
