-- Index the attachment ops a page-scoped op_log query cannot find by block.
--
-- `delete_attachment` and `rename_attachment` rows leave `op_log.block_id`
-- NULL, so the queries that scope the log to a page reach them through
-- `op_type IN ('delete_attachment', 'rename_attachment')`. With no index
-- leading on `op_type`, per-page History and positional undo's group
-- enumeration read every op_log row on every call, whatever the page. With
-- this index they plan a `MULTI-INDEX OR`: the block arm seeks
-- `idx_op_log_block_created`, the attachment arm seeks this index. A
-- page-scoped restore takes the same plan in place of its walk of every op
-- after the restore point.
--
-- Partial, so it holds only those two op types. A query uses it only while
-- its own predicate implies this `WHERE`. The plan tests named
-- `*_seeks_the_attachment_ops_index_4335` pin History's and undo
-- enumeration's use of it.
--
-- mock-unaffected: the mock has no indexes.

CREATE INDEX idx_op_log_attachment_ops ON op_log (op_type)
WHERE op_type IN ('delete_attachment', 'rename_attachment');
