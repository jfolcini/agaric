# Session 5542 — browser tests that pass only while the backend answers at once

Asked: tests on the mock that fail once each answer comes 200 ms late, and what the app gets wrong behind them; then the whole mock lane with answers 100 ms late and again 300 ms late. The delay was a fixed one, put around the mock's own `invoke` by a script outside the repo. `E2E_LATE_ANSWERS` draws a random one, which finds answers that overtake each other; a fixed one finds what counts on no wait at all.

## The app was at fault

- **A line left after *Start writing* took the caret again.** The welcome's button makes two reads and then gives today's last line the caret, however long they took. A line written and left meanwhile was opened again, 6 times of 6. It leaves the caret alone now once a block has had it since the press. Found by `onboarding-first-run`.
- **A row in Trash grew by a line when its page's name came in**, 56 to 72 px, under a finger about to tick the next one. The line for where a block came from is there from the start now. Found by `nothing-moves`.
- **Words typed in a new line were lost**, 5 times of 5 with that line's create held back. Leaving a blank line starts its cleanup, which looked where the caret was and then waited for the create before it removed the line. Back in the line by then, the caret and what was typed went with it. The cleanup waits first and looks after. It showed once as `editor-lifecycle` in the CI of #8118, and needs only the create to be late, so a delay of everything does not show it.
- **A page left while it went back from Page to Blocks opened a line at the next visit.** The switch gives the caret back once the page is read again, also when the page was gone by then. Found by `issue-status`. The review found the same in *Start writing*, *Edit as Markdown*, the canvas toggle and the buffer's link to page mode; the last three took the caret from the page opened next.

The title typed on a page just opened is not lost: 0 of 43, with answers 200 to 700 ms late. `nothing-cut-off` failed there because the test sets the page's icon past the app while the app reads its icons.

## The tests were at fault

- **`chrome-toast-actions`** let the stopped clock run once for a toast whose answer came after.
- **`sync-events`** and the Sync row in `nothing-cut-off` stop the clock, which jumps a minute and starts the scheduled sync; its late "no devices" answer then put the state back to idle. `pauseBetweenSyncs`, from `sync-happy-paths`, is a helper now.
- **`journal-day-heading`** measured the day's title before the day had loaded, which draws it anew.
- **`micro-animations`** took any answer for a range of days as the next month's, also that of the month on screen.
- **`background-tabs`** pressed a link that a late column then moved; **`phone-block-lists`** counted days without tasks before their tasks were in; **`page-alias-add`** typed in the page's first combobox, which is the palette's only once that has opened.
- **`list-keys-views`** focused a row of the Done panel while the day still hid its panels, which it does until its notes are read; **`journal-add-block-while-editing`** counted the day's lines before there were any; **`focus-mode`** waited for all animations to finish, and a loading skeleton's is cancelled instead.

## Failed only by the delay

`nothing-cut-off`'s long list, `pages-keyboard-controls`' star, `pages-scroll-restore`, `tag-list-virtualization`, `pages-cursor-load-more`, `pages-filter`'s search past the first pages, `print-page`'s 80 rows and `scroll-ipc-counts`' 1,000 icons: 80 to 1,000 calls in a row to seed, each late, take longer than the test has.

## A trap in the delay itself

Its first form also delayed what a test wraps around `invoke`. A test then saw an answer before the app did, `installIpcRecorder` lost its mark and counted each call twice (`linked-image-6342`), and a call lost its trace (`observability-tracing`). Delay only the first `invoke` that is set, as `makeLate` in `e2e/helpers/fixtures.ts` does.

## Not settled

`focus-mode`'s tablet test failed once in the CI of #8119: the tap on a line, 120 ms after the one on the palette's command, opened no editor. The trace has the row's elements unchanged to the end, so the click never took effect; it is not a caret lost again. About 600 tries passed: with late answers, late frames, a throttled processor, the editor's code held back, taps 0 to 450 ms apart, a page wider than the screen, and tracing on. The test is unchanged.

`journal-add-block-while-editing` failed once in 10 runs with answers 300 ms late: the caret was still in the first blank line after the press on *Add block*. It then passed 90 more, 20 with the processor busy and 5 at 200 ms late. The cause is not known.

## Checks

Each changed browser test, 20 times with twice as many workers as cores: 920 of 920. The same tests, 5 times with every answer 200 ms late: 220 of 220. A review by a second agent, two rounds; its findings on the caret of a page that was left are fixed here. On the real commands, 536 of 538; the other two are one test of `keys-in-blocks`, which fails as often without this change (23 of 210 on `main`, 18 of 210 here, run side by side) and which #8128 fixes.
