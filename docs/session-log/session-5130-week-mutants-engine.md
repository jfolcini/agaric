# Session 5130 — The week's mutants in the engine and store crates

The weekly mutation lanes read a few files only, so the PRs merged since `0d3fd157` were mutated here on the lines they changed: `agaric-engine` and `agaric-store`, without the files #7587 has.

**Result.** 236 mutants: 31 do not compile, 201 are killed, 4 are recorded in `mutation-accepted.tsv` already (two counters and the log line of the attachment sweep, and `Derivation::version`). Of the 201, 23 lived before this PR, all for one reason: the code moved down to `agaric-engine` and its tests stayed in the app crate, which a mutant's own package run does not see.

- `spaces.rs`: launch gives a new vault its spaces once, a loose page goes to the first live one and into its doc, and a seeded space deleted in its doc only is restored there once.
- `handlers/attachments.rs`: the test that keeps a file whose row has not committed yet moves down from the app crate. It now holds a file 59 minutes old too, because `age_past_reap_window` reads the same constant as the sweep and so cannot tell what the constant is.
- `block_ops.rs`: `check_property_write` refuses a reference to another space's block, or one that is no block id.

No product code changed and nothing was added to `mutation-accepted.tsv`.

**The five from the 2026-12-21 weekly run** (`replace / with %` in `reverse/batch.rs`) are gone: ad4ab036 (#7683) wrote the chunk sizes as literals under a `const` assert.

**Red.** The mutation run is the red. In a throwaway worktree, from `src-tauri/`, with the diff of `git diff --relative 0d3fd157256c8074b808636570f333591e179bf7 HEAD -- '*.rs'` in `week.diff`:

```bash
cargo mutants --in-place --no-config --test-tool nextest --profile mutants --in-diff week.diff \
  -p agaric-engine --baseline skip --timeout 300 -f agaric-engine/src/spaces.rs \
  -f agaric-engine/src/block_ops.rs -f agaric-engine/src/materializer/handlers/attachments.rs \
  -- --max-fail=1:immediate
```

On `main` that misses 26; here it misses the three recorded ones. `--max-fail` stops a killed mutant at its first red. With it, read which test failed in each log: every kill here is a panic in the test, none a build failure or a timeout.
