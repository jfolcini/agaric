# Session 5419 — a cut block whose first line is empty keeps its id

`page-mode.property.test.ts` failed at random in CI run 52422608119, on a PR that touches none of its code; the counterexample fails on `main` too. A block with an empty first line, cut and pasted where another block starts, came back as a new block, so links to it and its properties stayed with the deleted one.

`pasteKeepingIds` wrote the pasted block's id where the caret mapped to after the paste. A first block that opens with an empty line goes in whole before the block pasted into, and the caret stays in that second block, so the id went to the wrong one and the id rules took it off again. The first block pasted always takes the index of the block pasted into, so the id is written by index.

Red: `npx vitest run src/editor/page-mode/__tests__/page-block-ids.test.ts` without the change fails "a block whose first line is empty…", with the ids `B, new, C` for `B, A, C`. The counterexample is now one of the property test's examples, red without the change as well.

Ran: the page-mode property test with 250 random runs on three seeds, and the suites the pre-push check picks.

`e2e/editor-lifecycle.spec.ts` "a click on a block in another journal day" failed on every run on a Tuesday, on `main` too: today's section then lies between the two empty days it picks, and the day scrolled away draws a placeholder. It now scrolls to each day before reading it; it passes with the clock set to each day of the week.
