# Session 5283 — a click below while a line is being saved

The ten-pass end-to-end round before 1.1.0 found one failure in its first 849 tests: `journal-add-block-reuses-empty.spec.ts`, "a click on the empty part below a day starts a line, or takes its empty last one", with two lines where three belong.

**A quick next click in the journal was dropped.** A click below the notes puts the caret in a new line before the backend has answered for it. The journal ignored every further press for that day until the answer came, so that a double-click adds one line. Whoever wrote a word and clicked again within that time got nothing, without a message. The journal now ignores the press only while the line being added is still blank. A page never had this guard. The review found that a tap was still dropped: it leaves the line's editor open, so the text is not in the store yet. The check now reads the editor first.

**A key sent before the editor has the focus is lost.** Checking the fix, one run stored "irst" for "first". The editor takes the focus a frame after it shows, and seven specs and `replaceEditorText` sent keys as soon as it was visible. Nobody types within a frame, so the tests now wait for the focus.

Shown red on the real commands, `AGARIC_E2E_BRIDGE=… npx playwright test -g 'just written' e2e/journal-add-block-reuses-empty.spec.ts`, with the answer to `create_block` held back: the click fails in 10 of 10 runs before the fix, the tap in 10 of 10 with the click's fix alone, and neither in 20 of 20 after. With random delays on every backend answer, the reviewer saw the original test fail in 13 of 40 runs before and none of 40 after. `npx vitest run src/hooks/__tests__/useJournalBlockCreation.test.ts` fails without the guard's new condition, and without the guard.

The lost key: with every animation frame 80 ms late, the tests of those specs that type failed in 10 of 24 runs on the real commands before the waits, and in none of 26 after.
