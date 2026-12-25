# Session 5305 — this-page and today in a query

Step 6 of #7858. `this-page` stands where a filter takes a `[[page]]`, and `today` where a property's filter takes a date, so one template's query block works on every page it is put on. `due:today` and the like were there already.

**`links-to:this-page`, where the issue wrote `links:this-page`.** The filter's word since step 1 is `links-to:`, and a second word for it would have to be kept for good.

**The query's cache key holds the page and the day**, as two pages can hold the same text and a page can stay open past midnight.

**`today` works in the search box too**, as `due:today` does. `this-page` there is an error that names it. Text that spells either word needs quotes, which the builder and the search box's list of values write; a bare `prop:horizon=today` typed before this step now asks for the date. In the *Property* filter form a typed `today` is the date, as a typed `4` is a number. After `~=` and `^=` it is still the word.

**The builder opens such a block as text**, as it does one with a relative date: its form would save the page or the day it means now.

`query-related-blocks.spec.ts` puts one text on two pages and gets two answers, on the real backend, and goes red when `QueryResult` does not pass the page. The hook's *gives each of two mounted pages its own rows* and *reads `today` again after midnight* go red without the page or the day in the cache key; `query-text.test.ts` holds the words' readings, red before `readToday` and `THIS_PAGE` existed.
