# Session 5530 — What a late answer broke: a paste, a rename, a task, a title and three undos

The browser specs of the real backend named p to z were run with every answer of the backend held for up to 300 ms (`E2E_LATE_ANSWERS=300`), as on a slow phone or a large vault. What failed was the app six times and the tests' own waits otherwise.

**The app was at fault.**

- *What you typed while a paste was still being saved was lost.* The paste then replaced the line it was typed in. The keys are now held and go in behind what was pasted, as they already did for a new line (`type-ahead.ts`).
- *A page renamed while the references panel looked up titles showed its old name again.* The panel's answer was older than the rename. It no longer overwrites an entry written since it asked.
- *Enter right after typing `- [ ] ` made the next line a bullet and no task.* The task waited for the write that had made the line a bullet, and Enter copied what was there until then. The task shows at once now.
- *Ctrl+Z right after a picture's caption, width or side, or a page's icon, took back the change before.* Undo did not know of their writes. `useSaveImageProperty` now carries the hold for all four picture writes, which each had their own copy of the call.

- *Enter or Down in the title of a page still opening put the letters typed next in the title, or nowhere.* The page's text was not there yet to go to. The title now waits for it, for up to five seconds and only while the cursor is still in it. This is why `page-keys-into-text` *Down goes from the title into the text* and `rename-nested` failed by chance in CI.

- *Ctrl+Z brought back an empty line the app had tidied away.* This one needs no late answer. A look inside a line with nothing under it, or Enter and then another line, leaves an empty block that the app deletes. With no step of its own left, undo took the page's newest change, which was that delete. `keys-in-blocks` passed only because it left within the half second in which the block's create and delete are one step. The app now deletes such a block by `delete_leaked_block`, as its own change, and undo passes over it and over the block's create, as it already did for the clean-up at start. Where any other change names the block (it was written in, or a line was moved into it and out again), its delete stays a step: hiding that too left every change before it out of reach of undo, which the review found.

**The tests were at fault in ten places.** `outlastUndoGroup` counted the 500 ms from the moment a change was on screen; the app counts from the answer, so two changes could still join. It now waits for the answers first. The third letter in `suggestion-keyboard`, the ids in `paste-lands` and the first run's message in `search-replace` were read too early. Two tests of `undo-last-thing` and one of `undo-redo-blocks` left a view, or made the next change, before the step they had made was answered, which gives it to the next view or to the next place in the order. `tag-page-table` measured a table before its scroll area had seen the narrower window, and `tag-suggested-properties` opened a list while the table above it was still coming in. The soak's own `settleBackend` did not wait for the answers the soak held.

Left as they are: `ticked-blocks` *a menu row leaves the page where it is* sets 45 tasks one by one, which is on purpose (the batch command makes no repeats), and `tag-page-table` seeds by some 360 calls. Both only run out of time while every answer is held.
