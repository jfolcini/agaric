# Session 4647 — one lint table, in [workspace.lints]

A follow-up to #7264's reviewer note: `src-tauri/tests/Cargo.toml` copied the app crate's whole `[lints.clippy]` table by hand. That PR's session also noticed that `agaric-engine` dev-depends on itself, the shape #7264 removed from the app, and asked for it to be measured before anything moved.

**Lints.** The app's tables are now `[workspace.lints]`.
- **Inherit (`[lints] workspace = true`):** the app, `agaric-tests` and `agaric-observability`, which held identical copies; and `agaric-core` and `agaric-diagnostics`, whose subsets lacked lints with no hits in them.
- **Keep their own subsets:** `agaric-engine`, `agaric-store` and `agaric-sync`. They lack 22 workspace lints, with 21, 8 and 19 hits respectively. Their comments said they mirrored the app crate; they now say how they differ.
- **The trap:** Cargo does not mix `workspace = true` with a member's own entries, and the app had one, `fuzzing`'s check-cfg. It moved to `build.rs` (`cargo::rustc-check-cfg`); putting it in the workspace table would have declared the cfg for every member.

**The engine's self dev-dependency stays.**
- **Prototype:** `agaric-engine` became `autotests = false`, and its integration tests moved into an `agaric-engine-tests` package, as #7264 did for the app. The same tests were listed.
- **Measured:** an incremental `cargo test --workspace --no-run` after an edit to `reverse/mod.rs` or `dag.rs` landed in the same band as the baseline re-measured at the same load.
- **Why:** `--timings` shows the critical path runs engine lib → sync lib → app lib → the app's command tests. The self-dependency only delays the engine's own unit-test build, which finishes well before the end.
- **Result:** reverted byte for byte.

**Ran:**
- `cargo clippy --workspace --all-targets -D warnings` before and after;
- every rustc unit's lint flags compared against the old tables (only the root's redundant `--warn=unexpected_cfgs`, the lint's default, went away);
- nextest over the workspace in four partitions, and the doc-tests;
- `cargo metadata --locked`; the fuzz lock refreshed and unchanged;
- the pre-commit hooks.

**Shown red:**
- a string slice in the test package and in `agaric-observability` is denied by `-D clippy::string-slice`;
- the `build.rs` check-cfg deleted fails on `unexpected cfg condition name: fuzzing`.
- in review, `dbg!` in `agaric-core` and in `agaric-diagnostics` fails on `clippy::dbg-macro`, which neither crate's old table held.

**Review** (independent) approved with no findings, after clippy over the workspace, the three reds and the hooks at both stages.
