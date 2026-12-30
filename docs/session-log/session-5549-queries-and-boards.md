# Session 5549 — Queries and boards that say what they show

The second half of *Tables of data, queries, boards* in #8050: Advanced query, the query builder, query blocks and boards.

What was decided where the issue left a choice:

- **A word such as *this week* is kept as the word** (V3-11). `DatePredicate` has only days, so the filter holds `On` with `this-week` in the place of the day, and `withRelativeRead` turns it into days just before the engine is asked. The saved view and the query text keep the word. *This page* (W5-14) goes the same way.
- **The first screen says *No conditions yet* once, and *All*, *Any* and *NOT* come with the second condition** (V3-18, A).
- **Saved views in `Ctrl+K`, no bookmark** (V3-22, W5-15, A).
- **A query block keeps its fold on this device** (V3-24, A), one entry per page as the embeds have.
- **Up to three of the table's columns on a card** (W5-16, A), not the one the board is grouped by, nor a task's own fields, which are marks already.
- **The head of a board stands at the board's edge** (N7-22, V3-19, A), and a dark board's columns are a step darker.
- Left out: a template of a tag's own (W5-13, B), and left and right on a board (V3-26), as the issue recommends.

Traps for whoever comes next:

- The group without a value is last in SQL (`gkey = 'none'` first in the order and in the cursor's `HAVING`), so paging keeps to it; the reference in `random_tests` says the same.
- The full-text term of a query leaves out blocks that are a query, as the other terms did. Search does not: there you may look for one.
- `prefixed()` is gone. It put `InvalidGlob:` before a message for people, and nothing read it.
- A notice that slides in under a held press takes its release. In a test that presses rows low on the page, scroll them clear of the lower right first.
