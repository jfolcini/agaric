# Session 5335 — undo keeps what another device wrote in the line

Found by the wider random test (branch `claude/everyday-wider`, seed 10817014): B writes in a line, A's words arrive in the same line, B presses `Ctrl+Z`. The undo wrote back the text from before B's edit, so A's words went too, on every device, and redo did not bring them back.

**Fix.** An undo or redo of an edit is replayed on the text the block holds now (`rebase_edit`, as an editor's save is since #7904), and records the text it overwrites in the op's `prior_text`, so the next redo or undo keeps the other device's words as well. Only when no later edit of this device still stands in the block: edits undone out of order on one device give the text they always gave. Where both changed the same words, the old text comes back whole, as before. A revert from the History view and a restore to an earlier point put back the text they show, and are left alone.

**Tests.** On one device, each order of undoing two or three edits, and random edits, undos and redos, of which none is replayed. `undo_and_redo_of_an_edit_keep_what_another_device_wrote_in_the_line` on two devices, and its twin on the browser mock.
