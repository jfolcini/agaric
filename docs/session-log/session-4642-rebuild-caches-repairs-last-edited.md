# Session 4642 — Rebuild caches repairs the last-edited times

The integrity check on the user's phone listed 136 `pages_cache.last_edited_ms` rows below the newest op on their page, and **Rebuild caches** left every one of them in place.

**Cause.** Before 0.22.0 a synced op never raised a page's last edit (#6048), so a vault that synced through those versions carries rows below their floor. Migration 0127 raised them once, on the vault as it stood then. The page-row rebuild fills only unfilled rows (`upsert_last_edited_ms` returns 0 for a filled one, and the UPSERT keeps the MAX), so nothing the rebuild ran could repair a filled row that missed a raise.

**Fix.** `cache::raise_pages_last_edited_to_op_floor` runs 0127's UPDATE, without its `> 0` guard (an unfilled row with ops gets the value the page-row rebuild would give it). `rebuild_derived_state_inner` runs it on the writer beside the title rekey, after the page ids settle. It is not part of the page-row rebuild because that task runs on every page mutation, and the floor needs an aggregate over the whole op log.

**Test.** `rebuild_rewrites_every_stale_cache_6488` also lowers the row's last edit now, and expects the report to list `pages_cache.last_edited_ms` before the rebuild and nothing after.

**Ran:**
- `just gen-sqlx`;
- that test and the `pages_cache` tests, with the extended test shown red without the new pass.
