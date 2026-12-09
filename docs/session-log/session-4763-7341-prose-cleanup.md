# Session 4763 — The last of #7341's prose cleanup

Closes #7341 with its cleanup box and the Phase F ordering note from #7338.

## What changed

- **Phase F builds `agaric-mcp` before its smoke.** `scripts/verify-ci-equivalent.sh` ran the `stub_binary_` smoke first and the release build (`prepare-external-bins.mjs`) after, so in a tree with no `agaric-mcp` yet every smoke test failed with "run `cargo build --bin agaric-mcp` before this test". The release build now goes first, and the smoke finds `target/release/agaric-mcp`.
- **The dev.db recipe in `agaric-pr/references/pitfalls.md`** is replaced by a pointer to the pre-push preflight (`scripts/lib/devdb-migration-gap.mjs`). The preflight tells whether `dev.db` is behind, ahead or drifted, and prints the fix for that case. The hand recipe gave a single fix for all three.
- Already done on `main`, so not repeated here: the serde-phases reason in `commands/AGENTS.md` and the `Base64Bytes` doc comment (#7385), the stale TOML line in pitfalls (#7347), and the append-only, STRICT and table-ownership pointers in `migrations/AGENTS.md` (#7382). The test-coverage line there stays, because `migration-test-coverage` runs only in the manual stage.

## Checks

- Red before the fix: in this container, with neither `target/debug/agaric-mcp` nor `target/release/agaric-mcp` present, the Phase F smoke command (`cargo nextest run --lib --features ci-smoke --profile ci -E 'test(stub_binary_)'`) failed every `stub_binary_` test with "run `cargo build --bin agaric-mcp` before this test".
- Green in the new order: `node scripts/prepare-external-bins.mjs`, then the same smoke command.
- `bash -n scripts/verify-ci-equivalent.sh`.
