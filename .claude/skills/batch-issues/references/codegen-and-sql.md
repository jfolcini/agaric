# Codegen and SQL regeneration

Run after the matching Rust change and before committing.

## sqlx `.sqlx/` cache

Any `query!` / `query_as!` / `query_scalar!` change, including a column-type override: `just gen-sqlx` (why not bare `cargo sqlx prepare`: the recipe's comment in `justfile`), then stage `src-tauri/.sqlx`, the only cache (every member and the fuzz workspace resolve from the workspace root's). A `FromRow` field change needs no regen. The regen needs a `dev.db` that matches the branch (`pitfalls.md`).

Only pre-push Phase E and CI's `prepare --check` in `lint` catch a wrong-scope prune.

A regen that leaves entries missing (the check names each) was a wipe: restore `src-tauri/.sqlx` from `HEAD` and re-run `just gen-sqlx` with nothing else building.

To share SQL between `query!` sites, keep each macro's literal and add a test asserting the copies agree. Converting to runtime `sqlx::query` to share a `const` trades a compile-time check for a dynamic-SQL baseline entry.

## specta bindings

`just gen-bindings` (when, in `AGENTS.md` § TypeScript Bindings) exceeds the 10-minute foreground limit: run it as a background task. When it changes code your branch did not touch, two PRs crossed on `main` and `ts_bindings_up_to_date` is red there: land the regeneration once, in its own PR, not on every branch.

## Migrations

Rules and the rebuild recipe: `src-tauri/migrations/AGENTS.md`. Before a column-type migration, read the coupled-column pitfall in `pitfalls.md`.
