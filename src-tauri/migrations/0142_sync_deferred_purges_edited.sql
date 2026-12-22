-- A block whose purge waits for the sweep is still on screen. A local edit of
-- it finds no engine node and reaches SQL alone, so nothing else records that
-- its text is newer than what the purging device saw. `edited` does: the edit
-- sets it in its own transaction, and the sweep keeps the block in the Trash
-- instead of purging it.
ALTER TABLE sync_deferred_purges
    ADD COLUMN edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1));
