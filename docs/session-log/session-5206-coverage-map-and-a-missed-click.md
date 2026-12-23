# Session 5206 — The coverage map rebuilt, and tests that measured too early

**`e2e/coverage-map.json` is the artifact of a `e2e-coverage-map` dispatch on `main`** (run 51392646493, at a023b711), with the one file #7776 renamed since. The committed map lacked 47 specs. A PR's CI run adds every spec the map does not hold; a local `just e2e-related` did not pick them for a `src/` file the map does hold. Specs added after a023b711 are not in it, so the next weekly run reports them again.

**The lane runs three shards of each suite instead of two.** The specs have grown: each of the run's four shards took 23 to 25 minutes, the longest 24.9, and the config stops a shard at 25. A shard that is stopped leaves its specs out of the map. The job took 105 of its 120 minutes, so its limit is 150. The new split has not run on CI.

**One test failed in that run**, `recents-row-hides.spec.ts`, "it keeps away from the formatting bar until the top is reached". The text is a fraction of a pixel off while the row of recent pages slides, so Playwright calls the line unstable, scrolls it to an edge of the window and clicks there, which leaves the page inside the row's own height, where the row rightly shows. #7782 fixed it by waiting for the row to settle. The same cause was in `page-title-scrolls.spec.ts` (#7779).

- The other specs that scroll, 76 in all, were run twice with the text held unsteady for 150 and for 600 ms after each slide. On the tree before those two fixes, that turned both tests red, and in `recents-row-hides` one more, whose exact comparison the probe itself spoils.
- One other failed, 9 of 24 alone and without the probe: `page-mode.spec.ts`, "a page-level Ctrl+Z after leaving page mode…". The cause is another: clicking the *Blocks* button scrolls the page to its top, and block mode goes back to that place after the test's block has come into view. #7787 had already fixed it.

**`palette-link-insert.spec.ts`, the code block test**, was reported as failing under heavy load, with another element over the spot it clicks. That is the failure #7736 fixed: with the highlighter held back by 0 to 390 ms, 4 of 40 failed that way with the fix undone and 0 of 40 with it. Nothing was changed.

**Tests that measure right after a resize**, looked for because of #7778: the browser returns from a resize before the app has taken in the new width. With the app's ResizeObserver and `matchMedia` callbacks held back, the 66 specs that resize the window ran at 25 and 250 ms on the mock, and 23 of the tests at ten delays from 2 to 100 ms. Two tests were at fault, and both poll now:

- `in-page-find.spec.ts`, "on a phone the open bar floats below the header": 20 of 20 failed before, 0 of 20 after.
- `sticky-toolbar.spec.ts`, "at 700 px the bar covers no content at scroll-top…", found by the review: one pass at 250 ms had missed it. With `matchMedia` held 250 ms, 8 of 40 failed before, 0 of 40 after.

`phone-keyboard-pan.spec.ts` fails too when the window's `resize` event is held for longer than the ten still frames it waits for. The browser sends that event before the next frame, so no real run reaches that, and it stays as it is.
