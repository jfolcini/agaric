-- Issue and PR status of an external link, cached beside its title and favicon.
--
-- `link_metadata` stays a device-local cache, never synced. The page-metadata
-- writer (`link_metadata::upsert`) and the issue-status writer
-- (`issue_status::cache`) own disjoint columns of the same row:
--
-- * A URL whose status was looked up before its page was fetched gets a row
--   with `fetched_at = 0`, which `link_metadata::get_cached` reads as "no page
--   metadata".
-- * `issue_state_fetched_at_ms = 0` is "status never looked up". A non-zero
--   value with a NULL `issue_state` is "looked up, nothing there", kept so a
--   dead link is not asked about again on every render.
--
-- mock-unaffected: the mock keeps issue statuses in its own seed, not in
-- link metadata rows.

ALTER TABLE link_metadata ADD COLUMN issue_state TEXT CHECK (
    issue_state IS NULL OR issue_state IN (
        'issue_open', 'issue_in_progress', 'issue_completed', 'issue_not_planned',
        'issue_duplicate', 'issue_closed', 'pr_draft', 'pr_open', 'pr_merged', 'pr_closed'
    )
);
ALTER TABLE link_metadata ADD COLUMN issue_title TEXT;
ALTER TABLE link_metadata ADD COLUMN issue_state_fetched_at_ms INTEGER NOT NULL DEFAULT 0
    CHECK (issue_state_fetched_at_ms >= 0);
