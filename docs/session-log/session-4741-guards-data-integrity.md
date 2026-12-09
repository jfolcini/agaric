# Session 4741 — Data-integrity rules move from prose into checks

Part of #7341: where code can enforce a rule at the point the mistake is made, the code enforces it and the prose goes. This PR covers the migration and materializer rules.

## What changed

- **`blocks` rebuild recipe.** `scripts/check-migrations-rebuild-cascade.mjs` derives the tables a `DROP TABLE blocks` destroys from the `ON DELETE CASCADE` foreign keys in the replayed schema, minus the caches listed in `REBUILT_CACHES`, which re-materialize. It no longer trusts a hand-kept list. The derived list caught two tables the recipe in `src-tauri/migrations/AGENTS.md` lost, `block_properties` and `block_tags`, besides the three the prose already warned about (`attachments`, `page_opens`, `sync_deferred_purges`). The recipe now snapshots and restores all five. `agents_md_table_rebuild_recipe_preserves_authoritative_state_606` in `src-tauri/src/db/tests.rs` seeds rows in each one and asserts that they survive.
- **New migrations recompile.** `src-tauri/build.rs` and new `build.rs` files for `agaric-store` and the `tests` crate print `cargo::rerun-if-changed=migrations`. Before this, `sqlx::migrate!` told cargo only about the files it found, so a new migration left the tests running the old set. The prose telling you to touch a file goes.
- **`dispatch_background` is test-only.** It sits behind `#[cfg(any(test, feature = "test-util"))]`. A per-op loop of it over a batch overflowed the bounded queue (#6771), so production code can no longer call it; commits go through `dispatch_commit`, whose doc says why a commit's ops go in one call. Its `dispatch_background_or_warn` wrapper had no caller left but its own tests, so it goes with three of them; the fourth, which pins `seq` and `device_id` in the failure warn, now drives `dispatch_commit`, which carries that warn in production. The materializer `AGENTS.md` section that warned against the loop goes.
- **`migrations-immutable` accepts the branch's own files.** A migration absent at the merge base with `main` has not shipped, so the staged mode now allows editing it. Before, a second commit on the same branch needed `SKIP=migrations-immutable`. `scripts/check-migrations-immutable.test.mjs` pins both arms, and the lint job runs it.
- **Prose trimmed** from `src-tauri/migrations/AGENTS.md`: the append-only paragraph, the STRICT bullet, the table-ownership table, and the guard list. The hooks named there enforce each of them, and their failure messages name the fix. The ownership map's home is `OWNER` in `scripts/check-table-ownership.mjs`.

## Open decision

The DROP empties the caches in `REBUILT_CACHES` until their rebuild tasks run. Whether a future `blocks` rebuild should schedule those rebuilds explicitly is a design call for the maintainer. For now `src-tauri/migrations/AGENTS.md` says the caches are empty until then.

## Checks

Run by the reviewer who took the branch over; each mutation was one command with a backup and a trap.

- `node scripts/check-migrations-rebuild-cascade.mjs --self-test`: all pass. Red: `DESTRUCTIVE_ACTIONS` narrowed to `cascade` fails "every destructive foreign key to blocks makes a child" (`set_default`, `tbl_set_null` missing).
- The guard on a real file: `src-tauri/migrations/0999_*.sql` holding the documented recipe minus its `block_tags` lines fails with `block_tags: take a scratch-table snapshot of (block_id, tag_id) before DROP TABLE blocks …`.
- `cargo nextest run -p agaric -E 'test(/_606$/)'`: 4 passed. Red: dropping `INSERT INTO block_tags …` from the executed recipe fails `agents_md_table_rebuild_recipe_preserves_authoritative_state_606` with `[1, 1, 1, 1, 0]` vs `[1, 1, 1, 1, 1]`.
- `build.rs`: with a probe migration added, `cargo check -p agaric-store --tests -v` reports `Dirty agaric-store …: the file agaric-store/../migrations has changed`; with `agaric-store/build.rs` removed, the same step reports `Fresh agaric-store`.
- `node --test scripts/check-migrations-immutable.test.mjs`: 6 pass. Red: dropping the line that narrows staged violations to shipped paths fails the two "this branch added" tests.
- `cargo nextest run -p agaric-engine -E 'test(dispatch_commit_logs_seq)'`: 1 passed. Red: removing `seq` from `dispatch_commit`'s warn fails it with `warn log must include seq=1`.
- `cargo clippy --workspace --all-targets -- -D warnings`: clean.
- `just test-be-related --range origin/main...HEAD`: 8379 passed, 19 skipped.
- `prek run --files` and `prek run --hook-stage manual --files` over the branch's changed files: pass.
- `just e2e-related`: Playwright nothing; the bridge and WebdriverIO lanes are whole-lane (a doc comment in `src-tauri/src/db/command_tx.rs`), so CI's run is their check.
