# Session 5530 — What a late answer broke: a paste, a rename, a task, a title and two undos

The browser specs of the real backend named p to z were run with every answer of the backend held for up to 300 ms (`E2E_LATE_ANSWERS=300`), as on a slow phone or a large vault. What failed was the app five times and the tests' own waits otherwise.

**The app was at fault.**

- *What you typed while a paste was still being saved was lost.* The paste then replaced the line it was typed in. The keys are now held and go in behind what was pasted, as they already did for a new line (`type-ahead.ts`).
- *A page renamed while the references panel looked up titles showed its old name again.* The panel's answer was older than the rename. It no longer overwrites an entry written since it asked.
- *Enter right after typing `- [ ] ` made the next line a bullet and no task.* The task waited for the write that had made the line a bullet, and Enter copied what was there until then. The task shows at once now.
- *Ctrl+Z right after a picture's caption, width or side, or a page's icon, took back the change before.* Undo did not know of their writes. `useSaveImageProperty` now carries the hold for all four picture writes, which each had their own copy of the call.

- *Enter or Down in the title of a page still opening put the letters typed next in the title, or nowhere.* The page's text was not there yet to go to. The title now waits for it, for up to five seconds and only while the cursor is still in it. This is why `page-keys-into-text` *Down goes from the title into the text* and `rename-nested` failed by chance in CI.

**The tests were at fault in twelve places.** `outlastUndoGroup` counted the 500 ms from the moment a change was on screen; the app counts from the answer, so two changes could still join. It now waits for the answers first. The third letter in `suggestion-keyboard`, the ids in `paste-lands` and the first run's message in `search-replace` were read too early. Two tests of `undo-last-thing` and one of `undo-redo-blocks` left a view, or made the next change, before the step they had made was answered, which gives it to the next view or to the next place in the order. `tag-page-table` measured a table before its scroll area had seen the narrower window, and `tag-suggested-properties` opened a list while the table above it was still coming in. `task-rows-undo` *a row that leaves Completed* and `task-rows-stand-still` *the day's Tasks* focused and read rows that the day still kept hidden, as it does until its notes are drawn: with late answers 12 of 108 runs failed, and none of 108 now. The soak's own `settleBackend` did not wait for the answers the soak held.

Left as they are: `ticked-blocks` *a menu row leaves the page where it is* sets 45 tasks one by one, which is on purpose (the batch command makes no repeats), and `tag-page-table` seeds by some 360 calls. Both only run out of time while every answer is held.

**Over 6 s, each alone on a quiet machine.** All 1,290 tests of the share ran once more, one at a time, with what came in from main since #8111. Two were too slow; each checked two things and is two tests now, with every check kept.

| Test | Before | After |
| --- | --- | --- |
| `undo-last-thing` *two ticks in the Agenda …* | 6.8 s | 4.1 s and 3.6 s |
| `task-rows-undo` *a query list row ticks by keyboard, its table by mouse …* | 6.3 s | 3.5 s and 3.1 s |

The first also waited twice for a ticked row to leave the list, two seconds each; it ticks both rows and waits once.

**Taken out again.** *Ctrl+Z brought back an empty line the app had tidied away* was fixed here too, by a command of its own for that delete. #8128 had the same fault fixed in the undo query alone, with no new command, so its fix stays and this one went.

**Run after the fixes.** Three rounds of the 18 changed specs with the processor busy: 852 of 852. The tests that write into a page, 60 rounds with the processor busy: 1,800 of 1,800. All 143 specs with each animation frame 80 ms late (`E2E_LATE_FRAMES=80`): none failed. The real app (`e2e-tauri/`): all 17 files on a quiet machine, the slowest test 16.5 s, so none is over the 20 s limit; then seven rounds in random order with the processor busy, and most of an eighth. Only *Settings shows this device's sync address* failed, each time: the container has no network address to show.
