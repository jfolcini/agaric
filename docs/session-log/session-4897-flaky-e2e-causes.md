# Session 4897 — the causes behind two weeks of flaky e2e runs

Went through the runs of `ci.yml`, `e2e-tauri-weekly.yml` and `scheduled-deep-checks.yml` since 2026-12-08 for jobs that failed and then passed on one commit, or whose failure the diff could not have caused. Four causes were still on `main`; each was reproduced, fixed and re-run.

## Fixed here

- **An undo pressed before a write answered** (`block-undo-chains-page-undo.spec.ts`, *after a Backspace merge…*, run 50840137195). A product bug, not a test one. A write shows before its command answers, but its undo entry was pushed only with the answer. A Ctrl+Z in between took back the action before it, or took back the write by position and then lost its redo when the entry arrived. Each such write now holds the page's undo (`holdUndo`, `src/stores/undo-holds.ts`), and `latestUndoEntry` answers `undefined` while one is held, so a toast's Undo reads as stale instead of waiting and taking another step. `undo-holds.ts` is a module of its own because seven test files mock `@/stores/undo`.
- **The journal after midnight** (`sync-two-device.e2e.ts`, runs 49935136223 and 49935141322). `todayWithRoom` waits midnight out, but the journal keeps the day it booted on, so its Due panel was yesterday's. `openJournalMode` now presses *Go to today*.
- **A session asked for before WebKitWebDriver listened** (run 50676358781, `UND_ERR_SOCKET`). `tauri-driver` listens before the native driver it proxies to. `beforeSession` now waits until `/status` answers through both.
- **A tag colour lost over a restart** (`editor-durability.e2e.ts`, run 49094404486). The badge paints from localStorage before the property is written, and the test ended the app on the paint. It now waits for the stored property.

`e2e/coverage-map.json` is the artifact of run 50793122008: that lane is red until the committed map holds the two specs added on 2026-12-21.

## Reds

- `undo-holds.test.ts`: each of the seven `holdUndo` calls removed on its own reddens its own case; `latestUndoEntry`'s check and `paste-into-block.ts`'s `entry === undefined` likewise in `undo.test.ts` and `paste-into-block.test.ts`.
- The new `block-undo-chains-page-undo.spec.ts` test with `page.add(recorded)` removed: `Expected: 4, Received: 5` after the redo, on the mock and on the bridge. Without its `settleBackend` the bridge passed even then, because the early undo landed after the answer.
- The old `sync-two-device.e2e.ts` on the real binary, its clock started 90 s before midnight with `faketime`: the three tests that failed in CI fail, 22 pass. The new one passes.
- The old `wdio.conf.ts` with a native driver that starts 2 s late: `UND_ERR_SOCKET`, no session. The new one passes.
- The old colour test with another writer holding `notes.db` for 3 s as the colour is picked: `the badge painted ""`. The new one passes.

## Traps

- A real-binary spec needs a LAN address, and one run at a time per host. `unshare -n -p` with a veth pair gives each run its own; keep a shell as PID 1, because Xvfb does not signal a parent whose PID is 1.
- `playwright test` with `PW_REUSE=1` and no server on the port builds and overwrites `dist/`, which a Tauri build running beside it embeds.

## Already fixed on `main`, or not a flake

- `trash-bulk.spec.ts` *Restore all* was #7393 (session 4768): both red runs predate its fix. `android-phone.spec.ts` was #7374. `toolbar-controls.spec.ts` *Insert query* was a bug in #7460 that the PR fixed before merging. None of the three failed on `main` in repeated runs under load (40, 31 and 60).
