# Session 5303 — a block below that

Step 4 of #7858. `below:(state:TODO)` finds the blocks and pages with an open task anywhere under them; `NOT below:(state:TODO)` with a filter for projects is "projects with no open task".

**Walked up, not down.** The engine finds the blocks that match and climbs their parents, at most 100 levels, so the cost follows the matches and not every block's subtree.

`conformance.test.ts` compares the blocks the mock matches with those the backend does for `query_below_blocks.json`, and #7855's random tests draw it.

Red first: `query-text-conformance.test.ts` before the word was known, the random tests with a walk that stops at the parent. From the review: the case of `advanced-query-facets.spec.ts` with the control building another relation, and the mock's walk cut to one level. The timed vault is now an outline three to a parent, so the climb it measures has more than one level.
