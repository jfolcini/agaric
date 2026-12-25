# Session 5310 — what the query builder can say can be typed

Step 1 of #7858. The search box and query blocks read, through the one parser: comparisons and ranges on a property (`prop:rating>=4`, `prop:finished=2026-01-01..2026-06-30`), a page as its value (`prop:author=[[Ursula K. Le Guin]]`), a checkbox (`prop:done=true`), date ranges on `due:`, `scheduled:` and `edited:`, `created:`, `block-type:`, `links-to:[[…]]`, `linked-from:[[…]]`, and `NOT` before a filter or a group.

**One text per filter.** The builder keeps a text only when reading it back gives the same tree, else it writes `v2:`. That leaves `v2:` for a condition on the parent (its text comes with step 2's nesting), a value holding a `"`, and shapes the grammar joins otherwise, such as two date bounds in one group. A stored `v2:` block is not rewritten.

**A range is one predicate, `Between`.** Two comparisons would let one item of a list meet the lower end and another the upper. It is in #7855's random tests, whose evaluator tests each item alone; so are the texts `true` and `false`, which now also match a checkbox.

**A query block does not link to the page it looks for.** Typed queries put `[[id]]` in the block's text, which the link index reads, so `links-to:` would have listed the block that asks. `links-to` and `linked-from` leave query blocks out, as `tag:` already did for tags.

**Links at 100K blocks.** The new `query::scale_tests` measurement showed *Linked from* a page, which the builder already had, reading that page again for every candidate block: minutes for one query. Both link filters now read the links once, as an `IN` list; `linked-from:` takes milliseconds.

**What reads differently.** A quoted number or date is text now: `prop:rating="4"` finds the text `4`, where it found the number, since a text that looks like a number needs a form of its own. Without the quotes it is the number, as before. `prop:v=1..` is an unfinished range, so an error, where it was the text `1..`; in quotes it still is that text.

**Pills.** A query block's page chip showed as its id (`prop:author=[[01MA…]]`); it now shows the page's title, as a tag chip shows its tag.

**Chips.** Under a `NOT`, the search box showed `state:TODO` for a query that leaves TODO out. The chip now reads `NOT state:TODO`.

Red first: `typed-conditions.test.ts` on the parser before it knew the words; `QueryResult.text.test.tsx` *runs a NOT*; the *says NOT on the chips* case. `conformance/fixtures/query_text_conditions_match_search.json` holds 19 texts to the same rows in the search box, a query block, the backend and the mock; `query-typed-conditions.spec.ts` runs on the real backend.

Edited assertions, each pinning what this changes: `or-query.test.ts` (a `NOT` before a filter was invalid), the `query-text`, `view-query-block`, `SavedViews` and `QueryBuilderModal` cases that used a `NOT`, a range or a link as their example of a filter with no text, *a view with a NOT is pasted* in `advanced-query-saved-views.spec.ts`, and `property_excluded_via_projection_is_not_exists_and_ne`, whose sample value `true` is now a checkbox too.

The search box's list of property values writes a picked value with spaces, a range or `[[…]]` in quotes, so it is searched as the text it was listed as.
