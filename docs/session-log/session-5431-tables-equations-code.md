# Session 5431 — Tables, equations and code edited without losing words

Issue #8021: eleven faults of tables, equations, code and diagrams in block and page mode; the first ones replaced a user's words with the next letter typed.

## What was decided

- **The parser gives an empty cell its paragraph.** It made a cell with no content, which the schema does not allow, so nothing could put a caret in it. Five shape assertions in three test files changed with it.
- **A click at rest names what holds no text.** `TextPoint` counts characters, and an empty cell or an equation has none, so the point carries the cell's row and column or the equation's index (`ClickedNode` in `click-caret.ts`).
- **Pasted cells stay prosemirror-tables' paste.** `HtmlPaste` and `PagePaste` step aside for them (`pastesCells`), and `TableMoveKeys` runs that paste, then puts the caret at the end of the last cell. A file beside the cells still wins, as in both modes before (`page-tasks.ts`, `EditableBlock.tsx`): cells copied with a picture of them attach the picture. That rule is not this issue's.
- **Enter in a cell is `setHardBreak`'s.** Enter, Shift+Enter and the toolbar's *New line* all go to the cell below through it, until a cell can store `<br>`.
- **Enter on a selected equation needs two places.** `use-block-keyboard.ts` runs before ProseMirror and splits the block, so it leaves the key alone; `MathKeys` sits above page mode's keys.
- **After an equation just written, block mode's Enter still starts the next block** (`writtenMath`). A typed `$$ … $$` stays selected, so the next Enter opened its LaTeX instead; `math-katex.spec.ts` caught it. Page mode has no such exception: there Enter over a selection splits the block, which deletes the equation.
- **The table handles go only on a touch phone**, not in a narrow window with a mouse, where they fit. On a touch tablet they keep their 36 px and stand clear of the cells by their hit area's overhang.
- `PageTableBubble` is deleted: the toolbar's *Table* menu shows wherever it did.
- **A diagram's source writes its caret back when it shows** (R2-01, added to the issue while the branch was in review). The caret is set while the source is hidden: WebKit drops it always, Chromium after *Show diagram*. Clearing the browser's selection first makes ProseMirror's `focus` write its own.

- **Only a click opens an equation, not an arrow into it** (`textPointAtLine`). The independent review found that the click's mapping, shared with the arrows, had made Arrow Up and Down open the LaTeX.
- **Lines that all start with a tab are indented text, not cells** (`tabRows`), also from the review: one such line pasted in a cell overwrote two.
- **A touch tablet keeps its handles**, though the column's reaches over the line above the table: the issue decides for a phone and a mouse only.
- **Shift+Tab with only spaces selected acts on the line, as with a caret.** TipTap's handler puts the rest of the selected text back, and throws when nothing is left; the review found it.

## Traps

- `Range` against `pre.parentElement` said that code fitted before the fix: a `ScrollArea`'s inner box grows with its content. The test measures against the block's row.
- On the Vite dev server two tests of `page-mode-bubbles.spec.ts` (Copy code, a same-page link) fail on `main` too; they pass on the built app.
- #8022 landed meanwhile with a print rule that found code's ground by the `ScrollArea` this branch removes. Git merged both without a conflict; only `print-page.spec.ts` on the merged tree showed it. The rule names the ground (`.bg-muted`) now. CI found one more thing that looked for it: the corner test in `page-editor-polish.spec.ts`.

## What ran

- `e2e/table-math-code-edit.spec.ts` against `main`'s sources: 29 of 34 fail. *One click on an equation opens its LaTeX* passes there in page mode, where only block mode had the fault; the four on the arrows guard against a regression of this branch.
- vitest over `src/editor`, `src/components/editor`, `editor-toolbar`, `canvas`, `RichContentRenderer`, `src/lib/i18n` and `src/lib/__tests__`: green.
- The editor, table, paste and page-mode specs on the built app: green after three repairs. `math-katex.spec.ts` found the Enter fault above; `table-cell-paragraphs-6530.spec.ts` asserted the old Enter in a cell; the new spec blurred the editor before it had the focus back from the LaTeX field, which now has its own wait (`closeSource`), five repeats green.
- Stryker on the changed lines of `html-paste`, `page-keys` and `page-paste`: no survivor. One on `page-paste` showed that a special case for a file beside the cells could never run, so it was deleted.
- The diagram fix: `page-mode-reveal.e2e.ts` on the real app, its new `it` red without the fix (what was typed never reached the source) and the whole file green with it; `mermaid-roundtrip.spec.ts` the same in Chromium for *Edit source*.
