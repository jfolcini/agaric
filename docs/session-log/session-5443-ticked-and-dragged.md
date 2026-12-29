# Session 5443 — Ticked and dragged blocks and rows (#8032)

What is ticked or held on screen is now what changes, by mouse, by key and by Back.

With blocks ticked and none being edited, every key the block menu prints acts on all of them (`use-ticked-block-keys.ts`): indent, move, fold, task state, priority, headings, *Turn into*, and `Delete`; `↑`/`↓` move the selection.
Each journal day's tree acts on the ticked blocks its own page holds, as the selection bar does, so the hook is mounted per tree and not once for the app.
A batch is one undo step (`holdUndoWhile`), *Turn into* over several blocks included; duplicate, zoom, properties and history stay with one block.
Ticked blocks also come before a text highlight, and `Shift+click` while writing selects from the block being edited.

A drag to the right under a line lands under that line: the projection had taken the row one too early.
The row a drop aims at is now found by the pointer's height alone, since the grip hangs left of the rows and a multi-drag's card moved away from the pointer when ticked rows above it left the list.
What is held is an opaque card, its place stays empty, and no tooltip shows meanwhile. A click on the grip opens the block menu.

*Select all* in Pages and Trash reads the rest of the list first (`useSelectAll`). History's can be as long as the vault is old, so it takes what is loaded and says that older changes are not selected.
Android's Back ends a selection before it zooms out or leaves the page, and a selected row of the three lists has a fill of its own.

Not changed: where the selection bar stands, which #8036 moves.
