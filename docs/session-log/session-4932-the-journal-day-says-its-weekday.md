# Session 4932 — the journal day says its weekday

PR 1 of #7590: the journal's titles.

## What changed

- The day's `<h1>` is its weekday at 30 px, with the full date as its accessible name. Under it, `FeaturePageHeader`'s new `subtitle` line says how far off the day is (within six days) and its date.
- Week and Month are titled by their range and month. Stream's title is for screen readers only. `JournalHeader` puts every title in the header outlet, so none moves between modes.
- Today is a 2 px line at the left of its day in Week and Stream; the tint is gone.
- The top bar's stepper shows the short date at every width.

## Decisions

- Every date goes through `Intl` in the app's language, so English reads "November 25, 2026". The issue writes "25 November 2026", which is no order the app's English uses anywhere else.
- `dateFormatter(options)` in `date-utils.ts` is the one formatter cache; `formatRelativeDay` is there for the date chips of PR 3.
- Today's line hangs at `--block-hang` plus 4 px, capped at `--block-room`. Nearer the text it runs through the fold chevron and the drag handle.

## Traps

- ICU puts thin spaces (U+2009) around the dash of a range. The top bar's short range drops them: a phone's chip has 70 px at 390 px wide, and they cost 8. Playwright's `toHaveText` normalises them; vitest needs `replace(/\s/g, ' ')`.
- On `main`, opening today from a week day's references count scrolled `[data-slot="main-content"]` itself, not its viewport: the view moved up 141 px and left a blank band under it. `sr-only` text in the day was positioned against a box outside the scroller. `DaySection` is `relative` now, for today's line, and that ends it. `journal-calendar-nav.spec.ts` had pinned the wrong element.
- `VIEW_HEADING.Journal` in `e2e/helpers.ts` is the journal's `<h1>` for every spec that calls `expectViewLoaded`.

- `e2e/agenda-advanced.spec.ts` is on `REAL_BACKEND_SPECS`, so the mock lane skips it: its old " - " in the week range showed only in CI. The journal specs on that list now pass on CI's own `bridge` build.

## Reds and runs

- `journal-day-heading.spec.ts` on `main`: the `<h1>` reads "Wed, Nov 25, 2026", the week's reads "Journal", the title has a 1 px line under it, and no day carries today's line.
- The references case in `journal-calendar-nav.spec.ts` on `main`: `main-content` is scrolled by 141, not 0.
- The new unit tests on `main`'s source fail on the old texts or the missing exports. Those of `DayHeader` fail only because it had no `date` prop there; the specs above are their red.
- `journal-day-heading.spec.ts` against builds with one mutant each: the week title at the grid's edge fails *the title starts where the view under it does* (464 expected, 248 received); no `border-b-0!` fails *no line runs under the title* (1px).
- `phone-content-edge.spec.ts` against a build whose line hangs without its cap: the line is at -4, off the screen, not 0.
- Ran: the related vitest set of the pre-push check (29,239 passed before the review fixes), typecheck, lint, and the 112 Playwright spec files that touch the journal, on the mock. The bridge and WebdriverIO lanes are CI's.
