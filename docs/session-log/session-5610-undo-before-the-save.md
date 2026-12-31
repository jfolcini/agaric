# Session 5610 — Ctrl+Z pressed before a save has answered

`copy-blocks` was run with every answer of the backend up to 300 ms late (`E2E_LATE_ANSWERS=300`), as on a slow phone. Two of the failures were the app; the review of their fix found a third fault.

- *Ctrl+Z right after pasting over highlighted text took back the paste alone.* The highlighted text stayed deleted until a second press. Paste and deletion are one step of the page's undo, but the paste was also a step of the editor's own until its save had answered. It leaves the editor's history as soon as it is in now.
- *A `#name`, a property line or a task marker pasted over highlighted text was lost when the block was left.* It was taken for saved, and was not. It is saved with the paste now, one Ctrl+Z takes it back, and it becomes a tag, property or task when the block is left.
- *Ctrl+Z on a change over two days did not see a newer change still being saved in the other day.* The app refuses such an undo, as it would take the newer change with it. It looked before that change was recorded. It waits for what is being saved in the other day now. So does a redo, which such a change ends.

The browser tests of the two undo faults hold the answer of that one save back: red 4 of 4 before, green after. The pasted `#name` has two of its own, red 8 of 8 before. All are new but the one for two days, *an undo or a redo in one day leaves what was written since in the other*.

The rest of what failed was the tests, in session 5609.
