-- Delete the `personal_to_work_migration_v1` property rows.
--
-- mock-unaffected: the browser/e2e Tauri mock never writes the key.
--
-- A boot migration retired in #4132 wrote the marker straight into SQL, so
-- no sync engine holds it, and the integrity check reports it on every vault
-- that ran that migration as a row only the database holds. Nothing reads it.

DELETE FROM block_properties WHERE key = 'personal_to_work_migration_v1';
