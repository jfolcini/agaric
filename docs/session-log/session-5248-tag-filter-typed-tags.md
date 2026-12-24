# Session 5248 — `tag:` finds typed tags

Refs #7711, #7748, #7744, #7738, #7692, and two choices of the maintainer's.

- **`tag:` finds a tag typed in a block's text**, not only one attached to it, so a search lists what the tag's own page lists and counts. The change is one leaf, `compile_tag_and_nested`: search, query blocks, the query builder, the Pages view and the agents' `Tag` primitive all compile it, and `not-tag:`, its complement, now drops a block that has the tag typed. `under:` adds inheritance.
- **A query block does not carry the tag it looks for.** The builder saves a tag as a chip, which is indexed like any typed tag, so each such block would list itself. The `tag:` and `under:` leaves leave out a tag typed in a `{{query …}}` block. A tag's own page and its count still include that block, which the *Simple* tab's blocks now join.
- **Nested tags stay in `tag:`.** The brief had `under:` as the one filter that finds them, but `tag:#projects` has found `projects/web` since #6760, by the maintainer's decision. The choice made here was about typed tags, so nesting is left as it was.
- The ids of the tag and those nested under it are read once: the subquery is `AS MATERIALIZED`, since SQLite otherwise scanned the tag names for each arm of the union.
- **`tag:` in the search box suggests a tag by any part of its name**, as the pickers do: `useSpaceTags` / `searchTags` moved out of `TagSearchList`, and the prefix request, its debounce and its stale-answer guard went.
- **A tag picked in the query builder's *Simple* tab** goes in as its chip. By name, `art` also listed what is tagged `article`. A block saved by name keeps that reading until a tag is picked in it.
- **Copy as query block** says the words do not fit when they do not fit by themselves either, whatever conditions stand beside them.
- **The query builder, a query table's column picker and *Paste as text*** send the text their change started from, so a change synced in between survives.
- **The arrows go on from the row whose checkbox or button has the focus** in a query's list and in the references, as in the Agenda.
- **A task ticked in a query's table by keyboard** leaves the focus on the next row's checkbox. Table rows take no focus of their own, so `useKeepListFocus` gives it to the row's first button.

Grouping by tag still groups by attached tags only.

**Reds**, before each fix or with it taken out:

- `cargo nextest run -p agaric-store -E 'test(6760) + test(excluded_tags_drop)'`: the typed block missing from `tag:`, and still there under `not-tag:`.
- Vitest: `view-query-block`, `QueryBuilderModal`, `QueryResult`, `useBlockDialogs`, `paste-into-block`, `QueryResultList`, `QueryResultTable`, `LinkedReferences`, `useAutocompleteSources`, `SearchPanel.autocomplete`.
- Mock: `autocomplete.spec.ts` (`tag:#sonal` never offered `personal`), `toolbar-controls.spec.ts` (`type:tag expr:work` stored).
- Bridge: `task-rows-undo.spec.ts` (the next checkbox not focused in the table), `page-mode.spec.ts` (the stored query text), and `query-blocks.spec.ts`, whose block counted itself as a fifth result.
- Conformance: `advanced_tag_leaves_out_the_query_block_naming_it` and its `under:` twin listed the query block.

Edited assertions, each on the old behaviour: `tag:` leaving typed tags out (`primitive.rs`, `fts/tests.rs`, the golden SQL, the MCP `query` test, `query_tag_inline_refs.json`, `inline-query-text`, `QueryResult.text`, `query-block-text.spec.ts`, and the seeded block that types both tags in `advanced-query-{saved-views,happy-paths,layout}.spec.ts`); the text the builder stores for a tag (`QueryBuilderModal`, `PageSourceToolbar`, `toolbar-controls.spec.ts`, `page-mode.spec.ts`); the tag suggestions' request (`useAutocompleteSources`, `SearchPanel.autocomplete`, `TagSearchList`'s log name).

Ran: `just check-be` (the whole workspace; after the last SQL change, the store's filter, projection and search tests, the conformance fixtures and clippy again), both shards of the related vitest suites, typecheck, lint, the mock specs on autocomplete, toolbar and query tables, and the bridge specs on queries, tags, search filters and task rows. The full lanes are CI's.

**Mutants** on the changed lines. Rust, `just mutants-diff`: 8, of which 3 caught and 5 that do not compile. TypeScript, a Stryker run over the changed ranges: 113, of which 21 survived the first run and 3 had no test. New tests catch 16, one went with a `.trim()` that never trimmed, and 7 are recorded in `mutation-accepted.tsv`.

**A flaky test fixed.** `remote_op_abort_under_revert_scope_rewinds_engine_no_divergence_2604` failed in CI with `PoolTimedOut` after 60 ms. It dropped its first transaction, which rolls back later, on the connection's own thread; the second had already read by the time it wrote, so SQLite answered busy at once, without waiting. It now awaits the rollback. Red: with the drop put off by 400 ms, the same error at the same line. 150 runs in a row and 480 on two busy cores did not show it otherwise.
