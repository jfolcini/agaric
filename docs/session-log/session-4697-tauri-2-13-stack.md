# Session 4697 — the Tauri stack to 2.13, both halves together

Main's CI went red on `9859c66` (#7323, Dependabot's `tauri-apps` group: `@tauri-apps/api` 2.12.5 → 2.13.0, `@tauri-apps/cli` 2.12.6 → 2.13.0). `validate-all` passed; the two jobs that run after it failed:

- `build`: the Tauri CLI refuses to bundle when the npm package and the Rust crate differ in major.minor (`tauri (v2.12.7) : @tauri-apps/api (v2.13.0)`).
- `android-build`: CLI 2.13.0 generates a Gradle 9.9.2 wrapper, and `scripts/patch-android-build.sh` pinned a checksum only for 9.6.1.

The PR merged with its own CI cancelled, so `e2e-tauri-gate`, which builds through `npm run tauri -- build` and would have failed the same way, never reported. No guard is missing.

Session 4694 reverted the npm half (#7330) to clear main. The maintainer then asked for the upgrade, so this PR moves the whole stack to 2.13: the npm packages back to 2.13.0 and the Rust half with them.

## The Rust half is not a lockfile bump

`cargo update -p tauri --precise 2.13.0` does not resolve on its own: tauri 2.13 (through wry 0.58) is on gtk-rs 0.19, and three of our manifest requirements link the same native libraries at 0.18. They move with it in `src-tauri/Cargo.toml`:

- `rfd` 0.17 → 0.18 (its `gtk3` backend is on `gtk-sys` 0.19),
- `webkit2gtk` 2.0.2 → 3,
- `gtk` 0.18 → 0.19.

The lock then also moves wry 0.57.2 → 0.58.2, tao 0.37.2 → 0.38.0, `tauri-build` / `tauri-codegen` / `tauri-macros` / `tauri-plugin` 2.7 → 2.8, glib / gio / cairo / pango 0.18 → 0.22, soup3 0.9, muda 0.22, tray-icon 0.27. Of the plugins only `tauri-plugin-window-state` had a newer 2.x (2.5.0 → 2.5.1); the others were already on their latest 2.x and match their npm packages. The fuzz lockfile was refreshed with `cargo metadata`; it had lagged at tauri 2.12.6, and now carries the same tauri, wry and tao as the main lockfile.

## Android

A wry or tao bump can change Android start-up, which per-PR CI never runs, so the upstream Android sources were diffed against the old versions:

- tao still installs the `ndk_context` global once, from the same `OnceLock` in `WryActivity.onCreate`, so `agaric-sync/src/android_context.rs`'s premise holds. tao 0.38's other Android changes are about multiple activities: a window claims an activity, and an activity recreated by a configuration change keeps its window.
- wry adds `WryActivity#onWebViewHistoryChanged`, and `dispatch` without an activity runs its closure with a null activity instead of panicking.
- Tauri's `AppPlugin` now enables its Back callback only while the webview can go back or the app listens for `back-button`. `useAndroidBackButton` registers that listener at mount, and `registerListener` re-enables the callback, so every Back still reaches the web layer's back chain and `BackBridge`.

## Advisories

The bump clears two waived advisories: `proc-macro-error` (RUSTSEC-2024-0370) leaves the graph, and glib moves past 0.18 (RUSTSEC-2024-0429). `cargo deny` fails on a waiver that matches nothing, so both waivers are deleted from `deny.toml`, and `scripts/sync-audit-from-deny.mjs` regenerated both `osv-scanner.toml` files.

## Gradle

The Gradle 9.9.2 checksum comes from `services.gradle.org`'s `.sha256` file; the same source gives back the 9.6.1 value that was pinned before.

## Checks

- `SQLX_OFFLINE=true cargo check --workspace --all-targets` and `cargo clippy --workspace --all-targets -- -D warnings` pass. No call site changed.
- `cargo deny check` passes, and `cargo metadata --locked` accepts both lockfiles.
