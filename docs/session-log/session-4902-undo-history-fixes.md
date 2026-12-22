# Session 4902 — undo, redo, revert and restore act on what still stands

Ten findings from a code read, none reproduced beforehand. Each got a test that failed on the predicted assertion before its fix, except the test repairs, which were shown red by breaking the code they cover.

## What shipped

- **Undoing a move ranks like the engine.** `reverse_move_block` moves the block in the engine first and writes both groups' positions from the engine's order, trashed siblings counted. It ranked live siblings only, so the next import wrote one block's engine rank into a group ranked another way and moved it, on this device alone. The live-only rank stays for a block the engine lacks. `extra_exclude` survives, but only as a shift of the slot: a sibling still waiting for its own reverse is stepped over, not left out of the ranks.
- **Reverting a delete does not undo a later one.** `apply_reverse_restore_block` returns before the ancestor walk when the block's `deleted_at` is another delete's stamp. It restored the parent and left the block in the trash, in SQL only.
- **A tag page's respelling undoes alone.** `with_tag_path_partners` also compares the names before the edit. They come from `prior_text`, or from the op `prev_edit` names: `prior_text` is recorded only when no op holds the text, so reading it alone would have left the rule without effect on ordinary edits.
- **A point-in-time restore skips and counts more.** One `reverse_preflight` covers a move, an edit of a block a peer deleted, and a tag or reference whose target was purged. A page delete whose title is taken still refuses the whole restore.
- **An agent's undo of a cross-page move refreshes both pages.**
- **Page undo passes over ops already undone.** The suggested fix, op refs from the priority and attachment commands, was not needed. The enumeration leaves out any op another op reverses, so depth 0 always means the newest op still standing, and the store's `undoDepth` counter went, with `paired_rename_of`, which existed to correct it. An op undone and redone stays out too: its redo is in the stream for it.
- **Redo caps groups, not ops**, so a group of more than 100 stays whole.
- **`HistoryPanel` keys rows by device and seq.**
- **The mock**: undoing a batched priority or date change restores the column; undo ranks siblings with the forward helpers, now in `siblings.ts`, which both sides import.

## Traps

- `undo_page_group_after_ref_undo_stays_offset_coherent_2468` and the group differential test pinned the old depth, which counted undone ops. They now ask at depth 0.
- The mock leaves `revert_ops` to the real backend and skips the end state of any fixture that calls it, so a case added to `tag_page_revert.json` pins the backend only. `tag_page_respelling_undo.json` uses `undo_ops` for that reason.
- `restore_page_to_op_includes_op_present_at_tx_open` could not fail for the reason it named; `restore_page_to_op_reverts_ops_after_target` covers what it did check, so it is deleted.

## Independent review

Two rounds, eight findings, all fixed here:

- **A restore trashed a block that was deleted and brought back since the target.** Its restore was reversed, and the reverse of the delete before it looked for the delete's own stamp. With an edit in the range, `main` failed whole and this branch skipped the edit; without one, both trashed the block and reported nothing. The sweep now leaves out the restore of a delete later than the target, which also covers a delete a peer made. A peer's delete carries the peer's clock, so a badly skewed one can misjudge it.
- **A History revert of both a delete and the restore after it** had the same end. The batch hands the new stamp on.
- **Ctrl+Z passed over an op whose undo was reverted from the History view**, and took back an older edit. Such an op is in the stream again. The mock refuses `revert_ops`, so it cannot reach this state and keeps its rule.
- Stale names: `expandedSeq` in two comments, the depth counter in a test title, the attachment preflight in three test comments, and a doc comment left on the wrong test.

## Checks

- **Reds.** Ten backend tests before the fixes, then one for each review finding above. The three `restore_block` rules were also broken one at a time, in both sweeps, and caught.
- **Mutants, Rust:** 76 on the changed lines, 65 caught, 9 unviable, 2 survived. One survivor was a second copy of the attachment-bytes check, which is deleted; the other now has a test, `undoing_a_move_the_engine_lacks_ranks_the_live_blocks_of_both_groups`. Variants that differ only in the placeholder they return were left out.
- **Mutants, frontend:** on the changed lines of `undo.ts` two survive, both equivalent and in `mutation-accepted.tsv`. In `HistoryPanel.tsx` the nine survivors were guards nothing could observe, and are deleted.

## Left alone

- The redo path has no preflight: redoing an `add_tag` whose tag was purged is refused with a database error.
- A space's own block has no `space_id`, so its undo skips the engine. No user can reach that.
