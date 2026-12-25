# Session 5278 — nextest pin follows install-action

- `cargo-nextest` moves to 0.9.154 with `just pin-bump`: `taiki-e/install-action` 2.91.3 (#7864) ships it, so the weekly `stale-pins` lane calls 0.9.152 behind. The four sha256s match the ones in that action's manifest.
- `pins.mjs` refuses any bump of a URL without `{version}` whose file did not change. The version comparison beside it was always true for Node, Rust and npm, which have no version in `pins.txt`.
- The last review also asked whether Google has the system image `android-37.0` that `setup-android.sh` names. It does; there is none named `android-37`.
