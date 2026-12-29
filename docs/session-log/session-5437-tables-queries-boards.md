# Session 5437 — tables, queries and boards on a page

Twelve faults of [#8027](https://github.com/jfolcini/agaric/issues/8027), all in what shows a query's rows: the table of a tag, a query block, and the Advanced query view.

**A press on a result opens it, everywhere.**
A query block took a press on a row for a press on its own text.
Rows now carry `data-query-result`, and `StaticQueryBlock` leaves a press on one alone.
That left no way in with the mouse, since the block's whole header was the fold button: the header is plain now and edits, and only the chevron folds.
`QueryResultTarget` gives every row, cell title and card the same menu, the same middle click and the same modified clicks.

**All the rows of a group** come from a flat request that names the group (`in_groups`, one pair of key and value per level), not from a larger preview: it has the query's sort, a cursor and the same predicate, so a ticked task leaves the open group as it leaves its count.
The mock computes no groups, so those specs are `@real-only`.

**A group with no condition** is left out by `builderTreeToFilterExpr`, at every depth, where it used to compile to an empty `And` that matched everything inside an *Any*.
The root stays as it is: an empty query lists every block.

**Traps.**
`position: sticky` needs an opaque ground, so the table's first column paints its row's colour.
The focus a moved card takes scrolled the board under a drop; a drop now focuses it with `preventScroll`.
The spec helper `focusBlock` clicks a query block's header now, because its middle is a result.
A run against the dev server fails the specs that insert a query on React's `flushSync` warning, which a production build does not print: run them on a build.
