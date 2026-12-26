# Session 5391 — The evening's review notes

The maintainer asked for the non-blocking notes of the pull requests merged in the last four hours (#7948 to #7957) to be checked and fixed. All but one were fixed before their merge or do not hold:

- `lastEditedMatches` in the browser mock told a bare day by the length of a sample date. It asks `isIsoDate` now, as `datetimeDay` in the same file does.
- `pending.popupOpen` in `holdPick` was called unneeded. Without it, the two tests "with nothing typed since, one undo takes back what it does for any pick" go red.
- The snap job's sha256 check stays: `attest-desktop` and `attest-android` check what they receive the same way.

Ran: the tests under `src/lib/tauri-mock` and the typecheck. With the condition turned round, the last-edited tests go red.

## A press on *Load more* was lost

The pull request's first CI run failed `query-blocks.spec.ts`, "sorts the referrers by a column and Load more fetches the rest", on the real backend: 15 s after the press the list still held 50 rows and the button. The cause is on `main` since #7943.

`useLoadMore` waits for a read under way, so that the next page's own read does not cancel it. When the read started after the last render, or another one started as it ended, `fetchNextPage({ cancelRefetch: false })` answered with that read and the press was gone. A query block is read again 150 ms after an edit, and in the CI trace the press lands there. The hook now asks again until the page is there, the list has ended or the page fails. With that loop the check for a next page before the first call decided nothing, and it is gone.

- On the bridge, a press sent as the refresh's request leaves was lost in 3 of 3 runs before, and in none after. Pressing by the clock did not show it: 70 presses spread over the refresh all held, before and after.
- Three of the new tests in `useLoadMore.test.ts` are red on `main`. Broken one at a time, each condition of the loop goes red, the one on `hasNextPage` by never ending.
- Mutants of the hook: one left, `answer.data?.pages`, which only the types need.
