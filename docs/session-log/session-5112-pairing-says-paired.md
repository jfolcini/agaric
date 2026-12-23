# Session 5112 — The pairing dialog hears that a pairing completed

Two review notes on #7574, both true on `main`: pairing again with a listed, healthy device ended in *No response from the other device*, and a listed device without a key that bound one in the background was announced as the device just paired.

The dialog guessed from the peer rows before and after. A healthy pair's row does not change, and another device's row can, so no reading of the rows is right. The backend knows both answers: the point where it closes the pairing window is the point where the pairing the window was opened for completed.

**What shipped.** `sync_daemon::complete_pairing` clears the marker and emits one app event, `SyncEvent::Paired` (`sync:paired`), from both roles. The dialog listens for it and drops its peer poll, its baseline and `pairingEvidence`. It is an app event like `ImportedBeforeFailing` from #7574, not a sync message.

**Decisions.**
- Not a field on `SyncEvent::Complete`: that goes out before the key is bound and the name recorded, and with a peer too old to send `admitted_by_proof` the answer is only known after the bind.
- The responder announces last in `record_settled_peer`, so the row the dialog re-reads has its name.
- The dialog checks its armed ref, not the phase on screen, because the event can beat `confirm_pairing`'s own reply.

**Known limit.** With a peer too old to send `admitted_by_proof`, the dialling device cannot tell a healthy re-pair from a normal sync and still times out. `docs/features/sync.md` says so. With such a peer the bind stands in for the word, as on `main`, so a listed device without a key that syncs while the window is open for another is still taken for the paired one.

**Traps.** The mock's `confirm_pairing` used to reveal a peer on the third `list_peer_refs` read; it now answers after two seconds and emits the event, so a spec that needs the wait pauses the clock before *Pair* and resumes it after `runFor`, or the toast never draws. A spec that counted those reads (`sync-events.spec.ts`) broke and was caught in review; it uses `pairOnePeer` now.

**Reds.**
- `cargo nextest run -p agaric-sync -E 'test(pairing_admission)'` with the variant but no emission: `a_pairing_completes_and_says_so_on_both_devices` and `a_peer_that_predates_the_word_pairs_as_before` fail on the missing announcement.
- `npx vitest run src/components/dialogs/__tests__/PairingDialog.test.tsx -t 'the paired event'` with `main`'s `PairingDialog.tsx`: all six fail; the two "getting its key in the background" tests fail because the success toast was shown.
- `just falsify` on the listener: without the armed guard, the disarm, the reset or the reload, one or two of those tests fail each time.
- `cargo mutants --in-diff` over the `agaric-sync` changes (`--no-config --test-tool nextest`, since the config leaves `sync_daemon` out): 6 mutants, 6 caught.

**Suites run.** `nextest -p agaric-sync`, workspace clippy, `npm run typecheck`, oxlint, the pairing, device-list, mock and `src/__tests__` vitest files, and the eight Playwright specs that pair on the mock. The new case in `e2e-tauri/sync-two-device.e2e.ts` runs only in CI: this box has no `tauri-driver`.

**Review.** Five findings, all taken: the spec above; nothing pinned `by_proof` on the answering side (`answering_a_paired_device_leaves_another_devices_window_open`, red with `if authenticated`); the event beating `confirm_pairing`'s reply left the closed dialog announcing the wait (now an early return, red without it); the old-peer limit above was not written down; and two stale descriptions of the mock's counted reads.
