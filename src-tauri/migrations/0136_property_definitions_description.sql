-- A property definition can carry a description: the user's note on what the
-- key is for, shown beside it in Settings › Properties. Free text, NULL when
-- the user wrote none; the built-ins are code constants with no row, and the
-- frontend describes them from its own catalog.
--
-- This migration ships with engine format 9: a build that predates it refuses
-- the vault at the migration check, and the sync handshake turns its peers
-- away, instead of rewriting a definition without the description it cannot
-- see.

ALTER TABLE property_definitions ADD COLUMN description TEXT;
