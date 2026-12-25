# Session 5333 — open findings of the last two days

Review notes and CI runs of the pull requests merged in the 48 hours before 1.1.0 left a few things open. This is the first of two pull requests that close them; it holds what no open pull request touches.

- `two_device_move_proptest` drew new histories on every run, and #7884 records two losses it finds about once in a hundred runs, which wait for #7901. It now runs the same histories each time. `PROPTEST_RNG_SEED` still searches others.
- `last-edited.test.ts` read the last day of the year 9999 in the machine's own zone, where east of UTC that day starts before the last instant the test expects. The code is right, so the test runs in New York as its neighbours do. The test files that read a date were run under Madrid, Tokyo and Los Angeles time: no other failed.
- In *Edit as Markdown*, a copied reference pasted after a typed `((` or `[[` in a code fence deleted those two characters. A fence there is plain lines, so the check on the node type did not see it; `handlePaste` now asks `fenceBefore`. Seen red first: `npx vitest run src/editor/__tests__/source-buffer-ulids.test.ts`.
