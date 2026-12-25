# Session 5302 — the query engine's and the filters' surviving mutants

The last part of #7855, on top of session 5292.

- **Run:** `cargo mutants` over `agaric-store/src/query/` and `filters/`, with
  the `query::` and `filters::` tests of that crate, in two shards resumed with
  `--iterate`. No mutant timed out.
- **Killed with a test:** a malformed date let into a query (three mutants),
  a day not read in the Pages view's filters, and the query projection's list of
  allowed keys.
- **Outside the narrowed run:** the *is not* arm of `LocalDay::test` is killed by
  `a_day_filter_reads_each_rows_form_6906` in the backlink tests.
- **Accepted as equivalent:** one, in `fetch_group_buckets`; the reason is in
  `mutation-accepted.tsv`.
