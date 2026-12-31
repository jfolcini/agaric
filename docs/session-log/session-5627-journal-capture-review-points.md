# Session 5627 — twelve review points on the journal, capture and Settings

Twelve remarks from reviews and builders, read in the code but never tried, were each tried first.
Ten are fixed, two are struck.

**Fixed**

- Letters typed on a day that looked empty because a sync had just made its page go on on that page.
  `begin` (`useJournalAutoCreate.ts`) hands the page its probe found to `handleAddBlock`, so the typing takes the path of a new day and is kept too when the user leaves.
  While the days are still being read the letters are dropped as before: the day may be full of notes.
- Text kept for a day the user left goes into the day's blank last line and no longer under it.
- Month keeps the day a tap chose when *today* moves at midnight.
  The choice carries its month and is cleared when the month turns, so turning away and back does not revive it.
- `goToToday` left the journal store for `src/hooks/go-to-today.ts`, and measures the day's name and the pane's `scroll-padding-bottom` in place of a guessed 96 px.
- A closed stream no longer looks for blank days, and `feb 29` finds the last one up to eight years back.
- The second click of a double click on Week's + is dropped in Day: the views are told apart by the key the scroll position uses.
- Quick capture from the tray hides the window again: the page brings it forward, as for the shortcut, and Rust does only where no page listens.
- The focus stays near after the Quick capture shortcut is set, a space is renamed and a template is taken off the list.
- On a Mac, Focus mode is `⌘⇧R`, Safari's Reader; F11 is Show Desktop there.
- On a Mac, a key set by pressing `⌃` is kept as `Control`.
  It was stored as `Ctrl`, the name of ⌘, so an editor command set to `⌃J` ran on `⌘J` alone.

**Struck**

- A middle click on a task in Month opens the task's page already: `RowMenu` around the row takes it before the day does.
- The week over two months is not cut on phones of 412 px and more: measured in the browser over every week of a year in all five languages, the widest (Portuguese, *30 de nov.–6 de dez.*) leaves 5 px at 412 px.

**Traps**

- The journal hears the backend's `blocks:changed`, so a spec for a page made behind its back holds the answer of `list_journal_pages_in_range`.
- The mock Tauri runtime always calls a window visible: only `e2e-tauri/keep-running.e2e.ts` shows that the tray's capture hides it again.
