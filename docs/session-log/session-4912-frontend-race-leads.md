# Session 4912 — Reloads and late pages that overwrote newer state

A code review by reading left six leads about frontend races. Each got a test that had to fail first; four did, and two were already fixed.

**Fixed**

- A page reload racing a delete, a multi-block delete, a multi-block move, a text edit or a task-state change on several blocks brought the old rows back until the next load. These writes now take the same load hold as the other optimistic writes, so a reload waits for them and a read already sent is sent again. The brief named deletes and moves; `edit`, `writeTodoStates` and `clearTaskStates` had the same gap.
- Closing the PDF reader while *Save* runs destroyed the document pdf.js was writing out, and the comment was lost. The reader stays open until the save ends.
- The agenda's *Load more* added a page to whatever list was on screen when it arrived. Each run of the query now has an `AbortSignal` that the page checks.
- A failed hover prefetch was handed to the page opened next, which showed an error. That page now reads for itself.

**Traps**

- A hold must be released before anything that awaits `load()`: the rollback of `remove` and the reconcile of `moveBlocks` do, and would wait for themselves.
- A paste's toast looked up its undo entry after the paste's reload. That reload now waits for an edit in flight, whose entry would then be on top, and *Undo* would have taken back the edit. The entry is read in `onPasted`, before the reload.

**Not changed**

- Restores: undo and *Restore* load after the command, and that newer load discards an older read.
- The Pages list retrying page 2 in a loop is fixed on `claude/search-palette-fixes`.
- A row left shifted by a cancelled touch was fixed in #7561.
