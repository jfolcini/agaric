# Session 4744 — e2e coverage of the Journal, Agenda and History controls

Issue #7343 asks for end-to-end coverage of every control a user can operate. This is the second of two PRs for the journal-pages area: the Journal (calendar, day headings, day menu, Due and Done panels, Quick capture), the Agenda view and History. Session 4743 covers the Pages side.

## Premise check

The area inventory (static, taken at 00c3eae68) was re-checked row by row against `main`. Dropped:

- Edit mode item Page / Blocks: already covered by `page-mode-touch.spec.ts` "the journal's day keeps its row to one line, its Page actions menu switching the day".
- History Shift+Click range and Ctrl+A: the shortcuts area covers them.

Skipped as the area report recommends (L): Done panel header collapse, History's touch Previous / Next entry. Deferred: the "Create journal block — Enter / n" shortcut, which waits on the maintainer's decision in #7343 whether to delete it.

## What shipped

- `journal-calendar-nav.spec.ts` (mock, clock pinned): the calendar icon in Stream and Agenda; Previous Month and a week number opening Weekly on that week; a week day's Due count and references count opening Daily on that day.
- `quick-capture.spec.ts` (mock): Cancel closes the dialog and the journal, re-read, does not hold the text.
- `due-panel.spec.ts`: the All tab and Group None. Group None is the default, so its persistence is not asserted; the existing Group: Page test pins that the choice is kept. `journal-header-sections.spec.ts`: the day menu's Properties…, with a value kept after leaving. `journal-panels.spec.ts` (bridge): Done panel Retry, failing one read by wrapping `invoke` rather than a mock hook, so it runs on the bridge.
- `agenda-filter-builder.spec.ts` (bridge): Scheduled, Completed and Created date dimensions with their presets, the chip's edit popover and its Remove, Clear all filters in the no-match state.
- `agenda-sort-group.spec.ts`: Group by Date and None, Sort by Date and State, kept across a round trip; a row click opening its page on the task; Load more past the first page; Retry (`@mock-only`).
- `agenda-projected-repeat.spec.ts` (`@real-only`, the mock answers projections with an empty page): Load more projected occurrences and a projected entry opening its task's page.
- `history-advanced.spec.ts`: every op-type option but Purge, each produced through its real command, then All types; Retry (`@mock-only`). `block-history-sheet.spec.ts`: Just this change, Compared to current, Restore this version, kept on reopening.

## Falsification

Each test was shown red once by one restoring command that mutated the code it covers:

- Calendar icon `onClick` no-op → picker hidden. `CalendarNav` `onPreviousClick` no-op → still October. Week number `onClick` no-op → picker stays open.
- Due count `onClick` no-op → Daily not selected. References count opening `'due'` → not scrolled to references.
- Day menu: `onOpenProperties()` dropped → dialog missing. Due panel: `'all'` ignored → off-page task missing; Group `'none'` ignored → "Group: Page".
- Done Retry no-op (bridge) → alert stays. Quick capture Cancel submitting → the text is captured.
- Agenda: Scheduled reading `due_date` → 4 tasks listed; popover `onChange` no-op → checkbox unchanged; popover Remove drops `onRemove` → chip stays. Completed no-op → none listed; Created reading `completed_at` → wrong list. No-match Clear no-op → default filter missing.
- Group Date returning null → no headers; None valued `'state'` → 2 headers. Sort State / Date swapped → row order wrong; `'date'` dropped from `VALID_SORT_BY` → order lost after the round trip.
- Row `onClick` no-op → page not opened; `useBlockNavigation` dropping the block id → editor not focused. Retry no-op → alert stays. Load more no-op → 200, not 211 results. Projected Load more no-op → 100, not 120 entries. Projected entry `onClick` no-op → page not opened.
- History: the op-type filter not sent → other op types listed; `'__all__'` ignored → All types keeps the filter. Retry no-op → banner stays. Sheet mode switches restricted to one value each → the wrong diff shown. Restore no-op → no "Reverted successfully"; the current text written back → reopen shows `charlie`, not `bravo`.

## Found, not fixed

History's Purge option is always empty: the space-scoped history query keeps an op only while its `blocks` row exists, and a purge deletes it. Reported on #7343 for a design call; the parametrized test leaves Purge out with that reason.

## Checks

`npm run typecheck`, oxlint, oxfmt and `node --test scripts/e2e-related.test.mjs` passed. The touched specs passed in full with `--workers=1` on the rebased branch. The new tests add 9 to the mock lane (15.0 s) and 11 to the bridge lane (35.7 s). An independent reviewer session re-ran the gates and the bridge specs and killed four more mutants; it found the Group None round trip vacuous (None is the default), so that tail is gone, and a duplicate `get_block` read after the re-queried text, also gone.
