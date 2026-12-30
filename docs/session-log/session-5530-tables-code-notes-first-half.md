# Session 5530 — Tables, code, equations and footnotes, first half (#8046)

The first 16 entries under *Tables, code, equations, footnotes* of #8046. One was gone: the down arrow into code lands on its first line since #8066 took the scroll box off code at rest.

## Decisions

- **Backspace at the start of code or a quote in Page mode** makes it plain text first, as a heading does. It is a command of its own before `joinBackward`, which Delete and the block menu's *Merge* use too and which still joins.
- **A table may be wider than a phone.** Under 640 px one of three columns or more is as wide as its text asks, 14rem a cell at most; one of two columns still wraps. The fade at its edge is CSS alone: a scroll timeline moves two registered lengths of a mask. An engine without scroll timelines draws the table as before.
- **The opening fence is a small label in the code's own padding**, and the closing one is not drawn. The two lines around the code took 40 px, which everything below moved by on each click.
- **`/table` on touch** puts in three by three at once. The size grid stays behind the toolbar's *Table* button, its squares 36 px on touch.
- **Down in a table or code that ends the page, in Blocks mode,** starts a block under it through Enter's own path.

## Traps

- TipTap's `exitOnArrowDown` looks for a next line inside the block and adds one when there is none. Both editors leave the block with keys of their own, so it is off.
- A code block's third Enter reads two line breaks before the caret; with the indent kept, the blank lines would hold spaces. Enter on a line of spaces alone takes them off.
- ProseMirror's tables leave Shift+arrow at the edge to the browser, which starts a new selection in the first heading. The key is taken there.
- The mermaid view shows its source while the selection is in it, and a document just opened has its selection at its start. It asks for the editor's focus too.
- The production build rewrote `:dir()` into a list of languages, which never matches a `dir="auto"` direction, while the dev server left it alone: the fade of a right-to-left table was right in one and wrong in the other. `vite.config.ts` keeps the selector now.

## Tests

Unit and component tests for the keys, the notes' way back, the menu's Escape, the diagram's message and `/table` on touch; `table-math-code-edit`, `table-view-render`, `focus-moves-no-text` and `diagram-legibility` for what only a browser shows. Each was red with the source as on `main`; the fade and the controls' place were also shown red one at a time. `block-syntax-reveal` and `font-size-scaling` pinned the two fence lines and now pin the label.
