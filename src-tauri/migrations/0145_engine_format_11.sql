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

DROP TABLE sync_deferred_purges;
