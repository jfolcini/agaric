-- Search ignores accents: `cafe` finds `café`, and the other way round.
--
-- `remove_diacritics` is a tokenizer option, fixed when the table is created,
-- so the table is made again, as 0006 did. No note is touched: the index is
-- derived, and the first boot after this fills it from `blocks`. Removing the
-- strip's derivation record is what schedules that, and what schedules it
-- again on the next boot when the refill is cut short
-- (`agaric-store/src/derivations.rs`).
--
-- mock-unaffected: the mock has no fts_blocks table; `fts-text.ts` models the
-- tokenizer.

DROP TABLE fts_blocks;

CREATE VIRTUAL TABLE fts_blocks USING fts5(
    block_id UNINDEXED,
    stripped,
    tokenize = 'trigram case_sensitive 0 remove_diacritics 1'
);

-- 0131's index sits on the shadow table the DROP removed.
CREATE INDEX idx_fts_blocks_content_block ON fts_blocks_content (c0);

DELETE FROM app_settings WHERE key = 'derivation.fts_strip';
