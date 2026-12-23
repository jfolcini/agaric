# Session 5081 — one small chip

The rest of PR 5 of the design-system sweep (#7602), and the colour of selected text.

- Priority, date, repeat, a PDF highlight's place and `+N` are drawn by one `metaChipVariants`: 20 px high at Medium text, the same padding, 4 px between icon and text. A property chip takes the same height, so a block's row of chips is level. P1 is no wider than its neighbours on a phone; its touch area is the invisible one every chip has.
- The neutral chip was the colour a hovered row has, so it disappeared under the pointer. `--chip` is a wash of the text's own colour instead of a fill. History's labels stay on `--muted`: their orange would fall under 4.5:1 on the wash.
- Page mode's empty row of chips reserved a height worked out for each kind of chip. With one height it is one value.
- The two attributes page mode set for that height had no other reader and are gone.
- Selected text is a wash of `--primary`, the theme's ink or the chosen accent, instead of the browser's blue.

Reds, on `theme-contrast.test.ts`: `--chip` as `--muted` instead of the wash fails "a neutral chip shows on a hovered row", at about 1.00:1 between chip and row. The chips' one height is measured in a browser by `e2e/font-size-scaling.spec.ts`.
