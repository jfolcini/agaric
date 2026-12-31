# Session 5647: the outline's spacing grid

The maintainer asked for the fold arrow, the drag handle, the checkbox and the text to stand evenly, in blocks and in page mode, at every level, with a mouse and with a finger, and for the outline lines to run through the centre of one of them. A trial with pictures (branch `claude/block-gutter-proposal`, never merged) was approved on 31 December; this builds it.

- One cell, one and a half text sizes wide, places everything that leads a line (`--block-cell` and the tokens beside it, `src/styles/layout.css`). The seven tokens and the count of "tasks above" each block that they replace are gone: a block under a task starts one cell in, like any other, by the maintainer's decision.
- An outline line is drawn per row, so it can leave out what stands on it: a gap around a chevron or grip that shows, and nothing inside a frame. The line is left out there rather than covered, because the fills stay translucent over a journal day's picture.
- The trial's README says a journal day's heading stands 5 px left of its blocks. It does so only in the trial's own pictures: Playwright hides scrollbars unless told not to, and the app's page header makes room for the 10 px one. With scrollbars shown, as in the app, heading and blocks start on one x on `main` too. `e2e/outline-edge.spec.ts` now holds that edge.
- While dragging, the landing line in block mode started at the row's left end, 40 px before the text it stood for, and the one after the last block ignored the depth. Both now start where the text lands, as page mode's does.
- The embed and the canvas card are boxes of their own and keep their 12 px inset.
- The independent review found a block's files 4 px right of its text: their padding was a literal that equalled the old inset. It follows `--block-inset` now, as the drop caption does.
- `e2e/gutter-layout.spec.ts` reads the distances from the painted pixels. All nine of its layout tests fail on the `main` this started from.
