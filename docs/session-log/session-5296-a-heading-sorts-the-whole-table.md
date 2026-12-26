# Session 5296 — a heading sorts the whole table

Step 2 of #7856: a heading of a query block's table or of a tag's table sorts through the engine, over every match, where it sorted the rows loaded so far. `Shift` with a click or `Enter` adds a column under the others. The order is kept: in the block's query, and on the tag.

What was not obvious:

- **A sort is a new query, but the table must not go away for it.** The rows stay while the new order loads, or the heading would leave under the pointer and drop the focus.
- **`sort:` in a text query is a word of the view, as `columns:` is**: `sort:rating:desc,due_date`. A property named like a field column is written `prop:content`, so neither is taken for the other.
- **The tag keeps its table in one property**, `tag_table`, as JSON, so the later steps' columns and filters go in the same place. It syncs, and the space file carries it.
- **An older text query that the engine cannot run** (`property:priority!=1`) goes through the old command, which has no order. Its headings are plain text instead of buttons that would do nothing.
- **The browser mock does not sort.** The vitest suites hold what is asked for and what is kept; `query-table-columns.spec.ts` and `tag-page-table.spec.ts` show the order on the real backend, over more rows than one page.
- **The Rust side reads the `v2:` payload too**, for the export and the import, and drops what its struct does not name. `sort` is in it now, with a round-trip test.
- **A sort makes an edited row leave the page.** The review found it: change the sorted value in one cell, open the next cell of the row, and the row went to a page not loaded, with what was typed. A query's table now holds its rows while a cell is edited, as a tag's did.

Shown red, each on its named assertion:

- `npx vitest run src/lib/__tests__/query-result-columns.test.ts src/components/pages/__tests__/TaggedTable.test.tsx src/components/query/__tests__/QueryResult.sort.test.tsx`: a sort on a key with an escaped `_`, a tag still sorted by a property taken off it, the row that left while the next cell was edited. The review broke six more points and saw each go red, among them the rows that stand while a new order loads and the rollback of a failed save.
- `just e2e-bridge e2e/query-table-columns.spec.ts`: "a row its edited cell sorts off the page stays until the next cell is done", without the hold.
