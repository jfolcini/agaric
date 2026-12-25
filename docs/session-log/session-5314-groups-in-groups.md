# Session 5314 — groups inside groups, and their order

Step 5 of #7858. A query's groups can be split by a second key, and both levels sorted by their size or by a summary, so "pages by their number of open tasks, most first" and "per page, by state" are one query.

**On the wire.** `GroupSpec` gained `inner` and `sort`, `QueryGroup` gained `groups` and `group_count`. A query that sets neither runs and answers as before: largest group first, ties by key. `inner` and not `then`, because an object with a `then` is taken for a promise by JavaScript's `await`.

**Bounded, as members are.** A group shows its first ten groups with their members and says how many more it holds; there is no paging inside a group. The outer groups page as they did, the summary they are sorted by carried in the cursor.

**No value comes last in either direction**, as an unset property does when rows are sorted.

**A board has neither.** Its columns are the values of one key in the order of its options, so the two controls are hidden there and the query's summary line leaves them out. They come back with the list.

The mock still computes no groups; the specs of `advanced-query-group.spec.ts` that read them run on the real backend. #7855's random tests now draw a second key and a sort for every grouped query and check the order, the members and the pages against the reference evaluator.

Red first: the second key and the sort in the random tests' evaluator, before `run_grouped` read them; `QueryControlsBar.test.tsx` *Then by and Sort groups by*, before the controls existed. *groups by page and then by state* goes red with the builder leaving the second key out. From the review: *is the query it was once both are set back*, *names the pickers of the second key by their level*, *says how groups are split and sorted while a grouping without a board shows the list* and `a_group_cursor_of_the_older_shape_is_refused`. From the mutants: `a_group_shows_ten_of_its_groups`, red with the limit bound to another value.
