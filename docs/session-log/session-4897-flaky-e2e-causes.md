# Session 4897 — the causes behind two weeks of flaky runs

Went through the runs of `ci.yml`, `e2e-tauri-weekly.yml` and `scheduled-deep-checks.yml` since 2026-12-08 for jobs that failed and then passed on one commit, or whose failure the diff could not have caused. The causes still on `main` were each reproduced, fixed and re-run.

## Fixed here

- **An undo pressed before a write answered** (`block-undo-chains-page-undo.spec.ts`, *after a Backspace merge…*, run 50840137195). A product bug, not a test one. A write shows before its command answers, but its undo entry was pushed only with the answer. A Ctrl+Z in between took back the action before it, or took back the write by position and then lost its redo when the entry arrived. The page store's writes, and the writers outside it that show at once (Enter in a task, a slash command's edit, a batch of task states or priorities, a typed checkbox, page aliases, a page title, a canvas gesture or new card), now hold the page's undo (`holdUndo`, `src/stores/undo-holds.ts`). `latestUndoEntry` answers `undefined` while one is held, and a paste's toast then offers no way back. `undo-holds.ts` is a module of its own because seven test files mock `@/stores/undo`. Turn into and the list styles write the text and the style in two commands and are not held between them.
- **The journal after midnight** (`sync-two-device.e2e.ts`, runs 49935136223 and 49935141322). `todayWithRoom` waits midnight out, but the journal keeps the day it booted on, so its Due panel was yesterday's. `openJournalMode` now presses *Go to today*.
- **A session asked for before WebKitWebDriver listened** (run 50676358781, `UND_ERR_SOCKET`). `tauri-driver` listens before the native driver it proxies to. `beforeSession` now waits until `/status` answers through both.
- **A tag colour lost over a restart** (`editor-durability.e2e.ts`, run 49094404486). The badge paints from localStorage before the property is written, and the test ended the app on the paint. It now waits for the stored property.
- **A pull lost between two devices** (`sync-two-device.e2e.ts`, found while repeating it). The test peer asks once; a request that lands while it serves the app is dropped with no backoff. The peer now asks again when its pull has not started within a second and no session is open.
- **A restart that ends the page before the click is answered** (`snapshot-restore.e2e.ts`, found the same way). The app exits on the click, so WebDriver can lose its reply. `clickToRestart` takes that one error as the restart it is.
- **Rust tests that lean on the clock**, found by reading: the failed-snapshot test read the date twice, so midnight between made it a new day; `undo_page_group_needs_no_second_writer_6976` tied its edit with its creates when all landed in one millisecond; `prev_edit_uses_latest_op…` slept 2 ms to keep two stamps apart and now orders by `seq`; the #5712 pull test slept 100 ms for nothing. `acquire_logged` had no caller but its own timing test, so both are gone.
- **A double tap slower than a double tap** (`CanvasView.edit.test.tsx`, *a finger's double tap on a card's text…*, once on a loaded machine). The two taps ran on the real clock, so a first tap that rendered for over 300 ms made them two. Both taps now land at one pinned time, in `CanvasView.touch.test.tsx` as well.

`e2e/coverage-map.json` is the artifact of run 50793122008: that lane is red until the committed map holds the two specs added on 2026-12-21.

## Reds

- `undo-holds.test.ts`, `PageHeader.test.tsx` and `CanvasView.quick-create.test.tsx`: each `holdUndo` call removed on its own reddens its own case, and so does `latestUndoEntry`'s check in `undo.test.ts`. The `/h2` test in `block-undo-chains-page-undo.spec.ts` with its hold removed: `Received:` the text without the heading after the redo.
- The new `block-undo-chains-page-undo.spec.ts` test with `page.add(recorded)` removed: `Expected: 4, Received: 5` after the redo, on the mock and on the bridge. Without its `settleBackend` the bridge passed even then, because the early undo landed after the answer.
- The old `sync-two-device.e2e.ts` on the real binary, its clock started 90 s before midnight with `faketime`: the three tests that failed in CI fail, 22 pass. The new one passes at 60, 90 and 140 s.
- The old `wdio.conf.ts` with a native driver that starts 2 s late: `UND_ERR_SOCKET`, no session. The new one passes.
- The old colour test with another writer holding `notes.db` for 3 s as the colour is picked: `the badge painted ""`. The new one passes.
- The old peer against a *Sync now* pressed on both sides at once: the pull never comes. The new one gets through 20 of 20, a lost pull about 1.5 s late.
- The old `snapshot-restore.e2e.ts` under seven busy loops: 1 of 12 fails with `session deleted because of page crash or hang`. The new one passes 12 of 12, four of which lost the reply.
- The snapshot test with its second tick a day later, and the undo test with its edit's stamp tied to the creates': both red.
- The old double-tap tests with 350 ms between the taps: no editor opens, in either file. The new ones pass with the same 350 ms.

## Traps

- A real-binary spec needs a LAN address, and one run at a time per host. `unshare -n -p` with a veth pair gives each run its own; keep a shell as PID 1, because Xvfb does not signal a parent whose PID is 1.
- `playwright test` with `PW_REUSE=1` and no server on the port builds and overwrites `dist/`, which a Tauri build running beside it embeds.

## Already fixed on `main`, or not a flake

- Fixed since their red runs: `trash-bulk` (#7393), `android-phone` (#7374), `references-filters` (#7378), `properties-system` (#7391), `property-list-drawer` (#7398), the `page-mode` property picker (#7472), `search-happy-paths`, `canvas-connector-style` and `advanced-query-board` (#7487), `spaces-management` (6ec89928), `history_lists_a_purge…_7343` (bf2cf398) and `phone-block-lists` (#7559). `toolbar-controls` *Insert query* was a bug in #7460 fixed before it merged. `trash-bulk`, `android-phone` and `toolbar-controls` passed repeated runs under load on `main` (40, 31 and 60).
- Outside the repo: npm's attestation endpoint and advisories, 404s in the link check, Maven Central's 429s (a Google mirror since #7445), and a 503 from the GitHub API in zizmor.
- Not reproduced: the two `crash_tail` recovery tests suspected of tied stamps pass with every stamp tied, so they stay as they are.

## Repeats of the fixed tests

- Undo spec, whole: 100 of 100 on the mock (10 each), 30 of 30 on the bridge (3 each). Its two pressed-early tests under seven busy loops: 40 of 40 on the mock, 20 of 20 on the bridge.
- The midnight, late-driver and tag-colour cases: 3, 4 and 3 runs, each with its cause forced.
- `snapshot-restore`: 8 of 8 idle and 12 of 12 under load. Crossed *Sync now* presses: 20 of 20.
- The Rust tests: 18 rounds.

## Seen, not fixed

*Sync now* in the app can wait out its 60 s: `start_sync_inner` answers *queued* once the peer's lock is free, and a session that comes in before the daemon acts takes the lock, so the dial is skipped without a word. No CI run hit it.
