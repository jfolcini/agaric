# Session 4893 — Stop four editor inputs losing text

Four findings from reading the code, none reproduced before; each went red on the predicted assertion first.

- **A typed `[[Name]]`, `#[[tag]]` or `((text))` left before its lookup answered was gone.** The pickers deleted the text, then dropped the token once the block was no longer there. Putting the text back at serialise time would have to cover every place a block is serialised (blur, split, draft autosave, page mode's save), so the text is no longer deleted: it stays until the token replaces it (`resolveAndInsertPickerToken`), and any answer that brings no token leaves it. While it waits it opens no picker (`isPending`), which is also what keeps a second Enter on a Create row from creating twice. The token's insert closes the history group, or one undo would take the typed text with it. Trap: a TipTap command that runs its own chain has its outer transaction dispatched after it, which puts the old selection back; the `…FromSelection` commands pass their own `chain`.
- **HTML pasted without a paragraph around it lost its links, marks and spaces.** `walkChildren` now collects the inline nodes and converts each run once, and descends into any element holding blocks. A link holding blocks links each block's text.
- **`$$ E $$` typed before existing text deleted that text.** TipTap matches only the text before the caret, so the rule now declines when text follows.
- **`/query` overwrote a block with text.** By the maintainer's decision the query goes into a new block below, and an empty block or a query is filled in place, in block mode, page mode (`writeBuiltQuery`) and *Edit as Markdown*'s toolbar (`insertQuery`), by one rule (`takesBuiltQuery`). Page mode reads the store again first: its saves do not write it. For a block with children the new block goes after them, where Enter's goes. The toolbar's *Insert query* left the block without saving what was typed in it, which the overwrite had hidden; it now saves first.

Mutation runs over the changed lines (temporary Stryker modules) found two gaps worth a fix: text typed right in front of a waiting `[[Name]]` made it lose its place, and nothing pinned page mode's read before the query is placed.

The picker unit tests asserted chain calls on a mock editor; they now read the document of a real one (`picker-editor.ts`).
