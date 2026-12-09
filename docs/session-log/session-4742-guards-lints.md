# Session 4742 — Review patterns become lints

Part of #7341: where a linter can catch a mistake, the linter catches it and the prose goes. This PR covers the patterns review kept catching by hand.

## What changed

- **`debug_assert!` is banned in production Rust.** `src-tauri/clippy.toml` lists `debug_assert`, `debug_assert_eq` and `debug_assert_ne` under `disallowed-macros`. The reason says to use `assert!` or `return Err`, or to keep a check measured as hot under `#[expect]` with the measurement. Three production sites keep it under `#[expect]` with their argument: the `compute_op_hash` NUL checks (a pure hash must not abort; peers are gated in `dag.rs`), the per-op whole-`op_log` scan in `apply/kernel.rs`, and the FTS row count over an UNINDEXED column. The `CommandTx` Drop guard had no such argument and is now `assert!` in every build. Test code is exempt at each crate root, beside the existing `too_many_lines` exemption. AGENTS.md patterns 5 (debug_assert), 6 (too_many_lines, which clippy already enforces) and 8 (char boundaries, which `string_slice = "deny"` already enforces) go, and the overflow pattern becomes 5.
- **Command instrumentation names its error level.** `scripts/check-tauri-command-instrumented.mjs` now also fails an `*_inner` whose `#[instrument]` has a bare `err` instead of `err(level = "info")`. The IPC boundary already logs internal failures at ERROR, and a caller's `NotFound` is not a bug. Every run first checks the rule against the inline `SELF_TEST` cases, which cover both arms.
- **Focus rings and touch queries.** `src/lib/__tests__/theme-contrast.test.ts` scans the source for a half-alpha `focus*:ring-ring/NN` and for `[@media(pointer:coarse)]`, the two forms AGENTS.md forbids. The AGENTS.md line keeps the rule and drops the reasons, which the failure messages now give.
- **Storage spies.** `.oxlintrc.json` forbids `Storage.prototype` in tests with `no-restricted-properties`. The message names the instance spy and the jsdom exception (#4891). The `src/__tests__/AGENTS.md` paragraph shrinks to the restore rule the lint cannot see. The "no vitest globals" line goes: `vitest.config.ts` does not enable them, so a test that skips the import fails on an undefined `describe`.
- **Bench probes parse exports through `parse_markdown_file`** instead of counting `- ` prefixes, so an export format change no longer breaks the SLO lane a week later. The `benches/AGENTS.md` clause about it goes.
- **`src-tauri/src/commands/AGENTS.md`** drops what the compiler, `clippy.toml`, the sanitize and instrumentation checks, `ts_bindings_up_to_date` and the bulk-equivalence hook enforce, and keeps the rules they cannot (`CommandTx` for multi-row writes among them).
- `Cargo.toml` and crate-root comments stop citing AGENTS.md pattern numbers. `bindings.ts` is regenerated for a reworded `Base64Bytes` doc comment.

## Checks

- `cargo clippy --workspace --all-targets -- -D warnings`: clean. Red when the `CommandTx` Drop `assert!` is put back to `debug_assert!`: `use of a disallowed macro std::debug_assert` at `command_tx.rs`, with the clippy.toml reason as the note.
- `node scripts/check-tauri-command-instrumented.mjs`: clean. Red on `property_unfit.rs:333` with its `err(level = "info")` turned into a bare `err`; red in the self-test (fixture `c_inner`) with the comparison changed to flag only a bare `err`.
- `npx vitest run src/lib/__tests__/theme-contrast.test.ts`: both banned-class cases red, naming `src/components/ui/button.tsx`, with `focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-11` appended to that file.
- `npx oxlint` on `guarded-storage.test.ts` with `vi.spyOn(Storage.prototype, 'setItem')` appended: `no-restricted-properties` red with the instance-spy message. No jsdom-pinned file spies the prototype today.
- `cargo fmt --all --check`; `just check-fe` (typecheck, oxlint); the manual-stage hooks over the branch's files; vitest on `theme-contrast`, `guarded-storage` and `safe-persist-storage` (1128 passed); nextest on the `command_tx`, hash and FTS tests (62 passed). `just test-be-related --range origin/main...HEAD` selected the whole workspace and was stopped by a timeout after 6561 of 8671 passed with none failed; CI runs the rest.
- `scheduled-deep-checks.yml` `lanes=bench-smoke` on the branch, for the bench probe changes.
