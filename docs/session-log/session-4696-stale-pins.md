# Session 4696 — the weekly stale-pins lane goes green again

The last full weekly run of `scheduled-deep-checks.yml` (47850303478, 2026-12-07) was red in one lane only. `stale-pins` listed three pins behind upstream past their cooldown:

- `tauri-driver` 2.1.0 → 2.2.0,
- `cargo-binstall` 1.27.0 → 1.29.0,
- `node` 24.22.3 → 24.23.0.

Re-running `node scripts/pins.mjs stale` today adds `rust-nightly` (2026-11-10). It crossed its 28-day line on 2026-12-08, so the next weekly run would have been red on it.

## What shipped

All four moved with `just pin-bump`. It recomputed cargo-binstall's two asset sha256s from the new downloads, wrote `.nvmrc` for node, and touched no other file. `nightly-2026-12-09` installs from rustup: rustc 1.102.0-nightly (`3839a756d` 2026-12-08).

## Not changed

The same run's other lanes were green, mutation and fuzz included. The survivor filer reported 403 unique frontend mutants and 13 Rust mutants, and every one of them is on the accepted-equivalent list in `mutation-accepted.tsv` (#5986). The 417 frontend findings it counts include 14 ids reported twice. There was no live survivor to kill, and the fuzz lane filed no finding.

## Checks

The node bump runs in every CI job through `.nvmrc`. `tauri-driver` runs in `e2e-tauri`. `rust-nightly` has one consumer, the fuzz lane, so the branch gets a deep-checks dispatch of `fuzz,stale-pins`.
