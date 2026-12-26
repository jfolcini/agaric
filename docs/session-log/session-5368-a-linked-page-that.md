# Session 5368 — links to a page that, and a property that names one

Step 3 of #7858. Three more relations for the filter of step 2: `links-to:(…)`, `linked-from:(…)` and `prop:author:(…)`, so "books whose author is from Spain" is `block-type:content prop:author:(prop:country=Spain)`.

**A link is what the link index holds.** `links-to:(…)` follows the links `links-to:[[page]]` follows, and leaves query blocks out as that does. `linked-from:(…)` is the other way round: what any block of a page that matches links to.

**A property that lists pages** matches when one of them does, as every other condition on a list does.

**Only pages of the query's space count.** A page moved to another space keeps the links to it, and passes no filter from here.

**`not-prop:author:(…)` is an error**, as is `prop:author(…)`: both read as a property with a parenthesis in its name. The form is `NOT prop:author:(…)`.

`conformance.test.ts` compares the blocks the mock matches with those the backend does, for `query_linked_page_blocks.json` and step 2's `query_related_blocks.json`. #7855's random tests draw all three, over vaults that now hold links to another space.

Red first: `query-text-conformance.test.ts` and `related.test.ts` before the words were known. From the review: *a_random_filter_returns_what_the_reference_says* without the space beside the id, *a link to a page moved to another space* in the mock, *is no property of that odd name* without the check for a parenthesis, and the three new cases of `advanced-query-facets.spec.ts`, red with the control building another relation.
