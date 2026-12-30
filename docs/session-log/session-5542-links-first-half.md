# Session 5542 — Links and references, first half (#8046)

The first 12 entries under *Links, references, embeds* of #8046, one of them left out (below), and two of the second half: a long title in a preview takes two lines (E10-29), and a web link's preview waits and closes on a press (E10-27).

## Decisions

- **A page opened behind a view with no page open** shows alone in the tab bar. The store keeps the space's empty tab in front, for the page opened next; the bar and Ctrl+1 … Ctrl+9 leave it out, and it goes once a page is shown. Dropping it from the store would let the next click replace the page put aside.
- **A tag takes the gestures of a page link** (advice a): Ctrl+click, middle click, Shift+click, the menu's rows, inline and as a chip under the block. The side pane shows what the tag is on, since a tag has no blocks of its own to read; its notes stay on its own page.
- **Copy page link** (advice a) stands in the block menu only on a page link the block's own text holds; *Copy link* is then *Copy block link*.
- **The arrows step over an embed**, which would fold into its source under the caret. Where only embeds are left on that side, they stop at the nearest.
- **Left out: E6-14.** Its advice holds once page mode is the default (#6536).

## Traps

- The caret a press puts in a link draws the link anew, and Chromium sends the new element a `pointerenter` under a pointer that rests.

- A chip that wraps has a box a line taller than either of its parts: the peek opened under the box's middle. It takes the line the pointer is on.
- The editor's own block reference is no React component: it reads the target's state from the resolve store and has to listen to it itself.

## Tests

Unit and component tests for each entry; `background-tabs` for the tab bar and `page-mode-bubbles` for the link bubble under the toolbar.
