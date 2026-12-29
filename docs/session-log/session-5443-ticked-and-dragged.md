# Session 5443 — Ticked and dragged blocks and rows (#8032)

What is ticked or held on screen is now what changes, by mouse, by key and by Back.

With blocks ticked and none being edited, every key the block menu prints acts on all of them (`use-ticked-block-keys.ts`): indent, move, fold, task state, priority, headings, *Turn into*, and `Delete`; `↑`/`↓` move the selection.
Each journal day's tree acts on the ticked blocks its own page holds, as the selection bar does, so the hook is mounted per tree and not once for the app.
What the trees do on one key is still one undo step, and one delete toast: each opens the same `holdUndoWhile` over all the pages with ticked blocks.
A tree that acts on ticked blocks becomes the one the journal's undo is for; before, `Ctrl+Z` went to the day last written on.
A batch is one undo step (`holdUndoWhile`), *Turn into* over several blocks included; duplicate, zoom, properties and history stay with one block.
Ticked blocks also come before a text highlight, and `Shift+click` while writing selects from the block being edited.

A drag to the right under a line lands under that line: the projection had taken the row one too early.
The row a drop aims at is now found by the pointer's height alone, since the grip hangs left of the rows and a multi-drag's card moved away from the pointer when ticked rows above it left the list.
What is held is an opaque card, its place stays empty, and no tooltip shows meanwhile. A click on the grip opens the block menu.

*Select all* in Pages and Trash reads the rest of the list first (`useSelectAll`). History's can be as long as the vault is old, so it takes what is loaded and says that older changes are not selected.
Android's Back ends a selection before it zooms out or leaves the page, and a selected row of the three lists has a fill of its own.

`Escape` in the block menu closes the menu alone, and the focus goes back to the selected row, after a row of the menu too.
*Select all* leaves out the pages in a closed folder, as it takes what the list shows.

Shown red first by breaking the code: the undo across two days, the undo after a key in another day, `Escape` in the menu, the focus after it, *Expand* on several, and a row unticked while *Select all* reads.
Run: `e2e/ticked-blocks.spec.ts` and the older specs of the selection, drag, undo, Trash and Pages on the real commands; the related vitest files; mutation of `use-block-dnd.ts` and `tree-utils.ts` on the changed lines, with no survivor.

Not changed: where the selection bar stands, which #8036 moves.
