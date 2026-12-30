# Session 5549 — Trash and History, second half of #8054's second heading

Asked: the small and medium entries of #8054. This is the second half of "Trash, History", on top of the first: E9-05, V6-21+N7-18, V6-27, V6-16, V6-05, V6-20+N7-17, V6-09, V6-24, V6-30, V6-28, E1-25, and the small part of V6-11.

## Decisions

- **A slash command is an undo step of its own** in block mode: what was typed before it is saved first, and the editor starts a new history after it. In page mode Ctrl+Z still gives the typed command back as text, as the text there is one document.
- **After an undo the caret goes to the end of what changed**, found by comparing the text before and after. A step that changes no text keeps the caret where it was.
- **The view scrolls to an undone change only when none of its rows is on screen.**
- **Edits of one block within five minutes are one row in History.** The op log is untouched: the row lists its edits, and ticked while closed it stands for all of them. Opening or closing it unticks it. When *Load more* brings more of its edits, a ticked row takes them too, and shows the new number.
- **A History row links its page**, except for a change of that page's own title and in the page's own history. `batch_resolve` answers the page of a block for it.
- **On a phone the page a row in the Trash came from has a line of its own.** Its name comes in after the row, and the row must not grow under a finger (#8166).
- **V6-11 is met in part.** A row in the Trash shows two lines instead of one. A read-only view of a deleted page is a new screen and the maintainer's to choose.

## Traps

- The mock sent `created_at` of a history entry as an ISO string where the backend sends milliseconds. Nothing had read it as a number before, and the edits were not grouped on the mock only.
- A second Ctrl+Y pressed while the first is under way is dropped, as before; the test waits for the first.

- A folded row makes the list shorter than what was loaded. A cursor on the last row then moved up by one, which scrolled the list to its end after the Undo of a revert, and opening a row was announced as "Loaded 3 more entries". The test on the real commands showed the first; the second was found by reading.

## Left out

- The arrow box on phones is gone rather than moved: a tap does all it did.

## Tests

- The tests for the two faults under Traps fail without their fixes.
- 61 unit tests in the changed files fail with the sources of the first half.
- The new and changed browser tests passed 20 repeats each with more workers than cores: 8 on the real commands in the undo and History specs, one on the mock, one of the History controls on a phone.
- Before the merge of `main`: 589 browser tests on the mock passed; on the real commands 927 passed and four in History failed. Three of the four held the old rows or words, one was the fault above. After the merge and the fixes the four files they are in pass on the real commands (22 tests); the rest was not run again.
- The unit tests of everything the branch can change ran before the merge; the ones that failed held the old behaviour and are corrected, but for two that failed only under load.

## Review

One reviewer read the whole branch and ran it on the real commands. Fixed:

- A Ctrl+Z pressed before `/p1` or `/todo` had answered took the words typed before it, kept the priority, and Ctrl+Y did not bring the words back. Undo now waits for the command, as it does for `/h2`.
- After the undo of a sentence added at the end, the caret stood before the full stop, since both texts end in one.
- *Restore all* still counted the blocks inside the rows.
- Nothing held the page that the backend answers for a History row. The fixtures of `batch_resolve` do now.

The browser tests for the first and the third fail on the build before the fix, and passed 20 repeats each after it.

Not changed: after `/due` and `/schedule`, Ctrl+Z still goes through the typed command before it reaches the date, as before. Those writes name no op, so an undo entry of their own would take the typing with it. `docs/features/editor.md` names the commands the rule holds for.
