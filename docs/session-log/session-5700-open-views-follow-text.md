# Session 5700 — Open views follow a change of text

Search results, *Completed* (day panel and week), the agenda lists and History did not hear of a changed text while they stood open beside a page. #8235 had fixed the same fault in Query view, tag pages, references and Templates.

**What they listen to.** A text edit moves only the graph-structure counter; these views followed the block-property one, and History none. No new event was needed: the change feed speaks after the background work has settled, so a read on it finds the full-text index and the agenda caches current. Each view now keeps a stable query key and reads all its loaded pages again in place.

**Search waits for two seconds of quiet.** Every page of a search is a full-text scan of its own, and a deep one is no cheaper than the first, so reading again at each pause in typing would run as many scans as pages loaded, each time. A ticked task is still read at once. The measurement is in the PR.

**History groups edits, which made a new one on top a trap.** The next edit of a block joins the row of the ones before it, and the row's key is its newest edit: a ticked row lost its tick and an open diff closed. While a row is ticked or its diff is open, what comes in starts a row of its own. Without that, they join as before.

**A press holds every list that uses `useRowsInPlace`**, no longer only a press on a task: a re-read between pointer down and click would hand the click to another row. It ends with the click. A fixed wait after pointer up alone delayed every *Load more*.

**Search headings** come from the resolve store, so they follow its `version`. A raw `edit_block` on a page does not reach that store, which the spec tried first; the app's rename path and a sync do.

**Traps for the next spec here:** an open task of today already follows through `useOpenTasks`, so the Due panel shows the fault only on another day; the week lists finished tasks only in its columns, which need a wide window.

Shipped: `e2e/open-views-follow-text.spec.ts`, seven tests on the real backend with the materializer a second late, each shown red on the old code; unit tests for each view, each shown red by a mutation. Suites run: the vitest files of the views and hooks touched, that spec, and the specs `just e2e-related` picked.
