# Session 5550 — what went wrong, in words, and large vaults (#8058)

The fourth pull request of #8058: errors that say what to do, and three places that were slow or silent.

## Built

- **Errors**: a refused pattern in Search loses its internal prefix (N3-20); a stream of days, Tasks, agents and their list show the error card with *Retry* where they stood on a message or on empty days (S6-14); a property name with a space or an umlaut is refused with the rule, in all languages, through a new `InvalidPropertyName` code (S7-03), and the crash panels no longer print the exception; a tag that could not be taken off says "remove", not "delete" (S6-15).
- **V1-13**: a search in Pages reads 100 rows a call, not 50, and *Create page* stands above the results once all are read, below them until then, so it no longer moves under the pointer. With 5,000 pages and 8 ms a call on the mock, the last page of the list stood there 3.48 to 3.60 s after the last key before (10 runs), 1.92 to 1.98 s now (10 runs, same machine, by turns).
- **E11-40**: a paste that takes longer than 300 ms says *Pasting…*. The number of blocks is not known before the backend has split the text.
- **S7-08**: the query builder no longer says that every block matches beside a text that is set, and the Markdown reference teaches `{{query tag:#project}}`. The heads of queries in the older form stay as they are.
- **J2-28 a**: the days of Week drop the year, unless the week crosses into the next one.

## Decided

- A failed stream keeps the days it had read. The toast stays for a failed refetch, where nothing on screen changes.
- Refusals of dates and numbers keep their text: a field for one takes nothing else, so only a query or an agent can cause them.

## Traps

- `list_pages_with_metadata` refuses more than 100 rows a call. The 200 that #8058 asks for was refused at the second call, and a unit test with a mock of its own passed; the measurement showed it.
- The mock's property names were refused by one helper for three rules. The conformance fixtures caught that only one of them has the new code.

## Verified

- The changed unit tests on the code before (`npx vitest run <the changed test files>` in a checkout of the branch below): 31 red, each at the text, code or card it asks for.
- `cargo nextest run -p agaric-core -p agaric-store -p agaric -p agaric-tests` over the validation, property, bindings and conformance tests: 203 passed. `npx vitest run` over the folders touched: 24,455 passed.
