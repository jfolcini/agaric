# Session 5420 — The journal follows a merged day

Two devices that each made today's page before they paired hold two pages for that day until the sync merges the younger onto the older (`agaric-engine/src/repair/journal_duplicates.rs`). The device whose page was merged away logged "stale page reference — healing" and its journal stayed on "Creating first block…" until the user left and came back. The maintainer asked for the fix before 1.1.2 (a brief, no issue).

## Cause

The journal read `createdPages.get(day) ?? pageMap.get(day)`. `createdPages`, the pages this journal made itself, is never re-read, so it kept naming the trashed page over a map that already named the surviving one. The map wins now, in `JournalPage`, `StreamView` and `useJournalBlockCreation`. `createdPages` stays as the fallback: the stream has its own map, which a page created there does not enter, and a fetch started before a page was created can land after it.

## Traps

- **The order alone stored the typed text twice.** `PageBlockStoreProvider` rebuilds its store in place when `pageId` changes, so the `BlockTree` and its editor stayed mounted. The rows' unmount saved the text through the draft flush, and the editor, still on its old baseline, saved it again on top. The screen showed it once and the database held it twice. The provider is keyed by page in `DaySection`.
- **`sync:complete` reaches the frontend before the merge commits.** A map fetched in between sees both pages. Taking either one moved the view early, onto a page whose blocks were not readable yet, and the daily view then added a first block to it. `journalPageMap` stays on the page already shown until it is gone.
- **The page moved to may be read before the leave's save has landed**, since flushes are kept by page. A first load with a block in edit mode waits for every page's flushes.
- The mock refuses to restore a second page of one title, so the integration test parks the block on another page while it swaps the two.
- A spec that types one letter over and over cannot tell text stored once from text stored twice: the rebase folds the copies.

## Seen in the real app

Blocks mode, typing at about 30 ms a key through a real merge, daily and weekly, with and without Enter: the view is blank for about 100 ms and the caret comes back in the same block. A key pressed in that gap is dropped. The stream moves the same way. On the device whose page survives, nothing moves.

What is still lost, both found or confirmed by the independent review:

- **An Enter between the merge's commit and the view's move** (a tenth of a second) is refused with "Failed to create block", as its page is in the Trash. The line break and one or two characters go, and what is typed next joins the line above. `main` refuses every later Enter.
- **Page mode** (Settings › Editor, not the default) loses the line open at the merge when it is a new block: the closing save creates it under the trashed page, which the backend refuses, and a new block has no draft. The caret does not come back, so typing after the move can go nowhere. A toast says so and offers to copy the text. `main` refuses the same saves, and everything typed after them, but the text stays on screen until the day is left. Not fixed here: the refused creates would have to go to the surviving page, its editor wait for them, and the caret follow, which is a change of its own.

"This page is in the trash" still shows for a few seconds on the device whose page went: the old page's store reloads before the map does, and telling a moved day from a deleted one there needs a lookup of its own, so it is left.

## Tests

Red first: the order (`JournalPage.integration.test.tsx`, `useJournalBlockCreation.test.ts`), the key (`DaySection.test.tsx`), the page kept while a day has two (`useCalendarPageDates.test.ts`, `useStreamDates.test.ts`), the wait (`page-blocks.page-flush.test.tsx`); each goes red again with its line reverted (`just falsify`). `e2e-tauri/sync-two-device.e2e.ts` has a day both devices made: red on `main`'s app (the open day never shows both blocks) and, with the order alone, red on the text stored twice.

## Review

Four findings: the log's claim that only one key can be lost (corrected above), why only a first load waits for every page's flushes (a comment and a test), the Enter (recorded above), and Page mode (reported to the maintainer to decide on, as the brief asks of a loss whose fix is not small).
