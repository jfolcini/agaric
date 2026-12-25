-- Turn away a build that reads no engine format above 10.
--
-- mock-unaffected: no table changes.
--
-- Such a build skips a saved document of format 11 and overwrites it with its
-- next save (#7901). It refuses to open a vault holding a migration it does
-- not know, and this is that migration.

SELECT 1;
