# Session 4792 — Dependency and pins sweep past the 7-day cooldown

Set out to do what Dependabot would, a day before its Monday run: every npm, cargo, action and `pins.txt` update whose release is at least seven days old, plus any vulnerability fix that would red CI.

- No vulnerability fix was needed. The one open Dependabot alert (css-what, GHSA-4x64-245j-54h4) is already waived in `.nsprc`; its consumers cheerio-select 2.1.0 and css-select 5 still declare css-what ^6.
- npm: `npm install` of the eligible direct versions; `.npmrc`'s `min-release-age=7` keeps re-resolved transitives inside the cooldown. mermaid 12 and d3-selection 3.0.1 stay held per `dependabot.yml`.
- cargo has no release-age gate. The refresh was a full `cargo update`, then each crate whose new version is younger than seven days (by the sparse index's `pubtime`) moved back with `cargo update -p name@new --precise` to the newest older release, repeated until none was left. serde 1.0.229 is yanked and 1.0.230 is five days old, so the lock keeps 1.0.229 by restoring its three entries by hand.
- rustls stays on 0.23.46: 0.23.48 deprecates `rustls::crypto::ring::default_provider`, which `wire_sync_daemon` installs, and clippy's `-D warnings` reds on it. Moving the app to another provider is a maintainer call, not part of a sweep. The first local clippy run reported clean without having rechecked `agaric`; CI's lint job caught it.
- qrcode 0.15 went back to 0.14: its pairing SVG no longer decodes as a QR code (`NotFoundException` in `sync-two-device`, no "QR code scanned" toast in `sync-qr-scan`), which only the real-binary lane shows. libsqlite3-sys is held at 0.39.1, because 0.40 swaps the bundled SQLite and `editor-durability`'s tag colour after a restart went red in the same run. Holding it keeps the engine change out of a sweep, but nothing proved 0.40 was the cause.
- notify-rust stays on 4.18.2 in both lockfiles: 4.19 moves to zbus 6 while the Tauri stack is on zbus 5, so the Linux build would carry two zbus lines (reviewer note).
- The refresh cleared quick-xml 0.39, so the RUSTSEC-2026-0194/0195 waivers left `deny.toml` (and the generated `osv-scanner.toml` files); the fuzz lockfile took wayland-scanner 0.31.11 by `--precise` to drop it there too.
- `pins.mjs stale` cannot read GitHub releases without a token here; the `stale-pins` lane dispatched alone gave the list. uv 0.13.13 is the newest past the cooldown (sha256s checked against upstream's `.sha256` files). minisign 2.0.0 is technically eight days old but a major with a fix release (2.0.1) three days later, so it waits for 2.0.1.
- Action release dates came from each tag's commit date via `git ls-remote` and a shallow fetch.

Ran: `npm run typecheck`, `npx knip`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo deny check`, agaric-sync's pairing and QR tests under nextest, and the pre-push verify.
