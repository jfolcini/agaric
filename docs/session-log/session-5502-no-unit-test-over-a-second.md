# Session 5502 — no unit test over a second, and nine more that failed by chance

The second half of session 5477 (#8104) for Vitest. A slow unit test is one that takes over a second alone on a quiet machine. Each was made faster or divided; none checks less.

Seconds per test, before and after, from two runs of the whole suite on one quiet machine:

| Test | Before | After | What it paid for |
| --- | --- | --- | --- |
| `useViewportObserver`: a list that mounts while a print waits | 10.0 | 0.001 | a wait for frames that the test itself runs |
| `undo-message`: stays while a later write is undone | 5.2 | 0.05 | a message the clean-up had dismissed before Sonner drew it |
| `BlockTree.scale-envelope`: the four measurements | 3.1 | 0.44 | 10,000 rows for a count that reads the same per row at any size |
| `page-mode.property` | 2.3 | 0.78, 0.65, 0.43 | divided: the examples, and the random runs in two |
| `query-text.property` | 1.8 | 0.73, 0.57, 0.54 | divided in three |
| `markdown-reveal.property` | 1.8 | 0.60, 0.40, 0.39, 0.31 | divided in four |
| `CanvasView.create`: an erase answered late | 1.5 | 0.48 | the save's pause and the answer, on the real clock |
| `JournalPage.integration`: a merge in page mode, eight tests | 1.0 to 1.4 | 0.26 to 0.72 | the save's pause; leaving the text saves at once |
| `SettingsView.search-index`: keyboard on a desktop | 1.3 | 0.26, 0.74 | divided: its rows, and its accessibility |
| `page-lists.per-key`, both properties | 1.2, 1.1 | 0.66 to 0.51 | divided in two each |
| `CanvasView`: more cards than one call may name | 1.1 | 0.14 | 5,001 writes to the mock, for one read |
| `PageBlockMenu`: Properties, then History | 1.05 | 0.64, 0.64 | divided; both load on demand, so only a run of it alone showed it |
| `spore-print`: a colour for each weekday | 0.8 | 0.19 | grains; one busier run had it at 1.04 |

A divided random test runs as many cases as before, over its parts. No test takes over 0.85 seconds in the whole run. Alone, where a test also loads what an earlier one would have, the slowest takes 0.92; the 223 that took over 0.3 in the whole run were each run by themselves.

**Nine that failed by chance**, found by each test alone, by shuffled runs, by a repeat under load, by one fast-check seed and by one red run of CI. The app was not at fault:

- Two in `App` took a lazy chunk for loaded that an earlier test had loaded. One in `CommandPalette` relied on an earlier test for Android's one question about the speech engine.
- `PairingDialog`, "waits for no backend event": three other tests of the file held the last `cancel_pairing` and never answered it. `pairing-mutations` gives such a call up after 15 seconds and warns, so in a slow run the warning came in this test. They now answer it. To find such a stray, shorten `PAIRING_MUTATION_TIMEOUT_MS` and log each warning with the test it comes in; a red run alone names only the victim.
- `markdown-reveal.property` failed on `main` with seed -1054363961. The editor links an address just typed once the caret has left it, and forgets the address on a transaction that edits nothing. The property gave the plain editor a selection where the arrow had done nothing in the revealing one, and none where the arrow had left the address. Both cases stand as examples beside it. The seed session 5488 noted (2090005207) and one more from a sweep on `main` (-1071734096) are the second of them, and pass.
- `WelcomeModal`, "stay the app's when the close leads to Settings": closing the welcome keeps what is typed for some seconds, and only the tests of that ended it. Every test of the file does now.
- `TaskRowMarks`, "says its full date on a focus from the keyboard": a tooltip opens on a focus only after a key that moves it, and the test pressed none. It failed alone, and passed after a test that had.
- `useReturnFocus`, "keeps it too for a layer opened from another one" (10 of 2,000 under load): the test gave the first layer 20 ms to finish closing, and under load that timer came before the layer's own, of 0 ms. Both layers then finished together. happy-dom runs all timers of 0 ms in one task, so the second threw the kept letters away before the microtask that types them; a browser runs that in between. The file now waits with a timer of 0 ms, which runs after those set before it.
- `PageBlockMenu`, "Insert emoji": the menu takes the Escape until it has closed, and the test waited for that with `queryByRole('menu')`, which finds nothing once the dialog over it hides the page. It asks with `hidden: true` now.

**One fault of the app**, next to that seed: a letter changed in a bare URL that touches another link, or code, took a link off once the caret left it. `linkTyped` took the whole run without spaces for the address, so it met the other link and gave up, with the edited one already off. The run now ends at its neighbours. At the end of the address, the position is that of the link after it, which lost its own link instead; the edited one is now looked for from the letter before the caret. An address that reads as before is left alone: a space after it, or the end of the link behind it, is no edit of it. The property cannot show either, as both its editors do the same; `external-link.test.ts` does. A link whose edited text is no address any more still goes, as it is meant to.

**Red once each**, with a fault planted in the app (`scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test file> -t <test>`): a row the Settings list does not have, a field without a name, two weekdays of one colour, a print whose start goes unheard, an erase not waited for, a card reopened, the cards read in one call, a flatten that is quadratic, a merge that moves the caret, a later write that dismisses the message (`isUndone` taken out of `undo-message.ts`), the focus guard `undoIsNext` of `App.tsx`, the palette's `!s.inSheet`, a history loaded with its menu, the marker crossing and the two copies of the caret in the reveal property, a named date in `query-text`, the layout and a block leaving its list in `page-lists`, a sibling's slot in all three parts of `page-mode`, each part of `clearOfOthers` and the letter before the caret, and the letters kept for the layer below. The review found two tests of these that could not go red as they stood, the message's (on `main` too) and, alone, the one of `undoIsNext`: both looked before the frame in which the fault shows.

Traps:

- `CanvasView.create` uses `useFakeTimers({ shouldAdvanceTime: true })`: without it Testing Library's own waits stand still.
- A test's time in a whole run holds the lazy chunks it was the first to load, so judge a slow one alone as well.
