# Session 4818 — A press on a peer already syncing is not a failure (#7457)

Pressing Sync while the daemon was mid-session with that peer (a responder session, the resync round, a local-edit round) made `start_sync` return `InvalidOperation("Sync already in progress for this peer")`, which the sidebar press toasted as "Sync with <device> failed" with Retry, and Settings › Sync & devices showed as an error. `start_sync` had also registered the press's progress channel before the busy and backoff checks, so the next unrelated session with the peer streamed into that stale callback.

## What changed

- `start_sync_inner` takes the progress wrapper and registers it only once the session is queued, before `notify_change` so the woken session finds it. A busy peer returns `Ok` with state `in_progress` (no channel, no round asked); `backoff` likewise leaves no channel. `SyncSessionInfo.state` is a string, so no bindings change; the mock has no daemon and keeps answering `queued`.
- `useSyncTrigger`: `syncOnePeerWithToast` returns `synced | busy | failed`. `in_progress` ends the press at once (it would otherwise wait the 60 s for a terminal update that never comes) with an info toast, "Already syncing with <device>" (`sync.alreadySyncing`, all locales). The run's "Sync complete" is held back when a peer was still busy, since its session has not completed.
- `DeviceManagement`'s per-device press needs no change: it does not wait for the session, so a non-error answer is already a quiet success.
- Comments in `e2e-tauri/sync-two-device.e2e.ts`, `enter-merge-latency.e2e.ts`, `pulled_vault_writes.rs` and the `#6551` note in `useSyncTrigger.ts` no longer describe the press as refused.

## Reds

- `just test-be -E 'test(start_sync)'` with the new signature but the old register-first order: `sync_start_sync_reports_in_progress_while_the_daemon_holds_the_peer_lock` failed on `a peer already syncing is not a failure: InvalidOperation("Sync already in progress for this peer")`; `a_scheduled_start_sync_leaves_a_backoff_alone_and_reports_it_6523` failed on its new "no channel is left" assertion.
- `npx vitest run src/hooks/__tests__/useSyncTrigger.test.ts -t 7457` before the frontend fix: `expected true to be false` (`syncing` still true). `just falsify` dropping the "Sync complete" guard: `toast.success` called once.
- `e2e/sync-happy-paths.spec.ts` "a press on a device already syncing says so…" (the spec answers `start_sync` with `in_progress` in the page, since the mock has no daemon): with the `in_progress` check falsified, the "Already syncing with Paired Device" toast was not found.

## Ran

start_sync nextest filter plus `full_pair_then_sync_workflow` (11 passed); `just clippy`; `npm run typecheck`; oxlint/oxfmt on touched files; vitest on `useSyncTrigger`, i18n and `components/peers` (399 passed); Playwright sync specs and `chrome-toast-actions` (30 passed). Not run: the WebdriverIO specs `e2e-related` picks, and the bridge lane (picked whole), left to CI. The disk filled mid-session; this worktree's own `target/debug/incremental` was removed to finish.
