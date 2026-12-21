# Session 4887 — Fold the open Dependabot PRs into one sweep

Six Dependabot PRs were open (#7541 tokio, #7547 rustls, #7551 iroh, #7552 npm minor-and-patch, #7554 fuzz lock, #7555 cargo minor-and-patch). This PR replaces them, one commit per ecosystem, under the 7-day cooldown (cutoff 2026-12-14 22:00 UTC).

- cargo: a full `cargo update`, then every crate whose new version was published after the cutoff (sparse index `pubtime`) pinned back with `--precise` to its newest older release. Dependabot's own groups would have taken tokio 1.55.0, rmcp 3.16.0, notify-rust 4.19 and loro 1.21.2, all inside the cooldown. iroh, iroh-base and iroh-dns move to `=1.7.0` together (released 2026-12-10); iroh 1.7 pulls the RustCrypto 0.6/0.10 line (aes-gcm 0.11, ml-kem), and keccak is held at 0.2.3 for the cooldown. Holds kept: rustls 0.23.46 (0.23.48+ deprecates the ring provider `wire_sync_daemon` installs, the maintainer's call), notify-rust 4.18.2 (4.19 pulls zbus 6), libsqlite3-sys 0.39 (a bare `cargo update` lifted it to 0.40). The fuzz lock follows through `cargo metadata`, with cipher held at 0.5.2.
- npm: #7552's eight updates as Dependabot resolved them; all are past the cooldown. Its `lint` red was oxlint 1.98 on `main`, fixed separately in #7556.

Checked: `cargo metadata --locked` on both workspaces, the cooldown script over both lock diffs (no version newer than the cutoff left). No local build: the box has 4 cores and no warm target, so CI is the build and test gate.
