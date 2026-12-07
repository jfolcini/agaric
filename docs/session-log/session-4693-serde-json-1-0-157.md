# Session 4693 — serde_json 1.0.157 clears the two advisories that reddened main

After session 4692's PR (#7321) merged, main's CI was red. It was already red on the commit before it (`c140f2f12`). Both runs failed `validate / lint` on the `cargo deny` hook, with two vulnerability advisories published on 2026-12-06 against `serde_json` 1.0.154: RUSTSEC-2026-0649 (deserializing a `RawValue` from a `Map` skips JSON validation) and RUSTSEC-2026-0650 (a crafted `RawValue` input bypasses the nesting limit). Both are patched in 1.0.157, released 2026-12-07.

## What shipped

`serde_json` 1.0.154 → 1.0.157 in `src-tauri/Cargo.lock` and `src-tauri/fuzz/Cargo.lock`. Nothing else changed.

`cargo update -p serde_json --precise 1.0.157` also moved two unrelated edges:
- `cssparser-macros` (`syn >=2, <4`) went from syn 3 to syn 2, in both lockfiles;
- `data-encoding-macro-internal` (`syn >=1, <4`) went from syn 3 to syn 1, in the fuzz lockfile.

Those edges are put back as `main` had them, so each lockfile differs from `main` only in serde_json's version and checksum. `cargo metadata --locked` accepts both.

No waiver was needed. Agaric does not use `RawValue`.

## Checks

- `cargo deny check`: advisories, bans, licenses and sources are all ok. Against `main`'s `Cargo.lock` it fails on exactly RUSTSEC-2026-0649 and -0650.
- The pre-push verify runs the full nextest suite for a `Cargo.lock` change.
