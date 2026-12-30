# Session 5520 — What a late answer broke: a paste, a rename, a task and two undos

The browser specs of the real backend named p to z were run with every answer of the backend held for up to 300 ms (`E2E_LATE_ANSWERS=300`), as on a slow phone or a large vault. What failed was the app four times and the tests' own waits otherwise.

**The app was at fault.**

- *What you typed while a paste was still being saved was lost.* The paste then replaced the line it was typed in. The keys are now held and go in behind what was pasted, as they already did for a new line (`type-ahead.ts`).
- *A page renamed while the references panel looked up titles showed its old name again.* The panel's answer was older than the rename. It no longer overwrites an entry written since it asked.
- *Enter right after typing `- [ ] ` made the next line a bullet and no task.* The task waited for the write that had made the line a bullet, and Enter copied what was there until then. The task shows at once now.
- *Ctrl+Z right after a picture's caption, width or side, or a page's icon, took back the change before.* Undo did not know of their writes. `useSaveImageProperty` now carries the hold for all four picture writes, which each had their own copy of the call.

**The tests were at fault five times.** `outlastUndoGroup` counted the 500 ms from the moment a change was on screen; the app counts from the answer, so two changes could still join. It now waits for the answers first. The third letter in `suggestion-keyboard`, the ids in `paste-lands` and the first run's message in `search-replace` were read too early. The soak's own `settleBackend` did not wait for the answers the soak held.

Left as they are: `ticked-blocks` *a menu row leaves the page where it is* sets 45 tasks one by one, which is on purpose (the batch command makes no repeats), and `tag-page-table` seeds by some 360 calls. Both only run out of time while every answer is held.
