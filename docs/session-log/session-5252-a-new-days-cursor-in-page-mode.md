# Session 5252 — A new day's cursor in page mode

`main` went red on `journal-page-mode.spec.ts`, "a new day made from the journal template opens with the cursor on its first block" (run 51558957054, `bridge-specs (3)`): the day opened in page mode and never got the focus.

**Cause.** `create_page_in_space` commits, and the change feed has the journal read its days again. That answer can arrive while `handleAddBlock` still reads which block the cursor goes in. The day then opens at once, and page mode looked for a focused block only as it opened, so the one named a moment later was never taken. Block mode reads the store, so it was not affected.

**Not from #7824.** With `first_child_for_blocks` held, the new test fails in the same way on `main`, on 9a54028 (before #7824) and on e157c49 (before #7803), 3 of 3 each. #7803 made it likelier: `templateCaretBlock` reads the template before the focus is set.

**Fix.** Page mode takes a block focused after it opened too, until its text first has the focus. After that, a switch to blocks focuses a block that is block mode's.

## Checks

- Held read, on the bridge: 9 of 9 failed before, 5 of 5 pass after. Without holding it, the failure did not come back here: 0 of 100 before, 60 of them on a loaded machine.
- `just falsify` on `PageModeEditor.tsx`: without the subscription the new unit test fails on the focus, without its end at the first focus it fails on the cursor's block.
- `page-mode*`, `journal*` and `new-page-from-template` specs: 183 passed on the bridge, 138 on the mock. Related vitest: 1089 passed.
