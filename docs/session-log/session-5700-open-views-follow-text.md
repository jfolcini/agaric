# Session 5700 — Open views follow a change of text

Search results, *Completed* (day panel and week), the agenda lists and History did not hear of a changed text while they stood open beside a page. #8235 had fixed the same fault in Query view, tag pages, references and Templates.

**What they listen to.** A text edit moves only the graph-structure counter; these views followed the block-property one, and History none. No new event was needed: the change feed speaks after the background work has settled, so a read on it finds the full-text index and the agenda caches current. Each view now keeps a stable query key and reads all its loaded pages again in place.

**Search waits for two seconds of quiet.** Every page of a search is a full-text scan of its own, and a deep one is no cheaper than the first, so reading again at each pause in typing would run as many scans as pages loaded, each time. A ticked task is still read at once. The measurement is in the PR.

**History groups edits, which made a new one on top a trap.** The next edit of a block joins the row of the ones before it, and the row's key is its newest edit: a ticked row lost its tick and an open diff closed. A row that is ticked, holds the keyboard or has its diff open therefore stays a row, and what comes in groups above it. Marking the newest edit instead was wrong twice: typing on gave a row per save, and a held row further down could still be taken over once the five minutes shifted.

**Reading the same number of pages again is not enough in a log that grows at the top:** each new entry pushed the oldest loaded one off the end, with its tick. The first page is now read down to where it ended before (`readFirstPage`), ten pages at most, as a first sync can bring thousands. A history that was read whole is not cut there: a sync brings older entries too. That also uncovered a jump the dropped rows had hidden, caught by the revert spec: with the cursor out of view, the effect that scrolls to a moved cursor ran between the two halves of the cursor following its row.

**`useLoadMore` asked again after the list had moved on to another question** (a filter, a day), and brought that one a page nobody asked for. It now takes the query key; every caller passes it.

**The virtualizer mock keyed rows by index**, so jsdom could not show a row that remounts. It uses `getItemKey` now, as the real one does.

**A press holds every list that uses `useRowsInPlace`**, no longer only a press on a task: a re-read between pointer down and click would hand the click to another row. It ends with the click. A fixed wait after pointer up alone delayed every *Load more*.

**Search headings** come from the resolve store, so they follow its `version`. A raw `edit_block` on a page does not reach that store, which the spec tried first; the app's rename path and a sync do.

**Traps for the next spec here:** an open task of today already follows through `useOpenTasks`, so the Due panel shows the fault only on another day; the week lists finished tasks only in its columns, which need a wide window.

Left as it is: *Load more* pressed during a re-read shows no spinner until the re-read has landed. The press is kept, and every list on `useLoadMore` already did so.

Shipped: `e2e/open-views-follow-text.spec.ts`, eight tests on the real backend with the materializer a second late. Seven were red on `3a207fa`, the one on keyboard focus on this branch before its fix: `AGARIC_E2E_BRIDGE=<bridge bin> npx playwright test e2e/open-views-follow-text.spec.ts` in a worktree of the old commit holding the spec. Unit tests for each view and rule, each red under a `just falsify` mutation.

Suites run: the vitest files of the views and hooks touched, and the Playwright specs that open Search, the agenda, the journal's week or History, on the mock (60) and the bridge (254). `just e2e-related` picks nearly both whole lanes for this diff, which is CI's.

CI caught one more, in `journal-panels.spec.ts`. *Completed* showed its error only while it had no rows, which held as long as each re-read had a key of its own. On a stable key a failed re-read keeps the old rows, so they stood with nothing said. The error now shows for any failed read but a *Load more*.
