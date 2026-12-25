# Session 5303 — a block below that

Step 4 of #7858. `below:(state:TODO)` finds the blocks and pages with an open task anywhere under them; `NOT below:(state:TODO)` with a filter for projects is "projects with no open task".

**Walked up, not down.** The engine finds the blocks that match and climbs their parents, at most 100 levels, so the cost follows the matches and not every block's subtree.

`conformance/fixtures/query_below_blocks.json` holds the mock to the backend's answers, and #7855's random tests draw it.
