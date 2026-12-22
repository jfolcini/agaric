# Session 4971 — `edited:` finds blocks by their last change

Search and query blocks had no way to ask for recently changed blocks, although the backend ran the filter (#7615). `edited:` now takes the four windows the Pages and Query views name, a number of days, or a date with or without a comparison. It works typed, from *Add filter*, from the suggestions, in an `OR` and in a query block, and *Build query* writes *Last edited* as `edited:…` instead of a coded payload.

- A date is the device's local day. The engine reads a bare date as a UTC day, so the parser sends the instants the local day starts and ends at.
- `validate_search_expr` refused `LastEdited` in an `OR`. It now takes it and checks its bounds, because the SQL compiler panics on a malformed one.
- The issue asked for the filter in the mock's search. That handler no longer applies any filter (#6529), and its conformance steps run on the backend only, so the mock is unchanged.
- `falsify` and `git commit -a` do not mix: a mutation run still waiting for the cargo lock had its line in the file, and the commit took it. The next commit puts it back.

Reds: `cargo nextest run -p agaric-store -E 'test(filter_expr)'` before the Rust change failed `filter_expr_is_carried_or_refused` and `filter_expr_or_with_last_edited_finds_the_rows` with "filter_expr holds a filter search does not run". `just e2e-bridge e2e/edited-filter.spec.ts` fails both tests with `lastEdited` dropped in `searchFilterParams.ts`, and the date test with the `edited` leaf dropped in `compile-filter.ts`.

Ran: vitest and nextest related to the range, clippy, the search, autocomplete and query-block specs on the mock and on the bridge, and the UI review tour. The whole Playwright, bridge and WebdriverIO lanes are left to CI, because the coverage map does not know `src/lib/last-edited.ts` yet.
