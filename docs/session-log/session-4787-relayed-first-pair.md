# Session 4787 — A first pair across networks through the internet fallback (#7414)

Set out to let two devices that share no network carrying traffic between them (a phone on mobile data, a guest Wi-Fi that isolates its clients) make their first pair through the internet fallback's relay.

**The premise was half true.** The issue said the scanned candidate never adds the relay. It doesn't need to: `session_supervisor::dial_addr` already names `ctx.relay_url` on every dial, the scanned host's included, and the scanned QR already carries the host's key. So no production Rust changed. What was missing was proof, a way for the dialog to say the fallback would help, and docs that still said a first pair needs one network.

**What shipped:**

- `sync_daemon/tests/relayed_first_pair_7414.rs`: two `SyncService`s bound with the relay against `iroh::test_utils::run_relay_server`, a host QR whose only address is TEST-NET-1, the joiner's `peers_for_change_round` → `try_sync_with_peer`, and both `peer_refs` rows pinned to each other's key after the #855 proof. Red with `with_relay_url` removed from `dial_addr`: `the joiner's dial never reached the host`, the responder never accepts (`cargo test -p agaric-sync --lib relayed_first_pair_7414`).
- The fixture costs a dev-dependency: `iroh` with `test-utils` in `agaric-sync`, which adds the relay server's crates to `Cargo.lock` (dev only; the fuzz lockfile did not move). `SyncService::bind` trusts any relay certificate under `cfg(test)`, because the local relay's is self-signed; `ServiceHarness::with_relay` binds the test side.
- `InternetFallbackOffer`: once the joiner's no-answer hint shows for a scanned host and the fallback is off here, the wait offers to turn it on and says to restart both devices (the daemon reads the setting at launch). It sits outside the hint's `<output>` status region, through `PairingWaitingState`'s new `noAnswerAction`: inside it, Playwright reported the hint intercepting the button's clicks, and a control inside a status region is read out as status. A typed code names no key, so it gets no offer.
- `e2e/sync-pairing-flows.spec.ts` scans a real v2 QR on the mock lane: the code is drawn with the zxing copy `html5-qrcode` ships into a canvas stream that replaces `getUserMedia`. Red with the offer unwired.
- Docs: the `sync.md` pitfall and limits, README, and the *Sync* rows of both comparisons and both matrices.

**Left out:** a copyable pairing code for two desktops without a camera (the issue's open question): a passphrase can't carry a key, and a pasteable v2 payload is a new entry surface that wants the maintainer's call. The `e2e-tauri` two-device lane doesn't cover a relayed pair: `internet_relay_url()` is pinned to n0's production relay and the lane has no network split to model.

**Ran:** the new Rust test (and its red), `cargo clippy -p agaric-sync --all-targets --features test-util -- -D warnings`, vitest for `src/components/peers`, `PairingDialog` and `src/lib/i18n`, `npm run typecheck`, oxlint and oxfmt on the changed files, and the whole of `e2e/sync-pairing-flows.spec.ts` on the mock.
