# Session 5060 — room above headings, line length, graph links

First of two PRs for #7595.

## Where the code needed more than the issue's CSS

- The margin above a heading collapsed out of its `<li>`. A row off screen is a placeholder of the `<li>`'s measured height, so each heading scrolled away took its room with it. Every `<li>` is `flow-root` now, the placeholder too: with the drawn row alone, the row changed `display` as it was drawn, the browser lost the scroll position it held, and the outline left a far heading above the screen.
- The indent guide reached up by `--block-row-gap` only and broke above a nested heading. The room is a variable, `--heading-room`, which the guide adds.
- In Page mode the room is the block's own `--page-block-gap`, not a margin on the heading, so the lane that holds the grip covers it too.
- A switch to Page mode puts back the block at the top of the screen. It measured the `<li>`, room included, which Page mode's row leaves out, so a heading slid up under the header. It measures the block now.

## Decisions

- Settings has its own `--container-settings`. It stays on the page editor's axis, so its left edge is no longer the page title's.
- `--graph-edge` stays as a token, equal to `--graph-node` in every theme.
- The *Edit as Markdown* preview and embeds keep their spacing: the issue's rule is for a page's own rows.
- In the narrower column the bar of selected blocks put its × alone on a second line. *Cycle priority* is an icon with a tooltip now, like *Move to page…* beside it, and the × is their size: one line at every text size in English. Longer languages still wrap at Small, and Spanish at Medium: *Delete* keeps its word.
- Left as it is: back from Page mode, deep in a long page, a heading at the top lands up to its room (24 px) lower. Its row is still a placeholder when the place is put back, and a placeholder does not know it holds a heading.
- `palette-modes.spec.ts` clicked the middle of a line, which in the narrower column is a page link, and opened that page. It clicks the line's start now.

## Reds

| Broken | Test | Red |
|---|---|---|
| before the change | `reading-room.spec.ts` | room above h2 10 px, below 10; the column 736 px at every size |
| `flow-root` dropped | same, scrolled away | 73 px from the row above to the row below, not 97 |
| the guide without `--heading-room` | same, nested heading | the guide starts 24 px under its parent's |
| the first row given room too | same, starts with a heading | 24 px |
| Page mode's h3 at 1 × | same, both modes | 8 px apart |
| `--container-settings` following the notes | same, column widths | 574 and 656 px |
| the drop line on the wrong side | same, drop | no line on the way up |
| opacities as before | `theme-contrast.test.ts`, `graph-sim-helpers.test.ts` | 1.25 in Light |
| Dark's own `--graph-edge` kept | `theme-contrast.test.ts` | in the four dark themes, as a colour the suite does not read |
| *Cycle priority* with its words | `reading-room.spec.ts`, bar of selected blocks | buttons on 2 lines at Small and Medium |
| `flow-root` on the drawn row alone | `page-outline.spec.ts` | Heading 450 not in view |
| the switch measuring the `<li>` | `reading-room.spec.ts`, heading at the top | 28 px up |
