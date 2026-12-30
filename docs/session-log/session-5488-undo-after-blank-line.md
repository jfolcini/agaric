# Session 5488 — Ctrl+Z right after leaving a blank line shows no false error

`main` was red on the real backend: `removed-picture.spec.ts` › "goes when its paste is undone after a split of its line was" passed its body, then the console gate found "Failed to delete block … is already deleted".

Leaving a blank line starts the tidying (`deleteBlockIfLeakedEmpty`), which asks four commands about the line and then calls the page store's `remove`. A Ctrl+Z pressed meanwhile deletes the same line in the backend. The delete was then refused, and `remove` put the line back, logged an error and showed a toast.

`remove` now takes that refusal as done: the line stays gone, and nothing is added to the undo history, so a pending redo stays. It goes by the error's kind, not its text: `delete_block` refuses with `invalid_operation` only a block already deleted and a space that holds pages, and no page store holds a space. Any other failure is still told. The fix is in `remove` and not in the tidying because a delete by hand can cross an undo the same way.

The other order was right already: when the tidying lands first, the undo reverses the create of a line that is gone, and the redo does not bring the line back. `delete_blocks_by_ids` skips blocks that are gone, so `removeMany` needed nothing.

Tests:

- `undo-holds.test.ts`: the tidying and a delete by hand after the undo landed, both red without the fix (the line is back in the store); the tidying before the undo, red when the tidying records an undo step.
- `undo-redo-blocks.spec.ts` › "Ctrl+Z as a blank line just left is tidied away takes it back without an error": holds the tidying's `get_backlinks` and the undo's `undo_op`, then lets both answer. Red on every run without the fix, with the console error `main` had. `holdAnswer` forgot an earlier hold when called again, so `answerHeld` now answers all of them.

Ran: vitest on `src/stores` and `BlockTree.test.tsx`, `just check-fe`; on the bridge with every processor busy, the test that failed on `main` 50 times and the new one 40 times without a failure, and once each the specs that use `holdAnswer`. The full Playwright and bridge lanes were left to CI.

The review had no finding on this change. Its gates turned up an older bug, not fixed here: `markdown-reveal.property.test.ts` fails on rare inputs. With two bare URLs side by side, typing inside the first and then moving the caret drops the first link. Replay with `{ seed: 2090005207, path: "2870:0:3:2:2:7:13:13:15:16:17:20:19:18:18:18:18:18:19:18:18:18:18:18:18:18:18:18:18:18:18:18:18:20:19:21:54", endOnFailure: true }`.

The first CI run failed on a test this change does not touch, `back-to-your-place.spec.ts` › "from the references under a page it opens at the start, and Cancel returns to them" (`scrollTop` 1392, not 1384). It fails on plain `main` too: every time with `E2E_LATE_FRAMES=80`. The pane is at its end and follows the references as they grow over two frames, so `scrollTop` rises while nothing on the screen moves, and the test had read it before that was over. It now compares the place at rest, as the tests beside it do. Red when Cancel does not go back to the place.
