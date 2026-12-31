# Session 5620 — An Add filter menu opened right after Clear all keeps the focus, and the board's test answers a re-read with the right card

## References filters: the focus was taken from the menu

The references filter bar moved the focus to *Add filter* one frame after a pill or *Clear all* was pressed, also when the menu had been opened in that frame. The menu stays open, since Radix ignores a focus that goes to its own button, but the next keys go to the button: arrow down and Enter closed the menu instead of opening a filter.

`FilterBar` already hands the focus on (`useFocusNear`), only when it is free, so the builder's own copy is deleted, and `AddFilterMenu`'s `triggerRef` with it. Two things change with it, both as `docs/ux/accessibility.md` has it for a chip's ×: after a key on the × of one of several pills the focus goes to the next pill's ×, not to *Add filter*, and after a mouse press it goes nowhere. Two new tests, on a parent that does remove its pills, are red with the old code. The test they replace kept its pill, so it could not see either.

`references-filters.spec.ts` waited for *Clear all* to settle, saying the menu "closes again under it". This fault does not close it and a mouse loses nothing by it, so the wait did not guard against it. The wait is gone: what is left is the late editor below.

The failure of *none and a two-character Contains…* in `main` run 52858221631 has another cause: on an empty page the editor takes the caret when it has loaded, also from a menu opened by then. With its code held back 600 or 900 ms, that test and the *Created date* one still fail in 1 of 8 runs here, and in none of 16 with that fixed too. That fix is another pull request's.

## `QueryBoard.test.tsx`: the test's backend was wrong

`QueryBoard.test.tsx` failed twice in full runs on a busy machine and never on a quiet one. Under load the failures were *a ticked card stays ticked in its column* and *a tick in "…" of a board by another key keeps the focus*.

A ticked row is held in its place, and is read again 150 ms after any change (`readPressed` in `pressed-rows.ts`). The test's backend answered `get_block` with the page's row whichever block was asked for. That row has no task state, so the card lost its checkbox. A run that was past its assertions within 150 ms never saw it. The app is right: it draws what is stored. The test's `get_block` now answers with the card that was asked for.

**Seen red, then green.** With `DEBOUNCE_MS` in `block-property-events.ts` at 1 instead of 150, those three tests were red every time, and all 31 are green with the fix. At the real 150 ms under load: 4 failures of these tests in 72 passes of the file before, none in 36 after. At the lowest priority behind busy threads, *gives each column three Tab stops* also ran into the 20 s limit twice; every test took 7 to 18 s there, so that was the load and nothing is changed for it.

**No other board or task test has it.** The 84 unit test files that tick a task or undo (4320 tests) are green with `DEBOUNCE_MS` at 1.

**The review's three findings, all taken.** The first version kept the builder's focus call and guarded it (now deleted), said the menu closes (it loses the keys), and did not mention where the focus goes after one of several pills (now stated and tested).

**Suites that ran.** 4175 related unit tests, the browser specs that use a filter bar (197 on the mock, 317 on the real backend), typecheck and lint.
