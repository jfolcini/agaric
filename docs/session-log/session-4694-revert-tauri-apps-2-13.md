# Session 4694 — revert the npm half of the Tauri 2.13 bump that reddened main

Main's CI went red on `9859c66` (#7323, Dependabot's `tauri-apps` group: `@tauri-apps/api` 2.12.5 → 2.13.0, `@tauri-apps/cli` 2.12.6 → 2.13.0). `validate-all` passed; the two jobs that run after it failed:

- `build`: the Tauri CLI refuses to bundle when the npm package and the Rust crate differ in major.minor (`tauri (v2.12.7) : @tauri-apps/api (v2.13.0)`).
- `android-build`: CLI 2.13.0 generates a Gradle 9.9.2 wrapper, and `scripts/patch-android-build.sh` pins a checksum only for 9.6.1.

The PR merged with its own CI cancelled, so `e2e-tauri-gate`, which builds through `npm run tauri -- build` and would have failed the same way, never reported. No guard is missing.

## Decision

Revert the npm half rather than move the Rust half forward. The Tauri stack moves in one commit (AGENTS.md § Coupled Dependency Updates), and the Rust half is not a lockfile bump: `cargo update -p tauri --precise 2.13.0` cannot resolve until three manifest requirements move with it, because tauri 2.13 is on gtk-rs 0.19:

- `rfd` 0.17 → 0.18,
- `webkit2gtk` 2.0.2 → 3,
- `gtk` 0.18 → 0.19.

With those it resolves, and it also moves `wry` 0.57.2 → 0.58.2 and `tao` 0.37.2 → 0.38.0. A `wry` or `tao` bump needs its Android changes read and the APK launched before it merges, which this session cannot do. That bump, plus the Gradle 9.9.2 checksum, is #7329, for a session that can launch the APK.

## What shipped

`package.json` and `package-lock.json` as they were before #7323: `@tauri-apps/api` 2.12.5, `@tauri-apps/cli` 2.12.6. `npx tauri info` lists tauri 2.12.7 against `@tauri-apps/api` 2.12.5.

## Checks

CI's `build` and `android-build` jobs are the check; the change is a lockfile revert with no code.
