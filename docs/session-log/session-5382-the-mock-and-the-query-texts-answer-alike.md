# Session 5382 — the mock and the query texts answer as the backend does

The rest of #7855, on top of the random tests of session 5287. Three branches held most of it, written before #7934–#7947; this session brought them to `main` and drew what those gained.

**The mock's sample** is `query_random_filters.json`: one drawn vault and a few hundred drawn filters, whose answers the backend authors. `write_the_conformance_fixture` (`#[ignore]`d, run by hand after the generators change) refuses a vault on which any kind of filter tells no rows apart from its neighbour's: a `Related` by each of its six ways from *anything there* and from the block's own answer, `below:` from *children*, a range over a list from its two ends met by two items, `=` with a row in another case and with an option in another case. `run_advanced_query` steps are waived for the mock because it does not sort, group or rank, so `query-random-filters.test.ts` compares which blocks each filter finds.

**The texts.** `query-text.property.test.ts` takes its conditions from that fixture, puts them under `AND`, `OR`, `NOT`, *parent* and *related*, saves each as a query block and compares the answers read back, as text, as `v2:`, and as text with `this-page` and `today` in place of the page and the day.

**Wrong answers found, all fixed here with an example test:**

- *The app:* `path:" , "`, a page name with nothing in it, filters nothing, but in an `OR` or under a `NOT` the text lost it and the block listed other rows.
- *The mock:* the same pattern left out blocks on no page; a last-edited range missed its last day and compared offsets as text; a tag counted as a page it is on; on a key declared a datetime, a day or a time was compared as text; `filtered_blocks_query` did not read a day per row; template pages were listed, and pages saved as a view, by the search commands too; a tag in the Trash still tagged by its text; an empty Block type set found everything.
- The engine gave no wrong answer.

**Traps.**

- The fixture's vault once held no datetime at all: its writer dropped the values the commands refuse, and refused every datetime with them. The mock's datetime bug showed only in samples ten times the size, drawn from other seeds. A day and a moment of a datetime key are now kinds the writer must find told apart. After the fixes, three such samples gave no difference.
- The answers are written down in one time zone and read in another, so the writer moves stored moments to midday UTC. With the generators' midnights the mock's leg failed in New York, Kolkata and Tokyo.
- The second space's id must sort on the same side of the first as in the fixture's space, since a filter can ask for `space` in order. The model's ids are the test space's now.
- The engine keeps a block's tags by name, so two tags of one name on a block fail the fixture's parity check. The commands never make two in a space; the writer drops the second.

**On the real backend**, `advanced-query-saved-views.spec.ts` saves a query, leaves, comes back, ticks a result so that it no longer matches and sees it go, then leaves and comes back once more. Red at `expect(row).toHaveCount(0)` with the `['advancedQuery']` line of `refetchQueries` (`src/hooks/block-value-write.ts`) naming another key: `just falsify` around `scripts/e2e-bridge.sh`.

**`run_advanced_query_sorted_100k`** in `interactive_slo` times the first page of a filter with a page-title sort, and its count. It has no budget until the weekly run has timed it.

**Reds.** Each changed line of the mock and of the two text files was broken in turn with `just falsify` until every one was caught. The first round counted six breaks as caught that no test caught: the read-back test was failing by itself at the time, on too few draws of `today`. The independent review found one of the six, `NOT` over a template property; the round was then run again on tests that pass. The two examples in `query-text.test.ts` that name a page with nothing in it, `datetime-day-filters.test.ts` and the *answers a generated filter showed wrong* block of `advanced-query-filter-expr.test.ts` were red before their fixes.

**Mutants.** Every mutant of `agaric-store/src/query/` and `filters/` was run against the query and filter tests. Four survived. The search tests catch the one in `SqlFragment::binds` and the References panel's the one in `LocalDay::test`; the two in `compile_expr_on_alias` are equivalent and were in `mutation-accepted.tsv` already.
