# Session 5205 — the last pending review notes

The third sweep of #7338: the notes whose files the first two could not touch.

- **The order of what an undo leaves** (#7770). The undo of a new block moves another device's blocks out from under it; they came out by depth, so one that stood under a child landed after all the direct ones. They come out in reading order now. The test that listed them had the order by depth.
- **The Light card under more contrast** (#7662). It took its text from the Light theme's own block, not from the more-contrast one the page reads. Only the text was missing: the other colours a card paints were in a more-contrast block that names the card already.
- Smaller: the canvas imports the emoji picker directly, as the page around it loads it anyway (#7774); `childIds` is once in `e2e/helpers.ts` (#7472); the doc of `read_apply_cursor` names the function where it is (#7714).

Not taken:

- `RescheduleEditor` inline (#7750): `BlockListItem` goes over oxlint's complexity limit with it.
