-- A draft keeps the text its editor started from.
--
-- A draft holds the editor's whole text. Written back after a peer's edit of
-- the same block arrived, it overwrote that edit: nothing recorded what the
-- user had changed, so the whole text replaced the block's. With the starting
-- text beside it, the write replays the user's change on the block's current
-- text, as a normal save does with `base_text`.
--
-- NULL for a row saved before this migration, which is written back whole as
-- before. `block_drafts` is written by `INSERT OR REPLACE` alone, so a plain
-- `ADD COLUMN` is enough (0092).

ALTER TABLE block_drafts ADD COLUMN base_text TEXT;
