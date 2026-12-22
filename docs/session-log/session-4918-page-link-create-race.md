# Session 4918 — the spec that left its block before the page was asked for

`main` went red on c424393: `page-link-create.spec.ts`, *a name typed whole stays in a block left while its page is being created*, bridge shard 2 of run 51062271712. `body[data-page-created]` never appeared.

## Cause

Typing `[[Name]]` looks the title up first, and creates the page only when nothing matches (`resolveAndInsertPickerToken`). A block left while the *lookup* runs keeps its text and creates no page, on purpose: `picker-lifecycle.test.ts` pins it. The spec held back only the create and left the block right after the last key, so it raced the lookup. In the CI trace Escape follows the last key at once and *typed text edited or left before its lookup answered* is logged about 55 ms later. The slow `BEGIN IMMEDIATE` in that log comes 11 s after, and #7571's frontend changes are the import scanner and the mock, neither on this path.

The spec now waits until the create is asked for, leaves the block, then lets the create through. Its fixed one-second delay is gone.

## Runs, on the bridge binary of the red run

- Old spec on `main`, 2 workers: 4 of 12 fail with CI's assertion and warning. New spec: 24 of 24 with 2 workers, 30 of 30 with 3.
- Every command but the create made 400 ms late: the old spec fails 2 of 2, the new one passes 4 of 4.
- The typed text deleted while the create runs (the loss #7564 fixed): the new spec fails on `Expected substring: "[[Brand new topic]]"`.

## Trap

A spec that delays one command to reach a state waits for that command to be asked for before it acts. The calls before it have their own latency on the bridge.
