# Session 5588 — Tables, queries and boards that say what they show

*Tables of data, queries, boards* in #8050. The arrow keys in a table (V2-09, N5-21) are a change of their own (#8153).

What was decided where the issue left a choice, in tables:

- **Numbers stand at the right of their column, heading too** (V2-30, A). Looked at beside text and dates in both sizes; it holds. A list of numbers stays at the left, for it wraps as text does.
- **A row's menu has *Remove #tag* and *Delete*** (V2-24, B). With *Include nested tags* on there is only *Delete*: a page listed for `book/novel` may not have `book`.
- **The total and no sticky heading** (V2-18, A). `run_advanced_query` counts with the first page, so *Load more* has the number for free. The older `query_by_*` answers have none, and show none.
- **A click still edits a cell; `Ctrl` + click and a middle click follow it** (V2-22, A), with the handlers every link has.
- **A column hidden and shown again still goes to the end** (V2-16). Keeping its place needs a memory of hidden columns, which the issue leaves.

In Advanced query, the query builder, query blocks and boards:

- **A word such as *this week* is kept as the word** (V3-11). `DatePredicate` has only days, so the filter holds `On` with `this-week` in the place of the day, and `withRelativeRead` turns it into days just before the engine is asked. The saved view and the query text keep the word. *This page* (W5-14) goes the same way.
- **The first screen says *No conditions yet* once, and *All*, *Any* and *NOT* come with the second condition** (V3-18, A).
- **Saved views in `Ctrl+K`, no bookmark** (V3-22, W5-15, A).
- **A query block keeps its fold on this device** (V3-24, A), one entry per page as the embeds have.
- **Up to three of the table's columns on a card** (W5-16, A), not the one the board is grouped by, nor a task's own fields, which are marks already.
- **The head of a board stands at the board's edge** (N7-22, V3-19, A), and a dark board's columns are a step darker.
- Left out: a template of a tag's own (W5-13, B), and left and right on a board (V3-26), as the issue recommends.

Traps for whoever comes next:

- A filter's chip is keyed by what it asks, so a changed filter is a new chip. The table remembers which one it was and gives it the focus.
- The value takes the focus in a filter's form only without touch, where the keyboard would cover the form.
- The group without a value is last in SQL (`gkey = 'none'` first in the order and in the cursor's `HAVING`), so paging keeps to it; the reference in `random_tests` says the same.
- The full-text term of a query leaves out blocks that are a query, as the other terms did. Search does not: there you may look for one.
- `prefixed()` is gone. It put `InvalidGlob:` before a message for people, and nothing read it.
- A notice that slides in under a held press takes its release. In a test that presses rows low on the page, scroll them clear of the lower right first.
