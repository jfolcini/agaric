# Session 4742 — Review patterns become lints

Part of #7341: where a linter can catch a mistake, the linter catches it and the prose goes. This PR covers the patterns review kept catching by hand.

## What changed

- **`debug_assert!` is banned in production Rust.** `src-tauri/clippy.toml` lists `debug_assert`, `debug_assert_eq` and `debug_assert_ne` under `disallowed-macros`. The reason says to use `assert!` or `return Err`, or to keep a check measured as hot under `#[expect]` with the measurement. The production sites that remain carry that `#[expect]` (`hash.rs` cites #1600). Test code is exempt at each crate root, beside the existing `too_many_lines` exemption. AGENTS.md patterns 5 (debug_assert), 6 (too_many_lines, which clippy already enforces) and 8 (char boundaries, which `string_slice = "deny"` already enforces) go, and the overflow pattern becomes 5.
- **Command instrumentation names its error level.** `scripts/check-tauri-command-instrumented.mjs` now also fails an `*_inner` whose `#[instrument]` has a bare `err` instead of `err(level = "info")`. The IPC boundary already logs internal failures at ERROR, and a caller's `NotFound` is not a bug. Every run first checks the rule against the inline `SELF_TEST` cases, which cover both arms.
- **Focus rings and touch queries.** `src/lib/__tests__/theme-contrast.test.ts` scans the source for a half-alpha `focus*:ring-ring/NN` and for `[@media(pointer:coarse)]`, the two forms AGENTS.md forbids. The AGENTS.md line keeps the rule and drops the reasons, which the failure messages now give.
- **Storage spies.** `.oxlintrc.json` forbids `Storage.prototype` in tests with `no-restricted-properties`. The message names the instance spy and the jsdom exception (#4891). The `src/__tests__/AGENTS.md` paragraph shrinks to the restore rule the lint cannot see. The "no vitest globals" line goes: `vitest.config.ts` does not enable them, so a test that skips the import fails on an undefined `describe`.
- **Bench probes parse exports through `parse_markdown_file`** instead of counting `- ` prefixes, so an export format change no longer breaks the SLO lane a week later. The `benches/AGENTS.md` clause about it goes.
- **`src-tauri/src/commands/AGENTS.md`** drops what the compiler, `clippy.toml`, the instrumentation check and the bulk-equivalence hook enforce, and keeps the recipe steps they cannot.
- `Cargo.toml` and crate-root comments stop citing AGENTS.md pattern numbers. `bindings.ts` is regenerated for a reworded `Base64Bytes` doc comment.

## Checks

- `cargo clippy --workspace --all-targets -- -D warnings`.
- `node scripts/check-tauri-command-instrumented.mjs` (self-test included), `npx vitest run src/lib/__tests__/theme-contrast.test.ts`, and `npx oxlint` on the test tree.
- `cd src-tauri && cargo test --lib -- specta_tests --ignored` regenerated `bindings.ts`.
