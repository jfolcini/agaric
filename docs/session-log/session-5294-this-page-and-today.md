# Session 5294 — this-page and today in a query

Step 6 of #7858. `this-page` stands where a filter takes a `[[page]]`, and `today` where a property's filter takes a date, so one template's query block works on every page it is put on. `due:today` and the like were there already.

**`links-to:this-page`, where the issue wrote `links:this-page`.** The filter's word since step 1 is `links-to:`, and a second word for it would have to be kept for good.

**The page is the one the block belongs to.** An embed already stands inside its source page's store, so its query reads that page. The query's cache key holds the page, as two pages can hold the same text.

**`today` works in the search box too**, as `due:today` does. `this-page` there is an error that names it. Text that spells either word needs quotes, which the builder writes.

**The builder opens such a block as text**, as it does one with a relative date: its form would save the page or the day it means now.

`query-related-blocks.spec.ts` puts one text on two pages and gets two answers, on the real backend.
