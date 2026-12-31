# Session 5636 — each device says what it received and what it sent

Asked: tell the user, per paired device, when this device last received from it and last sent to it, and keep a failed sync with the device it failed with.

## What was wrong

- A device's row showed the later of `synced_at` (this device pulled) and `streamed_at` (the other one pulled). A device that sends and never receives read *just now* for weeks.
- The sync store held one error for the whole app and every completed session cleared it, so with three devices a good sync with one hid the failure with another.
- `sync:complete` comes from both sides of a session, and nothing in it said which one this device was. The counts cannot tell: an empty pull, an empty answer and a snapshot catch-up all report 0 and 0.

## What changed

- **A row says both times**: *Received 21d ago · Sent 5m ago*, *Nothing received yet*, or *Received and sent just now* when the two read the same. The last form is there for the phone: said twice, *just now* took two lines at 360 px in German, Spanish and Portuguese. The pairing dialog's list shows the same line.
- **`SyncEvent::Complete` has `pulled`**, `false` on the device that only answered. It is a field of the local Tauri event, not of a sync message.
- **The sync store has `peerErrors`**, one per device. A pull from that device, a cancel, an away report for it, or its row leaving the list ends it; nothing else does. `idle` reads as `error` while one is left, and the overall status gives the latest one's reason.
- **The daemon forgets what it reported when the screen does.** It reports a failure text once per streak. An away report, a *not found* answer to a press, or a cancel takes the error off the row, so a repeat after one has to be reported again or the row would stay clean. The backoff is unchanged.

## Decisions

- The app-wide "last synced" stays the latest activity either way. The per-device rows are where a stalled direction shows.
- Errors live in memory, as before: a restart starts with none, and the next failed attempt shows again.
- The pairing dialog used to clear the store's error with `setState('idle')`. It now drops only pairing rejections, so another device's failure survives a pairing. It does so on `sync:paired` too: a host meets the refusal of the code not yet typed as the new device's error, and only answers that device's first sync, which ends no error.
- An away report ends a real failure as well. Otherwise a phone that leaves home stays red from its last timed-out dial.

## Checks

Each red was seen by breaking the code with `just falsify <file> <old> <new> -- <command>`:

| Broken | Command | Red |
|---|---|---|
| `useSyncEvents.ts`: `if (pulled) store` → `store` | `npx vitest run src/hooks/__tests__/useSyncEvents.peer-errors.test.ts` | *stays when this device only answered that one* |
| the same | `npx playwright test e2e/sync-peer-status.spec.ts --project=chromium` | *a failed sync stays with its device until that one is received from* |
| `stores/sync.ts`: `return atRest(s.peerErrors)` → `return atRest({})` | `npx vitest run src/stores/__tests__/sync.test.ts src/hooks/__tests__/useSync* src/components/peers` | *stays through a sync with another device*, *stays when another device syncs* and five more |
| `stores/sync.ts`: `setWaiting` keeps the device's own error | `npx vitest run src/stores/__tests__/sync.test.ts src/hooks/__tests__/useSyncEvents.peer-errors.test.ts` | *ends when that device is only away*, *gives way to the quiet wait…* |
| `stores/sync.ts`: `setPeers` drops nothing | `npx vitest run src/stores/__tests__/sync.test.ts` | *ends when the device is no longer paired, and only then* |
| `PeerSyncTimes.tsx`: `ago(peer.synced_at)` → `ago(lastSyncActivityAt(peer))` | `npx vitest run src/components/peers` | *says when it last received and when it last sent, each on its own* and two more |
| `PairingDialog.tsx`: `isPairingWindowRejection(message))` → `true \|\| …` | `npx vitest run src/components/dialogs/__tests__/PairingDialog.test.tsx` | *leaves the sync failure of a paired device alone* |
| `session_state_machine.rs`: `pulled: !self.streamed_to_peer` → `pulled: true` | `cargo nextest run -p agaric-sync -E 'test(issue4084_responder_only_device_records_streamed_at)'` | `[true]` against `[false]` |
| `session_state_machine.rs`: `pulled: false` → `pulled: true` | the same with `issue4096_empty_stream_short_circuit_records_streamed_at` | `[true]` against `[false]` |
| `sync_scheduler.rs`: an away failure does not clear the reported texts | the same with `the_report_memory_resets_with_the_streak_4201` | *its failure is news when it is back* |
| `session_supervisor.rs`: no `forget_reported_failures` | the same with `a_cancel_during_the_dial_ends_it_and_books_nothing_5739` | the reported count is not 0 |
| `PairingDialog.tsx`: `sync:paired` does not drop the rejections | `npx vitest run src/components/dialogs/__tests__/PairingDialog.test.tsx` | *host: the refusal of the code not yet typed does not stay as a failed sync* |
| `session_supervisor.rs`: `answer_if_not_found` does not forget | `cargo nextest run -p agaric-sync -E 'test(answer_if_not_found)'` | `answer_if_not_found_makes_the_peers_failure_news_again` |

## The review

An independent review found five things, all fixed: the host's leftover refusal after a pairing (a regression of this branch), the *not found* answer that did not forget, German that took two lines at 360 px once the two times differed (*Erhalten* for *Empfangen*), comments that still named the old reading or counted the places that forget, and a sentence the architecture page had split.

The e2e spec runs on the mock with `list_peer_refs` answered by the spec: a session needs two devices, which neither the mock nor the bridge has. What a session records and reports is pinned in `sync_daemon/tests.rs`. Not checked on real devices.
