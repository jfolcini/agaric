# Session 5502 — no unit test over a second, and six more that failed by chance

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

**Six that failed by chance**, found by each test alone, by a repeat under load and by one fast-check seed. The app was not at fault:

- Two in `App` took a lazy chunk for loaded that an earlier test had loaded. One in `CommandPalette` relied on an earlier test for Android's one question about the speech engine.
- `PairingDialog`, "waits for no backend event": three other tests of the file held the last `cancel_pairing` and never answered it. `pairing-mutations` gives such a call up after 15 seconds and warns, so in a slow run the warning came in this test. They now answer it. To find such a stray, shorten `PAIRING_MUTATION_TIMEOUT_MS` and log each warning with the test it comes in; a red run alone names only the victim.
- `markdown-reveal.property` failed on `main` with seed -1054363961. The editor links an address just typed once the caret has left it, and forgets the address on a transaction that edits nothing. The property gave the plain editor a selection where the arrow had done nothing in the revealing one, and none where the arrow had left the address. Both cases stand as examples beside it. The seed session 5488 noted is the second of them, and passes.

- `PageBlockMenu`, "Insert emoji": the menu takes the Escape until it has closed, and the test waited for that with `queryByRole('menu')`, which finds nothing once the dialog over it hides the page. It asks with `hidden: true` now.

**One fault of the app**, next to that seed: a letter typed in a bare URL that touches another link, or code, took the link off once the caret left it. `linkTyped` took the whole run without spaces for the address, so it met the other link and gave up, with the edited one already off. The run now ends at its neighbours. The property cannot show it, as both its editors do the same; `external-link.test.ts` does. A link whose edited text is no address any more still goes, as it is meant to.

Traps:

- `SCALES` in `BlockTree.scale-envelope` is a bench too: put 10,000 back by hand for its printed times.
- `CanvasView.create` uses `useFakeTimers({ shouldAdvanceTime: true })`: without it Testing Library's own waits stand still.
- A test's time in a whole run holds the lazy chunks it was the first to load, so judge a slow one alone as well.
