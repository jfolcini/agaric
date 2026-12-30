# Session 5550 — Trash and History, first half of #8054's second heading

Asked: the small and medium entries of #8054. This is the first half of "Trash, History", on top of the two pull requests for its first heading: V6-02, V6-07, V6-18, V6-01, V6-14, V6-15, V6-13, J6-10, N4-20. S6-02 was already gone with #8089, E2-08 and V6-19 with #8077.

## Decisions

- **The Trash's search runs in the backend** (`search_trash`). It folds case and accents, which SQL's `LIKE` does not, so it reads the space's deleted blocks and matches in Rust. A line found inside a deleted page gives the page's row, with the line under it.
- ***Restore all* and *Empty Trash* are hidden during a search.** Both take the whole Trash, and beside three results they read as if they took those three.
- **Shift+R with nothing selected restores the row under the cursor.** Shift+Delete still needs a selection: it cannot be undone.
- **Undoing a page's delete offers *Open*, not *Redo*.** The delete closed the page, and *Redo* would only delete it again; Ctrl+Y still does.
- **The text a block was created with can be restored.** The lock said it could not, though restoring writes an ordinary edit.

## Traps

- *Undo* on a revert's message runs the callback of the render it was made in. It held the newest row from before the revert, so the list went one row too far; only the test on the real commands showed it. The newest row is a ref now.
- `HistoryEntry` rows on the real backend come 50 at a time out of 80 or more after the seed, where the mock has six; a test that presses End meets another row there.

## Tests

- 34 unit tests in the changed test files fail with the old sources, ten of them only because a prop has another name. So does the conformance fixture for the new command, whose expected rows the backend wrote.
- The three new or changed browser tests on the real commands (a page found by a line in it and restored; a revert far down the list and its Undo; Open after Ctrl+Z) passed 20 repeats each with twice as many workers as cores.
- So did "writing after a revert takes its message away, …" on the real commands and "Shift+Click on the checkboxes …" in History on the mock.
- Tried by hand on the real commands: the first text of a block restored from its history, which then lists three changes.
- Ran: the Rust tests around the Trash, the fixtures, the bindings and the command list; the unit tests of the changed files; the Trash, History and undo specs on the mock and on the real commands.

## Review

One reviewer read the branch and ran it on the real commands. Everything it found is fixed:

- *Undo* on a revert's message put back the text from before, also over a line written since, and Ctrl+Z did not bring that back. *Go back to here* had the same fault before. The message now goes at the first change made after it, and text still being typed or saved as *Undo* is pressed counts as one.
- Shift+R with nothing selected restored a row before any key had shown where the cursor is, and one row after another while held.
- *Load more* jumped once a revert under a filter had pushed the old newest row out of the rows read again, and a screen reader was told that the revert's own rows were loaded.
- A restore that landed while a comparison was still loading left it empty.
- Three comments described code that is gone.
