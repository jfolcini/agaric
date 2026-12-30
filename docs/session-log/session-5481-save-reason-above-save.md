# Session 5481 — The reason for a refused save stands above Save

#8042 (PR #8085) made the reason for a refused save in *Edit as Markdown* stick to the foot of the window.
#8038 (PR #8084) made the row with *Save* and *Cancel* stick there too, and the two merged without a conflict: on a computer the row covered the reason.
The reason now stands in that row, above the buttons. On touch, where both buttons are on the pinned bar, it stays on the bar as before.

The new test in `e2e/nothing-cut-off.spec.ts` was red on `main`: the reason ended at 720 px, the window's foot, and *Save* began at 676.

Trap: the buffer writes its own selection back shortly after it opens, so a click and a key sent at once put the text above the first block.
There `due_date:: soon` is a page property, and the save goes through. The test types where the buffer's caret already is.

Ran: the four *Edit as Markdown* tests of that spec, 12 times each; type check, oxlint, and the unit tests related to `PageSourceEditor`.
