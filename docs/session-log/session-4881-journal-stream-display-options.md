# Session 4881 — Journal stream display options

Javier asked for two Stream options: hide the days between today and the last day with a page, and a header per day with a separator below. Both are device preferences (`PREFERENCES.streamHideEmptyDays`, `PREFERENCES.streamDayHeaders`, default off) with switches in Settings › General. Hiding drops every day without a page except today, not only the gap after today: older gaps are the same kind of noise. The header is the day's own heading at `text-xl font-semibold` over a `Separator`.

Trap: with empty days hidden, a batch of 14 empty days renders no row, so the sentinel never leaves the viewport and the old observer, created only on `[loading, reachedEnd]`, never fired again; the stream stalled after the first batch. The observer now re-arms on `loadingOlder` and on `dates.length`. The second matters: on the mock the page-map fetch settles in the tick it starts, so `loadingOlder` never renders true and re-arming on it alone still stalled (seen in the e2e spec).

Ran: vitest for StreamView, DaySection, GeneralTab and `src/lib`; each new test falsified; Playwright `journal-stream-display-options`, `journal-stream-page-dates`, `infinite-journal-1415`, `journal-mode-tabs` on the mock.
