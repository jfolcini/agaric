# Session 5599 — What a late answer broke: a rename, a task, a title, two undos, two blank lines, a time and Find

The browser specs of the real backend named p to z were run with every answer of the backend held for up to 300 ms (`E2E_LATE_ANSWERS=300`), as on a slow phone or a large vault. What failed was the app eight times and the tests' own waits otherwise.

**The app was at fault.**

- *A page renamed while the references panel looked up titles showed its old name again.* The panel's answer was older than the rename. It no longer overwrites an entry written since it asked.
- *Enter right after typing `- [ ] ` made the next line a bullet and no task.* The task waited for the write that had made the line a bullet, and Enter copied what was there until then. The task shows at once now.
- *Ctrl+Z right after a picture's caption, width or side, a page's icon, or a file's delete or new name took back the change before.* Undo did not know of their writes. `useSaveImageProperty` now carries the hold for all four picture writes, which each had their own copy of the call.
- *Enter or Down in the title of a page still opening put the letters typed next in the title, or nowhere.* The page's text was not there yet to go to. The title now waits for it, for up to five seconds and only while the cursor is still in it. This is why `page-keys-into-text` *Down goes from the title into the text* and `rename-nested` failed by chance in CI.
- *A press on the journal's Add block did nothing when it came soon after Enter.* While the block of an earlier press was still being created, the app took a blank last line for that block, also where Enter had made the line since. It compares the two now, on a day still being made too. `journal-add-block-while-editing` failed by it 1 time in 10.
- *A page left and opened again at once kept an empty line that was no longer stored.* The app tidies away a line left blank, and the page read its lines just before that. It reads them again after it now, as it does after a save, and also for the empty line a zoomed block gets.
- *Ctrl+F moved the page.* The browser scrolled to where Find's bar would stand if it did not float: from 700 px down to 38 or about 342, in 77 of 96 tries. `page-title-scrolls` *Find in page stands under the name* failed by it once in CI, where the jump went past the title; it now checks that the page stays where it was.
- *A time typed right after its day was picked was lost.* The day is saved at once with the time it is now, and that answer replaced what was being typed. A text or number row lost what was typed after a save in the same way. `useSavedDraft` keeps typed text for both, and lets a field nobody types in follow what is saved. The drawer's Due and Scheduled closed the date editor opened again meanwhile, for they were made anew with each date. `property-datetime` failed by it once in CI.

`focus-mode` *the bar over the keyboard stays* failed once in the CI of #8119. That run had a draft of its change to double clicks, which dropped the tap after a tap in the command palette: 10 of 10 runs fail with the draft, and none of 10 with what was merged. Nothing was left to fix.

**The tests were at fault in thirteen places.** `outlastUndoGroup` counted the 500 ms from the moment a change was on screen; the app counts from the answer, so two changes could still join. It now waits for the answers first. The third letter in `suggestion-keyboard`, the ids in `paste-lands` and the first run's message in `search-replace` were read too early. Two tests of `undo-last-thing` and one of `undo-redo-blocks` left a view, or made the next change, before the step they had made was answered, which gives it to the next view or to the next place in the order. `tag-page-table` measured a table before its scroll area had seen the narrower window, and `tag-suggested-properties` opened a list while the table above it was still coming in. `task-rows-undo` *a row that leaves Completed* and `task-rows-stand-still` *the day's Tasks* focused and read rows that the day still kept hidden, as it does until its notes are drawn: with late answers 12 of 108 runs failed, and none of 108 now. `page-title-scrolls` *page mode and the Markdown buffer do the same* scrolled up by script while the app still held the reader's place; it uses the wheel now. The soak's own `settleBackend` did not wait for the answers the soak held.

Left as they are: `ticked-blocks` *a menu row leaves the page where it is* sets 45 tasks one by one, which is on purpose (the batch command makes no repeats), and `tag-page-table` seeds by some 360 calls. Both only run out of time while every answer is held.

**Over 6 s, each alone on a quiet machine.** All 1,290 tests of the share ran once more, one at a time, with what came in from main since #8111. Two were too slow; each checked two things and is two tests now, with every check kept.

| Test | Before | After |
| --- | --- | --- |
| `undo-last-thing` *two ticks in the Agenda …* | 6.8 s | 4.1 s and 3.6 s |
| `task-rows-undo` *a query list row ticks by keyboard, its table by mouse …* | 6.3 s | 3.5 s and 3.1 s |

The first also waited twice for a ticked row to leave the list, two seconds each; it ticks both rows and waits once.

**Taken out again.** *What you typed while a paste was still being saved was lost* and *Ctrl+Z brought back an empty line the app had tidied away* were fixed here too. #8126 fixed the first for more cases. #8128 fixes the second in the undo query alone, where this had a new command. Theirs stay.

**Run after the fixes.** The counts are from before the last merges of main; what those touched ran again after each. Three rounds of the 18 changed specs with the processor busy: 852 of 852. The tests that write into a page, 60 rounds with the processor busy: 1,800 of 1,800. All 143 specs with each animation frame 80 ms late (`E2E_LATE_FRAMES=80`): none failed. The real app (`e2e-tauri/`): all 17 files on a quiet machine, the slowest test 16.5 s, so none is over the 20 s limit; then seven rounds in random order with the processor busy, and most of an eighth. Only *Settings shows this device's sync address* failed, each time: the container has no network address to show.
