# Session 5433 — The journal opens on today, and dates are right

Issue #8023, from the third UX review: twelve faults in how the app knows, reads, repeats, groups and writes a date. The maintainer decided the wording and the rules in the issue on 29 December 2026.

## What the app does now

- **The journal follows the day.** Left open overnight on today, it stands on the new today in the morning (`followToday`, in every space). Someone writing across midnight keeps the page until a minute without a key; a day they stepped to stays. `useToday` also checks once a minute, when the window takes the focus and after a click: a timer does not count the time a machine sleeps.
- **A dotted date is day, month, year.** Slashes read as before. `1.12.` and `1.12.26` are taken by the date field only (`parseDottedDay`), for in a query `1.12` is a number.
- **A monthly repeat begun on the 31st goes back to it.** Each step takes the day of the series' first task, or the month's last day.
- **Group by week is keyed by the week's Monday**, and headed *This week*, *Next week* or *4 – 10 Jan*.
- **Calendars** speak the app's language, open with the focus on the chosen day in the journal, and open the chosen day again when it is pressed.
- **Week and Month show the repeating tasks to come**, dashed. Month leaves out the ones that come back every day.
- **The date editor** turns its calendar to the day being typed and says it as *Thu, Dec 24, 2026 · Enter*, in a line that is always there, so nothing moves. In a phone's sheet the keyboard stays away until the field is tapped.
- **The bar under 768 px says the weekday**, and a query's table writes *Feb 14* and *P1*.

## Decisions and traps

- **Where the 31st is kept.** No column and no property: the `repeat-origin` a repeated task already has names the first task, whose dates are read. A task whose own day is later than the first one's keeps its own, so a date moved by hand to a month's end is never pulled back. Only a task on its month's last day looks at the first one's day, so a date moved to the 15th stays there. A `.+` repeat counts from the day of finishing and ignores it.
- **The month rule exists five times**: completion, the projection cache, the on-the-fly agenda, the reconciliation oracle and the mock. The first four share `shift_by_months` and differ in how they find the first task; a test on each, and the conformance fixture for the mock, hold them together. Editing the first task's date refreshes the projections of the tasks that came from it.
- **A repeat to come is under one day, as its task is** (`taskOnDay`, from #8024, merged while this waited): the first of its two dates (`isUnderItsDay`), in Week, Month, a day's *Tasks* and the Agenda without a date filter. *Tasks* listed a task due and scheduled the same coming day twice before.
- **One rule for every host of the date editor.** It gives the focus to the sheet it stands in. A date of a form that is a sheet itself opens as a popover over it, where the field keeps the focus as before.
- **A calendar of six weeks is higher than one of five**, so an editor standing above its chip jumped as the month turned: `fixedWeeks`.
- **"Tue, Oct 13" fits a phone from 361 to 399 px and above 430**, measured in five languages: at 400 px the bookmark comes into the bar and takes the room. In Portuguese it is longer (*ter., 13 de out.*) and never fits a phone.
- The mock's `run_advanced_query` returns no groups, so the week headings are pinned on the real backend.

## Tests

Each fix had a test that was red before it, or went red when the fix was taken out with `just falsify`:

- **The journal at midnight:** `useJournalStore.test.ts`, `useJournalFollowsToday.test.ts`, `useToday.test.ts` and `e2e/journal-follows-today.spec.ts`, over New Year.
- **Dotted dates:** `parse-date.test.ts`, `typed-day.test.ts`.
- **The 31st:** the conformance fixture `recurrence_done_creates_sibling`, two tests of the engine, and one each for the cache, the on-the-fly agenda and the oracle. With the first task's day ignored in `shift_by_months` all six are red.
- **Weeks:** `GroupedResults.test.tsx`, the store's query tests, and `e2e/advanced-query-group.spec.ts` on the real backend.
- **Calendars:** `calendar.test.tsx`, `e2e/journal-calendar-nav.spec.ts`.
- **Repeats in Week and Month:** `task-buckets.test.ts`, `agenda-projection.test.ts`, the view tests, and `e2e/agenda-projected-repeat.spec.ts` on the real backend.
- **The date editor:** `DateEditor.test.tsx` and `e2e/date-editor.spec.ts`. Without `fixedWeeks` the field moves by 40 px.
- **The bar and the table:** `e2e/phone-top-bar.spec.ts` at 320, 360 and 412 px in five languages, `JournalControls.test.tsx`, `QueryResultTable.test.tsx`.

Two tests of mine could not fail at first. "The calendar follows a typed date" typed a day the old month already showed in its outside row, and "nothing moves" opened the editor below its chip, where more height moves nothing. The date tests also ran in the time zones of Auckland and Los Angeles.

## Review

An independent review found a spec of the real backend that still read the date editor's old line (the mock run does not list it), a query table's cell that took the focus back from the phone's date sheet, a German calendar test in a month that English spells the same, and five stale comments; all are fixed. The fix for a wake with no focus event first looked at the day as the pointer went down: the journal moved to today, and the same press of *Next day* went on to tomorrow. It looks after the click. A machine that wakes with no focus event and no click, straight into typing, still writes on yesterday for up to a minute: moving at the key would drop the words being typed.
