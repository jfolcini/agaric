# Session 4779 — Bump block-buffer past GHSA-qwgh-2vcv-g2f7

OpenSSF Scorecard's Vulnerabilities check (9/10, run of 2026-12-07) flagged GHSA-qwgh-2vcv-g2f7: `block-buffer` 0.12.0 can panic and corrupt its inline buffer position; fixed in 0.12.1. It enters through `digest` 0.11 under iroh's `ed25519-dalek`/`curve25519-dalek`. The advisory is filed under the package name `block_buffer` (underscore), which is likely why Dependabot never raised an alert for the `block-buffer` crate; no `deny.toml` waiver existed.

Shipped: `cargo update -p block-buffer@0.12.0 --precise 0.12.1` in `src-tauri/Cargo.lock` and `src-tauri/fuzz/Cargo.lock`; nothing else moved. Ran: `cargo check --locked -p ed25519-dalek@3.0.0` and `cargo metadata --locked` in the fuzz workspace. No test: a lockfile-only patch bump with no code change.
