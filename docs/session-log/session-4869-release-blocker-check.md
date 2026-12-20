# Session 4869 — serde 1.0.230, off the yanked 1.0.229

A pre-release check for blockers: no open Dependabot or code-scanning alerts; `main` CI and the scheduled lanes green; `npm audit --omit=dev` clean (the dev-only minimatch 10 waivers in `.nsprc` still have no upstream fix and expire 2026-12-31); `cargo deny check` passes. Its warnings: `serde`, `serde_core` and `serde_derive` 1.0.229 are yanked on crates.io, in both `src-tauri/Cargo.lock` and `src-tauri/fuzz/Cargo.lock`, and the fuzz lock alone also holds the yanked `pin-project-lite` 0.2.17.

Both locks move serde to 1.0.230 (published 2026-12-08, past the 7-day cooldown), and the fuzz lock takes the app lock's `pin-project-lite` 0.2.19. Trap: `cargo update -p serde --precise` also re-resolved `cssparser-macros` and `data-encoding-macro-internal`, whose `syn` requirement is a range (`>=2, <4`, `>=1, <4`), onto other `syn` majors. Those edges were put back, so the diff is the version and checksum lines of the bumped crates only.

**Ran.** `cargo metadata --locked` in `src-tauri/` and `src-tauri/fuzz/`: both locks resolve unchanged. `cargo deny check`: no yanked warning in either. No local build: the box lacks the GTK system deps, so CI is the compile check.
