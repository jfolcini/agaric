# Session 4974 — Move to page in Blocks view

Builds #7598's first PR: *Move to page…* in the block menu, the selection bar and the slash menu of Blocks view. Page view follows in its own PR.

## How it is built

- One batch move (`moveBlocksBatch`, the command the bulk menu's moves use) to the end of the other page, then one `create_block` for the link line. Both go on the source page's undo stack as one entry.
- The window searches with the `[[` picker's own search, so titles, aliases, days and *Create page* behave as there.
- The other page may be on screen, so the move reloads its store too. Undo and redo now reload every page store that is mounted, not only the one the key was pressed on.
- Two refusals of the move command gained a `ValidationCode`, so the toast can say why nothing moved: the page is inside the block, or the tree gets too deep.

## Decisions and traps

- Leaving a page clears its undo stack, as before. So the one `Ctrl+Z` works until the page is left; after that, undo falls back to the page's own ops, and the moved blocks are no longer among them.
- The link is written after the move. If it fails, the move stays and a toast says the link is missing, as the issue asks.
- `Command` keeps the row highlighted before when the rows change, or highlights none once that row is gone: Enter then did nothing, or took an old recent page over the best match. The window sets the highlight to the first row of every answer.
- A window opened from the block menu cannot give the focus back to the row that opened it. It gives it to the editor under it.
- The open block's text needs no saving here: the menu and the slash command save it before the window opens.
- The `[[` matcher answered a page found by its alias with the label "Porto (alias: oporto)" and no title, so the toast and *Open page* took that label for the page's name. It now carries the title.
- The same matcher offered *Create page* for a name that is another page's alias, which the back end refuses. It no longer does, in `[[` too.
- The selection bar's button is an icon with a tooltip: with its words the bar wrapped onto another row.

## Shown red

Each with `just falsify <file> <old> <new> -- <the test's run>`.

- `move-to-page.test.ts`: the other page's reload after the move and after an undo, one undo entry for move and link, undo held while the move runs, the link's slot, the refusal's reason, a toast's *Undo* gone stale.
- `MoveToPageDialog.test.tsx`: `useState(false)` of the checkbox, the filter on `excludedIds`, `data-editor-portal`, the late answer, `search.cancel()`, `returnFocus()`; the highlight test was red before its fix.
- `e2e/move-to-page.spec.ts` (mock): the folded section (`foldedSiblings`), its count in the toast, `clearSelected()`; *Escape* from the block menu was red before its fix.
- `use-block-resolve.test.ts`: the alias check of the create row, and the same check loosened to a prefix. `MoveToPageDialog.test.tsx`: the alias row's own title. `e2e/move-to-page.spec.ts`: the title on the matcher's alias item.
