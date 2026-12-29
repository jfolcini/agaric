# Session 5431 — Tables, equations and code edited without losing words

Issue #8021: ten faults of tables, equations and code in block and page mode; the first ones replaced a user's words with the next letter typed.

## What was decided

- **The parser gives an empty cell its paragraph.** It made a cell with no content, which the schema does not allow, so nothing could put a caret in it. Five shape assertions in three test files changed with it.
- **A click at rest names what holds no text.** `TextPoint` counts characters, and an empty cell or an equation has none, so the point carries the cell's row and column or the equation's index (`ClickedNode` in `click-caret.ts`).
- **Pasted cells stay prosemirror-tables' paste.** `HtmlPaste` and `PagePaste` step aside for them (`pastesCells`), and `TableMoveKeys` runs that paste, then puts the caret at the end of the last cell. Excel also puts a picture on the clipboard: `page-tasks.ts` would take the file first, so page mode sends those cells through its HTML paste, which ends in the same handler.
- **Enter in a cell is `setHardBreak`'s.** Enter, Shift+Enter and the toolbar's *New line* all go to the cell below through it, until a cell can store `<br>`.
- **Enter on a selected equation needs two places.** `use-block-keyboard.ts` runs before ProseMirror and splits the block, so it leaves the key alone; `MathKeys` sits above page mode's keys.
- **The table handles go only on a touch phone**, not in a narrow window with a mouse, where they fit. On a touch tablet they keep their 36 px and stand clear of the cells by their hit area's overhang.
- `PageTableBubble` is deleted: the toolbar's *Table* menu shows wherever it did.

## Traps

- `Range` against `pre.parentElement` said that code fitted before the fix: a `ScrollArea`'s inner box grows with its content. The test measures against the block's row.
- On the Vite dev server two tests of `page-mode-bubbles.spec.ts` (Copy code, a same-page link) fail on `main` too; they pass on the built app.

## What ran

- `e2e/table-math-code-edit.spec.ts` against `main`'s sources: 26 of 27 failed as predicted. *One click on an equation opens its LaTeX* passes there in page mode, where only block mode had the fault.
