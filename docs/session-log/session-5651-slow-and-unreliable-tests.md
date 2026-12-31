# Session 5651 — Slow and unreliable tests, and four script leftovers

There is no issue; the pull request carries the list. No app code changed: every unreliable test here was the test's own fault.

**The Done panel's *Retry* that was not there** (`e2e/journal-panels.spec.ts`). The spec made reads fail and sent a property event, whose read was meant to be the one that fails. The boot helper can return before the panel has read once. Then that first read fails and shows the card, the flag drops, and the event's own read, 150 ms behind it, succeeds and takes the card away before the click. A trace of 100 runs of the old spec had this order in the one that failed. For a user it is a list that loads by itself, so the app is right. The spec waits for the first list before it makes reads fail.

**A wait for a move that is cut short.** One helper, `atRest` in `e2e/helpers/gestures.ts`, stands in for the `Promise.all` of `finished` in 13 specs and the search helper: it survives a cancelled move and waits for the one that replaces it. It leaves endless animations out, which the wait in `diagram-legibility.spec.ts` did not. `small-edges.spec.ts` keeps its own, since another branch changes it.

**A save longer than the receive clock** (`agaric-sync`, `transport/driver.rs`). The clock is 10 s instead of 1 s, and the test moves tokio's clock past it once the pull has reached its save, where it slept 3 s. It takes under 0.2 s.

**The weekly performance lane.** `filters_over_100k_blocks` spends its time in the queries it measures; the seed is a small part, so a faster seed would not help. It has the 4 x 30 s of its neighbours.

**Slow tests.**

- The tag table's 120 pages and the ticked blocks' lines are each written in one batch.
- *New makes a page with the tag* waited out an older toast that also named the tag. It presses *Undo* on the message of the removal.
- *A bookmark, a property and a move of the Pages list…* in `undo-from-message.spec.ts` was two tests in one, and is two now. The move is no step of undo, and Ctrl+Z after it takes nothing older.
- The accessibility check of Settings › Keyboard runs over one shortcut, and a test per category checks the whole list. `KeyboardTab.test.tsx` cannot stand in for that: its five shortcuts are made up.
- *Headings filter by a page, a day and a checkbox* (`tag-page-table.spec.ts`) and *an undo in the second brings both back, and left with both gone they stay so* (`copy-blocks.spec.ts`) took about 6 s and are two tests each. The four books of the first are still written one by one: a batch may write a page's date before its space, which is where the definition is, and refuses it.
- The read-back of random filters runs its 3,000 in six parts instead of three. Each part asks that every form is drawn at all, since the rarest is too rare in a smaller part for the old floor of five.
- The rest of the lists, unit, browser and Rust, is under its limit when run alone, and is as it was. The nearest are *in Month a held task goes to a day beside it* and *a pasted line goes where it began*, just under 6 s with no needless wait in them.

**Scripts and texts.**

- `scripts/watch-prs.sh` tells a run somebody cancelled from a red one, by the annotation GitHub leaves on a job that ran out of time. While `main` is red it says that a PR can merge when the PR's body names a run of that red, any since the last green one. Tests: `scripts/watch-prs.test.mjs`.
- `scripts/android-e2e-reminders.mjs` keeps its wait for the capture's message, for another reason than it gave: menus lie above messages now, but on a small screen the message can lie over the task the script taps, with *Undo* in it.
- `.nsprc` no longer names the patched versions of the 11.x copies of minimatch.

**Reds**, each on the assertion it was meant for:

- `just falsify` on `driver.rs`: `let recv_clock = Some(limits.recv);` for both devices, and a `timeout(limits.recv, …)` around `orch.handle_message`, against `cargo nextest run -p agaric-sync --lib -E 'test(a_save_longer_than_the_receive_clock)' --stress-count 10`.
- `just falsify` on `src/stores/undo.ts`: `withoutStep` without `passOver()`, against the undo test that was split off.
- `just falsify` on `KeyboardTab.tsx`: no name on the edit buttons of the canvas shortcuts, against `SettingsView.search-index.test.tsx`; the canvas category alone fails.
- `watch-prs.test.mjs` against the script as it was.
- A page with a move cancelled and replaced halfway: the old wait fails with `AbortError`, `atRest` waits for the second move.
- nextest with the new entry's period at 2 s kills the 100K measurement at 8 s, so the filter names it.

**What ran:** the whole Rust suite, clippy, typecheck and lint, the related unit tests, and every changed spec on the mock and the real backend. The Done panel's spec ran 100 times under load, the sync test 150 times.
