# Session 5298 — filter by a column

Step 4 of #7856: a heading's menu has *Filter…*, which asks what fits the column's type, and each filter stands as a chip above the table. A query block keeps them in its query, a tag in `tag_table`.

What was not obvious:

- **A range over a list is one predicate.** `Gte` and `Lte` side by side match a list with an item on each side of the range and none in it, so `HasProperty` has `Between`. A checkbox had no operand either: `PropertyValue::Bool`. The random tests of #7855 generate both.
- **The heading's filter is not a second language.** `src/lib/column-filter.ts` keeps what was picked (`rating:gte:4`) and compiles it to the engine's predicates when the query runs, so *this week* is read on that day.
- **"Not" keeps the rows with no value**, as the engine's `Ne` does: an untouched checkbox is not checked. The docs say so.
- **A page is kept as its link**, `[[id]]`, also inside the coded payload, because that is what an export turns into a title and an import back into the new page. A tag's table goes to the space file, which has no titles to turn it into, so a filter that names a page stays behind.
- **The title column has no filter.** The engine matches a block's text by search only, and this step adds no primitive for it.
- **A tag keeps its filters between visits.** The issue left it open; `TagTable.filters` is the one place that decides.

Shown red, each on its named assertion, with `just falsify`:

- `cargo nextest run -p agaric-store -E 'test(query)|test(filters)'`: any of the options taken as all, a range between two kinds, the end of a day in a range over a date with a time.
- `npx vitest run src/components/query/__tests__/column-filters.test.tsx`: the menu that opened on the form again after a filter was asked. The browser specs found that one.
- `just e2e-bridge e2e/query-table-columns.spec.ts e2e/tag-page-table.spec.ts`: both tests of a heading that filters, with the filters left out of the query.
