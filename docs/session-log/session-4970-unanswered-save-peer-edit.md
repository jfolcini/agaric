# Session 4970 — A save sent under an unanswered one no longer overwrites a peer's edit

Closes #7625, found by the review of session 4958.

**Cause**

A save tells the backend which text it started from, so the backend can replay the change on what the block holds now. While an earlier save of the block was unanswered, that text was not known, and `edit`, `splitOff` and `mergeInto` sent none. The backend then wrote the text as sent, over anything a peer had changed in between. Leaving a block just after its idle commit was enough.

**Fix**

The page store sends the saves of one block one at a time. A save made while another is unanswered waits for the answer and starts from the text that save sent, or, if it failed, from the text that one had started from. Taking the sent text after a failure would make a second save of the same text look like no change, and the words would be gone.

- A save with none ahead still goes out in the caller's tick.
- An edit that fails puts back what the save before it left, and only if no newer save of the block is waiting.
- A delete waits for the saves queued on the page, since a queued one would find its block gone.
- A split or merge gives its answer before it reloads the page: the reload waits for the edits queued behind it, and they wait for that answer.

**Checked and left alone**

- Drafts keep an empty base while a save is unanswered. The row is written at once and cannot know how the save will end; replayed from the older text it could write that save's change twice.
- Leaving the page: the queued save still goes out, covered by the spec.
- Closing the window, from reading the code only: a queued save that has not gone out is lost unless a draft row holds it. The app does not wait for running commands when it exits, so before this change a second save waiting for a busy database was lost the same way. What is new is the short gap between the first answer and the second send.
- Page mode has its own save queue and never sends two at once.
- Writes that never carried a base (slash commands, *Turn into*, a typed marker folded on blur) still carry none.

**Tests**

- `e2e/unanswered-save-peer-edit.spec.ts`, on the bridge: leaving the block, one more key and then leaving, Enter in the block, and the next block merged into it, each with the first save stored and failed; one more key and then leaving the page; and a peer's edit between the two saves. All ten were red with the reducer of `main`, on the peer's text missing. With the fix: 30 of 30 over three rounds.
- `src/stores/__tests__/page-blocks.save-queue.test.ts`: the same pairs in the store, three edits in a row, failures and what they put back, deletes, and the reload after a failed split or merge.
- Mutants on the changed lines of `page-blocks-reducers.ts`: 9 of 68 survived the first run. Five were in guards that did nothing and one in a fallback that did nothing, all removed; three were missing tests, added. Second run: none of 56 survived.
