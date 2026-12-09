# Session 4729 — legacy item IDs out of src-tauri

The maintainer asked for every mention of the pre-GitHub tracking-list IDs (`PEND-37`, `C-2b`, `S-5`, `M-19b`, `NEW-3`, `SQL-A3`, …) to go, except in session logs. This PR covers `src-tauri/`; everything else is the frontend PR, so each runs only its own CI lanes.

## How the inventory was built

- Two regexes over `git grep` of `origin/main`: `[A-Z][A-Z0-9]*(-[A-Z]+)*-[0-9]+[a-z]?` and the letter form `…-[A-Z][0-9]+`. The first alone missed `SQL-A3`, `BE-A10` and `T-B4`.
- Standard ids, test data (`"A-1"`, `"PRE-1"`, `M_BUG46_TAG`, `PEND26N2_R`, `device-Z-3726`) and math (`N-1`, `CAP-1`, `T-10` as today minus ten) stay.
- `src-tauri/migrations/` keeps its mentions: sqlx checksums every applied migration, so editing a comment there fails startup on existing databases.

## What changed

- A tag that only labelled was deleted. An ID that named a concept became a plain name from one shared glossary: "the unpaired-device gate", "the per-peer lock", "the boot-time op-log replay", "the orphan-attachment GC", "the sort-merge rebuild".
- Test functions named after an ID were renamed where nothing outside Rust names them (`replay_is_idempotent_c2b` → `replay_is_idempotent`, `new3_*` → `filter_only_*`). Nothing in workflows, `justfile`, `scripts/` or nextest filters selected them by name, and no insta snapshot derives from them.
- Left for later and listed in the PR body: `perf26_*` (named in `.config/nextest.toml`, which an open PR edits), `hard_delete_block_cascades_to_block_drafts_m93` (named in a TS mock comment), test-case labels such as `b2_*` and `p1_*`, and the file name `reverse_proptest_b1.rs`.

## Checks

- `cargo clippy --workspace --all-targets -- -D warnings` is clean.
- `cargo nextest run --workspace` over every renamed test selects them all and passes.
