# Session 5295 — a query sorts by any property

Step 1 of #7856, one table for tags, query blocks and saved views: the query engine sorts by any property, and by task state, due date and scheduled date. The later steps build the tables on it.

**The order is the type's.** Numbers go by size, dates by time, a select by the place of its option, a checkbox unchecked first, a page by its title, text without regard to case or accents, a list by its first item. A row without a value is last in both directions. The engine reads the key's definition once per query, never once per row.

What was not obvious:

- **One key can hold values of two types**, since a definition can change after values were written. SQLite puts numbers before text, so the cursor carries each value in the storage class it had and compares it as such.
- **A number in the cursor is kept as its bits.** `serde_json` can read a decimal back one unit off, which ends a page inside a run of equal numbers. `loro` turns on the exact parser for the whole app, so only the crate's own tests show it; the engine does not lean on that.
- **A task field sorts by its column under either name.** `due_date` is a property to a tool that lists them, and its value is never in `block_properties`.
- **`Content` is a sort of its own**, by the block's text without regard to case or accents. `Title` stays the page a block is on, as `claude/query-page-name-filter` made it; the sorts are in that work's random tests, ties and missing values included.
- **Text order is a collation** (`TEXT_ORDER`) on every connection, over the comparison the Pages list already uses.

A test of the mock is gone: "a run_advanced_query title sort orders by UTF-8 bytes". The mock does not sort, so it passed on the order of the ids, and what it claimed is no longer so.

Shown red, each on its named assertion: the cursor's bits, the collation, the option order, the page's title, blank text as no value, the bind offset, the checkbox column, the space of the definition, a task field named as a property, and in the form the property source, the due date column and the summary of a sort without a key.
