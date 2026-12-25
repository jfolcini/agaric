# Session 5299 — saved views have a table

Step 5 of #7856: *View › Table* in Advanced Query, beside List and Board, is the table of query blocks and tags. A saved view keeps its columns, order and filters in its payload, and *Copy as query block* carries them.

What was not obvious:

- **The headings' filters hold in every layout.** They are part of what the view finds, so their chips stand above the list and the board too, where they would otherwise hide rows without a word.
- **The heading's sort is the controls bar's.** There was one already; the table writes it.
- **A table has no groups.** A group key set for a board stays for the way back; the bar says the table shows none, and the summary leaves it out.
- **A copy carries the order now, from a list too.** The block runs it, and the toast's "without its order" was only true because the line did not say it. What no word can say (*created*, a key with a comma) goes in the coded form, which has no place for search words, so a view with both still loses it and the toast names it.
- **Rows stand still while a cell is edited**, as on a tag's page: a write can take the row out of the results.

Shown red, each on its named assertion, with `just falsify`:

- `npx vitest run src/components/AdvancedQuery src/stores/__tests__/advancedQuery.test.ts`: groups asked for under a table, a filter left out of the query, a summary that names the groups or calls a filtered view empty, columns lost on load, a hidden column that still sorts, rows that move while a cell is edited, headings lost when nothing matches, and in the copy the groups, an order by relevance and the parts it could not carry.
- `just e2e-bridge e2e/advanced-query-saved-views.spec.ts`: the view shown as a table, with its columns not read back.
