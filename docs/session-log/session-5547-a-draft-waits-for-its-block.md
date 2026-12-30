# Session 5547 — a draft waits for its block

Words typed in a block another device made were lost after a crash, when the next start was a replay boot. Session 5404 has the reproduction.

## What was wrong

A replay boot builds the engine from the snapshots, so it no longer holds what a peer sent since the last pass, while the rows do. An edit of such a block reaches its row alone (`on_engine_block`), and the next sync brings the block back and projects the peer's text over the row. Boot wrote the draft that way and deleted it, so the words were in the op log and nowhere a sync reads.

## What changed

`draft::write_draft_in_tx`, the one write of boot recovery, `flush_draft` and `flush_all_drafts`, keeps the draft's row when the engine does not hold its block and the device has a peer (`peer_refs`). The text still goes to the block's row, so the user sees it after the crash, and the row's anchor moves to that op, which would otherwise supersede the draft. A later write-back that finds the text in the row writes nothing (`DraftWrite::Waits`). The first one after a sync brought the block replays the draft's change on the engine's text: both devices then read the words, beside what the peer wrote meanwhile.

Session 5404's guard kept the draft and wrote nothing. That hides the words until the start after the next sync, and a user who types them again in the meantime replaces the kept row and makes a save, which is lost (below). Writing the row as before and keeping the draft costs a second op for the same text.

`peer_refs` is the test for "a sync can bring it". Without it `recovery::tests` go red, six here and 25 under session 5404's guard: their vaults hold rows the engine never had, and nothing would ever take those drafts. A draft kept for a block that stays out of the engine costs one row, read at each start.

`recover_single_draft` now deletes the orphan rows it skips; its caller deleted every row it was done with, the kept one included.

## Not fixed: a save in the same window

`edit_block` on such a block is lost the same way (a probe beside the new tests, not committed: the row reads `from A, saved on B`, and `from A` on both devices after the sync), and so is text typed on in the block after the boot: the editor's autosave replaces the kept row with one whose base is the row's text, and the blur's save deletes it. The draft's row cannot carry a save, because the frontend deletes it when the save answers. A save needs its own durable mark of "this edit reached SQL only", on the op or the block, which an import that brings the block reads to replay the edit. Without such a mark an import cannot tell an edit the peer never got from one it already holds and has written past, and replaying the second writes over the peer's text. That is a column or a table.

## Reds

`cd src-tauri && cargo nextest run --workspace -E 'test(its_block) | test(a_draft_that_waited)'` on main with the tests added: the two `…is_written_again_once_a_sync_brought_it` tests gave `left: (None, "from A, typed on B", 0)`, `right: (… 1)`, and the third `left: (Some("From A"), "From A", 0)`.

Each part broken once with `just falsify`:

- never waiting: the three tests above, as on main;
- waiting without a peer too: `a_draft_does_not_wait_for_its_block_on_a_device_with_no_peer` (`1` draft, not `0`) and six `recovery::tests`;
- writing again though the row holds the text: `left: 2, right: 1` edits for two boots, and a flush counted;
- the anchor left where it was: the second boot drops the draft as superseded;
- a waiting row counted as flushed: `left: 1, right: 0`;
- an orphan's row left by `recover_single_draft`: `draft_for_soft_deleted_block_is_skipped_and_cleaned_up` and, for a deleted parent, `draft_with_deleted_parent_is_skipped`.

## What ran

`just check-be`: format, clippy, and the 7,375 tests of the three crates changed and what depends on them, all green. `just gen-sqlx` for the two new queries.
