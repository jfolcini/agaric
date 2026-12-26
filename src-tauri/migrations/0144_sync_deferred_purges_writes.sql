-- A page moved to another space on one device while another wrote on it: what
-- the second wrote follows the page once its new doc lands, which can be a
-- later pull. Until then the block is in no doc, so the row holds it, as the
-- JSON array of `RecordedWrite` (agaric-engine, apply/awaiting_move.rs) in the
-- order it was written.
ALTER TABLE sync_deferred_purges
    ADD COLUMN writes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(writes));
