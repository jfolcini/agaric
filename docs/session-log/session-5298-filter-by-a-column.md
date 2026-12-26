# Session 5298 — filter by a column

Step 4 of #7856: a heading's menu has *Filter…*, which asks what fits the column's type, and each filter stands as a chip above the table. A query block keeps them in its query, a tag in `tag_table`.

What was not obvious:

- **A range over a list is one predicate.** `Gte` and `Lte` side by side match a list with an item on each side of the range and none in it, so a heading asks `Between`. Both this step and the search syntax (#7892) wrote one, and a way to ask for a checkbox; what landed first stands, and a box is asked for as the text `true`.
- **The heading's filter is not a second language.** `src/lib/column-filter.ts` keeps what was picked (`rating:gte:4`) and compiles it to the engine's predicates when the query runs, so *this week* is read on that day.
- **"Not" keeps the rows with no value**, as the engine's `Ne` does: an untouched checkbox is not checked. The docs say so.
- **A page is kept as its link**, `[[id]]`, also inside the coded payload, because that is what an export turns into a title and an import back into the new page. A tag's table goes to the space file, which has no titles to turn it into, so a filter that names a page stays behind.
- **The title column has no filter.** The engine matches a block's text by search only, and this step adds no primitive for it.
- **A tag keeps its filters between visits.** The issue left it open; `TagTable.filters` is the one place that decides.
- **A day in a filter goes stale at midnight.** The review found a table left open that still showed yesterday under *today*, and whose next page would have asked for another range. The day is part of what a query's and a tag's rows are kept under now, so they are asked again; `due:today` in a query block had the same fault.
- **`_` at the edge of a word is emphasis to the editor**, so a filter by `_draft_` was lost at the block's next edit. It is coded there, and left as it is inside `due_date`.
- ***is* reads a text as *contains* does**: the case of a to z is folded, that of `É` is not, in all five places that compare one (`text_is`). A select's options are stored as text and went through the same comparison; their definition keeps them exact. `query_by_property` would have read every row of the key for it, so it seeks the byte ranges the case variants lie in.
- **Hiding a property named `content` dropped the sort on the block's text**, which the first column shows under that name. The review of step 3 found it.
- **A filter no row matches keeps the headings**, or the focus and the other columns' filters go with the table.

Shown red, each on its named assertion, with `just falsify`:

- `cargo nextest run -p agaric-store -E 'test(query)|test(filters)'`: any of the options taken as all, a range between two kinds, the end of a day in a range over a date with a time.
- `query_property_text_case` in the conformance fixtures, on the backend and the mock: case told apart again, a select folded.
- `npx vitest run src/lib/__tests__/column-filter.test.ts src/components/query/__tests__/column-filters.test.tsx src/components/pages/__tests__/TaggedTable.test.tsx`: `_draft_` after an edit, the headings and the focus when no row matches, *today* after midnight in a block and on a tag, the menu that opened on the form again after a filter was asked. The browser specs found that one.
- `just e2e-bridge e2e/query-table-columns.spec.ts e2e/tag-page-table.spec.ts`: both tests of a heading that filters, with the filters left out of the query.
