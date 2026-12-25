# Session 5284 — a query sorts by any property

Step 1 of #7856, one table for tags, query blocks and saved views: the query engine sorts by any property, and by task state, due date and scheduled date. The later steps build the tables on it.

**The order is the type's.** Numbers go by size, dates by time, a select by the place of its option, a checkbox unchecked first, a page by its title, text without regard to case or accents, a list by its first item. A row without a value is last in both directions. The engine reads the key's definition once per query, never once per row.

What was not obvious:

- **One key can hold values of two types**, since a definition can change after values were written. SQLite puts numbers before text, so the cursor carries each value in the storage class it had and compares it as such.
- **A number in the cursor is kept as its bits.** `serde_json` can read a decimal back one unit off, which ends a page inside a run of equal numbers. `loro` turns on the exact parser for the whole app, so only the crate's own tests show it; the engine does not lean on that.
- **`Title` sorted pages only**, by bytes, and left every other block unsorted at the end. It now sorts by the block's own text, which for a page is its title, and the Advanced query form calls it *Title or text*. A saved view that sorts by title therefore puts its blocks in order now.
- **Text order is a collation** (`TEXT_ORDER`) on every connection, over the comparison the Pages list already uses.

A test of the mock is gone: "a run_advanced_query title sort orders by UTF-8 bytes". The mock does not sort, so it passed on the order of the ids, and what it claimed is no longer so.

Shown red, each on its named assertion: the cursor's bits, the collation, the option order, the page's title, blank text as no value, the bind offset, the checkbox column, the space of the definition, and in the form the property source, the due date column and the summary of a sort without a key.
