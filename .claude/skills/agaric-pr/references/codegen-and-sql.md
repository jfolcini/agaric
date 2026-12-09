# Codegen and SQL regeneration

Run after the matching Rust change and before committing.

## sqlx `.sqlx/` cache

Any `query!` / `query_as!` / `query_scalar!` change, including a column-type override: `just gen-sqlx` (why not bare `cargo sqlx prepare`: the recipe's comment in `justfile`), then stage `src-tauri/.sqlx`, the only cache (every member and the fuzz workspace resolve from the workspace root's). A `FromRow` field change needs no regen. The regen needs a `dev.db` that matches the branch (`pitfalls.md`).

To share SQL between `query!` sites, keep each macro's literal and add a test asserting the copies agree. Converting to runtime `sqlx::query` to share a `const` trades a compile-time check for a dynamic-SQL baseline entry.

## specta bindings

`just gen-bindings` (after a change to a command's signature, its argument or return types, the command list, or a doc comment on any of them; `ts_bindings_up_to_date` fails on drift) exceeds the 10-minute foreground limit: run it as a background task. When it changes code your branch did not touch, two PRs crossed on `main` and `ts_bindings_up_to_date` is red there: land the regeneration once, in its own PR, not on every branch.

## Migrations

Rules and the rebuild recipe: `src-tauri/migrations/AGENTS.md`. Before a column-type migration, read the coupled-column pitfall in `pitfalls.md`.
