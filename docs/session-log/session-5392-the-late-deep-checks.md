# Session 5392 — What the deep checks of 26 December left

Run 52023747575 checked `main` at 47d7607f3 with every lane.

- **`e2e-coverage-map` was red** because the committed map lacked `query-related-blocks.spec.ts` and `tag-references.spec.ts`. Every spec passed in both lanes. `e2e/coverage-map.json` is the run's own artifact, unchanged.
- **106 frontend mutants were new**, all but one in code of 26 December. The mutation modules `tokenize` and `classify-word` did not run `related.test.ts`, which covers most of them. New tests and two simplifications took most of the others:
  - `tokenize.test.ts` holds what ends the parentheses of `on-page:(…)`: a `)` in a quoted value or a page title does not.
  - `related.test.ts` checks the message of a relation without its query.
  - `export-graph.test.ts` holds which filters a tag's table keeps when it is exported.
  - `glob-validate.test.ts` holds that a page glob finds no row that is on no page.
  - The conditional keys for `nestedEnd` and `table` are gone: their readers treat an absent value the same way.
- The rest are accepted as equivalent, among them those of the shape check in `withoutPageFilters`, which `json-parse-cast` asks for. Seven entries whose line no longer exists are gone.
- **Rust:** no mutant timed out, and every survivor is on the accepted list.
