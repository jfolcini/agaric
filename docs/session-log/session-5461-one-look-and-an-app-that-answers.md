# Session 5461 — one look, one language, and an app that answers at once

Issue #8043: thirteen faults of speed, look and language, found by using the app on a phone and a desktop.

- **Restyling:** a few `:has()` rules made one keystroke's class change restyle the whole page. The component that owns the fact now writes it on the ancestor (`mark-above.ts`), so a new line restyles only its surroundings.
- **Start in the dark:** `public/theme.js` is a classic script in `<head>`, as the CSP allows no inline one. It repeats `applyStoredTheme`; a unit test compares the two for every theme, look, system scheme and contrast.
- **Scrollbar:** the page's own pane has the classic 10 px bar the lists have. The sidebar, dialogs, sheets and touch keep Radix's.
- **Colours:** card edges in dark themes and callouts in the three light looks. The contrast test reads each look's block, so a shared selector is invisible to it and the values are repeated.
- **Editor:** one `--block-pad` for every block, so a phone's line, chips and page mode have one rhythm; `li` inherits its alignment, which WebKit alone needed for right-to-left text; the pane has no focus ring.
- **Browser menu:** a release build withholds it, except on what it can copy or paste. Its Reload left the Quick capture shortcut registered to the page before it; such a shortcut is now taken over.
- **Language:** the agenda's groups without a priority, state or page carry an id, and only an id is translated. Ages, week ranges, day names and sizes come from `Intl`; built-in properties have catalog names.

Traps:

- What reaches over the pane's right padding (a header, the canvas, rows at `-mx-3`) was cut under the new bar. It takes `--pane-end`, which never goes below those rows' 12 px.
- Playwright hides scrollbars by default, so specs measured a layout no user has. `playwright.config.ts` shows them now; three specs' measures counted the bar out.
- French `Intl.RelativeTimeFormat` in `narrow` writes an age as "-3 j", so ages use `short`. "vor 11 Monaten" sets the column's width.
- CLDR puts thin spaces around a range's dash; the tests fold them.
- sonner's stylesheet is outside every layer, so a utility needs `!` to win over it.
- Right-to-left alignment and the ring on Page Down show only in WebKit: two `it`s in `e2e-tauri/smoke.e2e.ts`.
- A mock op for a property holds no value, so History's date is a unit test, not a browser one.

Review, all in what the fixes touched:

- An embedded task's checkbox slot had grown on touch and its text had not: the row takes `--block-pad` too. Fixed.
- Built-ins were shown by a translated name and searched by key: `matchesPropertyName` looks in both. A translated name finds a property that is listed or held; one that is neither does not block it, so "Status" can still be created in German. Fixed.
- Sizes in a bug report followed the app's language, and the report is English. Fixed.
- `formatSize` was a second name of `formatBytes`. Deleted, its cases kept in `format.test.ts`.
- `formatPropertyName` read the language itself. The compiler keeps such a value until its arguments change, so a page beside Settings would keep the old names after a switch; it takes `t`, as its neighbours do.

Suites: whole Vitest and mock Playwright, 20 bridge specs of the changed areas, the smoke spec on WebKitGTK, and mutation of `agenda-sort`, `date-utils` and `history-utils` without a survivor.
