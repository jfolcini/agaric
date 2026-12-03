# Session 4635 — the integration tests become their own workspace member

The goal was faster incremental Rust test builds. The app crate's `[dev-dependencies]` held `agaric = { path = ".", features = ["test-util"] }`, so the `agaric_lib` unit-test build depended on the `agaric_lib` lib build, and the two biggest units compiled one after the other. A spike had simulated removing it; this session built the real thing, with the maintainer's approval for a test-only member.

- **`src-tauri/tests` is the new package, `agaric-tests`.** The tests did not move: the directory gained a `Cargo.toml` that declares the three binaries (`app_tests`, `commands`, `command_integration`) as `[[test]]` targets and dev-depends on `agaric` with `test-util`. Keeping the location kept every root AGENTS.md link, the conformance command, the insta snapshot paths and the proptest regression file valid. The app crate sets `autotests = false` so it does not discover those binaries a second time. Moving the tests to a new directory would have broken links in root AGENTS.md, which this session may not edit.
- **What changed because the package root moved.** `CARGO_MANIFEST_DIR` is now `src-tauri/tests`, so the dozen tests that read sibling files gained one `..`, and `fts_app_tests` points `sqlx::migrate!` at `../migrations`. `include_str!` paths are file-relative and did not change. Insta still finds `tests/commands/snapshots/` and proptest still finds `tests/proptest-regressions/`; both were checked by falsification (below).
- **The app crate's own test builds.** Under `--workspace`, cargo unifies `test-util` into `agaric` from the new member, so the lib and its unit tests both build with it, now in parallel. Without the new member (`-p agaric`, `just gen-bindings`, release.sh's upgrade test, CI's `ci-smoke` step), `test-util` is off. The two lib sites gated on `feature = "test-util"` alone (the change-feed emit, the template-seeded `init_pool`) became `any(test, feature = "test-util")`, and `agaric-store/test-util` joined the app's dev-dependencies, so a lib-test build behaves as it did.
- **Benches.** They import `commands::tests::common`, which exists only under `test-util`. Each `[[bench]]` now has `required-features = ["test-util"]`, the weekly lanes pass `--features test-util`, and the documented `cargo bench` commands carry the flag. Without the flag, `--bench X` fails with cargo's "requires the features: `test-util`". Under `--workspace --all-targets` the unified feature satisfies it: all seven benches still compile in clippy and check.
- **Guards and scripts.** `check-snapshot-redaction.mjs` derived roots as `<member>/src` and refused to run on the new member, so it now maps `tests` to its own directory. That replaces the special case it had for `src-tauri/tests`. `test-related-rust.sh` maps `src-tauri/tests/**` to `agaric-tests` (deepest member first) and adds the lib's `upgrade_vault_tests` as a reader of the release vault, which used to fall under `agaric`. `src-tauri/fuzz/Cargo.lock` was refreshed with `cargo metadata` and did not change: path dependencies' dev-dependencies are not in it.
- **Out of scope, noticed.** `agaric-engine` also dev-depends on itself with `test-util`, with the same serialisation inside that crate.

## Measurements

Incremental `cargo test --workspace --no-run -j4`, `SQLX_OFFLINE=true`, after an untimed settle build. Each sample appended a uniquely named `pub fn` and a trap restored the file. n=3 per row, median [min–max], 4-core container. Before is origin/main `d7d48be` (the main checkout) and after is this branch (a separate worktree, its own target dir):

| Edited file | Before | After |
|---|---|---|
| `src/commands/blocks/crud.rs` | 66.2 s [58.0–74.1] | 42.7 s [38.7–44.6] |
| `src/mcp/tools_rw.rs` | 64.7 s [62.8–74.6] | 43.8 s [42.9–46.3] |

The 1-minute load average was 2.2–3.1 before the baseline samples and 3.1–5.1 before the branch samples. Most of that load came from the preceding sample's build. Both rows are about 21–24 s faster, well past the ±5 s noise band, and their ranges do not overlap.

## Suites run

- `cargo nextest list --workspace --run-ignored all`: 8632 tests before and after, and the same set of `binary::test` names. The three binaries moved from `agaric::` to `agaric-tests::` with their counts unchanged (68 / 365 / 1715).
- Full `cargo nextest run --workspace` in two partitions: 4310 + 4303 passed, no retries.
- `cargo test --doc --workspace`; `cargo clippy --workspace --all-targets -- -D warnings`; `SQLX_OFFLINE=true cargo check --workspace --all-targets`; `cargo check -p agaric --all-targets` (no `test-util`, no warnings); `cd src-tauri/fuzz && cargo check`; `cargo machete`.
- `ts_bindings_up_to_date` and `conformance_fixtures_match_backend` pass. The AGENTS.md `CONFORMANCE_UPDATE=1 …` command works verbatim. Its rewrite, after oxfmt, reorders two keys (`expect_empty` / `name`) in two fixtures, a serde key-order artifact independent of this change; it was discarded. `just gen-bindings` leaves `bindings.ts` unchanged.
- release.sh's `cargo nextest run -p agaric --lib … head_boots_the_vault_the_last_release_wrote_6567` passes.
- Falsified: a mutated `snapshot_create_block_response.snap` fails its insta assertion, and no `.snap.new` appears. A garbage line in `tests/proptest-regressions/mirror_convergence.txt` gets proptest's "unparsable line" warning, so the file is still read.
- `prek run` over the changed files, default and manual stages.
