# Session 5302 — links to a page that, and a property that names one

Step 3 of #7858. Three more relations for the filter of step 2: `links-to:(…)`, `linked-from:(…)` and `prop:author:(…)`, so "books whose author is from Spain" is `block-type:content prop:author:(prop:country=Spain)`.

**A link is what the link index holds.** `links-to:(…)` follows the links `links-to:[[page]]` follows, and leaves query blocks out as that does. `linked-from:(…)` is the other way round: what any block of a page that matches links to.

**A property that lists pages** matches when one of them does, as every other condition on a list does.

`conformance/fixtures/query_linked_page_blocks.json` holds the mock to the backend's answers, and #7855's random tests draw all three.
