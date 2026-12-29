# Session 5437 — tables, queries and boards on a page

Twelve faults of [#8027](https://github.com/jfolcini/agaric/issues/8027), all in what shows a query's rows: the table of a tag, a query block, and the Advanced query view.

**A press on a result opens it, everywhere.**
A query block took a press on a row for a press on its own text.
`StaticQueryBlock` now leaves a press on a `data-query-result` alone, the mark the list's rows, the table's rows and the cards already had.
That left no way in with the mouse, since the block's whole header was the fold button: the header is plain now and edits, and only the chevron folds.
`QueryResultTarget` gives every row, cell title and card the same menu, the same middle click and the same modified clicks.

**All the rows of a group** come from a flat request that names the group (`in_groups`, one pair of key and value per level), not from a larger preview: it has the query's sort, a cursor and the same predicate, so a ticked task leaves the open group as it leaves its count.
The preview takes the query's sort too, where it used to be the newest ten, so *Show all* adds rows under the ten and moves none.
The mock computes no groups, so those specs are `@real-only`.

**Saved changes** replace a query that is nowhere else, so their toast has an *Undo*.
Only Advanced query has *Save changes to …*: the issue names it alone, and the Pages view's saved views keep a filter and a sort that take two clicks to set.

**A group with no condition** is left out by `builderTreeToFilterExpr`, at every depth, where it used to compile to an empty `And` that matched everything inside an *Any*.
The root stays as it is: an empty query lists every block.

**Two quick changes to a tag's table** could end on the first: the table shows a change before it is written, and a read between the two writes brought the first one back.
A read now waits for the queued writes.
The builder of #8018 saw it as a spec that failed about once in nine runs under load; here it did not fail in thirty, so the proof is the unit test, which holds the second write back.

**Traps.**
The title column takes its share from the table's own box (`cqw`), not the window: in a pane beside another page the window's share is the whole pane.
A menu that opens by its timer opens under a card being dragged, so `NewTabTarget` waits for the release wherever `items` are given, also none.
`position: sticky` needs an opaque ground, so the table's first column paints its row's colour.
The focus a moved card takes scrolled the board under a drop; a drop now focuses it with `preventScroll`.
The spec helper `focusBlock` clicks a query block's header now, because its middle is a result.
A run against the dev server fails the specs that insert a query on React's `flushSync` warning, which a production build does not print: run them on a build.

**Red first.**
Each new spec was run against a build of the unchanged `main` and failed on the fault it names:

- `tag-page-table`: titles out of view, columns outside the pane, no editor on a click beside the text, no checkbox in the cell.
- `query-blocks`, `background-tabs`: the page stayed where it was on a press; no tab behind and no menu in the list, the table and the board.
- `advanced-query-board`: no *Moved to* message below a short column, the board back at its start, a card wider than its column.
- `advanced-query-group`, `-saved-views`, `-happy-paths`: no *Show all 12*, no message under the refused name, every block listed for the empty group.

The review's findings each got a test that failed on the commit it read: a title of the whole pane, the block's editor on a press beside a short title, a menu over a dragged card, the focus lost after *Show all*, no *Undo* on saved changes.

`the_rows_of_a_group_are_all_of_it` fails without `in_groups_sql`, and with the preview in the order of the newest; the store's test for empty groups fails without `filter(hasCondition)`.

**Ran:** the vitest files of the changed components, `cargo nextest run -p agaric-store`, `just clippy`, every query, Advanced query, tag table, task row and page mode spec on the lane it belongs to, against a production build.
Not run here: WebdriverIO and the whole Playwright lanes, which are CI's.
