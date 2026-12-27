-- Turn away a build that reads no engine format above 10, and drop
-- `sync_deferred_purges`.
--
-- mock-unaffected: the mock has no such table.
--
-- Such a build would otherwise start on a format 11 vault, read none of its
-- document and stop half way (#7901). It refuses to open a vault holding a
-- migration it does not know, and this is that migration.
--
-- The table held the blocks an import took out of one space's document until
-- the end of the sync showed whether another space's document had them. One
-- document has no such wait, and nothing reads the table.
--
-- A vault can come here right after a sync that broke off. The blocks that wait
-- are then in no document, or in another one than what was written on them, so
-- the conversion puts them back (`put_back_waiting`) and drops this key. It
-- needs to know of each whether it is to be kept, and whether something
-- written on it was to go to the other document.

INSERT INTO app_settings (key, value, updated_at)
SELECT 'conversion.waiting_blocks', json_group_object(
    block_id, json_array(edited, writes <> '[]')
), 0
FROM sync_deferred_purges
HAVING COUNT(*) > 0;

DROP TABLE sync_deferred_purges;
