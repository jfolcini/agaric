-- Index the purge ops, which a space's History reads to place a purged block.
--
-- A purge deletes its subtree's `blocks` rows, so the History view takes the
-- space of a block with no row from the `purge_block` op that removed it: the
-- op's payload names the root's space and the blocks purged with it. With no
-- index leading on `op_type`, finding the purge ops read every op_log row on
-- every History page.
--
-- Partial, so it holds only purge ops. A query uses it only while its own
-- predicate implies this `WHERE`. `global_history_plan_seeks_created_at_index_5424`
-- pins History's use of it.
--
-- mock-unaffected: the mock has no indexes.

CREATE INDEX idx_op_log_purge_ops ON op_log (op_type)
WHERE op_type = 'purge_block';
