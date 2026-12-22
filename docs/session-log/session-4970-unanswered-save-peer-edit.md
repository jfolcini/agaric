# Session 4970 — A save sent under an unanswered one no longer overwrites a peer's edit

Closes #7625, found by the review of session 4958.

**Cause**

A save tells the backend which text it started from, so the backend can replay the change on what the block holds now. While an earlier save of the block was unanswered, that text was not known, and `edit`, `splitOff` and `mergeInto` sent none. The backend then wrote the text as sent, over anything a peer had changed in between. Leaving a block just after its idle commit was enough.

**Fix**

The page store sends the saves of one block one at a time. A save made while another is unanswered waits for the answer and starts from the text that save sent, or, if it failed, from the text that one had started from. Taking the sent text after a failure would make a second save of the same text look like no change, and the words would be gone.

- A save with none ahead still goes out in the caller's tick.
- An edit that fails acts on the block only if no newer save of it is waiting. A reverted one puts back what the save before it left; typed text stays, as session 4960 has it.
- A delete waits for the unanswered saves of the blocks it removes, since a queued one would find its block gone.
- A slash command or *Turn into* writes its text through the same queue (`sendText`), so it has the last word over the saves before it.
- A split, merge or delete that waits for a save is on screen before its command goes out. A create or move made meanwhile counts its slot with that change done, so it goes out after it (`inTurn`).
- A split or merge gives its answer before it reloads the page: the reload waits for the edits queued behind it, and they wait for that answer.

**Merged with #7629**

#7629 keeps the typed text of a failed save in the block as unsaved, with the text the backend held as its base. The two meet in these places:

- A save with none ahead of it starts from the unsaved text's base when the block has one. A save that waited starts from what the save before it left, which is that same base after a failure.
- What a reverted edit puts back (the text shown before it) and what the list check compares with (the text last saved) are now two values: they differ once a failed save's text stays on screen.
- Typed text whose save fails is marked unsaved even when a newer save is waiting behind it, without a toast. If the newer one lands, the mark goes; if it is a checkbox, a slash command or a merge and fails too, the typed text is what the block goes back to.
- A save that lands always clears the mark, as one save goes out at a time and the mark can only be an older one's. It used to stay when newer text was in the block; if that text then failed and was taken back, leaving the page stored `one two three two`.
- Typed text whose save fails is marked even when its block has just been deleted or merged away: that change may fail too and bring the block back.
- A split that lands clears the mark before it may reload the page, which showed the whole unsaved text again, the part it had cut off included.
- A slash command's write that lands clears the unsaved mark. Without that, a reload would show the older unsaved text over the command's.

**Checked and left alone**

- Drafts keep an empty base while a save is unanswered. The row is written at once and cannot know how the save will end; replayed from the older text it could write that save's change twice.
- Leaving the page: the queued save still goes out, covered by the spec.
- Closing the window, from reading the code only: a queued save that has not gone out is lost unless a draft row holds it. The app does not wait for running commands when it exits, so before this change a second save waiting for a busy database was lost the same way. What is new is the short gap between the first answer and the second send.
- Page mode has its own save queue and never sends two at once.
- Writes that never carried a base (slash commands, *Turn into*, a typed marker folded on blur) still carry none, so they still overwrite a peer's edit.

**Tests**

- `e2e/unanswered-save-peer-edit.spec.ts`, on the bridge: leaving the block, one more key and then leaving, Enter in the block, and the next block merged into it, each with the first save stored and failed; one more key and then leaving the page; and a peer's edit between the two saves. All ten were red with the reducer of `main`, on the peer's text missing. An eleventh, a slash command after two saves, covers a fault of this branch's first version (below). With the fix: 33 of 33 over three rounds.
- `src/stores/__tests__/page-blocks.save-queue.test.ts`: the same pairs in the store, three edits in a row, failures and what they put back, commands, the order of creates and moves against waiting splits, merges and deletes, and the reload after a failed split or merge.
- Mutants on the changed lines of `page-blocks-reducers.ts` and `page-blocks-optimistic.ts`: 4 of 103 were left before the last three fixes, after tests were added and idle guards removed. Two need a command on a block the store does not hold; two only add a tick before a move of several blocks.

**Review**

The independent review found two faults in the first version, both fixed here:

- A slash command wrote past the queue. With two saves before it, the second went out after it and was replayed on top: `# … two  two /heading` was stored. The bridge case was red on that version in 5 of 6 runs; the store test is red every time.
- A delete waited for the saves of every block on the page, so a create further down overtook it and was stored in the wrong place. The review's narrower wait left a delete of the block being saved, and a split, open; `inTurn` covers those and the merge, which was wrong on `main` too. Eleven of the sixteen order tests were red on the first version.

Its second pass, over those fixes, found three smaller gaps, each fixed with a store or component test that was red first:

- A slash command in a block Enter had just made did not wait for the block's create.
- A create started in one of a few ticks after a save answered still went out before the delete that had waited for that save.
- Already on `main`: typing on after a slash command and leaving the block, then having the command's write fail, put the text from before the command over the typing.

3,600 random interleavings of the store's actions, run by the reviewer, never hung.

A third pass, over the last fixes and the merge with #7629, found the two faults above about the mark, both also on `main`, and a base forgotten when an edit sent without one failed behind an edit that had one. Each has a store test that was red first.

A fourth check gave every typed character its own letter and looked for each exactly once in the backend. It found two regressions of this branch, each with store tests that were red first:

- Typing behind a split or merge that failed was replayed from the text before it, so the split's cut text was lost or the merged block's text stored twice. It is now replayed from the text it was typed on.
- A peer's text taken into the store while saves were still waiting was written twice by the next edit. Only the newest save puts it on screen now, and an edit whose editor started from exactly what the backend last wrote is replayed from that.

A bulk delete now waits only for the saves of the blocks it removes, as the reviewer bot asked.
