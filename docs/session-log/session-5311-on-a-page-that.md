# Session 5311 — on a page that, and on a parent that

Step 2 of #7858. A filter can hold a filter of its own on the page a block is on: `on-page:(tag:#client)` with `state:TODO` is "open tasks on pages tagged `#client`". The condition on the parent, which the builder already had, is typed the same way, `parent:(…)`, and is saved as text.

**One primitive for steps 2 to 4.** `Related { by, matcher }` names the block to look at by `by` and holds any filter over it. `by` has one value here, the page; steps 3 and 4 add links, properties and the blocks below. Each compiles to a set of ids the filter is run on once, never to a query per row.

**Search box: not yet.** `on-page:(…)` typed there is an error that names it, since the search box takes only what step 1 types. Whether it should take these too is asked on the issue.

**Depth.** Nested filters count to the depth limit that And, Or and Not already have, in the engine, so a text nested past it is refused rather than run.

`conformance/fixtures/query_related_blocks.json` holds the mock to the backend's answers, and #7855's random tests draw the new filter at any depth.

Red first: `related.test.ts` and `query-text-conformance.test.ts` before `parseQuery` knew the words, the random tests with the reference's join on another column. From the review: *a `)` in the title of a page closes nothing* without the `[[…]]` skip in `findCloseParen`, *a block left live on a trashed page* (mock) and `a_trashed_page_passes_no_filter` without the check of `deleted_at`.

Edited assertions: `query-text`, `view-query-block`, `SavedViews`, `QueryBuilderModal` and `AdvancedQueryView` used a parent condition as their example of a filter with no text; `AddFilterPopover` and `advanced-query-facets.spec.ts` read the chip that now names the nested filter.
