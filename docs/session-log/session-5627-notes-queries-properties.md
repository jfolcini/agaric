# Session 5627: small notes on queries and properties

**Date:** 2026-12-31. **Asked:** settle eleven notes read in the code of queries and properties, none of them tried. Each is fixed with a test shown red, or struck with what was seen.

Fixed:

- **A day alone in a list of dates with times** (#7338) was dropped when the drawer closed. It is written when the fields are left, with the time it is, and at the end of the app; Escape drops it. It is not written as the day is picked, because a list adds an item for each write and the time would come after it.
- **The headers of the date and time fields** said that the phone's own clock saves at each turn. It hands over one time, when it is confirmed.
- **Page globs** missed the cases of a letter that neither `toUpperCase` nor `toLowerCase` reaches (`ß` and `ẞ`, `ǆ` and `ǅ`, `θ` and `ϴ`), and `?` read half of a letter above U+FFFF. `spellings` now reads the whole set of cases from `foldCase`, as Rust does. This was not only the mock: query blocks and searches with OR send patterns spelled out by the app.
- **A column hidden and shown again** goes back to its place while the table is open.
- **Ctrl+Z before a write answers** waits for it when a tag is put on, taken off or made, when a page becomes a canvas, and when a template is inserted.
- **Failed reads** are logged by one `QueryCache` handler in `src/lib/query-client.ts`, and about thirty queries no longer log their own. The message names the query, because the logger lets each message through five times a minute: one text for all would hide the sixth failure of another query. Reads that logged nothing (outgoing links, the Trash, search, the Pages list) now do. A cancelled read is still not logged.
- `dateChoiceLabel` reads the days of a choice from `NAMED_WINDOWS`; `unknownKeyWords` comes from its own module.

Struck:

- **`isTableQuery` inline:** `QueryResult` then has complexity 27, and the limit is 25.
- **`useMemo` around `withRelativeRead`:** about 0.009 ms for a filter of ten conditions.
- **Undo hold for a PDF highlight:** its dialog covers the page until the write has answered, and Ctrl+Z does nothing under a dialog.
- **Two quick presses of a yes/no cell:** #8223 mended the wrong end state. The box can still show the first press for a moment, when its read lands between the second press and that press's answer. Telling an old answer from a real change needs the list of what was sent, and reads that merge leave entries in that list, which would then hide a later change from another device. The flicker rights itself; the hidden value would not.

A trap for tests: `src/test-setup.ts` imports the query client before a test file's `vi.mock('@/lib/logger')`, so the client keeps the real logger there. A test that waited for a log line to know that a read had failed now reads `queryClient.getQueryState(...)`.

A fixture trap: the mock replays `search_blocks` for no fixture, and `run_advanced_query` only for those in `MATCHES_FIXTURES` of `conformance.test.ts`. A new fixture that is in neither passes on the mock whatever the mock does.
