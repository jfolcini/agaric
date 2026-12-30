# Session 5549 — Trash and History, second half of #8054's second heading

Asked: the small and medium entries of #8054. This is the second half of "Trash, History", on top of the first: E9-05, V6-21+N7-18, V6-27, V6-16, V6-05, V6-20+N7-17, V6-09, V6-24, V6-30, V6-28, E1-25, and the small part of V6-11.

## Decisions

- **A slash command is an undo step of its own** in block mode: what was typed before it is saved first, and the editor starts a new history after it. In page mode Ctrl+Z still gives the typed command back as text, as the text there is one document.
- **After an undo the caret goes to the end of what changed**, found by comparing the text before and after. A step that changes no text keeps the caret where it was.
- **The view scrolls to an undone change only when none of its rows is on screen.**
- **Edits of one block within five minutes are one row in History.** The op log is untouched: the row lists its edits, and ticked while closed it stands for all of them. Opening or closing it unticks it, so a tick never means rows that are not shown.
- **A History row links its page**, except for a change of that page's own title and in the page's own history. `batch_resolve` answers the page of a block for it.
- **V6-11 is met in part.** A row in the Trash shows two lines instead of one. A read-only view of a deleted page is a new screen and the maintainer's to choose.

## Traps

- The mock sent `created_at` of a history entry as an ISO string where the backend sends milliseconds. Nothing had read it as a number before, and the edits were not grouped on the mock only.
- A second Ctrl+Y pressed while the first is under way is dropped, as before; the test waits for the first.

- A folded row makes the list shorter than what was loaded. A cursor on the last row then moved up by one, which scrolled the list to its end after the Undo of a revert, and opening a row was announced as "Loaded 3 more entries". The test on the real commands showed the first; the second was found by reading.

## Left out

- The arrow box on phones is gone rather than moved: a tap does all it did.

## Tests

- The tests for the two faults under Traps fail without their fixes.
- Before the merge of `main`: 589 browser tests on the mock passed; on the real commands 927 passed and four in History failed. Three of the four held the old rows or words, one was the fault above. After the merge and the fixes the four files they are in pass on the real commands (22 tests); the rest was not run again.
- The unit tests of everything the branch can change ran before the merge; the ones that failed held the old behaviour and are corrected, but for two that failed only under load.
