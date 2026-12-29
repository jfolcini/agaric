# Session 5421 — six frontend mutants before 1.1.2

The frontend mutation run on `main` (52439320283, after the StrykerJS bump #7998 and the editor fixes #8006 and #8007) left six survivors in four files. The new StrykerJS mutates bitwise operators, which found three of them.

- **`currentSegmentIndex`** was a binary search whose `>>>` no test can tell from `>>`. It is `findLastIndex` now; it runs once per `timeupdate`. Its property test compared it with that same call, so it went.
- **`md5Hex`**: `setUint32` takes its value modulo 2³² by itself, so the length's `>>> 0` went. The digest's bytes are masked after the shift, so `>>` reads the same ones, and its mutant fails the tests.
- **`pasteKeepingIds`**: since #8007 writes the id by index, the test of the guard for whole blocks (`openStart > 0`) passed without the guard: pasted where a block starts, the whole block is at that index itself. The new test pastes in the middle of a block.
- **The double click's caret** was read through a check for `getSelection()` being null, which it is only in a frame that is not displayed. The check went.

Red: `just falsify src/editor/token-ids.ts 'slice.openStart > 0 ?' 'true ?' -- npx vitest run src/editor/__tests__/token-ids.test.ts` gives `Q, Q, A` for `A, Q, A`.

Ran: `node scripts/run-mutation.mjs transcript token-ids enex-import markdown-reveal`: only the ten mutants already in `mutation-accepted.tsv` survive. The Rust run 52398098019 found none.
