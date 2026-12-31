# Session 5609 — Pending review notes: pasting and tables

Clears the lines of #7338 about the editor's pasting, tables, code, footnotes and embeds: comments 8233502985 (#8186), 8227913267 (#8154), 8233380438 (#8183), the first line of 8223644105 (#8126) and 8234995820 (seen by builders).

## What changed

**Pasting.** Several lines with Windows paths keep their backslashes (`WINDOWS_PATH_RE` in `pasted-text.ts`; the escapes one pasted line already had, `asNamed`, moved there). An address in an indented line is a link. An empty last item of a copied list leaves no line. Word names its pictures by files on disk, which no page may read: a message says they stay behind (`takePictures`). *Turn into code* of text that shows a fence writes a longer one around it.

**Tables.** `alignNewCells`, an `appendTransaction` of `TableMoveKeys`, gives a new cell its column's alignment. It is a transaction after the edit, not a change to each command, because *Insert row* is TipTap's own, a paste prosemirror-tables', and Enter ours. A move key of plain Shift and an arrow acts in a table. `Ctrl+End` above a table that ends the page goes to its last cell. The line of a dragged column stays within what shows of the table.

**Page mode, tables selected from a line.** Backspace, Delete and a cut take the table whole when only empty cells are left after the selection (`deleteSelected`): a selection cannot end in an empty cell, and the table used to stay as one.

**The rest.** A date picked in a cell stays in it when the table is left before the day's page is made: `splitAtCaret` gives the picker the table's text on each side of the caret (`tableAsText`), where it cuts the table in two for Enter, which needs that: `↓` out of a table that ends the page is Enter at its end. A footnote being written says nothing on a click. The reason under a broken equation is outside what scrolls. *Copy code* has its room wherever it is drawn, the Agenda too. `↓` in the title steps over an embed and what is folded under it. `Ctrl+K` on a button drawn in the editor is the palette's.

## Lines with nothing to do

Checked on `main` (the two on Linux in its code and tests), fixed since they were seen: rich text pasted before the converter has loaded (#8126), cells copied with a picture (#8086), one line from a JetBrains editor (#8183), `Ctrl+Z` in the title and the middle click on Linux (#8126, `gtk-clipboard.ts`). A pasted task that shows `[ ]` in page mode is open PR #8188's.

Left: `Shift+↓` does not go back to the line `Shift+↑` took a table from. prosemirror-tables turns that selection into cells, all of them from the last to the first, which is also what someone gets who selects upwards inside the table, and `Shift+↓` must shrink that one. Telling them apart takes a memory of where the selection began.

Left: in Pages, neither the list nor a row shows a ring once the wheel took the row out of view. A list with one Tab stop does so everywhere, the next arrow brings the row back, and telling would take an observer of its own.

## Reds

The unit tests ran on `origin/main`'s code in a second worktree with this branch's test files, where the ones for a fault failed on their own assertion; a few beside them guard what already worked. So did the browser tests, on the mock and on the bridge.
