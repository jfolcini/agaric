# Session 4788 — A copyable pairing code for devices without a camera (#7414)

The open question #7414 left: two desktops have no camera, and a typed passphrase names no key, so they could not use the scanned host's address or the internet fallback's relay to pair. The maintainer chose the issue's option of a copyable code holding the QR's own payload, as a follow-up to the relayed-pair PR (#7425).

**What shipped:**

- `PairingInfo` gains `pairing_code`, the exact text the QR encodes (`pairing_qr_payload`), and `src/lib/bindings.ts` is edited by hand to match: the app crate does not build here (no GTK), so CI's `ts_bindings_up_to_date` is what checks the hand edit. The mock's `start_pairing` returns the v1 shape, since it binds no endpoint.
- The host's QR panel has *Copy pairing code*. On the joiner, a value pasted into a word box that starts with `{` goes through the same parser as a scan (`applyPairingCode`, split out of `handleQrScan`), so a v2 code fills the words and hands the host on to `confirm_pairing`. A hint under the word boxes says so.
- Docs: the pairing flow in `docs/features/sync.md`.

**Reds:** `start_pairing_armed_carries_the_published_endpoint_into_the_qr` with `pairing_code: String::new()`; the `PairingQrDisplay` copy test with the passphrase copied instead; the `PairingDialog` paste test and the e2e `a pairing code copied on the host and pasted on the joiner pairs as a scan would` with the `{` branch disabled.

**Ran:** `cargo test -p agaric-sync --lib pairing::`, vitest on `src/components/peers`, `PairingDialog`, `src/lib/i18n` and `src/lib/tauri-mock`, `npm run typecheck`, oxlint and oxfmt, and `e2e/sync-pairing-flows.spec.ts` on the mock.
