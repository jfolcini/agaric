# Session 5599 — the slow bridge tests, a to o

The share of session 5524: every spec on `REAL_BACKEND_SPECS` whose name begins with a to o. Each test was timed alone on a quiet machine, and every one over 6 seconds is faster or divided. What a divided test checked, its parts check; what is no longer checked is named below.

What made them slow:

- **The Markdown mirror looks at the folder every two seconds**, and most of a mirror test was waiting for it, twice for each change. The bridge now starts the app with `AGARIC_E2E_MIRROR_TICK_MS=200`, which only a debug build reads (`tick_length`, `src-tauri/src/mirror/mod.rs`).
- **5,001 blocks to go past a cap of 5,000.** An e2e build takes a lower cap from the page (`orLowered`, `src/lib/backend-cap.ts`), for the ids of one batch and for the refs of one undo, so `batch-toolbar-actions` goes past it with 251. The Rust tests lower the caps the same way since #8134, so no test writes 5,000 blocks in one command any more. The test as it was, with 5,001, passed once on this branch.
- **A call for each seeded block**, which rebuilt the caches each time. `seedSearchBlocks` writes them in one batch now (`e2e/helpers/backend.ts`).
- **One test for several things.** Those are divided, each with its own page.

- **The graph's layout takes a step a frame.** The bridge specs let it step without a pause (`quickGraphLayout`, `e2e/helpers/navigation.ts`). `graph-restore` keeps a pause of 4 ms: its press on a node warms the layout up for as long as it lasts, and without one the nodes came to rest elsewhere.

A fault of the app came up:

- **The first letters typed after *Cut* in a block's menu were lost.** A closing menu keeps what is typed until the caret is back (`rememberFocus`, `src/hooks/useReturnFocus.ts`). The cut had put the caret back already, so the keeper took the letters from the editor and then dropped them. `copy-blocks` › "Ctrl+X and the menu take the highlighted words …" failed once in 25 to 100 runs with frames and answers held back. The keeper no longer starts when the editor it remembers has the focus.

The other, a space turned off while the mirror looks, is session 5588's.

Seconds, alone on the same machine:

| Test | Before | After |
|---|---|---|
| `batch-toolbar-actions`: past the batch cap | 121.1 | 4.9 and 3.5 |
| `agenda-every-task`: an overdue task among many | 22.7 | 3.1 |
| `copy-blocks`: a few hundred blocks cut and pasted | 22.7 | 4.9, 4.4 and 3.5 |
| `copy-blocks`: a picture and a divider stay | 9.3 | 4.7, 3.8 and 3.6 |
| `copy-blocks`: two days, each keeps its rest | 6.2 | 4.9 or less each |
| `mirror-structure`: the five tests | 20.7, 13.1, 8.9, 8.5, 8.5 | 3.2, 2.9, 2.0, 1.7, 1.9 |
| `mirror-read-back`: the five over 6 | 13.0, 11.3, 9.4, 8.6, 8.6 | 3.0, 2.1, 3.1, 2.1, 3.2 |
| `mirror-inbound`, `mirror-new-file`, `mirror-spaces`, `mirror-adopt` | 12.8, 8.8, 8.7, 6.6 | 2.5, 2.3, 1.9, 3.3 |
| `mirror-settings`: a missing folder, attachments | 10.9, 9.4 | 3.0, 2.9 |
| `drag-task-dates`: a finger in the Agenda and in Day | 18.6 | 5.3, 4.4, 4.6 and 5.6 |
| `drag-task-dates`: a finger in Week | 9.0 | 5.2 and 4.5 |
| `drag-task-dates`: No date, the next day, the calendar | 7.4 | 4.7 or less each |
| `graph-view`: fitted again as the window changes | 17.3 | 3.9 and 3.8 |
| `graph-view`: the first settle, a hovered node | 9.1, 7.8 | 3.9, 3.5 |
| `graph-restore`: on the main thread, on the worker | 10.5, 7.9 | 4.4, 4.9 |
| `advanced-query-saved-views`: a table and its copy | 15.1 | 4.9, 4.5 and 2.9 |
| `advanced-query-saved-views`: the life of a view | 12.1 | 4.2 or less each |
| `advanced-query-saved-views`: the next cell, changes taken, two pastes | 11.0, 7.1, 6.3, 6.2 | 4.4, 5.0, 4.0, 3.9 |
| `advanced-query-sort`: a number over every row | 6.3 | 3.8 and 5.1 |
| `editor-lifecycle`: the delete button | 10.6 | 2.5 |
| `history-advanced`: each op type | 7.6 | 4.8 and 4.9 |
| `agenda-projected-repeat`: the rule in the drawer | 7.4 | 4.2 and 3.3 |
| `kind-change-undo`: undone all the way | 7.1 | 4.2 |
| `insert-emoji`: the title, page mode | 6.5, 6.0 | 4.1 and 2.9, 4.9 |
| `in-page-replace`: a long page | 6.5 | 4.0 and 3.7 |
| `advanced-query-facets`: the date editor | 6.0 | 3.9, 3.0 and 2.8 |
| `enter-during-pull`: a read held back until Enter's block is made, not for 3 seconds | 5.8 | 2.0 |

`back-to-your-place` and `canvas-launch`, changed on `main` meanwhile, had three at 6 seconds and are divided as well. The slowest of the share now takes 5.7 (`advanced-query-group`, a group that shows all its blocks).

Reds: each changed test with a fault planted in what it covers. For the *Cut*: the test in `copy-blocks` with zero-delay timers held for half a second, and "keeps nothing from an editor that has the focus again as the layer closes", both on the code before.

The review found four losses in the first version, all put back: the way back of a resized graph, tasks that come back as tasks from a bulk delete, the app's own pace of the layout after *Back* on the main thread (d3-timer keeps the `requestAnimationFrame` it finds as it loads, so restoring the page's did nothing), and the sentence here on the cap.

No longer checked, each part still is: a cut of more than 200 blocks and a paste undone one after the other (now one undo of each, and two undos over five blocks), a renamed view deleted, the sort of a saved view over more than one page of results.

Also here, two notes from the review of session 5524: a type of its own for the mock's parents in `history.ts`, and a `drop` in the mirror's `closest`.
