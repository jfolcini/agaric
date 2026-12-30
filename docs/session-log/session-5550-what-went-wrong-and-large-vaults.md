# Session 5550 — what went wrong, in words, and large vaults (#8058)

The fourth pull request of #8058: errors that say what to do, and three places that were slow or silent.

## Built

- **Errors**: a refused pattern in Search loses its internal prefix (N3-20); a stream of days, Tasks, agents and their list show the error card with *Retry* where they stood on a message or on empty days (S6-14); the crash panels no longer print the exception (S7-03); a tag that could not be taken off says "remove", not "delete" (S6-15).
- **V1-13**: Pages reads 100 rows a call, not 50, and *Create page* stands under what was found, above only where nothing was, so no result moves when the last page is in. With 5,000 pages and 8 ms a call on the mock, the last page of the list stood there 3.48 to 3.60 s after the last key before (10 runs), 1.92 to 1.98 s now (10 runs, same machine, by turns).
- **E11-40**: a paste that takes longer than 300 ms says *Pasting…*. The number of blocks is not known before the backend has split the text.
- **S7-08**: the query builder no longer says that every block matches beside a text that is set, and the Markdown reference teaches `{{query tag:#project}}`. The heads of queries in the older form stay as they are.
- **J2-28 a**: the days of Week drop the year, unless the week crosses into the next one.

## Decided

- A failed stream keeps the days it had read. The toast stays for a failed refetch, where nothing on screen changes.
- Refusals of dates and numbers keep their text: a field for one takes nothing else, so only a query or an agent can cause them.
- S7-03's other half, a refused property name, was gone since #8078: every field for one checks it while it is typed.

## Traps

- `list_pages_with_metadata` refuses more than 100 rows a call. The 200 that #8058 asks for was refused at the second call, and a unit test with a mock of its own passed; the measurement showed it.
- The rows of a call must not depend on what the reader is doing: a refetch asks again for as many calls as it has, so calls of 100 read again as 50 shorten the list under the reader. A review found it.

## Verified

- The changed unit tests on the code before (`npx vitest run <the changed test files>` in a checkout of the branch below): 31 red, each at the text, code or card it asks for.
- `npx vitest run` over the folders touched: 24,455 passed.
