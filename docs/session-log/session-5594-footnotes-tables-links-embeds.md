# Session 5594 — Footnotes, tables and code, second half; links, references and embeds (#8046)

The other 15 entries under *Tables, code, equations, footnotes* of #8046, and those under *Links, references, embeds*, one of them left out (below). Two were gone: `$$x^2$$` typed on one line is a clean formula since #8070, and the tables' half of S7-10, whose cells write dates as the lists do.

## Decisions

### Tables, code, footnotes

- **`/footnote`** takes the first number no `[^n]` of the page uses. Its note is a new block at the page's end; zoomed into a block, it is that block's last child, since focus outside the zoomed view is dropped.
- **A copy counts its own footnotes from 1.** The clipboard's HTML is made from the text copied, which does not hold the page's numbers, and a letter with one paragraph of the page starts at 1 anyway. Agaric still reads the labels back from the copy.
- **Copy on code at rest** has a strip of its own at the right edge. The strip stays while the code is edited, so opening it breaks no line anew.
- **Copied cells** get only their text form from us. Their HTML stays ProseMirror's, which a paste into another table's cells reads.
- **Column alignment** is set on every cell of the column; the serializer writes it in the delimiter row.

### Links, references, embeds

- **A page opened behind a view with no page open** shows alone in the tab bar. The store keeps the space's empty tab in front, for the page opened next; the bar and Ctrl+1 … Ctrl+9 leave it out, and it goes once a page is shown. Dropping it from the store would let the next click replace the page put aside.
- **A tag takes the gestures of a page link** (advice a): Ctrl+click, middle click, Shift+click, the menu's rows, inline and as a chip under the block. The side pane shows what the tag is on, since a tag has no blocks of its own to read; its notes stay on its own page.
- **Copy page link** (advice a) stands in the block menu only on a page link the block's own text holds; *Copy link* is then *Copy block link*.
- **The arrows step over an embed**, which would fold into its source under the caret. Where only embeds are left on that side, they stop at the nearest.
- **Left out: E6-14.** Its advice holds once page mode is the default (#6536).
- **Ctrl+click and Shift+click** work on a row of Incoming links and on an embed's *Open source* (E10-16, advice a). Outgoing links stay as they are: their rows jump within the page. *Open source* carries the attributes the link handlers of block and page mode look for, so it needs no handler of its own; page mode has it round the editor, where an embed’s clicks come up.
- **An embed's row in the link lists** (E10-12, advice a) shows the icon of `/embed` and the target's chip.
- **The row an unlocked embed edits** keeps its checkbox, its bullet, its chips and the embed's text size; only the text becomes the editor's.
- **A list whose row wears the ring draws none itself**, wherever a list has the shared cursor.

## Traps

- A word joiner does not hold a number to its word when the number is a button: Chromium can break a line before any inline block, even after a no-break space. The number is text now, and its button lies over it.
- prosemirror-tables narrows a text selection with one end in a cell to that cell or line when it ends at the start of a textblock, so Shift+arrows end on text (`overTable`).
- prosemirror-tables answers Shift+Down with the head of the selection in a cell by selecting that cell alone, wherever the anchor is.
- `row.hover()` and names: the drag handle is named by its block's content, so `Copy code` needs an exact match in a test.
- The caret a press puts in a link draws the link anew, and Chromium sends the new element a `pointerenter` under a pointer that rests.
- A chip that wraps has a box a line taller than either of its parts: the peek opened under the box's middle. It takes the line the pointer is on.
- The editor's own block reference is no React component: it reads the target's state from the resolve store and has to listen to it itself.
- A React event in an embed drawn in page mode comes up beside the editor's element, not through it: TipTap's portals are its siblings.

## Tests

Unit and component tests for each entry. In the browser: `footnotes-6033`, `slash-commands-coverage` and `table-math-code-edit` for the layout, `background-tabs` for the tab bar, `page-mode-bubbles` for the link bubble under the toolbar, `focus-moves-no-text` for the embed's row and `list-keys-views` for the ring; `slash-commands-happy-paths` and `page-mode-like-a-document` run `/footnote` and Shift+Down on the real backend.

Tests changed because #8046 asks for what they contradicted: `background-tabs`, `search-results` and `palette-modes` counted the empty "Untitled" tab (W1-13: one middle click, one tab); `toolbar-controls` put a row above the header (E8-32); `high-contrast-chip-focus` lost the test of the focus on a listed row's own chip, which takes none now (E10-15). `drop-upload` got a taller window, the embed's header being 4 px taller (E10-25). `gutter-layout` and `page-mode-gutter` were right: a wrapper around the text had taken the frame's place, and the link clicks stand on the frame instead.
