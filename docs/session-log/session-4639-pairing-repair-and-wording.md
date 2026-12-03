# Session 4639 — pairing: re-pairing closes the dialog; the wait says what to try

The user cleared the app's storage on their phone and re-paired it with the desktop, through a phone VPN that drops LAN traffic and a desktop firewall that drops unsolicited UDP. What worked was scanning the phone's code from the desktop. Four things in the dialog made it harder than it had to be.

**Re-pairing never closed the dialog.** The desktop still held the phone's row, so when the pairing completed, no new peer appeared and the joiner kept waiting. The dialog now snapshots each known peer's pinned endpoint when the window opens, and a row whose endpoint goes from unset to set counts as paired, on both sides. A row pinned before the window does not.

**A stale code waited out the whole five minutes.** When the scanned host refuses the dial with "peer not paired with this device", its window is closed, so the joiner now stops and asks for a new code. The refusal counts only from the device whose code was scanned: the store keeps the id of the device an error came from, because already-paired third devices give the same answer during every window (#3504). `check-pairing-rejection-contract.mjs` now requires the dialog to read both rejection constants.

**Silence gave no advice.** A joiner whose dial nobody answers sees, after twice the backend's dial budget, what to try: a VPN or firewall on either side, and swapping roles (cancel, then show this device's code instead). For a scanned code it also names the address being dialled and the UDP port to allow. The hint is a status region mounted for the whole wait, so screen readers announce it when it fills.

**Copy.** The waiting text no longer repeats its title, and the timeout names VPN, firewall and guest network and the role swap. All in five languages; the review fixed three German and French strings that pointed at the wrong device.

**Not covered end to end:** the mock never binds an existing row's endpoint and the fake camera shows no QR, so the re-pair and the scoped refusal are unit-tested only. A pair from before migration 0107, with no pinned key, that gets its first key during an open window shows "paired"; the backend closes that window on the bind anyway.

**Ran:**
- vitest on the dialog, waiting-state, sync store, `useSyncEvents` and i18n suites; `npm run typecheck`, oxlint, oxfmt; the contract guard;
- `just check-fe`, once, before the review's edits;
- the three pairing specs and the other 13 mock specs `just e2e-related` selects.

Falsified, each red on its predicted assertion: dropping the scanned-host check, the unset-to-set success, counting already-pinned rows, `setWaiting` keeping the error's device, the hint threshold, keeping the scan after a refusal, the guard with the literal re-inlined, the e2e hint never rendering, and the status region rendered only once filled.
