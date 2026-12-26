# Session 5299 — saved views have a table

Step 5 of #7856: *View › Table* in Advanced Query, beside List and Board, is the table of query blocks and tags. A saved view keeps its columns, order and filters in its payload, and *Copy as query block* carries them.

What was not obvious:

- **The headings' filters hold in every layout.** They are part of what the view finds, so their chips stand above the list and the board too, where they would otherwise hide rows without a word.
- **The heading's sort is the controls bar's.** There was one already; the table writes it.
- **A table has no groups.** A group key set for a board stays for the way back; the bar says the table shows none, and the summary leaves it out. So do the second key and the groups' order (#7944): the view keeps them, and the list has them again.
- **`QueryResult` is compiled now.** The React Compiler skipped it for the disabled dependency rule of one effect; that effect moved to `use-row-properties.ts`, and the build compiles `.tsx` only.
- **A copy carries the order now, from a list too.** The block runs it, and the toast's "without its order" was only true because the line did not say it. What no word can say (*created*, a key with a comma) goes in the coded form, which has no place for search words, so a view with both still loses it and the toast names it.
- **Rows stand still while a cell is edited**, as on a tag's page: a write can take the row out of the results.
- **They stand still until the press that closes the editor is over, too.** Between pressing the next cell and letting go no editor is open, so rows read while the user typed came in under the pointer and the press missed. It was so in all three tables; a CI run failed on it when its read came before the press.
- **A read in progress must not take the presses.** The view made its results inert while they were read again, and every cell's write starts a read: the review lost nine of ten presses on the next cell. A table's results are dimmed only.
- **The rows of the query before stand until the new ones come**, so a table starts its columns over with the answer, not with the question, or another query's (and another space's) columns stay.
- **A filter of a heading is a condition**: the summary names it, and no longer says that every block matches.
- ***Load more* waits for the read an edit started.** The next page's own read cancels it, and the old value stayed on screen; the review of the fixes found it. The query block and a tag's rows had the same gap (`useLoadMore`).

Shown red, each on its named assertion, with `just falsify`:

- `npx vitest run src/components/AdvancedQuery src/stores/__tests__/advancedQuery.test.ts`: groups asked for under a table, a filter left out of the query, a summary that names the groups or calls a filtered view empty, columns lost on load, a hidden column that still sorts, rows that move while a cell is edited, headings lost when nothing matches, columns of another space, "no blocks match" while a grouped query turns into a table, a summary that says every block matches beside a filter, no word on why there is no board, and in the copy the groups, best-first named as a loss, words that look like a filter, and the parts it could not carry.
- `just e2e-bridge e2e/advanced-query-saved-views.spec.ts`: the view shown as a table, with its columns not read back; a press on the next cell while the last one is saved, with the results inert.
- `npx vitest run src/components/query/__tests__/QueryResult.sort.test.tsx`: rows let go of at the press, before the click, never, or held for a right press.
