-- Turn away a build that reads no engine format above 10.
--
-- mock-unaffected: no table changes.
--
-- Such a build would otherwise start on a format 11 vault, read none of its
-- document and stop half way (#7901). It refuses to open a vault holding a
-- migration it does not know, and this is that migration.

SELECT 1;
