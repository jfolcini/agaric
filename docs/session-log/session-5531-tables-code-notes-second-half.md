# Session 5531 — Tables, code, equations and footnotes, second half (#8046)

The other 15 entries under *Tables, code, equations, footnotes* of #8046. One was gone: `$$x^2$$` typed on one line is a clean formula since #8070.

## Decisions

- **`/footnote`** takes the first number no `[^n]` of the page uses. Its note is a new block at the page's end; zoomed into a block, it is that block's last child, since focus outside the zoomed view is dropped.
- **A copy counts its own footnotes from 1.** The clipboard's HTML is made from the text copied, which does not hold the page's numbers, and a letter with one paragraph of the page starts at 1 anyway. Agaric still reads the labels back from the copy.
- **Copy on code at rest** has a strip of its own at the right edge. The strip stays while the code is edited, so opening it breaks no line anew.
- **Copied cells** get only their text form from us. Their HTML stays ProseMirror's, which a paste into another table's cells reads.
- **Column alignment** is set on every cell of the column; the serializer writes it in the delimiter row.

## Traps

- A word joiner does not hold a number to its word when the number is a button: Chromium can break a line before any inline block, even after a no-break space. The number is text now, and its button lies over it.
- prosemirror-tables narrows a text selection with one end in a cell to that cell or line when it ends at the start of a textblock, so Shift+arrows end on text (`overTable`).
- prosemirror-tables answers Shift+Down with the head of the selection in a cell by selecting that cell alone, wherever the anchor is.
- `row.hover()` and names: the drag handle is named by its block's content, so `Copy code` needs an exact match in a test.

## Tests

Unit and component tests for each entry; `footnotes-6033`, `slash-commands-coverage` and `table-math-code-edit` for the layout; `slash-commands-happy-paths` and `page-mode-like-a-document` run `/footnote` and Shift+Down on the real backend.
