# Session 4577 — sync across two networks through the internet fallback works

#6519 asked whether two paired devices on different networks sync with the opt-in internet fallback on at both ends, and made a session log holding four observations its exit criterion. The maintainer answered it from daily use; no hardware run was repeated here.

**The four observations** (maintainer, desktop and phone, fallback on at both ends):

1. A session completes with the two devices on different networks.
2. It syncs as it does on one network, with no noticeable delay after launch.
3. It still syncs after the desktop sleeps and wakes.
4. A laptop that changes network syncs without a restart: the endpoint has rebound on a network change since #6526, and iroh's QUIC carries the path change.

**Docs.** Every "untried" / "unobserved" claim about the two-network case is replaced with that result: `docs/features/sync.md` (the fallback bullet, the verified block, the same-network pitfall), `docs/FEATURE-MAP.md`, `docs/architecture/sync-and-network.md`, both matrices, both comparisons and the README. The new line is the issue's: pair on one network once, then sync from anywhere while both apps are open, opt-in, through a relay n0 runs. The limits go with it in each summary row and limits list: both apps open, since Android syncs only in the foreground, and, in the README and the Obsidian comparison (whose other column has both), not a hosted service with history or selective sync. Scores and statuses are unchanged (*Done (one network)* becomes *Done*, which the scorecard counts the same); the Obsidian *Reach* row stays *Partial*, since a first pair still needs one network. The store listings, `PRIVACY.md` and `docs/ARCHITECTURE.md` describe the default posture and stay as written.

**The daemon test (item 3) already existed.** The brief said every daemon test ran with `relay_url: None`; `absent_paired_peer_is_dialled_through_the_relay_only_when_the_fallback_is_on` (`sync_daemon/tests.rs`) already resolves a previously synced peer mDNS does not see through `resolve_peer_address` → `build_fallback_peer` and dials it with `dial_addr`, both arms. No new test was written; the existing one was shown red per arm instead, each as one restoring shell command (the reviewer re-ran the first two):

- `dial_addr` names no relay even with the fallback on (`ctx.relay_url.filter(|_| false)`): red at the fallback arm's relay assertion, `[]` against the pinned n0 relay.
- `dial_addr` names the pinned relay with the fallback off (`ctx.relay_url.or(Some(&pinned))`): red at the LAN-only arm, one relay URL where none is expected.
- `resolve_peer_address` stops falling back to the stored address (`last_address.filter(|_| false)`): red at the test's `expect`, "a paired peer with a cached key and address resolves without mDNS".

The test pins `dial_addr`, not `run_resync_round`'s own `relay` flag: the reviewer set it to `false` and all 328 `sync_daemon::` tests passed. That flag decides only whether a bound peer with no stored address resolves (#6764); a peer with one, this issue's case, resolves either way, so no round-level test was added and `docs/architecture/sync-and-network.md` now says which part is pinned.

**The setting (item 4).** *Local network, with an internet fallback* and its description already say it is off unless turned on, that n0 (the makers of iroh) runs the server, and that it covers a paired device away from this network as well as a VPN, in all five locales. `SECURITY.md` names the n0 relay as its one opt-in exception. Nothing changed.

Ran: `cargo test -p agaric-sync --lib absent_paired_peer_is_dialled_through_the_relay` green, then once per mutation above; the pre-commit hooks over the changed files and the manual-stage hooks for them; `just e2e-related --range origin/main...HEAD`. The diff has no `.rs` or i18n change, so `just check-be`, clippy and `just check-fe` were not run.
