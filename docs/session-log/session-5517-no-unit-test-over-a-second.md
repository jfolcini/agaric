# Session 5517 — no unit test over a second, and eight more that failed by chance

The second half of session 5477 (#8104) for Vitest. A slow unit test is one that takes over a second alone on a quiet machine. Each was made faster or divided; none checks less.

Seconds per test, before and after, from two runs of the whole suite on one quiet machine:

| Test | Before | After | What it paid for |
| --- | --- | --- | --- |
| `useViewportObserver`: a list that mounts while a print waits | 10.0 | 0.001 | a wait for frames that the test itself runs |
| `undo-message`: stays while a later write is undone | 5.2 | 0.05 | a message the clean-up had dismissed before Sonner drew it |
| `BlockTree.scale-envelope`: the four measurements | 3.1 | 0.44 | 10,000 rows for a count that reads the same per row at any size |
| `page-mode.property` | 2.3 | 0.47, and 0.35 to 0.16 | divided: the examples, and the random runs in five; in two, one draw of cases took 1.06 |
| `query-text.property` | 1.8 | 0.73, 0.57, 0.54 | divided in three |
| `markdown-reveal.property` | 1.8 | 0.60, 0.40, 0.39, 0.31 | divided in four |
| `CanvasView.create`: an erase answered late | 1.5 | 0.48 | the save's pause and the answer, on the real clock |
| `JournalPage.integration`: a merge in page mode, eight tests | 1.0 to 1.4 | 0.26 to 0.72 | the save's pause; leaving the text saves at once |
| `SettingsView.search-index`: keyboard on a desktop | 1.3 | 0.26, 0.74 | divided: its rows, and its accessibility |
| `page-lists.per-key`, both properties | 1.2, 1.1 | 0.66 to 0.51 | divided in two each |
| `CanvasView`: more cards than one call may name | 1.1 | 0.14 | 5,001 writes to the mock, for one read |
| `PageBlockMenu`: Properties, then History | 1.05 | 0.64, 0.64 | divided; both load on demand, so only a run of it alone showed it |
| `spore-print`: a colour for each weekday | 0.8 | 0.19 | grains; one busier run had it at 1.04 |

A divided random test runs as many cases as before, over its parts. No test takes over 0.96 seconds in the whole run. Alone, where a test also loads what an earlier one would have, the slowest takes 0.92; the 223 that took over 0.3 in the whole run were each run by themselves.

**Eight that failed by chance**, found by each test alone, by shuffled runs, by repeats under load and by one fast-check seed. Three more, red in CI on other pull requests, are in session 5516. The app was not at fault:

- Two in `App` took a lazy chunk for loaded that an earlier test had loaded. One in `CommandPalette` relied on an earlier test for Android's one question about the speech engine.
- `PairingDialog`, "waits for no backend event": three other tests of the file held the last `cancel_pairing` and never answered it. `pairing-mutations` gives such a call up after 15 seconds and warns, so in a slow run the warning came in this test. They now answer it. To find such a stray, shorten `PAIRING_MUTATION_TIMEOUT_MS` and log each warning with the test it comes in; a red run alone names only the victim.
- `markdown-reveal.property` failed on `main` with seed -1054363961. The editor links an address just typed once the caret has left it, and forgets the address on a transaction that edits nothing. The property gave the plain editor a selection where the arrow had done nothing in the revealing one, and none where the arrow had left the address. Both cases stand as examples beside it. The seed session 5488 noted (2090005207) and one more from a sweep on `main` (-1071734096) are the second of them, and pass.
- `WelcomeModal`, "stay the app's when the close leads to Settings": closing the welcome keeps what is typed for some seconds, and only the tests of that ended it. Every test of the file does now.
- `TaskRowMarks`, "says its full date on a focus from the keyboard": a tooltip opens on a focus only after a key that moves it, and the test pressed none. It failed alone, and passed after a test that had.
- `PageBlockMenu`, "Copy takes the block with what is under it" (1 of 1,800 under load): the menu closes when its action has ended, and the test right-clicked again before that. The first menu then stayed, with *Copy as* unfolded, and the next click folded it. The test waits for the menu to close now.

**A fault of the app**, seen on the way to that one: in page mode, the late end of an action closed whichever menu was open by then. After a copy and a quick right-click on another block, the new menu went. An action closes only its own menu now.

**One fault of the app**, next to that seed: a letter changed in a bare URL that touches another link, or code, took a link off once the caret left it. `linkTyped` took the whole run without spaces for the address, so it met the other link and gave up, with the edited one already off. The run now ends at its neighbours. At the end of the address, the position is that of the link after it, which lost its own link instead; the edited one is now looked for from the letter before the caret. An address that reads as before is left alone: a space after it, or the end of the link behind it, is no edit of it. The property cannot show either, as both its editors do the same; `external-link.test.ts` does. A link whose edited text is no address any more still goes, as it is meant to.

**Red once each**, with a fault planted in the app (`scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test file> -t <test>`): a row the Settings list does not have, a field without a name, two weekdays of one colour, a print whose start goes unheard, an erase not waited for, a card reopened, the cards read in one call, a flatten that is quadratic, a merge that moves the caret, a later write that dismisses the message (`isUndone` taken out of `undo-message.ts`), the focus guard `undoIsNext` of `App.tsx`, the palette's `!s.inSheet`, a history loaded with its menu, the marker crossing and the two copies of the caret in the reveal property, a named date in `query-text`, the layout and a block leaving its list in `page-lists`, a save that moves no block in all six parts of `page-mode`, each part of `clearOfOthers`, the letter before the caret and an address that reads as before. The review found two tests of these that could not go red as they stood, the message's (on `main` too) and, alone, the one of `undoIsNext`: both looked before the frame in which the fault shows.

Traps:

- `CanvasView.create` uses `useFakeTimers({ shouldAdvanceTime: true })`: without it Testing Library's own waits stand still.
- A test's time in a whole run holds the lazy chunks it was the first to load, so judge a slow one alone as well.
