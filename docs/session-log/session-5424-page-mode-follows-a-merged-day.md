# Session 5424 — Page mode follows a merged day

Follow-up to session 5420. When a sync merges a journal day two devices each made, and the day is being written in Page mode, the line still being typed as a new block was created under the page just trashed. The backend refuses that, a new block has no draft, so the line was lost but for a toast's *Copy my text*, and the caret did not come back. The maintainer asked for the fix before 1.1.2 (29 December 2026, no issue).

## Fix

- **The save goes to the surviving page.** A save refused with `NotFound`, or a page left with the caret in a block never saved, asks which live page the day has now (`mergedDayPage`, from the day the calendar cache had named the page for). If there is one, `saveMerged` brings that page's blocks into the document with the remote patch and saves again there.
- **The caret follows.** The page left keeps its caret beside its running save (`savesInFlight`), only while the text has the focus. The day's next editor waits for that save, reads the page, and goes on in the block. Only a page of the same day waits (`sameDay`).
- **The day keeps its mode.** The *Blocks | Page* choice was kept by page, so a day switched to Page mode fell back to the setting as it moved. In the journal it is kept by day, so `DaySection` keys the trees by page and no longer the store's provider.

Moving the open editor to the new page instead was rejected: its store, undo and handlers all hold the page they were opened with.

## Traps

- **An editor already gone cannot take the patch.** The first draft saved the merged page from the old editor's document, and a second save queued behind it then deleted the other device's blocks, which that document lacks. `leftDoc` is the document every later save of a left page compares.
- **The save can move before the view does.** A save by the typing pause lands on the surviving page while the old view is still up. An empty line opened after it is not refused by anything, so the leave asks for it by the caret, not by an error. The view can also move while that save reads the surviving page, so the caret is read after those reads.
- `block-static` rows of a week day below the fold mount as it scrolls into view; a spec that reads them scrolls first.

## In the real app

Typed through a real merge at several speeds, with and without Enter: every line shown before the move is stored once, and typing goes on in the same line. **Keys pressed while the view changes, a few tenths of a second, are still dropped** and an Enter among them joins two lines. `Ctrl+Z` in the text after the move undoes only what was typed since, as on any page opened again; the page's undo takes back the saved lines. A `#name` half typed as the view moves becomes a tag there, as on any leave, and what is typed next follows it.

## Tests

`e2e-tauri/sync-two-device.e2e.ts` types lines in Page mode through the merge and reads the stored blocks again in the week view: red on `main`'s app (the caret never comes back). `JournalPage.integration.test.tsx` covers a new line, an empty line after an Enter, a line saved before the view moved, a stored block, a selection typed over, an undo after the move, a text without the focus, the mode, and a surviving page that refuses the text too, which still offers it to copy and keeps the other device's blocks; `PageModeEditor.test.tsx` a page opened while the save of an unrelated one is still out; `useCalendarPageDates.test.ts` the lookups. The fix's conditions and calls were each reverted with `just falsify` and turned a test red.

## Review

An independent review found no text lost or doubled, and six points, all taken: every page opened waited for the save of the page left, not only one of the same day; the caret was lost when the view moved during the save's reads; the two-device spec would have passed a last line stored twice; a branch nothing needed; a changed line no test held, put back; and the half-typed tag, recorded above.
