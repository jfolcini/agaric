# Session 4869 — serde 1.0.230, off the yanked 1.0.229

A pre-release check for blockers: no open Dependabot, code-scanning or secret alerts; `main` CI and the scheduled lanes green; `npm audit --omit=dev` clean (the dev-only minimatch 10 waivers in `.nsprc` still have no upstream fix and expire 2026-12-31); `cargo deny check` passes. Its one warning: `serde`, `serde_core` and `serde_derive` 1.0.229 are yanked on crates.io, in both `src-tauri/Cargo.lock` and `src-tauri/fuzz/Cargo.lock`.

So both locks move to 1.0.230 (published 2026-12-08, past the 7-day cooldown) with `cargo update -p serde --precise 1.0.230`; nothing else moved. Its `rust-version` is 1.71, far under the pinned toolchain.

**Ran.** `cargo deny check` in `src-tauri/` and `src-tauri/fuzz/`: advisories, bans, licenses, sources ok, no yanked warning. No local build: the box lacks the GTK system deps, so CI is the compile check.
