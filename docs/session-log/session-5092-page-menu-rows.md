# Session 5092 — the page menu's rows are menu rows

The rest of PR 6 of the design-system sweep (#7602), which waited for the phone's bars (#7609).

- *Delete page* is the shared red row, without a tinted box round it. The lines between groups are `Separator`, and the ticked *Canvas* row has the shared ticked look.
- *Redo* shows one of its two shortcuts, the first: with both, its row broke over two lines. In German, Spanish and French *Undo* or *Redo* broke even so, so the menu is wider on a desktop: 384 px, not 320.

Reds, on `PageHeaderMenu.test.tsx` with `main`'s menu: *Redo* lists `Ctrl+Y` and `Ctrl+Shift+Z`; *Delete page* is not a child of the menu. At 320 px `menu-sections.spec.ts` finds rows on two lines in those three languages.
