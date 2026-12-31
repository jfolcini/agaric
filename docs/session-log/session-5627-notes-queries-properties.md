# Session 5627: small notes on queries and properties

**Date:** 2026-12-31. **Asked:** settle eleven notes read in the code of queries and properties, none of them tried. Each is fixed with a test shown red, or struck with what was seen.

Fixed:

- **A day alone in a list of dates with times** (#7338) was dropped when the drawer closed. It is written when the fields are left, with the time it is, and at the end of the app; Escape drops it. It is not written as the day is picked, because a list adds an item for each write and the time would come after it. The blur of a window that loses the focus is not leaving: looking up the time in another app would write the wrong one. The focus can also leave from the open date editor, whose blur reaches `DatetimeInput` through React's tree; a press on what takes no focus names nothing in that blur, so `DatetimeInput` listens for the mousedown too. Both come before the click: writing once the editor had closed brought a list back that the click had just deleted. Radix's own outside events are no use here, because `PopoverContent` holds them back until the click.
- **The headers of the date and time fields** said that the phone's own clock saves at each turn. It hands over one time, when it is confirmed.
- **Page globs** missed the cases of a letter that neither `toUpperCase` nor `toLowerCase` reaches (`ß` and `ẞ`, `ǆ` and `ǅ`, `θ` and `ϴ`), and `?` read half of a letter above U+FFFF. `spellings` now reads the whole set of cases from `foldCase`, as Rust does. This was not only the mock: query blocks and searches with OR send patterns spelled out by the app.
- **A column hidden and shown again** goes back to its place while the table is open.
- **Ctrl+Z before a write answers** waits for it when a tag is put on, taken off or made, when a page becomes a canvas, and when a template is inserted.
- **Failed reads** are logged by one `QueryCache` handler in `src/lib/query-client.ts`, and about thirty queries no longer log their own. The message names the query, because the logger lets each message through five times a minute: one text for all would hide the sixth failure of another query. Reads that logged nothing (outgoing links, the Trash, search, the Pages list) now do. A cancelled read is still not logged.
- **Eight surviving mutants** (#7959, #3761), which the mutation run on `main` had left in `glob-validate` and `serialize`: a test for a letter in and after a `[class]`, one for an operator at the start of a query, the anchors around `or|not` deleted, since no input could reach them, and the ASCII check moved into `spellings`, where it saves an ASCII glob the build of the case table (about 85 ms, once). Both modules then score 100 %.
- **Three Rust tests that failed by the hour.** The Rust lane runs in Chatham time, and `nextest-no-midnight.sh` moves a run that starts there after 22:00 (about 08:15 to 10:15 UTC) to Newfoundland. A local day taken from an instant at UTC midnight is another day west of UTC, so the `created:` steps of `query_text_conditions_match_search` and two *Last edited* tests of the Pages list failed. They now use instants that fall on the same day in every time zone, or the local midnight itself.
- **A canvas test that failed by the load of the machine** (`canvas-launch.spec.ts`, the cards keep their places) dragged a card past the canvas's bottom edge, where holding it pans the canvas. A slow release moved it a grid step on. It now drags less far; held for 150 ms before the release, the old distance fails and the new one passes.
- `dateChoiceLabel` reads the days of a choice from `NAMED_WINDOWS`; `unknownKeyWords` comes from its own module.

Struck:

- **`isTableQuery` inline:** `QueryResult` then has complexity 27, and the limit is 25.
- **`useMemo` around `withRelativeRead`:** about 0.009 ms for a filter of ten conditions.
- **Undo hold for a PDF highlight:** its dialog covers the page until the write has answered, and Ctrl+Z does nothing under a dialog.
- **Two quick presses of a yes/no cell:** #8223 mended the wrong end state. The box can still show the first press for a moment, when its read lands between the second press and that press's answer. Telling an old answer from a real change needs the list of what was sent, and reads that merge leave entries in that list, which would then hide a later change from another device. The flicker rights itself; the hidden value would not.

A trap for tests: `src/test-setup.ts` imports the query client before a test file's `vi.mock('@/lib/logger')`, so the client keeps the real logger there. A test that waited for a log line to know that a read had failed now reads `queryClient.getQueryState(...)`.

A fixture trap: the mock replays `search_blocks` for no fixture, and `run_advanced_query` only for those in `MATCHES_FIXTURES` of `conformance.test.ts`. A new fixture that is in neither passes on the mock whatever the mock does.

Reds, each with `just falsify <file> <old> <new> -- npx vitest run <test>`: the guards of `DatetimeInput.tsx` and `DateField.tsx` against `ListEditor.test.tsx`; `QueryColumnPicker.tsx` with the column put last against `QueryResult.test.tsx`; `glob-validate.ts` without the `u` flag and `sqlite-collation.ts` with the old `spellings` against `conformance.test.ts`; `query-client.ts` without its log and without its check for a cancelled read against `query-client.test.ts`; each undo hold taken out against `useBlockTags.test.ts`, `PageEditor.canvas-launch.test.tsx` and `use-block-slash-commands.test.ts`. On the real backend, `just e2e-bridge e2e/property-list-drawer.spec.ts` with `dayAlone` taken out of `ListEditor.tsx`.

The independent review found that the day was written when another window took the focus, was still lost after a press beside the reopened date editor, and by reading that a Mac would write it on a press of the date button. All three are fixed. It also corrected the comment on the query client.

Its second look found three faults in those fixes: a list deleted while the calendar was open came back, shutting the calendar with its own button wrote the day, and the end of the app did not wait for the answer to the day it wrote. Each has a test shown red, the first on the real backend with the source of the first fixes put back. Its third found that a select or a shortcut shut the calendar with no mousedown, which lost the day again.
