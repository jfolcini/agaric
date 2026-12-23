# Session 5001 — six bridge shards, vitest on what it reads, one merge command

The "PR lanes" part of #7646.

**Bridge shards.** `BRIDGE_SHARDS=6` in `scripts/classify-changes.sh`, beside `E2E_SHARDS=3`. With three, a bridge shard finished last in all 47 full runs of 2026-12-22. A pick takes its share of the six, capped by its spec count. The PR's own run takes every lane, so its shard times are in the PR.

**What vitest reads.** The list of outside files that route to vitest came from memory, and #7583 changed `history.rs` with vitest skipped. To find the rest, the tests that touch `fs`, `child_process` or a path outside `src/` ran in a scratch copy whose files had their access time set back; whatever was newer afterwards had been read. That confirmed the five files #7646 is about and added `release.sh`, `bump-version.sh`, `run-mutation.mjs`, `real-backend-specs.sh`, three `scripts/lib/` modules and `sync_cmd_tests.rs`, whose text two waivers in `conformance-coverage.test.ts` cite (the reviewer's one finding). It also showed that no test parses `commands/queries.rs`, `fts/toggle_filter.rs`, `fts/metadata_filter.rs` or `query/engine.rs` any more, so those four left the list.

Left out on purpose: `conformance-coverage.test.ts` scans all of `src-tauri/src` for command signatures (routing it would run vitest on nearly every Rust PR; `main`'s run covers it), and the workflows and `mutants.toml` that two mutation guards read, which `lint` runs those guards over anyway.

**Merge command.** `just merge-ready <pr> --merge` checks and squash-merges the head it checked, or merges nothing and exits 1. The skill's two-step form is gone. One hand merge stays in the skill, the PR that fixes a red `main`, because `--merge` refuses it by design. The Dependabot pitfall used the call to set a headline; it now sets the PR's title first, which a squash of several commits takes.

**Reds.** `npx vitest run src/__tests__/classify-changes.test.ts` before the change: every `bridge_shards: '[1, 2, 3, 4, 5, 6]'` and each new route. Through `falsify`: the old `frontend_re` (12 red), `E2E_SHARDS` in the pick's share (1 red). `node --test scripts/merge-ready.test.mjs`: the new cases before the flag existed; then the exit after "not ready to merge" removed, `-f sha` dropped, and `merged` no longer read, each caught. Against GitHub, `scripts/merge-ready.sh 7633 --merge` (already merged) printed its failing checks and exited 1.

**Edited assertions.** The whole bridge lane is `[1..6]` where it was `[1, 2, 3]`; the Rust-file case names the files a test parses instead of `commands/queries.rs`.

Ran: `classify-changes.test.ts` (226), `merge-ready.test.mjs` (41), shellcheck, the hooks over the changed files.
