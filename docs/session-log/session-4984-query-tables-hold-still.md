# Session 4984 — Query tables hold still while a cell is edited, and show only the columns they need

Set out to build PR 1 of #7612, on top of #7628, which makes query tables scroll sideways.

**A cell opens over itself.** The editor lies over the `td` (`IN_CELL_CLASS` in `QueryTableCell.tsx`) and the value stays under it, invisible, so the cell keeps the size it had. Fixing the column widths instead would have needed a measurement on every open. Two editors do not fit a cell at all, a list's chips and a date with a time: they open in a `Popover`, on a phone a sheet named by the column.

**A date's preview** stands above its field, not below: there is always a row or the headings above, while below the last row the table's scroll box cuts it off.

**Columns** are the keys a loaded row holds a value for, kept for as long as the table shows the same query, so an emptied column does not leave under the pointer. A write reads the rows again by itself, so "until the table is read again" in the issue is taken as "until the page is opened again or the query changes". `detectColumns` and `deriveCustomColumns` went: the hook builds every column from its key.

**The *Page* column** goes when no row would name a page in it. The picker has never offered that column and a query cannot name it, so it does not offer it now either; the four task fields it does.

**Also fixed here**, because the cell was in hand:
- A property that points to a page showed the page's id in its cell; it shows the title, as a list of pages did.
- A cell holding a list of pages opened the page picker at once, and closing the picker closed the cell, so no page could be removed from the list there. The cell now opens on its pages and stays open after each change.
- A page column sorted by the pages' ids and a number column as text; they sort by title and by size. The titles come from the resolve store, so the rows sort again when one arrives.
- Going from a date to its time closed the popover, so the time could not follow. Leaving a field there writes it and leaves the popover open; Enter writes and closes.
- Escape in the page picker or the options of a list's popover closed the list too; it closes only what it was pressed in.
- Picking an option with Enter wrote it and opened the cell again: the list closed, the cell's button took the focus, and the same key press pressed it. The cell already kept Enter in a field from doing that; now it does for an option too.

**Traps.**
- A number field's arrows take 15 px, more than a two-digit column has: the field showed arrows and no digits. Measuring boxes did not show it, a picture did. The steady spec now has such a column and checks that no field cuts its value off.
- `under:` in a query takes a tag, not a page, and the specs on `REAL_BACKEND_SPECS` do not run on the mock at all: a run without the bridge says "No tests found".
- A select's list ignores an arrow key for a moment after it opens, so a spec waits for the focus before each key.
- The old tests read *Due Date*: an i18n test in the same file put that back into the catalog instead of *Due date*, and the others had come to rely on it.

**Checked.** `query-table-steady.spec.ts` red before the change (Status pushed the next column, the field sat inside the cell's padding), and each part of `IN_CELL_CLASS` that moves something red when taken out: the overlay, the full height, the inner ring, the preview's place. The emptied column red on the real commands with the kept keys taken out. Mutants in the changed lines of the hook, the table and the cell are killed, by the unit tests or those browser reds; what is left in `IN_CELL_CLASS` is looks (text size, padding, the hidden chevron), seen in the tour's pictures and in dark ones.
