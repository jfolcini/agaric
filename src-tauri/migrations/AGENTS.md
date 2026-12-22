# `src-tauri/migrations/` — SQLite schema migrations

## Numbering

Parallel branches take the same next number: the one that merges second renumbers its file, its test and every reference to it.

## New tables

- Indexes ship in the same migration as their table, so there is no unindexed window.
- Every FK names its `ON DELETE` explicitly (`REFERENCES blocks(id) ON DELETE CASCADE` is the usual shape). Cascade rules are part of the data model; changing one is a breaking change.

## Timestamps

New timestamp columns are `<col>_ms INTEGER NOT NULL CHECK (<col>_ms >= 0)` (#109): integer range scans need no `strftime` and have no `Z` vs `+00:00` collation hazard. Write them with `crate::db::now_ms()`, never an open-coded `chrono::Utc::now().timestamp_millis()`; `crate::now_rfc3339()` is for logs and display only.

- A column paired with an existing unsuffixed one stays unsuffixed (`peer_refs.streamed_at` beside `synced_at`, 0111), since suffixing one half implies the encodings differ.
- Calendar dates stay TEXT `YYYY-MM-DD` (#588): `blocks.due_date`, `blocks.scheduled_date`, `block_properties.value_date`. Epoch-ms would invent a time and timezone, and the text form sorts for the agenda's `BETWEEN` queries.

## Never write `op_log` from a migration

Backfilled rows would inject synthetic ops into the user's history. Backfill through normal command paths or a one-time materializer task after the schema lands.

## Table rebuilds

When `ALTER TABLE` cannot express a change, create `_new_<table>` (prefix, not the legacy `<table>_new`), copy, `DROP` the old table, `RENAME`.

### `DROP TABLE` cascades immediately (#606)

With `foreign_keys = ON`, `DROP TABLE <parent>` deletes every row of every `ON DELETE CASCADE` child at once. The migration transaction does not protect them, and `PRAGMA foreign_keys = OFF` is a no-op inside a transaction. Also:

- A `NO ACTION` or `RESTRICT` child with referencing rows makes the DROP abort with `FOREIGN KEY constraint failed`.
- The `_new_<table>` DDL must point self-FKs at `_new_<table>` (0085: `parent_id TEXT REFERENCES _new_blocks(id)`) or the DROP aborts the same way; the `RENAME` rewrites them back.

The DROP empties the derived caches in `REBUILT_CACHES` (`scripts/check-migrations-rebuild-cascade.mjs`) until their rebuild tasks run.
A migration that rebuilds `blocks` ends with `DELETE FROM app_settings WHERE key LIKE 'derivation.%';`: boot reruns only the caches whose derivation record is missing or old (`agaric-store/src/derivations.rs`), so without it they stay empty.

0085's header calls its pure `INSERT … SELECT` rebuild safe; it is not, so do not copy it. 0089's header says `block_properties`, `block_tags` and `attachments` re-materialize at the next boot through `recover_derived_state_from_op_log`. Only Agaric 0.5.0 had that step. No later build refills a table a migration emptied, so `init_pools` refuses a vault below 0089 (`OLDEST_UPGRADABLE_SCHEMA`, `src/db/pool.rs`), and a new migration never relies on boot to restore rows. A rebuild of a table with inbound CASCADE FKs snapshots each authoritative child before the DROP and restores it after the RENAME. For `blocks`, copy this recipe in full (`CREATE TEMP TABLE … AS SELECT` carries no types, so STRICT does not apply):

```sql
-- Must be the migration's first statement. This defers FK violation
-- checks only; CASCADE and SET NULL actions still fire immediately.
PRAGMA defer_foreign_keys = ON;

-- 1. Snapshot every authoritative child and member assignment into
-- no-FK scratch tables (BEFORE touching the live registry or blocks).
CREATE TEMP TABLE _keep_page_aliases AS SELECT * FROM page_aliases;
CREATE TEMP TABLE _keep_block_drafts AS SELECT * FROM block_drafts;
CREATE TEMP TABLE _keep_attachments AS SELECT * FROM attachments;
CREATE TEMP TABLE _keep_page_opens AS SELECT * FROM page_opens;
CREATE TEMP TABLE _keep_sync_deferred_purges AS SELECT * FROM sync_deferred_purges;
CREATE TEMP TABLE _keep_block_properties AS SELECT * FROM block_properties;
CREATE TEMP TABLE _keep_block_tags AS SELECT * FROM block_tags;
CREATE TEMP TABLE _keep_spaces AS SELECT * FROM spaces;
CREATE TEMP TABLE _keep_block_spaces AS
    SELECT id AS block_id, space_id
      FROM blocks
     WHERE space_id IS NOT NULL;

-- 2. Empty the registry before copying/rebuilding blocks. This SET NULLs
-- live blocks.space_id immediately; _keep_block_spaces preserves them.
DELETE FROM spaces;

-- 3. Create _new_blocks here by copying the complete current blocks schema.
-- Redirect parent_id/page_id self-FKs to _new_blocks(id); keep space_id
-- REFERENCES spaces(id) ON DELETE SET NULL. Then copy the now-space-less
-- rows. spaces MUST remain empty/absent through DROP and RENAME or the
-- blocks → spaces CASCADE will wipe it and fan out SET NULL into replacement.
INSERT INTO _new_blocks SELECT * FROM blocks;
DROP TABLE blocks;
ALTER TABLE _new_blocks RENAME TO blocks;

-- 4. Restore registry owners after the rename, then repair memberships.
-- The owner row must exist before each blocks.space_id FK is restored.
INSERT INTO spaces SELECT * FROM _keep_spaces;
UPDATE blocks
   SET space_id = (
       SELECT space_id
         FROM _keep_block_spaces
        WHERE block_id = blocks.id
   )
 WHERE id IN (SELECT block_id FROM _keep_block_spaces);

-- 5. Restore the other authoritative children and remove all scratch.
-- block_properties comes after spaces, so its is_space trigger finds every
-- registry row present and writes nothing.
INSERT INTO page_aliases SELECT * FROM _keep_page_aliases;
INSERT INTO block_drafts SELECT * FROM _keep_block_drafts;
INSERT INTO attachments SELECT * FROM _keep_attachments;
INSERT INTO page_opens SELECT * FROM _keep_page_opens;
INSERT INTO sync_deferred_purges SELECT * FROM _keep_sync_deferred_purges;
INSERT INTO block_properties SELECT * FROM _keep_block_properties;
INSERT INTO block_tags SELECT * FROM _keep_block_tags;
DROP TABLE _keep_page_aliases;
DROP TABLE _keep_block_drafts;
DROP TABLE _keep_attachments;
DROP TABLE _keep_page_opens;
DROP TABLE _keep_sync_deferred_purges;
DROP TABLE _keep_block_properties;
DROP TABLE _keep_block_tags;
DROP TABLE _keep_spaces;
DROP TABLE _keep_block_spaces;
```

`PRAGMA defer_foreign_keys = ON` defers violation checks to COMMIT (needed for the circular `spaces(id) ↔ blocks.space_id`) but never defers CASCADE or SET NULL actions.

The CI-only `migrations-rebuild-cascade-self-test` compares the block above statement by statement with the `recipe` executed by `agents_md_table_rebuild_recipe_preserves_authoritative_state_606` in `src-tauri/src/db/tests.rs`: edit both copies together.

### Trigger bodies: idempotency goes in `WHEN`, not `INSERT OR IGNORE`

SQLite replaces a trigger body's conflict policy with the outer statement's ([lang_createtrigger](https://sqlite.org/lang_createtrigger.html)), so an outer `INSERT OR REPLACE` turns a body-level `OR IGNORE` into a delete-and-reinsert that fires `ON DELETE` actions. Guard with `WHEN NOT EXISTS (…)` instead (model: 0089 `spaces_register_is_space`).

## Boot recovery runs before migrations

`ensure_blocks_table_exists` (`src-tauri/src/db/recovery/blocks_table.rs`) runs before `sqlx::migrate!`, against whatever schema era the vault is at. The `query!` macros check against the head schema, so code on that path probes with `pragma_table_info` and uses dynamic `sqlx::query`. Old eras store RFC 3339 TEXT timestamps: `op_log.created_at` before 0079, `blocks.deleted_at` before 0080.

## Renaming or dropping columns and tables

Add the new column or table, backfill (dual-write in the command handler, or a one-time task), and drop the old one only after a release in which both coexist. `ALTER TABLE … DROP COLUMN` is one-way; never put it in the migration that adds the replacement.

## Verifying a migration

Every new migration needs a test that inserts representative data and reads it back, named `<table>_<NNNN>_<what>_<issue>`; `migration-test-coverage` enforces it (manual stage: run `node scripts/check-migration-test-coverage.mjs` before pushing). Run them all with:

```bash
cd src-tauri && cargo nextest run --workspace -E 'test(/_(376|606|708)$|_0[0-9]{3}_/)'
```

## Mock contract

Root [`AGENTS.md` § Testing invariants](../../AGENTS.md#testing-invariants-anti-drift) requires updating the mock with the migration.
