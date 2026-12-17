-- #7457 — drop `attachments.deleted_at`.
--
-- mock-unaffected: the browser/e2e Tauri mock never modelled the column.
--
-- Nothing ever wrote it: `delete_attachment` and its op handler hard-delete
-- the row, and the engine keeps its own attachment tombstone. Every reader
-- filtered on a value that was always NULL.
--
-- A plain `DROP COLUMN`, no table rebuild: no index, trigger, view, CHECK or
-- FK names the column (0094 dropped the last partial index over it).

ALTER TABLE attachments DROP COLUMN deleted_at;
