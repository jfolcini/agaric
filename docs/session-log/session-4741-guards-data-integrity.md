# Session 4741 — Data-integrity rules move from prose into checks

Part of #7341: where code can enforce a rule at the point the mistake is made, the code enforces it and the prose goes. This PR covers the migration and materializer rules.

## What changed

- **`blocks` rebuild recipe.** `scripts/check-migrations-rebuild-cascade.mjs` derives the tables a `DROP TABLE blocks` destroys from the `ON DELETE CASCADE` foreign keys in the replayed schema, minus the caches listed in `REBUILT_CACHES`, which re-materialize. It no longer trusts a hand-kept list. The derived list caught two tables the recipe in `src-tauri/migrations/AGENTS.md` lost, `block_properties` and `block_tags`, besides the three the prose already warned about (`attachments`, `page_opens`, `sync_deferred_purges`). The recipe now snapshots and restores all five. `agents_md_table_rebuild_recipe_preserves_authoritative_state_606` in `src-tauri/src/db/tests.rs` seeds rows in each one and asserts that they survive.
- **New migrations recompile.** `src-tauri/build.rs` and new `build.rs` files for `agaric-store` and the `tests` crate print `cargo::rerun-if-changed=migrations`. Before this, `sqlx::migrate!` told cargo only about the files it found, so a new migration left the tests running the old set. The prose telling you to touch a file goes.
- **`dispatch_background` is test-only.** It and `dispatch_background_or_warn` sit behind `#[cfg(any(test, feature = "test-util"))]`. A per-op loop of them over a batch overflowed the bounded queue (#6771), so production code can no longer call them; commits go through `dispatch_commit`. Doc comments that pointed at the old helpers now point at `dispatch_commit`. The materializer `AGENTS.md` section that warned against the loop goes.
- **`migrations-immutable` accepts the branch's own files.** A migration absent at the merge base with `main` has not shipped, so the staged mode now allows editing it. Before, a second commit on the same branch needed `SKIP=migrations-immutable`. `scripts/check-migrations-immutable.test.mjs` pins both arms, and the lint job runs it.
- **Prose trimmed** from `src-tauri/migrations/AGENTS.md`: the append-only paragraph, the STRICT bullet, the table-ownership table, and the guard list. The hooks named there enforce each of them, and their failure messages name the fix. The ownership map's home is `OWNER` in `scripts/check-table-ownership.mjs`.

## Open decision

The DROP empties the caches in `REBUILT_CACHES` until their rebuild tasks run. Whether a future `blocks` rebuild should schedule those rebuilds explicitly is a design call for the maintainer. For now `src-tauri/migrations/AGENTS.md` says the caches are empty until then.

## Checks

- `node --test scripts/check-migrations-immutable.test.mjs`, the cascade guard's self-test (`node scripts/check-migrations-rebuild-cascade.mjs --self-test`), and the `_606` recipe test.
- `cargo clippy --workspace --all-targets -- -D warnings`.
