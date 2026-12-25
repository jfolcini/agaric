# Session 5283 — a click below while a line is being saved

The ten-pass end-to-end round before 1.1.0 found one failure in its first 849 tests: `journal-add-block-reuses-empty.spec.ts`, "a click on the empty part below a day starts a line, or takes its empty last one", with two lines where three belong.

**A quick next click in the journal was dropped.** A click below the notes puts the caret in a new line before the backend has answered for it. The journal ignored every further press for that day until the answer came, so that a double-click adds one line. Whoever wrote a word and clicked again within that time got nothing, without a message. The journal now ignores the press only while the line being added is still blank. A page never had this guard.

Shown red on the real commands, with the answer to `create_block` held back: the new test in the same spec fails in 10 of 10 runs before the fix and in none of 10 after, with the round's own message. The hook's new unit test fails without the fix, and also checks that a double-click still adds one line.
