# Session 5291 — the mock and the query texts answer as the backend does

Two parts of #7855 that stand on the random tests of session 5287.

- **The mock.** `write_the_conformance_fixture` (`#[ignore]`d, run by hand
  after the generators change) writes one drawn vault and a sample of drawn
  filters to `query_random_filters.json`, and the backend authors the answers.
  `run_advanced_query` steps are waived for the mock because it does not sort,
  group or rank, so `query-random-filters.test.ts` compares which blocks each
  filter finds. `LastEdited` is left out: a fixture's edits happen when it runs.
- **What makes the sample worth asking.** Each primitive and each property
  predicate has a leaf that finds some rows and not all, and other rows than the
  leaf it is easily taken for (`TagUnder` / `Tag`, starts with / contains). The
  vault holds a saved view, a template and a query block that names a tag. The
  first sample had none of that, and the independent review showed five wrong
  mocks passing it; all are red now.
- **Four mock differences, fixed:** it listed template pages and the blocks on
  them, pages saved as a view (in `filtered_blocks_query` too), an inline tag in
  the Trash still tagged its block, and a Block type filter with no type matched
  everything. Each was seen red with its fix undone. The Trash case is not in
  the sample and has an example test.
- **The two texts.** 3,000 drawn filters go through *Copy as query block* and
  are read back as the block reads them, as text or as `v2:`; each finds the
  same rows. Red with the writer's check of its own text removed (an empty
  value read as "has the property"), and with a `Not` lost from the payload.
