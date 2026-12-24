# Session 5252 — A new day's cursor in page mode

`main` went red on `journal-page-mode.spec.ts`, "a new day made from the journal template opens with the cursor on its first block" (run 51558957054, `bridge-specs (3)`): the day opened in page mode and never got the focus.

**Cause.** `create_page_in_space` commits, and the change feed has the journal read its days again. That answer can arrive while `handleAddBlock` still reads which block the cursor goes in. The day then opens at once, and page mode looked for a focused block only as it opened, so the one named a moment later was never taken. Block mode reads the store, so it was not affected.

**Not from #7824.** With `first_child_for_blocks` held, the new test fails in the same way on `main`, on 9a54028 (before #7824) and on e157c49 (before #7803), 3 of 3 each. #7803 made it likelier: `templateCaretBlock` reads the template before the focus is set.

**Fix.** Page mode takes a block focused after it opened too, until its text first has the focus. After that, a switch to blocks focuses a block that is block mode's.

## Checks

- Held read, on the bridge: 9 of 9 failed before, 5 of 5 pass after. Without holding it, the failure did not come back here: 0 of 100 before, 60 of them on a loaded machine.
- `just falsify` on `PageModeEditor.tsx`: without the subscription the new unit test fails on the focus, without its end at the first focus it fails on the cursor's block.
- `page-mode*`, `journal*` and `new-page-from-template` specs: 183 passed on the bridge, 138 on the mock. Related vitest: 1089 passed.

## The heading's place after page mode (run 51568003863)

This PR's first run failed on `page-mode.spec.ts`, "a heading's text is where it was": 16 px off, 8 allowed. That one is from #7824. Going back to blocks, a heading's row is drawn a few frames after the place is restored, and #7824 then scrolled by the heading's own room only. Rows above it that grew in the same frames were left out. It depends on where in the heading the page is scrolled to: aligned with its top, 0 of 60 runs failed here; 6 to 20 px into it, 16 of 16.

Now the whole place is restored again. The spec scrolls 10 px in: 3 of 3 failed at 16 px on the old code, 24 of 24 pass. In `page-mode-switch.test.ts` the test of the late heading now also grows the rows above it, so its offsets changed; on the old code it fails, 262 for 278.

## Mutants

Stryker on the lines #7824 changed in `DayPageEditor.tsx` and `DaySection.tsx` and on this PR's, with a scratch config that is not committed. The rest of #7824's files are other sessions'.

| File | Mutants | Not killed at first | Recorded as equivalent |
| --- | --- | --- | --- |
| `DayPageEditor.tsx` | 10 | 10 | 2 |
| `DaySection.tsx` | 7 | 6 | 0 |
| `PageModeEditor.tsx` | 23 | 5, of 30 before it was simplified | 1 |
| `page-mode-switch.ts` | 26 | 4 | 1 |

The others are killed by new tests, or their code is gone. No further bug found.
