# Session 5519 — the mock lane, m to z, with a backend that answers late

Asked: as sessions 5474 and 5482. The mock answers in the task of the question, so an order that only a slower backend gives never comes up. All 1,418 tests of the share ran with each answer up to 300 ms late (`E2E_LATE_ANSWERS=300`), and again with each animation frame 80 ms late (`E2E_LATE_FRAMES=80`): 21 and 4 failed.

## The app was at fault

- **Text typed on a new day went into its first line.** *Add your first block* makes the day's page, asks for its first block and gives that the caret. The day is on screen sooner, with a line to write in, so a reader already on the second line was put back into the first: "first line of the day". Found by `sticky-toolbar`, whose five lines came out as four. The press takes the caret now only where no block of that day has it.
- **The welcome closed with a button left no caret.** Where the day's first line came after the close, the press on *Start writing* or the × counted as one on a button that wants the focus elsewhere (a menu's, #8091): the line stayed shut, and the letters kept for it were lost. The welcome's buttons do not count now. Found by `onboarding-first-run`, 2 times in 8.

## The tests were at fault

- **They measured, pressed or printed before what they need was there:** `mobile-overflow` (today's count), `narrow-desktop` (the count of pages), `nothing-moves` (the end of a list still being read), `pages-keyboard-controls` (Enter before the pages), `print-page` (a page without its lines), `query-table-steady` (Escape before the list of pages opened), `recents-row-hides` (a wheel with nothing to scroll). Each waits for that thing now.
- **`pdf-viewer-keys`** read the attachments while the save was still replacing one: the question over the reader takes its role away, which passed for a closed one. It waits for the reader to be gone.
- **`reading-room`** read two rows' places in two calls, 16 px of scroll apart. It reads them at once.
- **`recents-row-hides`** watched the row for half a second from before the wheel; the slide could come later. It watches until half a second into the slide.
- **`phone-swipes`**: a finger that waits a frame every 5 px is still within a tap's reach after 400 ms, and the app takes it for a hold. Its first move is sent with the landing now, 15 px or more away.
- **`sync-happy-paths`, `sync-last-synced` and `sync-pairing-flows`**, seven tests that stop the clock. The stop jumps a minute ahead, which starts the scheduled sync: its channel was taken for the press's, so the test ended the wrong session and the press said "Syncing..." for good. A `start_sync` was let go before it was asked for, a clock run once for a toast that came after, and a pairing cut off by the jump. Each waits for that thing now, and the clock runs until the toast is up. With the processor busy one of them still failed, 1 time in 60: the scheduled sync, armed as the clock stopped, came due in the ten seconds the test runs it for. The clock stops just after a scheduled sync now.
- **`micro-animations`** counted the start-up sync's own spin as a turn of the icon.

## Failed only by the stress

- `nothing-cut-off`'s long list and `scroll-ipc-counts`' 1,000 icons: hundreds of calls in a row to seed, each late, take more than a test's minute.

## Checks

- Both faults of the app have a unit test and browser tests (*Start writing*, the ×, the new day) that hold the late answer back by hand; all five are red without the fix.
- The first form of each fix took too much: a line still to come took the caret from the alias field that a phone's page menu had opened, and of two days added at once the first kept it. The review found both. The second has a unit test, red with that form.
- Each changed test is red with the fault it is for: the icon's move gone, today's disc 64 px wide, the count 9 px off its row, the bar's room given back at once, Enter opening the row below, the original kept after a save, no filling before print, a cell that grows, the row without its slide, tasks that go under it, a sheet that ignores the finger, a placeholder of 40 px; for the sync tests, a finished session that is not noted, a press answered before its session ends, a toast for a background failure, a busy device called a failure, a pairing that closes at once.
- 60 times each with the processor busy (six workers and two busy loops on four cores): 2,220 of 2,220, and the other tests that swipe or close the welcome 520 of 520, 20 times each. The seven sync tests with late answers: 33 of 54 red before, 75 of 75 with the rest of their files after.

From the reviews of #8108: a cancelled pairing in the mock can no longer be answered, and `mobile-overflow` answers the pairing once it waits.
