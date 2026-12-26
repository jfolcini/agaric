# Session 5391 — The evening's review notes

The maintainer asked for the non-blocking notes of the pull requests merged in the last four hours (#7948 to #7957) to be checked and fixed. All but one were fixed before their merge or do not hold:

- `lastEditedMatches` in the browser mock told a bare day by the length of a sample date. It asks `isIsoDate` now, as `datetimeDay` in the same file does.
- `pending.popupOpen` in `holdPick` was called unneeded. Without it, the two tests "with nothing typed since, one undo takes back what it does for any pick" go red.
- The snap job's sha256 check stays: `attest-desktop` and `attest-android` check what they receive the same way.

Ran: the tests under `src/lib/tauri-mock` and the typecheck. With the condition turned round, the last-edited tests go red.
